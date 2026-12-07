import { mt3Translate, mt3Url, probeMt3 } from "./mt3.js";
import { openRouterCooling, openRouterKey, openRouterTranslate, probeOpenRouter } from "./openrouter.js";
// Host-only capabilities: reading service configuration from the
// server environment and calling keyed third-party APIs (Resend
// mail, Deepgram + Groq Whisper speech-to-text, the zh<->vi
// translation channels: MT3 local router / OpenRouter free models /
// Google Gemini free tier, and the
// LiveKit environment fallback for call credentials). Action
// code is portable and must not read
// `process` or the environment, so both live here behind typed
// contracts; actions call them via ctx.executePrivileged and
// never see an API key itself. One exception in shape only: the
// Deepgram key and the Groq key may also be stored server-side
// in the settings table (the LiveKit-credential pattern), so the
// action layer reads them there and passes them into the
// Deepgram / Groq contracts; the handlers still fall back to the
// environment when nothing is stored. (Text-to-speech has no
// contract here at all: translated voice is synthesized on each
// device by its system speech engine, client-side.)

import { geminiKey, generateGemini, probeGeminiModel } from "./gemini.js";
import {
  definePrivilegedContracts,
  definePrivilegedHandlers,
  z,
} from "./sdk.js";
import { OidcError, verifyIdToken, type Jwks } from "./oidc.js";
import { MiniAppError, verifyInitData } from "./telegram-miniapp.js";
import { sendTelegramPush } from "./telegram-push.js";

