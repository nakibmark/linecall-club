import { and, eq } from "drizzle-orm";
import type { DB } from "@/db";
import { lineResult, match, type LineCompletion } from "@/db/schema";
import { lineCompletionSchema } from "./eligibility";
import { loadMatchContext } from "./lineup-service";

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
  const ctx = await loadMatchContext(db, matchId);
  if (!ctx || ctx.team.id !== teamId) return { ok: false as const, error: "That match isn't on this team." };
  if (ctx.match.kind !== "match") return { ok: false as const, error: "Only matches have results." };
  if (!ctx.lineup?.publishedAt) return { ok: false as const, error: "Publish the lineup before entering results." };
  if (ctx.match.startsAt > now) return { ok: false as const, error: "Results can be entered once the match has started." };
  const lines = new Set(ctx.format.lines.map((l) => l.key));
  for (const e of entries) {
    if (!lines.has(e.line)) return { ok: false as const, error: `${e.line} isn't a line in this format.` };
    if (e.score && !validScore(e.score)) return { ok: false as const, error: `${e.line}: enter the score like 6-3 4-6 10-8.` };
    if (e.completion !== undefined && !lineCompletionSchema.safeParse(e.completion).success) {
      return { ok: false as const, error: `${e.line}: invalid finish type.` };
    }
  }
  let saved = 0;
  await db.transaction(async (tx) => {
    for (const e of entries) {
      if (!e.outcome) {
        await tx.delete(lineResult).where(and(eq(lineResult.matchId, matchId), eq(lineResult.line, e.line)));
        continue;
      }
      const completion: LineCompletion = e.completion ?? (e.byDefault ? "default" : "completed");
      const values = {
        outcome: e.outcome,
        score: e.score || null,
        byDefault: completion === "default",
        completion,
        updatedAt: now,
      };
      await tx
        .insert(lineResult)
        .values({ matchId, line: e.line, ...values })
        .onConflictDoUpdate({ target: [lineResult.matchId, lineResult.line], set: values });
      saved++;
    }
    if (saved && ctx.match.status === "scheduled") await tx.update(match).set({ status: "played" }).where(eq(match.id, matchId));
  });
  return { ok: true as const, saved };
}
