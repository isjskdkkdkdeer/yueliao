import { OPENROUTER_ERRORS } from "./translation-errors.js";
// Actions for the 中越视频通话翻译 App.
//
// Data model: everything is a user-created record (contacts, conversations,
// messages, call logs, translation history, settings). The app starts empty.
// zh<->vi translation runs MT3 first (local router, no key), then
// OpenRouter free models, then Gemini. No channel configured means
// no translation: there is no fixed-phrase fallback.

import { defineAction, z, type ActionsModule, type Ctx } from "./sdk.js";
import { and, asc, desc, eq, gt, gte, or, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { AccessToken } from "livekit-server-sdk";
import { privileged } from "./privileged.contract.js";
import * as schema from "./schema.js";
import { friendRequestState, inboxOut, listRequests, requestResult, respondToRequest, sendRequest } from "./friend-requests.js";
import { buildPushButtonLabel, buildPushText } from "./telegram-push.js";
import { hashCode, hashPassword, hashSessionToken, hexEqual, randomCode, randomHex, verifyPassword } from "./credentials.js";
import { activeRoomName, callSignalStatus, readParticipantSignal, RING_WINDOW_MS, signalIdArgs, signalParticipants, signalSession } from "./call-lifecycle.js";

const lang = z.enum(["zh", "vi"]);

/* Built-in zh<->vi trade glossary (商贸词库）: the terms generic
   translation most often gets wrong in cross-border business.
   These ship as reference data the user asked for; the user's own
   additions live in the glossary table and merge at read time.
   Both are fed into every translation prompt so a glossary pair
   wins over the model's generic rendering. */
const BUILTIN_TERMS: { zh: string; vi: string }[] = [
  { zh: "含税", vi: "đã bao gồm thuế" },
  { zh: "不含税", vi: "chưa bao gồm thuế" },
  { zh: "起订量", vi: "số lượng đặt hàng tối thiểu (MOQ)" },
  { zh: "交期", vi: "thời gian giao hàng" },
  { zh: "样品费", vi: "phí mẫu" },
  { zh: "定金", vi: "tiền đặt cọc" },
  { zh: "尾款", vi: "khoản thanh toán còn lại" },
  { zh: "验货", vi: "kiểm hàng" },
  { zh: "报关", vi: "khai báo hải quan" },
  { zh: "清关", vi: "thông quan" },
  { zh: "装箱单", vi: "phiếu đóng gói (packing list)" },
  { zh: "离岸价（FOB）", vi: "giá FOB (giao hàng lên tàu)" },
  { zh: "到岸价（CIF）", vi: "giá CIF (đã gồm cước và bảo hiểm)" },
  { zh: "出厂价", vi: "giá xuất xưởng" },
  { zh: "批发价", vi: "giá sỉ" },
  { zh: "运费", vi: "cước vận chuyển" },
  { zh: "质保", vi: "bảo hành" },
  { zh: "退换货", vi: "đổi trả hàng" },
];

async function loadGlossaryPairs(
  ctx: Ctx,
): Promise<{ zh: string; vi: string }[]> {
  const db = ctx.db<typeof schema>();
  const owner = await resolveSessionAccount(ctx);
  const rows = owner ? await db.select().from(schema.glossary)
    .where(eq(schema.glossary.ownerAccountId, owner.id)).orderBy(asc(schema.glossary.id)) : [];
  const userPairs = rows.map((r) => ({ zh: r.zh, vi: r.vi }));
  return [...userPairs, ...BUILTIN_TERMS];
}

function glossaryHint(pairs: { zh: string; vi: string }[]): string {
  if (pairs.length === 0) return "";
  const lines = pairs
    .slice(0, 60)
    .map((p) => `${p.zh} = ${p.vi}`)
    .join("; ");
  return ` Glossary (use these exact renderings when a term appears): ${lines}.`;
}

/* Chat, captions and translation history share this router. MT3 is the
   local router (no key); OpenRouter and Gemini use fixed free routes;
   no metered-model fallback is implicit. Order: MT3 -> OpenRouter -> Gemini. */
type TranslationChannel = "mt3" | "openrouter" | "gemini";
type TranslationConfig = {
  mt3_configured: boolean;
  openrouter_configured: boolean; openrouter_cooling: boolean;
  gemini_configured: boolean;
};
let lastCloudTranslation: TranslationChannel | undefined;

function activeTranslationChannel(config: TranslationConfig): TranslationChannel | "none" {
  if (config.mt3_configured) return "mt3";
  if (config.openrouter_configured && !config.openrouter_cooling) return "openrouter";
  if (config.gemini_configured) return "gemini";
  return "none";
}

function isUsableTranslation(source: string, target: string, from: "zh" | "vi"): boolean {
  if (!target.trim()) return false;
  // Treat a visible source-language echo as failure, not as something to bill
  // or save as a translation. Language-neutral IDs and numbers may legitimately
  // remain unchanged, as can some cross-language proper names.
  const normalize = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[\p{Punctuation}\p{Separator}]/gu, "");
  if (normalize(source) !== normalize(target)) return true;
  const sourceScriptVisible = from === "zh" ? /\p{Script=Han}/u.test(source) :
    /[ăâđêôơưàáảãạầấẩẫậằắẳẵặèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/iu.test(source.normalize("NFC")) ||
    /[A-Za-z]\s+[A-Za-z]/.test(source);
  return !sourceScriptVisible;
}

async function translationRollup(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const [rows, switches] = await Promise.all([
    db.select({
      channel: schema.translationUsage.channel,
      chars: sql<number>`sum(${schema.translationUsage.chars})`,
    }).from(schema.translationUsage)
      .where(gte(schema.translationUsage.createdAt, monthStart))
      .groupBy(schema.translationUsage.channel),
    db.select().from(schema.translationSwitches).orderBy(desc(schema.translationSwitches.id)).limit(5),
  ]);
  const chars = (channel: string) => rows.find((row) => row.channel === channel)?.chars ?? 0;
  return {
    mt3_month_chars: chars("mt3"),
    openrouter_month_chars: chars("openrouter"),
    gemini_month_chars: chars("gemini"),
    glm_month_chars: chars("glm"),
    inference_month_chars: chars("inference"),
    month_chars: rows.reduce((total, row) => total + row.chars, 0),
    recent_switches: switches.map((row) => ({
      from_channel: row.fromChannel,
      to_channel: row.toChannel,
      reason: row.reason,
      at: row.createdAt.toISOString(),
    })),
  };
}

async function logTranslationSwitch(
  ctx: Ctx,
  from: TranslationChannel,
  to: TranslationChannel,
  reason: string,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  await db.insert(schema.translationSwitches).values({
    fromChannel: from,
    toChannel: to,
    reason,
  });
}

async function recordTranslationUsage(
  ctx: Ctx,
  channel: TranslationChannel,
  chars: number,
): Promise<void> {
  // Best-effort by contract: usage accounting must never take a
  // successful translation down with it, so a failed insert is
  // swallowed here — the one place every call site funnels
  // through — instead of propagating to the caller. The row
  // carries the acting account (0022) so the daily per-account
  // cap can be enforced; an unresolvable session still records
  // the usage unattributed rather than dropping the row.
  try {
    const db = ctx.db<typeof schema>();
    const owner = await resolveSessionAccount(ctx).catch(() => null);
    await db.insert(schema.translationUsage).values({
      channel,
      chars,
      ownerAccountId: owner?.id ?? null,
    });
  } catch {
    // Accounting only; the translation result stands.
  }
}

/* Daily per-account abuse brakes on the free channels. The caps
   are deliberately conservative — a normal day of chat and calls
   stays far below them, while one account cannot burn the shared
   free quota for everyone. Values: translation 50,000 source
   chars/day, STT 1,800 audio-seconds/day (30 min), AI assistant
   200 calls/day. The translation/STT caps are enforced against
   the usage tables; the assistant cap is an in-memory per-day
   counter (a restart resets it — a rate brake, not accounting). */
const TRANSLATION_DAILY_CHARS = 50_000;
const STT_DAILY_SECONDS = 1_800;
const ASSISTANT_DAILY_CALLS = 200;

function dayStart(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

async function checkDailyTranslationQuota(
  ctx: Ctx,
  accountId: number,
  chars: number,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const [row] = await db
    .select({ total: sql<number>`coalesce(sum(${schema.translationUsage.chars}), 0)` })
    .from(schema.translationUsage)
    .where(and(
      eq(schema.translationUsage.ownerAccountId, accountId),
      gte(schema.translationUsage.createdAt, dayStart()),
    ))
    .limit(1);
  if ((row?.total ?? 0) + chars > TRANSLATION_DAILY_CHARS) {
    throw new Error("今日翻译用量已达上限，请明天再试");
  }
}

async function checkDailySttQuota(ctx: Ctx, accountId: number): Promise<void> {
  const db = ctx.db<typeof schema>();
  const [row] = await db
    .select({ total: sql<number>`coalesce(sum(${schema.sttUsage.audioSeconds}), 0)` })
    .from(schema.sttUsage)
    .where(and(
      eq(schema.sttUsage.ownerAccountId, accountId),
      gte(schema.sttUsage.createdAt, dayStart()),
    ))
    .limit(1);
  if ((row?.total ?? 0) >= STT_DAILY_SECONDS) {
    throw new Error("今日语音识别用量已达上限，请明天再试");
  }
}

const assistantDailyUsage = new Map<number, { day: string; calls: number }>();
function checkAssistantDailyQuota(accountId: number): void {
  const day = new Date().toISOString().slice(0, 10);
  const entry = assistantDailyUsage.get(accountId);
  if (!entry || entry.day !== day) {
    assistantDailyUsage.set(accountId, { day, calls: 1 });
    return;
  }
  entry.calls += 1;
  if (entry.calls > ASSISTANT_DAILY_CALLS) {
    throw new Error("今日 AI 助手用量已达上限，请明天再试");
  }
}

async function translateViaChannels(
  ctx: Ctx,
  text: string,
  from: "zh" | "vi",
  to: "zh" | "vi",
  fast: boolean,
): Promise<string> {
  if (from === to) throw new Error("请选择两种不同的翻译语言");
  // The daily cap is checked here, once per translation, for every
  // entry point. The account is resolved best-effort: every
  // translation entry point requires a session first, so a null
  // here only means a miswired internal caller — it skips the cap
  // rather than failing a translation the caller already paid for.
  const quotaAccount = await resolveSessionAccount(ctx).catch(() => null);
  if (quotaAccount) await checkDailyTranslationQuota(ctx, quotaAccount.id, text.length);
  const config = await ctx.executePrivileged(privileged.translationConfig, {});
  const hint = fast ? "" : glossaryHint(await loadGlossaryPairs(ctx));
  const args = { text, from, to, hint, fast };
  // MT3 first: local router, no key, no quota. A failure falls through
  // to the cloud channels — it never stops translation on its own.
  if (config.mt3_configured) {
    const mt3 = await ctx.executePrivileged(privileged.mt3Translate, args);
    if (mt3.ok && isUsableTranslation(text, mt3.translation, from)) {
      const previous = lastCloudTranslation ?? "mt3";
      lastCloudTranslation = "mt3";
      if (previous !== "mt3") {
        await logTranslationSwitch(ctx, previous, "mt3", "MT3 已恢复").catch(() => {});
      }
      await recordTranslationUsage(ctx, "mt3", text.length);
      return mt3.translation;
    }
  }
  if (config.openrouter_configured && !config.openrouter_cooling) {
    // OpenRouter is the one cloud hop that needs a session (its
    // free models are the scarce resource), but a missing or
    // expired session must never break the chain: it only skips
    // OpenRouter and the router continues to Gemini. Throwing here
    // used to strand a live call on a login error while Gemini
    // was configured and idle.
    let sessionOk = true;
    try {
      await requireSessionAccount(ctx);
    } catch {
      sessionOk = false;
    }
    if (sessionOk) {
      const result = await ctx.executePrivileged(privileged.openrouterTranslate, args);
      if (result.ok && isUsableTranslation(text, result.translation, from)) {
        const previous = lastCloudTranslation ?? "openrouter";
        lastCloudTranslation = "openrouter";
        if (previous !== "openrouter") {
          await logTranslationSwitch(ctx, previous, "openrouter", "OpenRouter 已恢复").catch(() => {});
        }
        await recordTranslationUsage(ctx, "openrouter", text.length);
        return result.translation;
      }
      // OpenRouter failed: fall through to Gemini. No cloud fallback
      // remains when Gemini is not configured either.
      if (!config.gemini_configured) {
        if (!result.ok) throw new Error(result.error || "翻译失败，请稍后重试");
        throw new Error(OPENROUTER_ERRORS.failed);
      }
    }
  }
  if (config.gemini_configured) {
    const result = await ctx.executePrivileged(privileged.geminiTranslate, args);
    if (!result.ok) throw new Error(result.error || "翻译失败，请稍后重试");
    if (!isUsableTranslation(text, result.translation, from)) throw new Error("没有获得可用译文，请重试");
    const previous = lastCloudTranslation ?? "gemini";
    lastCloudTranslation = "gemini";
    if (previous !== "gemini") {
      await logTranslationSwitch(ctx, previous, "gemini", "已切到 Gemini").catch(() => {});
    }
    await recordTranslationUsage(ctx, "gemini", text.length);
    return result.translation;
  }
  throw new Error("没有可用的翻译通道");
}

async function aiTranslate(
  ctx: Ctx,
  text: string,
  from: "zh" | "vi",
  to: "zh" | "vi",
): Promise<string> {
  return translateViaChannels(ctx, text, from, to, false);
}

/* Fast path for live captions: the shortest possible prompt, a
   single short sentence, no context — same channel layer, the
   fast flag only shortens the LLM channels' prompts. Interim
   (still-being-spoken) translations skip the history write
   entirely; only the final sentence of an utterance is recorded. */
async function aiTranslateFast(
  ctx: Ctx,
  text: string,
  from: "zh" | "vi",
  to: "zh" | "vi",
): Promise<string> {
  return translateViaChannels(ctx, text, from, to, true);
}

const sttStatusResponse = z.object({
  deepgram_configured: z.boolean(),
  deepgram_healthy: z.boolean(),
  groq_configured: z.boolean(),
  groq_healthy: z.boolean(),
  // This month's real usage, split per channel (task 04): each
  // figure is summed from stt_usage rows of that provider only.
  deepgram_month_seconds: z.number(),
  groq_month_seconds: z.number(),
  month_audio_seconds: z.number(),
  month_calls: z.number(),
  // The channel the auto router would use right now, and the
  // recent failover history (newest first, at most 5).
  active_provider: z.enum(["deepgram", "groq", "none"]),
  recent_switches: z.array(
    z.object({
      from_provider: z.string(),
      to_provider: z.string(),
      reason: z.string(),
      at: z.string(),
    }),
  ),
});

const transcribeSpeechResponse = z.object({
  configured: z.boolean(),
  ok: z.boolean(),
  transcript: z.string(),
  duration_sec: z.number(),
  // The serving channel's own confidence (0..1) for this
  // transcript — Deepgram's alternative confidence, or Whisper's
  // segment-score equivalent — so the call screen can drop
  // low-confidence interim results (noise the recogniser barely
  // believes). -1 when the channel reported none.
  confidence: z.number(),
  error: z.string(),
  // Which channel actually produced this result ("none" when no
  // channel is configured), and whether serving it involved an
  // automatic failover switch on this very call.
  provider: z.enum(["deepgram", "groq", "none"]),
  switched: z.boolean(),
});

const translationStatusResponse = z.object({
  mt3_configured: z.boolean(),
  mt3_healthy: z.boolean(),
  mt3_error: z.string(),
  openrouter_configured: z.boolean(),
  openrouter_healthy: z.boolean(),
  openrouter_error: z.string(),
  gemini_configured: z.boolean(),
  gemini_healthy: z.boolean(),
  glm_configured: z.boolean(),
  // Deprecated compatibility field; the retired domestic route always reports none.
  glm_route: z.enum(["direct", "none"]),
  glm_healthy: z.boolean(),
  // The channel the translation router would use right now.
  // "none" = no channel is configured, so translation fails
  // honestly instead of falling back to fixed phrases.
  active_channel: z.enum(["mt3", "openrouter", "gemini", "glm", "none"]),
  // This month's real usage in source characters, split per
  // channel — summed from translation_usage rows of that channel
  // only, written only by successful calls. inference_month_chars
  // counts rows from the retired built-in engine, kept so old
  // months still add up. month_chars is the all-channels total.
  mt3_month_chars: z.number(),
  openrouter_month_chars: z.number(),
  gemini_month_chars: z.number(),
  glm_month_chars: z.number(),
  inference_month_chars: z.number(),
  month_chars: z.number(),
  recent_switches: z.array(
    z.object({
      from_channel: z.string(),
      to_channel: z.string(),
      reason: z.string(),
      at: z.string(),
    }),
  ),
});

/* Unified service status (voice chain task 10): ONE aggregate
   response for the failover overview page — STT, translation and
   TTS in a single round trip. Every figure is summed live from
   the same usage / switch tables the per-area status actions
   read (stt_usage, translation_usage, stt_switches,
   translation_switches), and the configured / healthy flags come
   from the same read-only privileged probes, so the overview can
   never disagree with the per-area pages. TTS carries no server
   figure at all: translated voice is synthesized on each device
   by the system speech engine (browser speechSynthesis), so
   there is nothing to configure, probe or count server-side —
   the block only states that fact for the page to render.
   Per-channel STT call counts are included here because the
   overview shows seconds AND call counts side by side. */
const serviceStatusResponse = z.object({
  stt: z.object({
    deepgram_configured: z.boolean(),
    deepgram_healthy: z.boolean(),
    groq_configured: z.boolean(),
    groq_healthy: z.boolean(),
    active_provider: z.enum(["deepgram", "groq", "none"]),
    deepgram_month_seconds: z.number(),
    deepgram_month_calls: z.number(),
    groq_month_seconds: z.number(),
    groq_month_calls: z.number(),
    month_audio_seconds: z.number(),
    month_calls: z.number(),
    recent_switches: z.array(
      z.object({
        from_provider: z.string(),
        to_provider: z.string(),
        reason: z.string(),
        at: z.string(),
      }),
    ),
  }),
  translation: z.object({
    mt3_configured: z.boolean(),
    mt3_healthy: z.boolean(),
    mt3_error: z.string(),
    openrouter_configured: z.boolean(),
    openrouter_healthy: z.boolean(),
    openrouter_error: z.string(),
    gemini_configured: z.boolean(),
    gemini_healthy: z.boolean(),
    glm_configured: z.boolean(),
    glm_route: z.enum(["direct", "none"]),
    glm_healthy: z.boolean(),
    active_channel: z.enum(["mt3", "openrouter", "gemini", "glm", "none"]),
    mt3_month_chars: z.number(),
    openrouter_month_chars: z.number(),
    gemini_month_chars: z.number(),
    glm_month_chars: z.number(),
    inference_month_chars: z.number(),
    month_chars: z.number(),
    recent_switches: z.array(
      z.object({
        from_channel: z.string(),
        to_channel: z.string(),
        reason: z.string(),
        at: z.string(),
      }),
    ),
  }),
  tts: z.object({
    // "system" = the device's own speech synthesis (browser
    // speechSynthesis), synthesized locally on each side. No
    // server channel, no key, no quota, no usage counting.
    mode: z.literal("system"),
  }),
});

const contactOut = z.object({
  id: z.number(),
  name: z.string(),
  phone: z.string(),
  note: z.string(),
  // The verified YueLiao ID this contact is friends with (""
  // for hand-added address-book entries).
  yueliao_id: z.string(),
  created_at: z.string(),
});

const messageOut = z.object({
  id: z.number(),
  conversation_id: z.number(),
  sender: z.enum(["me", "them"]),
  source_lang: lang.optional(),
  delivered: z.boolean().optional(),
  read_at: z.string().optional(),
  original: z.string(),
  translation: z.string(),
  corrected: z.boolean(),
  created_at: z.string(),
});

const settingsOut = z.object({
  profile_name: z.string(),
  gender: z.enum(["male", "female", "hidden"]),
  region: z.string(),
  email: z.string(),
  account_id: z.string(),
  signature: z.string(),
  theme: z.enum(["system", "light", "dark", "night"]),
  subtitle_size: z.enum(["small", "standard", "large"]),
  auto_translate: z.boolean(),
  caption_final_only: z.boolean(),
  notify_messages: z.boolean(),
  notify_calls: z.boolean(),
  show_online: z.boolean(),
  read_receipts: z.boolean(),
  two_factor: z.boolean(),
  ui_language: z.enum(["zh", "vi"]),
  default_from: lang,
  default_to: lang,
  // Language the user never wants auto-translated in chat
  // ("none" = translate everything). Telegram-style exclusion.
  no_translate_lang: z.enum(["none", "zh", "vi"]),
  logged_out: z.boolean(),
  // The signed-in account's email ("" when no account is bound,
  // and "" for Telegram accounts, which have no email). The
  // account row itself lives in the accounts table and
  // survives logout; this is only the session marker.
  account_email: z.string(),
  // Which login provider the signed-in account is bound to:
  // "email" (code / password login), "telegram" (Telegram OIDC)
  // or "none" (signed out). The provider abstraction lives here:
  // the session and the account core are provider-agnostic, each
  // provider only proves an identity and binds it to an account.
  account_provider: z.enum(["email", "telegram", "none"]),
  // The signed-in account's Telegram username without "@"
  // ("" unless the account is Telegram-bound and the ID token
  // carried a preferred_username).
  telegram_username: z.string(),
  // Profile picture URL taken from the Telegram ID token at
  // first authorization ("" for email accounts / no picture).
  profile_picture: z.string(),
  // LiveKit credentials never leave the server — not the secret,
  // and not the API key or WS URL either. They resolve from the
  // settings table first, with the LIVEKIT_* server environment
  // variables as the per-field fallback (see readLiveKitCreds).
  // The client learns only whether the service is configured;
  // the call token (which carries the WS URL for that one call)
  // is minted per call by the livekitToken action.
  livekit_api_secret_set: z.boolean(),
  livekit_configured: z.boolean(),
});

type SettingsRow = z.infer<typeof settingsOut>;

/* YueLiao IDs are pure 9-digit numbers (the old VT-prefixed form
   was retired 2026-12-04: stored IDs were migrated by stripping
   the prefix, and sendFriendRequest still accepts the VT form on
   input so an old shared ID keeps working). IDs are minted from
   crypto randomness with rejection sampling (no modulo bias):
   Math.random() is seeded and predictable, and a predictable
   public handle lets anyone enumerate accounts. */
function generateAccountId(): string {
  const range = 900_000_000;
  const max = Math.floor(2 ** 32 / range) * range;
  const sample = new Uint32Array(1);
  let value: number;
  do {
    crypto.getRandomValues(sample);
    value = sample[0]!;
  } while (value >= max);
  return String(100_000_000 + (value % range));
}

/* Normalizes a YueLiao ID typed or pasted by a user: trims,
   uppercases and strips one legacy VT prefix, so both the pure
   9-digit form and the old VT form resolve to the same account. */
function normalizeYueliaoId(raw: string): string {
  const cleaned = raw.trim().toUpperCase().replace(/\s+/g, "");
  return cleaned.startsWith("VT") ? cleaned.slice(2) : cleaned;
}

/* Account settings never inherit data from the legacy shared settings table. */
async function readSettings(
  ctx: Ctx,
  sessionToken?: string,
): Promise<SettingsRow> {
  const sessionAccount = await resolveSessionAccount(ctx, sessionToken);
  const map = sessionAccount ? await readAccountSettings(ctx, sessionAccount.id) : new Map<string, string>();
  const lkCreds = await readLiveKitCreds(ctx);
  const accountId = sessionAccount ? await ensureAccountYueliaoId(ctx, sessionAccount) : "";
  const theme = map.get("theme");
  const subtitle = map.get("subtitle_size");
  const from = map.get("default_from");
  const to = map.get("default_to");
  const defFrom = from === "vi" ? "vi" : "zh";
  const genderRaw = map.get("gender");
  return {
    // The profile name is strictly the session account's own —
    // never the shared key, which may hold a DIFFERENT account's
    // name on a multi-device server. Signed out (no token, or a
    // token that no longer resolves) it is the default; Telegram
    // logins backfill the name from the ID token (see
    // loginWithTelegram), and profile edits write the account
    // row (see updateSettings).
    profile_name: sessionAccount?.profileName || "我",
    gender: genderRaw === "male" || genderRaw === "female" ? genderRaw : "hidden",
    region: map.get("region") ?? "",
    email: sessionAccount?.email ?? map.get("email") ?? "",
    account_id: accountId,
    signature: map.get("signature") ?? "",
    // Default appearance is 浅色 (pearl white-translucent) — the
    // bright glass look; 夜色 stays selectable in 通用 → 外观.
    theme:
      theme === "dark" || theme === "night" || theme === "system"
        ? theme
        : "light",
    subtitle_size:
      subtitle === "small" || subtitle === "large" ? subtitle : "standard",
    auto_translate: map.get("auto_translate") !== "0",
    caption_final_only: ctx.captionFinalOnly === true,
    notify_messages: map.get("notify_messages") !== "0",
    notify_calls: map.get("notify_calls") !== "0",
    show_online: map.get("show_online") !== "0",
    read_receipts: map.get("read_receipts") === "1",
    two_factor: map.get("two_factor") === "1",
    ui_language: map.get("ui_language") === "vi" ? "vi" : "zh",
    no_translate_lang:
      map.get("no_translate_lang") === "zh"
        ? "zh"
        : map.get("no_translate_lang") === "vi"
          ? "vi"
          : "none",
    default_from: defFrom,
    default_to: to === "zh" || to === "vi" ? to : defFrom === "zh" ? "vi" : "zh",
    // Signed-in state and identity come from the token's account
    // alone — another device signing in (or out) on the shared
    // server must not flip this device, and a token-less request
    // is signed out, full stop.
    logged_out: !sessionAccount,
    account_email: sessionAccount?.email ?? "",
    account_provider: !sessionAccount
      ? "none"
      : sessionAccount.telegramId
        ? "telegram"
        : "email",
    telegram_username: sessionAccount?.telegramUsername ?? "",
    profile_picture: sessionAccount?.profilePicture ?? "",
    // The credentials themselves never leave the server; the client
    // only learns whether the deployment environment is configured.
    livekit_api_secret_set: Boolean(lkCreds.apiSecret),
    livekit_configured: Boolean(lkCreds.wsUrl && lkCreds.apiKey && lkCreds.apiSecret),
  };
}

/* ---------- Email accounts (Resend verification codes) ----------
   Registration, code login and email change are proven by a
   6-digit code emailed through Resend. The API key lives in the
   server environment (RESEND_API_KEY) and is only ever read by
   the privileged mail functions (server/src/privileged.ts) —
   action code checks configuration and sends through
   ctx.executePrivileged. No key -> sendEmailCode reports
   mail_configured=false and stores nothing, so the UI hides the
   code entries instead of showing a dead entry with an error.
   Passwords are PBKDF2-SHA256 hashes (WebCrypto); codes are
   salted SHA-256 hashes — plaintext codes are never stored and
   never returned. */

const CODE_TTL_MS = 10 * 60 * 1000;
const CODE_COOLDOWN_MS = 60 * 1000;
const CODE_MAX_ATTEMPTS = 5;
/* Per-address daily brake on verification codes (5/day across
   purposes): sending more would burn mail quota and let one
   address be spammed. The host adds a per-IP hourly brake
   (10/hour) on top of this. */
const EMAIL_DAILY_PER_ADDRESS = 5;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type CodePurpose = "register" | "login" | "change";

function normalizeEmail(raw: string): string {
  const email = raw.trim().toLowerCase();
  if (!EMAIL_RE.test(email)) throw new Error("邮箱格式不正确");
  return email;
}

async function findAccount(ctx: Ctx, email: string) {
  const db = ctx.db<typeof schema>();
  const [row] = await db
    .select()
    .from(schema.accounts)
    .where(eq(schema.accounts.email, email))
    .limit(1);
  return row ?? null;
}

/* The Telegram provider's account lookup: the ID token's `sub`
   (Telegram's unique user ID) is the binding key. */
async function findAccountByTelegram(ctx: Ctx, telegramId: string) {
  const db = ctx.db<typeof schema>();
  const [row] = await db
    .select()
    .from(schema.accounts)
    .where(eq(schema.accounts.telegramId, telegramId))
    .limit(1);
  return row ?? null;
}

/* Shared Telegram sign-in, used by the OIDC login and the Mini
   App login alike: binds a VERIFIED Telegram identity to an
   account and starts the same device session email login uses.
   First authorization registers automatically, bound to the
   Telegram id (unique) with a fresh numeric YueLiao ID. The
   profile belongs to the ACCOUNT, not to the shared settings:
   the display name / picture / username are stored on the
   account row, so this phone signing in never renames another
   phone's account. First registration fills them from the
   Telegram profile; later logins only backfill fields the
   account does not have yet (accounts created before
   per-account profiles heal on their next login) and refresh
   the username — a profile the user edited is never
   overwritten. `sub` is the Telegram user id (the OIDC `sub`
   and the Mini App `user.id` are the same id). */
async function startTelegramSession(
  ctx: Ctx,
  profile: { sub: string; name: string; username: string; picture: string },
) {
  const db = ctx.db<typeof schema>();
  let account = await findAccountByTelegram(ctx, profile.sub);
  const isNewAccount = !account;
  if (!account) {
    // The unique index is the backstop — if a concurrent first
    // login won the insert race, fall back to its row.
    try {
      const [created] = await db
        .insert(schema.accounts)
        .values({
          email: null,
          passwordHash: "",
          telegramId: profile.sub,
          yueliaoId: await mintYueliaoId(ctx),
        })
        .returning();
      account = created ?? null;
    } catch {
      account = await findAccountByTelegram(ctx, profile.sub);
    }
    if (!account) throw new Error("Telegram 登录失败，请稍后重试");
  }
  const displayName = profile.name.trim().slice(0, 20);
  const accountProfile: {
    profileName?: string;
    profilePicture?: string;
    telegramUsername: string;
  } = { telegramUsername: profile.username };
  if (isNewAccount || !account.profileName) {
    if (displayName) accountProfile.profileName = displayName;
  }
  if (isNewAccount || !account.profilePicture) {
    if (profile.picture) accountProfile.profilePicture = profile.picture;
  }
  await db
    .update(schema.accounts)
    .set(accountProfile)
    .where(eq(schema.accounts.id, account.id));
  return startAccountSession(ctx, account);
}

/* Mints a YueLiao ID (9 digits) that no account holds yet.
   Candidates are checked against the accounts table; the unique
   index is the backstop if a checked candidate still loses a
   race at write time (the writer's retry loop mints another). */
async function mintYueliaoId(ctx: Ctx): Promise<string> {
  const db = ctx.db<typeof schema>();
  for (let attempt = 0; attempt < 20; attempt++) {
    const candidate = generateAccountId();
    const [clash] = await db
      .select({ id: schema.accounts.id })
      .from(schema.accounts)
      .where(eq(schema.accounts.yueliaoId, candidate))
      .limit(1);
    if (!clash) return candidate;
  }
  throw new Error("越聊 ID 生成失败，请稍后重试");
}

/* Returns the account's YueLiao ID, generating and persisting one
   first when the account predates the yueliao_id column (the
   lazy backfill for existing accounts). Once set it never
   changes — it is the account's permanent public handle. */
async function ensureAccountYueliaoId(
  ctx: Ctx,
  account: { id: number; yueliaoId: string | null },
): Promise<string> {
  if (account.yueliaoId) return account.yueliaoId;
  const db = ctx.db<typeof schema>();
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = await mintYueliaoId(ctx);
    try {
      await db
        .update(schema.accounts)
        .set({ yueliaoId: candidate })
        .where(eq(schema.accounts.id, account.id));
      return candidate;
    } catch {
      // The write lost a race: either this account already got an
      // ID (keep that one) or another account took the candidate
      // (mint a fresh one and retry).
      const [fresh] = await db
        .select()
        .from(schema.accounts)
        .where(eq(schema.accounts.id, account.id))
        .limit(1);
      if (fresh?.yueliaoId) return fresh.yueliaoId;
    }
  }
  throw new Error("越聊 ID 生成失败，请稍后重试");
}

type AccountRow = typeof schema.accounts.$inferSelect;

async function readAccountSettings(ctx: Ctx, accountId: number): Promise<Map<string, string>> {
  const rows = await ctx.db<typeof schema>().select().from(schema.accountSettings)
    .where(eq(schema.accountSettings.accountId, accountId));
  return new Map(rows.map(({ key, value }) => [key, value]));
}

/* Chat-message push, best-effort: after a message is stored, look up
   the recipient's Telegram user id (the bot chat id, stored on the
   account row by the Telegram logins) and send one bot message —
   sender name + original (+ translation when attached) with a button
   back to the app. No Telegram login on the recipient means no id:
   silently skipped, never an error. Any failure is logged and the
   message send itself is unaffected — this helper never throws. */
async function notifyRecipientByTelegram(
  ctx: Ctx,
  args: { owner: AccountRow; peerYueliaoId: string | null | undefined; original: string; translation: string },
): Promise<void> {
  try {
    if (!args.peerYueliaoId) return;
    const db = ctx.db<typeof schema>();
    const [peer] = await db
      .select({ id: schema.accounts.id, telegramId: schema.accounts.telegramId })
      .from(schema.accounts)
      .where(and(
        eq(schema.accounts.yueliaoId, args.peerYueliaoId),
        sql`${schema.accounts.id} <> ${args.owner.id}`,
      ))
      .limit(1);
    const chatId = peer?.telegramId?.trim();
    if (!peer || !chatId) return;
    // The recipient's own switch wins: notify_messages off means
    // no push, even though the sender's message was stored fine.
    // Absent key = on (the settings default).
    const prefs = await readAccountSettings(ctx, peer.id);
    if (prefs.get("notify_messages") === "0") return;
    const lang = prefs.get("ui_language") === "vi" ? "vi" as const : "zh" as const;
    const text = buildPushText({
      senderName: args.owner.profileName,
      original: args.original,
      translation: args.translation,
      lang,
    });
    await ctx.executePrivileged(privileged.telegramSendMessage, {
      chat_id: chatId,
      text,
      button_label: buildPushButtonLabel(lang),
    });
  } catch (e) {
    console.warn(`[TelegramPush] notify failed: ${e instanceof Error ? e.message : "unknown"}`);
  }
}

async function setAccountSettings(
  ctx: Ctx, accountId: number, writes: { key: string; value: string }[],
): Promise<void> {
  for (const w of writes) {
    await ctx.db<typeof schema>().insert(schema.accountSettings).values({ accountId, ...w }).onConflictDoUpdate({
      target: [schema.accountSettings.accountId, schema.accountSettings.key],
      set: { value: w.value },
    });
  }
}

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
function requestSessionToken(ctx: Ctx, supplied?: string): string | undefined {
  const token = (ctx.sessionToken ?? supplied)?.trim();
  return token && /^[0-9a-f]{64}$/.test(token) ? token : undefined;
}

async function createDeviceSession(
  ctx: Ctx,
  accountId: number,
): Promise<string> {
  const token = randomHex(32);
  const db = ctx.db<typeof schema>();
  await db.insert(schema.accountSessions).values({
    tokenHash: await hashSessionToken(token),
    accountId,
  });
  return token;
}

async function deleteDeviceSession(
  ctx: Ctx,
  sessionToken: string,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  await db
    .delete(schema.accountSessions)
    .where(
      eq(schema.accountSessions.tokenHash, await hashSessionToken(sessionToken)),
    );
}

export async function resolveSessionAccount(
  ctx: Ctx,
  sessionToken?: string,
): Promise<AccountRow | null> {
  const token = requestSessionToken(ctx, sessionToken);
  if (!token) return null;
  const db = ctx.db<typeof schema>();
  const [session] = await db
    .select({ accountId: schema.accountSessions.accountId })
    .from(schema.accountSessions)
    .where(
      and(
        eq(schema.accountSessions.tokenHash, await hashSessionToken(token)),
        gt(schema.accountSessions.createdAt, new Date(Date.now() - SESSION_TTL_MS)),
      ),
    )
    .limit(1);
  if (!session) return null;
  const [account] = await db
    .select()
    .from(schema.accounts)
    .where(eq(schema.accounts.id, session.accountId))
    .limit(1);
  return account ?? null;
}

async function startAccountSession(
  ctx: Ctx,
  account: AccountRow,
): Promise<{ settings: SettingsRow; session_token: string }> {
  const previous = requestSessionToken(ctx);
  if (previous) await deleteDeviceSession(ctx, previous);
  const session_token = await createDeviceSession(ctx, account.id);
  ctx.invalidateQueries();
  // Read back through the NEW token: identity comes from the
  // token's account, and a token-less read would (correctly)
  // report this device as signed out.
  return { settings: await readSettings({ ...ctx, sessionToken: session_token }), session_token };
}

async function startSession(
  ctx: Ctx,
  email: string,
): Promise<{ settings: SettingsRow; session_token: string }> {
  const account = await findAccount(ctx, email);
  if (!account) throw new Error("账号不存在");
  return startAccountSession(ctx, account);
}

async function requireSessionAccount(
  ctx: Ctx,
  sessionToken?: string,
): Promise<AccountRow> {
  const account = await resolveSessionAccount(ctx, sessionToken);
  if (!account) throw new Error("请先登录");
  return account;
}

async function requireOwnedContact(ctx: Ctx, id: number) {
  const account = await requireSessionAccount(ctx);
  const [row] = await ctx.db<typeof schema>().select().from(schema.contacts)
    .where(and(eq(schema.contacts.id, id), eq(schema.contacts.ownerAccountId, account.id))).limit(1);
  if (!row) throw new Error("联系人不存在");
  return row;
}

async function requireOwnedConversation(ctx: Ctx, id: number) {
  const account = await requireSessionAccount(ctx);
  const [row] = await ctx.db<typeof schema>().select({ id: schema.conversations.id, contact: schema.contacts })
    .from(schema.conversations)
    .innerJoin(schema.contacts, eq(schema.contacts.id, schema.conversations.contactId))
    .where(and(eq(schema.conversations.id, id), eq(schema.contacts.ownerAccountId, account.id))).limit(1);
  if (!row) throw new Error("会话不存在");
  return row;
}

async function getOrCreateOwnedConversationId(db: ReturnType<Ctx["db"]>, contactId: number): Promise<number> {
  // The NOT EXISTS check and insert are a single serialized SQLite write.
  await db.run(sql`INSERT INTO conversations (contact_id, created_at)
    SELECT ${contactId}, ${Date.now()} WHERE EXISTS (SELECT 1 FROM contacts WHERE id = ${contactId})
    AND NOT EXISTS (SELECT 1 FROM conversations WHERE contact_id = ${contactId})`);
  const [row] = await db.select({ id: schema.conversations.id }).from(schema.conversations)
    .where(eq(schema.conversations.contactId, contactId)).orderBy(asc(schema.conversations.id)).limit(1);
  if (!row) throw new Error("会话不存在");
  return row.id;
}

async function requireOwnedMessage(ctx: Ctx, id: number) {
  const account = await requireSessionAccount(ctx);
  const [row] = await ctx.db<typeof schema>().select({ message: schema.messages })
    .from(schema.messages)
    .innerJoin(schema.conversations, eq(schema.conversations.id, schema.messages.conversationId))
    .innerJoin(schema.contacts, eq(schema.contacts.id, schema.conversations.contactId))
    .where(and(eq(schema.messages.id, id), eq(schema.contacts.ownerAccountId, account.id))).limit(1);
  if (!row) throw new Error("消息不存在");
  return row.message;
}

function ownedDeletionStatements(ctx: Ctx, accountId: number): [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]] {
  const db = ctx.db<typeof schema>();
  const contacts = db.select({ id: schema.contacts.id }).from(schema.contacts)
    .where(eq(schema.contacts.ownerAccountId, accountId));
  const conversations = db.select({ id: schema.conversations.id }).from(schema.conversations)
    .where(sql`${schema.conversations.contactId} in (${contacts})`);
  return [
    db.delete(schema.messages).where(sql`${schema.messages.conversationId} in (${conversations})`),
    db.delete(schema.conversations).where(sql`${schema.conversations.contactId} in (${contacts})`),
    db.delete(schema.calls).where(eq(schema.calls.ownerAccountId, accountId)),
    db.delete(schema.translations).where(eq(schema.translations.ownerAccountId, accountId)),
    db.delete(schema.feedback).where(eq(schema.feedback.ownerAccountId, accountId)),
    db.delete(schema.glossary).where(eq(schema.glossary.ownerAccountId, accountId)),
    db.delete(schema.contacts).where(eq(schema.contacts.ownerAccountId, accountId)),
    // Friend requests name this account on either side: a deleted
    // account must leave no pending request in anyone's inbox.
    // (The FK cascade on the accounts table would also remove
    // them, but only when foreign_keys is on — delete explicitly
    // so the cleanup does not depend on the pragma.)
    db.delete(schema.friendRequests).where(or(
      eq(schema.friendRequests.senderAccountId, accountId),
      eq(schema.friendRequests.recipientAccountId, accountId),
    )),
    // Call signals name this account as caller or callee: a
    // ringing row left behind would keep ringing a deleted
    // account's peer.
    db.delete(schema.callSignals).where(or(
      eq(schema.callSignals.fromAccountId, accountId),
      eq(schema.callSignals.calleeAccountId, accountId),
    )),
    // Captions are per-room shared records; only the rows this
    // account authored go — the peer's captions stay.
    db.delete(schema.callCaptions).where(eq(schema.callCaptions.authorAccountId, accountId)),
  ];
}

