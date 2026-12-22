import "server-only";
import { cache } from "react";
import { and, asc, eq, gte, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { availability, availabilityRequest, lineup, lineupSlot, match, membership, person, team } from "@/db/schema";
import { teamStats } from "./stats";
import { getFormat } from "./usta";

/** Deduped per request (React `cache`), so the team layout and its pages share one query. */
export const getTeam = cache(async (teamId: string) => {
  const db = await getDb();
  const [t] = await db.select().from(team).where(eq(team.id, teamId));
  return t ?? null;
});

export const getRoster = cache(async (teamId: string) => {
  const db = await getDb();
  return db
    .select({ person, membership })
    .from(membership)
    .innerJoin(person, eq(person.id, membership.personId))
    .where(eq(membership.teamId, teamId))
    .orderBy(asc(person.name));
});

/** Season results. The layout's season record and most pages both need them. */
export const getTeamStats = cache(async (teamId: string) => {
  const t = await getTeam(teamId);
  return teamStats(await getDb(), teamId, getFormat(t?.formatKey ?? ""));
});

/** Upcoming (and last week's) matches with every answer, ask and lineup status. */
export async function getSeasonGrid(teamId: string, now = new Date()) {
  const db = await getDb();
  const matches = await db
    .select()
    .from(match)
    .where(and(eq(match.teamId, teamId), gte(match.startsAt, new Date(now.getTime() - 7 * 86400_000))))
    .orderBy(asc(match.startsAt));
  const ids = matches.map((m) => m.id);
  if (!ids.length) return { matches, answers: [], asks: [], lineups: [], slots: [] };
  const [answers, asks, lineups] = await Promise.all([
    db.select().from(availability).where(inArray(availability.matchId, ids)),
    db.select().from(availabilityRequest).where(inArray(availabilityRequest.matchId, ids)),
    db.select().from(lineup).where(inArray(lineup.matchId, ids)),
  ]);
  const slots = lineups.length
    ? await db.select().from(lineupSlot).where(inArray(lineupSlot.lineupId, lineups.map((l) => l.id)))
    : [];
  return { matches, answers, asks, lineups, slots };
}

/** All of a team's events (matches, practices, clinics, socials), oldest first. */
export async function getEvents(teamId: string) {
  const db = await getDb();
  return db.select().from(match).where(eq(match.teamId, teamId)).orderBy(asc(match.startsAt));
}

/** Answers, asks and lineups for the given events. */
export async function getEventData(eventIds: string[]) {
  const db = await getDb();
  if (!eventIds.length) return { answers: [], asks: [], lineups: [], slots: [] };
  const [answers, asks, lineups] = await Promise.all([
    db.select().from(availability).where(inArray(availability.matchId, eventIds)),
    db.select().from(availabilityRequest).where(inArray(availabilityRequest.matchId, eventIds)),
    db.select().from(lineup).where(inArray(lineup.matchId, eventIds)),
  ]);
  const slots = lineups.length
    ? await db.select().from(lineupSlot).where(inArray(lineupSlot.lineupId, lineups.map((l) => l.id)))
    : [];
  return { answers, asks, lineups, slots };
}
