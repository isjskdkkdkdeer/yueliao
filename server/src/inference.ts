// Gemini-backed `InferenceClient` for the standalone YueLiao server.
//
// Keyed path: POST
// https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent
// with the key in the `x-goog-api-key` header and
// `generationConfig.responseMimeType: "application/json"`, then
// `schema.parse` on the parsed JSON content. Key: GEMINI_API_KEY
// (GOOGLE_API_KEY / GOOGLE_GENERATIVE_AI_API_KEY accepted as
// aliases). Model: GEMINI_MODEL, else "gemini-2.0-flash" (Google AI
// Studio free tier).
//
// NO-KEY FALLBACK (demo / no-key mode): when no Gemini key is set
// the network is never called. The app must stay fully usable with zero
// keys, so `complete()` answers from local fallbacks for the three
// schemas the actions actually use:
//   - `{ translation: string }` — a small built-in zh<->vi phrasebook,
//     reused from the old standalone package
//     (`~/workspace/yueliao-source/server/src/index.js`, same phrases
//     and semantics: exact-phrase hit, otherwise the original text
//     unchanged). This is what keeps chat translation working with no key.
//   - `{ reply: string }` — a plain message saying the AI assistant
//     needs GEMINI_API_KEY.
//   - `{ summary, decisions, actions, numbers }` (call notes) — an
//     explicit "cannot generate" summary with empty lists; call notes
//     are never invented.
// Anything else throws: there is no honest demo answer for it.

import { z } from "zod";
import type { InferenceClient, InferenceCompleteOptions } from "./sdk.js";

const GEMINI_URL_BASE =
  "https://generativelanguage.googleapis.com/v1beta/models";
const DEFAULT_MODEL = "gemini-2.0-flash";
const NO_KEY_ASSISTANT_REPLY =
  "未配置 GEMINI_API_KEY，AI 助手暂不可用。请在服务器环境变量中设置 GEMINI_API_KEY 后重试。";
const NO_KEY_NOTE_SUMMARY = "未配置 GEMINI_API_KEY，无法生成通话笔记。";

function geminiKey(): string {
  return (
    process.env.GEMINI_API_KEY?.trim() ||
    process.env.GOOGLE_API_KEY?.trim() ||
    process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() ||
    ""
  );
}

function geminiModel(): string {
  return process.env.GEMINI_MODEL?.trim() || DEFAULT_MODEL;
}

/* Demo phrasebook — same list and semantics as the old standalone
   package: exact-phrase lookup only, no fuzzy matching, no invented
   translations. A miss returns the original text unchanged. */
const PHRASEBOOK = new Map<string, string>([
  ["你好", "Xin chào"],
  ["谢谢", "Cảm ơn"],
  ["再见", "Tạm biệt"],
  ["这批货明天发", "Lô hàng này sẽ gửi đi vào ngày mai"],
  ["你好，这批货明天下午可以发货吗？", "Xin chào, lô hàng này có thể gửi đi vào chiều mai không?"],
  ["这批货质量很好，请放心。", "Lô hàng này chất lượng rất tốt, xin hãy yên tâm."],
  ["明天见", "Hẹn gặp lại ngày mai"],
  ["多少钱", "Bao nhiêu tiền?"],
  ["Xin chào", "你好"],
  ["Cảm ơn", "谢谢"],
  ["Tạm biệt", "再见"],
]);

/** Keys of a top-level Zod object schema, or [] when it is not one. */
function objectSchemaKeys(schema: z.ZodType): string[] {
  const def = (
    schema as unknown as {
      _zod?: { def?: { type?: string; shape?: Record<string, unknown> } };
    }
  )._zod?.def;
  if (!def || def.type !== "object" || !def.shape) return [];
  return Object.keys(def.shape);
}

/**
 * Recover the source sentence from a translation prompt. The actions
 * build exactly two shapes: fast — `"<Lang> to <Lang>: <text>"` — and
 * full — `"Translate from <Lang> to <Lang>: <text>"`. Anything else is
 * returned as-is; the phrasebook lookup then simply misses and the
 * original text is returned unchanged.
 */
function extractTranslationSource(prompt: string): string {
  const full = /^Translate from (?:Chinese|Vietnamese) to (?:Chinese|Vietnamese): ([\s\S]*)$/.exec(
    prompt,
  );
  if (full?.[1] !== undefined) return full[1];
  const fast = /^(?:Chinese|Vietnamese) to (?:Chinese|Vietnamese): ([\s\S]*)$/.exec(prompt);
  if (fast?.[1] !== undefined) return fast[1];
  return prompt;
}

