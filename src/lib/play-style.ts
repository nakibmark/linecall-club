import { z } from "zod";
import { eq } from "drizzle-orm";
import type { DB } from "@/db";
import { COURT_SIDES, HANDS, person } from "@/db/schema";
import { personOnTeam } from "./guards";

export * from "./play-style-labels";

/** Form value to a play-style field: "" (or missing) clears it to unknown. */
const optional = <T extends readonly [string, ...string[]]>(values: T) =>
  z.preprocess((v) => (v == null || v === "" ? null : v), z.enum(values).nullable());

export const playStyleInput = z.object({
  hand: optional(HANDS),
  courtSide: optional(COURT_SIDES),
});

/**
 * Set a team member's play style. The caller has already checked that the
 * signed-in user captains `teamId`; this proves `personId` is on that team.
 */
export async function setPlayStyle(db: DB, teamId: string, personId: string, input: unknown) {
  const parsed = playStyleInput.safeParse(input);
  if (!parsed.success) return { ok: false as const, error: "Choose left or right, and deuce, ad or both." };
  await personOnTeam(db, teamId, personId);
  await db.update(person).set(parsed.data).where(eq(person.id, personId));
  return { ok: true as const, value: parsed.data };
}
