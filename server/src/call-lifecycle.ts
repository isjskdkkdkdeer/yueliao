// Stored call state, room identity and participant checks are shared by
// signaling, media authorization and caption sync.
import { and, eq, or, sql } from "drizzle-orm";
import { z, type Ctx } from "./sdk.js";
import * as schema from "./schema.js";

export const callSignalStatus = z.enum(["ringing", "accepted", "active", "declined", "cancelled", "missed", "ended"]);
export const signalSession = { session_token: z.string().trim().max(128).optional() };
export const signalIdArgs = { id: z.number().int().positive(), ...signalSession };
export const RING_WINDOW_MS = 60_000;
const MEDIA_WINDOW_MS = 90_000;
export const activeRoomName = (id: number) => `yueliao-signal-${id}`;
export const signalParticipants = (accountId: number) =>
  and(
    sql`${schema.callSignals.fromAccountId} IS NOT NULL AND ${schema.callSignals.calleeAccountId} IS NOT NULL`,
    or(eq(schema.callSignals.fromAccountId, accountId), eq(schema.callSignals.calleeAccountId, accountId)),
  );

export async function readParticipantSignal(ctx: Ctx, id: number, accountId: number) {
  const db = ctx.db<typeof schema>();
  const where = and(eq(schema.callSignals.id, id), signalParticipants(accountId));
  const [signal] = await db.select().from(schema.callSignals).where(where).limit(1);
  const now = new Date();
  if (signal?.status === "ringing" && now.getTime() - signal.createdAt.getTime() > RING_WINDOW_MS) {
    const [expired] = await db.update(schema.callSignals).set({ status: "missed", updatedAt: now })
      .where(and(where, eq(schema.callSignals.status, "ringing"))).returning();
    if (expired) return expired;
    return (await db.select().from(schema.callSignals).where(where).limit(1))[0];
  }
  if (signal?.status === "accepted" && signal.acceptedAt && now.getTime() - signal.acceptedAt.getTime() > MEDIA_WINDOW_MS) {
    const [expired] = await db.update(schema.callSignals).set({ status: "ended", updatedAt: now })
      .where(and(where, eq(schema.callSignals.status, "accepted"))).returning();
    if (expired) return expired;
    return (await db.select().from(schema.callSignals).where(where).limit(1))[0];
  }
  return signal;
}
