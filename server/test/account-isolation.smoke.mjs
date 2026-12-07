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
  await runMigrations(openDb(path), older);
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
    return async (action, args = {}) => {
      const headers = { "Content-Type": "application/json", Origin: url, ...(cookie ? { Cookie: cookie } : {}) };
      const res = await fetch(url + "/actions", { method: "POST", headers, body: JSON.stringify({ action, args }) });
      const setCookie = res.headers.get("set-cookie");
      if (setCookie) cookie = setCookie.split(";")[0];
      const payload = await res.json();
      if (!res.ok || payload.error) throw new Error(payload.error || String(res.status));
      return { ...payload.data, setCookie };
    };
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
  const c = await a("addFriendById", { yueliao_id: sb.account_id, name: "Beta" });
  check((await a("listContacts")).contacts[0].yueliao_id === sb.account_id &&
    (await b("listContacts")).contacts[0].yueliao_id === sa.account_id, "verified friend has distinct reciprocal contacts");
  check((await a("addFriendById", { yueliao_id: sb.account_id, name: "Beta" })).already_friend, "repeat add returns existing contact");
  const { id } = await a("getOrCreateConversation", { contact_id: c.contact.id });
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
  await a("logCall", { contact_id: c.contact.id, contact_name: "Beta", kind: "voice", direction: "out", duration_sec: 2 });
  check((await a("listCalls")).calls.length === 1 && (await b("listCalls")).calls.length === 0, "call logs are private");
  await b("clearAllData");
  check((await a("listMessages", { conversation_id: id })).messages.length === 1, "clearing the second account preserves first account records");
  await a("updateSettings", { logged_out: true });
  check((await a("getSettings")).settings.logged_out && (await b("getSettings")).settings.profile_name === "Beta", "first browser logout does not affect second browser");
  await a("loginWithPassword", { email: "alpha@example.test", password });
  check((await a("getSettings")).settings.profile_name === "Alpha", "account profile survives browser logout and re-login");
  await b("deleteAccount");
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
