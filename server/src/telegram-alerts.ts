import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import express, { type Express, type Request } from "express";
import type { Db } from "./db.js";

const root = "/api/telegram-alerts";
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const equal = (a: string, b: string) => timingSafeEqual(Buffer.from(digest(a), "hex"), Buffer.from(digest(b), "hex"));
const nowSql = "CAST(strftime('%s','now') AS INTEGER)";
const schemaSql = [
  "CREATE TABLE IF NOT EXISTS tg_alert_bindings (account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE, chat_id TEXT NOT NULL UNIQUE, language TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS tg_alert_challenges (account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE, nonce TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL, chat_id TEXT, attempts INTEGER NOT NULL DEFAULT 0, language TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS tg_alert_outbox (id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, kind TEXT NOT NULL, entity INTEGER NOT NULL, expires INTEGER NOT NULL, run_after INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0, UNIQUE(kind,entity,account_id))",
  "CREATE INDEX IF NOT EXISTS tg_alert_outbox_due ON tg_alert_outbox(run_after,id)",
  `CREATE TRIGGER IF NOT EXISTS tg_alert_binding_delete AFTER DELETE ON tg_alert_bindings BEGIN
      DELETE FROM tg_alert_outbox WHERE account_id=OLD.account_id;
     END`,
  `CREATE TRIGGER IF NOT EXISTS tg_alert_message AFTER INSERT ON messages
     WHEN NEW.sender='them' AND substr(NEW.client_id,1,3)='in:' BEGIN
     INSERT OR IGNORE INTO tg_alert_outbox(account_id,kind,entity,expires)
       SELECT b.account_id,'message',NEW.id,${nowSql}+3600 FROM conversations c
       JOIN contacts t ON t.id=c.contact_id JOIN tg_alert_bindings b ON b.account_id=t.owner_account_id
       WHERE c.id=NEW.conversation_id;
     END`,
  `CREATE TRIGGER IF NOT EXISTS tg_alert_call AFTER INSERT ON call_signals
     WHEN NEW.status='ringing' AND NEW.from_account_id<>NEW.callee_account_id AND NEW.kind IN ('voice','video') BEGIN
     INSERT OR IGNORE INTO tg_alert_outbox(account_id,kind,entity,expires)
       SELECT account_id, NEW.kind, NEW.id,${nowSql}+35 FROM tg_alert_bindings WHERE account_id=NEW.callee_account_id;
     END`,
  `CREATE TRIGGER IF NOT EXISTS tg_alert_account_delete AFTER DELETE ON accounts BEGIN
      DELETE FROM tg_alert_outbox WHERE account_id=OLD.id;
      DELETE FROM tg_alert_challenges WHERE account_id=OLD.id;
      DELETE FROM tg_alert_bindings WHERE account_id=OLD.id;
     END`,
];

