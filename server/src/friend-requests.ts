import { and, desc, eq, gt, or, sql } from "drizzle-orm";
import { z, type Ctx } from "./sdk.js";
import * as schema from "./schema.js";

type Account = typeof schema.accounts.$inferSelect;
const requests = schema.friendRequests;
const contacts = schema.contacts;
const stableId = z.string().regex(/^\d{9}$/);
export const friendRequestState = z.enum(["pending", "accepted", "declined"]);
export const requestResult = z.object({
  status: z.enum(["sent", "already_pending", "incoming_pending", "already_friends", "try_later"]),
});
const person = z.object({ name: z.string(), yueliao_id: stableId });
export const inboxOut = z.object({
  incoming: z.array(person.extend({ id: z.number() })),
  outgoing: z.array(person.extend({ id: z.number(), status: friendRequestState })),
  pending_count: z.number().int().nonnegative(),
});

export async function sendRequest(ctx: Ctx, sender: Account, recipient: Account, senderId: string, recipientId: string, alias: string): Promise<z.infer<typeof requestResult>> {
  const db = ctx.db<typeof schema>();
  const pair = or(
    and(eq(requests.senderAccountId, sender.id), eq(requests.recipientAccountId, recipient.id)),
    and(eq(requests.senderAccountId, recipient.id), eq(requests.recipientAccountId, sender.id)),
  );
  const [pending] = await db.select({ sender: requests.senderAccountId }).from(requests)
    .where(and(pair, eq(requests.status, "pending"))).limit(1);
  if (pending) return { status: pending.sender === sender.id ? "already_pending" : "incoming_pending" };
  const [forward, reverse] = await db.batch([
    db.select({ id: contacts.id }).from(contacts)
      .where(and(eq(contacts.ownerAccountId, sender.id), eq(contacts.yueliaoId, recipientId))).limit(1),
    db.select({ id: contacts.id }).from(contacts)
      .where(and(eq(contacts.ownerAccountId, recipient.id), eq(contacts.yueliaoId, senderId))).limit(1),
  ]);
  if (forward.length && reverse.length) return { status: "already_friends" };
  const now = new Date();
  const [cooldown] = await db.select({ id: requests.id }).from(requests)
    .where(and(pair, eq(requests.status, "declined"), gt(requests.updatedAt, new Date(now.getTime() - 86_400_000))))
    .limit(1);
  if (cooldown) return { status: "try_later" };
  // One pending request per unordered pair, even when the two send concurrently.
  const [inserted] = await db.insert(requests).values({
    senderAccountId: sender.id, recipientAccountId: recipient.id,
    recipientAlias: alias, status: "pending", createdAt: now, updatedAt: now,
  }).onConflictDoNothing().returning({ id: requests.id });
  if (inserted) return { status: "sent" };
  const [winner] = await db.select({ sender: requests.senderAccountId }).from(requests)
    .where(and(pair, eq(requests.status, "pending"))).limit(1);
  return { status: !winner ? "try_later" : winner.sender === sender.id ? "already_pending" : "incoming_pending" };
}

export async function listRequests(ctx: Ctx, ownerId: number): Promise<z.infer<typeof inboxOut>> {
  const db = ctx.db<typeof schema>();
  const a = schema.accounts;
  const [incoming, outgoing, counts] = await db.batch([
    db.select({ id: requests.id, name: a.profileName, yueliao_id: a.yueliaoId })
      .from(requests).innerJoin(a, eq(a.id, requests.senderAccountId))
      .where(and(eq(requests.recipientAccountId, ownerId), eq(requests.status, "pending")))
      .orderBy(desc(requests.id)).limit(50),
    db.select({ id: requests.id, name: requests.recipientAlias, yueliao_id: a.yueliaoId, status: requests.status })
      .from(requests).innerJoin(a, eq(a.id, requests.recipientAccountId))
      .where(eq(requests.senderAccountId, ownerId)).orderBy(desc(requests.updatedAt), desc(requests.id)).limit(30),
    db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(requests)
      .innerJoin(a, eq(a.id, requests.senderAccountId))
      .where(and(eq(requests.recipientAccountId, ownerId), eq(requests.status, "pending"))),
  ]);
  const identified = <T extends { yueliao_id: string | null }>(x: T): x is T & { yueliao_id: string } =>
    x.yueliao_id !== null && stableId.safeParse(x.yueliao_id).success;
  return { incoming: incoming.filter(identified), outgoing: outgoing.filter(identified), pending_count: counts[0]?.n ?? 0 };
}

export async function respondToRequest(ctx: Ctx, recipientId: number, id: number, decision: "accepted" | "declined") {
  const db = ctx.db<typeof schema>();
  const owned = and(eq(requests.id, id), eq(requests.recipientAccountId, recipientId));
  // The migration's AFTER UPDATE trigger inserts both owned contacts in the
  // same statement. Only this pending-to-accepted transition can fire it.
  const [changed] = await db.update(requests).set({ status: decision, updatedAt: new Date() })
    .where(and(owned, eq(requests.status, "pending"))).returning({ status: requests.status });
  if (changed) return changed;
  const [previous] = await db.select({ status: requests.status }).from(requests).where(owned).limit(1);
  if (!previous || previous.status === "pending") throw new Error("好友申请不存在");
  return previous;
}