/* For the email-only flows (change email, change password,
   send-a-change-code): the session account must be an email
   account. A Telegram account has no email credential to change
   and gets a clear refusal instead of a confusing failure. */
async function requireSessionEmail(
  ctx: Ctx,
  sessionToken?: string,
): Promise<string> {
  const account = await requireSessionAccount(ctx, sessionToken);
  if (!account.email) {
    throw new Error("当前账号通过 Telegram 登录，没有绑定邮箱");
  }
  return account.email;
}

/* Verifies (and consumes) the freshest outstanding code for an
   email + purpose. Throws a user-facing Error on every failure
   path; a wrong guess burns one of the code's 5 attempts. */
async function verifyEmailCode(
  ctx: Ctx,
  email: string,
  purpose: CodePurpose,
  code: string,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const [row] = await db
    .select()
    .from(schema.emailCodes)
    .where(
      and(
        eq(schema.emailCodes.email, email),
        eq(schema.emailCodes.purpose, purpose),
        eq(schema.emailCodes.consumed, 0),
      ),
    )
    .orderBy(desc(schema.emailCodes.id))
    .limit(1);
  if (!row) throw new Error("请先获取验证码");
  const consume = () =>
    db
      .update(schema.emailCodes)
      .set({ consumed: 1 })
      .where(and(eq(schema.emailCodes.id, row.id), eq(schema.emailCodes.consumed, 0)))
      .returning({ id: schema.emailCodes.id });
  if (row.expiresAt.getTime() <= Date.now()) {
    await consume();
    throw new Error("验证码已过期，请重新获取");
  }
  if (row.attempts >= CODE_MAX_ATTEMPTS) {
    await consume();
    throw new Error("验证码错误次数过多，请重新获取");
  }
  if (!hexEqual(await hashCode(code, row.salt), row.codeHash)) {
    await db
      .update(schema.emailCodes)
      .set({ attempts: sql`${schema.emailCodes.attempts} + 1` })
      .where(and(eq(schema.emailCodes.id, row.id), eq(schema.emailCodes.consumed, 0),
        sql`${schema.emailCodes.attempts} < ${CODE_MAX_ATTEMPTS}`));
    throw new Error("验证码不正确");
  }
  const used = await db.update(schema.emailCodes).set({ consumed: 1 })
    .where(and(eq(schema.emailCodes.id, row.id), eq(schema.emailCodes.consumed, 0),
      gt(schema.emailCodes.expiresAt, new Date()),
      sql`${schema.emailCodes.attempts} < ${CODE_MAX_ATTEMPTS}`))
    .returning({ id: schema.emailCodes.id });
  if (used.length === 0) throw new Error("验证码已失效，请重新获取");
}

