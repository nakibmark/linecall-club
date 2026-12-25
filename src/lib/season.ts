import { asc, eq } from "drizzle-orm";
import type { DB } from "@/db";
import { readAll } from "@/db/read-all";
import { lineResult, lineup, lineupSlot, match, type Match } from "@/db/schema";

/**
 * All of a team's events with their lineups and results. Records, eligibility
 * and lineups are all worked out from these, so load them once and pass them
 * on. Everything is found through the team, so nothing waits for match ids.
 */
export async function loadSeason(db: DB, teamId: string) {
  const [events, lineupRows, results] = await readAll(db, [
    () => db.select().from(match).where(eq(match.teamId, teamId)).orderBy(asc(match.startsAt)),
    () => db
      .select({ lineup, slot: lineupSlot })
      .from(lineup)
      .innerJoin(match, eq(match.id, lineup.matchId))
      .leftJoin(lineupSlot, eq(lineupSlot.lineupId, lineup.id))
      .where(eq(match.teamId, teamId)),
    () => db
      .select({ result: lineResult })
      .from(lineResult)
      .innerJoin(match, eq(match.id, lineResult.matchId))
      .where(eq(match.teamId, teamId)),
  ]);
  return {
    events,
    lineups: [...new Map(lineupRows.map((r) => [r.lineup.id, r.lineup])).values()],
    slots: lineupRows.flatMap((r) => r.slot ?? []),
    results: results.map((r) => r.result),
  };
}

export type Season = Awaited<ReturnType<typeof loadSeason>>;

/** Only matches count toward records and eligibility, and not cancelled ones. */
export function countedMatches({ events }: Pick<Season, "events">): Match[] {
  return events.filter((e) => e.kind === "match" && e.status !== "cancelled");
}

/** Who was down to play each line: published lineups, without anyone who gave up their spot. */
export function publishedSlots({ lineups, slots }: Pick<Season, "lineups" | "slots">) {
  const matchOf = new Map(lineups.filter((l) => l.publishedAt).map((l) => [l.id, l.matchId]));
  return slots.flatMap((s) => {
    const matchId = matchOf.get(s.lineupId);
    return matchId && s.confirmation !== "declined" ? [{ ...s, matchId }] : [];
  });
}