export const privileged = definePrivilegedContracts({
  mailStatus: {
    request: z.object({}),
    response: z.object({ configured: z.boolean() }),
  },
  sendMail: {
    request: z.object({
      to: z.string(),
      subject: z.string(),
      text: z.string(),
    }),
    response: z.object({ sent: z.boolean(), configured: z.boolean() }),
  },
  speechConfig: {
    request: z.object({}),
    response: z.object({ deepgram: z.boolean(), groq: z.boolean() }),
  },
  deepgramStatus: {
    // api_key is accepted for internal compatibility but ignored.
    request: z.object({}),
    response: z.object({ configured: z.boolean(), healthy: z.boolean() }),
  },
  deepgramTranscribe: {
    request: z.object({
      audio_base64: z.string(),
      content_type: z.string(),
      language: z.enum(["zh", "vi"]),
      fast: z.boolean().default(false),
      // Accepted for internal compatibility but ignored; credentials are env-only.
      api_key: z.string().default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      configured: z.boolean(),
      transcript: z.string(),
      // Seconds of audio Deepgram reports in its own response
      // metadata — the figure the usage table records. 0 when the
      // call did not happen or Deepgram reported none.
      duration_sec: z.number(),
      // Deepgram's own confidence (0..1) for the returned
      // alternative — the figure the client's low-confidence
      // interim filter judges. -1 when Deepgram reported none.
      confidence: z.number(),
      error: z.string(),
    }),
  },
  groqStatus: {
    // api_key is accepted for internal compatibility but ignored.
    request: z.object({}),
    response: z.object({ configured: z.boolean(), healthy: z.boolean() }),
  },
  groqTranscribe: {
    request: z.object({
      audio_base64: z.string(),
      content_type: z.string(),
      language: z.enum(["zh", "vi"]),
      fast: z.boolean().default(false),
      // Accepted for internal compatibility but ignored; credentials are env-only.
      api_key: z.string().default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      configured: z.boolean(),
      transcript: z.string(),
      // Seconds of audio Groq reports in its own verbose_json
      // response (`duration`) — the figure the usage table
      // records. 0 when the call did not happen or Groq
      // reported none.
      duration_sec: z.number(),
      // Confidence (0..1) derived from Whisper's own segment
      // scores (mean of exp(avg_logprob)) — the figure the
      // client's low-confidence interim filter judges. -1 when
      // the response carried no segments to derive it from.
      confidence: z.number(),
      error: z.string(),
    }),
  },
  // ---- Translation channels (voice chain task 05) ----
  // Presence-only configuration for the translation router: which
  // of the two channels could serve at all. No network, no key
  // material — safe to ask on every translation.
  translationConfig: {
    request: z.object({}),
    response: z.object({
      mt3_configured: z.boolean(),
      openrouter_configured: z.boolean(),
      openrouter_cooling: z.boolean(),
      gemini_configured: z.boolean(),
      glm_configured: z.boolean(),
      glm_route: z.enum(["direct", "none"]),
    }),
  },
  // Configured + health for the status page. Gemini uses a cached synthetic sample.
  translationChannelsStatus: {
    request: z.object({}),
    response: z.object({
      mt3_configured: z.boolean(),
      mt3_healthy: z.boolean(),
      mt3_error: z.string(),
      openrouter_configured: z.boolean(),
      openrouter_cooling: z.boolean(),
      openrouter_healthy: z.boolean(),
      openrouter_error: z.string(),
      gemini_configured: z.boolean(),
      gemini_healthy: z.boolean(),
      glm_configured: z.boolean(),
      glm_route: z.enum(["direct", "none"]),
      glm_healthy: z.boolean(),
    }),
  },
  geminiTranslate: {
    request: z.object({
      text: z.string(),
      from: z.enum(["zh", "vi"]),
      to: z.enum(["zh", "vi"]),
      hint: z.string(),
      fast: z.boolean(),
    }),
    response: z.object({
      ok: z.boolean(),
      configured: z.boolean(),
      translation: z.string(),
      error: z.string(),
    }),
  },
  mt3Translate: {
    request: z.object({
      text: z.string(),
      from: z.enum(["zh", "vi"]),
      to: z.enum(["zh", "vi"]),
      hint: z.string(),
      fast: z.boolean(),
    }),
    response: z.object({
      ok: z.boolean(),
      configured: z.boolean(),
      translation: z.string(),
      error: z.string(),
    }),
  },
  openrouterTranslate: {
    request: z.object({
      text: z.string(),
      from: z.enum(["zh", "vi"]),
      to: z.enum(["zh", "vi"]),
      hint: z.string(),
      fast: z.boolean(),
    }),
    response: z.object({
      ok: z.boolean(),
      configured: z.boolean(),
      translation: z.string(),
      error: z.string(),
    }),
  },
  // ---- Telegram Login (OpenID Connect) ----
  // The client ID is public by design (it rides in the authorize
  // URL every browser sees), so it may be handed to the client to
  // build that URL; `configured` additionally requires the secret
  // to be present server-side. The secret itself NEVER crosses
  // this boundary — it is read from the server environment inside
  // the exchange handler only.
  telegramConfig: {
    request: z.object({}),
    response: z.object({
      client_id: z.string(),
      configured: z.boolean(),
    }),
  },
  // Authorization Code Flow + PKCE, server side: exchanges the
  // one-time code (with the client's code_verifier and the exact
  // redirect_uri the client used, so native iOS/Android clients
  // can pass their own) at Telegram's token endpoint under HTTP
  // Basic client authentication, then fully verifies the ID
  // token (RS256 signature against Telegram's JWKS, iss, aud,
  // exp, nonce) before returning the profile claims. `error` is a
  // stable machine code, "" on success; the action layer maps it
  // to user-facing wording.
  // Readiness probe for the authorize step: Telegram only
  // processes logins whose redirect_uri was pre-registered in
  // @BotFather (Login Widget → Allowed URLs); for a bot with no
  // matching registration its authorize endpoint answers the
  // plain text "redirect_uri required" instead of the login page
  // (verified live 2026-12-04 — the parameter IS sent, the
  // registration is what's missing). The handler replays a
  // minimal authorize request server-side so the client can warn
  // in-app instead of stranding the user on that dead-end page.
  // `accepted` is false ONLY for Telegram's two known plain-text
  // refusals; any other outcome (login page, redirect, network
  // failure) reports accepted so a probe quirk can never block a
  // login that would have worked.
  telegramAuthorizeProbe: {
    request: z.object({
      redirect_uri: z.string(),
    }),
    response: z.object({
      accepted: z.boolean(),
      problem: z.string(),
    }),
  },
  telegramExchangeCode: {
    request: z.object({
      code: z.string(),
      code_verifier: z.string(),
      redirect_uri: z.string(),
      nonce: z.string(),
    }),
    response: z.object({
      ok: z.boolean(),
      configured: z.boolean(),
      error: z.string(),
      sub: z.string(),
      name: z.string(),
      username: z.string(),
      picture: z.string(),
    }),
  },
  // Mini App initData verification, server side: the client
  // forwards the raw initData string Telegram signed for this
  // user; the handler recomputes the HMAC with the bot token,
  // checks auth_date freshness, and returns the verified Telegram
  // user (id, names, username, photo). `error` is a stable machine
  // code, "" on success; the action layer maps it to user-facing
  // wording. The bot token is TELEGRAM_BOT_TOKEN, falling back to
  // TELEGRAM_CLIENT_SECRET (in Telegram's OIDC the client secret
  // IS the bot token) — the token itself never crosses this
  // boundary.
  telegramVerifyMiniApp: {
    request: z.object({
      init_data: z.string(),
    }),
    response: z.object({
      ok: z.boolean(),
      configured: z.boolean(),
      error: z.string(),
      id: z.string(),
      first_name: z.string(),
      last_name: z.string(),
      username: z.string(),
      photo_url: z.string(),
    }),
  },
  // Chat-message push: the action layer passes the recipient's
  // Telegram user id (the bot chat id) and the already-formatted
  // text; the handler sends it through the bot. Best-effort: a
  // missing token or a Telegram rejection is a returned error,
  // never a throw, so the chat message itself is never at risk.
  telegramSendMessage: {
    request: z.object({
      chat_id: z.string().min(1).max(64),
      text: z.string().min(1).max(4000),
      button_label: z.string().min(1).max(100).optional(),
      button_url: z.string().max(500).optional(),
    }),
    response: z.object({
      ok: z.boolean(),
      configured: z.boolean(),
      error: z.string(),
    }),
  },
  // ---- LiveKit call credentials (environment fallback) ----
  // LiveKit credentials live FIRST in the settings table; the
  // action layer reads them there and signs call tokens with
  // them (token signing is action-layer work, so the resolved
  // values cross back to the action layer — they still never
  // reach the client, which only ever sees configured booleans
  // and per-call tokens). Any field the settings table leaves
  // empty falls back to the LIVEKIT_WS_URL / LIVEKIT_API_KEY /
  // LIVEKIT_API_SECRET server environment variables, so a
  // deployment whose database lost the stored credentials (or
  // never had them) can be configured purely from .env. This
  // contract reports only the environment side; the merge order
  // (stored first, env second, per field) lives in the action
  // layer's readLiveKitCreds / readSettings.
  livekitEnvCreds: {
    request: z.object({}),
    response: z.object({
      ws_url: z.string(),
      api_key: z.string(),
      api_secret: z.string(),
    }),
  },
});