/* STT failover state (voice chain task 04). Deepgram is the
   primary channel; Groq Whisper is the backup (it replaced the
   Azure Speech backup — Azure's free tier gates signup behind
   card verification, so the user dropped it). The state lives in
   this module because the action runtime is a single long-lived
   process per artifact: after a Deepgram failure the router stays
   on Groq for a cooldown instead of paying a doomed Deepgram
   call for every 2.5s chunk, then retries Deepgram — a success
   there switches back and is logged like any other switch. Every
   switch (both directions) is also written to the stt_switches
   table with the failing channel's own error as the reason. */
type SttProvider = "deepgram" | "groq";
const STT_RETRY_AFTER_MS = 60_000;
const sttFailover: { active: SttProvider; retryDeepgramAt: number } = {
  active: "deepgram",
  retryDeepgramAt: 0,
};

async function logSttSwitch(
  ctx: Ctx,
  from: SttProvider,
  to: SttProvider,
  reason: string,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  await db.insert(schema.sttSwitches).values({
    fromProvider: from,
    toProvider: to,
    reason,
  });
}

/* Resolve the full credential set from server environment only. */
async function readLiveKitCreds(ctx: Ctx) {
  try {
    const env = await ctx.executePrivileged(privileged.livekitEnvCreds, {});
    return { wsUrl: env.ws_url, apiKey: env.api_key, apiSecret: env.api_secret };
  } catch {
    return { wsUrl: "", apiKey: "", apiSecret: "" };
  }
}

async function requireCaptionRoom(ctx: Ctx, room: string, token?: string, write = false) {
  const actor = await requireSessionAccount(ctx, token);
  const id = Number(/^yueliao-signal-([1-9]\d*)$/.exec(room)?.[1]);
  const signal = Number.isSafeInteger(id) ? await readParticipantSignal(ctx, id, actor.id) : undefined;
  if (!signal || (signal.status !== "active" && (write || signal.status !== "ended"))) {
    throw new Error("当前通话字幕不可用");
  }
  return actor;
}

