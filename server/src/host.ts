import { MT3_ERRORS, mt3Url } from "./mt3.js";
import { OPENROUTER_ERRORS, openRouterKey } from "./openrouter.js";
import { geminiKey } from "./gemini.js";
// Standalone YueLiao server (Node + Express host for the ported actions).
//
// RPC contract (fixed, mirrors the Hatch artifact): POST /actions with
// JSON { action, args, actionCallId } returns { data } on success or
// { error } on failure. Error bodies never carry stack traces or key
// values. GET /api/health returns { ok: true }.
//
// Boot: load .env, open the SQLite DB, run drizzle migrations, then
// listen. The client (client/dist) is served statically when built;
// otherwise a plain message says so.

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import express, {
  type NextFunction,
  type CookieOptions,
  type Request,
  type Response,
} from "express";
import { Actions, resolveSessionAccount } from "./actions.js";
import { mountTelegramAlerts, readAlertConfig } from "./telegram-alerts.js";
import { openDb, runMigrations, type Db } from "./db.js";
import { createInferenceClient } from "./inference.js";
import { privilegedHandlers } from "./privileged.js";
import {
  createPrivilegedExecutor,
  type AgentClient,
  type BlobClient,
  type Ctx,
  type PrivilegedContract,
  type PrivilegedTransport,
  type SpaceDbAccessor,
} from "./sdk.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
// Compiled host lives in server/dist; source root is server/.
const serverDir = resolve(__dirname, "..");
const repoRoot = resolve(serverDir, "..");

// .env: repo root first (the documented location), then server/.env,
// then the working directory. dotenv never overrides a variable that
// is already set, so an explicitly exported value always wins.
dotenv.config({ path: resolve(repoRoot, ".env") });
dotenv.config({ path: resolve(serverDir, ".env") });
dotenv.config();

const DB_PATH =
  process.env.DB_PATH?.trim() || resolve(serverDir, "data", "yueliao.db");
const PORT_RAW = Number.parseInt(process.env.PORT ?? "3001", 10);
const PORT = Number.isInteger(PORT_RAW) && PORT_RAW > 0 && PORT_RAW <= 65535 ? PORT_RAW : 3001;

const HOST = process.env.HOST?.trim() || "0.0.0.0";
const BUILD = process.env.APP_BUILD?.trim().slice(0, 80) || "v18-audit";
const PRODUCTION = process.env.NODE_ENV === "production";
const APP_ORIGIN = process.env.APP_ORIGIN?.trim();
const TRUST_PROXY_HOPS = Number(process.env.TRUST_PROXY_HOPS || 0);
const SESSION_COOKIE = "yl_session";
const SESSION_RE = /^[a-f0-9]{64}$/;
const SESSION_AGE_MS = 30 * 24 * 60 * 60 * 1000;

const sessionIssuers = new Set([
  "registerAccount", "loginWithPassword", "loginWithCode", "loginWithTelegram", "loginWithTelegramMiniApp", "changeAccountEmail",
]);

/** For the old UI error mapper, expose only deliberately public messages;
 * never send exception text from SQLite, external providers or log payloads. */
