import { TZDate } from "@date-fns/tz";
import type { DB } from "./index";
import { eq } from "drizzle-orm";
import { match, membership, person, team, DEFAULT_TEAM_SETTINGS, type CourtSide, type Hand } from "./schema";

/**
 * Test data for the pilot: USTA New England, Northern Connecticut,
 * 2027 NCT Adult 18 & Over Men, 3.0. Team Riverbend Aces.
 *
 * Player names, phones (555-01xx, reserved for fiction) and emails are made
 * up. Opponents are placeholders: paste the real schedule from TennisLink.
 * A few players are deliberately ineligible to exercise the rule checks.
 */
export const NCT_PLAYERS = [
  { name: "Dan Reyes", ntrp: 3.0, ratingType: "C", prefers: "singles" },
  { name: "Tom Becker", ntrp: 3.0, ratingType: "C", prefers: "either" },
  { name: "Raj Patel", ntrp: 3.0, ratingType: "S", prefers: "doubles" },
  { name: "Kevin Liu", ntrp: 2.5, ratingType: "C", prefers: "doubles" },
  { name: "Chris Walsh", ntrp: 3.0, ratingType: "C", prefers: "singles" },
  { name: "Mike Donnelly", ntrp: 3.0, ratingType: "C", prefers: "doubles" },
  { name: "Sam Okafor", ntrp: 3.0, ratingType: "C", prefers: "either" },
  { name: "Joe Ferraro", ntrp: 2.5, ratingType: "C", prefers: "doubles" },
  { name: "Ben Carter", ntrp: 3.0, ratingType: "C", prefers: "either" },
  { name: "Luis Ortega", ntrp: 3.0, ratingType: "C", prefers: "doubles" },
  // Rated above the team level: not eligible on a 3.0 team (NCT 2.2).
  { name: "Paul Nguyen", ntrp: 3.5, ratingType: "C", prefers: "singles" },
  // USTA membership lapses before the season (NCT 2.3.1).
  { name: "Greg Hall", ntrp: 3.0, ratingType: "C", prefers: "either", ustaExpires: "2026-12-31" },
  // Not on the TennisLink roster yet (NCT 2.3.3).
  { name: "Nate Brooks", ntrp: 3.0, ratingType: "S", prefers: "doubles", onTennisLink: false },
] as const;

export type SeedPlayer = {
  name: string;
  ntrp: number;
  ratingType: string;
  prefers: "singles" | "doubles" | "either";
  ustaExpires?: string;
  onTennisLink?: boolean;
  hand?: Hand;
  courtSide?: CourtSide;
};

// Winter 2027 season. Fri by 8 pm, Sat/Sun 8 am to 5 pm (NCT 2.8.3).
export const NCT_MATCHES = [
  { date: [2027, 1, 8, 19, 30], opponent: "Sample Team A", homeAway: "home" },
  { date: [2027, 1, 16, 15, 0], opponent: "Sample Team B", homeAway: "away" },
  { date: [2027, 1, 24, 13, 0], opponent: "Sample Team C", homeAway: "home" },
  { date: [2027, 1, 29, 20, 0], opponent: "Sample Team D", homeAway: "away" },
  { date: [2027, 2, 6, 11, 0], opponent: "Sample Team A", homeAway: "away" },
  { date: [2027, 2, 14, 14, 0], opponent: "Sample Team B", homeAway: "home" },
  { date: [2027, 2, 26, 19, 0], opponent: "Sample Team C", homeAway: "away" },
  { date: [2027, 3, 6, 16, 0], opponent: "Sample Team D", homeAway: "home" },
] as const;

export async function seedNct(
  db: DB,
  opts: {
    captainId?: string;
    captainName?: string;
    captainEmail?: string;
    captainPhone?: string;
    /** Mark the team and every person it creates as demo data (see src/lib/demo.ts). */
    demo?: boolean;
    /** Replace the fixed winter 2027 schedule (the demo uses dates around today). */
    schedule?: { startsAt: Date; opponent: string; homeAway: "home" | "away" }[];
    /** Replace the team's name and league labels (the demo uses its own team). */
    team?: { name: string; league: string; flight: string; gender: "men" | "women" };
    /** Replace the made-up players (same shape as NCT_PLAYERS). */
    players?: readonly SeedPlayer[];
  } = {},
) {
  const tz = "America/New_York";
  const demo = opts.demo ?? false;
  const [t] = await db
    .insert(team)
    .values({
      name: opts.team?.name ?? "Riverbend Aces",
      section: "USTA/New England",
      district: "Northern Connecticut",
      league: opts.team?.league ?? "2027 NCT Adult 18 & Over Men",
      flight: opts.team?.flight ?? "3.0 Adult Men 1/5",
      gender: opts.team?.gender ?? "men",
      level: 3.0,
      timezone: tz,
      homeVenue: "Home club",
      settings: { ...DEFAULT_TEAM_SETTINGS, matchFee: 30 },
      demo,
    })
    .returning();

  const [captain] = opts.captainId
    ? await db.select().from(person).where(eq(person.id, opts.captainId))
    : await db
    .insert(person)
    .values({
      name: opts.captainName ?? "Demo Captain",
      email: opts.captainEmail ?? "captain@example.com",
      phone: opts.captainPhone ?? "+18605550100",
      ntrp: 3.0,
      ratingType: "C",
      channel: "email",
      demo,
    })
    .returning();
  await db.insert(membership).values({ teamId: t.id, personId: captain.id, role: "captain" });

  const players = [];
  for (const [i, pl] of (opts.players ?? NCT_PLAYERS).entries()) {
    const n = String(i + 1).padStart(2, "0");
    const [p] = await db
      .insert(person)
      .values({
        name: pl.name,
        ntrp: pl.ntrp,
        ratingType: pl.ratingType,
        phone: `+186055501${n}`,
        email: `${pl.name.toLowerCase().replace(/\s+/g, ".")}@example.com`,
        channel: "sms",
        hand: ("hand" in pl && pl.hand) || null,
        courtSide: ("courtSide" in pl && pl.courtSide) || null,
        demo,
      })
      .returning();
    await db.insert(membership).values({
      teamId: t.id,
      personId: p.id,
      prefers: pl.prefers,
      ustaExpires: ("ustaExpires" in pl && pl.ustaExpires) || "2027-12-31",
      onTennisLink: "onTennisLink" in pl ? pl.onTennisLink !== false : true,
    });
    players.push(p);
  }

  const schedule =
    opts.schedule ??
    NCT_MATCHES.map((m) => {
      const [y, mo, d, h, mi] = m.date;
      return { startsAt: new Date(new TZDate(y, mo - 1, d, h, mi, tz).getTime()), opponent: m.opponent, homeAway: m.homeAway };
    });
  const matches = await db
    .insert(match)
    .values(
      schedule.map((m) => ({
        teamId: t.id,
        startsAt: m.startsAt,
        opponent: m.opponent,
        homeAway: m.homeAway,
        venue: m.homeAway === "home" ? "Home club" : null,
      })),
    )
    .returning();

  return { team: t, captain, players, matches };
}