export const Actions = {
  // ---------- Contacts ----------
  listContacts: defineAction({
    description:
      "Lists the authenticated account’s contacts in creation order.",
    request: z.object({
      session_token: z.string().trim().max(128).optional(),
    }),
    response: z.object({ contacts: z.array(contactOut) }),
    privileged: [privileged.livekitEnvCreds],
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const owner = await requireSessionAccount(ctx, args.session_token);
      const rows = await db.select().from(schema.contacts)
        .where(eq(schema.contacts.ownerAccountId, owner.id)).orderBy(asc(schema.contacts.id));
      return {
        contacts: rows.map((r) => ({
          id: r.id,
          name: r.name,
          phone: r.phone,
          note: r.note,
          yueliao_id: r.yueliaoId,
          created_at: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  sendFriendRequest: defineAction({
    description:
      "Sends a friend request by YueLiao ID: the ID is verified against the accounts table (it must belong to a real account, and not to the caller), then a pending request is created — one per pair. The other side accepts it from the friend-requests sheet; only then do both sides get each other as contacts (via the migration trigger).",
    request: z.object({
      yueliao_id: z.string().trim().min(1).max(20),
      name: z.string().trim().min(1).max(40),
      session_token: z.string().optional(),
    }),
    response: requestResult,
    privileged: [privileged.livekitEnvCreds],
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      // Pure 9-digit IDs are the current form; the legacy VT
      // prefix is stripped so an old shared ID still resolves.
      const targetId = normalizeYueliaoId(args.yueliao_id);
      if (!/^\d{9}$/.test(targetId)) {
        throw new Error("越聊 ID 格式不对：应为 9 位数字");
      }
      const settings = await readSettings(ctx, args.session_token);
      const me = await resolveSessionAccount(ctx, args.session_token);
      if (!me || settings.logged_out) {
        throw new Error("请先登录越聊账号，再用 ID 添加好友");
      }
      const myId = await ensureAccountYueliaoId(ctx, me);
      if (targetId === myId) throw new Error("这是你自己的 ID");
      const [target] = await db
        .select()
        .from(schema.accounts)
        .where(eq(schema.accounts.yueliaoId, targetId))
        .limit(1);
      if (!target) throw new Error("该越聊 ID 不存在，请确认后重试");
      const result = await sendRequest(ctx, me, target, myId, targetId, args.name);
      ctx.invalidateQueries();
      return result;
    },
  }),

  listFriendRequests: defineAction({
    description:
      "Lists the authenticated account's friend requests: incoming pending requests and outgoing requests, with the pending count.",
    request: z.object({
      session_token: z.string().optional(),
    }),
    response: inboxOut,
    privileged: [privileged.livekitEnvCreds],
    async handler(ctx, args) {
      const owner = await requireSessionAccount(ctx, args.session_token);
      return listRequests(ctx, owner.id);
    },
  }),

  respondFriendRequest: defineAction({
    description:
      "Accepts or declines a friend request addressed to the authenticated account. Accepting flips the status and the migration trigger inserts both owned contacts; declining only changes the status.",
    request: z.object({
      id: z.number().int(),
      decision: z.enum(["accepted", "declined"]),
      session_token: z.string().optional(),
    }),
    response: z.object({ status: friendRequestState }),
    privileged: [privileged.livekitEnvCreds],
    async handler(ctx, args) {
      const me = await requireSessionAccount(ctx, args.session_token);
      const result = await respondToRequest(ctx, me.id, args.id, args.decision);
      ctx.invalidateQueries();
      return result;
    },
  }),

  addContact: defineAction({
    description: "Adds a contact with a name and optional phone and note.",
    request: z.object({
      name: z.string().trim().min(1).max(40),
      phone: z.string().trim().max(30).default(""),
      note: z.string().trim().max(80).default(""),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const owner = await requireSessionAccount(ctx);
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .insert(schema.contacts)
        .values({ ownerAccountId: owner.id, name: args.name, phone: args.phone, note: args.note })
        .returning({ id: schema.contacts.id });
      if (!row) throw new Error("addContact: insert returned no rows");
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  updateContact: defineAction({
    description: "Updates a contact's name, phone and note.",
    request: z.object({
      id: z.number().int().positive(),
      name: z.string().trim().min(1).max(40),
      phone: z.string().trim().max(30).default(""),
      note: z.string().trim().max(80).default(""),
    }),
    response: z.object({ ok: z.literal(true) }),
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const owner = await requireSessionAccount(ctx);
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.contacts)
        .set({ name: args.name, phone: args.phone, note: args.note })
        .where(and(eq(schema.contacts.id, args.id), eq(schema.contacts.ownerAccountId, owner.id)));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteContact: defineAction({
    description:
      "Deletes a contact together with its conversations and messages; call logs keep the name snapshot.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.literal(true) }),
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const owner = await requireSessionAccount(ctx);
      await requireOwnedContact(ctx, args.id);
      const db = ctx.db<typeof schema>();
      const convs = db.select({ id: schema.conversations.id }).from(schema.conversations)
        .where(eq(schema.conversations.contactId, args.id));
      await db.batch([
        db.delete(schema.messages).where(sql`${schema.messages.conversationId} IN (${convs})`),
        db.delete(schema.conversations).where(eq(schema.conversations.contactId, args.id)),
        db.update(schema.calls).set({ contactId: null })
          .where(and(eq(schema.calls.contactId, args.id), eq(schema.calls.ownerAccountId, owner.id))),
        db.delete(schema.contacts).where(and(eq(schema.contacts.id, args.id), eq(schema.contacts.ownerAccountId, owner.id))),
      ]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ---------- Conversations & messages ----------
  listConversations: defineAction({
    description:
      "Lists conversations with their contact and last message, most recent activity first.",
    request: z.object({}),
    response: z.object({
      conversations: z.array(
        z.object({
          id: z.number(),
          contact_id: z.number(),
          contact_name: z.string(),
          contact_note: z.string(),
          last_original: z.string(),
          last_translation: z.string(),
          last_sender: z.enum(["me", "them"]).nullable(),
          last_at: z.string().nullable(),
          message_count: z.number(),
        }),
      ),
    }),
    async handler(ctx) {
      const owner = await requireSessionAccount(ctx);
      const db = ctx.db<typeof schema>();
      const rows = await db.select({
        id: schema.conversations.id,
        contact_id: schema.contacts.id,
        contact_name: schema.contacts.name,
        contact_note: schema.contacts.note,
        last_original: schema.messages.original,
        last_translation: schema.messages.translation,
        last_sender: schema.messages.sender,
        last_at: schema.messages.createdAt,
        message_count: sql<number>`(SELECT COUNT(*) FROM messages AS all_msg WHERE all_msg.conversation_id = ${schema.conversations.id})`,
      }).from(schema.conversations)
        .innerJoin(schema.contacts, eq(schema.contacts.id, schema.conversations.contactId))
        .leftJoin(schema.messages, sql`${schema.messages.id} = (
          SELECT last_msg.id FROM messages AS last_msg
          WHERE last_msg.conversation_id = ${schema.conversations.id}
          ORDER BY last_msg.id DESC LIMIT 1
        )`)
        .where(eq(schema.contacts.ownerAccountId, owner.id))
        .orderBy(desc(sql`COALESCE(${schema.messages.createdAt}, ${schema.conversations.createdAt})`));
      return { conversations: rows.map((r) => ({
        ...r,
        last_original: r.last_original ?? "",
        last_translation: r.last_translation ?? "",
        last_at: r.last_at?.toISOString() ?? null,
      })) };
    },
  }),

  getOrCreateConversation: defineAction({
    description: "Returns the conversation with a contact, creating it if needed.",
    request: z.object({ contact_id: z.number().int().positive() }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      await requireOwnedContact(ctx, args.contact_id);
      const db = ctx.db<typeof schema>();
      const id = await getOrCreateOwnedConversationId(db, args.contact_id);
      ctx.invalidateQueries();
      return { id };
    },
  }),

  listMessages: defineAction({
    description: "Lists a conversation's messages, oldest first.",
    request: z.object({
      conversation_id: z.number().int().positive(),
      before_id: z.number().int().positive().optional(),
      limit: z.number().int().min(1).max(150).default(80),
    }),
    response: z.object({ messages: z.array(messageOut), next_before_id: z.number().nullable() }),
    async handler(ctx, args) {
      await requireOwnedConversation(ctx, args.conversation_id);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.messages)
        .where(and(eq(schema.messages.conversationId, args.conversation_id),
          args.before_id ? sql`${schema.messages.id} < ${args.before_id}` : undefined))
        .orderBy(desc(schema.messages.id)).limit(args.limit + 1);
      const hasEarlier = rows.length > args.limit;
      const page = rows.slice(0, args.limit).reverse();
      return {
        next_before_id: hasEarlier ? page[0]?.id ?? null : null,
        messages: page.map((r) => ({
          id: r.id,
          conversation_id: r.conversationId,
          sender: r.sender,
          source_lang: r.sourceLang ?? undefined,
          delivered: r.delivered ?? undefined,
          read_at: r.peerReadAt?.toISOString(),
          original: r.original,
          translation: r.translation,
          corrected: r.corrected === 1,
          created_at: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  markConversationRead: defineAction({
    description: "Sends a read receipt only when the authenticated recipient opted in and read this conversation.",
    request: z.object({
      conversation_id: z.number().int().positive(),
      through_id: z.number().int().positive(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const owner = await requireSessionAccount(ctx);
      const view = await requireOwnedConversation(ctx, args.conversation_id);
      const prefs = await readAccountSettings(ctx, owner.id);
      if (prefs.get("read_receipts") !== "1" || !owner.yueliaoId || !view.contact.yueliaoId) return { ok: true };
      const db = ctx.db<typeof schema>();
      // Match only reciprocal, server-created mirrored rows. A client
      // never supplies an outgoing message ID or a sender identity.
      await db.run(sql`
        UPDATE messages AS outgoing
        SET peer_read_at = ${Date.now()}
        WHERE outgoing.sender = 'me' AND outgoing.delivered = 1
          AND outgoing.peer_read_at IS NULL
          AND outgoing.conversation_id IN (
            SELECT c.id FROM conversations c
            JOIN contacts f ON f.id = c.contact_id
            JOIN accounts a ON a.id = f.owner_account_id
            WHERE a.yueliao_id = ${view.contact.yueliaoId} AND f.yueliao_id = ${owner.yueliaoId}
          )
          AND EXISTS (
            SELECT 1 FROM messages AS incoming
            JOIN conversations c ON c.id = outgoing.conversation_id
            JOIN contacts f ON f.id = c.contact_id
            WHERE incoming.conversation_id = ${args.conversation_id}
              AND incoming.sender = 'them' AND incoming.id <= ${args.through_id}
              AND incoming.client_id = 'in:' || f.owner_account_id || ':' || c.id || ':' || substr(outgoing.client_id, 5)
          )
      `);
      return { ok: true };
    },
  }),

  sendMessage: defineAction({
    description: "Stores the sender’s original immediately; verified friends receive their own copy in the same database transaction.",
    request: z.object({
      conversation_id: z.number().int().positive(),
      sender: z.enum(["me", "them"]),
      text: z.string().trim().min(1).max(1000),
      source_lang: lang.optional(),
      client_message_id: z.string().trim().min(1).max(128).optional(),
      translation_override: z.string().trim().max(1000).optional(),
    }),
    response: z.object({ message: messageOut, delivered: z.boolean() }),
    privileged: [
      // Chat-message push through the Telegram bot (best-effort;
      // a missing declaration here makes executePrivileged refuse
      // the call, so the push silently never happens).
      privileged.telegramSendMessage,
    ],
    async handler(ctx, args) {
      if (args.sender !== "me") throw new Error("不能代替对方发送消息");
      const owner = await requireSessionAccount(ctx);
      const owned = await requireOwnedConversation(ctx, args.conversation_id);
      const db = ctx.db<typeof schema>();
      const key = args.client_message_id ?? randomHex(16);
      const clientId = `out:${key}`;
      const sourceLang = args.source_lang ?? "zh";
      const translation = args.translation_override ?? "";
      const messageResponse = (message: typeof schema.messages.$inferSelect, delivered: boolean) => ({
        message: {
          id: message.id, conversation_id: message.conversationId, sender: message.sender,
          original: message.original, translation: message.translation,
          source_lang: message.sourceLang ?? undefined, delivered: message.delivered ?? delivered,
          read_at: message.peerReadAt?.toISOString(),
          corrected: message.corrected === 1, created_at: message.createdAt.toISOString(),
        },
        delivered,
      });
      if (args.client_message_id) {
        const [previous] = await db.select().from(schema.messages)
          .where(and(eq(schema.messages.conversationId, args.conversation_id),
            eq(schema.messages.clientId, clientId))).limit(1);
        if (previous) {
          if (previous.original !== args.text || previous.sourceLang !== sourceLang) {
            throw new Error("重试编号冲突，请重新发送");
          }
          return messageResponse(previous, previous.delivered === true);
        }
      }
      let peerConversationId: number | null = null;
      if (owned.contact.yueliaoId) {
        const [peerContact] = await db.select({ id: schema.contacts.id })
          .from(schema.accounts)
          .innerJoin(schema.contacts, and(
            eq(schema.contacts.ownerAccountId, schema.accounts.id),
            eq(schema.contacts.yueliaoId, owner.yueliaoId ?? ""),
          ))
          .where(and(eq(schema.accounts.yueliaoId, owned.contact.yueliaoId),
            sql`${schema.accounts.id} <> ${owner.id}`)).limit(1);
        if (!peerContact) throw new Error("当前无法向此联系人投递，请重新确认好友关系");
        peerConversationId = await getOrCreateOwnedConversationId(db, peerContact.id);
      }
      const value = {
        conversationId: args.conversation_id,
        sender: "me" as const,
        original: args.text,
        translation,
        sourceLang,
        clientId,
        delivered: peerConversationId !== null,
      };
      const outgoing = db.insert(schema.messages).values(value).onConflictDoNothing({
        target: [schema.messages.conversationId, schema.messages.clientId],
      }).returning();
      const peerValue = peerConversationId === null ? null : db.insert(schema.messages).values({
        ...value, conversationId: peerConversationId, sender: "them", delivered: null,
        clientId: `in:${owner.id}:${args.conversation_id}:${key}`,
      }).onConflictDoNothing({ target: [schema.messages.conversationId, schema.messages.clientId] });
      const fresh = peerValue ? (await db.batch([outgoing, peerValue]))[0] : await outgoing;
      const [message] = fresh.length ? fresh : await db.select().from(schema.messages)
        .where(and(eq(schema.messages.conversationId, args.conversation_id),
          eq(schema.messages.clientId, clientId))).limit(1);
      if (!message) throw new Error("消息保存失败，请重试");
      ctx.invalidateQueries();
      if (message.original !== args.text || message.sourceLang !== sourceLang) {
        throw new Error("重试编号冲突，请重新发送");
      }
      // Push, best-effort and only after the message is safely
      // stored: never let a Telegram failure fail the send, and
      // never make the sender wait up to 5s for the push — it
      // runs fire-and-forget (the helper never throws).
      void notifyRecipientByTelegram(ctx, {
        owner,
        peerYueliaoId: owned.contact.yueliaoId,
        original: args.text,
        translation,
      });
      return messageResponse(message, peerConversationId !== null);
    },
  }),

  translateMessage: defineAction({
    description: "Translates one stored message on demand and saves the translation.",
    request: z.object({ message_id: z.number().int().positive() }),
    response: z.object({ translation: z.string() }),
    privileged: [
      privileged.translationConfig,
      privileged.geminiTranslate,
      privileged.openrouterTranslate,
      privileged.mt3Translate,
    ],
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const msg = await requireOwnedMessage(ctx, args.message_id);
      const from = msg.sourceLang ?? (msg.sender === "me" ? "zh" : "vi");
      const translation = await aiTranslate(ctx, msg.original, from, from === "zh" ? "vi" : "zh");
      await db
        .update(schema.messages)
        .set({ translation })
        .where(eq(schema.messages.id, args.message_id));
      ctx.invalidateQueries();
      return { translation };
    },
  }),

  correctMessage: defineAction({
    description:
      "Saves a user-corrected translation for one chat message and flags it corrected, so the bubble shows 已更正. The correction pair also joins the personal glossary (handled client-side via addGlossaryTerm).",
    request: z.object({
      message_id: z.number().int().positive(),
      translation: z.string().trim().min(1).max(1000),
    }),
    response: z.object({ ok: z.literal(true) }),
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      await requireOwnedMessage(ctx, args.message_id);
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.messages)
        .set({ translation: args.translation, corrected: 1 })
        .where(eq(schema.messages.id, args.message_id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteConversation: defineAction({
    description: "Deletes a conversation and all of its messages.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.literal(true) }),
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      await requireOwnedConversation(ctx, args.id);
      const db = ctx.db<typeof schema>();
      await db.batch([
        db.delete(schema.messages).where(eq(schema.messages.conversationId, args.id)),
        db.delete(schema.conversations).where(eq(schema.conversations.id, args.id)),
      ]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ---------- Calls ----------
  listCalls: defineAction({
    description: "Lists the call log, newest first.",
    request: z.object({}),
    response: z.object({
      calls: z.array(
        z.object({
          id: z.number(),
          contact_id: z.number().nullable(),
          contact_name: z.string(),
          kind: z.enum(["video", "voice"]),
          direction: z.enum(["out", "in", "missed"]),
          duration_sec: z.number(),
          // True only when a remote participant really joined
          // (see the calls.connected column note in schema.ts).
          connected: z.boolean(),
          created_at: z.string(),
        }),
      ),
    }),
    async handler(ctx) {
      const owner = await requireSessionAccount(ctx);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.calls)
        .where(eq(schema.calls.ownerAccountId, owner.id))
        .orderBy(desc(schema.calls.id))
        .limit(200);
      return {
        calls: rows.map((r) => ({
          id: r.id,
          contact_id: r.contactId,
          contact_name: r.contactName,
          kind: r.kind,
          direction: r.direction,
          duration_sec: r.durationSec,
          connected: r.connected === 1,
          created_at: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  logCall: defineAction({
    description: "Records a finished call in the call log.",
    request: z.object({
      contact_id: z.number().int().positive().nullable(),
      contact_name: z.string().max(40),
      kind: z.enum(["video", "voice"]),
      direction: z.enum(["out", "in", "missed"]),
      duration_sec: z.number().int().min(0).max(86400),
      // Whether a remote participant actually joined this call.
      // Optional so the missed-call log writes (App's decline /
      // ignore paths) keep working unchanged — they never
      // connected by definition. The call screen always passes it.
      connected: z.boolean().optional(),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const owner = await requireSessionAccount(ctx);
      const db = ctx.db<typeof schema>();
      if (args.contact_id !== null) await requireOwnedContact(ctx, args.contact_id);
      const [row] = await db
        .insert(schema.calls)
        .values({
          ownerAccountId: owner.id,
          contactId: args.contact_id,
          contactName: args.contact_name,
          kind: args.kind,
          direction: args.direction,
          durationSec: args.duration_sec,
          connected: args.connected ? 1 : 0,
        })
        .returning({ id: schema.calls.id });
      if (!row) throw new Error("logCall: insert returned no rows");
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  deleteCall: defineAction({
    description: "Deletes one call log entry.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.literal(true) }),
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const owner = await requireSessionAccount(ctx);
      const db = ctx.db<typeof schema>();
      await db.delete(schema.calls).where(and(eq(schema.calls.id, args.id), eq(schema.calls.ownerAccountId, owner.id)));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  clearCalls: defineAction({
    description: "Clears the whole call log.",
    request: z.object({}),
    response: z.object({ ok: z.literal(true) }),
    handler: async (ctx): Promise<z.infer<typeof okResponse>> => {
      const owner = await requireSessionAccount(ctx);
      const db = ctx.db<typeof schema>();
      await db.delete(schema.calls).where(eq(schema.calls.ownerAccountId, owner.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ---------- Call signalling (in-app incoming calls) ----------
  signalCall: defineAction({
    description: "Rings the specific signed-in friend, if real audio/video is configured.",
    request: z.object({
      contact_id: z.number().int().positive().nullable(),
      contact_name: z.string().max(40),
      kind: z.enum(["video", "voice"]),
      ...signalSession,
    }),
    response: z.object({ id: z.number() }),
    privileged: [privileged.livekitEnvCreds],
    async handler(ctx, args) {
      const caller = await requireSessionAccount(ctx, args.session_token);
      const creds = await readLiveKitCreds(ctx);
      if (!/^wss:\/\//i.test(creds.wsUrl) || !creds.apiKey || !creds.apiSecret) {
        throw new Error("通话服务未就绪，暂时无法拨打");
      }
      if (args.contact_id == null) throw new Error("请先通过越聊号添加好友");
      const db = ctx.db<typeof schema>();
      const [contact] = await db.select().from(schema.contacts)
        .where(and(eq(schema.contacts.id, args.contact_id), eq(schema.contacts.ownerAccountId, caller.id))).limit(1);
      if (!contact) throw new Error("好友账号不可用");
      if (!contact.yueliaoId || !caller.yueliaoId) throw new Error("请先通过越聊号添加好友");
      const [callee] = await db.select({ id: schema.accounts.id }).from(schema.accounts)
        .where(eq(schema.accounts.yueliaoId, contact.yueliaoId)).limit(1);
      if (!callee || callee.id === caller.id) throw new Error("好友账号不可用");
      const [reciprocal] = await db.select({ id: schema.contacts.id, name: schema.contacts.name }).from(schema.contacts)
        .where(and(eq(schema.contacts.ownerAccountId, callee.id), eq(schema.contacts.yueliaoId, caller.yueliaoId))).limit(1);
      if (!reciprocal) throw new Error("请先通过越聊号添加好友");
      const [row] = await db.insert(schema.callSignals).values({
        contactId: reciprocal.id,
        contactName: reciprocal.name,
        fromAccountId: caller.id,
        calleeAccountId: callee.id,
        kind: args.kind,
        status: "ringing",
      }).returning({ id: schema.callSignals.id });
      if (!row) throw new Error("暂时无法拨打，请稍后重试");
      return { id: row.id };
    },
  }),

  pollIncomingCall: defineAction({
    description: "Returns the signed-in account's newest incoming in-app call.",
    request: z.object(signalSession),
    response: z.object({
      call: z.object({
        id: z.number(),
        contact_id: z.number().nullable(),
        contact_name: z.string(),
        kind: z.enum(["video", "voice"]),
        created_at: z.string(),
      }).nullable(),
    }),
    async handler(ctx, args) {
      const actor = await resolveSessionAccount(ctx, args.session_token);
      if (!actor) return { call: null };
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.callSignals)
        .where(and(eq(schema.callSignals.calleeAccountId, actor.id),
          eq(schema.callSignals.status, "ringing"),
          gte(schema.callSignals.createdAt, new Date(Date.now() - RING_WINDOW_MS))))
        .orderBy(desc(schema.callSignals.id)).limit(1);
      return { call: row ? {
        id: row.id,
        contact_id: row.contactId,
        contact_name: row.contactName,
        kind: row.kind,
        created_at: row.createdAt.toISOString(),
      } : null };
    },
  }),

  respondCall: defineAction({
    description: "Only the intended callee can accept or decline a current ringing call.",
    request: z.object({ ...signalIdArgs, response: z.enum(["accepted", "declined"]), answer_key: z.string().uuid().optional() }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const actor = await requireSessionAccount(ctx, args.session_token);
      const db = ctx.db<typeof schema>();
      const [changed] = await db.update(schema.callSignals)
        .set({ status: args.response, updatedAt: new Date(), acceptedAt: args.response === "accepted" ? new Date() : null,
          answerKey: args.response === "accepted" ? args.answer_key : null })
        .where(and(eq(schema.callSignals.id, args.id),
          eq(schema.callSignals.calleeAccountId, actor.id),
          eq(schema.callSignals.status, "ringing"),
          gte(schema.callSignals.createdAt, new Date(Date.now() - RING_WINDOW_MS))))
        .returning({ id: schema.callSignals.id });
      if (!changed) {
        const current = await readParticipantSignal(ctx, args.id, actor.id);
        const matched = current?.calleeAccountId === actor.id &&
          ((args.response === "declined" && current.status === "declined")
            || (args.response === "accepted" && args.answer_key && current.answerKey === args.answer_key
              && (current.status === "accepted" || current.status === "active")));
        if (!matched) throw new Error("来电已结束或已在其他设备接听");
      }
      return { ok: true };
    },
  }),

  cancelSignal: defineAction({
    description: "Idempotently cancels the caller's ringing call or ends an accepted call from either participant.",
    request: z.object(signalIdArgs),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const actor = await requireSessionAccount(ctx, args.session_token);
      const signal = await readParticipantSignal(ctx, args.id, actor.id);
      if (!signal) throw new Error("当前通话不可用");
      const db = ctx.db<typeof schema>();
      // Do not split ringing-cancel from accepted-end into two writes:
      // the callee may accept at the same instant that the caller hangs up.
      await db.update(schema.callSignals)
        .set({
          status: sql`CASE WHEN ${schema.callSignals.status} IN ('accepted','active') THEN 'ended' ELSE 'cancelled' END`,
          updatedAt: new Date(),
        })
        .where(and(eq(schema.callSignals.id, args.id), signalParticipants(actor.id),
          or(eq(schema.callSignals.status, "accepted"), eq(schema.callSignals.status, "active"),
            and(eq(schema.callSignals.status, "ringing"), eq(schema.callSignals.fromAccountId, actor.id)))));
      return { ok: true };
    },
  }),

  getSignal: defineAction({
    description: "Returns call status to its authenticated participants only.",
    request: z.object(signalIdArgs),
    response: z.object({ status: callSignalStatus.nullable() }),
    async handler(ctx, args) {
      const actor = await resolveSessionAccount(ctx, args.session_token);
      const signal = actor && await readParticipantSignal(ctx, args.id, actor.id);
      return { status: signal ? signal.status : null };
    },
  }),

  markCallReady: defineAction({
    description: "Records usable media from one participant; both must report readiness before the call is active.",
    request: z.object(signalIdArgs),
    response: z.object({ status: callSignalStatus.nullable() }),
    async handler(ctx, args) {
      const actor = await requireSessionAccount(ctx, args.session_token);
      const signal = await readParticipantSignal(ctx, args.id, actor.id);
      if (!signal) return { status: null };
      if (signal.status !== "accepted" && signal.status !== "active") return { status: signal.status };
      const db = ctx.db<typeof schema>();
      const caller = signal.fromAccountId === actor.id;
      const peerReady = caller ? schema.callSignals.calleeReady : schema.callSignals.callerReady;
      const [row] = await db.update(schema.callSignals).set({
        ...(caller ? { callerReady: 1 } : { calleeReady: 1 }),
        status: sql`CASE WHEN ${peerReady} = 1 THEN 'active' ELSE 'accepted' END`,
        updatedAt: new Date(),
      }).where(and(eq(schema.callSignals.id, args.id), signalParticipants(actor.id),
        or(eq(schema.callSignals.status, "accepted"), eq(schema.callSignals.status, "active"))))
        .returning({ status: schema.callSignals.status });
      return { status: row?.status ?? (await readParticipantSignal(ctx, args.id, actor.id))?.status ?? null };
    },
  }),

  // ---------- Translation (used inside chat & call) ----------
  translateText: defineAction({
    description:
      "Translates free text between Chinese and Vietnamese with the AI engine and records it in translation history.",
    request: z.object({
      text: z.string().trim().min(1).max(1000),
      from: lang,
      to: lang,
    }),
    response: z.object({ translation: z.string() }),
    privileged: [
      privileged.translationConfig,
      privileged.geminiTranslate,
      privileged.openrouterTranslate,
      privileged.mt3Translate,
    ],
    async handler(ctx, args) {
      const owner = await resolveSessionAccount(ctx);
      const db = ctx.db<typeof schema>();
      const translation = await aiTranslate(ctx, args.text, args.from, args.to);
      if (owner) await db.insert(schema.translations).values({
        ownerAccountId: owner.id,
        sourceText: args.text,
        translatedText: translation,
        fromLang: args.from,
        toLang: args.to,
      });
      ctx.invalidateQueries();
      return { translation };
    },
  }),

  translateFast: defineAction({
    description:
      "Fast short-sentence zh<->vi translation for live call captions and voice translation: minimal prompt, translates only the given sentence. Interim results pass record=false so partial sentences never pollute history; the final sentence passes record=true and is written to translation history.",
    request: z.object({
      text: z.string().trim().min(1).max(300),
      from: lang,
      to: lang,
      record: z.boolean().default(false),
    }),
    response: z.object({ translation: z.string() }),
    privileged: [
      privileged.translationConfig,
      privileged.geminiTranslate,
      privileged.openrouterTranslate,
      privileged.mt3Translate,
    ],
    async handler(ctx, args) {
      const translation = await aiTranslateFast(ctx, args.text, args.from, args.to);
      const owner = args.record ? await resolveSessionAccount(ctx) : null;
      if (owner) {
        const db = ctx.db<typeof schema>();
        await db.insert(schema.translations).values({
          ownerAccountId: owner.id,
          sourceText: args.text,
          translatedText: translation,
          fromLang: args.from,
          toLang: args.to,
        });
        ctx.invalidateQueries();
      }
      return { translation };
    },
  }),

  saveTranslation: defineAction({
    description:
      "Records an already-translated original/translation pair in translation history without re-translating (call subtitles received from the peer, canned phrase captions).",
    request: z.object({
      source_text: z.string().trim().min(1).max(1000),
      translated_text: z.string().trim().min(1).max(1000),
      from: lang,
      to: lang,
    }),
    response: z.object({ ok: z.literal(true) }),
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const owner = await requireSessionAccount(ctx);
      const db = ctx.db<typeof schema>();
      await db.insert(schema.translations).values({
        ownerAccountId: owner.id,
        sourceText: args.source_text,
        translatedText: args.translated_text,
        fromLang: args.from,
        toLang: args.to,
      });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ---------- Call caption server sync (voice chain task 06) ----------
  // The platform action runtime has no WebSocket server endpoint,
  // so the "server caption channel" is honestly this: final
  // captions persist server-side with a per-call sequence number,
  // and each call screen POLLS by sequence to catch up — after a
  // LiveKit reconnect, or when a data-channel packet never arrived.
  // It complements the LiveKit data channel; the caption `uid`
  // (minted by the speaker, carried on both paths) is the dedupe
  // key, unique per room. Interim captions are never written here.
  appendCallCaption: defineAction({
    description:
      "Persists one FINAL call caption under the call's session key with the next per-call sequence number (idempotent by caption uid — a retry or a correction with the same uid updates the stored translation instead of duplicating). Each accepted correction advances the change sequence.",
    request: z.object({
      room: z.string().trim().min(1).max(80),
      uid: z.string().trim().min(1).max(80),
      revision: z.number().int().positive().max(1000).default(1),
      ...signalSession,
      who: z.enum(["me", "them"]),
      speaker_name: z.string().max(40).default(""),
      original: z.string().trim().min(1).max(1000),
      translation: z.string().trim().min(1).max(1000),
      from: lang,
      at_sec: z.number().int().min(0).max(86400).default(0),
    }),
    response: z.object({ seq: z.number() }),
    async handler(ctx, args) {
      const actor = await requireCaptionRoom(ctx, args.room, args.session_token, true);
      const db = ctx.db<typeof schema>();
      const now = Date.now();
      const call = schema.callSignals;
      const callId = Number(args.room.slice("yueliao-signal-".length));
      await db.run(sql`
        INSERT INTO call_captions (room, uid, seq, who, speaker_name, original, translation, from_lang, at_sec, created_at, author_account_id, revision)
        SELECT ${args.room}, ${args.uid},
          COALESCE((SELECT MAX(seq) FROM call_captions WHERE room = ${args.room}), 0) + 1,
          'me', ${actor.profileName || "越聊用户"}, ${args.original}, ${args.translation}, ${args.from}, ${args.at_sec}, ${now}, ${actor.id}, ${args.revision}
        WHERE EXISTS (SELECT 1 FROM ${call} WHERE ${call.id} = ${callId} AND ${call.status} = 'active')
        ON CONFLICT(room, uid) DO UPDATE SET
          translation = excluded.translation, seq = excluded.seq, revision = excluded.revision
        WHERE call_captions.author_account_id = excluded.author_account_id AND call_captions.revision < excluded.revision
      `);
      const [row] = await db.select({ seq: schema.callCaptions.seq }).from(schema.callCaptions)
        .where(and(eq(schema.callCaptions.room, args.room), eq(schema.callCaptions.uid, args.uid),
          eq(schema.callCaptions.authorAccountId, actor.id))).limit(1);
      if (!row) throw new Error("当前通话字幕不可用");
      return { seq: row.seq };
    },
  }),

  listCallCaptions: defineAction({
    description:
      "Returns one call's persisted final captions with sequence numbers greater than after_seq, in sequence order — the catch-up read behind the caption sync poll (reconnect backfill and data-channel fallback). The who flag is relative to the requesting participant.",
    request: z.object({
      room: z.string().trim().min(1).max(80),
      after_seq: z.number().int().min(0).default(0),
      limit: z.number().int().positive().max(200).default(100),
      ...signalSession,
    }),
    response: z.object({
      captions: z.array(
        z.object({
          seq: z.number(),
          revision: z.number(),
          uid: z.string(),
          who: z.enum(["me", "them"]),
          speaker_name: z.string(),
          original: z.string(),
          translation: z.string(),
          from_lang: lang,
          at_sec: z.number(),
          created_at: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const actor = await requireCaptionRoom(ctx, args.room, args.session_token);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.callCaptions)
        .where(
          and(
            eq(schema.callCaptions.room, args.room),
            sql`${schema.callCaptions.authorAccountId} IS NOT NULL`,
            gt(schema.callCaptions.seq, args.after_seq),
          ),
        )
        .orderBy(asc(schema.callCaptions.seq))
        .limit(args.limit);
      return {
        captions: rows.map((r) => ({
          seq: r.seq,
          uid: r.uid,
          revision: r.revision,
          who: r.authorAccountId === actor.id ? "me" as const : "them" as const,
          speaker_name: r.speakerName,
          original: r.original,
          translation: r.translation,
          from_lang: r.fromLang,
          at_sec: r.atSec,
          created_at: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  askAssistant: defineAction({
    description:
      "Asks the built-in AI assistant about Chinese–Vietnamese cross-border communication and returns its reply. Conversation history is passed in by the client and not stored server-side.",
    request: z.object({
      message: z.string().trim().min(1).max(1000),
      history: z
        .array(
          z.object({
            role: z.enum(["user", "assistant"]),
            content: z.string().max(1000),
          }),
        )
        .max(10)
        .default([]),
    }),
    response: z.object({ reply: z.string() }),
    async handler(ctx, args) {
      const owner = await requireSessionAccount(ctx);
      checkAssistantDailyQuota(owner.id);
      const convo = args.history
        .map((h) => `${h.role === "user" ? "用户" : "助手"}：${h.content}`)
        .join("\n");
      const prompt = convo
        ? `对话历史：\n${convo}\n\n用户新问题：${args.message}`
        : args.message;
      const result = await ctx.inference.complete(prompt, {
        system:
          "你是「越聊」的 AI 助手，服务在中国与越南之间做生意、设厂、务工的中文使用者。回答关于中越沟通、越南语表达与翻译、跨境贸易日常协调的问题：准确、简洁、实用；涉及越南语时给出越南语原文并附中文说明。不要编造实时信息（汇率、政策、航班等），不确定时明确说不确定。用中文回答，语气自然友好。",
        schema: z.object({ reply: z.string() }),
      });
      return { reply: result.reply };
    },
  }),

  listTranslations: defineAction({
    description: "Lists recent translation history, newest first.",
    request: z.object({ limit: z.number().int().positive().max(100).default(30) }),
    response: z.object({
      translations: z.array(
        z.object({
          id: z.number(),
          source_text: z.string(),
          translated_text: z.string(),
          from_lang: lang,
          to_lang: lang,
          created_at: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const owner = await requireSessionAccount(ctx);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.translations)
        .where(eq(schema.translations.ownerAccountId, owner.id))
        .orderBy(desc(schema.translations.id))
        .limit(args.limit);
      return {
        translations: rows.map((r) => ({
          id: r.id,
          source_text: r.sourceText,
          translated_text: r.translatedText,
          from_lang: r.fromLang,
          to_lang: r.toLang,
          created_at: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  clearTranslations: defineAction({
    description: "Clears the translation history.",
    request: z.object({}),
    response: z.object({ ok: z.literal(true) }),
    handler: async (ctx): Promise<z.infer<typeof okResponse>> => {
      const owner = await requireSessionAccount(ctx);
      const db = ctx.db<typeof schema>();
      await db.delete(schema.translations).where(eq(schema.translations.ownerAccountId, owner.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ---------- LiveKit (real calls via LiveKit Cloud) ----------
  livekitToken: defineAction({
    description:
      "Issues a short-lived LiveKit join token only after the intended callee accepts. Credentials are server environment only; the API secret never leaves the server.",
    request: z.object({
      signal_id: z.number().int().positive(),
      ...signalSession,
    }),
    response: z.object({
      configured: z.boolean(),
      token: z.string(),
      ws_url: z.string(),
      room_name: z.string(),
      identity: z.string(),
      message: z.string(),
    }),
    privileged: [privileged.livekitEnvCreds],
    async handler(ctx, args) {
      const creds = await readLiveKitCreds(ctx);
      if (!creds.wsUrl || !creds.apiKey || !creds.apiSecret) {
        return {
          configured: false,
          token: "",
          ws_url: "",
          room_name: "",
          identity: "",
          message: "通话服务未就绪，请联系管理员配置",
        };
      }
      if (!/^wss:\/\//i.test(creds.wsUrl)) {
        return {
          configured: false,
          token: "",
          ws_url: creds.wsUrl,
          room_name: "",
          identity: "",
          message: "通话服务未就绪，请联系管理员配置",
        };
      }
      const actor = await requireSessionAccount(ctx, args.session_token);
      const signal = await readParticipantSignal(ctx, args.signal_id, actor.id);
      if (!signal || (signal.status !== "accepted" && signal.status !== "active")) {
        throw new Error("当前通话不可用");
      }
      const roomName = activeRoomName(signal.id);
      const identity = `yueliao-${actor.id}`;
      const at = new AccessToken(creds.apiKey, creds.apiSecret, {
        identity,
        name: actor.profileName || "越聊用户",
        ttl: "5m",
      });
      at.addGrant({
        roomJoin: true,
        room: roomName,
        canPublish: true,
        canSubscribe: true,
        canPublishData: true,
      });
      const token = await at.toJwt();
      return {
        configured: true,
        token,
        ws_url: creds.wsUrl,
        room_name: roomName,
        identity,
        message: "",
      };
    },
  }),

  // ---------- Speech-to-text (Deepgram primary + Groq backup, voice chain 03/04) ----------
  getSttStatus: defineAction({
    description:
      "Reports both speech-to-text channels — Deepgram (primary) and Groq Whisper (backup): each one's configured state (key presence only — both keys are read from the server-side settings store first, then the server environment; keys never leave the server) and live health from a read-only probe, this month's real per-channel transcribed-audio usage from the usage table, the currently active channel, and recent failover switch records.",
    request: z.object({}),
    response: sttStatusResponse,
    privileged: [privileged.deepgramStatus, privileged.groqStatus],
    handler: async (ctx): Promise<z.infer<typeof sttStatusResponse>> => {
      const [dg, gq] = await Promise.all([
        ctx.executePrivileged(privileged.deepgramStatus, {}),
        ctx.executePrivileged(privileged.groqStatus, {}),
      ]);
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
      const rows = await db
        .select()
        .from(schema.sttUsage)
        .where(gte(schema.sttUsage.createdAt, monthStart));
      let dgSeconds = 0;
      let gqSeconds = 0;
      for (const r of rows) {
        if (r.provider === "groq") gqSeconds += r.audioSeconds;
        else if (r.provider === "deepgram") dgSeconds += r.audioSeconds;
      }
      const switchRows = await db
        .select()
        .from(schema.sttSwitches)
        .orderBy(desc(schema.sttSwitches.id))
        .limit(5);
      // The router's active channel only counts when that channel
      // is actually configured; with neither key set there is no
      // active channel at all.
      const active: "deepgram" | "groq" | "none" =
        sttFailover.active === "groq"
          ? gq.configured
            ? "groq"
            : dg.configured
              ? "deepgram"
              : "none"
          : dg.configured
            ? "deepgram"
            : gq.configured
              ? "groq"
              : "none";
      const round1 = (n: number) => Math.round(n * 10) / 10;
      return {
        deepgram_configured: dg.configured,
        deepgram_healthy: dg.healthy,
        groq_configured: gq.configured,
        groq_healthy: gq.healthy,
        deepgram_month_seconds: round1(dgSeconds),
        groq_month_seconds: round1(gqSeconds),
        month_audio_seconds: round1(dgSeconds + gqSeconds),
        month_calls: rows.length,
        active_provider: active,
        recent_switches: switchRows.map((r) => ({
          from_provider: r.fromProvider,
          to_provider: r.toProvider,
          reason: r.reason,
          at: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  transcribeSpeech: defineAction({
    description:
      "Transcribes one audio chunk or sample through the server-side STT relay (both keys live in the server environment only). Channel 'auto' (call captions) routes to Deepgram Nova-3 and fails over automatically to Groq Whisper on any Deepgram failure — and back when Deepgram recovers — logging each switch; an explicit channel ('deepgram'/'groq', used by the accent test) runs that channel only, with no failover and no switch record. Returns configured=false when the serving channel has no key so callers fall back honestly. Every successful transcription writes one usage row under the serving provider, carrying the audio duration that provider itself reported.",
    request: z.object({
      // Base64 audio: ~2.5s WAV chunks from calls, up to ~60s
      // recorded/uploaded samples from the accent test.
      audio_base64: z.string().min(1).max(12_000_000),
      content_type: z.string().trim().min(1).max(80).default("audio/wav"),
      language: lang,
      purpose: z.enum(["call", "accent_test"]),
      channel: z.enum(["auto", "deepgram", "groq"]).default("auto"),
    }),
    response: transcribeSpeechResponse,
    privileged: [
      privileged.deepgramTranscribe,
      privileged.groqTranscribe,
      privileged.speechConfig,
    ],
    handler: async (ctx, args): Promise<z.infer<typeof transcribeSpeechResponse>> => {
      // STT burns metered cloud quota: anonymous callers must not
      // be able to drive it. The account also owns the daily cap
      // and the usage rows below.
      const actor = await requireSessionAccount(ctx);
      await checkDailySttQuota(ctx, actor.id);
      const payload = {
        audio_base64: args.audio_base64,
        content_type: args.content_type,
        language: args.language,
        fast: args.purpose === "call",
        api_key: "",
      };
      type ChanResult = {
        ok: boolean;
        configured: boolean;
        transcript: string;
        duration_sec: number;
        confidence: number;
        error: string;
      };
      const runChannel = (provider: SttProvider): Promise<ChanResult> =>
        provider === "deepgram"
          ? ctx.executePrivileged(privileged.deepgramTranscribe, payload)
          : ctx.executePrivileged(privileged.groqTranscribe, payload);
      const finish = async (
        provider: SttProvider | "none",
        res: ChanResult,
        switched: boolean,
      ): Promise<z.infer<typeof transcribeSpeechResponse>> => {
        if (res.ok && provider !== "none") {
          const db = ctx.db<typeof schema>();
          await db.insert(schema.sttUsage).values({
            ownerAccountId: actor.id,
            provider,
            purpose: args.purpose,
            lang: args.language,
            audioSeconds: res.duration_sec,
          });
          ctx.invalidateQueries();
        }
        return {
          configured: res.configured,
          ok: res.ok,
          transcript: res.transcript,
          duration_sec: res.duration_sec,
          confidence: res.confidence,
          error: res.error,
          provider,
          switched,
        };
      };

      // Explicit channel (accent test comparison): that channel
      // only — no failover, no switch record, so the two results
      // on the test page are each channel's own work.
      if (args.channel !== "auto") {
        const res = await runChannel(args.channel);
        return finish(args.channel, res, false);
      }

      // Presence is local. Do not run billable/slow provider reachability
      // checks before each audio chunk; those belong to the status page.
      const configured = await ctx.executePrivileged(privileged.speechConfig, {});
      if (!configured.deepgram && !configured.groq) {
        return {
          configured: false,
          ok: false,
          transcript: "",
          duration_sec: 0,
          confidence: -1,
          error: "语音识别通道未配置",
          provider: "none",
          switched: false,
        };
      }

      // Only one channel configured: it serves directly. Using the
      // sole channel is not a failover, so no switch is logged.
      if (!configured.deepgram) {
        return finish("groq", await runChannel("groq"), false);
      }
      if (!configured.groq) {
        const res = await runChannel("deepgram");
        if (res.ok && sttFailover.active === "groq") {
          // Deepgram is back and Groq is gone: return to primary.
          sttFailover.active = "deepgram";
          sttFailover.retryDeepgramAt = 0;
          await logSttSwitch(ctx, "groq", "deepgram", "Deepgram 已恢复，回主通道");
        }
        return finish("deepgram", res, false);
      }

      // Both configured: the failover router. While a Deepgram
      // outage cooldown runs, chunks go straight to Groq; the
      // first chunk after the cooldown retries Deepgram.
      const now = Date.now();
      let triedGroq: ChanResult | undefined;
      if (sttFailover.active === "groq" && now < sttFailover.retryDeepgramAt) {
        triedGroq = await runChannel("groq");
        if (triedGroq.ok) return finish("groq", triedGroq, false);
        // Groq failed too — fall through and try Deepgram now
        // rather than failing the chunk outright.
      }
      const dgRes = await runChannel("deepgram");
      if (dgRes.ok) {
        let switchedBack = false;
        if (sttFailover.active === "groq") {
          sttFailover.active = "deepgram";
          sttFailover.retryDeepgramAt = 0;
          await logSttSwitch(ctx, "groq", "deepgram", "Deepgram 已恢复，回主通道");
          switchedBack = true;
        }
        return finish("deepgram", dgRes, switchedBack);
      }
      // Deepgram failed (network / auth / quota / service error):
      // switch to Groq and stay there for the cooldown.
      const reason = dgRes.error || "Deepgram 调用失败";
      const wasActive = sttFailover.active;
      sttFailover.active = "groq";
      sttFailover.retryDeepgramAt = Date.now() + STT_RETRY_AFTER_MS;
      if (wasActive === "deepgram") {
        await logSttSwitch(ctx, "deepgram", "groq", reason);
      }
      const gqRes = triedGroq ?? await runChannel("groq");
      if (gqRes.ok) return finish("groq", gqRes, wasActive === "deepgram");
      return finish("groq", {
        ...gqRes,
        error: `Deepgram 失败（${reason}）；Groq 也失败（${gqRes.error || "未知错误"}）`,
      }, wasActive === "deepgram");
    },
  }),

  // ---------- Translation channels (MT3 / OpenRouter / Gemini) ----------
  getTranslationStatus: defineAction({
    description:
      "Reports the available zh<->vi translation channels — MT3 local router, OpenRouter free models, and Gemini: each one's configured state (server env key presence only, keys never leave the server) and health from provider diagnostics, the channel the router would use now ('none' when no channel is configured and translation fails honestly), this month's real per-channel usage in source characters from the usage table, and recent failover switch records.",
    request: z.object({}),
    response: translationStatusResponse,
    privileged: [privileged.translationChannelsStatus],
    handler: async (
      ctx,
    ): Promise<z.infer<typeof translationStatusResponse>> => {
      const status = await ctx.executePrivileged(
        privileged.translationChannelsStatus,
        {},
      );
      return {
        ...status,
        active_channel: activeTranslationChannel(status),
        ...(await translationRollup(ctx)),
      };
    },
  }),

  // ---------- Unified service status (voice chain task 10) ----------
  getServiceStatus: defineAction({
    description:
      "Unified failover overview (voice chain task 10): in ONE response, every channel of the realtime voice chain — STT (Deepgram primary / Groq Whisper backup) and text translation (MT3 local router / OpenRouter / Gemini) — plus the TTS note: translated voice is synthesized on each device by the system speech engine (browser speechSynthesis), so it reports mode='system' with nothing to configure, probe or count. Each server channel reports configured (server-side key presence only; keys never leave the server) and healthy (the same diagnostics the per-area status actions use), the channel each router would use right now, the most recent failover switches, and this month's real usage summed from the usage tables — STT in provider-reported audio seconds plus call counts per channel, translation in characters per channel. Nothing is estimated or hard-coded: unconfigured channels report configured=false and zero usage.",
    request: z.object({}),
    response: serviceStatusResponse,
    privileged: [
      privileged.deepgramStatus,
      privileged.groqStatus,
      privileged.translationChannelsStatus,
    ],
    handler: async (ctx): Promise<z.infer<typeof serviceStatusResponse>> => {
      // The same read-only probes the per-area status actions
      // run — the Groq probe serves the STT backup channel.
      const [dg, gq, trStatus] = await Promise.all([
        ctx.executePrivileged(privileged.deepgramStatus, {}),
        ctx.executePrivileged(privileged.groqStatus, {}),
        ctx.executePrivileged(privileged.translationChannelsStatus, {}),
      ]);
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

      // ---- STT usage: seconds AND call counts, per provider ----
      const sttRows = await db
        .select()
        .from(schema.sttUsage)
        .where(gte(schema.sttUsage.createdAt, monthStart));
      let dgSeconds = 0;
      let dgCalls = 0;
      let gqSeconds = 0;
      let gqCalls = 0;
      for (const r of sttRows) {
        if (r.provider === "groq") {
          gqSeconds += r.audioSeconds;
          gqCalls += 1;
        } else if (r.provider === "deepgram") {
          dgSeconds += r.audioSeconds;
          dgCalls += 1;
        }
      }
      const sttSwitchRows = await db
        .select()
        .from(schema.sttSwitches)
        .orderBy(desc(schema.sttSwitches.id))
        .limit(5);
      // Same active-channel rule as getSttStatus: the router's
      // sitting channel only counts when it is configured.
      const sttActive: "deepgram" | "groq" | "none" =
        sttFailover.active === "groq"
          ? gq.configured
            ? "groq"
            : dg.configured
              ? "deepgram"
              : "none"
          : dg.configured
            ? "deepgram"
            : gq.configured
              ? "groq"
              : "none";

      const trRollup = await translationRollup(ctx);

      const round1 = (n: number) => Math.round(n * 10) / 10;
      return {
        stt: {
          deepgram_configured: dg.configured,
          deepgram_healthy: dg.healthy,
          groq_configured: gq.configured,
          groq_healthy: gq.healthy,
          active_provider: sttActive,
          deepgram_month_seconds: round1(dgSeconds),
          deepgram_month_calls: dgCalls,
          groq_month_seconds: round1(gqSeconds),
          groq_month_calls: gqCalls,
          month_audio_seconds: round1(dgSeconds + gqSeconds),
          month_calls: sttRows.length,
          recent_switches: sttSwitchRows.map((r) => ({
            from_provider: r.fromProvider,
            to_provider: r.toProvider,
            reason: r.reason,
            at: r.createdAt.toISOString(),
          })),
        },
        translation: {
          ...trStatus,
          active_channel: activeTranslationChannel(trStatus),
          ...trRollup,
        },
        // TTS is the device's own system speech synthesis —
        // local, free, unconfigured by design; nothing counted.
        tts: { mode: "system" },
      };
    },
  }),

  // ---------- Personal trade glossary （我的词库） ----------
  listGlossary: defineAction({
    description:
      "Lists the trade glossary: built-in zh<->vi business terms (builtin=true, negative ids, not deletable) merged with the user's own terms.",
    request: z.object({}),
    response: z.object({
      terms: z.array(
        z.object({
          id: z.number(),
          zh: z.string(),
          vi: z.string(),
          builtin: z.boolean(),
        }),
      ),
    }),
    async handler(ctx) {
      const owner = await requireSessionAccount(ctx);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.glossary)
        .where(eq(schema.glossary.ownerAccountId, owner.id))
        .orderBy(asc(schema.glossary.id));
      return {
        terms: [
          ...BUILTIN_TERMS.map((t, i) => ({
            id: -(i + 1),
            zh: t.zh,
            vi: t.vi,
            builtin: true,
          })),
          ...rows.map((r) => ({ id: r.id, zh: r.zh, vi: r.vi, builtin: false })),
        ],
      };
    },
  }),

  addGlossaryTerm: defineAction({
    description:
      "Adds one user term pair to the personal glossary (or returns the existing row when the same Chinese term is already there). Future translations prefer these renderings.",
    request: z.object({
      zh: z.string().trim().min(1).max(60),
      vi: z.string().trim().min(1).max(120),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const owner = await requireSessionAccount(ctx);
      const db = ctx.db<typeof schema>();
      const [existing] = await db
        .select({ id: schema.glossary.id })
        .from(schema.glossary)
        .where(and(eq(schema.glossary.zh, args.zh), eq(schema.glossary.ownerAccountId, owner.id)))
        .limit(1);
      if (existing) {
        await db
          .update(schema.glossary)
          .set({ vi: args.vi })
          .where(eq(schema.glossary.id, existing.id));
        ctx.invalidateQueries();
        return { id: existing.id };
      }
      const [row] = await db
        .insert(schema.glossary)
        .values({ ownerAccountId: owner.id, zh: args.zh, vi: args.vi })
        .returning({ id: schema.glossary.id });
      if (!row) throw new Error("addGlossaryTerm: insert returned no rows");
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  deleteGlossaryTerm: defineAction({
    description: "Deletes one user glossary term (built-in terms are not stored and cannot be deleted).",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.literal(true) }),
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const owner = await requireSessionAccount(ctx);
      const db = ctx.db<typeof schema>();
      await db.delete(schema.glossary).where(and(eq(schema.glossary.id, args.id), eq(schema.glossary.ownerAccountId, owner.id)));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ---------- Call notes & in-call AI (grounded in real captions) ----------
  generateCallNote: defineAction({
    description:
      "Builds an AI call note (summary, decisions, next actions, key numbers) strictly from this call's real caption records, translates it, and stores it as a bilingual message in the chat with that contact. With no caption records it returns has_captions=false and stores nothing — it never invents call content.",
    request: z.object({
      contact_id: z.number().int().positive().nullable(),
      contact_name: z.string().max(40),
      captions: z
        .array(
          z.object({
            who: z.enum(["me", "them"]),
            original: z.string().max(1000),
            translation: z.string().max(1000),
          }),
        )
        .max(200),
    }),
    response: z.object({
      has_captions: z.boolean(),
      summary: z.string(),
      decisions: z.array(z.string()),
      actions: z.array(z.string()),
      numbers: z.array(z.string()),
      saved_to_chat: z.boolean(),
    }),
    privileged: [
      privileged.translationConfig,
      privileged.geminiTranslate,
      privileged.openrouterTranslate,
      privileged.mt3Translate,
    ],
    async handler(ctx, args) {
      await requireSessionAccount(ctx);
      if (args.contact_id) await requireOwnedContact(ctx, args.contact_id);
      const usable = args.captions.filter(
        (c) => c.original.trim() && c.translation.trim(),
      );
      if (usable.length === 0) {
        return {
          has_captions: false,
          summary: "",
          decisions: [],
          actions: [],
          numbers: [],
          saved_to_chat: false,
        };
      }
      const transcript = usable
        .map(
          (c) =>
            `${c.who === "me" ? "我" : args.contact_name || "对方"}：${c.original}（译：${c.translation}）`,
        )
        .join("\n");
      const note = await ctx.inference.complete(
        `以下是本次通话的双语字幕记录：\n${transcript}`,
        {
          system:
            "你是通话笔记助手。只根据给定的字幕记录整理笔记，绝不补充记录里没有的事实、数字或承诺。摘要用中文 1-3 句；决定事项只写记录里明确达成的共识，没有就给空数组；下一步行动只写记录里明确提到的待办，没有就给空数组；关键数字逐字摘录记录里出现的价格、数量、日期、金额等数字信息，没有就给空数组。",
          schema: z.object({
            summary: z.string(),
            decisions: z.array(z.string()).max(10),
            actions: z.array(z.string()).max(10),
            numbers: z.array(z.string()).max(20),
          }),
        },
      );
      const lines: string[] = [`【通话笔记】与${args.contact_name || "对方"}的通话`];
      lines.push(`摘要：${note.summary}`);
      if (note.decisions.length)
        lines.push(`决定事项：\n${note.decisions.map((d) => `· ${d}`).join("\n")}`);
      if (note.actions.length)
        lines.push(`下一步：\n${note.actions.map((d) => `· ${d}`).join("\n")}`);
      if (note.numbers.length)
        lines.push(`关键数字：${note.numbers.join("；")}`);
      const zhText = lines.join("\n");
      let saved = false;
      if (args.contact_id) {
        const db = ctx.db<typeof schema>();
        let [conv] = await db
          .select({ id: schema.conversations.id })
          .from(schema.conversations)
          .where(eq(schema.conversations.contactId, args.contact_id))
          .limit(1);
        if (!conv) {
          const [created] = await db
            .insert(schema.conversations)
            .values({ contactId: args.contact_id })
            .returning({ id: schema.conversations.id });
          conv = created;
        }
        if (conv) {
          const viText = await aiTranslate(ctx, zhText, "zh", "vi");
          await db.insert(schema.messages).values({
            conversationId: conv.id,
            sender: "me",
            original: zhText,
            translation: viText,
          });
          saved = true;
        }
      }
      ctx.invalidateQueries();
      return {
        has_captions: true,
        summary: note.summary,
        decisions: note.decisions,
        actions: note.actions,
        numbers: note.numbers,
        saved_to_chat: saved,
      };
    },
  }),

  askCallAssistant: defineAction({
    description:
      "Answers a question about the CURRENT call using only this call's real caption records. With no captions it says so plainly instead of guessing. The answer is private to the caller and stored nowhere.",
    request: z.object({
      question: z.string().trim().min(1).max(500),
      contact_name: z.string().max(40).default(""),
      captions: z
        .array(
          z.object({
            who: z.enum(["me", "them"]),
            original: z.string().max(1000),
            translation: z.string().max(1000),
          }),
        )
        .max(80),
    }),
    response: z.object({ reply: z.string(), has_captions: z.boolean() }),
    async handler(ctx, args) {
      const owner = await requireSessionAccount(ctx);
      checkAssistantDailyQuota(owner.id);
      const usable = args.captions.filter(
        (c) => c.original.trim() && c.translation.trim(),
      );
      if (usable.length === 0) {
        return {
          reply:
            "本次通话目前还没有字幕记录，我没法根据记录回答。等实时翻译产生字幕后再问我。",
          has_captions: false,
        };
      }
      const transcript = usable
        .map(
          (c) =>
            `${c.who === "me" ? "我" : args.contact_name || "对方"}：${c.original}（译：${c.translation}）`,
        )
        .join("\n");
      const result = await ctx.inference.complete(
        `通话字幕记录：\n${transcript}\n\n我的问题：${args.question}`,
        {
          system:
            "你是通话中的私人助手。只根据给定的本次通话字幕记录回答问题，答案仅提问者可见。用中文简洁回答；记录里没有的信息必须明确说「字幕记录里没有提到」，绝不猜测或编造价格、数量、决定等事实。",
          schema: z.object({ reply: z.string() }),
        },
      );
      return { reply: result.reply, has_captions: true };
    },
  }),

  livekitDiagInfo: defineAction({
    description:
      "Returns the configured LiveKit host for the network diagnostics page (the WS URL is not a secret — the call token flow already hands it to the client per call; the API key and secret never leave the server).",
    request: z.object({}),
    response: z.object({ configured: z.boolean(), ws_url: z.string() }),
    privileged: [privileged.livekitEnvCreds],
    async handler(ctx) {
      const creds = await readLiveKitCreds(ctx);
      const configured = Boolean(creds.wsUrl && creds.apiKey && creds.apiSecret);
      return { configured, ws_url: configured ? creds.wsUrl : "" };
    },
  }),

  // ---------- Settings ----------
  getSettings: defineAction({
    description:
      "Returns the user's profile and app preferences. The account-bound fields describe the account behind the caller's device session token; with no token (or one that no longer resolves) the caller is signed out and every identity field is an empty default — never another account's data.",
    request: z.object({
      session_token: z.string().trim().max(128).optional(),
    }),
    response: z.object({ settings: settingsOut }),
    privileged: [privileged.livekitEnvCreds],
    async handler(ctx, args) {
      return { settings: await readSettings(ctx, args.session_token) };
    },
  }),

  updateSettings: defineAction({
    description: "Updates profile name, theme, subtitle size or auto-translate.",
    privileged: [privileged.livekitEnvCreds],
    request: z.object({
      profile_name: z.string().trim().min(1).max(20).optional(),
      gender: z.enum(["male", "female", "hidden"]).optional(),
      region: z.string().trim().max(40).optional(),
      email: z.string().trim().max(60).optional(),
      signature: z.string().trim().max(80).optional(),
      theme: z.enum(["system", "light", "dark", "night"]).optional(),
      subtitle_size: z.enum(["small", "standard", "large"]).optional(),
      auto_translate: z.boolean().optional(),
      notify_messages: z.boolean().optional(),
      notify_calls: z.boolean().optional(),
      show_online: z.boolean().optional(),
      read_receipts: z.boolean().optional(),
      two_factor: z.boolean().optional(),
      ui_language: z.enum(["zh", "vi"]).optional(),
      default_from: lang.optional(),
      default_to: lang.optional(),
      no_translate_lang: z.enum(["none", "zh", "vi"]).optional(),
      logged_out: z.boolean().optional(),
      // The calling device's session token: profile edits land on
      // that device's account row, and 退出登录 ends only that
      // device's session (see the handler).
      session_token: z.string().trim().max(128).optional(),
      livekit_ws_url: z.string().trim().max(300).optional(),
      livekit_api_key: z.string().trim().max(120).optional(),
      livekit_api_secret: z.string().trim().max(300).optional(),
      // Server-side only, same pattern as the LiveKit credentials:
      // written to the settings table, never returned by
      // getSettings and never shown in the settings UI.
      deepgram_api_key: z.string().trim().max(300).optional(),
      // Same server-side-only rule: the Groq key serving the STT
      // backup channel (Groq Whisper). Written to the settings
      // table, never returned by getSettings, never shown in the
      // settings UI.
      groq_api_key: z.string().trim().max(300).optional(),
    }),
    response: z.object({ settings: settingsOut }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      if ([args.livekit_ws_url, args.livekit_api_key, args.livekit_api_secret,
          args.deepgram_api_key, args.groq_api_key].some((field) => field !== undefined)) {
        throw new Error("服务配置仅由服务器管理员修改");
      }
      if (args.logged_out === true) {
        const token = requestSessionToken(ctx, args.session_token);
        if (token) await deleteDeviceSession(ctx, token);
        return { settings: await readSettings(ctx) };
      }
      const tokenAccount = await resolveSessionAccount(ctx, args.session_token);
      if (!tokenAccount) {
        if (Object.keys(args).every((key) => key === "ui_language" || key === "session_token")) {
          // Signed-out language is local to the browser.
          return { settings: await readSettings(ctx) };
        }
        throw new Error("请先登录");
      }
      // A bound account's email is the login credential: it may
      // only change through the verified change-email flow in
      // 账号安全, never through a plain profile edit.
      if (args.email !== undefined) {
        const current = await readSettings(ctx, args.session_token);
        if (
          current.account_email &&
          args.email.trim().toLowerCase() !== current.account_email
        ) {
          throw new Error("邮箱是登录账号，请在「账号安全」里通过验证码修改");
        }
      }
      const writes: { key: string; value: string }[] = [];
      if (args.profile_name !== undefined)
        writes.push({ key: "profile_name", value: args.profile_name });
      if (args.gender !== undefined)
        writes.push({ key: "gender", value: args.gender });
      if (args.region !== undefined)
        writes.push({ key: "region", value: args.region });
      if (args.email !== undefined)
        writes.push({ key: "email", value: args.email });
      if (args.signature !== undefined)
        writes.push({ key: "signature", value: args.signature });
      if (args.theme !== undefined)
        writes.push({ key: "theme", value: args.theme });
      if (args.subtitle_size !== undefined)
        writes.push({ key: "subtitle_size", value: args.subtitle_size });
      if (args.auto_translate !== undefined)
        writes.push({
          key: "auto_translate",
          value: args.auto_translate ? "1" : "0",
        });
      if (args.notify_messages !== undefined)
        writes.push({
          key: "notify_messages",
          value: args.notify_messages ? "1" : "0",
        });
      if (args.notify_calls !== undefined)
        writes.push({
          key: "notify_calls",
          value: args.notify_calls ? "1" : "0",
        });
      if (args.show_online !== undefined)
        writes.push({ key: "show_online", value: args.show_online ? "1" : "0" });
      if (args.read_receipts !== undefined)
        writes.push({
          key: "read_receipts",
          value: args.read_receipts ? "1" : "0",
        });
      if (args.two_factor !== undefined)
        writes.push({ key: "two_factor", value: args.two_factor ? "1" : "0" });
      if (args.ui_language !== undefined)
        writes.push({ key: "ui_language", value: args.ui_language });
      if (args.default_from !== undefined)
        writes.push({ key: "default_from", value: args.default_from });
      if (args.default_to !== undefined)
        writes.push({ key: "default_to", value: args.default_to });
      if (args.no_translate_lang !== undefined)
        writes.push({ key: "no_translate_lang", value: args.no_translate_lang });
      await setAccountSettings(ctx, tokenAccount.id, writes.filter((w) => w.key !== "profile_name"));
      if (args.profile_name !== undefined) {
        await db.update(schema.accounts).set({ profileName: args.profile_name })
          .where(eq(schema.accounts.id, tokenAccount.id));
      }
      ctx.invalidateQueries();
      return { settings: await readSettings(ctx, args.session_token) };
    },
  }),

  clearAllData: defineAction({
    description:
      "Deletes only data owned by the authenticated account.",
    request: z.object({}),
    response: z.object({ ok: z.literal(true) }),
    handler: async (ctx): Promise<z.infer<typeof okResponse>> => {
      const owner = await requireSessionAccount(ctx);
      await ctx.db<typeof schema>().batch(ownedDeletionStatements(ctx, owner.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ---------- Feedback (stored locally, no support backend yet) ----------
  submitFeedback: defineAction({
    description:
      "Saves one piece of user feedback locally; there is no support backend, so it stays in this app.",
    request: z.object({
      content: z.string().trim().min(1).max(500),
      contact: z.string().trim().max(60).default(""),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const owner = await requireSessionAccount(ctx);
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .insert(schema.feedback)
        .values({ ownerAccountId: owner.id, content: args.content, contact: args.contact })
        .returning({ id: schema.feedback.id });
      if (!row) throw new Error("submitFeedback: insert returned no rows");
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  listFeedback: defineAction({
    description: "Lists locally saved feedback, newest first.",
    request: z.object({}),
    response: z.object({
      feedback: z.array(
        z.object({
          id: z.number(),
          content: z.string(),
          contact: z.string(),
          created_at: z.string(),
        }),
      ),
    }),
    async handler(ctx) {
      const owner = await requireSessionAccount(ctx);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.feedback)
        .where(eq(schema.feedback.ownerAccountId, owner.id))
        .orderBy(desc(schema.feedback.id))
        .limit(50);
      return {
        feedback: rows.map((r) => ({
          id: r.id,
          content: r.content,
          contact: r.contact,
          created_at: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  // ---------- Accounts (email + Resend verification code) ----------
  getMailStatus: defineAction({
    description:
      "Reports whether the server can send verification mail (a Resend API key is configured in the server environment). Presence only — the key never leaves the server.",
    request: z.object({}),
    response: z.object({ configured: z.boolean() }),
    privileged: [privileged.mailStatus],
    async handler(ctx) {
      return ctx.executePrivileged(privileged.mailStatus, {});
    },
  }),

  sendEmailCode: defineAction({
    description:
      "Sends a real 6-digit verification code by email through Resend for registration, code login or an email change. Returns mail_configured=false (and stores nothing) when the server has no RESEND_API_KEY, so the UI can hide the code entries instead of pretending a code was sent.",
    request: z.object({
      email: z.string().trim().min(3).max(60),
      purpose: z.enum(["register", "login", "change"]),
      session_token: z.string().trim().max(128).optional(),
    }),
    response: z.object({
      sent: z.boolean(),
      mail_configured: z.boolean(),
    }),
    privileged: [privileged.mailStatus, privileged.sendMail],
    async handler(ctx, args) {
      const email = normalizeEmail(args.email);
      const account = await findAccount(ctx, email);
      // Anti-enumeration: the reply never says whether this email
      // belongs to an account. A code is stored and sent only when
      // the (purpose, account) combination is valid; every other
      // case returns the same success-shaped reply — "如果邮箱存在，
      // 验证码已发送" — so the three purposes are indistinguishable
      // from outside. The "change" purpose still requires a
      // session (it is an authenticated flow), but a target address
      // that belongs to another account is not revealed either.
      let deliverable = false;
      if (args.purpose === "register") {
        deliverable = !account;
      } else if (args.purpose === "login") {
        deliverable = Boolean(account);
      } else {
        const current = await requireSessionEmail(ctx, args.session_token);
        deliverable = email !== current && !account;
      }
      const mail = await ctx.executePrivileged(privileged.mailStatus, {});
      if (!mail.configured) {
        return { sent: false, mail_configured: false };
      }
      if (!deliverable) {
        return { sent: true, mail_configured: true };
      }
      const db = ctx.db<typeof schema>();
      // Per-address daily brake: past the cap the send is silently
      // skipped with the same uniform reply — a 429 here would
      // itself reveal that this address received codes today.
      const [sentToday] = await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.emailCodes)
        .where(and(
          eq(schema.emailCodes.email, email),
          gte(schema.emailCodes.createdAt, new Date(Date.now() - 24 * 60 * 60 * 1000)),
        ))
        .limit(1);
      if ((sentToday?.n ?? 0) >= EMAIL_DAILY_PER_ADDRESS) {
        return { sent: true, mail_configured: true };
      }
      const [latest] = await db
        .select()
        .from(schema.emailCodes)
        .where(
          and(
            eq(schema.emailCodes.email, email),
            eq(schema.emailCodes.purpose, args.purpose),
          ),
        )
        .orderBy(desc(schema.emailCodes.id))
        .limit(1);
      if (latest) {
        const waitMs = CODE_COOLDOWN_MS - (Date.now() - latest.createdAt.getTime());
        if (waitMs > 0) {
          throw new Error(
            `验证码发送太频繁，请 ${Math.ceil(waitMs / 1000)} 秒后再试`,
          );
        }
      }
      const code = randomCode();
      const salt = randomHex(8);
      // A fresh code supersedes every older outstanding one.
      await db
        .update(schema.emailCodes)
        .set({ consumed: 1 })
        .where(
          and(
            eq(schema.emailCodes.email, email),
            eq(schema.emailCodes.purpose, args.purpose),
            eq(schema.emailCodes.consumed, 0),
          ),
        );
      const [row] = await db
        .insert(schema.emailCodes)
        .values({
          email,
          purpose: args.purpose,
          codeHash: await hashCode(code, salt),
          salt,
          expiresAt: new Date(Date.now() + CODE_TTL_MS),
        })
        .returning({ id: schema.emailCodes.id });
      const actionText =
        args.purpose === "register"
          ? "注册越聊账号"
          : args.purpose === "login"
            ? "登录越聊"
            : "修改越聊登录邮箱";
      const result = await ctx.executePrivileged(privileged.sendMail, {
        to: email,
        subject: `【越聊】验证码 ${code}`,
        text: `你正在${actionText}。\n\n验证码：${code}\n\n10 分钟内有效，请勿告诉他人。若不是你本人操作，请忽略这封邮件。`,
      });
      if (!result.sent) {
        // Never leave a live code behind for mail that did not go
        // out — the user could not have received it.
        if (row) {
          await db
            .update(schema.emailCodes)
            .set({ consumed: 1 })
            .where(eq(schema.emailCodes.id, row.id));
        }
        throw new Error("验证码发送失败，请稍后重试");
      }
      return { sent: true, mail_configured: true };
    },
  }),

  registerAccount: defineAction({
    description:
      "Creates a real account after verifying the emailed registration code, stores a PBKDF2 password hash, and signs the new account in on this device (returns the device session token).",
    request: z.object({
      email: z.string().trim().min(3).max(60),
      code: z.string().trim().regex(/^\d{6}$/, "验证码是 6 位数字"),
      password: z.string().min(6).max(64),
    }),
    response: z.object({ settings: settingsOut, session_token: z.string() }),
    privileged: [privileged.livekitEnvCreds],
    async handler(ctx, args) {
      const email = normalizeEmail(args.email);
      if (await findAccount(ctx, email)) {
        throw new Error("该邮箱已注册，请直接登录");
      }
      await verifyEmailCode(ctx, email, "register", args.code);
      const db = ctx.db<typeof schema>();
      await db.insert(schema.accounts).values({
        email,
        passwordHash: await hashPassword(args.password),
        // Every account is born with its own YueLiao ID — the
        // handle other accounts add it by.
        yueliaoId: await mintYueliaoId(ctx),
      });
      return startSession(ctx, email);
    },
  }),

  loginWithPassword: defineAction({
    description:
      "Signs in with email + password (the password set at registration), verified against the stored PBKDF2 hash. Returns this device's session token.",
    request: z.object({
      email: z.string().trim().min(3).max(60),
      password: z.string().min(1).max(64),
    }),
    response: z.object({ settings: settingsOut, session_token: z.string() }),
    privileged: [privileged.livekitEnvCreds],
    async handler(ctx, args) {
      const email = normalizeEmail(args.email);
      const account = await findAccount(ctx, email);
      if (!account || !(await verifyPassword(args.password, account.passwordHash))) {
        throw new Error("邮箱或密码不正确");
      }
      return startSession(ctx, email);
    },
  }),

  loginWithCode: defineAction({
    description:
      "Signs in with email + the 6-digit code sent by sendEmailCode (purpose login). The account must already exist. Returns this device's session token.",
    request: z.object({
      email: z.string().trim().min(3).max(60),
      code: z.string().trim().regex(/^\d{6}$/, "验证码是 6 位数字"),
    }),
    response: z.object({ settings: settingsOut, session_token: z.string() }),
    privileged: [privileged.livekitEnvCreds],
    async handler(ctx, args) {
      const email = normalizeEmail(args.email);
      if (!(await findAccount(ctx, email))) {
        throw new Error("该邮箱尚未注册，请先注册");
      }
      await verifyEmailCode(ctx, email, "login", args.code);
      return startSession(ctx, email);
    },
  }),

  changeAccountEmail: defineAction({
    description:
      "Changes the signed-in account's email after verifying the code sent to the NEW address (purpose change). The account row, the session marker and the profile email all move together; nothing changes when verification fails. The session is resolved from the caller's device token when one is presented, and a fresh device token is returned.",
    request: z.object({
      new_email: z.string().trim().min(3).max(60),
      code: z.string().trim().regex(/^\d{6}$/, "验证码是 6 位数字"),
      session_token: z.string().trim().max(128).optional(),
    }),
    response: z.object({ settings: settingsOut, session_token: z.string() }),
    privileged: [privileged.livekitEnvCreds],
    async handler(ctx, args) {
      const current = await requireSessionEmail(ctx, args.session_token);
      const email = normalizeEmail(args.new_email);
      if (email === current) throw new Error("新邮箱与当前邮箱相同");
      if (await findAccount(ctx, email)) {
        throw new Error("该邮箱已被其他账号注册");
      }
      await verifyEmailCode(ctx, email, "change", args.code);
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.accounts)
        .set({ email })
        .where(eq(schema.accounts.email, current));
      return startSession(ctx, email);
    },
  }),

  changePassword: defineAction({
    description:
      "Changes the signed-in account's password after verifying the current one; the new password is stored as a PBKDF2 hash. The session is resolved from the caller's device token when one is presented.",
    request: z.object({
      current_password: z.string().min(1).max(64),
      new_password: z.string().min(6).max(64),
      session_token: z.string().trim().max(128).optional(),
    }),
    response: z.object({ settings: settingsOut }),
    privileged: [privileged.livekitEnvCreds],
    async handler(ctx, args) {
      const current = await requireSessionEmail(ctx, args.session_token);
      const account = await findAccount(ctx, current);
      if (!account || !(await verifyPassword(args.current_password, account.passwordHash))) {
        throw new Error("当前密码不正确");
      }
      const db = ctx.db<typeof schema>();
      const token = requestSessionToken(ctx, args.session_token);
      if (!token) throw new Error("请先登录");
      const tokenHash = await hashSessionToken(token);
      await db.batch([
        db.update(schema.accounts).set({ passwordHash: await hashPassword(args.new_password) })
          .where(eq(schema.accounts.id, account.id)),
        db.delete(schema.accountSessions).where(and(eq(schema.accountSessions.accountId, account.id),
          sql`${schema.accountSessions.tokenHash} <> ${tokenHash}`)),
      ]);
      return { settings: await readSettings(ctx, args.session_token) };
    },
  }),

  // ---------- Telegram provider (OpenID Connect) ----------
  getTelegramAuthConfig: defineAction({
    description:
      "Reports whether Telegram login is configured on the server and the public client ID the web client needs to build the Telegram authorize URL. The client secret never leaves the server.",
    request: z.object({}),
    response: z.object({
      configured: z.boolean(),
      client_id: z.string(),
    }),
    privileged: [privileged.telegramConfig],
    async handler(ctx) {
      const cfg = await ctx.executePrivileged(privileged.telegramConfig, {});
      return { configured: cfg.configured, client_id: cfg.client_id };
    },
  }),

  checkTelegramLoginReady: defineAction({
    description:
      "Checks before the browser is sent to Telegram whether Telegram will accept this deployment's redirect_uri: Telegram only processes logins for redirect URIs pre-registered in @BotFather (Login Widget → Allowed URLs) and otherwise answers 'redirect_uri required'. The probe replays a minimal authorize request server-side; it fails open, so only Telegram's known plain-text refusals report ready=false.",
    request: z.object({
      redirect_uri: z.string().trim().min(1).max(500),
    }),
    response: z.object({
      configured: z.boolean(),
      ready: z.boolean(),
      problem: z.string(),
    }),
    privileged: [privileged.telegramConfig, privileged.telegramAuthorizeProbe],
    async handler(ctx, args) {
      const cfg = await ctx.executePrivileged(privileged.telegramConfig, {});
      if (!cfg.configured) {
        return { configured: false, ready: false, problem: "not_configured" };
      }
      const probe = await ctx.executePrivileged(
        privileged.telegramAuthorizeProbe,
        { redirect_uri: args.redirect_uri },
      );
      return {
        configured: true,
        ready: probe.accepted,
        problem: probe.problem,
      };
    },
  }),

  loginWithTelegram: defineAction({
    description:
      "Completes a Telegram OIDC login: the server exchanges the authorization code (Authorization Code Flow + PKCE) and verifies the ID token's signature, issuer, audience, expiry and nonce before binding the Telegram identity (sub) to an account — creating the account with a fresh numeric YueLiao ID and the Telegram name / picture on first authorization, signing in directly afterwards. Accepts the caller's redirect_uri so native iOS/Android clients can reuse the same exchange with their own callback.",
    request: z.object({
      code: z.string().trim().min(1).max(2048),
      code_verifier: z.string().trim().min(43).max(128),
      redirect_uri: z.string().trim().min(1).max(500),
      nonce: z.string().trim().min(8).max(128),
    }),
    response: z.object({ settings: settingsOut, session_token: z.string() }),
    privileged: [privileged.telegramExchangeCode, privileged.livekitEnvCreds],
    async handler(ctx, args) {
      const result = await ctx.executePrivileged(
        privileged.telegramExchangeCode,
        {
          code: args.code,
          code_verifier: args.code_verifier,
          redirect_uri: args.redirect_uri,
          nonce: args.nonce,
        },
      );
      if (!result.ok) {
        // Stable machine codes from the exchange handler map to
        // user-facing wording here; nothing about the failure
        // beyond this reaches the client.
        switch (result.error) {
          case "not_configured":
            throw new Error("Telegram 登录未配置：服务器缺少机器人凭据");
          case "exchange_failed":
            throw new Error("Telegram 授权已失效，请重新登录");
          case "expired":
            throw new Error("Telegram 登录已过期，请重新登录");
          case "bad_nonce":
            throw new Error("Telegram 登录校验失败，请重新登录");
          case "bad_signature":
          case "bad_issuer":
          case "bad_audience":
          case "malformed":
            throw new Error("Telegram 登录凭证无效，请重新登录");
          default:
            throw new Error("Telegram 登录失败，请检查网络后重试");
        }
      }
      return startTelegramSession(ctx, {
        sub: result.sub,
        name: result.name,
        username: result.username,
        picture: result.picture,
      });
    },
  }),

  loginWithTelegramMiniApp: defineAction({
    description:
      "Completes a Telegram Mini App login: the client forwards the raw initData string Telegram signed for this user, the server verifies its HMAC with the bot token and checks auth_date freshness, then binds the VERIFIED Telegram user id to an account — creating the account with a fresh numeric YueLiao ID and the Telegram name / picture on first login — and signs in with the same device session email/OIDC login uses. The user id is taken from the verified data, never from a client-supplied id.",
    request: z.object({
      init_data: z.string().trim().min(1).max(8192),
    }),
    response: z.object({ settings: settingsOut, session_token: z.string() }),
    privileged: [privileged.telegramVerifyMiniApp, privileged.livekitEnvCreds],
    async handler(ctx, args) {
      const result = await ctx.executePrivileged(
        privileged.telegramVerifyMiniApp,
        { init_data: args.init_data },
      );
      if (!result.ok) {
        // Stable machine codes from the verify handler map to
        // user-facing wording here; nothing about the failure
        // beyond this reaches the client.
        switch (result.error) {
          case "not_configured":
            throw new Error("Telegram 登录暂未配置，请稍后再试");
          case "expired":
            throw new Error("Telegram 登录已过期，请重新登录");
          case "bad_signature":
          case "malformed":
            throw new Error("Telegram 登录校验失败，请重新登录");
          default:
            throw new Error("Telegram 登录失败，请检查网络后重试");
        }
      }
      return startTelegramSession(ctx, {
        sub: result.id,
        name: [result.first_name, result.last_name]
          .filter(Boolean)
          .join(" "),
        username: result.username,
        picture: result.photo_url,
      });
    },
  }),

  deleteAccount: defineAction({
    description:
      "Permanently deletes the authenticated account, its owned records, and its sessions. Other accounts’ data is preserved.",
    request: z.object({
      session_token: z.string().trim().max(128).optional(),
    }),
    response: z.object({ settings: settingsOut }),
    privileged: [privileged.livekitEnvCreds],
    async handler(ctx, args) {
      const account = await requireSessionAccount(ctx, args.session_token);
      const db = ctx.db<typeof schema>();
      const statements = ownedDeletionStatements(ctx, account.id);
      statements.push(
        db.delete(schema.accountSettings).where(eq(schema.accountSettings.accountId, account.id)),
        db.delete(schema.accountSessions).where(eq(schema.accountSessions.accountId, account.id)),
      );
      if (account.email) statements.push(db.delete(schema.emailCodes).where(eq(schema.emailCodes.email, account.email)));
      statements.push(db.delete(schema.accounts).where(eq(schema.accounts.id, account.id)));
      await db.batch(statements);
      ctx.invalidateQueries();
      return { settings: await readSettings(ctx, args.session_token) };
    },
  }),
} satisfies ActionsModule;

const okResponse = z.object({ ok: z.literal(true) });
