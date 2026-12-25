import { and, eq, inArray, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { lineResult, lineup, match, scheduleNotice, team, type LineCompletion } from "@/db/schema";
import { lineCompletionSchema } from "./eligibility";
import { getFormat } from "./usta";

export type LineEntry = {
  line: string;
  outcome: "won" | "lost" | null;
  score: string | null;
  byDefault?: boolean;
  completion?: LineCompletion;
};

/** Loose check on a score string like "6-3 4-6 10-8" or "6-4, 7-6(5)". Empty is allowed. */
export function validScore(score: string) {
  return /^(\d{1,2}-\d{1,2}(\(\d{1,2}\))?)([ ,]+\d{1,2}-\d{1,2}(\(\d{1,2}\))?){0,2}$/.test(score.trim());
}

/**
 * Save per-line results for a team's match. Results need a published lineup
 * (domain-model invariant). Clearing a line's outcome removes its result.
 * Note: corrections overwrite for now; result revisions come with score entry (Phase 5).
 */
export async function saveLineResults(db: DB, teamId: string, matchId: string, entries: LineEntry[], now = new Date()) {
  const [found] = await db
    .select({ match, formatKey: team.formatKey, publishedAt: lineup.publishedAt })
    .from(match)
    .innerJoin(team, eq(team.id, match.teamId))
    .leftJoin(lineup, eq(lineup.matchId, match.id))
    .where(eq(match.id, matchId));
  if (!found || found.match.teamId !== teamId) return { ok: false as const, error: "That match isn't on this team." };
  if (found.match.kind !== "match") return { ok: false as const, error: "Only matches have results." };
  if (!found.publishedAt) return { ok: false as const, error: "Publish the lineup before entering results." };
  if (found.match.startsAt > now) return { ok: false as const, error: "Results can be entered once the match has started." };
  const lines = new Set(getFormat(found.formatKey).lines.map((l) => l.key));
  for (const e of entries) {
    if (!lines.has(e.line)) return { ok: false as const, error: `${e.line} isn't a line in this format.` };
    if (e.score && !validScore(e.score)) return { ok: false as const, error: `${e.line}: enter the score like 6-3 4-6 10-8.` };
    if (e.completion !== undefined && !lineCompletionSchema.safeParse(e.completion).success) {
      return { ok: false as const, error: `${e.line}: invalid finish type.` };
    }
  }
  // The last entry for a line wins, so each line is written once.
  const byLine = [...new Map(entries.map((e) => [e.line, e])).values()];
  const cleared = byLine.filter((e) => !e.outcome).map((e) => e.line);
  const rows = byLine.flatMap((e) => {
    if (!e.outcome) return [];
    const completion: LineCompletion = e.completion ?? (e.byDefault ? "default" : "completed");
    return [{ matchId, line: e.line, outcome: e.outcome, score: e.score || null, byDefault: completion === "default", completion, updatedAt: now }];
  });
  const saved = rows.length;
  await db.transaction(async (tx) => {
    await tx.select({ id: match.id }).from(match).where(eq(match.id, matchId)).for("update");
    if (cleared.length) await tx.delete(lineResult).where(and(eq(lineResult.matchId, matchId), inArray(lineResult.line, cleared)));
    if (rows.length) {
      await tx.insert(lineResult).values(rows).onConflictDoUpdate({
        target: [lineResult.matchId, lineResult.line],
        set: {
          outcome: sql`excluded.outcome`,
          score: sql`excluded.score`,
          byDefault: sql`excluded.by_default`,
          completion: sql`excluded.completion`,
          updatedAt: sql`excluded.updated_at`,
        },
      });
    }
    if (saved && found.match.status === "scheduled") {
      await tx.update(match).set({ status: "played" }).where(eq(match.id, matchId));
      await tx.delete(scheduleNotice).where(eq(scheduleNotice.matchId, matchId));
    }
  });
  return { ok: true as const, saved };
}
