import { and, eq } from "drizzle-orm";
import type { DB } from "@/db";
import { match, membership, type Membership } from "@/db/schema";

/**
 * Cross-team guards. A captain's teamId check only proves they run that team;
 * every other ID in the request must be proven to belong to it too.
 */
export class NotOnTeamError extends Error {}

export async function eventOnTeam(db: DB, teamId: string, matchId: string) {
  const [m] = await db.select().from(match).where(and(eq(match.id, matchId), eq(match.teamId, teamId)));
  if (!m) throw new NotOnTeamError("That event isn't on this team.");
  return m;
}

export async function personOnTeam(db: DB, teamId: string, personId: string) {
  const [ms] = await db
    .select()
    .from(membership)
    .where(and(eq(membership.teamId, teamId), eq(membership.personId, personId)));
  if (!ms) throw new NotOnTeamError("That player isn't on this team.");
  return ms;
}

/** Whether an active member with this role runs the team. */
export function captainRole(role: Membership["role"]) {
  return role === "captain" || role === "co-captain";
}

export async function isCaptainOf(db: DB, teamId: string, personId: string) {
  const [ms] = await db
    .select({ role: membership.role, active: membership.active })
    .from(membership)
    .where(and(eq(membership.teamId, teamId), eq(membership.personId, personId)));
  return !!ms && ms.active && captainRole(ms.role);
}
