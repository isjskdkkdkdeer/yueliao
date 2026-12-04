import { ZAI_ERRORS } from "./translation-errors.js";
export { ZAI_ERRORS } from "./translation-errors.js";
// Z.AI international standard API. The single supported model is the
// free GLM-4.7-Flash, not FlashX, and the host cannot be overridden.
const ENDPOINT = "https://api.z.ai/api/paas/v4/chat/completions";
export const ZAI_MODEL = "glm-4.7-flash";
export const zaiKey = () => process.env.ZAI_API_KEY?.trim() || "";


type Result = { ok: boolean; configured: boolean; translation: string; error: string };
type Input = { text: string; from: "zh" | "vi"; to: "zh" | "vi"; hint: string; fast: boolean };
const failure = (error: string, configured = true): Result => ({
  ok: false, configured, translation: "", error,
});

export async function zaiTranslate(args: Input): Promise<Result> {
  const key = zaiKey();
  if (!key) return failure("Z.AI 国际版未配置", false);
  const language = { zh: "Chinese", vi: "Vietnamese" } as const;
  const signal = AbortSignal.timeout(args.fast ? 6000 : 15000);
  try {
    const response = await fetch(ENDPOINT, {
      method: "POST",
      redirect: "error",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: ZAI_MODEL,
        messages: [
          { role: "system", content: `Translate from ${language[args.from]} to ${language[args.to]}. Output only the translation. Preserve tone, names, numbers and formatting.${args.hint}` },
          { role: "user", content: args.text },
        ],
        stream: false,
        thinking: { type: "disabled" },
        max_tokens: args.fast ? 420 : 1600,
      }),
      signal,
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      const code = response.status;
      return failure(code === 401 || code === 403 ? ZAI_ERRORS.auth
        : code === 429 || code === 402 ? ZAI_ERRORS.rate
        : code === 404 || code === 503 ? ZAI_ERRORS.noModel : ZAI_ERRORS.failed);
    }
    const payload = await response.json() as {
      error?: unknown; choices?: { finish_reason?: string; message?: { content?: unknown } }[];
    } | null;
    const choice = payload?.choices?.[0];
    const answer = choice?.message?.content;
    if (payload?.error || choice?.finish_reason === "length" || choice?.finish_reason === "content_filter" ||
        typeof answer !== "string" || !answer.trim()) return failure(ZAI_ERRORS.failed);
    return { ok: true, configured: true, translation: answer.trim(), error: "" };
  } catch {
    return failure(signal.aborted ? ZAI_ERRORS.timeout : ZAI_ERRORS.network);
  }
}

let cache: { key: string; until: number; promise: Promise<Result> } | undefined;
export function probeZai() {
  const key = zaiKey();
  if (!key) return Promise.resolve(failure("Z.AI 国际版未配置", false));
  if (cache?.key === key && cache.until > Date.now()) return cache.promise;
  const promise = zaiTranslate({ text: "你好", from: "zh", to: "vi", hint: "", fast: true })
    .then(result => {
      if (!result.ok) return result;
      const answer = result.translation.normalize("NFD").replace(/\p{Mark}/gu, "").toLowerCase();
      return /\bchao\b/.test(answer) && !/\p{Script=Han}/u.test(result.translation)
        ? { ...result, translation: "" } : failure(ZAI_ERRORS.failed);
    });
  cache = { key, until: Date.now() + 120_000, promise };
  return promise;
}
