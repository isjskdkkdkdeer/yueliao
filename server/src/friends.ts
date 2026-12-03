import { createHash, randomBytes, randomInt } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { and, eq, gt, lte, or, sql } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import { verifyPassword } from "./actions.js";
import { accounts } from "./schema.js";
import type { Db } from "./db.js";

const profiles = sqliteTable("friend_profiles", {
  account: integer("account_id").primaryKey(),
  publicId: text("public_id").notNull().unique(),
});
const sessions = sqliteTable("friend_sessions", {
  digest: text("token_digest").primaryKey(),
  account: integer("account_id").notNull(),
  credential: text("credential_digest").notNull(),
  expiry: integer("expires_at").notNull(),
});
const links = sqliteTable("friend_links", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  low: integer("account_low").notNull(),
  high: integer("account_high").notNull(),
  by: integer("requested_by").notNull(),
  state: text("status", { enum: ["pending", "accepted", "declined"] }).notNull(),
  updated: integer("updated_at").notNull(),
});

const cookie = "yl_friend_session";
const sessionTtl = 7 * 24 * 60 * 60 * 1000;
const credentialDigest = (passwordHash: string) => createHash("sha256").update(passwordHash).digest("hex");
const dummyHash = "pbkdf2:100000:" + "0".repeat(32) + ":" + "0".repeat(64);
const loginArgs = z.object({ email: z.string().trim().email().max(60), password: z.string().min(1).max(64) });
const friendId = z.string().trim().toUpperCase().regex(/^VT[1-9]\d{8}$/);
const decisionArgs = z.object({ decision: z.enum(["accept", "decline"]) });
const attemptWindow = 10 * 60 * 1000;

function readToken(req: Request) {
  for (const entry of (req.get("cookie") ?? "").split(";")) {
    const piece = entry.trim();
    if (piece.startsWith(cookie + "=")) {
      const val = piece.slice(cookie.length + 1);
      return /^[0-9a-f]{64}$/.test(val) ? credentialDigest(val) : null;
    }
  }
  return null;
}

function reject(res: Response, code: number, error: string) {
  res.status(code).json({ error });
}

const insecureLocal = (req: Request) => process.env.NODE_ENV !== "production" &&
  process.env.YUELIAO_FRIENDS_INSECURE_LOCAL === "1" &&
  /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(req.get("host") ?? "");
const cookieOptions = (req: Request) => ({
  path: "/",
  httpOnly: true,
  sameSite: "strict" as const,
  secure: !insecureLocal(req),
});
const httpsOrigin = () => {
  const configured = process.env.YUELIAO_FRIENDS_ORIGIN?.trim();
  if (!configured) return null;
  try {
    const url = new URL(configured);
    return url.protocol === "https:" && configured === url.origin ? url.origin : null;
  } catch { return null; }
};
export async function revokeFriendSession(db: Db, req: Request, res: Response) {
  const digest = readToken(req);
  if (digest) await db.delete(sessions).where(eq(sessions.digest, digest));
  if (digest) res.clearCookie(cookie, cookieOptions(req));
}