const phrases = {
  zh: { message: "你有一条越聊新消息。", friend: "你有一条越聊好友申请。", voice: "有一通越聊语音来电。", video: "有一通越聊视频来电。", open: "打开越聊", answer: "打开越聊接听", code: "回到越聊，输入此绑定码：", enabled: "越聊提醒已开启。", start: "请在越聊设置中开启 Telegram 提醒，再从那里打开机器人。", expire: "绑定链接已失效，请从越聊设置重新开启。" },
  vi: { message: "Bạn có tin nhắn mới trên YueLiao.", friend: "Bạn có lời mời kết bạn mới trên YueLiao.", voice: "Bạn có cuộc gọi thoại trên YueLiao.", video: "Bạn có cuộc gọi video trên YueLiao.", open: "Mở YueLiao", answer: "Mở YueLiao để nghe máy", code: "Quay lại YueLiao và nhập mã liên kết:", enabled: "Đã bật thông báo YueLiao.", start: "Hãy bật thông báo Telegram trong cài đặt YueLiao rồi mở bot từ đó.", expire: "Liên kết đã hết hạn. Hãy thử lại trong cài đặt YueLiao." },
};
type Language = keyof typeof phrases;
type Kind = "message" | "friend" | "voice" | "video";
const lang = (value: unknown): Language => value === "vi" ? "vi" : "zh";
const isKind = (v: unknown): v is Kind => v === "message" || v === "friend" || v === "voice" || v === "video";
export type AlertConfig = { token: string; secret: string; bot: string; origin: string; miniApp?: string };
export function readAlertConfig(env = process.env): AlertConfig | null {
  const token = env.YUELIAO_ALERT_BOT_TOKEN ?? "";
  const secret = env.YUELIAO_ALERT_WEBHOOK_SECRET ?? "";
  const bot = env.YUELIAO_ALERT_BOT_USERNAME ?? "";
  const origin = env.APP_ORIGIN ?? "";
  if (env.YUELIAO_ALERTS_ENABLED !== "1" || !/^\d+:[A-Za-z0-9_-]{25,}$/.test(token) ||
      !/^[A-Za-z0-9_-]{32,256}$/.test(secret) || !/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(bot) ||
      !/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(origin)) return null;
  const miniApp = env.YUELIAO_ALERT_MINI_APP;
  if (miniApp && !/^[a-zA-Z0-9_]{1,64}$/.test(miniApp)) return null;
  return { token, secret, bot, origin, miniApp };
}

async function detectFriend(db: Db) {
  const col = new Set((await db.values(sql`PRAGMA table_info(friend_requests)`)).map(c => String(c[1])));
  if (!col.has("id") || !col.has("status")) throw new Error("friend request storage unavailable");
  const recipient = ["recipient_account_id", "receiver_account_id", "to_account_id", "target_account_id"].find(c => col.has(c));
  const sender = ["requester_account_id", "sender_account_id", "from_account_id"].find(c => col.has(c));
  if (!recipient || !sender) throw new Error("friend request columns unavailable");
  return { recipient, sender };
}

