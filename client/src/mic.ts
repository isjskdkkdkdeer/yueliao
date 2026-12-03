import type { AudioCaptureOptions } from "livekit-client";

/* One microphone, processed once — the single source of truth for
   mic capture in the whole app (task 02 of the realtime voice
   chain: WebRTC echo cancellation + noise suppression).

   Every capture path MUST take its audio constraints from here so
   the three processing switches can never drift apart between
   call sites:

   - raw getUserMedia (demo-mode call capture, pre-call mic probe)
     uses MIC_AUDIO_CONSTRAINTS;
   - LiveKit capture (RoomOptions.audioCaptureDefaults and the
     explicit setMicrophoneEnabled options) uses
     MIC_AUDIO_CAPTURE_DEFAULTS — the same three flags, in the
     shape the LiveKit SDK expects.

   All three are EXPLICITLY true everywhere: echoCancellation (the
   browser's AEC removes the speaker's output from the mic signal,
   which is what keeps a loudspeaker call from feeding back),
   noiseSuppression (steady background noise is filtered before
   anyone hears or transcribes it) and autoGainControl (quiet and
   loud speakers land at a comparable level). Leaving any of them
   unset would hand the choice to browser defaults, which differ
   per browser — exactly the "one place on, one place off" split
   this module exists to prevent. */

/** getUserMedia shape: pass as `audio: MIC_AUDIO_CONSTRAINTS`. */
export const MIC_AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

/** LiveKit shape: RoomOptions.audioCaptureDefaults and the
    options argument of setMicrophoneEnabled. Same three flags. */
export const MIC_AUDIO_CAPTURE_DEFAULTS: AudioCaptureOptions = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

/* ---- The one shared mic track ----------------------------------
   A call captures the microphone exactly ONCE: LiveKit publishes
   that track (or, in demo mode, the local getUserMedia stream
   holds it), and CallScreen registers the resulting
   MediaStreamTrack here. Anything else that needs the caller's
   voice — the streaming speech recognition of later chain tasks
   (Deepgram Nova-3 / Groq Whisper) — MUST read the track from
   getSharedMicTrack() / getSharedMicStream() instead of calling
   getUserMedia again: a second, independently captured mic track
   would run outside the published track's echo-canceller
   reference and reintroduce the echo AEC just removed, besides
   double-prompting for the device on some browsers.

   The browser SpeechRecognition used for in-call captions when
   Deepgram is not configured is browser-internal (it never calls
   getUserMedia and exposes no track), so recognition itself
   neither reads nor disturbs this registry — but its RMS gate
   monitor (MicGateMonitor below) DOES read the shared stream
   from here, in parallel, purely to measure mic level. The
   Deepgram Nova-3 channel (chain task 03, client/src/deepgram.ts)
   consumes the track from here, exactly as this tap intended;
   the Groq backup channel of task 04 rides the same server
   relay off this same track. */

let sharedMicTrack: MediaStreamTrack | null = null;

/** Called by the call screen when its one mic track exists
    (after LiveKit publish, or after the demo-mode capture) and
    with null when the call's media is torn down. */
export function registerSharedMicTrack(track: MediaStreamTrack | null): void {
  sharedMicTrack = track;
}

/** The call's single published mic track, or null when no call
    media is live. Never captures anything itself. */
export function getSharedMicTrack(): MediaStreamTrack | null {
  return sharedMicTrack && sharedMicTrack.readyState === "live"
    ? sharedMicTrack
    : null;
}

/** The same track wrapped in a MediaStream, ready to feed an
    AudioContext / MediaRecorder consumer (the Deepgram / Groq
    streaming senders of later rounds). The wrapper holds the
    SAME track object — no clone, no second capture — so AEC
    processing applied at capture covers every consumer. */
export function getSharedMicStream(): MediaStream | null {
  const track = getSharedMicTrack();
  return track ? new MediaStream([track]) : null;
}

/* ---- RMS speech gate -------------------------------------------
   The volume floor every mic consumer must pass before audio is
   treated as speech (bug fix, 2026-12-03: captions appearing on
   their own while nobody was speaking). Room tone, fan noise,
   keyboard clatter and the faint residue echo cancellation
   leaves behind all sit far below real speech energy; without a
   gate, every one of those blocks was shipped to the recogniser,
   which happily hallucinated sentences out of them.

   The threshold is on the RMS of float samples in [-1, 1]:
   ordinary room silence measures ~0.001–0.008, speech at a
   normal distance ~0.03 and up, so 0.02 keeps a clear margin on
   both sides. Consumers feed each captured block through
   SpeechGate.pushSamples and only keep / forward the blocks it
   calls voiced; the short hangover keeps word tails (which dip
   under the floor for a few hundred ms) from being clipped. */

export const SPEECH_RMS_THRESHOLD = 0.02;

