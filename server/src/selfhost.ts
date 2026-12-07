import { SELFHOST_ERRORS } from "./translation-errors.js";
export { SELFHOST_ERRORS } from "./translation-errors.js";
// Self-hosted translation service (local M2M100 418M int8 via CTranslate2).
// No key, no quota: the service runs on this machine (or another host the
// server can reach) and exposes POST /translate { text, from, to }.
// Configured only when SELFHOST_TRANSLATE_URL is set; blank = channel off.
export const selfhostUrl = () => process.env.SELFHOST_TRANSLATE_URL?.trim() || "";

type Result = { ok: boolean; configured: boolean; translation: string; error: string };
type Input = { text: string; from: "zh" | "vi"; to: "zh" | "vi"; hint: string; fast: boolean };
const failure = (error: string, configured = true): Result => ({
  ok: false, configured, translation: "", error,
});

export async function selfhostTranslate(args: Input): Promise<Result> {
  const base = selfhostUrl();
  if (!base) return failure(SELFHOST_ERRORS.notConfigured, false);
  const signal = AbortSignal.timeout(args.fast ? 6000 : 15000);
  try {
    const response = await fetch(`${base.replace(/\/+$/, "")}/translate`, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      // No glossary hint: M2M100 takes plain text only.
      body: JSON.stringify({ text: args.text, from: args.from, to: args.to }),
      signal,
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      return failure(SELFHOST_ERRORS.unavailable);
    }
    const payload = await response.json() as { translation?: unknown } | null;
    const translation = payload?.translation;
    if (typeof translation !== "string" || !translation.trim()) return failure(SELFHOST_ERRORS.failed);
    return { ok: true, configured: true, translation: translation.trim(), error: "" };
  } catch {
    return failure(signal.aborted ? SELFHOST_ERRORS.timeout : SELFHOST_ERRORS.network);
  }
}

let cache: { url: string; until: number; promise: Promise<Result> } | undefined;
export function probeSelfhost() {
  const url = selfhostUrl();
  if (!url) return Promise.resolve(failure(SELFHOST_ERRORS.notConfigured, false));
  if (cache?.url === url && cache.until > Date.now()) return cache.promise;
  const promise = selfhostTranslate({ text: "你好", from: "zh", to: "vi", hint: "", fast: true })
    .then(result => {
      if (!result.ok) return result;
      const answer = result.translation.normalize("NFD").replace(/\p{Mark}/gu, "").toLowerCase();
      return /\bchao\b/.test(answer) && !/\p{Script=Han}/u.test(result.translation)
        ? { ...result, translation: "" } : failure(SELFHOST_ERRORS.failed);
    });
  cache = { url, until: Date.now() + 120_000, promise };
  return promise;
}
