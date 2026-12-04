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
const MIN_CHUNK_SEC = 0.3;
const MAX_BUFFER_SEC = 5;
const REQUEST_TIMEOUT_MS = 14_000;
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
  private worklet: AudioWorkletNode | null = null;
  private request: AbortController | null = null;
  private generation = 0;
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
    let ctx: AudioContext;
    try {
      ctx = new AC();
      this.ctx = ctx;
      this.source = ctx.createMediaStreamSource(stream);
      void ctx.resume().catch(() => {});
    } catch {
      this.fail();
      return true;
    }
    const generation = this.generation;
    void this.attachCapture(ctx, generation);
    this.timer = window.setInterval(() => void this.tick(), 300);
    return true;
  }

  private async attachCapture(ctx: AudioContext, generation: number): Promise<void> {
    if (ctx.audioWorklet && typeof AudioWorkletNode !== "undefined") {
      try {
        await ctx.audioWorklet.addModule(new URL("./mic-capture.worklet.js?no-inline", import.meta.url));
        if (this.generation !== generation || this.stopped) return;
        const worklet = new AudioWorkletNode(ctx, "yueliao-caption-capture");
        this.worklet = worklet;
        worklet.port.onmessage = ({ data }: MessageEvent<unknown>) => {
          if (data instanceof Float32Array) this.capture(data, ctx.sampleRate, generation);
        };
        this.source?.connect(worklet);
        worklet.connect(ctx.destination);
        return;
      } catch {
        if (generation !== this.generation || this.stopped) return;
        this.worklet?.port.close();
        this.worklet?.disconnect();
        this.worklet = null;
        // Older/iOS webviews may lack a usable module loader; keep captions.
      }
    }
    if (this.generation !== generation || this.stopped) return;
    try {
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      this.processor = processor;
      processor.onaudioprocess = (event) => {
        this.capture(event.inputBuffer.getChannelData(0), ctx.sampleRate, generation);
      };
      this.source?.connect(processor);
      processor.connect(ctx.destination);
    } catch {
      this.fail();
    }
  }

  private capture(samples: Float32Array, rate: number, generation: number): void {
    if (this.stopped || generation !== this.generation || !this.gate.pushSamples(samples)) return;
    // Store only voiced PCM (and gate hangover). If the provider stalls,
    // drop the oldest queued input rather than relaying stale speech later.
    this.buffer.push(samples.slice());
    this.buffered += samples.length;
    while (this.buffered > rate * MAX_BUFFER_SEC && this.buffer.length > 1) {
      this.buffered -= this.buffer.shift()?.length ?? 0;
    }
    let sum = 0;
    for (let i = 0; i < samples.length; i += 4) {
      const value = samples[i] ?? 0;
      sum += value * value;
    }
    if (Math.sqrt(sum / Math.max(1, Math.ceil(samples.length / 4))) > SILENCE_RMS) {
      this.lastSpeechAt = performance.now();
    }
  }

  private fail(): void {
    const onError = this.cb?.onError;
    this.stop();
    onError?.();
  }

  private async tick(): Promise<void> {
    if (this.stopped || !this.ctx || this.request) return;
    const generation = this.generation;
    const now = performance.now();
    const rate = this.ctx.sampleRate;
    const sec = this.buffered / rate;
    const paused = this.lastSpeechAt > 0 && now - this.lastSpeechAt > SILENCE_FLUSH_MS;
    const sendChunk = sec >= MIN_CHUNK_SEC && (sec * 1000 >= CHUNK_MS || paused);
    // A pending paused tail must be sent before marking the phrase final.
    if (this.pendingText && (
      (paused && !sendChunk) ||
      (this.utteranceStart > 0 && now - this.utteranceStart > MAX_UTTERANCE_MS)
    )) {
      const text = this.pendingText;
      this.pendingText = "";
      this.utteranceStart = 0;
      this.cb?.onFinal(text);
    }
    if (!sendChunk || this.stopped || generation !== this.generation) return;
    const merged = new Float32Array(this.buffered);
    let off = 0;
    for (const part of this.buffer) {
      merged.set(part, off);
      off += part.length;
    }
    this.buffer = [];
    this.buffered = 0;
    const audio_base64 = encodeWavBase64(merged, rate);
    const request = new AbortController();
    this.request = request;
    const timeout = window.setTimeout(() => request.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await api.transcribeSpeech({
        audio_base64,
        content_type: "audio/wav",
        language: this.lang,
        purpose: "call",
      }, { signal: request.signal });
      if (this.stopped || this.generation !== generation) return;
      if (!res.configured) {
        // The key vanished server-side mid-call: this channel is
        // done; the screen falls back instead of retrying forever.
        this.fail();
        return;
      }
      if (!res.ok) {
        this.failures++;
        if (this.failures >= 3) {
          this.fail();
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
      if (this.stopped || this.generation !== generation) return;
      this.failures++;
      if (this.failures >= 3) {
        this.fail();
      }
    } finally {
      window.clearTimeout(timeout);
      if (this.request === request) this.request = null;
    }
  }

  stop(): void {
    this.generation++;
    this.stopped = true;
    this.request?.abort();
    this.request = null;
    if (this.worklet) {
      this.worklet.port.close();
      this.worklet.disconnect();
      this.worklet = null;
    }
    if (this.processor) this.processor.onaudioprocess = null;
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
    const text = this.pendingText;
    const onFinal = this.cb?.onFinal;
    this.pendingText = "";
    this.cb = null;
    if (text) onFinal?.(text);
  }
}
