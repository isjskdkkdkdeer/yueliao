// Shared Gemini transport for translation, structured inference and diagnostics.
// No provider bodies, API keys or user prompts are ever embedded in errors.
const MODELS = "https://generativelanguage.googleapis.com/v1beta/models";
export const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";

export function geminiKey(): string {
  return process.env.GEMINI_API_KEY?.trim() ||
    process.env.GOOGLE_API_KEY?.trim() ||
    process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() || "";
}

export function geminiModel(): string {
  return process.env.GEMINI_MODEL?.trim().replace(/^models\//, "") ||
    DEFAULT_GEMINI_MODEL;
}

function statusError(status: number): Error {
  if (status === 401 || status === 403) return new Error(`Gemini 鉴权失败（${status}）`);
  if (status === 404) return new Error("找不到配置的 Gemini 模型（404）");
  if (status === 429) return new Error("Gemini 限流或额度已用尽（429）");
  return new Error(`Gemini 返回 ${status}`);
}

export async function generateGemini(
  { prompt, system, timeoutMs, json, maxOutputTokens }: {
    prompt: string;
    system?: string;
    timeoutMs: number;
    json?: boolean;
    maxOutputTokens?: number;
  },
  config = { key: geminiKey(), model: geminiModel() },
): Promise<string> {
  if (!config.key) throw new Error("Gemini 未配置");
  const timeout = Number.isFinite(timeoutMs) ? Math.min(60_000, Math.max(1, timeoutMs)) : 30_000;
  const signal = AbortSignal.timeout(timeout);
  let res: Response;
  try {
    res = await fetch(`${MODELS}/${encodeURIComponent(config.model)}:generateContent`, {
      method: "POST",
      headers: { "x-goog-api-key": config.key, "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
        generationConfig: {
          temperature: 0.2,
          ...(json ? { responseMimeType: "application/json" } : {}),
          ...(maxOutputTokens ? { maxOutputTokens } : {}),
        },
      }),
      signal,
    });
  } catch {
    throw new Error(signal.aborted ? "Gemini 请求超时" : "Gemini 连接失败");
  }
  if (!res.ok) {
    void res.body?.cancel().catch(() => {});
    throw statusError(res.status);
  }
  let root: { candidates?: { content?: { parts?: { text?: unknown; thought?: unknown }[] } }[] } | null;
  try {
    root = await res.json() as typeof root;
  } catch {
    throw new Error(signal.aborted ? "Gemini 请求超时" : "Gemini 返回格式无效");
  }
  const parts = root?.candidates?.[0]?.content?.parts;
  const answer = (Array.isArray(parts) ? parts : [])
    .map((p) => p && !p.thought && typeof p.text === "string" ? p.text : "")
    .join("").trim();
  if (!answer) throw new Error("Gemini 返回空内容");
  return answer;
}

// Only called by settings diagnostics. Check the exact configured model using
// a tiny synthetic translation (never user data); share pending work and cache
// outcomes by key/model to keep refetches from spending generation quota.
type Probe = { key: string; model: string; until: number; result: Promise<boolean> };
let recentProbe: Probe | undefined;
export function probeGeminiModel(): Promise<boolean> {
  const key = geminiKey();
  const model = geminiModel();
  if (!key) return Promise.resolve(false);
  if (recentProbe?.key === key && recentProbe.model === model && recentProbe.until > Date.now()) {
    return recentProbe.result;
  }
  const result = generateGemini({
    prompt: "Chinese to Vietnamese: 你好",
    system: "Output only a common Vietnamese greeting equivalent to 你好. No explanation.",
    timeoutMs: 8000,
    maxOutputTokens: 64,
  }, { key, model }).then((answer) => {
    const normalized = answer.normalize("NFD").replace(/\p{Mark}/gu, "").toLowerCase();
    return /\bchao\b/.test(normalized) && !/\p{Script=Han}/u.test(answer);
  }, () => false);
  recentProbe = { key, model, until: Date.now() + 300_000, result };
  return result;
}