const publicActions = new Map<string, [number, string]>([
  ...[
    "请先获取验证码", "验证码已过期，请重新获取", "验证码错误次数过多，请重新获取",
    "验证码不正确", "邮箱格式不正确", "该邮箱已注册，请直接登录",
    "该邮箱尚未注册，请先注册", "新邮箱与当前邮箱相同", "该邮箱已被其他账号注册",
    "当前账号通过 Telegram 登录，没有绑定邮箱",
    "邮箱是登录账号，请在「账号安全」里通过验证码修改",
    "越聊 ID 格式不对：应为 9 位数字", "这是你自己的 ID", "这是你自己的 ID，请输入对方的 ID",
    "Telegram 授权已失效，请重新登录", "Telegram 登录已过期，请重新登录",
    "Telegram 登录校验失败，请重新登录", "Telegram 登录凭证无效，请重新登录",
  ].map((message): [string, [number, string]] => [message, [400, "BAD_REQUEST"]]),
  ...[
    "账号不存在", "请先登录", "请先登录越聊账号，再用 ID 添加好友",
    "邮箱或密码不正确", "当前密码不正确", "登录已失效，请重新登录",
  ].map((message): [string, [number, string]] => [message, [401, "AUTH_REQUIRED"]]),
  ...[
    "消息不存在", "会话不存在", "联系人不存在", "通话不存在", "好友申请不存在",
    "该越聊 ID 不存在，请确认后重试",
  ].map((message): [string, [number, string]] => [message, [404, "NOT_FOUND"]]),
  ...[
    "添加失败，请稍后重试", "验证码发送失败，请稍后重试",
    "Telegram 登录失败，请稍后重试", "Telegram 登录失败，请检查网络后重试",
    "翻译失败，请稍后重试", "没有可用的翻译通道", "越聊 ID 生成失败，请稍后重试",
  ].map((message): [string, [number, string]] => [message, [503, "UNAVAILABLE"]]),
  ["Telegram 登录未配置：服务器缺少机器人凭据", [503, "UNAVAILABLE"]],
  ["请刷新网页后发送好友申请", [409, "FRIEND_REQUEST_REQUIRED"]],
  ["Telegram 小程序登录暂未开通", [503, "UNAVAILABLE"]],
  ["Telegram 小程序授权已过期或无效，请关闭后重新打开", [401, "AUTH_REQUIRED"]],
  ["请先在 Safari 或电脑网页用 Telegram 登录一次原账号", [401, "AUTH_REQUIRED"]],
  ["请先退出当前越聊账号，再使用 Telegram 登录", [409, "BAD_REQUEST"]],
  // Gemini's own static errors (gemini.ts): without these the
  // client cannot tell auth / quota / timeout apart — everything
  // collapsed to the generic 500. The dynamic "Gemini 返回 NNN"
  // form is handled by the regex branch in actionFailure.
  ...[
    "Gemini 鉴权失败（401）", "Gemini 鉴权失败（403）",
  ].map((message): [string, [number, string]] => [message, [401, "AUTH_REQUIRED"]]),
  ...[
    "Gemini 限流或额度已用尽（429）",
    "今日翻译用量已达上限，请明天再试",
    "今日语音识别用量已达上限，请明天再试",
    "今日 AI 助手用量已达上限，请明天再试",
  ].map((message): [string, [number, string]] => [message, [429, "RATE_LIMITED"]]),
  ...[
    "Gemini 请求超时", "Gemini 连接失败", "Gemini 返回空内容",
    "找不到配置的 Gemini 模型（404）", "Gemini 返回格式无效", "Gemini 未配置",
    "没有获得可用译文，请重试",
    "当前无法向此联系人投递，请重新确认好友关系", "消息保存失败，请重试",
  ].map((message): [string, [number, string]] => [message, [503, "UNAVAILABLE"]]),
  ["重试编号冲突，请重新发送", [409, "CONFLICT"]],
  ["不能代替对方发送消息", [400, "BAD_REQUEST"]],
  ...[...Object.values(OPENROUTER_ERRORS), ...Object.values(MT3_ERRORS)]
    .filter(message => message !== OPENROUTER_ERRORS.rate)
    .map((message): [string, [number, string]] => [message, [503, "UNAVAILABLE"]]),
  [OPENROUTER_ERRORS.rate, [429, "RATE_LIMITED"]],
]);

function actionFailure(error: unknown, reqId: string, action: string) {
  const message = error instanceof Error ? error.message : "";
  // No untrusted text in this response; the only dynamic portion is a short, bounded integer.
  if (/^验证码发送太频繁，请\s*\d{1,4}\s*秒后再试$/.test(message)) {
    return { status: 429, body: { error: message, code: "RATE_LIMITED", requestId: reqId } };
  }
  // Gemini's dynamic status form ("Gemini 返回 500"): the status
  // number is bounded to three digits, nothing else leaks.
  if (/^Gemini 返回 \d{3}$/.test(message)) {
    return { status: 503, body: { error: message, code: "UNAVAILABLE", requestId: reqId } };
  }
  const allowed = publicActions.get(message);
  if (allowed) {
    return { status: allowed[0], body: { error: message, code: allowed[1], requestId: reqId } };
  }
  console.warn(JSON.stringify({ event: "rpc_failed", requestId: reqId, action }));
  return {
    status: 500,
    body: { error: "操作失败，请稍后重试", code: "ACTION_FAILED", requestId: reqId },
  };
}