/* Translation-provider results never contain credentials or upstream bodies. */
type ChatResult = {
  ok: boolean;
  configured: boolean;
  translation: string;
  error: string;
};

/* One Gemini generateContent call (Google AI Studio free tier).
   Endpoint: POST /v1beta/models/{model}:generateContent with the
   key in the x-goog-api-key header. The free tier key comes from
   Google AI Studio (GEMINI_API_KEY; GOOGLE_API_KEY is accepted
   as an alias). Default model is gemini-3.8-flash — the current
   free-tier Flash model — overridable via GEMINI_MODEL. */
async function geminiTranslateCall(args: {
  text: string;
  from: "zh" | "vi";
  to: "zh" | "vi";
  hint: string;
  fast: boolean;
  timeoutMs: number;
}): Promise<ChatResult> {
  const apiKey = geminiKey();
  const label = "Gemini";
  if (!apiKey) {
    return { ok: false, configured: false, translation: "", error: `${label} 未配置` };
  }
  const fromName = args.from === "zh" ? "Chinese" : "Vietnamese";
  const toName = args.to === "zh" ? "Chinese" : "Vietnamese";
  const system = args.fast
    ? "Translation engine. Output only the translation: faithful, natural, keep names and numbers. No notes." +
      args.hint
    : "You are a translation engine between Chinese (zh) and Vietnamese (vi). Translate faithfully and naturally, preserving tone, names, numbers and formatting. Output only the translation, nothing else." +
      args.hint;
  const user = args.fast
    ? `${fromName} to ${toName}: ${args.text}`
    : `Translate from ${fromName} to ${toName}: ${args.text}`;
  try {
    const translation = await generateGemini({ prompt: user, system, timeoutMs: args.timeoutMs });
    return { ok: true, configured: true, translation, error: "" };
  } catch (error) {
    return {
      ok: false,
      configured: true,
      translation: "",
      error: error instanceof Error ? error.message : `${label} 请求失败`,
    };
  }
}

