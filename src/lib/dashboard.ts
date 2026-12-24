import type { LineupSlot, Match, Response } from "@/db/schema";
import type { Format } from "./usta";
import type { MatchOutcome } from "./stats";
import { eventName } from "./events";
import { shortWhen } from "./time";

export type CaptainAction = { tone: "red" | "amber" | "blue"; text: string; href: string; cta: string };

type MatchProgress = { match: Match; published: boolean; outcome: MatchOutcome };

export function scoreAction({ match, published, outcome }: MatchProgress, format: Format, now: Date) {
  if (match.kind !== "match" || match.status === "cancelled" || match.startsAt > now || !published) return null;
  if (outcome.entered === format.lines.length) return "Results";
  return outcome.entered ? "Finish scores" : "Enter scores";
}

export type AnswerCounts = { yes: number; maybe: number; no: number; none: number };

export function countAnswers(rosterIds: string[], answers: { personId: string; response: Response }[]): AnswerCounts {
  const c = { yes: 0, maybe: 0, no: 0, none: 0 };
  const by = new Map(answers.map((a) => [a.personId, a.response]));
  for (const id of rosterIds) c[by.get(id) ?? "none"]++;
  return c;
}

/**
 * The captain's to-do list on the Overview, computed from real data. Each
 * item links to the screen where it gets resolved.
 */
export function captainActions(input: {
  teamId: string;
  tz: string;
  now: Date;
  format: Format;
  nextMatch?: Match;
  nextMatchCounts?: AnswerCounts;
  nextMatchPublished: boolean;
  nextMatchSlots: Pick<LineupSlot, "line" | "personId" | "confirmation">[];
  nameOf: (personId: string) => string;
  /** The player's current answer for the next match. Someone who gave up a spot may have changed their mind. */
  answerOf?: (personId: string) => Response | null;
  results: MatchProgress[];
  pendingBroadcasts: { title: string; pending: number }[];
  ineligiblePlayers: number;
  /** Automatic requests are off, and nobody has been asked about the next match though it's close enough. */
  nextMatchNotAsked?: boolean;
  /** Names of active players who opted out of every message. */
  optedOut?: string[];
}): CaptainAction[] {
  const { teamId, tz, now, nextMatch: m, nextMatchCounts: c } = input;
  const out: CaptainAction[] = [];
  const base = `/teams/${teamId}`;
  if (m && c) {
    // The Overview shows these under the next match's heading, so they don't repeat its name.
    // An empty court comes before anything that's only unanswered or unfinished.
    for (const s of input.nextMatchSlots.filter((x) => x.confirmation === "declined")) {
      const answer = input.answerOf?.(s.personId);
      out.push(
        answer === "yes" || answer === "maybe"
          ? { tone: "red", text: `${input.nameOf(s.personId)} gave up ${s.line} but ${answer === "maybe" ? "can play if needed" : "can play again"}`, href: `${base}/lineup/${m.id}`, cta: "Fill the spot" }
          : { tone: "red", text: `${input.nameOf(s.personId)} dropped out of ${s.line}`, href: `${base}/lineup/${m.id}`, cta: "Find a sub" },
      );
    }
  }
  const needScores = input.results.filter(
    (r) =>
      r.match.startsAt <= now &&
      r.match.kind === "match" &&
      r.match.status !== "cancelled" &&
      r.outcome.entered < input.format.lines.length &&
      now.getTime() - r.match.startsAt.getTime() < 60 * 86400_000,
  );
  for (const r of needScores.slice(-2).reverse()) {
    const action = scoreAction(r, input.format, now);
    const match = `${shortWhen(r.match.startsAt, tz)} ${eventName(r.match)}`;
    out.push({
      tone: "blue",
      text: action ? match : `${match} · Publish the lineup to enter scores`,
      href: `${base}/lineup/${r.match.id}${action ? "#results" : ""}`,
      cta: action ?? "Open lineup",
    });
  }
  if (m && c) {
    if (!input.nextMatchPublished) {
      const days = (m.startsAt.getTime() - now.getTime()) / 86400_000;
      out.push({ tone: days <= 3 ? "red" : "blue", text: `The lineup isn't published yet`, href: `${base}/lineup/${m.id}`, cta: "Build lineup" });
    }
    if (input.nextMatchNotAsked) out.push({ tone: "amber", text: "Players haven't been asked who can play", href: `${base}/availability?ask=auto`, cta: "Review requests" });
    else if (c.none) out.push({ tone: "amber", text: `${c.none} player${c.none === 1 ? " hasn't" : "s haven't"} answered yet`, href: `${base}/availability?event=${m.id}`, cta: "Follow up" });
    if (c.maybe) out.push({ tone: "amber", text: `${c.maybe} “if needed” answer${c.maybe === 1 ? "" : "s"}`, href: `${base}/availability?event=${m.id}`, cta: "Review" });
  }
  if (input.optedOut?.length) {
    const [first, ...rest] = input.optedOut;
    out.push({ tone: "red", text: `${rest.length ? `${input.optedOut.length} players` : first} opted out of messages, so contact ${rest.length ? "them" : first.split(" ")[0]} yourself`, href: `${base}/roster#opted-out`, cta: "See roster" });
  }
  for (const b of input.pendingBroadcasts.slice(0, 2)) {
    out.push({ tone: "blue", text: `${b.pending} haven't responded to “${b.title}”`, href: `${base}/communications`, cta: "Nudge" });
  }
  if (input.ineligiblePlayers) {
    out.push({ tone: "amber", text: `${input.ineligiblePlayers} roster player${input.ineligiblePlayers === 1 ? " has" : "s have"} an eligibility issue`, href: `${base}/roster`, cta: "Check roster" });
  }
  return out;
}
