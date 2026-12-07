declare module "*.css";
declare module "*.jpg";

// Web Speech API (SpeechRecognition) — not in the standard TS DOM lib.
// Used by the call screen's live-translation captions; availability is
// detected at runtime and the UI degrades to typed captions when absent.
interface SpeechRecognitionAlternativeLike {
  readonly transcript: string;
  /* The engine's confidence (0..1) for this alternative. Real
     engines report it on interim results too; 0 means the engine
     did not report one for this result. */
  readonly confidence: number;
}
interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  item(index: number): SpeechRecognitionAlternativeLike;
  [index: number]: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionResultListLike {
  readonly length: number;
  item(index: number): SpeechRecognitionResultLike;
  [index: number]: SpeechRecognitionResultLike;
}
interface SpeechRecognitionEventLike extends Event {
  readonly resultIndex: number;
  readonly results: SpeechRecognitionResultListLike;
}
interface SpeechRecognitionErrorEventLike extends Event {
  readonly error: string;
}
interface SpeechRecognitionLike extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
interface Window {
  SpeechRecognition?: new () => SpeechRecognitionLike;
  webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  // Telegram Mini App bridge: present only when the page runs
  // inside Telegram. `initData` is the signed query string
  // Telegram generated for this user; the server verifies it.
  Telegram?: { WebApp?: { initData?: string } };
}