/* Speech provider credentials are deployment settings, not per-user values. */
function deepgramKey(): string {
  return process.env.DEEPGRAM_API_KEY?.trim() || "";
}

function groqKey(): string {
  return process.env.GROQ_API_KEY?.trim() || "";
}

/* ---- Telegram Login (OIDC) helpers ----
   Client ID and Client Secret come from @BotFather → Bot
   Settings → Web Login and live ONLY in the server environment
   (TELEGRAM_CLIENT_ID / TELEGRAM_CLIENT_SECRET). Neither value
   is ever returned to the client — telegramConfig hands out the
   client ID alone (public: it appears in every authorize URL)
   plus a configured flag that also requires the secret. */
const TELEGRAM_ISSUER = "https://oauth.telegram.org";
const TELEGRAM_AUTHORIZE_URL = "https://oauth.telegram.org/auth";
const TELEGRAM_TOKEN_URL = "https://oauth.telegram.org/token";
const TELEGRAM_JWKS_URL = "https://oauth.telegram.org/.well-known/jwks.json";

function telegramClientId(): string {
  return process.env.TELEGRAM_CLIENT_ID?.trim() ?? "";
}
function telegramClientSecret(): string {
  return process.env.TELEGRAM_CLIENT_SECRET?.trim() ?? "";
}

/* Bot token for Mini App initData verification: TELEGRAM_BOT_TOKEN
   when set, else TELEGRAM_CLIENT_SECRET — in Telegram's OIDC the
   client secret is the bot token, so an OIDC-configured deployment
   already has it. The token never leaves the server. */
function telegramBotToken(): string {
  return process.env.TELEGRAM_BOT_TOKEN?.trim() || telegramClientSecret();
}

/* Telegram's JWKS, cached in-process: signing keys rotate rarely,
   so a fetched document is reused until a token arrives whose kid
   it does not carry — that miss forces exactly one refetch before
   verification gives up (see telegramExchangeCode). */
let telegramJwksCache: Jwks | null = null;

