// Server-only OpenRouter transport. No provider error body or credential is
// logged or returned. A configured key never permits a paid model.
const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";
export const DEFAULT_OPENROUTER_MODEL = "google/gemma-4-26b-a4b-it:free";
export const OPENROUTER_ERRORS = {
  auth: "OpenRouter 密钥未获授权",
  credits: "OpenRouter 项目余额或免费用量受限",
  rate: "OpenRouter 免费额度或速率已达上限",
  noModel: "OpenRouter 免费模型暂不可用",
  paidModel: "OpenRouter 仅允许免费模型",
  timeout: "OpenRouter 翻译超时",
  network: "OpenRouter 暂时无法连接",
  failed: "OpenRouter 暂时无法翻译",
} as const;

export const openRouterKey = () => process.env.OPENROUTER_API_KEY?.trim() || "";
export const openRouterModel = () =>
  process.env.OPENROUTER_MODEL?.trim() || DEFAULT_OPENROUTER_MODEL;
export const isFreeOpenRouterModel = (m: string) =>
  m === "openrouter/free" || /^[a-z0-9._-]+\/[a-z0-9._-]+:free$/i.test(m);

type Result = { ok: boolean; configured: boolean; translation: string; error: string };
const failure = (error: string, configured = true): Result =>
  ({ ok: false, configured, translation: "", error });

const errorForStatus = (status: number) =>
  status === 401 || status === 403 ? OPENROUTER_ERRORS.auth
  : status === 402 ? OPENROUTER_ERRORS.credits
  : status === 429 ? OPENROUTER_ERRORS.rate
  : status === 404 || status === 503 ? OPENROUTER_ERRORS.noModel
  : OPENROUTER_ERRORS.failed;

export async function openRouterTranslate({
  text, from, to, hint, fast,
}: { text: string; from: "zh" | "vi"; to: "zh" | "vi"; hint: string; fast: boolean }): Promise<Result> {
  const key = openRouterKey();
  const model = openRouterModel();
  if (!key) return failure("OpenRouter 未配置", false);
  if (!isFreeOpenRouterModel(model)) return failure(OPENROUTER_ERRORS.paidModel);
  const language = { zh: "Chinese", vi: "Vietnamese" } as const;
  const timeout = AbortSignal.timeout(fast ? 6000 : 15000);
  try {
    const response = await fetch(ENDPOINT, {
      method: "POST",
      redirect: "error",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: `Translate from ${language[from]} to ${language[to]}. Output only the translation, with no explanation. Keep tone, names, numbers and formatting.${hint}` },
          { role: "user", content: text },
        ],
        stream: false,
        temperature: 0.15,
        max_tokens: fast ? 420 : 1600,
        provider: { data_collection: "deny" },
      }),
      signal: timeout,
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      return failure(errorForStatus(response.status));
    }
    const body = await response.json() as {
      error?: { code?: unknown };
      choices?: { finish_reason?: unknown; message?: { content?: unknown } }[];
    } | null;
    if (body?.error) {
      const status = Number(body.error.code);
      return failure(errorForStatus(status));
    }
    const choice = body?.choices?.[0];
    const answer = choice?.message?.content;
    if (choice?.finish_reason === "length" || choice?.finish_reason === "content_filter" ||
        typeof answer !== "string" || !answer.trim()) return failure(OPENROUTER_ERRORS.failed);
    return { ok: true, configured: true, translation: answer.trim(), error: "" };
  } catch {
    return failure(timeout.aborted ? OPENROUTER_ERRORS.timeout : OPENROUTER_ERRORS.network);
  }
}

let probeCache: { key: string; model: string; expires: number; promise: Promise<Result> } | undefined;
export function probeOpenRouter(): Promise<Result> {
  const key = openRouterKey();
  const model = openRouterModel();
  if (!key) return Promise.resolve(failure("OpenRouter 未配置", false));
  if (probeCache?.key === key && probeCache.model === model && probeCache.expires > Date.now()) {
    return probeCache.promise;
  }
  const promise = openRouterTranslate({ text: "你好", from: "zh", to: "vi", hint: "", fast: true })
    .then(result => {
      if (!result.ok) return result;
      const output = result.translation.normalize("NFD").replace(/\p{Mark}/gu, "").toLowerCase();
      return /\bchao\b/.test(output) && !/\p{Script=Han}/u.test(result.translation)
        ? { ...result, translation: "" } : failure(OPENROUTER_ERRORS.failed);
    });
  probeCache = { key, model, expires: Date.now() + 120_000, promise };
  return promise;
}
