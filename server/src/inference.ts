// Gemini-backed `InferenceClient` for the standalone YueLiao server.
//
// Keyed path: POST
// https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent
// with the key in the `x-goog-api-key` header and
// `generationConfig.responseMimeType: "application/json"`, then
// `schema.parse` on the parsed JSON content. Key: GEMINI_API_KEY
// (GOOGLE_API_KEY / GOOGLE_GENERATIVE_AI_API_KEY accepted as
// aliases). Model: GEMINI_MODEL, else "gemini-3.8-flash" (Google AI
// Studio free tier).
//
// No configured key: assistant and call-note requests return an
// explicit configuration notice; anything else reports that the
// request is unavailable rather than inventing data. There is no
// local phrasebook fallback: an untranslated sentence is never
// answered from a fixed list.

import { z } from "zod";
import { geminiKey, generateGemini } from "./gemini.js";
import type { InferenceClient, InferenceCompleteOptions } from "./sdk.js";

const NO_KEY_ASSISTANT_REPLY =
  "未配置 GEMINI_API_KEY，AI 助手暂不可用。请在服务器环境变量中设置 GEMINI_API_KEY 后重试。";
const NO_KEY_NOTE_SUMMARY = "未配置 GEMINI_API_KEY，无法生成通话笔记。";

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

/** Demo / no-key mode: answer locally, never touch the network. */
function noKeyComplete<T extends z.ZodType>(
  options: InferenceCompleteOptions<T>,
): z.infer<T> {
  const keys = objectSchemaKeys(options.schema);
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
      // Demo / no-key mode: no network call at all.
      if (!geminiKey()) return noKeyComplete(options);

      const timeoutSecs = options.timeout_secs ?? 60;
      // The response is parsed against a Zod object schema, but a JSON
      // MIME type alone does not tell the model WHICH keys the object
      // must have: free models return valid JSON with the wrong shape
      // (an array, or an object with other keys) and schema.parse then
      // fails. State the exact top-level keys in the prompt so the
      // model returns the shape the caller expects. Keyed path only.
      const requiredKeys = objectSchemaKeys(options.schema);
      const userContent =
        requiredKeys.length > 0
          ? `${prompt}\n\nRespond with a JSON object with exactly these top-level keys: ${requiredKeys.join(", ")}. Do not add other keys.`
          : prompt;
      // The inference actions in this app only send text.
      const content = await generateGemini({
        prompt: userContent,
        system: options.system,
        timeoutMs: timeoutSecs * 1000,
        json: true,
      });
      let parsed: unknown;
      try {
        parsed = JSON.parse(stripJsonFences(content)) as unknown;
      } catch {
        throw new Error("Gemini 返回了非 JSON 内容");
      }
      try {
        return options.schema.parse(parsed) as z.infer<T>;
      } catch {
        throw new Error("推理结果不符合预期结构");
      }
    },
  };
}

/** Shared singleton; the client is stateless (keys are read per call). */
export const inference = createInferenceClient();
