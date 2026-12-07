/* Defensive regression using a temporary pre-upgrade SQLite and two fixture accounts.
   Run from any directory after `npm run build --prefix server`.
   No external provider requests or production credentials are used. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, createHmac, pbkdf2Sync } from "node:crypto";
import { mkdtemp, readFile, writeFile, mkdir, copyFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@libsql/client";
import { sql } from "drizzle-orm";
import { openDb, runMigrations } from "../dist/db.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const tmp = await mkdtemp(join(tmpdir(), "yueliao-account-smoke-"));
const path = join(tmp, "test.db");
const older = join(tmp, "migrations");
const password = "local fixture password";
const salt = "local fixture salt";
const hash = `pbkdf2:1000:${salt}:${pbkdf2Sync(password, salt, 1000, 32, "sha256").toString("hex")}`;
const portProbe = createServer();
await new Promise((r, reject) => portProbe.listen(0, "127.0.0.1", r).once("error", reject));
const port = portProbe.address().port;
await new Promise((r, reject) => portProbe.close((e) => e ? reject(e) : r()));
const url = `http://127.0.0.1:${port}`;
const db = createClient({ url: `file:${path}` });
let child;
let output = "";
let checks = 0;
function check(ok, label) { assert.ok(ok, label); checks++; console.log("PASS", label); }

try {
  await mkdir(join(older, "meta"), { recursive: true });
  const full = JSON.parse(await readFile(join(root, "drizzle/meta/_journal.json"), "utf8"));
  const entries = full.entries.filter((e) => e.idx <= 15);
  await writeFile(join(older, "meta/_journal.json"), JSON.stringify({ ...full, entries }));
  await Promise.all(entries.map(({ tag }) => copyFile(join(root, "drizzle", tag + ".sql"), join(older, tag + ".sql"))));
  await runMigrations(await openDb(path), older);
  // openDb must arm every connection it returns: WAL (readers
  // never block the writer), a 5s busy timeout (a concurrent
  // write waits instead of failing at once with SQLITE_BUSY) and
  // foreign keys (so cascades actually fire). journal_mode is a
  // file property, so the live file below also proves the server's
  // own openDb set it.
  const scratch = await openDb(join(tmp, "pragma.sqlite"));
  const [{ foreign_keys: fk }] = await scratch.values(sql`PRAGMA foreign_keys`);
  const [{ timeout: busy }] = await scratch.values(sql`PRAGMA busy_timeout`);
  const [{ journal_mode: journal }] = await scratch.values(sql`PRAGMA journal_mode`);
  check(fk === 1 && busy === 5000 && journal === "wal", "openDb enables foreign_keys, busy_timeout=5000 and WAL");
  const [liveJournal] = (await db.execute("PRAGMA journal_mode")).rows;
  check(liveJournal.journal_mode === "wal", "live database file runs in WAL mode");
  const now = Date.now();
  await db.batch([
    { sql: "insert into accounts (email,password_hash,yueliao_id,created_at) values (?,?,?,?)", args: ["alpha@example.test", hash, "123456789", now] },
    { sql: "insert into accounts (email,password_hash,yueliao_id,created_at) values (?,?,?,?)", args: ["beta@example.test", hash, "223456789", now] },
    { sql: "insert into settings (key,value) values (?,?),(?,?),(?,?)", args: ["profile_name", "Legacy profile", "session_account_id", "1", "logged_out", "0"] },
    { sql: "insert into contacts (name,phone,note,created_at) values (?,?,?,?)", args: ["Legacy contact", "", "", now] },
  ]);
  child = spawn(process.execPath, [join(root, "server/dist/host.js")], {
    cwd: tmp,
    env: {
      PORT: String(port), HOST: "127.0.0.1", NODE_ENV: "test", DB_PATH: path,
      YUELIAO_PUBLIC_ORIGIN: url, RESEND_API_KEY: "", DEEPGRAM_API_KEY: "",
      GROQ_API_KEY: "", ZHIPU_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "",
      GOOGLE_GENERATIVE_AI_API_KEY: "", LIVEKIT_WS_URL: "", LIVEKIT_API_KEY: "",
      LIVEKIT_API_SECRET: "", TELEGRAM_CLIENT_ID: "", TELEGRAM_CLIENT_SECRET: "",
      TELEGRAM_BOT_TOKEN: "123456:SMOKE-TOKEN",
      // Behind Cloudflare Tunnel the launcher sets 1: the server
      // then trusts CF-Connecting-IP for rate limiting instead of
      // the tunnel peer (127.0.0.1).
      TRUST_PROXY_HOPS: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (data) => output += data);
  child.stderr.on("data", (data) => output += data);
  const ready = Date.now() + 12000;
  for (;;) {
    let ok = false;
    try { ok = (await fetch(url + "/api/health", { signal: AbortSignal.timeout(500) })).ok; } catch {}
    if (ok) break;
    if (child.exitCode !== null || Date.now() > ready) throw new Error(output || "test host did not start");
    await new Promise((r) => setTimeout(r, 100));
  }
  const browser = () => {
    let cookie;
    const call = async (action, args = {}) => {
      const headers = { "Content-Type": "application/json", Origin: url, ...(cookie ? { Cookie: cookie } : {}) };
      const res = await fetch(url + "/actions", { method: "POST", headers, body: JSON.stringify({ action, args }) });
      const setCookie = res.headers.get("set-cookie");
      if (setCookie) cookie = setCookie.split(";")[0];
      const payload = await res.json();
      if (!res.ok || payload.error) throw new Error(payload.error || String(res.status));
      return { ...payload.data, setCookie };
    };
    // Raw calls (status + body) for the rate-limit checks, where a
    // 429 is the expected outcome rather than a thrown error.
    call.raw = async (action, args = {}, extraHeaders = {}) => {
      const headers = { "Content-Type": "application/json", Origin: url, ...(cookie ? { Cookie: cookie } : {}), ...extraHeaders };
      const res = await fetch(url + "/actions", { method: "POST", headers, body: JSON.stringify({ action, args }) });
      const setCookie = res.headers.get("set-cookie");
      if (setCookie) cookie = setCookie.split(";")[0];
      return { status: res.status, body: await res.json() };
    };
    call.cookie = () => cookie;
    return call;
  };
  const anon = browser(), a = browser(), b = browser();
  check((await anon("getSettings")).settings.logged_out, "old global login is not inherited");
  await assert.rejects(anon("listContacts"));
  await assert.rejects(anon("clearAllData"));
  check(true, "private lists require sign-in");
  const al = await a("loginWithPassword", { email: "alpha@example.test", password });
  const bl = await b("loginWithPassword", { email: "beta@example.test", password });
  check(al.setCookie.includes("HttpOnly") && al.setCookie.includes("SameSite=Lax") &&
    al.session_token === "", "browser receives HttpOnly session cookie, not JSON credential");
  check(al.setCookie.split(";")[0] !== bl.setCookie.split(";")[0], "sessions use separate cookie tokens");
  check(al.settings.account_id !== bl.settings.account_id, "verified accounts retain distinct YueLiao IDs");
  /* Mini App login must issue the same HttpOnly session cookie as
     the other logins — the browser carries identity by cookie
     only, so a login that returns a token without setting the
     cookie leaves the user signed out on the next request. */
  const tgAuthDate = String(Math.floor(Date.now() / 1000));
  const tgUser = JSON.stringify({ id: 555666777, first_name: "Smoke", username: "smoke_tg" });
  const tgPairs = [
    `auth_date=${tgAuthDate}`,
    "query_id=smoke-query",
    `user=${tgUser}`,
  ].sort().join("\n");
  const tgSecret = createHmac("sha256", "WebAppData").update("123456:SMOKE-TOKEN").digest();
  const tgInitData = new URLSearchParams({
    query_id: "smoke-query", user: tgUser, auth_date: tgAuthDate,
    hash: createHmac("sha256", tgSecret).update(tgPairs).digest("hex"),
  }).toString();
  const tg = await browser()("loginWithTelegramMiniApp", { init_data: tgInitData });
  check(tg.setCookie.includes("HttpOnly") && tg.setCookie.includes("SameSite=Lax") && tg.setCookie.length > 40, "mini app login issues a session cookie");
  check(tg.settings.account_provider === "telegram" && tg.settings.account_id.length === 9, "mini app login creates a telegram account");
  const sa = (await a("updateSettings", { profile_name: "Alpha", signature: "alpha signature" })).settings;
  const sb = (await b("updateSettings", { profile_name: "Beta", region: "beta region" })).settings;
  check(sa.profile_name === "Alpha" && sb.profile_name === "Beta" &&
    (await a("getSettings")).settings.signature === "alpha signature" &&
    (await b("getSettings")).settings.signature === "", "profiles and updates remain account-specific");
  check((await a("listContacts")).contacts.length === 0 && (await b("listContacts")).contacts.length === 0, "legacy contacts neither reassigned nor exposed");
  // addFriendById is retired: friendship now needs the other
  // side's consent (sendFriendRequest + accept). The retired
  // action answers 404 "操作不存在" instead of adding anyone.
  await assert.rejects(a("addFriendById", { yueliao_id: sb.account_id, name: "Beta" }), /操作不存在/);
  const sent = await a("sendFriendRequest", { yueliao_id: sb.account_id, name: "Beta" });
  check(sent.status === "sent", "friend request sent by ID");
  const inboxB = await b("listFriendRequests");
  check(inboxB.pending_count === 1 && inboxB.incoming[0].yueliao_id === sa.account_id, "recipient sees the pending request");
  const accepted = await b("respondFriendRequest", { id: inboxB.incoming[0].id, decision: "accepted" });
  check(accepted.status === "accepted", "recipient accepts the friend request");
  check((await a("listContacts")).contacts[0].yueliao_id === sb.account_id &&
    (await b("listContacts")).contacts[0].yueliao_id === sa.account_id, "verified friend has distinct reciprocal contacts");
  check((await a("sendFriendRequest", { yueliao_id: sb.account_id, name: "Beta" })).status === "already_friends", "repeat request after acceptance reports already friends");
  const c = (await a("listContacts")).contacts[0];
  const { id } = await a("getOrCreateConversation", { contact_id: c.id });
  const payload = { conversation_id: id, sender: "me", text: "你好", source_lang: "zh", client_message_id: "fixture-msg" };
  const out = await a("sendMessage", payload);
  const retry = await a("sendMessage", payload);
  check(out.delivered && out.message.id === retry.message.id && out.message.translation === "", "original saved and delivery idempotent without waiting for translation");
  const recipient = (await b("listConversations")).conversations;
  check(recipient.length === 1 && recipient[0].last_original === "你好" && recipient[0].message_count === 1,
    "verified friend sees one delivered original and an accurate conversation preview");
  const inbox = await b("listMessages", { conversation_id: recipient[0].id, limit: 1 });
  check(inbox.messages.length === 1 && inbox.messages[0].sender === "them" && inbox.next_before_id === null,
    "recipient sees properly attributed independent copy");
  const view = { conversation_id: recipient[0].id, through_id: inbox.messages[0].id };
  await b("markConversationRead", view);
  check((await a("listMessages", { conversation_id: id })).messages[0].read_at === undefined,
    "read receipts are off by default");
  await b("updateSettings", { read_receipts: true });
  await b("markConversationRead", view);
  const readAt = (await a("listMessages", { conversation_id: id })).messages[0].read_at;
  await b("markConversationRead", view);
  check(Boolean(readAt) && (await a("listMessages", { conversation_id: id })).messages[0].read_at === readAt,
    "opt-in recipient sends one truthful, idempotent read receipt");
  await assert.rejects(b("listMessages", { conversation_id: id }));
  await assert.rejects(a("sendMessage", { ...payload, sender: "them" }));
  await assert.rejects(a("updateSettings", { livekit_api_key: "test-nonsecret" }));
  check(true, "private conversations, send identity and server configuration enforce ownership");
  await assert.rejects(a("translateText", { text: "谢谢", from: "zh", to: "vi" }), /没有可用的翻译通道/);
  check((await a("listTranslations")).translations.length === 0 &&
    (await b("listTranslations")).translations.length === 0, "no translation recorded when no channel is available");
  await a("logCall", { contact_id: c.id, contact_name: "Beta", kind: "voice", direction: "out", duration_sec: 2 });
  check((await a("listCalls")).calls.length === 1 && (await b("listCalls")).calls.length === 0, "call logs are private");
  // Orphan rows for the deletion-list checks: a pending request
  // naming B, a ringing signal naming B, and a caption B authored.
  // They are seeded twice — once before clearAllData, once before
  // deleteAccount — so both deletion paths must clean all three.
  const accountId = async (email) => (await db.execute({ sql: "select id from accounts where email=?", args: [email] })).rows[0]?.id;
  const seedOrphans = async (tag) => {
    const aId = await accountId("alpha@example.test");
    const bId = await accountId("beta@example.test");
    const stamp = Date.now();
    await db.batch([
      { sql: "insert into friend_requests (sender_account_id, recipient_account_id, recipient_alias, status, created_at, updated_at) values (?,?,?,?,?,?)",
        args: [aId, bId, "Beta", "pending", stamp, stamp] },
      { sql: "insert into call_signals (contact_name, from_account_id, callee_account_id, kind, status, created_at, updated_at) values (?,?,?,?,?,?,?)",
        args: ["Beta", aId, bId, "voice", "ringing", stamp, stamp] },
      { sql: "insert into call_captions (room, uid, seq, author_account_id, who, speaker_name, original, translation, from_lang, at_sec, created_at) values (?,?,?,?,?,?,?,?,?,?,?)",
        args: ["yueliao-signal-9", `orphan-${tag}`, 1, bId, "them", "Beta", "xin chào", "你好", "vi", 0, stamp] },
    ]);
    return bId;
  };
  const countOrphans = async (bId) => {
    const pick = async (text) => (await db.execute({ sql: text, args: [bId, bId] })).rows[0]?.n;
    return {
      requests: await pick("select count(*) as n from friend_requests where sender_account_id=? or recipient_account_id=?"),
      signals: await pick("select count(*) as n from call_signals where from_account_id=? or callee_account_id=?"),
      captions: await pick("select count(*) as n from call_captions where author_account_id=? or author_account_id=?"),
      contacts: await pick("select count(*) as n from contacts where owner_account_id=? or owner_account_id=?"),
    };
  };
  const betaId = await seedOrphans("clear");
  await b("clearAllData");
  const afterClear = await countOrphans(betaId);
  check(afterClear.requests === 0 && afterClear.signals === 0 && afterClear.captions === 0 && afterClear.contacts === 0,
    "clearAllData removes friend requests, call signals, captions and contacts of the clearing account");
  check((await a("listFriendRequests")).outgoing.length === 0, "clearing the second account leaves no request in the first account's outbox");
  check((await a("listMessages", { conversation_id: id })).messages.length === 1, "clearing the second account preserves first account records");
  await a("updateSettings", { logged_out: true });
  check((await a("getSettings")).settings.logged_out && (await b("getSettings")).settings.profile_name === "Beta", "first browser logout does not affect second browser");
  await a("loginWithPassword", { email: "alpha@example.test", password });
  check((await a("getSettings")).settings.profile_name === "Alpha", "account profile survives browser logout and re-login");
  await seedOrphans("delete");
  await b("deleteAccount");
  const afterDelete = await countOrphans(betaId);
  check(afterDelete.requests === 0 && afterDelete.signals === 0 && afterDelete.captions === 0 && afterDelete.contacts === 0,
    "deleteAccount removes friend requests, call signals, captions and contacts of the deleted account");
  check((await a("listFriendRequests")).outgoing.length === 0 && (await a("listFriendRequests")).pending_count === 0,
    "deleting the second account leaves no request in the first account's inbox");
  check((await b("getSettings")).settings.logged_out &&
    (await a("getSettings")).settings.profile_name === "Alpha" &&
    (await a("listMessages", { conversation_id: id })).messages.length === 1, "account deletion does not clear another account's records");
  const stale = browser();
  await stale("loginWithPassword", { email: "alpha@example.test", password });
  await db.execute({ sql: "update account_sessions set created_at=? where account_id = (select id from accounts where email=?)",
    args: [Date.now() - 31 * 24 * 60 * 60 * 1000, "alpha@example.test"] });
  check((await stale("getSettings")).settings.logged_out, "expired browser token does not authenticate");
  const otp = "071042", otpSalt = "fixture-otp-salt";
  const otpHash = createHash("sha256").update(`${otpSalt}:${otp}`).digest("hex");
  await db.execute({
    sql: "insert into email_codes (email,purpose,code_hash,salt,expires_at,created_at) values (?,?,?,?,?,?)",
    args: ["alpha@example.test", "login", otpHash, otpSalt, Date.now() + 60_000, Date.now()],
  });
  const uses = await Promise.allSettled([browser()("loginWithCode", { email: "alpha@example.test", code: otp }),
    browser()("loginWithCode", { email: "alpha@example.test", code: otp })]);
  check(uses.filter((r) => r.status === "fulfilled").length === 1, "one fixture verification code opens at most one session");
  // The stale-session check above aged every alpha session, so
  // re-login A first: the change-purpose code and the hammer below
  // need a live session for this account.
  await a("loginWithPassword", { email: "alpha@example.test", password });
  // sendEmailCode: the three purposes must be indistinguishable.
  // Mail is unconfigured here, so all three answer the same
  // unconfigured shape — no "already registered / not registered"
  // error may leak. A dedicated probe IP keeps these calls out of
  // the hourly budget below.
  const probeIp = { "CF-Connecting-IP": "203.0.113.10" };
  const regCode = await a.raw("sendEmailCode", { email: "alpha@example.test", purpose: "register" }, probeIp);
  const loginCode = await a.raw("sendEmailCode", { email: "ghost@example.test", purpose: "login" }, probeIp);
  const changeCode = await a.raw("sendEmailCode", { email: "alpha@example.test", purpose: "change" }, probeIp);
  check(regCode.status === 200 && loginCode.status === 200 && changeCode.status === 200 &&
    regCode.body.data.sent === false && regCode.body.data.mail_configured === false &&
    JSON.stringify(loginCode.body) === JSON.stringify(regCode.body) &&
    JSON.stringify(changeCode.body) === JSON.stringify(regCode.body),
    "sendEmailCode answers register/login/change identically without revealing account existence");
  // The metered STT / assistant actions require a session:
  // anonymous callers get 401, never a free transcription or
  // answer. (translateFast / translateText stay login-free by
  // design — a live call's captions must survive an expired
  // session — so they are NOT in this list; see below.)
  const anon2 = browser();
  for (const [action, args] of [
    ["transcribeSpeech", { audio_base64: "AAAA", language: "zh", purpose: "call" }],
    ["askAssistant", { message: "你好" }],
    ["askCallAssistant", { question: "发生了什么", captions: [] }],
  ]) {
    const res = await anon2.raw(action, args);
    check(res.status === 401 && res.body.error === "请先登录", `${action} without a session is 401`);
  }
  // ...while anonymous translation still reaches the router
  // (no channel here, so an honest 503, not a 401).
  const anonTranslate = await anon2.raw("translateFast", { text: "谢谢", from: "zh", to: "vi", record: false });
  check(anonTranslate.status === 503 && anonTranslate.body.error === "没有可用的翻译通道",
    "translateFast without a session still reaches the router");
  // sendEmailCode per-IP hourly brake: 10 per hour from one IP,
  // the 11th is 429. (Mail stays unconfigured, so these are cheap
  // 200s that still count toward the bucket.)
  const spamIp = { "CF-Connecting-IP": "203.0.113.11" };
  const spam = [];
  for (let i = 0; i < 11; i++) {
    spam.push(await a.raw("sendEmailCode", { email: `spam-${i}@example.test`, purpose: "register" }, spamIp));
  }
  check(spam.slice(0, 10).every((r) => r.status === 200) && spam[10].status === 429 &&
    spam[10].body.code === "RATE_LIMITED", "sendEmailCode allows 10 per IP per hour, then 429");
  // Rate-limit isolation: A hammers translateFast (provider class)
  // from one client IP until the per-account bucket is exhausted;
  // the tail calls are 429, the server log names the real client
  // IP (not 127.0.0.1), and another account can still log in and
  // translate from its own IP.
  const hammerIp = { "CF-Connecting-IP": "203.0.113.1" };
  const hammered = [];
  for (let i = 0; i < 181; i++) {
    hammered.push(await a.raw("translateFast", { text: "谢谢", from: "zh", to: "vi", record: false }, hammerIp));
  }
  check(hammered.slice(0, 170).every((r) => r.status === 503) &&
    hammered.filter((r) => r.status === 429).length >= 1 && hammered[180].status === 429 &&
    hammered[180].body.code === "RATE_LIMITED",
    "one account hammering translateFast is 429'd after the per-account budget");
  check(output.includes("203.0.113.1") && output.includes("rate_limited"), "rate-limit log names the real client IP");
  const tg2 = browser();
  const tgLogin = await tg2.raw("loginWithTelegramMiniApp", { init_data: tgInitData }, { "CF-Connecting-IP": "203.0.113.2" });
  check(tgLogin.status === 200, "another account can still log in after one account's provider abuse");
  const tgTranslate = await tg2.raw("translateFast", { text: "谢谢", from: "zh", to: "vi", record: false }, { "CF-Connecting-IP": "203.0.113.2" });
  check(tgTranslate.status === 503 && tgTranslate.body.error === "没有可用的翻译通道",
    "another account on its own IP still reaches the translation handler after the abuse");
  // Daily per-account caps surface as 429 with a specific message
  // (not the generic 500): seed a full day of usage for the
  // Telegram account, then translate / transcribe → 429. This also
  // proves the whitelisted-error path end to end.
  const tgId = (await db.execute({ sql: "select id from accounts where telegram_id=?", args: ["555666777"] })).rows[0]?.id;
  await db.execute({ sql: "insert into translation_usage (owner_account_id, channel, chars, created_at) values (?,?,?,?)", args: [tgId, "gemini", 50000, Date.now()] });
  const capped = await tg2.raw("translateFast", { text: "谢谢", from: "zh", to: "vi", record: false }, { "CF-Connecting-IP": "203.0.113.2" });
  check(capped.status === 429 && capped.body.error === "今日翻译用量已达上限，请明天再试", "daily translation cap is 429 with a specific message");
  await db.execute({ sql: "insert into stt_usage (owner_account_id, provider, purpose, lang, audio_seconds, created_at) values (?,?,?,?,?,?)", args: [tgId, "deepgram", "call", "zh", 1800, Date.now()] });
  const cappedStt = await tg2.raw("transcribeSpeech", { audio_base64: "AAAA", language: "zh", purpose: "call" }, { "CF-Connecting-IP": "203.0.113.2" });
  check(cappedStt.status === 429 && cappedStt.body.error === "今日语音识别用量已达上限，请明天再试", "daily STT cap is 429 with a specific message");
  const legacyProfile = await db.execute("select value from settings where key='profile_name'");
  const legacyContact = await db.execute("select name,owner_account_id from contacts where name='Legacy contact'");
  check(legacyProfile.rows[0]?.value === "Legacy profile" && legacyContact.rows[0]?.owner_account_id === null, "legacy records preserved without assigning an owner");
  console.log(`Account isolation smoke: ${checks}/${checks} checks passed`);
} finally {
  if (child && child.exitCode === null) {
    const stopped = new Promise((r) => child.once("exit", r));
    child.kill();
    await stopped;
  }
  db.close();
  await rm(tmp, { recursive: true, force: true });
}