function sessionToken(req: Request): string | undefined {
  const cookies = req.headers.cookie?.split(";") ?? [];
  for (const pair of cookies) {
    const [name, token] = pair.trim().split("=", 2);
    if (name === SESSION_COOKIE && token && SESSION_RE.test(token)) return token;
  }
  return req.get("authorization")?.match(/^Bearer ([a-f0-9]{64})$/i)?.[1]?.toLowerCase();
}

function cookieOptions(req: Request): CookieOptions {
  return { httpOnly: true, sameSite: "lax", secure: PRODUCTION || req.secure, path: "/" };
}

function shouldSendBearer(req: Request) {
  return req.get("x-yueliao-token-transport") === "bearer" &&
    !req.get("origin") && !req.get("sec-fetch-site") && !req.headers.cookie;
}

type WindowLimit = { end: number; hits: number };
const limits = new Map<string, WindowLimit>();
const hourlyLimits = new Map<string, WindowLimit>();
const authActions = new Set([
  ...sessionIssuers, "sendEmailCode", "changePassword", "checkTelegramLoginReady",
]);
const providerActions = new Set([
  "transcribeSpeech", "translateFast", "translateText", "translateMessage",
  "askAssistant", "askCallAssistant", "generateCallNote", "sendMessage",
]);
let cleanupAt = 0;
let hourlyCleanupAt = 0;
function hitLimit(store: Map<string, WindowLimit>, key: string, limit: number, windowMs: number, now: number): number {
  let entry = store.get(key);
  if (!entry || entry.end <= now) {
    if (!entry && store.size >= 10_000) return 60;
    entry = { hits: 0, end: now + windowMs };
    store.set(key, entry);
  }
  entry.hits += 1;
  return entry.hits > limit ? Math.max(1, Math.ceil((entry.end - now) / 1_000)) : 0;
}
function exceeded(key: string, limit: number): number {
  const now = Date.now();
  if (now >= cleanupAt) {
    cleanupAt = now + 60_000;
    for (const [id, entry] of limits) if (entry.end <= now) limits.delete(id);
  }
  return hitLimit(limits, key, limit, 60_000, now);
}
function exceededHourly(key: string, limit: number): number {
  const now = Date.now();
  if (now >= hourlyCleanupAt) {
    hourlyCleanupAt = now + 3_600_000;
    for (const [id, entry] of hourlyLimits) if (entry.end <= now) hourlyLimits.delete(id);
  }
  return hitLimit(hourlyLimits, key, limit, 3_600_000, now);
}

/* The real client IP for rate limiting. Behind Cloudflare Tunnel
   the socket peer is always cloudflared (127.0.0.1), so req.ip
   alone puts every user in one bucket. CF-Connecting-IP (set by
   the Cloudflare edge) is the authoritative client address, then
   the first X-Forwarded-For hop, then req.ip. The proxy headers
   are only trusted when TRUST_PROXY_HOPS is set (the launcher
   sets 1 behind the tunnel); with 0 they are client-controlled
   and must be ignored, or anyone could spoof a fresh bucket. */
const IP_RE = /^(?:\d{1,3}\.){3}\d{1,3}$|^[0-9a-fA-F:]+$/;
function clientIp(req: Request): string {
  if (TRUST_PROXY_HOPS > 0) {
    const cf = req.get("cf-connecting-ip")?.split(",")[0]?.trim();
    if (cf && IP_RE.test(cf)) return cf;
    const xff = req.get("x-forwarded-for")?.split(",")[0]?.trim();
    if (xff && IP_RE.test(xff)) return xff;
  }
  return req.ip || req.socket.remoteAddress || "unknown";
}

/* Best-effort account behind a provider call, for the per-account
   rate bucket. A failure to resolve (no/expired session, DB
   hiccup) falls back to the anonymous bucket — the handler still
   enforces login, so this never grants access. */
