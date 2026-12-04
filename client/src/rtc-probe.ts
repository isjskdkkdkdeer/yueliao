// HTTP response time is not WebRTC latency or packet loss. Browsers
// deliberately cannot tell CORS rejection apart from some network failures.
export type RtcProbeResult =
  | { kind: "response"; status: number; ms: number }
  | { kind: "timeout" | "canceled" | "unknown" | "invalid" };

export function callProbeEndpoint(wsUrl: string): URL | null {
  try {
    const parsed = new URL(wsUrl);
    if (parsed.protocol !== "wss:" || parsed.username || parsed.password) return null;
    return new URL("/settings/regions", `https://${parsed.host}`);
  } catch {
    return null;
  }
}

export async function probeCallService(
  endpoint: URL,
  parent: AbortSignal,
  timeoutMs = 3500,
): Promise<RtcProbeResult> {
  if (parent.aborted) return { kind: "canceled" };
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password) return { kind: "invalid" };
  const cancel = new AbortController();
  const onAbort = () => cancel.abort();
  parent.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(onAbort, timeoutMs);
  const started = performance.now();
  try {
    const response = await fetch(endpoint, {
      signal: cancel.signal, cache: "no-store", credentials: "omit",
      redirect: "error", mode: "cors", referrerPolicy: "no-referrer",
    });
    if (parent.aborted) return { kind: "canceled" };
    if (response.type === "opaque" || response.status === 0) return { kind: "unknown" };
    void response.body?.cancel().catch(() => {});
    return { kind: "response", status: response.status, ms: Math.round(performance.now() - started) };
  } catch {
    if (parent.aborted) return { kind: "canceled" };
    return { kind: cancel.signal.aborted ? "timeout" : "unknown" };
  } finally {
    clearTimeout(timer);
    parent.removeEventListener("abort", onAbort);
  }
}
