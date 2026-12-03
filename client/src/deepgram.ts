import { bytesToBase64 } from "./rpc";
import { api } from "./api";
import { getSharedMicStream, SpeechGate } from "./mic";

/* Server-relay caption source (realtime voice chain, tasks 03/04).

   The platform's action runtime has no WebSocket endpoint, so the
   relay is chunked: this module taps the call's ONE shared mic
   track (mic.ts — never a second getUserMedia capture, so the
   AEC reference stays intact), slices the audio into ~2.5s WAV
   chunks and posts each to the `transcribeSpeech` action. The
   server forwards it to Deepgram Nova-3 (primary) with automatic
   failover to Groq Whisper (backup, task 04) using API keys held
   server-side only (each key in the server settings store or the
   server environment); no key ever reaches this client, and the
   failover is invisible here — a chunk either comes back with a
   transcript or, when every configured channel failed, as an
   error this module counts towards the browser-recogniser
   fallback.

   Result mapping onto the call screen's existing caption
   pipeline, mirroring the browser SpeechRecognition behaviour:
   - every chunk transcript EXTENDS the interim caption at once
     (原文立即显示） via onInterim;
   - a pause in speech (or a long utterance) closes the sentence
     via onFinal, which is what gets translated with record=true,
     broadcast to the peer and written to history.
   Chunk transcripts are real Deepgram output for the audio that
   was actually sent — nothing here synthesises interim text. */

const TARGET_RATE = 16000;
const CHUNK_MS = 2500;
const MIN_CHUNK_SEC = 0.5;
const SILENCE_RMS = 0.012;
const SILENCE_FLUSH_MS = 900;
const MAX_UTTERANCE_MS = 6000;
/* Confidence floor for a chunk transcript to become a caption
   (bug fix, 2026-12-03). Every chunk transcript here is an
   INTERIM result — it extends the provisional caption — and the
   recognisers' noise hallucinations (sentences "heard" in room
   tone or echo residue) come back with markedly lower
   confidence than real speech. A chunk whose reported
   confidence falls under this floor is dropped whole: it never
   extends the interim and never joins a final. -1 means the
   serving channel reported no confidence (Groq without
   segments); unreported is kept, as before. */
const MIN_CHUNK_CONFIDENCE = 0.5;

export interface DeepgramCallbacks {
  onInterim: (text: string) => void;
  onFinal: (text: string) => void;
  /** The channel itself failed (no shared track, Deepgram
      unreachable / rejected repeatedly). The call screen falls
      back to browser SpeechRecognition when this fires. */
  onError: () => void;
}

/* Float32 PCM at the context rate -> 16kHz mono WAV (base64).
   Downsample by averaging each source block, clamp to int16. */
function encodeWavBase64(samples: Float32Array, srcRate: number): string {
  const ratio = srcRate / TARGET_RATE;
  const outLen = Math.max(1, Math.floor(samples.length / ratio));
  const pcm = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(samples.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let n = 0;
    for (let j = start; j < end; j++) {
      sum += samples[j] ?? 0;
      n++;
    }
    const v = n > 0 ? sum / n : 0;
    pcm[i] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
  }
  const bytes = new Uint8Array(44 + pcm.length * 2);
  const view = new DataView(bytes.buffer);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + pcm.length * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, TARGET_RATE, true);
  view.setUint32(28, TARGET_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) view.setInt16(44 + i * 2, pcm[i] ?? 0, true);
  return bytesToBase64(bytes);
}

export class DeepgramStreamer {
  private ctx: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private timer: number | undefined = undefined;
  private buffer: Float32Array[] = [];
  private buffered = 0;
  private pendingText = "";
  private utteranceStart = 0;
  private lastSpeechAt = 0;
  private failures = 0;
  private stopped = true;
  private lang: "zh" | "vi" = "zh";
  private cb: DeepgramCallbacks | null = null;
  /* RMS speech gate (mic.ts): audio blocks that never reach
     speech level — silence, room tone, echo residue — are not
     buffered at all, so they are never shipped to the
     recogniser. This is the first line of defence against
     captions appearing while nobody is speaking. */
  private gate = new SpeechGate();