async function providerAccountId(req: Request): Promise<number | null> {
  try {
    const account = await resolveSessionAccount(makeCtx(undefined, randomUUID(), sessionToken(req)));
    return account?.id ?? null;
  } catch {
    return null;
  }
}

function migrationsFolder(): string {
  for (const candidate of [
    resolve(repoRoot, "drizzle"),
    resolve(process.cwd(), "drizzle"),
  ]) {
    if (existsSync(resolve(candidate, "meta", "_journal.json"))) return candidate;
  }
  throw new Error(
    "Drizzle migrations folder not found (looked for drizzle/meta/_journal.json)",
  );
}

function clientDistDir(): string | undefined {
  // Probe ../../client/dist relative to the compiled host file first,
  // falling back to ../client/dist.
  for (const candidate of [
    resolve(__dirname, "..", "..", "client", "dist"),
    resolve(__dirname, "..", "client", "dist"),
  ]) {
    if (existsSync(resolve(candidate, "index.html"))) return candidate;
  }
  return undefined;
}

function errorMessage(e: unknown): string {
  const message = e instanceof Error ? e.message : "Action failed";
  return message.slice(0, 500) || "Action failed";
}

type ActionEntry = {
  request: { parse: (args: unknown) => unknown };
  response: { parse: (result: unknown) => unknown };
  privileged?: readonly PrivilegedContract[];
  handler: (ctx: Ctx, args: unknown) => Promise<unknown>;
};

function lookupAction(name: string): ActionEntry | undefined {
  const mod = Actions as unknown as Record<string, unknown>;
  if (!Object.hasOwn(mod, name)) return undefined;
  const value = mod[name];
  if (typeof value !== "object" || value === null) return undefined;
  const rec = value as Record<string, unknown>;
  if (
    typeof rec.handler !== "function" ||
    typeof rec.request !== "object" ||
    rec.request === null ||
    typeof (rec.request as { parse?: unknown }).parse !== "function" ||
    typeof rec.response !== "object" ||
    rec.response === null ||
    typeof (rec.response as { parse?: unknown }).parse !== "function"
  ) {
    return undefined;
  }
  return value as unknown as ActionEntry;
}

let db: Db;

const privilegedTransport: PrivilegedTransport = async (
  contract,
  parsedArgs,
) => {
  const entry = privilegedHandlers.entries.find(
    (e) => e.contract.name === contract.name,
  );
  if (!entry) {
    throw new Error(`No privileged handler for '${contract.name}'`);
  }
  const handler = entry.handler as unknown as (
    args: unknown,
  ) => unknown | Promise<unknown>;
  return handler(parsedArgs);
};

// Minimal stubs for Ctx surfaces this app's actions never use.
// agent/tool/blobs/viewer exist so the Ctx type is satisfied; anything
// calling them gets an explicit "not available" failure, never a fake.
const AGENT_UNAVAILABLE_ERROR = "Background agent tasks are not available in the standalone server";

const agentStub: AgentClient = {
  async spawnTask() {
    return { ok: false, error: AGENT_UNAVAILABLE_ERROR };
  },
  async send() {
    return { ok: false, error: AGENT_UNAVAILABLE_ERROR };
  },
  async status(taskId) {
    return { taskId, status: "not_found" };
  },
};

const blobsStub: BlobClient = {
  async put() {
    throw new Error("Blob storage is not configured in the standalone server");
  },
  async getUrl() {
    throw new Error("Blob storage is not configured in the standalone server");
  },
  async delete() {
    throw new Error("Blob storage is not configured in the standalone server");
  },
  async head() {
    throw new Error("Blob storage is not configured in the standalone server");
  },
  async list() {
    throw new Error("Blob storage is not configured in the standalone server");
  },
};

