import "server-only";
import { cache } from "react";
import { and, asc, eq, getTableColumns, gt, gte, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { availability, availabilityRequest, lineup, lineupSlot, match, membership, person, scheduleNotice } from "@/db/schema";
import { captainOf } from "./auth";
import { loadSeason } from "./season";

/**
 * These are deduped per request (React `cache`), so a page's parts can each
 * ask for what they need. A `"use cache: private"` page has a scope of its
 * own, though: it shares nothing with the layout and the title around it.
 */

/** The team, for its captains only. It comes with their sign-in, so once a page has checked access it costs nothing. */
export async function getTeam(teamId: string) {
  return (await captainOf(teamId))?.team ?? null;
}

export const getRoster = cache(async (teamId: string) => {
  const db = await getDb();
  return db
    .select({ person, membership })
    .from(membership)
    .innerJoin(person, eq(person.id, membership.personId))
    .where(eq(membership.teamId, teamId))
    .orderBy(asc(person.name));
});

/** The team's events with their lineups and results. See season.ts. */
export const getSeason = cache(async (teamId: string) => loadSeason(await getDb(), teamId));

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

/** All of a team's events (matches, practices, clinics, socials), oldest first, for pages that don't need the whole season. */
export const getEvents = cache(async (teamId: string) => {
  const db = await getDb();
  return db.select().from(match).where(eq(match.teamId, teamId)).orderBy(asc(match.startsAt));
});

const startingAfter = (teamId: string, after?: Date) => and(eq(match.teamId, teamId), after && gt(match.startsAt, after));

/**
 * Who has answered, for all of a team's events or only the ones that start
 * after `after`. Found through the team, so it can load beside the events
 * instead of waiting for their ids.
 */
export async function getAnswers(teamId: string, after?: Date) {
  const db = await getDb();
  return db.select(getTableColumns(availability)).from(availability).innerJoin(match, eq(match.id, availability.matchId)).where(startingAfter(teamId, after));
}

/** The answers, and who was asked. */
export async function getAnswersAndAsks(teamId: string, after?: Date) {
  const db = await getDb();
  const [answers, asks] = await Promise.all([
    getAnswers(teamId, after),
    db.select(getTableColumns(availabilityRequest)).from(availabilityRequest).innerJoin(match, eq(match.id, availabilityRequest.matchId)).where(startingAfter(teamId, after)),
  ]);
  return { answers, asks };
}

/** Pending schedule-change notices waiting to go out for this team. */
export const getPendingScheduleNotices = cache(async (teamId: string) => {
  const db = await getDb();
  return db.select().from(scheduleNotice).where(eq(scheduleNotice.teamId, teamId));
});
