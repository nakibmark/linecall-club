import { and, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { calendarSubscription as feed, membership, team, type CalendarScope } from "@/db/schema";
import { resolveToken } from "../availability";
import { isCaptainOf } from "../guards";
import { hashToken, newToken } from "../tokens";

export type CalendarActor =
  | { invitation: string }
  | { captainId: string; teamId: string };

type Owner = { personId: string; teamId: string; scopes: CalendarScope[] };

const playerScopes: CalendarScope[] = ["player-team", "personal"];
const captainScopes: CalendarScope[] = ["team", "matches", "other", "all-teams"];

/**
 * Whose feeds the actor is after, and the check that they may still have them.
 * Never infer player privileges from the current browser session, or vice versa.
 */
async function claim(db: DB, actor: CalendarActor, now: Date): Promise<{ user: Owner; allowed: () => Promise<boolean> } | null> {
  if ("invitation" in actor) {
    const t = await resolveToken(db, actor.invitation, now);
    if (!t || t.kind !== "availability" || t.broadcastId || !t.calendarAccessHash ||
        t.calendarAccessHash !== hashToken(actor.invitation)) return null;
    return {
      user: { personId: t.personId, teamId: t.teamId, scopes: playerScopes },
      allowed: async () => (await db.select({ id: membership.id }).from(membership).where(and(
        eq(membership.teamId, t.teamId), eq(membership.personId, t.personId), eq(membership.active, true),
      ))).length > 0,
    };
  }
  return {
    user: { personId: actor.captainId, teamId: actor.teamId, scopes: captainScopes },
    allowed: () => isCaptainOf(db, actor.teamId, actor.captainId),
  };
}

async function owner(db: DB, actor: CalendarActor, now: Date): Promise<Owner | null> {
  const claimed = await claim(db, actor, now);
  return claimed && (await claimed.allowed()) ? claimed.user : null;
}

function ownedBy(user: Owner) {
  return and(
    eq(feed.personId, user.personId), inArray(feed.scope, user.scopes),
    or(eq(feed.teamId, user.teamId), isNull(feed.teamId)),
  );
}

export type SubscriptionInfo = Pick<typeof feed.$inferSelect, "id" | "scope" | "expiresAt">;

export async function subscriptions(db: DB, actor: CalendarActor, now = new Date()) {
  const claimed = await claim(db, actor, now);
  if (!claimed) return null;
  const [allowed, rows] = await Promise.all([
    claimed.allowed(),
    db.select({ id: feed.id, scope: feed.scope, expiresAt: feed.expiresAt })
      .from(feed).where(and(ownedBy(claimed.user), gt(feed.expiresAt, now))),
  ]);
  return allowed ? rows : null;
}

export async function createSubscription(db: DB, actor: CalendarActor, scope: CalendarScope, now = new Date()) {
  const user = await owner(db, actor, now);
  if (!user?.scopes.includes(scope)) return null;
  const token = newToken();
  const lifetime = { tokenHash: hashToken(token), createdAt: now, expiresAt: new Date(now.getTime() + 365 * 86400_000) };
  const [created] = await db.insert(feed).values({
    personId: user.personId, teamId: scope === "all-teams" ? null : user.teamId, scope, ...lifetime,
  }).onConflictDoUpdate({
    target: [feed.personId, feed.teamId, feed.scope],
    // A double click or a stale browser tab must never break a working subscription.
    set: { ...lifetime, id: sql`excluded.id` }, setWhere: lte(feed.expiresAt, now),
  }).returning({ id: feed.id });
  return created ? token : null;
}

export async function revokeSubscription(db: DB, actor: CalendarActor, id: string, now = new Date()) {
  const user = await owner(db, actor, now);
  if (!user) return false;
  const removed = await db.delete(feed).where(and(ownedBy(user), eq(feed.id, id))).returning({ id: feed.id });
  return removed.length > 0;
}

/** One row per currently authorized team. No team or filter comes from the feed URL. */
export function subscriptionTeams(db: DB, token: string, now: Date) {
  return db.select({
    scope: feed.scope, personId: feed.personId, teamId: membership.teamId, teamName: team.name, since: feed.createdAt,
  }).from(feed).innerJoin(membership, and(
    eq(membership.personId, feed.personId), eq(membership.active, true),
    or(eq(feed.teamId, membership.teamId), eq(feed.scope, "all-teams")),
    or(inArray(feed.scope, playerScopes), inArray(membership.role, ["captain", "co-captain"])),
  )).innerJoin(team, eq(membership.teamId, team.id))
    .where(and(eq(feed.tokenHash, hashToken(token)), gt(feed.expiresAt, now)));
}
