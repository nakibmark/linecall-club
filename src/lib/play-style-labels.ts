/**
 * Play-style labels and the doubles-side note. Kept apart from play-style.ts
 * (Zod, Drizzle, writes) because the lineup builder runs this in the browser.
 */
import type { CourtSide, Hand } from "@/db/schema";

/**
 * A player's dominant hand and preferred doubles side. Both are optional:
 * null means "not known yet", which is different from any value.
 */
export type PlayStyle = { hand: Hand | null; courtSide: CourtSide | null };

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