function makeCtx(
  privileged: readonly PrivilegedContract[] | undefined,
  requestId: string,
  token?: string,
): Ctx & { sessionToken?: string } {
  return {
    slug: "yueliao",
    invocationId: requestId,
    sessionToken: token,
    captionFinalOnly: Boolean((openRouterKey() || geminiKey()) && !mt3Url()),
    spaceDir: serverDir,
    db: (() => db) as unknown as SpaceDbAccessor,
    blobs: blobsStub,
    agent: agentStub,
    inference: createInferenceClient(),
    tool: {},
    emit: () => {},
    // No-op: the client invalidates explicitly after mutations.
    invalidateQueries: () => {},
    ...createPrivilegedExecutor(privileged, privilegedTransport),
  };
}

async function main(): Promise<void> {
  if (!Number.isInteger(TRUST_PROXY_HOPS) || TRUST_PROXY_HOPS < 0 || TRUST_PROXY_HOPS > 3) {
    throw new Error("TRUST_PROXY_HOPS must be 0–3");
  }
  if (APP_ORIGIN && !/^https?:\/\/[^/]+$/.test(APP_ORIGIN)) {
    throw new Error("APP_ORIGIN must be an origin (no trailing slash or path)");
  }

  db = await openDb(DB_PATH);
  await runMigrations(db, migrationsFolder());

  const clientDir = clientDistDir();
  const app = express();
  app.disable("x-powered-by");
  if (TRUST_PROXY_HOPS > 0) app.set("trust proxy", TRUST_PROXY_HOPS);
  app.use((_req, res, next) => {
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Referrer-Policy", "strict-origin-when-cross-origin");
    next();
  });

  const alertConfig = readAlertConfig();
  const alertWorker = await mountTelegramAlerts(app, db, alertConfig, async req => {
    const account = await resolveSessionAccount(makeCtx(undefined, randomUUID(), sessionToken(req)));
    return account?.id ?? null;
  }).catch(() => { console.warn("[TelegramAlerts] not started: storage incompatibility"); return null; });
  if (alertWorker) console.log("[TelegramAlerts] endpoint and queue ready");
  else if (process.env.YUELIAO_ALERTS_ENABLED === "1") console.warn("[TelegramAlerts] not enabled");

  app.get("/api/health", (_req, res) => {
    res.set("X-YueLiao-Release", BUILD);
    res.set("Cache-Control", "no-store");
    res.json({ ok: true, version: "2.0.0", build: BUILD, clientBuilt: Boolean(clientDir) });
  });

  app.post("/actions", express.json({ limit: "1mb" }), async (req, res) => {
    const requestId = randomUUID();
    res.set("X-Request-Id", requestId);
    res.set("Cache-Control", "no-store");
    const origin = req.get("origin");
    const expectedOrigin = APP_ORIGIN || `${req.protocol}://${req.get("host") ?? ""}`;
    if ((origin && origin !== expectedOrigin) || req.get("sec-fetch-site") === "cross-site") {
      res.status(403).json({ error: "请求来源无效", code: "ORIGIN_REJECTED", requestId });
      return;
    }
    if (!req.is("application/json")) {
      res.status(415).json({ error: "请求必须是 JSON", code: "INVALID_CONTENT_TYPE", requestId });
      return;
    }
    const body = req.body as
      | { action?: unknown; args?: unknown; actionCallId?: unknown }
      | undefined;
    const name = typeof body?.action === "string" ? body.action : "";
    const action = lookupAction(name);
    if (!action) {
      res.status(404).json({ error: "操作不存在", code: "UNKNOWN_ACTION", requestId });
      return;
    }
    const ip = clientIp(req);
    const auth = authActions.has(name);
    const provider = providerActions.has(name);
    let retryAfter = 0;
    let limitScope = "";
    if (name === "sendEmailCode") {
      // Its own brake: 10 per IP per hour, on top of the
      // per-address daily cap in the handler. It does not share
      // the generic auth bucket — the hourly cap is the binding
      // one for code spam, and a burst can observe it without the
      // minute bucket firing first.
      retryAfter = exceededHourly(`email-code:${ip}`, 10);
      limitScope = "email-code-ip-hour";
    } else if (auth) {
      // Login-class actions: single digits per IP per minute, so
      // a shared-IP password spray stalls fast.
      retryAfter = exceeded(`auth:${ip}`, 9);
      limitScope = "auth-ip";
    } else if (provider) {
      // Dual bucket: per-account AND per-IP. One account's abuse
      // must not 429 another account, and one IP's many accounts
      // still share an IP cap.
      const accountId = await providerAccountId(req);
      retryAfter = exceeded(`provider-acct:${accountId ?? "anon"}`, 180)
        || exceeded(`provider:${ip}`, 180);
      limitScope = "provider";
    } else if (name === "sendFriendRequest") {
      retryAfter = exceeded(`friend-request:${ip}`, 20);
      limitScope = "friend-request";
    }
    if (retryAfter) {
      // The real client IP is logged so a 429 can be traced to
      // the abusing address, not to 127.0.0.1.
      console.warn(JSON.stringify({ event: "rate_limited", requestId, action: name, ip, scope: limitScope, retryAfter }));
      res.set("Retry-After", String(retryAfter));
      res.status(429).json({ error: "请求太频繁，请稍后再试", code: "RATE_LIMITED", requestId });
      return;
    }
    let parsedArgs: unknown;
    try {
      parsedArgs = action.request.parse(body?.args ?? {});
    } catch (error) {
      const issues = (error as { issues?: Array<{ message?: string }> } | undefined)?.issues;
      const badCode = issues?.some((i) => i.message === "验证码是 6 位数字");
      res.status(400).json({
        error: badCode ? "验证码是 6 位数字" : "请求参数不正确",
        code: "INVALID_ARGUMENT", requestId,
      });
      return;
    }
    try {
      const ctx = makeCtx(action.privileged, requestId, sessionToken(req));
      const result = await action.handler(ctx, parsedArgs);
      let data = action.response.parse(result);
      if (sessionIssuers.has(name) && data && typeof data === "object") {
        const d = data as Record<string, unknown>;
        if (typeof d.session_token === "string" && SESSION_RE.test(d.session_token) && !shouldSendBearer(req)) {
          res.cookie(SESSION_COOKIE, d.session_token, { ...cookieOptions(req), maxAge: SESSION_AGE_MS });
          data = { ...d, session_token: "" };
        }
      }
      const logout = name === "updateSettings" &&
        (parsedArgs as { logged_out?: boolean } | undefined)?.logged_out === true;
      if (logout || name === "deleteAccount") res.clearCookie(SESSION_COOKIE, cookieOptions(req));
      res.json({ data });
    } catch (error) {
      const failure = actionFailure(error, requestId, name);
      res.status(failure.status).json(failure.body);
    }
  });

  if (clientDir) {
    app.use("/assets", express.static(resolve(clientDir, "assets"), {
      immutable: true, maxAge: "1y", fallthrough: false,
    }));
    app.use(express.static(clientDir, { setHeaders(res, path) {
      if (path.endsWith("/index.html")) res.setHeader("Cache-Control", "no-cache");
    } }));
    app.get("*", (_req, res) => {
      res.set("Cache-Control", "no-cache");
      res.sendFile(resolve(clientDir, "index.html"));
    });
  } else {
    app.get("*", (_req, res) => {
      res
        .status(503)
        .type("text")
        .send(
          "YueLiao client is not built yet. Run the client build first (npm run build --prefix client), then restart the server.",
        );
    });
  }

  app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(error);
    const status = (error as { status?: number } | undefined)?.status;
    res.set("Cache-Control", "no-store");
    if (status === 404) {
      res.status(404).json({ error: "找不到资源", code: "NOT_FOUND" });
      return;
    }
    if (status === 413) {
      res.status(413).json({ error: "请求内容过大", code: "BODY_TOO_LARGE" });
      return;
    }
    if (status === 400 || error instanceof SyntaxError) {
      res.status(400).json({ error: "请求 JSON 无效", code: "INVALID_JSON" });
      return;
    }
    res.status(500).json({ error: "操作失败，请稍后重试", code: "ACTION_FAILED" });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    const server = app.listen(PORT, HOST);
    server.once("error", rejectListen);
    server.once("listening", resolveListen);
  });
  console.log(`YueLiao server listening on ${HOST}:${PORT}, build=${BUILD}`);
}

void main().catch((error: unknown) => {
  console.error(`Failed to start YueLiao server: ${errorMessage(error)}`);
  process.exit(1);
});
