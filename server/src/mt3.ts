import { MT3_ERRORS } from "./translation-errors.js";
export { MT3_ERRORS } from "./translation-errors.js";
// Local MT3 translation router (Hy-MT3, served by yl-mt3-router-r1).
// No key, no quota: the router runs on this machine and exposes
// GET /health and POST /translate { text, from, to, fast }.
// Configured only when YUELIAO_MT3_URL is set to a loopback URL;
// blank or non-loopback = channel off.
export const mt3Url = () => process.env.YUELIAO_MT3_URL?.trim() || "";
export const mt3Base = () => {
  const url = mt3Url();
  return /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(url) ? url : "";
};

type Result = { ok: boolean; configured: boolean; translation: string; error: string };
type Input = { text: string; from: "zh" | "vi"; to: "zh" | "vi"; hint: string; fast: boolean };
const failure = (error: string, configured = true): Result => ({
  ok: false, configured, translation: "", error,
});

/* MT3 circuit breaker — the same failover shape as the STT router
   (STT_RETRY_AFTER_MS in actions.ts): after N consecutive failures
   the channel is skipped for a cooldown instead of paying a doomed
   call (up to 11s) for every sentence, then probed again. The
   breaker lives here so every mt3Translate caller — including the
   privileged handler — shares it. The health probe never touches
   it: probing is the status page's read-only check, not traffic. */
const MT3_BREAKER_FAILURES = 3;
const MT3_BREAKER_COOLDOWN_MS = 60_000;
const mt3Breaker = { failures: 0, skipUntil: 0 };

/* Test/diagnostics view of the breaker (failures since the last
   success, and when the cooldown ends — 0 when it is closed). */
export function mt3BreakerState(): { failures: number; coolingUntil: number } {
  return { failures: mt3Breaker.failures, coolingUntil: mt3Breaker.skipUntil };
}

/* Tests only: a tripped breaker would otherwise stay open for the
   rest of the process. Production never calls this. */
export function resetMt3BreakerForTests(): void {
  mt3Breaker.failures = 0;
  mt3Breaker.skipUntil = 0;
}

function noteMt3Failure(): void {
  mt3Breaker.failures += 1;
  if (mt3Breaker.failures >= MT3_BREAKER_FAILURES && mt3Breaker.skipUntil <= Date.now()) {
    mt3Breaker.skipUntil = Date.now() + MT3_BREAKER_COOLDOWN_MS;
    console.warn(JSON.stringify({
      event: "mt3_circuit_open",
      failures: mt3Breaker.failures,
      coolingMs: MT3_BREAKER_COOLDOWN_MS,
    }));
  }
}

function noteMt3Success(): void {
  const wasCooling = mt3Breaker.skipUntil > Date.now();
  mt3Breaker.failures = 0;
  mt3Breaker.skipUntil = 0;
  if (wasCooling) console.log(JSON.stringify({ event: "mt3_circuit_closed" }));
}

export async function mt3Translate(args: Input): Promise<Result> {
  const base = mt3Base();
  if (!base) return failure(MT3_ERRORS.notConfigured, false);
  if (Date.now() < mt3Breaker.skipUntil) return failure(MT3_ERRORS.unavailable);
  const signal = AbortSignal.timeout(args.fast ? 4500 : 11000);
  try {
    const response = await fetch(`${base}/translate`, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      // No glossary hint: the MT3 router takes plain text only.
      body: JSON.stringify({ text: args.text, from: args.from, to: args.to, fast: args.fast }),
      signal,
    });
    if (!response.ok || response.headers.get("x-yueliao-local-engine") !== "mt3") {
      void response.body?.cancel().catch(() => {});
      noteMt3Failure();
      return failure(MT3_ERRORS.unavailable);
    }
    const payload = await response.json() as { translation?: unknown } | null;
    const translation = payload?.translation;
    if (typeof translation !== "string" || !translation.trim()) {
      noteMt3Failure();
      return failure(MT3_ERRORS.failed);
    }
    noteMt3Success();
    return { ok: true, configured: true, translation: translation.trim(), error: "" };
  } catch {
    noteMt3Failure();
    return failure(signal.aborted ? MT3_ERRORS.timeout : MT3_ERRORS.network);
  }
}

export async function probeMt3(): Promise<Result> {
  const base = mt3Base();
  if (!base) return Promise.resolve(failure(MT3_ERRORS.notConfigured, false));
  try {
    const response = await fetch(`${base}/health`, {
      signal: AbortSignal.timeout(750),
      redirect: "error",
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      return failure(MT3_ERRORS.unavailable);
    }
    const payload = await response.json() as { engine?: unknown; ok?: unknown; loaded?: unknown } | null;
    return payload?.engine === "mt3" && payload?.ok === true && payload?.loaded === true
      ? { ok: true, configured: true, translation: "", error: "" }
      : failure(MT3_ERRORS.unavailable);
  } catch {
    return failure(MT3_ERRORS.network);
  }
}