  /** Starts tapping the shared mic track. Returns false when no
      live track exists yet (the caller retries — the track lands
      a moment after the call screen mounts). */
  start(lang: "zh" | "vi", cb: DeepgramCallbacks): boolean {
    this.stop();
    const stream = getSharedMicStream();
    if (!stream) return false;
    const AC: typeof AudioContext | undefined =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AC) {
      cb.onError();
      return true;
    }
    this.lang = lang;
    this.cb = cb;
    this.stopped = false;
    this.pendingText = "";
    this.failures = 0;
    this.buffer = [];
    this.buffered = 0;
    this.lastSpeechAt = 0;
    this.utteranceStart = 0;
    this.gate.reset();
    const ctx = new AC();
    this.ctx = ctx;
    void ctx.resume().catch(() => {});
    this.source = ctx.createMediaStreamSource(stream);
    // ScriptProcessor is deprecated but is the only capture tap
    // available without a separate worklet module in this build;
    // it runs on the shared track and captures nothing new.
    this.processor = ctx.createScriptProcessor(4096, 1, 1);
    this.processor.onaudioprocess = (e) => {
      if (this.stopped) return;
      const data = e.inputBuffer.getChannelData(0);
      const copy = new Float32Array(data.length);
      copy.set(data);
      // RMS gate: a block that is not speech-level (and not the
      // hangover tail of one that was) is dropped here — never
      // buffered, never sent to the recogniser.
      if (!this.gate.pushSamples(copy)) return;
      this.buffer.push(copy);
      this.buffered += copy.length;
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) {
        const v = data[i] ?? 0;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / Math.max(1, Math.ceil(data.length / 4)));
      if (rms > SILENCE_RMS) this.lastSpeechAt = performance.now();
    };
    this.source.connect(this.processor);
    this.processor.connect(ctx.destination);
    this.timer = window.setInterval(() => void this.tick(), 600);
    return true;
  }

  private async tick(): Promise<void> {
    if (this.stopped || !this.ctx) return;
    const now = performance.now();
    // Sentence boundary: speech paused, or the utterance ran long.
    if (
      this.pendingText &&
      ((this.lastSpeechAt > 0 && now - this.lastSpeechAt > SILENCE_FLUSH_MS) ||
        (this.utteranceStart > 0 && now - this.utteranceStart > MAX_UTTERANCE_MS))
    ) {
      const text = this.pendingText;
      this.pendingText = "";
      this.utteranceStart = 0;
      this.cb?.onFinal(text);
    }
    const rate = this.ctx.sampleRate;
    const sec = this.buffered / rate;
    if (sec < MIN_CHUNK_SEC) return;
    // Send full chunks as they fill; on a speech pause send the
    // partial tail too, so a short sentence never sits unsent.
    const paused =
      this.lastSpeechAt > 0 && now - this.lastSpeechAt > SILENCE_FLUSH_MS;
    if (sec * 1000 < CHUNK_MS && !paused) return;
    const merged = new Float32Array(this.buffered);
    let off = 0;
    for (const part of this.buffer) {
      merged.set(part, off);
      off += part.length;
    }
    this.buffer = [];
    this.buffered = 0;
    const audio_base64 = encodeWavBase64(merged, rate);
    try {
      const res = await api.transcribeSpeech({
        audio_base64,
        content_type: "audio/wav",
        language: this.lang,
        purpose: "call",
      });
      if (this.stopped) return;
      if (!res.configured) {
        // The key vanished server-side mid-call: this channel is
        // done; the screen falls back instead of retrying forever.
        this.cb?.onError();
        this.stop();
        return;
      }
      if (!res.ok) {
        this.failures++;
        if (this.failures >= 3) {
          this.cb?.onError();
          this.stop();
        }
        return;
      }
      this.failures = 0;
      const text = res.transcript.trim();
      if (!text) return;
      // Low-confidence interim filter: a chunk transcript the
      // recogniser itself barely believes is how room noise
      // becomes a phantom caption; it is dropped before it can
      // extend the interim or accumulate into a final.
      if (res.confidence >= 0 && res.confidence < MIN_CHUNK_CONFIDENCE) return;
      if (!this.pendingText) this.utteranceStart = performance.now();
      this.pendingText = this.pendingText
        ? `${this.pendingText} ${text}`
        : text;
      this.cb?.onInterim(this.pendingText);
    } catch {
      if (this.stopped) return;
      this.failures++;
      if (this.failures >= 3) {
        this.cb?.onError();
        this.stop();
      }
    }
  }

  stop(): void {
    this.stopped = true;
    window.clearInterval(this.timer);
    this.timer = undefined;
    try {
      this.processor?.disconnect();
    } catch {
      // Already disconnected.
    }
    try {
      this.source?.disconnect();
    } catch {
      // Already disconnected.
    }
    this.processor = null;
    this.source = null;
    if (this.ctx) {
      const ctx = this.ctx;
      this.ctx = null;
      void ctx.close().catch(() => {});
    }
    this.buffer = [];
    this.buffered = 0;
    // A half-finished sentence still lands as a final caption,
    // like SpeechRecognition's last result before stop().
    if (this.pendingText && this.cb) {
      const text = this.pendingText;
      this.pendingText = "";
      this.cb.onFinal(text);
    }
    this.cb = null;
  }
}
