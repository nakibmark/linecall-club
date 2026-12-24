import type { EventKind, Match } from "@/db/schema";

const DURATION_MINUTES: Record<EventKind, number> = {
  match: 120,
  practice: 90,
  clinic: 90,
  social: 60,
};

/** Elapsed minutes, even across midnight or a daylight saving transition. */
export function defaultEventEnd(kind: EventKind, start: Date) {
  return new Date(start.getTime() + DURATION_MINUTES[kind] * 60_000);
}

export const KIND_LABEL: Record<EventKind, string> = {
  match: "Match",
  practice: "Practice",
  clinic: "Clinic",
  social: "Social",
};

type EventLike = Pick<Match, "kind" | "title" | "opponent" | "homeAway">;

/** "vs Sample Team A" for matches, the title (or kind) for everything else. */
export function eventName(m: EventLike) {
  if (m.kind === "match") return `vs ${m.opponent}`;
  return m.title || KIND_LABEL[m.kind];
}

/** Long form used in messages: "vs Sample Team A (home)" or "Practice: Drills night". */
export function eventLine(m: EventLike) {
  if (m.kind === "match") return `vs ${m.opponent} (${m.homeAway === "home" ? "home" : "away"})`;
  return m.title ? `${KIND_LABEL[m.kind]}: ${m.title}` : KIND_LABEL[m.kind];
}

export function formatPrice(cents: number | null | undefined) {
  if (cents == null) return null;
  if (cents === 0) return "Free";
  return `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;
}

export function isMatch(m: { kind: EventKind }) {
  return m.kind === "match";
}

/** An event can't end before it starts. Null when the times are fine. */
export function eventTimesError(startsAt: Date, endsAt: Date | null) {
  return endsAt && endsAt <= startsAt ? "The end time must be after the start." : null;
}
