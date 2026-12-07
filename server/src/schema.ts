import { sql } from "drizzle-orm";
import { check, index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const accountSettings = sqliteTable("account_settings", {
  accountId: integer("account_id").notNull(),
  key: text("key").notNull(),
  value: text("value").notNull(),
}, (t) => [uniqueIndex("account_settings_owner_key").on(t.accountId, t.key)]);

export const contacts = sqliteTable("contacts", {
  ownerAccountId: integer("owner_account_id"),
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  phone: text("phone").notNull().default(""),
  note: text("note").notNull().default(""),
  // The verified YueLiao ID (9 digits) of the account this
  // contact is friends with, set only by the friend-request
  // accept trigger after the ID was looked up in the accounts
  // table. "" for contacts added by hand (name/phone form) and
  // for rows from before this column existed — those are plain
  // address-book entries, not verified friend relations.
  yueliaoId: text("yueliao_id").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/* Friend requests: one row per directed request. At most one
   pending request per unordered pair — sendRequest checks both
   directions first, and the unique index below makes the
   concurrent insert atomic (onConflictDoNothing): it is keyed on
   the unordered pair (min/max of the two account ids) and only
   covers pending rows, so a declined request does not block a
   later re-request. Accepting a request creates both owned
   contacts, not in application code but in the migration's AFTER
   UPDATE trigger, so the status flip and the two contact inserts
   land in one statement. */
export const friendRequests = sqliteTable("friend_requests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  senderAccountId: integer("sender_account_id").notNull()
    .references(() => accounts.id, { onDelete: "cascade" }),
  recipientAccountId: integer("recipient_account_id").notNull()
    .references(() => accounts.id, { onDelete: "cascade" }),
  // The name the sender typed for the recipient when sending the
  // request; the sender's contact row (created by the trigger on
  // accept) uses it, while the recipient's row uses the sender's
  // profile name.
  recipientAlias: text("recipient_alias").notNull(),
  status: text("status", { enum: ["pending", "accepted", "declined"] }).notNull().default("pending"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (t) => [
  uniqueIndex("friend_requests_pending_pair")
    .on(sql`min(${t.senderAccountId}, ${t.recipientAccountId})`, sql`max(${t.senderAccountId}, ${t.recipientAccountId})`)
    .where(sql`${t.status} = 'pending'`),
  index("friend_requests_recipient_status").on(t.recipientAccountId, t.status, t.id),
  index("friend_requests_sender_updated").on(t.senderAccountId, t.updatedAt),
  check("friend_requests_sender_ne_recipient", sql`${t.senderAccountId} <> ${t.recipientAccountId}`),
]);

export const conversations = sqliteTable("conversations", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  contactId: integer("contact_id")
    .notNull()
    .references(() => contacts.id),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const messages = sqliteTable("messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  clientId: text("client_id"),
  delivered: integer("delivered", { mode: "boolean" }),
  peerReadAt: integer("peer_read_at", { mode: "timestamp_ms" }),
  sourceLang: text("source_lang", { enum: ["zh", "vi"] }),
  conversationId: integer("conversation_id")
    .notNull()
    .references(() => conversations.id),
  // Sender is relative to the authenticated conversation owner.
  sender: text("sender", { enum: ["me", "them"] }).notNull(),
  original: text("original").notNull(),
  // AI translation of `original` (zh->vi for "me", vi->zh for "them").
  // Empty string when auto-translate is off and not yet translated on demand.
  translation: text("translation").notNull().default(""),
  // 1 when the user hand-corrected this translation (tap-to-edit on
  // the bubble); the bubble then carries a 已更正 marker.
  corrected: integer("corrected").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const calls = sqliteTable("calls", {
  ownerAccountId: integer("owner_account_id"),
  id: integer("id").primaryKey({ autoIncrement: true }),
  contactId: integer("contact_id"),
  contactName: text("contact_name").notNull().default(""),
  kind: text("kind", { enum: ["video", "voice"] }).notNull(),
  direction: text("direction", { enum: ["out", "in", "missed"] }).notNull(),
  durationSec: integer("duration_sec").notNull().default(0),
  // 1 only when a remote participant actually joined this call
  // (LiveKit peer presence). Demo-mode calls and calls nobody
  // joined stay 0 even if the screen was open for a while — the
  // first-call milestone counts only rows with connected = 1.
  // Rows logged before this column existed default to 0, so a
  // demo call from before the fix can never masquerade as the
  // first real call.
  connected: integer("connected").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const translations = sqliteTable("translations", {
  ownerAccountId: integer("owner_account_id"),
  id: integer("id").primaryKey({ autoIncrement: true }),
  sourceText: text("source_text").notNull(),
  translatedText: text("translated_text").notNull(),
  fromLang: text("from_lang", { enum: ["zh", "vi"] }).notNull(),
  toLang: text("to_lang", { enum: ["zh", "vi"] }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/* In-app call signalling: one row per outgoing call. The caller
   creates it (ringing); the callee's app polls for it while open and
   answers accepted / declined; the caller can cancel before pickup
   and polls the status to tell 拒绝 from 没进房. A ringing row older
   than the ring window is lazily marked missed by the poll action.
   This is the in-app channel only — reaching a device whose app is
   closed needs a push service on a server, which is not connected. */
export const callSignals = sqliteTable("call_signals", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  contactId: integer("contact_id"),
  contactName: text("contact_name").notNull().default(""),
  // The account that placed the call (resolved from the caller's
  // device session token when one was presented). The incoming
  // poller never returns a signal to its own caller, so with
  // several devices signed in as different accounts an outgoing
  // call no longer rings every open app — including a fresh
  // session on the caller's own phone. Null on signals created
  // before this column existed / without a session token.
  fromAccountId: integer("from_account_id"),
  // Older rows lack a recipient and are never used for new calls.
  calleeAccountId: integer("callee_account_id"),
  acceptedAt: integer("accepted_at", { mode: "timestamp_ms" }),
  answerKey: text("answer_key"),
  callerReady: integer("caller_ready").notNull().default(0),
  calleeReady: integer("callee_ready").notNull().default(0),
  kind: text("kind", { enum: ["video", "voice"] }).notNull(),
  status: text("status", {
    enum: ["ringing", "accepted", "active", "declined", "cancelled", "missed", "ended"],
  })
    .notNull()
    .default("ringing"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/* Real email accounts. Registration / login / email change all go
   through a 6-digit code emailed by Resend; the password is an
   additional login method set at registration. Only hashes are
   ever stored — scrypt for passwords, salted SHA-256 for codes —
   and a code is single-use, expires after 10 minutes and locks
   after 5 wrong attempts. The signed-in account's email is kept
   in the settings table (`account_email`) as the session marker;
   this table is the durable account record that survives logout. */
export const accounts = sqliteTable("accounts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Login providers (the provider abstraction): an account is
  // bound to an email (email provider: code / password login) OR
  // to a Telegram identity (telegram provider: OIDC login), so
  // both credential columns are nullable and each carries its own
  // unique index — SQLite unique indexes admit any number of
  // NULLs, so unbound sides never collide. New providers (Google,
  // Apple, …) add their own nullable unique column the same way
  // without touching the session or account core.
  email: text("email").unique(),
  passwordHash: text("password_hash").notNull().default(""),
  // The Telegram user's unique ID (the ID token's `sub`),
  // bound at the first Telegram authorization; the unique index
  // is what makes a second registration for the same Telegram
  // user impossible — later authorizations find this row and
  // simply sign in.
  telegramId: text("telegram_id").unique(),
  // The account's own YueLiao ID (9 digits, unique) — the
  // public handle friends add each other by. Minted at
  // registration; accounts created before this column existed get
  // one lazily on first use (readSettings / sendFriendRequest
  // backfill through ensureAccountYueliaoId). Nullable so pre-existing rows
  // stay valid until their backfill lands; the unique index still
  // guarantees no two accounts ever share an ID.
  yueliaoId: text("yueliao_id").unique(),
  // Per-account profile fields. These used to live only in the
  // single global settings table (profile_name / profile_picture
  // / telegram_username keys), which meant whichever account
  // signed in last overwrote them for EVERY device — two phones
  // signed in with two different Telegram accounts saw one
  // shared identity. The account row is the durable home now;
  // the settings keys remain as the legacy single-device mirror.
  profileName: text("profile_name").notNull().default(""),
  profilePicture: text("profile_picture").notNull().default(""),
  telegramUsername: text("telegram_username").notNull().default(""),
  // The Telegram user's numeric ID for the Mini App identity
  // (0021_telegram_mini_identity): the Mini App passes this ID,
  // and the unique index is what binds one Telegram user to one
  // YueLiao account. Nullable so accounts created before this
  // column existed stay valid; SQLite unique indexes admit any
  // number of NULLs, so unbound rows never collide.
  telegramUserId: text("telegram_user_id").unique(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/* Device sessions: one row per signed-in device / browser. A
   login (any provider) mints a random token, returns it to that
   client only, and stores just its SHA-256 hash here. The client
   keeps the token in its own localStorage and presents it as
   `session_token` on account-sensitive actions; the server then
   resolves THAT device's account instead of the single global
   session marker in the settings table. This is what keeps two
   phones signed in with two different Telegram accounts as two
   different YueLiao accounts instead of silently merging into
   whichever account signed in last. Logout deletes the row. */
export const accountSessions = sqliteTable("account_sessions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  tokenHash: text("token_hash").notNull().unique(),
  accountId: integer("account_id")
    .notNull()
    .references(() => accounts.id),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const emailCodes = sqliteTable("email_codes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  email: text("email").notNull(),
  purpose: text("purpose", { enum: ["register", "login", "change"] }).notNull(),
  codeHash: text("code_hash").notNull(),
  salt: text("salt").notNull(),
  attempts: integer("attempts").notNull().default(0),
  consumed: integer("consumed").notNull().default(0),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/* Personal trade glossary: user-added zh<->vi term pairs. The
   built-in trade terms live in server code (actions.ts BUILTIN_TERMS)
   and are merged at read time; this table holds only the user's own
   additions plus pairs saved from caption/message corrections.
   Translation prompts include these pairs so they win over the
   model's generic rendering. */
export const glossary = sqliteTable("glossary", {
  ownerAccountId: integer("owner_account_id"),
  id: integer("id").primaryKey({ autoIncrement: true }),
  zh: text("zh").notNull(),
  vi: text("vi").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const feedback = sqliteTable("feedback", {
  ownerAccountId: integer("owner_account_id"),
  id: integer("id").primaryKey({ autoIncrement: true }),
  content: text("content").notNull(),
  contact: text("contact").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/* Speech-to-text usage accounting (realtime voice chain task 03):
   one row per COMPLETED Deepgram transcription — a call audio
   chunk or an accent-test sample. `audio_seconds` is the duration
   Deepgram itself reported in its response metadata for that
   audio, never an estimate and never written for a call that did
   not happen (unconfigured / failed requests write nothing). The
   failover page of chain task 10 sums these rows per month to show
   how much of the free quota is used. */
export const sttUsage = sqliteTable("stt_usage", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // The account the transcription was done for (0022): usage is
  // capped per account per day, so every row must say whose it
  // is. Null on rows written before this column existed.
  ownerAccountId: integer("owner_account_id"),
  // Which STT provider transcribed the audio: "deepgram" (primary,
  // chain task 03) or "groq" (Groq Whisper backup channel, which
  // replaced the Azure Speech backup). Rows are counted per
  // provider, never merged.
  provider: text("provider").notNull().default("deepgram"),
  // "call" = a chunk of the call's shared mic track;
  // "accent_test" = a recorded / uploaded sample from 设置 → 翻译.
  purpose: text("purpose", { enum: ["call", "accent_test"] }).notNull(),
  lang: text("lang", { enum: ["zh", "vi"] }).notNull(),
  audioSeconds: real("audio_seconds").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/* STT channel failover log (realtime voice chain task 04/10):
   one row per automatic switch between the Deepgram primary and
   the Groq Whisper backup — in either direction, including the
   switch back when Deepgram recovers. `reason` is the failing
   channel's own error wording (network / auth / quota / service),
   never invented. Rows are written only when a switch actually
   happens; with neither channel configured the table stays empty. */
export const sttSwitches = sqliteTable("stt_switches", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  fromProvider: text("from_provider").notNull(),
  toProvider: text("to_provider").notNull(),
  reason: text("reason").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/* Translation channel usage accounting: one row per SUCCESSFUL
   translation, booked under the channel that actually served it —
   "mt3", "openrouter", or "gemini" (router order).
   Historic rows may still carry retired values ("glm", "gpt",
   "azure", "inference", "zai", "selfhost") from before their removal; no new ones
   are written. `chars` is the source text's character count —
   the consistent per-channel measure. Failed calls write nothing,
   and a failed usage write never fails the translation itself. */
export const translationUsage = sqliteTable("translation_usage", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // The account the translation was done for (0022): usage is
  // capped per account per day, so every row must say whose it
  // is. Null on rows written before this column existed.
  ownerAccountId: integer("owner_account_id"),
  channel: text("channel").notNull(),
  chars: integer("chars").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/* Translation channel failover log: one row per automatic switch
   between the router's channels — in either direction, including
   the switch back when the primary recovers. `reason` is the
   failing channel's own error wording, never invented. Rows are
   written only when a switch actually happens; with no channel
   configured the table stays empty. */
export const translationSwitches = sqliteTable("translation_switches", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  fromChannel: text("from_channel").notNull(),
  toChannel: text("to_channel").notNull(),
  reason: text("reason").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/* Server-side call caption records (realtime voice chain task 06):
   one row per FINAL caption of a call — interim captions are never
   written. `room` is the call's session key, `yueliao-signal-<id>`
   of the call signal that opened the call, so both ends of one
   call address the same record set and a later call never mixes
   in. `uid` is the caption's client-minted unique id (the same id
   rides the LiveKit data channel), unique per room, so the two
   delivery paths dedupe against each other. `seq` is the per-room
   sequence number assigned by the server at insert time; clients
   poll `seq > last seen` to catch up after a disconnect, in the
   call's original order. `who` is stored AUTHOR-relative: the
   speaker's own captions are "me" in their record, and a receiving
   client flips it. This is the durable record behind the caption
   history drawer, the transcript export and the AI call note —
   those read the same rows' client-side copies made from it. */
export const callCaptions = sqliteTable(
  "call_captions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    room: text("room").notNull(),
    uid: text("uid").notNull(),
    seq: integer("seq").notNull(),
    authorAccountId: integer("author_account_id"),
    revision: integer("revision").notNull().default(1),
    who: text("who", { enum: ["me", "them"] }).notNull(),
    speakerName: text("speaker_name").notNull().default(""),
    original: text("original").notNull(),
    translation: text("translation").notNull(),
    fromLang: text("from_lang", { enum: ["zh", "vi"] }).notNull(),
    atSec: integer("at_sec").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [
    uniqueIndex("call_captions_room_uid").on(t.room, t.uid),
    index("call_captions_room_seq").on(t.room, t.seq),
  ],
);

/* Text-to-speech usage accounting (realtime voice chain task 07):
   legacy table from the retired server-side TTS — one row per
   successful synthesis of a call caption's translation, `chars`
   the synthesized text's character count. Since 2026-12-03 the
   translated voice is synthesized locally by the system
   speechSynthesis on each device, so nothing writes new rows and
   the service status reports TTS as mode "system" with no usage
   meter. The table is kept (and still cleared by clearAllData)
   only so pre-existing rows are not silently dropped. */
export const ttsUsage = sqliteTable("tts_usage", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // The language the translation was synthesized IN (the listener's
  // language): "zh" = the peer's Vietnamese rendered as spoken
  // Chinese for me, "vi" = my Chinese rendered as spoken Vietnamese
  // for the peer.
  lang: text("lang", { enum: ["zh", "vi"] }).notNull(),
  chars: integer("chars").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});