/** Demo / no-key mode: answer locally, never touch the network. */
function noKeyComplete<T extends z.ZodType>(
  prompt: string,
  options: InferenceCompleteOptions<T>,
): z.infer<T> {
  const keys = objectSchemaKeys(options.schema);
  if (keys.length === 1 && keys[0] === "translation") {
    const source = extractTranslationSource(prompt);
    const hit = PHRASEBOOK.get(source.trim());
    return options.schema.parse({ translation: hit ?? source }) as z.infer<T>;
  }
  if (keys.length === 1 && keys[0] === "reply") {
    return options.schema.parse({ reply: NO_KEY_ASSISTANT_REPLY }) as z.infer<T>;
  }
  if (
    keys.includes("summary") &&
    keys.includes("decisions") &&
    keys.includes("actions") &&
    keys.includes("numbers")
  ) {
    return options.schema.parse({
      summary: NO_KEY_NOTE_SUMMARY,
      decisions: [],
      actions: [],
      numbers: [],
    }) as z.infer<T>;
  }
  throw new Error(
    "未配置 GEMINI_API_KEY，无法完成 AI 请求（该请求没有演示回退）。",
  );
}

function stripJsonFences(content: string): string {
  const trimmed = content.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(trimmed);
  return fenced?.[1] !== undefined ? fenced[1].trim() : trimmed;
}

export function createInferenceClient(): InferenceClient {
  return {
    async complete<T extends z.ZodType>(
      prompt: string,
      options: InferenceCompleteOptions<T>,
    ): Promise<z.infer<T>> {
      const apiKey = geminiKey();
      // Demo / no-key mode: no network call at all.
      if (!apiKey) return noKeyComplete(prompt, options);

      const model = geminiModel();
      const timeoutSecs = options.timeout_secs ?? 60;
      // The response is parsed against a Zod object schema, but a JSON
      // MIME type alone does not tell the model WHICH keys the object
      // must have: free models return valid JSON with the wrong shape
      // (an array, or an object with other keys) and schema.parse then
      // fails. State the exact top-level keys in the prompt so the
      // model returns the shape the caller expects. Keyed path only —
      // the no-key phrasebook above parses the raw prompt, so it must
      // stay untouched.
      const requiredKeys = objectSchemaKeys(options.schema);
      const userContent =
        requiredKeys.length > 0
          ? `${prompt}\n\nRespond with a JSON object with exactly these top-level keys: ${requiredKeys.join(", ")}. Do not add other keys.`
          : prompt;
      // Images are accepted by the contract but not used: YueLiao's
      // inference calls are text-only (translation / assistant / notes).
      const body: Record<string, unknown> = {
        contents: [{ role: "user", parts: [{ text: userContent }] }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: "application/json",
        },
      };
      if (options.system) {
        body.systemInstruction = { parts: [{ text: options.system }] };
      }

      let res: Response;
      try {
        res = await fetch(
          `${GEMINI_URL_BASE}/${encodeURIComponent(model)}:generateContent`,
          {
            method: "POST",
            headers: {
              "x-goog-api-key": apiKey,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(timeoutSecs * 1000),
          },
        );
      } catch (e) {
        throw new Error(
          `Gemini 请求失败：${e instanceof Error ? e.message : "连接失败"}`,
        );
      }
      if (!res.ok) {
        const bodyText = await res.text().catch(() => "");
        if (res.status === 401 || res.status === 403) {
          throw new Error(`Gemini 鉴权失败（${res.status}）`);
        }
        if (res.status === 429) {
          throw new Error("Gemini 限流或免费额度已用尽（429）");
        }
        throw new Error(
          `Gemini 返回 ${res.status}${bodyText ? `：${bodyText.slice(0, 300)}` : ""}`,
        );
      }
      const data = (await res.json()) as {
        candidates?: { content?: { parts?: { text?: unknown }[] } }[];
      };
      const parts = data.candidates?.[0]?.content?.parts ?? [];
      const content = parts
        .map((p) => (typeof p.text === "string" ? p.text : ""))
        .join("")
        .trim();
      if (!content) {
        throw new Error("Gemini 返回空内容");
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(stripJsonFences(content)) as unknown;
      } catch {
        throw new Error(
          `Gemini 返回了非 JSON 内容：${content.slice(0, 200)}`,
        );
      }
      try {
        return options.schema.parse(parsed) as z.infer<T>;
      } catch (e) {
        throw new Error(
          `推理结果不符合预期结构：${e instanceof Error ? e.message : "校验失败"}`,
        );
      }
    },
  };
}

/** Shared singleton; the client is stateless (keys are read per call). */
export const inference = createInferenceClient();
