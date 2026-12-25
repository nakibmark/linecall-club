import { and, eq, ne } from "drizzle-orm";
import type { DB } from "@/db";
import { lineResult, match, type LineCompletion, type LineResult, type Match } from "@/db/schema";
import { effectiveCompletion } from "./eligibility";
import { countedMatches, publishedSlots, type Season } from "./season";
import type { Format } from "./usta";

export type MatchOutcome = { won: number; lost: number; entered: number; result: "W" | "L" | null };

/**
 * A team match is won by taking a majority of the lines (3 of 5 in the
 * 2 singles + 3 doubles format). Undecided until a majority is reached.
 */
export function matchOutcome(format: Format, results: Pick<LineResult, "line" | "outcome">[]): MatchOutcome {
  const lines = new Set(format.lines.map((l) => l.key));
  const mine = results.filter((r) => lines.has(r.line));
  const won = mine.filter((r) => r.outcome === "won").length;
  const lost = mine.filter((r) => r.outcome === "lost").length;
  const majority = Math.floor(format.lines.length / 2) + 1;
  return { won, lost, entered: mine.length, result: won >= majority ? "W" : lost >= majority ? "L" : null };
}

export type PlayerRecord = {
  singles: { w: number; l: number };
  doubles: { w: number; l: number };
  /** Oldest first, e.g. ["W","W","L"]. */
  form: ("W" | "L")[];
  /** Line results with the match they belong to, newest first. */
  history: {
    match: Match;
    line: string;
    outcome: "won" | "lost";
    score: string | null;
    completion: LineCompletion;
    partnerId?: string;
  }[];
};

export function emptyRecord(): PlayerRecord {
  return { singles: { w: 0, l: 0 }, doubles: { w: 0, l: 0 }, form: [], history: [] };
}

export function totals(r: PlayerRecord) {
  const w = r.singles.w + r.doubles.w;
  const l = r.singles.l + r.doubles.l;
  return { w, l, pct: w + l ? w / (w + l) : null };
}

function recordOf(outcomes: MatchOutcome[]) {
  const record = { w: 0, l: 0, linesWon: 0, linesLost: 0 };
  for (const o of outcomes) {
    if (o.result === "W") record.w++;
    if (o.result === "L") record.l++;
    record.linesWon += o.won;
    record.linesLost += o.lost;
  }
  return record;
}

/** The team's record and how many matches it has, for when nothing else about the season is needed. */
export async function seasonRecord(db: DB, teamId: string, format: Format) {
  const rows = await db
    .select({ matchId: match.id, line: lineResult.line, outcome: lineResult.outcome })
    .from(match)
    .leftJoin(lineResult, eq(lineResult.matchId, match.id))
    .where(and(eq(match.teamId, teamId), eq(match.kind, "match"), ne(match.status, "cancelled")));
  const byMatch = [...Map.groupBy(rows, (r) => r.matchId).values()].map((lines) =>
    matchOutcome(format, lines.flatMap(({ line, outcome }) => (line && outcome ? [{ line, outcome }] : []))));
  return { record: recordOf(byMatch), matches: byMatch.length };
}

/** Every match result for the team plus each player's line record, from published lineups. */
export function teamStats(season: Season, format: Format) {
  const slots = publishedSlots(season);
  const published = new Set(season.lineups.filter((l) => l.publishedAt).map((l) => l.matchId));
  const perMatch = countedMatches(season).map((m) => {
    const res = season.results.filter((r) => r.matchId === m.id);
    return { match: m, published: published.has(m.id), results: res, outcome: matchOutcome(format, res) };
  });
  const record = recordOf(perMatch.map((pm) => pm.outcome));

  const players = new Map<string, PlayerRecord>();
  for (const pm of perMatch) {
    for (const r of pm.results) {
      const completion = effectiveCompletion(r);
      if (completion === "default") continue; // nobody played a defaulted line
      const onLine = slots.filter((s) => s.matchId === pm.match.id && s.line === r.line);
      for (const s of onLine) {
        const rec = players.get(s.personId) ?? emptyRecord();
        const bucket = r.line.startsWith("S") ? rec.singles : rec.doubles;
        if (r.outcome === "won") bucket.w++;
        else bucket.l++;
        rec.form.push(r.outcome === "won" ? "W" : "L");
        rec.history.unshift({
          match: pm.match,
          line: r.line,
          outcome: r.outcome,
          score: r.score,
          completion,
          partnerId: onLine.find((o) => o.personId !== s.personId)?.personId,
        });
        players.set(s.personId, rec);
      }
    }
  }
  return { perMatch, record, players };
}

/** Our past results against one opponent (for scouting without outside data). */
export function headToHead(perMatch: ReturnType<typeof teamStats>["perMatch"], opponent: string, before: Date) {
  const key = opponent.trim().toLowerCase();
  return perMatch.filter((p) => p.match.opponent.trim().toLowerCase() === key && p.match.startsAt < before && p.outcome.entered);
}