export async function mountTelegramAlerts(
  app: Express, db: Db, config: AlertConfig | null,
  authenticate: (req: Request) => Promise<number | null>,
  options: { request?: typeof fetch; auto?: boolean } = {},
) {
  if (!config) return null;
  const cfg = config;
  const friend = await detectFriend(db);
  for (const stmt of schemaSql) await db.run(sql.raw(stmt));
  for (const event of ["INSERT", "UPDATE OF status"] as const) {
    await db.run(sql.raw(`CREATE TRIGGER IF NOT EXISTS tg_alert_friend_${event === "INSERT" ? "insert" : "update"}
      AFTER ${event} ON friend_requests WHEN NEW.status='pending' AND NEW.${friend.sender}<>NEW.${friend.recipient}
      ${event === "INSERT" ? "" : "AND OLD.status<>'pending'"} BEGIN
        INSERT OR IGNORE INTO tg_alert_outbox(account_id,kind,entity,expires)
        SELECT account_id,'friend',NEW.id,${nowSql}+3600 FROM tg_alert_bindings WHERE account_id=NEW.${friend.recipient};
      END`));
  }
  const request = options.request ?? fetch;
  const codeFor = (nonce: string, chat: string) =>
    createHmac("sha256", cfg.secret).update("bind:" + nonce + ":" + chat).digest("hex").slice(0, 8).toUpperCase();
  async function send(chatId: string, msg: string, label?: string, call = false) {
    const miniPath = cfg.miniApp === "main" ? "" : "/" + cfg.miniApp;
    const link = cfg.miniApp ? "https://t.me/" + cfg.bot + miniPath + "?startapp" + (call ? "" : "&mode=compact") : cfg.origin + "/";
    try {
      const response = await request("https://api.telegram.org/bot" + cfg.token + "/sendMessage", {
        method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(2500),
        body: JSON.stringify({ chat_id: chatId, text: msg, link_preview_options: { is_disabled: true },
          ...(label ? { reply_markup: { inline_keyboard: [[{ text: label, url: link }]] } } : {}) }),
      });
      const body = await response.json() as { ok?: boolean; error_code?: number; parameters?: { retry_after?: number } };
      if (response.ok && body.ok) return { ok: true };
      return { ok: false, blocked: response.status === 403, retry: Number(body.parameters?.retry_after) || 4 };
    } catch { return { ok: false, retry: 4 }; }
  }

  app.post(root + "/webhook", express.json({ limit: "32kb" }), async (req, res) => {
    if (!equal(req.get("X-Telegram-Bot-Api-Secret-Token") ?? "", cfg.secret)) { res.sendStatus(403); return; }
    const msg = req.body?.message;
    const id = msg?.chat?.id;
    if (msg?.chat?.type !== "private" || !Number.isSafeInteger(id) || id <= 0 ||
        msg.from?.id !== id || msg.from?.is_bot !== false || typeof msg.text !== "string") { res.sendStatus(200); return; }
    const m = /^\/start(?:@[a-z\d_]+)?(?: (yl_[a-f0-9]{40}))?$/i.exec(msg.text.trim());
    if (!m) { res.sendStatus(200); return; }
    const chat = String(id);
    const local = phrases[lang(msg.from?.language_code)];
    try {
      if (!m[1]) { await send(chat, local.start); res.sendStatus(200); return; }
      const nonce = digest(m[1]);
      const [row] = await db.values(sql`UPDATE tg_alert_challenges SET chat_id=${chat}
        WHERE nonce=${nonce} AND expires>${now()} AND (chat_id IS NULL OR chat_id=${chat}) RETURNING language`);
      const reply = row ? phrases[lang(row[0])].code + " " + codeFor(nonce, chat) : local.expire;
      const result = await send(chat, reply);
      res.sendStatus(result.ok || result.blocked ? 200 : 503);
    } catch { res.sendStatus(503); }
  });

  app.post(root, express.json({ limit: "2kb" }), async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (req.get("Origin") !== cfg.origin) { res.sendStatus(403); return; }
    try {
      const actor = await authenticate(req);
      if (actor == null) { res.sendStatus(401); return; }
      switch (req.body?.op) {
        case "status": {
          const rows = await db.values(sql`SELECT 1 FROM tg_alert_bindings WHERE account_id=${actor}`);
          res.json({ enabled: rows.length > 0 }); return;
        }
        case "start": {
          const [existing] = await db.values(sql`SELECT 1 FROM tg_alert_bindings WHERE account_id=${actor}`);
          if (existing) { res.status(409).json({ error: "already_enabled" }); return; }
          const key = "yl_" + randomBytes(20).toString("hex");
          await db.run(sql`INSERT INTO tg_alert_challenges(account_id,nonce,expires,language)
            VALUES(${actor},${digest(key)},${now() + 300},${lang(req.body?.language)})
            ON CONFLICT(account_id) DO UPDATE SET nonce=excluded.nonce, expires=excluded.expires, language=excluded.language, chat_id=NULL, attempts=0`);
          res.json({ url: "https://t.me/" + cfg.bot + "?start=" + key }); return;
        }
        case "confirm": {
          const code = req.body?.code;
          if (typeof code !== "string" || !/^[A-Fa-f0-9]{8}$/.test(code)) { res.status(400).json({ error: "invalid_code" }); return; }
          const [row] = await db.values(sql`UPDATE tg_alert_challenges SET attempts=attempts+1
            WHERE account_id=${actor} AND expires>${now()} AND chat_id IS NOT NULL AND attempts<5 RETURNING nonce,chat_id,language`);
          const nonce = String(row?.[0] ?? "");
          const chat = String(row?.[1] ?? "");
          if (!row || !equal(code.toUpperCase(), codeFor(nonce, chat))) { res.status(400).json({ error: "invalid_code" }); return; }
          const language = lang(row[2]);
          const [bound] = await db.values(sql`INSERT INTO tg_alert_bindings(account_id,chat_id,language)
            SELECT account_id,chat_id,language FROM tg_alert_challenges
            WHERE account_id=${actor} AND nonce=${nonce} AND chat_id=${chat} AND expires>${now()}
            ON CONFLICT DO NOTHING RETURNING account_id`);
          if (!bound) { res.status(409).json({ error: "already_linked" }); return; }
          await db.run(sql`DELETE FROM tg_alert_challenges WHERE account_id=${actor} AND nonce=${nonce}`);
          void send(chat, phrases[language].enabled, phrases[language].open);
          res.json({ enabled: true }); return;
        }
        case "disable": {
          await db.run(sql`DELETE FROM tg_alert_challenges WHERE account_id=${actor}`);
          await db.run(sql`DELETE FROM tg_alert_bindings WHERE account_id=${actor}`);
          res.json({ enabled: false }); return;
        }
        default: res.sendStatus(400);
      }
    } catch { res.sendStatus(503); }
  });

  let running = false;
  async function tick() {
    if (running) return;
    running = true;
    try {
      await db.run(sql`DELETE FROM tg_alert_outbox WHERE expires<=${now()}`);
      await db.run(sql`DELETE FROM tg_alert_challenges WHERE expires<=${now()}`);
      const rows = await db.values(sql`SELECT id,account_id,kind,entity,attempts FROM tg_alert_outbox
        WHERE run_after<=${now()} ORDER BY CASE WHEN kind IN ('voice','video') THEN 0 ELSE 1 END,id LIMIT 10`);
      // Run different recipients concurrently, but never flood one account with a batch.
      const seen = new Set<number>();
      await Promise.all(rows.map(async row => {
        const id = row[0], account = row[1], kind = row[2], entity = row[3], attempts = row[4];
        const key = Number(account);
        if (seen.has(key) || !isKind(kind)) return;
        seen.add(key);
        const drop = () => db.run(sql`DELETE FROM tg_alert_outbox WHERE id=${Number(id)}`);
        if (kind === "voice" || kind === "video") {
          const [ring] = await db.values(sql`SELECT 1 FROM call_signals WHERE id=${Number(entity)} AND callee_account_id=${key}
            AND status='ringing' AND created_at>${Date.now() - 35000}`);
          if (!ring) { await drop(); return; }
        }
        if (kind === "friend") {
          const [pending] = await db.values(sql`SELECT 1 FROM friend_requests WHERE id=${Number(entity)}
            AND ${sql.raw(friend.recipient)}=${key} AND status='pending'`);
          if (!pending) { await drop(); return; }
        }
        const [binding] = await db.values(sql`SELECT chat_id,language FROM tg_alert_bindings b JOIN accounts a ON a.id=b.account_id WHERE b.account_id=${key}`);
        if (!binding) { await drop(); return; }
        const copy = phrases[lang(binding[1])];
        const result = await send(String(binding[0]), copy[kind], kind === "voice" || kind === "video" ? copy.answer : copy.open, kind === "voice" || kind === "video");
        if (result.blocked) await db.run(sql`DELETE FROM tg_alert_bindings WHERE account_id=${key} AND chat_id=${String(binding[0])}`);
        if (result.ok || result.blocked || Number(attempts) >= 3) await drop();
        else await db.run(sql`UPDATE tg_alert_outbox SET attempts=attempts+1, run_after=${now() + Math.min(3600, result.retry ?? 4)} WHERE id=${Number(id)}`);
      }));
    } finally { running = false; }
  }
  const timer = options.auto === false ? undefined : setInterval(() => void tick().catch(() => console.warn("[TelegramAlerts] queue check failed")), 1200).unref();
  return { tick, stop: () => clearInterval(timer) };
}
function now() { return Math.floor(Date.now() / 1000); }