async function fetchTelegramJwks(): Promise<Jwks> {
  const res = await fetch(TELEGRAM_JWKS_URL, {
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`JWKS fetch failed: ${res.status}`);
  const data: unknown = await res.json();
  const keys = (data as { keys?: unknown })?.keys;
  if (!Array.isArray(keys)) throw new Error("JWKS document has no keys");
  telegramJwksCache = { keys: keys as Jwks["keys"] };
  return telegramJwksCache;
}

type TelegramExchangeResult = {
  ok: boolean;
  configured: boolean;
  error: string;
  sub: string;
  name: string;
  username: string;
  picture: string;
};

function telegramExchangeFailure(
  configured: boolean,
  error: string,
): TelegramExchangeResult {
  return { ok: false, configured, error, sub: "", name: "", username: "", picture: "" };
}

export const privilegedHandlers = definePrivilegedHandlers(privileged, {
  mailStatus() {
    return { configured: Boolean(process.env.RESEND_API_KEY?.trim()) };
  },
  async sendMail(args) {
    const apiKey = process.env.RESEND_API_KEY?.trim();
    if (!apiKey) return { sent: false, configured: false };
    // The sender defaults to Resend's shared onboarding address;
    // it can be overridden by RESEND_FROM in the server
    // environment (e.g. once a sending domain is verified).
    const from =
      process.env.RESEND_FROM?.trim() || "越聊 <onboarding@resend.dev>";
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from,
          to: [args.to],
          subject: args.subject,
          text: args.text,
        }),
      });
      // Resend answers 200 with the message id on success; res.ok
      // covers it.
      return { sent: res.ok, configured: true };
    } catch {
      return { sent: false, configured: true };
    }
  },
  speechConfig() {
    return { deepgram: Boolean(deepgramKey()), groq: Boolean(groqKey()) };
  },
  async deepgramStatus() {
    const apiKey = deepgramKey();
    if (!apiKey) return { configured: false, healthy: false };
    // Health probe: the projects list is a read-only authenticated
    // call — 200 means the key is accepted and the API is up. It
    // transcribes nothing and consumes no STT quota. An
    // unconfigured channel is reported healthy=false rather than
    // probed: there is nothing to probe with.
    try {
      const res = await fetch("https://api.deepgram.com/v1/projects", {
        headers: { Authorization: `Token ${apiKey}` },
        signal: AbortSignal.timeout(8000),
      });
      void res.body?.cancel().catch(() => {});
      return { configured: true, healthy: res.ok };
    } catch {
      return { configured: true, healthy: false };
    }
  },
  async deepgramTranscribe(args) {
    const apiKey = deepgramKey();
    if (!apiKey) {
      return {
        ok: false,
        configured: false,
        transcript: "",
        duration_sec: 0,
        confidence: -1,
        error: "Deepgram 未配置",
      };
    }
    // Nova-3 prerecorded listen endpoint. The action runtime has
    // no WebSocket server surface, so this server-side call is the
    // relay: the client ships short chunks of the call's shared
    // mic track to an action, and the audio reaches Deepgram only
    // from here, with the key in the Authorization header.
    const dgLang = args.language === "zh" ? "zh-CN" : "vi";
    const url =
      "https://api.deepgram.com/v1/listen?model=nova-3" +
      `&language=${dgLang}&smart_format=true&punctuate=true`;
    try {
      const bytes = Buffer.from(args.audio_base64, "base64");
      const res = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Token ${apiKey}`,
          "Content-Type": args.content_type || "audio/wav",
        },
        body: new Uint8Array(bytes),
        signal: AbortSignal.timeout(args.fast ? 5500 : 20_000),
      });
      if (!res.ok) {
        void res.body?.cancel().catch(() => {});
        return {
          ok: false,
          configured: true,
          transcript: "",
          duration_sec: 0,
          confidence: -1,
          error: `Deepgram 返回 ${res.status}`,
        };
      }
      const data: unknown = await res.json();
      const root = (data ?? {}) as {
        metadata?: { duration?: unknown };
        results?: {
          channels?: {
            alternatives?: { transcript?: unknown; confidence?: unknown }[];
          }[];
        };
      };
      const alternative = root.results?.channels?.[0]?.alternatives?.[0];
      const transcript = alternative?.transcript;
      const confidence = alternative?.confidence;
      const duration = root.metadata?.duration;
      return {
        ok: true,
        configured: true,
        transcript: typeof transcript === "string" ? transcript : "",
        duration_sec:
          typeof duration === "number" && Number.isFinite(duration)
            ? duration
            : 0,
        confidence:
          typeof confidence === "number" && Number.isFinite(confidence)
            ? confidence
            : -1,
        error: "",
      };
    } catch {
      return {
        ok: false,
        configured: true,
        transcript: "",
        duration_sec: 0,
        confidence: -1,
        error: "Deepgram 连接失败",
      };
    }
  },
  async groqStatus() {
    const apiKey = groqKey();
    if (!apiKey) return { configured: false, healthy: false };
    // Health probe: the model list is a read-only authenticated
    // call — 200 means the key is accepted and the API is up. It
    // transcribes nothing and consumes no STT quota. An
    // unconfigured channel is reported healthy=false rather than
    // probed: there is nothing to probe with.
    try {
      const res = await fetch("https://api.groq.com/openai/v1/models", {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(8000),
      });
      void res.body?.cancel().catch(() => {});
      return { configured: true, healthy: res.ok };
    } catch {
      return { configured: true, healthy: false };
    }
  },
  async groqTranscribe(args) {
    const apiKey = groqKey();
    if (!apiKey) {
      return {
        ok: false,
        configured: false,
        transcript: "",
        duration_sec: 0,
        confidence: -1,
        error: "Groq 未配置",
      };
    }
    // Groq Whisper (whisper-large-v3-turbo) over the OpenAI-shaped
    // transcriptions endpoint. Groq has no streaming endpoint, so
    // this is the same chunked relay shape as the Deepgram
    // channel: the client ships short 16kHz WAV chunks, the audio
    // reaches Groq only from here as a multipart file upload,
    // key in the Authorization header. verbose_json makes the
    // response carry the audio `duration` Groq itself measured —
    // the figure the usage table records.
    const filename =
      args.content_type.includes("webm")
        ? "chunk.webm"
        : args.content_type.includes("mp4")
          ? "chunk.m4a"
          : args.content_type.includes("mpeg")
            ? "chunk.mp3"
            : args.content_type.includes("ogg")
              ? "chunk.ogg"
              : "chunk.wav";
    try {
      const bytes = Buffer.from(args.audio_base64, "base64");
      const form = new FormData();
      form.append(
        "file",
        new Blob([new Uint8Array(bytes)], {
          type: args.content_type || "audio/wav",
        }),
        filename,
      );
      form.append("model", "whisper-large-v3-turbo");
      form.append("language", args.language);
      form.append("response_format", "verbose_json");
      const res = await fetch(
        "https://api.groq.com/openai/v1/audio/transcriptions",
        {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}` },
          body: form,
          signal: AbortSignal.timeout(args.fast ? 5500 : 20_000),
        },
      );
      if (!res.ok) {
        void res.body?.cancel().catch(() => {});
        return {
          ok: false,
          configured: true,
          transcript: "",
          duration_sec: 0,
          confidence: -1,
          error:
            res.status === 401 || res.status === 403
              ? `Groq 鉴权失败（${res.status}）`
              : res.status === 429
                ? "Groq 限流或额度已用尽（429）"
                : `Groq 返回 ${res.status}`,
        };
      }
      const data: unknown = await res.json();
      const root = (data ?? {}) as {
        text?: unknown;
        duration?: unknown;
        segments?: { avg_logprob?: unknown }[];
      };
      const duration = root.duration;
      // Whisper reports no single confidence; its per-segment
      // avg_logprob is the model's own certainty in log space,
      // so exp() of the mean is the comparable 0..1 figure.
      const logprobs = (root.segments ?? [])
        .map((s) => s.avg_logprob)
        .filter(
          (v): v is number => typeof v === "number" && Number.isFinite(v),
        );
      const confidence =
        logprobs.length > 0
          ? Math.exp(logprobs.reduce((a, b) => a + b, 0) / logprobs.length)
          : -1;
      return {
        ok: true,
        configured: true,
        transcript: typeof root.text === "string" ? root.text : "",
        duration_sec:
          typeof duration === "number" && Number.isFinite(duration)
            ? duration
            : 0,
        confidence,
        error: "",
      };
    } catch {
      return {
        ok: false,
        configured: true,
        transcript: "",
        duration_sec: 0,
        confidence: -1,
        error: "Groq 连接失败",
      };
    }
  },
  translationConfig() {
    return {
      mt3_configured: Boolean(mt3Url()),
      openrouter_configured: Boolean(openRouterKey()),
      openrouter_cooling: openRouterCooling(),
      gemini_configured: Boolean(geminiKey()),
      glm_configured: false,
      glm_route: "none" as const,
    };
  },
  async translationChannelsStatus() {
    const useOpenRouter = Boolean(openRouterKey());
    const [geminiHealthy, router, mt3] = await Promise.all([
      useOpenRouter ? Promise.resolve(false) : probeGeminiModel(),
      probeOpenRouter(),
      probeMt3(),
    ]);
    return {
      mt3_configured: Boolean(mt3Url()),
      mt3_healthy: mt3.ok,
      mt3_error: mt3Url() ? mt3.error : "",
      openrouter_configured: useOpenRouter,
      openrouter_cooling: openRouterCooling(),
      openrouter_healthy: router.ok,
      openrouter_error: useOpenRouter ? router.error : "",
      gemini_configured: Boolean(geminiKey()),
      gemini_healthy: geminiHealthy,
      glm_configured: false,
      glm_route: "none" as const,
      glm_healthy: false,
    };
  },
  openrouterTranslate: openRouterTranslate,
  mt3Translate,
  async geminiTranslate(args) {
    // Primary channel: Google Gemini free tier via AI Studio.
    // Key is GEMINI_API_KEY (GOOGLE_API_KEY accepted as alias),
    // model defaults to gemini-3.8-flash, overridable via
    // GEMINI_MODEL — all server-side only.
    return geminiTranslateCall({
      text: args.text,
      from: args.from,
      to: args.to,
      hint: args.hint,
      fast: args.fast,
      timeoutMs: args.fast ? 4000 : 15_000,
    });
  },
  livekitEnvCreds() {
    return {
      ws_url: process.env.LIVEKIT_WS_URL?.trim() || process.env.LIVEKIT_URL?.trim() || "",
      api_key: process.env.LIVEKIT_API_KEY?.trim() ?? "",
      api_secret: process.env.LIVEKIT_API_SECRET?.trim() ?? "",
    };
  },
  telegramConfig() {
    const clientId = telegramClientId();
    return {
      client_id: clientId,
      configured: Boolean(clientId && telegramClientSecret()),
    };
  },
  async telegramAuthorizeProbe(args) {
    const clientId = telegramClientId();
    if (!clientId) return { accepted: false, problem: "not_configured" };
    try {
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: args.redirect_uri,
        response_type: "code",
        scope: "openid",
      });
      const res = await fetch(`${TELEGRAM_AUTHORIZE_URL}?${params}`, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
          Accept: "text/html",
        },
        signal: AbortSignal.timeout(10000),
      });
      const body = (await res.text()).trim();
      if (body === "redirect_uri required") {
        return { accepted: false, problem: "redirect_uri_not_registered" };
      }
      if (body === "bot_id required") {
        return { accepted: false, problem: "client_unknown" };
      }
      return { accepted: true, problem: "" };
    } catch {
      // Fail open: an unreachable probe must not block a login.
      return { accepted: true, problem: "" };
    }
  },
  async telegramExchangeCode(args) {
    const clientId = telegramClientId();
    const clientSecret = telegramClientSecret();
    if (!clientId || !clientSecret) {
      return telegramExchangeFailure(false, "not_configured");
    }
    // 1. Code exchange: authorization_code grant with the PKCE
    // verifier, the client authenticated by HTTP Basic. Telegram
    // checks the verifier against the challenge it saw at
    // authorize time and the redirect_uri against the one the
    // authorization request used.
    let idToken = "";
    try {
      const basic = Buffer.from(`${clientId}:${clientSecret}`).toString(
        "base64",
      );
      const res = await fetch(TELEGRAM_TOKEN_URL, {
        method: "POST",
        headers: {
          Authorization: `Basic ${basic}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: args.code,
          redirect_uri: args.redirect_uri,
          // Telegram's documented token request carries the
          // client_id in the body alongside the Basic header.
          client_id: clientId,
          code_verifier: args.code_verifier,
        }).toString(),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) return telegramExchangeFailure(true, "exchange_failed");
      const data: unknown = await res.json();
      const token = (data as { id_token?: unknown })?.id_token;
      if (typeof token !== "string" || !token) {
        return telegramExchangeFailure(true, "exchange_failed");
      }
      idToken = token;
    } catch {
      return telegramExchangeFailure(true, "network");
    }
    // 2. ID token verification: signature against Telegram's
    // JWKS (one forced refetch when the token's kid is unknown —
    // key rotation), then iss / aud / exp / nonce. Telegram has
    // no UserInfo endpoint; the verified claims are the profile.
    const expected = {
      issuer: TELEGRAM_ISSUER,
      audience: clientId,
      nonce: args.nonce,
    };
    try {
      let jwks = telegramJwksCache ?? (await fetchTelegramJwks());
      try {
        const claims = await verifyIdToken(idToken, jwks, expected);
        return { ok: true, configured: true, error: "", ...claims };
      } catch (e) {
        if (e instanceof OidcError && e.code === "bad_signature") {
          jwks = await fetchTelegramJwks();
          const claims = await verifyIdToken(idToken, jwks, expected);
          return { ok: true, configured: true, error: "", ...claims };
        }
        throw e;
      }
    } catch (e) {
      if (e instanceof OidcError) {
        return telegramExchangeFailure(true, e.code);
      }
      return telegramExchangeFailure(true, "network");
    }
  },
  async telegramVerifyMiniApp(args) {
    const botToken = telegramBotToken();
    if (!botToken) {
      return {
        ok: false,
        configured: false,
        error: "not_configured",
        id: "",
        first_name: "",
        last_name: "",
        username: "",
        photo_url: "",
      };
    }
    try {
      const user = await verifyInitData(args.init_data, botToken);
      return {
        ok: true,
        configured: true,
        error: "",
        id: user.id,
        first_name: user.firstName,
        last_name: user.lastName,
        username: user.username,
        photo_url: user.photoUrl,
      };
    } catch (e) {
      // A failed verification is logged with its stable code only —
      // never the initData content or the token — so a bad login is
      // traceable without leaking anything.
      const code = e instanceof MiniAppError ? e.code : "malformed";
      console.warn(`[TelegramMiniApp] initData verification failed: ${code}`);
      return {
        ok: false,
        configured: true,
        error: code,
        id: "",
        first_name: "",
        last_name: "",
        username: "",
        photo_url: "",
      };
    }
  },
  async telegramSendMessage(args) {
    const botToken = telegramBotToken();
    if (!botToken) {
      return { ok: false, configured: false, error: "not_configured" };
    }
    // The button points back at this deployment when it knows its
    // own origin; without one the push is text-only. TELEGRAM_API_
    // BASE_URL is a test override so a local stub can stand in for
    // api.telegram.org — production never sets it.
    const buttonUrl = args.button_url ?? (process.env.APP_ORIGIN?.trim() || undefined);
    const result = await sendTelegramPush({
      botToken,
      chatId: args.chat_id,
      text: args.text,
      buttonLabel: buttonUrl ? args.button_label : undefined,
      buttonUrl,
      apiBaseUrl: process.env.TELEGRAM_API_BASE_URL?.trim() || undefined,
    });
    if (!result.ok) {
      // Best-effort push: log the stable error only — never the
      // chat id or the token — and let the caller carry on.
      console.warn(`[TelegramPush] send failed: ${result.error ?? "unknown"}`);
    }
    return { ok: result.ok, configured: true, error: result.error ?? "" };
  },
});
