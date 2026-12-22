import type { Response } from "@/db/schema";

/**
 * A player's own place in a published lineup, as far as their availability
 * page may show it (ADR 0006). Being available and being in the lineup are
 * separate facts: a later Yes never puts anyone back in.
 *
 * Pure, so the page can use it in the browser.
 */
export type PlayerSpot =
  /** In the published lineup. */
  | { state: "playing"; line: string }
  /** Said they can't play after being given this line. The captain may still be looking for a sub. */
  | { state: "gave-up"; line: string }
  /** Gave up a place, and the captain has since published a lineup without them. */
  | { state: "replaced" };

/** They can play again, but only the captain can put them back. */
export function needsCaptain(spot: PlayerSpot | null | undefined, answer: Response | null) {
  return !!spot && spot.state !== "playing" && (answer === "yes" || answer === "maybe");
}

/** What the player should know about their place, next to their answer. Null when there's nothing to add. */
export function spotNote(spot: PlayerSpot | null | undefined, answer: Response | null): string | null {
  if (!spot) return null;
  if (spot.state === "playing") return answer === "no" ? null : `You’re playing ${spot.line}`;
  if (!needsCaptain(spot, answer)) return spot.state === "gave-up" ? `You gave up ${spot.line}` : null;
  const back = answer === "yes" ? "You’re available again" : "You’re available if needed";
  return spot.state === "gave-up"
    ? `${back}. Check with your captain about ${spot.line}`
    : `${back}. The lineup has changed, so check with your captain before you plan on playing`;
}
