import { timingSafeEqual } from "node:crypto";
import { TZDate } from "@date-fns/tz";
import { and, eq, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { broadcastRecipient, lineup, lineupSlot, match, membership, person, team, type Response } from "@/db/schema";
import { seedNct, type SeedPlayer } from "@/db/seed-data";
import { issueToken, recordResponse, sendAsks, setSlotConfirmation } from "./availability";
import { saveBroadcast } from "./broadcast";
import { suggestLineup } from "./lineup";
import { loadMatchContext, publishLineup } from "./lineup-service";
import { saveLineResults } from "./results";
import { ymd } from "./time";

/**
 * Demo mode: friends open a shared link (/demo/<DEMO_CODE>), press one button,
 * and get their own sandbox copy of a USTA team with themselves as captain.
 *
 * Isolation: each visitor is a new made-up person (person.demo) who captains
 * only their own new team (team.demo), so the normal team-scoped checks keep
 * them out of every real team. Messages for demo teams never reach Twilio or
 * Resend (see notifyPerson). Demo people are never matched to real people by
 * phone or email. `npm run demo:wipe` deletes all of it.
 */

type Env = Readonly<Record<string, string | undefined>>;

/** The demo is off unless DEMO_CODE is set (at least 8 characters). */
export function demoCode(env: Env = process.env): string | null {
  const code = env.DEMO_CODE?.trim();
  return code && code.length >= 8 ? code : null;
}

export function demoCodeMatches(given: string, env: Env = process.env): boolean {
  const code = demoCode(env);
  if (!code) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(code);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Backstop against someone scripting the button: at most this many demo teams exist at once. */
export function demoTeamCap(env: Env = process.env): number {
  const n = Number(env.DEMO_MAX_TEAMS);
  return Number.isInteger(n) && n > 0 ? n : 100;
}

export async function demoTeamCount(db: DB) {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(team).where(eq(team.demo, true));
  return row?.n ?? 0;
}

const DAY = 86400_000;
const TZ = "America/New_York";

/** A local evening or weekend time `days` from today, in the team's zone. */
function dayAt(now: Date, days: number, hour: number, minute = 0) {
  const d = new TZDate(now.getTime() + days * DAY, TZ);
  return new Date(new TZDate(d.getFullYear(), d.getMonth(), d.getDate(), hour, minute, TZ).getTime());
}

/** The demo's team. */
export const DEMO_TEAM = {
  name: "Ace Angels",
  league: "2027 NCT Adult 18 & Over Women",
  flight: "3.0 Adult Women",
  gender: "women",
} as const;

/**
 * Made-up players, with the same deliberate eligibility problems as the NCT
 * seed. Two lefties, and Gwen's side and Nora's hand and side are left unset
 * so the demo shows "not set" next to real values.
 */
export const DEMO_PLAYERS: readonly SeedPlayer[] = [
  { name: "Dana Reyes", ntrp: 3.0, ratingType: "C", prefers: "singles", hand: "right", courtSide: "deuce" },
  { name: "Tina Becker", ntrp: 3.0, ratingType: "C", prefers: "either", hand: "right", courtSide: "ad" },
  { name: "Priya Patel", ntrp: 3.0, ratingType: "S", prefers: "doubles", hand: "left", courtSide: "ad" },
  { name: "Karen Liu", ntrp: 2.5, ratingType: "C", prefers: "doubles", hand: "right", courtSide: "deuce" },
  { name: "Chloe Walsh", ntrp: 3.0, ratingType: "C", prefers: "singles", hand: "right", courtSide: "both" },
  { name: "Megan Donnelly", ntrp: 3.0, ratingType: "C", prefers: "doubles", hand: "right", courtSide: "ad" },
  { name: "Sara Okafor", ntrp: 3.0, ratingType: "C", prefers: "either", hand: "left", courtSide: "deuce" },
  { name: "Jenna Ferraro", ntrp: 2.5, ratingType: "C", prefers: "doubles", hand: "right", courtSide: "deuce" },
  { name: "Beth Carter", ntrp: 3.0, ratingType: "C", prefers: "either", hand: "right", courtSide: "both" },
  { name: "Lucia Ortega", ntrp: 3.0, ratingType: "C", prefers: "doubles", hand: "right", courtSide: "ad" },
  // Rated above the team level: not eligible on a 3.0 team.
  { name: "Paula Nguyen", ntrp: 3.5, ratingType: "C", prefers: "singles", hand: "right", courtSide: "deuce" },
  // USTA membership lapses this month.
  { name: "Gwen Hall", ntrp: 3.0, ratingType: "C", prefers: "either", hand: "right", ustaExpires: "2026-12-31" },
  // Not on the league roster yet.
  { name: "Nora Brooks", ntrp: 3.0, ratingType: "S", prefers: "doubles", onTennisLink: false },
];

// Answers per player, in DEMO_PLAYERS order. y = yes, m = maybe, n = no, . = none.
const PAST_ANSWERS = "yyyyyyyyyymny.";
const NEXT_ANSWERS = "yymyyny.ymyyy";
const LATER_ANSWERS = "y.n.my..y..y.";

const RESULTS: ("won" | "lost")[][] = [
  ["won", "lost", "won", "won", "lost"],
  ["lost", "lost", "won", "lost", "won"],
  ["won", "won", "won", "lost", "won"],
];
const SCORES: Record<"won" | "lost", string[]> = {
  won: ["6-3 6-4", "7-5 6-2", "6-4 3-6 10-7", "6-1 6-3"],
  lost: ["4-6 3-6", "6-7(4) 4-6", "6-3 4-6 8-10", "2-6 5-7"],
};

function answerAt(pattern: string, i: number): Response | null {
  const c = pattern[i];
  return c === "y" ? "yes" : c === "m" ? "maybe" : c === "n" ? "no" : null;
}

async function answerAll(db: DB, matchId: string, players: { id: string }[], pattern: string) {
  for (const [i, p] of players.entries()) {
    const response = answerAt(pattern, i);
    if (response) await recordResponse(db, { matchId, personId: p.id, response, source: i % 3 === 0 ? "sms" : "web" });
  }
}

async function publishSuggested(db: DB, matchId: string, at: Date) {
  const ctx = (await loadMatchContext(db, matchId))!;
  const slots = suggestLineup({
    format: ctx.format,
    teamLevel: ctx.team.level,
    matchDate: ymd(ctx.match.startsAt, ctx.team.timezone),
    candidates: ctx.candidates,
  });
  const r = await publishLineup(db, matchId, slots, { now: at });
  if (!r.ok) throw new Error(`Demo lineup didn't validate: ${r.errors.map((e) => e.message).join("; ")}`);
  return slots;
}

/**
 * A new demo captain with a team mid-season: three played matches with
 * results, one upcoming match with a published lineup, answers coming in for
 * the next ones, a practice, and a sent announcement. Built through the same
 * domain functions the app uses, so the data obeys the app's rules.
 */
export async function createDemoTeam(db: DB, now = new Date()) {
  const [captain] = await db
    .insert(person)
    .values({ name: "Demo Captain", ntrp: 3.0, ratingType: "C", channel: "email", demo: true })
    .returning();

  const opponents = ["Sample Team A", "Sample Team B", "Sample Team C", "Sample Team D"];
  const offsets = [-23, -16, -9, 3, 10, 17, 24, 31];
  const schedule = offsets.map((days, i) => ({
    startsAt: dayAt(now, days, i % 2 ? 13 : 19, i % 2 ? 0 : 30),
    opponent: opponents[i % opponents.length],
    homeAway: (i % 2 ? "away" : "home") as "home" | "away",
  }));
  const seed = await seedNct(db, { captainId: captain.id, demo: true, schedule, team: DEMO_TEAM, players: DEMO_PLAYERS });
  const { team: t, players, matches } = seed;
  // Mid-season, so its captain approved automatic requests long ago.
  await db.update(team).set({ autoAsksSince: new Date(now.getTime() - 30 * DAY) }).where(eq(team.id, t.id));

  // Played matches: answers, a published lineup, everyone confirmed, results.
  for (const [i, m] of matches.slice(0, 3).entries()) {
    await answerAll(db, m.id, players, PAST_ANSWERS);
    const slots = await publishSuggested(db, m.id, new Date(m.startsAt.getTime() - 4 * DAY));
    for (const pid of new Set(Object.values(slots).filter((x): x is string => !!x))) {
      await setSlotConfirmation(db, m.id, pid, "confirmed", "web");
    }
    const lines = Object.keys(slots).filter((k) => k.endsWith("-1")).map((k) => k.split("-")[0]);
    await saveLineResults(
      db,
      t.id,
      m.id,
      lines.map((line, j) => {
        const outcome = RESULTS[i][j % 5];
        return { line, outcome, score: SCORES[outcome][(i + j) % 4], byDefault: false };
      }),
      now,
    );
  }

  // Upcoming: asks out for the next two weeks, answers coming in.
  const [next, after, later] = matches.slice(3, 6);
  await sendAsks(db, t.id, { now: new Date(now.getTime() - 2 * DAY) });
  await answerAll(db, next.id, players, NEXT_ANSWERS);
  await answerAll(db, after.id, players, LATER_ANSWERS);
  await answerAll(db, later.id, players, "y...y...y....");
  await publishSuggested(db, next.id, new Date(now.getTime() - DAY));
  const [nl] = await db.select().from(lineup).where(eq(lineup.matchId, next.id));
  const nextSlots = await db.select().from(lineupSlot).where(eq(lineupSlot.lineupId, nl.id));
  // Confirm the way players do, so their answer becomes yes too.
  for (const s of nextSlots.filter((_, i) => i % 3 !== 2)) {
    await setSlotConfirmation(db, next.id, s.personId, "confirmed", "web");
  }

  await db.insert(match).values({
    teamId: t.id,
    kind: "practice",
    title: "Doubles drills",
    startsAt: dayAt(now, 6, 19),
    endsAt: dayAt(now, 6, 21),
    homeAway: "home",
    venue: "Home club",
    leader: "Club pro",
    priceCents: 1500,
    capacity: 8,
  });

  const { broadcast: b } = await saveBroadcast(
    db,
    t.id,
    {
      kind: "announcement",
      title: "Season kickoff",
      body: "Welcome to the Ace Angels! Answer the availability asks when they come in, and check the lineup the Wednesday before each match.",
      channels: ["sms", "email"],
      createdBy: captain.id,
    },
    { intent: "send", now: new Date(now.getTime() - 20 * DAY) },
  );
  const recipients = await db.select().from(broadcastRecipient).where(eq(broadcastRecipient.broadcastId, b.id));
  for (const [i, r] of recipients.entries()) {
    if (i % 4 === 3) continue;
    const at = new Date(now.getTime() - (19 - (i % 5)) * DAY);
    await db
      .update(broadcastRecipient)
      .set({ openedAt: at, ...(i % 3 ? { answer: "ack", answeredAt: at } : {}) })
      .where(eq(broadcastRecipient.id, r.id));
  }

  return { team: t, captain, players, matches };
}

/**
 * A one-tap link as one of the demo team's players, so the demo captain can see
 * the player side. Only for demo teams the caller captains (checked by the caller)
 * and only for made-up players on that team.
 */
export async function demoPlayerLink(db: DB, teamId: string, now = new Date()) {
  const [t] = await db.select().from(team).where(eq(team.id, teamId));
  if (!t?.demo) throw new Error("Only demo teams have a player preview.");
  const [p] = await db
    .select({ id: person.id })
    .from(membership)
    .innerJoin(person, eq(person.id, membership.personId))
    .where(and(eq(membership.teamId, teamId), eq(membership.role, "player"), eq(membership.active, true), eq(person.demo, true)))
    .orderBy(person.name)
    .limit(1);
  if (!p) throw new Error("This demo team has no players left.");
  return issueToken(db, { kind: "availability", personId: p.id, teamId, expiresAt: new Date(now.getTime() + 7 * DAY) });
}

/**
 * Delete every demo team and demo person (and, by cascade, their matches,
 * answers, lineups, broadcasts, tokens, sessions and memberships). Real teams
 * and people are untouched. Returns what was removed.
 */
export async function wipeDemoData(db: DB) {
  return db.transaction(async (tx) => {
    const teams = await tx.delete(team).where(eq(team.demo, true)).returning({ id: team.id });
    const people = await tx.delete(person).where(eq(person.demo, true)).returning({ id: person.id });
    return { teams: teams.length, people: people.length };
  });
}
