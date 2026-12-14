import { z } from "zod";
import { eq } from "drizzle-orm";
import type { DB } from "@/db";
import { COURT_SIDES, HANDS, person, type CourtSide, type Hand } from "@/db/schema";
import { personOnTeam } from "./guards";

/**
 * A player's dominant hand and preferred doubles side. Both are optional:
 * null means "not known yet", which is different from any value.
 */
export type PlayStyle = { hand: Hand | null; courtSide: CourtSide | null };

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

const HAND_LABEL: Record<Hand, string> = { right: "Right-handed", left: "Left-handed" };
const SIDE_LABEL: Record<CourtSide, string> = { deuce: "Deuce side", ad: "Ad side", both: "Either side" };
const HAND_SHORT: Record<Hand, string> = { right: "Righty", left: "Lefty" };
const SIDE_SHORT: Record<CourtSide, string> = { deuce: "Deuce", ad: "Ad", both: "Either" };

export const handLabel = (h: Hand | null) => (h ? HAND_LABEL[h] : "Hand not set");
export const sideLabel = (s: CourtSide | null) => (s ? SIDE_LABEL[s] : "Side not set");

/** Compact label for tables and lineup cards, e.g. "Lefty · Ad". Empty when nothing is known. */
export function playStyleShort(p: PlayStyle) {
  return [p.hand ? HAND_SHORT[p.hand] : null, p.courtSide ? SIDE_SHORT[p.courtSide] : null].filter(Boolean).join(" · ");
}

/**
 * A note about how two doubles partners fit by side, or null when they fit
 * or we don't know enough. Advice only: never blocks a lineup.
 */
export function pairSideNote(a: PlayStyle, b: PlayStyle): string | null {
  if (!a.courtSide || !b.courtSide) return null;
  if (a.courtSide === b.courtSide && a.courtSide !== "both")
    return `Both prefer the ${a.courtSide} side`;
  return null;
}