export function createFriendsRouter(db: Db) {
  const router = Router();
  // A process-local limiter for the standalone single-worker server. Keep it
  // bounded; a multi-replica deployment must enforce limits at its edge as well.
  const rates = new Map<string, { used: number; until: number }>();
  function take(key: string, cap: number) {
    const now = Date.now();
    if (rates.size >= 5000) {
      for (const [k, entry] of rates) if (entry.until <= now) rates.delete(k);
      if (rates.size >= 5000 && !rates.has(key)) return false;
    }
    const entry = rates.get(key);
    if (!entry || entry.until <= now) {
      rates.set(key, { used: 1, until: now + attemptWindow });
      return true;
    }
    if (entry.used >= cap) return false;
    entry.used++;
    return true;
  }


  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    const expected = httpsOrigin() ?? (insecureLocal(req) ? "http://" + req.get("host") : null);
    if (process.env.YUELIAO_FRIENDS_ENABLED !== "1" || !expected) {
      return reject(res, 503, "此服务器暂未启用跨账号好友。");
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      const origin = req.get("origin");
      if (!origin || origin !== expected || req.get("sec-fetch-site") === "cross-site") {
        return reject(res, 403, "请从越聊网页操作。");
      }
    }
    next();
  });

  async function identity(req: Request) {
    const digest = readToken(req);
    if (!digest) return null;
    const [row] = await db.select({id: accounts.id, password: accounts.passwordHash, credential: sessions.credential})
      .from(sessions)
      .innerJoin(accounts, eq(accounts.id, sessions.account))
      .where(and(eq(sessions.digest, digest), gt(sessions.expiry, Date.now())))
      .limit(1);
    return row && credentialDigest(row.password) === row.credential ? row.id : null;
  }

  async function getProfile(account: number) {
    for (let i = 0; i < 9; i++) {
      const [existing] = await db.select().from(profiles).where(eq(profiles.account, account)).limit(1);
      if (existing) return existing;
      const [inserted] = await db.insert(profiles).values({
        account, publicId: "VT" + randomInt(100_000_000, 1_000_000_000),
      }).onConflictDoNothing().returning();
      if (inserted) return inserted;
    }
    throw Error("profile allocation failed");
  }

  const withAccount = (handler: (req: Request, res: Response, id: number) => Promise<void>) =>
    async (req: Request, res: Response) => {
      try {
        const account = await identity(req);
        if (!account) return reject(res, 401, "请先验证邮箱账号。");
        await handler(req, res, account);
      } catch {
        reject(res, 500, "好友服务暂时不可用，请稍后重试。");
      }
    };

  router.post("/session", async (req, res) => {
    try {
      const parsed = loginArgs.safeParse(req.body);
      if (!parsed.success) return reject(res, 400, "请填写正确的邮箱和密码。");
      const email = parsed.data.email.toLowerCase();
      if (!take("login-ip:" + req.ip, 40) || !take("login-email:" + credentialDigest(email), 8)) {
        return reject(res, 429, "尝试过于频繁，请稍后再试。");
      }
      const [account] = await db.select({id: accounts.id, password: accounts.passwordHash})
        .from(accounts).where(eq(accounts.email, email)).limit(1);
      const matches = await verifyPassword(parsed.data.password, account?.password || dummyHash);
      if (!account || !matches) return reject(res, 401, "邮箱或密码不正确。");
      const profile = await getProfile(account.id);
      const previous = readToken(req);
      if (previous) await db.delete(sessions).where(eq(sessions.digest, previous));
      await db.delete(sessions).where(lte(sessions.expiry, Date.now()));
      const token = randomBytes(32).toString("hex");
      await db.insert(sessions).values({
        digest: credentialDigest(token), account: account.id,
        credential: credentialDigest(account.password), expiry: Date.now() + sessionTtl,
      });
      res.cookie(cookie, token, { ...cookieOptions(req), maxAge: sessionTtl });
      res.json({ myId: profile.publicId });
    } catch {
      reject(res, 500, "好友验证暂时不可用，请稍后重试。");
    }
  });

  router.post("/logout", async (req, res) => {
    try {
      await revokeFriendSession(db, req, res);
      res.json({ ok: true });
    } catch { reject(res, 500, "未能退出，请重试。"); }
  });

  router.get("/", withAccount(async (_req, res, me) => {
    const profile = await getProfile(me);
    const rows = await db.select({
      id: links.id, publicId: profiles.publicId, by: links.by, state: links.state, updated: links.updated,
    }).from(links).innerJoin(profiles, eq(profiles.account, sql`case when ${links.low} = ${me} then ${links.high} else ${links.low} end`))
      .where(and(or(eq(links.low, me), eq(links.high, me)), or(eq(links.state, "pending"), eq(links.state, "accepted"))))
      .orderBy(sql`${links.updated} desc`).limit(250);
    res.json({ myId: profile.publicId, relationships: rows.map(row => ({
      requestId: row.id, publicId: row.publicId, direction: row.by === me ? "sent" : "received", status: row.state,
    })) });
  }));

  router.post("/requests", withAccount(async (req, res, me) => {
    const parsed = friendId.safeParse(req.body?.publicId);
    if (!parsed.success) return reject(res, 400, "越聊号格式为 VT 加 9 位数字。");
    if (!take("apply:" + me, 18)) return reject(res, 429, "申请过于频繁，请稍后再试。");
    const [peer] = await db.select().from(profiles).where(eq(profiles.publicId, parsed.data)).limit(1);
    if (!peer) return reject(res, 404, "找不到这个好友号。请让对方打开「加好友」复制新好友号。");
    if (peer.account === me) return reject(res, 400, "不能添加自己的好友号。");
    const low = Math.min(me, peer.account), high = Math.max(me, peer.account);
    const now = Date.now();
    const pair = and(eq(links.low, low), eq(links.high, high));
    const [created] = await db.insert(links).values({low, high, by: me, state: "pending", updated: now})
      .onConflictDoNothing().returning();
    if (created) { res.status(201).json({ ok: true, status: "pending" }); return; }
    const [current] = await db.select().from(links).where(pair).limit(1);
    if (current?.state === "declined") {
      const [retry] = await db.update(links).set({by: me, state: "pending", updated: now})
        .where(and(pair, eq(links.state, "declined"), lte(links.updated, now - 24 * 60 * 60 * 1000))).returning();
      if (retry) { res.status(201).json({ ok: true, status: "pending" }); return; }
    }
    if (current?.state === "accepted") return reject(res, 409, "你们已是好友。");
    if (current?.state === "pending") return reject(res, 409,
      current.by === me ? "申请已发送，请等待对方确认。" : "对方已给你发来申请，请在收到的申请中处理。");
    reject(res, 409, "暂时不能再次申请，请稍后重试。");
  }));

  router.post("/requests/:id", withAccount(async (req, res, me) => {
    const parsed = decisionArgs.safeParse(req.body);
    const id = Number(req.params.id);
    if (!parsed.success || !Number.isSafeInteger(id) || id < 1) return reject(res, 400, "申请参数不正确。");
    const [changed] = await db.update(links)
      .set({ state: parsed.data.decision === "accept" ? "accepted" : "declined", updated: Date.now() })
      .where(and(eq(links.id, id), eq(links.state, "pending"),
        or(eq(links.low, me), eq(links.high, me)), sql`${links.by} <> ${me}`))
      .returning({ id: links.id });
    if (!changed) return reject(res, 404, "没有可处理的申请。");
    res.json({ ok: true });
  }));
  router.use((_req, res) => reject(res, 404, "好友功能入口不存在。"));
  return router;
}