/** Root-mean-square level of a block of float PCM samples. */
export function rmsLevel(samples: ArrayLike<number>): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  // Stride-sample long blocks: the estimate is stable and the
  // tap runs per audio block on the main capture path.
  const stride = samples.length > 1024 ? 4 : 1;
  let n = 0;
  for (let i = 0; i < samples.length; i += stride) {
    const v = samples[i] ?? 0;
    sum += v * v;
    n++;
  }
  return n > 0 ? Math.sqrt(sum / n) : 0;
}

const GATE_HANGOVER_MS = 350;

/** Stateful per-consumer gate: pushSamples returns true while
    the input is speech-level, including a 350ms hangover after
    the last above-threshold block so an utterance's tail is
    never cut mid-word. */
export class SpeechGate {
  private voicedUntil = 0;

  pushSamples(samples: ArrayLike<number>, now: number = performance.now()): boolean {
    if (rmsLevel(samples) >= SPEECH_RMS_THRESHOLD) {
      this.voicedUntil = now + GATE_HANGOVER_MS;
    }
    return now <= this.voicedUntil;
  }

  reset(): void {
    this.voicedUntil = 0;
  }
}

/* ---- Live mic-level monitor for the browser-recognition path --
   SpeechRecognition exposes no audio and no level, so on its own
   it cannot tell speech from room tone — and its interim
   confidence is no substitute: on Chrome and Safari an interim
   result's confidence is ALWAYS 0 (an unset sentinel; confidence
   is only meaningful on final results), so a confidence filter
   lets every interim through. This monitor gives the browser
   path the same RMS gate the Deepgram path has: it taps the
   call's ONE shared mic stream (getSharedMicStream — the same
   track, no second capture) through an AnalyserNode, samples the
   level on a short interval and feeds every snapshot through a
   SpeechGate — the same SPEECH_RMS_THRESHOLD (0.02) and the same
   350ms hangover as deepgram.ts.

   Two questions, matching how the call screen consumes results:
   - isVoiced(): is the gate open RIGHT NOW (speech level, or
     inside the hangover tail)? Interim results are only shown
     while this is true.
   - takeUtteranceVoiced(): did the gate open at least once since
     the previous take? A final result is only shown when this
     answers yes — a final whose whole utterance stayed under the
     floor is a noise hallucination and is dropped. Taking resets
     the flag, so each final is judged on its own utterance.

   When no Web Audio API exists at all the monitor runs in
   passthrough (always voiced): a browser that cannot measure
   level must not lose captions entirely. A missing shared track
   is NOT passthrough — start() returns false and the caller
   retries, treating the gate as closed meanwhile. */

const GATE_SAMPLE_MS = 50;
const NO_SAMPLES: ArrayLike<number> = [];

export class MicGateMonitor {
  private gate = new SpeechGate();
  private ctx: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private timer: number | undefined = undefined;
  private buf: Float32Array | null = null;
  private utteranceVoiced = false;
  private passthrough = false;

  /** Starts sampling the shared mic stream. Returns false when
      no live shared track exists yet (the caller retries — the
      track lands a moment after the call's media is up). */
  start(): boolean {
    this.stop();
    const stream = getSharedMicStream();
    if (!stream) return false;
    const AC: typeof AudioContext | undefined =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AC) {
      this.passthrough = true;
      return true;
    }
    const ctx = new AC();
    this.ctx = ctx;
    void ctx.resume().catch(() => {});
    this.source = ctx.createMediaStreamSource(stream);
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.buf = new Float32Array(this.analyser.fftSize);
    this.source.connect(this.analyser);
    this.gate.reset();
    this.utteranceVoiced = false;
    this.timer = window.setInterval(() => this.sample(), GATE_SAMPLE_MS);
    return true;
  }

  private sample(): void {
    if (!this.analyser || !this.buf) return;
    this.analyser.getFloatTimeDomainData(this.buf);
    if (this.gate.pushSamples(this.buf)) this.utteranceVoiced = true;
  }

  /** Gate open right now? An empty push reads the gate's current
      state (hangover included) without feeding it new audio. */
  isVoiced(): boolean {
    if (this.passthrough) return true;
    if (!this.ctx) return false;
    return this.gate.pushSamples(NO_SAMPLES);
  }

  /** Did the gate open at least once since the last take?
      Taking resets the flag for the next utterance. */
  takeUtteranceVoiced(): boolean {
    if (this.passthrough) return true;
    const v = this.utteranceVoiced;
    this.utteranceVoiced = false;
    return v;
  }

  stop(): void {
    window.clearInterval(this.timer);
    this.timer = undefined;
    try {
      this.source?.disconnect();
    } catch {
      // Already disconnected.
    }
    this.source = null;
    this.analyser = null;
    this.buf = null;
    if (this.ctx) {
      const ctx = this.ctx;
      this.ctx = null;
      void ctx.close().catch(() => {});
    }
    this.passthrough = false;
    this.utteranceVoiced = false;
    this.gate.reset();
  }
}
