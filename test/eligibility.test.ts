import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb } from "./db";
import type { DB } from "@/db";
import {
  DEFAULT_CHAMPIONSHIP_RULES,
  DEFAULT_TEAM_SETTINGS,
  lineResult,
  match,
  membership,
  person,
  team,
  type ChampionshipRules,
} from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import {
  classifyLineOutcome,
  countQualifyingMatches,
  emptyStageCounts,
  evaluatePlayerEligibility,
  parseChampionshipRulesForm,
  presetChampionshipRules,
  resolveChampionshipRules,
  teamChampionshipEligibility,
  withDistrictMinimum,
  type MatchAppearance,
} from "@/lib/eligibility";
import { evaluateRatingForStage } from "@/lib/championship-rules";
import { type Candidate, suggestLineup, validateLineup } from "@/lib/lineup";
import { loadMatchContext, publishLineup, saveLineup } from "@/lib/lineup-service";
import { recordResponse } from "@/lib/availability";
import { availableSubs } from "@/lib/match-context";
import { saveLineResults } from "@/lib/results";
import { teamStats } from "@/lib/stats";
import { saveMember } from "@/lib/people";
import { updateEvent } from "@/lib/schedule";
import { rosterFlags } from "@/lib/roster";
import { loadSeason } from "@/lib/season";
import { getFormat } from "@/lib/usta";
import { ymd } from "@/lib/time";

const fmt = getFormat("usta-18-2s3d");
const DAY = 86400_000;

function app(id: string, outcome: MatchAppearance["outcome"], stage: MatchAppearance["stage"] = "local"): MatchAppearance {
  return { matchId: id, stage, outcome, startsAt: new Date("2027-01-10T18:00:00Z") };
}

function cand(name: string, over: Partial<Candidate> = {}): Candidate {
  return {
    personId: name,
    name,
    ntrp: 3.0,
    ratingType: "C",
    prefers: "either",
    answer: "yes",
    matchesPlayed: 2,
    ustaExpires: "2027-12-31",
    onTennisLink: true,
    eligibilityStatus: "normal",
    ...over,
  };
}

describe("championship rule resolution", () => {
  it("resolves USTA/New England preset and preserves legacy playoffMinMatches", () => {
    const ne = presetChampionshipRules("USTA/New England", "Northern Connecticut");
    expect(ne.districts).toMatchObject({ minMatches: 2, maxDefaultsReceived: 1, selfRatedMinMatches: 2, selfRatedMaxDefaultsReceived: 0 });
    expect(ne.sectionals).toMatchObject({ minMatches: 2, maxDefaultsReceived: 1, selfRatedMinMatches: 3, selfRatedMaxDefaultsReceived: 0 });
    expect(ne.nationals).toMatchObject({ minMatches: 3, maxDefaultsReceived: 1, selfRatedMinMatches: 4, selfRatedMaxDefaultsReceived: 0 });

    const legacy = resolveChampionshipRules({
      section: null,
      district: null,
      settings: { ...DEFAULT_TEAM_SETTINGS, playoffMinMatches: 3 },
    });
    expect(legacy.districts.minMatches).toBe(3);
    expect(legacy.districts.selfRatedMinMatches).toBe(3);
  });

  it("falls back to the preset for stored rules that are missing or invalid, keeping the valid parts", () => {
    const stored = {
      earlyStart: true,
      earlyStartAllowsDistricts: "yes",
      districts: { ...DEFAULT_CHAMPIONSHIP_RULES.districts, minMatches: -3 },
      sectionals: { ...DEFAULT_CHAMPIONSHIP_RULES.sectionals, minMatches: 4 },
    } as unknown as ChampionshipRules;
    const rules = resolveChampionshipRules({
      section: null,
      district: null,
      settings: { ...DEFAULT_TEAM_SETTINGS, championshipRules: stored },
    });
    expect(rules).toMatchObject({ earlyStart: true, earlyStartAllowsDistricts: false });
    expect(rules.districts).toEqual(DEFAULT_CHAMPIONSHIP_RULES.districts);
    expect(rules.sectionals.minMatches).toBe(4);
    expect(rules.nationals).toEqual(DEFAULT_CHAMPIONSHIP_RULES.nationals);
  });

  it("only sets a Districts minimum that is a valid count", () => {
    expect(withDistrictMinimum(DEFAULT_CHAMPIONSHIP_RULES, 3)?.districts).toMatchObject({ minMatches: 3, selfRatedMinMatches: 3 });
    expect(withDistrictMinimum(DEFAULT_CHAMPIONSHIP_RULES, 1)?.districts).toMatchObject({ minMatches: 1, selfRatedMinMatches: 2 });
    for (const bad of [-1, 2.5, 500, NaN]) expect(withDistrictMinimum(DEFAULT_CHAMPIONSHIP_RULES, bad)).toBeNull();
  });

  it("parses valid settings form and rejects invalid counts", () => {
    const fd = new FormData();
    fd.set("earlyStart", "on");
    fd.set("earlyStartAllowsDistricts", "on");
    fd.set("districts_minMatches", "3");
    fd.set("districts_maxDefaultsReceived", "1");
    fd.set("districts_selfRatedMinMatches", "3");
    fd.set("districts_selfRatedMaxDefaultsReceived", "0");
    fd.set("sectionals_minMatches", "3");
    fd.set("sectionals_maxDefaultsReceived", "1");
    fd.set("sectionals_selfRatedMinMatches", "4");
    fd.set("sectionals_selfRatedMaxDefaultsReceived", "0");
    fd.set("nationals_minMatches", "3");
    fd.set("nationals_maxDefaultsReceived", "1");
    fd.set("nationals_selfRatedMinMatches", "4");
    fd.set("nationals_selfRatedMaxDefaultsReceived", "0");
    const ok = parseChampionshipRulesForm(fd, DEFAULT_CHAMPIONSHIP_RULES);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.rules.earlyStart).toBe(true);
      expect(ok.rules.earlyStartAllowsDistricts).toBe(true);
      expect(ok.rules.earlyStartAllowsSectionals).toBe(false);
      expect(ok.rules.districts.minMatches).toBe(3);
    }

    fd.set("districts_minMatches", "-1");
    expect(parseChampionshipRulesForm(fd, DEFAULT_CHAMPIONSHIP_RULES)).toMatchObject({ ok: false });
  });
});

describe("match counting (USTA 2.03A(3) & 2.03A(4))", () => {
  it("counts played, retired, and up to 1 default received for computer-rated players; never defaults given", () => {
    const apps = [
      app("m1", "played"),
      app("m2", "default_received"),
      app("m3", "default_received"), // 2nd default received should be ignored
      app("m4", "default_given"),    // never counts
    ];
    const dist = countQualifyingMatches(apps, "C", DEFAULT_CHAMPIONSHIP_RULES.districts);
    expect(dist).toMatchObject({
      qualifying: 2,
      required: 2,
      remaining: 0,
      played: 1,
      defaultsReceived: 2,
      defaultsCounted: 1,
      defaultsIgnored: 1,
      defaultsGiven: 1,
      strictRating: false,
    });
  });

  it("counts retired matches for both winner and loser", () => {
    expect(classifyLineOutcome({ outcome: "won", completion: "retired", byDefault: false })).toBe("retired");
    expect(classifyLineOutcome({ outcome: "lost", completion: "retired", byDefault: false })).toBe("retired");
    expect(classifyLineOutcome({ outcome: "won", completion: "default", byDefault: true })).toBe("default_received");
    expect(classifyLineOutcome({ outcome: "lost", completion: "default", byDefault: true })).toBe("default_given");

    const counts = countQualifyingMatches([app("m1", "retired"), app("m2", "retired")], "S", DEFAULT_CHAMPIONSHIP_RULES.districts);
    expect(counts).toMatchObject({ qualifying: 2, retired: 2, remaining: 0, strictRating: true });
  });

  it("disallows defaults received and requires more matches for Self-Rated (S) and Appealed (A)", () => {
    const apps = [app("m1", "played"), app("m2", "played"), app("m3", "default_received")];
    for (const rt of ["S", "A"]) {
      const dist = countQualifyingMatches(apps, rt, DEFAULT_CHAMPIONSHIP_RULES.districts);
      const sec = countQualifyingMatches(apps, rt, DEFAULT_CHAMPIONSHIP_RULES.sectionals);
      const nat = countQualifyingMatches(apps, rt, DEFAULT_CHAMPIONSHIP_RULES.nationals);
      expect(dist).toMatchObject({ qualifying: 2, required: 2, defaultsCounted: 0, defaultsIgnored: 1 });
      expect(sec).toMatchObject({ qualifying: 2, required: 3, remaining: 1, defaultsCounted: 0 });
      expect(nat).toMatchObject({ qualifying: 2, required: 4, remaining: 2, defaultsCounted: 0 });
    }
  });

  it("counts District and Sectional matches toward Nationals, not toward Districts/Sectionals", () => {
    const apps = [
      app("m1", "played", "local"),
      app("m2", "played", "local"),
      app("d1", "played", "district"),
    ];
    const sec = countQualifyingMatches(apps, "S", DEFAULT_CHAMPIONSHIP_RULES.sectionals);
    const natC = countQualifyingMatches(apps, "C", DEFAULT_CHAMPIONSHIP_RULES.nationals);
    expect(sec.qualifying).toBe(2); // district match does not count toward local-only sectionals
    expect(natC).toMatchObject({ qualifying: 3, required: 3, remaining: 0 });
  });
});

describe("Early Start, Clearly Above, and Dynamic DQ (USTA 2.04B, 2.05B(3))", () => {
  const earlyRules: ChampionshipRules = {
    ...DEFAULT_CHAMPIONSHIP_RULES,
    earlyStart: true,
    earlyStartAllowsDistricts: false,
    earlyStartAllowsSectionals: false,
  };

  it("allows normally bumped Early Start players locally, blocks championships by default, and always blocks Nationals", () => {
    const base = { ntrp: 3.5, ratingType: "C", eligibilityStatus: "early_start_bumped" as const, teamLevel: 3.0 };
    expect(evaluateRatingForStage({ ...base, stage: "local", rules: earlyRules }).eligible).toBe(true);
    expect(evaluateRatingForStage({ ...base, stage: "district", rules: earlyRules }).eligible).toBe(false);
    expect(evaluateRatingForStage({ ...base, stage: "sectional", rules: earlyRules }).eligible).toBe(false);
    expect(evaluateRatingForStage({ ...base, stage: "national", rules: earlyRules }).eligible).toBe(false);

    const allowDistSec: ChampionshipRules = { ...earlyRules, earlyStartAllowsDistricts: true, earlyStartAllowsSectionals: true };
    expect(evaluateRatingForStage({ ...base, stage: "district", rules: allowDistSec }).eligible).toBe(true);
    expect(evaluateRatingForStage({ ...base, stage: "sectional", rules: allowDistSec }).eligible).toBe(true);
    expect(evaluateRatingForStage({ ...base, stage: "national", rules: allowDistSec }).eligible).toBe(false);

    // Non-Early-Start team does not grandfather bumped players even locally.
    expect(evaluateRatingForStage({ ...base, stage: "local", rules: DEFAULT_CHAMPIONSHIP_RULES }).eligible).toBe(false);
  });

  // USTA removed the 2.5-team exception, 2.05B(3)c, from the 2026 National Regulations.
  it("holds bumped players on 2.5 teams to the same rules as every other level", () => {
    const base = { ntrp: 3.0, ratingType: "C", eligibilityStatus: "early_start_bumped" as const, teamLevel: 2.5, rules: earlyRules };
    expect(evaluateRatingForStage({ ...base, stage: "local" }).eligible).toBe(true);
    for (const stage of ["district", "sectional", "national"] as const) {
      expect(evaluateRatingForStage({ ...base, stage }).eligible).toBe(false);
    }
    expect(evaluateRatingForStage({ ...base, eligibilityStatus: "clearly_above", stage: "local" }).eligible).toBe(false);
  });

  it("immediately blocks clearly_above and dynamic_dq across every stage", () => {
    for (const status of ["clearly_above", "dynamic_dq"] as const) {
      for (const stage of ["local", "district", "sectional", "national"] as const) {
        expect(
          evaluateRatingForStage({ ntrp: 3.0, ratingType: "S", eligibilityStatus: status, teamLevel: 3.0, stage, rules: earlyRules }).eligible,
        ).toBe(false);
      }
    }
  });

  it("computes at_risk, ineligible, on_track and eligible across remaining schedule", () => {
    const basePerson = { id: "p1", ntrp: 3.0, ratingType: "C" };
    const baseMs = { ustaExpires: "2027-12-31", onTennisLink: true, eligibilityStatus: "normal" as const };
    const evalWith = (apps: MatchAppearance[], upcomingLocal: number, totalLocal: number) =>
      evaluatePlayerEligibility({
        person: basePerson,
        membership: baseMs,
        teamLevel: 3.0,
        rules: DEFAULT_CHAMPIONSHIP_RULES,
        appearances: apps,
        today: "2027-02-01",
        seasonEnd: "2027-03-31",
        upcomingByStage: { ...emptyStageCounts(), local: upcomingLocal },
        totalByStage: { ...emptyStageCounts(), local: totalLocal },
      });

    // Brand new team with no matches scheduled yet -> on_track (not falsely ineligible)
    expect(evalWith([], 0, 0).districts.status).toBe("on_track");
    // Needs 2 with exactly 2 local left -> at_risk
    expect(evalWith([], 2, 6).districts.status).toBe("at_risk");
    // Needs 2 with only 1 local left -> ineligible (and Nationals blocked because local requirement missed)
    const missed = evalWith([], 1, 6);
    expect(missed.districts.status).toBe("ineligible");
    expect(missed.sectionals.status).toBe("ineligible");
    expect(missed.nationals.status).toBe("ineligible");
    // 2 local played, 0 local left -> Districts & Sectionals eligible, Nationals on_track (can play 1 at Districts/Sectionals)
    const qualified = evalWith([app("m1", "played"), app("m2", "played")], 0, 6);
    expect(qualified.districts.status).toBe("eligible");
    expect(qualified.sectionals.status).toBe("eligible");
    expect(qualified.nationals.status).toBe("on_track");
  });

  it("flags a stage a player can no longer reach, and doesn't repeat an Early Start bump per stage", () => {
    const flagsFor = (opts: { ratingType: string; ntrp?: number; status?: "normal" | "early_start_bumped"; apps: MatchAppearance[]; left: number }) => {
      const p = { id: "p1", ntrp: opts.ntrp ?? 3.0, ratingType: opts.ratingType, phone: "+18605550101", email: "p@example.com", smsOptOut: false, optedOutEmail: null, demo: false };
      const ms = { ustaExpires: "2027-12-31", onTennisLink: true, eligibilityStatus: opts.status ?? ("normal" as const) };
      const eligibility = evaluatePlayerEligibility({
        person: p,
        membership: ms,
        teamLevel: 3.0,
        rules: earlyRules,
        appearances: opts.apps,
        today: "2027-02-01",
        seasonEnd: "2027-03-31",
        upcomingByStage: { ...emptyStageCounts(), local: opts.left },
        totalByStage: { ...emptyStageCounts(), local: 6 },
      });
      return rosterFlags({ level: 3.0 }, p, ms, { today: "2027-02-01", seasonEnd: "2027-03-31", played: 0, required: 2, upcoming: opts.left, eligibility })
        .map((f) => f.text)
        .filter((text) => /Districts|Sectionals|Early Start|year-end/.test(text));
    };
    const two = [app("m1", "played"), app("m2", "played")];
    // Self-rated with 2 of 3: fine for Districts, out of Sectionals.
    expect(flagsFor({ ratingType: "S", apps: two, left: 0 })).toEqual(["Sectionals: Needs 1 more local match (no local matches left)"]);
    // Same shortage at both stages is one flag.
    expect(flagsFor({ ratingType: "C", apps: [], left: 1 })).toEqual(["Districts: Needs 2 more, only 1 local match left"]);
    expect(flagsFor({ ratingType: "C", apps: two, left: 0 })).toEqual([]);
    expect(flagsFor({ ratingType: "C", ntrp: 3.5, status: "early_start_bumped", apps: two, left: 0 })).toEqual([
      "Early Start bump — eligible for local play only, not championships",
    ]);
  });

  it("enforces Early Start and match-count rules in validateLineup and suggestLineup", () => {
    const bumped = cand("Bumped", { ntrp: 3.5, eligibilityStatus: "early_start_bumped", stageQualifying: 2, stageRequired: 2 });
    const dq = cand("DQ", { ntrp: 3.0, ratingType: "S", eligibilityStatus: "dynamic_dq", stageQualifying: 3, stageRequired: 2 });
    const under = cand("Under", { ntrp: 3.0, stageQualifying: 1, stageRequired: 2 });
    const ok = cand("OK", { ntrp: 3.0, stageQualifying: 2, stageRequired: 2 });

    // Local match on Early Start team: bumped gets a warning (not an error); DQ gets an error.
    const localIssues = validateLineup({
      format: fmt,
      teamLevel: 3.0,
      matchDate: "2027-01-15",
      matchStage: "local",
      championshipRules: earlyRules,
      candidates: [bumped, dq, ok],
      slots: { "S1-1": "Bumped", "S2-1": "DQ" },
    });
    expect(localIssues.find((i) => i.slot === "S1-1")?.level).toBe("warning");
    expect(localIssues.find((i) => i.slot === "S2-1")?.level).toBe("error");

    // District match: both bumped and under-played get errors, and suggestLineup skips them.
    const distIssues = validateLineup({
      format: fmt,
      teamLevel: 3.0,
      matchDate: "2027-03-01",
      matchStage: "district",
      championshipRules: earlyRules,
      candidates: [bumped, under, ok],
      slots: { "S1-1": "Bumped", "S2-1": "Under", "D1-1": "OK" },
    });
    expect(distIssues.find((i) => i.slot === "S1-1")?.level).toBe("error");
    expect(distIssues.find((i) => i.slot === "S2-1")?.level).toBe("error");
    expect(distIssues.filter((i) => i.slot === "D1-1" && i.level === "error")).toEqual([]);

    const suggested = Object.values(
      suggestLineup({
        format: fmt,
        teamLevel: 3.0,
        matchDate: "2027-03-01",
        matchStage: "district",
        championshipRules: earlyRules,
        candidates: [bumped, under, ok],
      }),
    ).filter(Boolean);
    expect(suggested).toEqual(["OK"]);
  });
});

describe("database integration & cross-team authorization", () => {
  let db: DB;
  let a: Awaited<ReturnType<typeof seedNct>>;
  let b: Awaited<ReturnType<typeof seedNct>>;

  const championshipReport = async (t: typeof team.$inferSelect, now: Date) =>
    teamChampionshipEligibility(
      t,
      await db.select({ person, membership }).from(membership).innerJoin(person, eq(person.id, membership.personId)).where(eq(membership.teamId, t.id)),
      await loadSeason(db, t.id),
      now,
    );

  beforeEach(async () => {
    db = (await createTestDb()) as DB;
    a = await seedNct(db);
    b = await seedNct(db, { captainEmail: "other@example.com", captainPhone: "+18605550199" });
  });

  it("tracks completed, retired, default received, default given, Early Start bumps, and championship lineups end-to-end", async () => {
    // Enable Early Start on team A.
    const earlyRules: ChampionshipRules = { ...DEFAULT_CHAMPIONSHIP_RULES, earlyStart: true };
    await db
      .update(team)
      .set({ settings: { ...a.team.settings, championshipRules: earlyRules } })
      .where(eq(team.id, a.team.id));

    // Pick 4 players:
    // p0: standard 3.0C
    // p1: self-rated 3.0S
    // p2: Early Start bumped 3.5C
    // p3: dynamically DQ'd 3.0S
    const [p0, p1, p2, p3] = a.players.slice(0, 4);
    await db.update(person).set({ ntrp: 3.0, ratingType: "C" }).where(eq(person.id, p0.id));
    await db.update(person).set({ ntrp: 3.0, ratingType: "S" }).where(eq(person.id, p1.id));
    await db.update(person).set({ ntrp: 3.5, ratingType: "C" }).where(eq(person.id, p2.id));
    await db
      .update(membership)
      .set({ eligibilityStatus: "early_start_bumped" })
      .where(and(eq(membership.teamId, a.team.id), eq(membership.personId, p2.id)));
    await db.update(person).set({ ntrp: 3.0, ratingType: "S" }).where(eq(person.id, p3.id));
    await db
      .update(membership)
      .set({ eligibilityStatus: "dynamic_dq" })
      .where(and(eq(membership.teamId, a.team.id), eq(membership.personId, p3.id)));

    const m1 = a.matches[0];
    const m2 = a.matches[1];
    for (const m of [m1, m2]) {
      for (const p of a.players.slice(0, 8)) {
        await recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "captain" });
      }
    }

    // Match 1 (local): p2 (Early Start bumped) CAN be published locally; p3 (dynamic_dq) CANNOT.
    const badLocal = await publishLineup(db, m1.id, { "S1-1": p3.id }, { acceptOpenings: true, now: new Date(m1.startsAt.getTime() - DAY) });
    expect(badLocal.ok).toBe(false);

    const pub1 = await publishLineup(
      db,
      m1.id,
      { "S1-1": p0.id, "S2-1": p1.id, "D1-1": p2.id, "D1-2": a.players[4].id },
      { acceptOpenings: true, now: new Date(m1.startsAt.getTime() - DAY) },
    );
    expect(pub1.ok).toBe(true);

    // Record results for Match 1:
    // S1 (p0): won by default -> default received (counts for C)
    // S2 (p1): won by default -> default received (does NOT count for S)
    // D1 (p2 + p4): lost by retirement -> counts as played for both!
    const res1 = await saveLineResults(
      db,
      a.team.id,
      m1.id,
      [
        { line: "S1", outcome: "won", score: null, completion: "default" },
        { line: "S2", outcome: "won", score: null, completion: "default" },
        { line: "D1", outcome: "lost", score: "4-6 1-2", completion: "retired" },
      ],
      new Date(m1.startsAt.getTime() + DAY),
    );
    expect(res1).toEqual({ ok: true, saved: 3 });

    // Match 2 (local): p0 plays and wins; p1 plays and loses by default given (0); p2 plays and wins.
    const pub2 = await publishLineup(
      db,
      m2.id,
      { "S1-1": p0.id, "S2-1": p1.id, "D1-1": p2.id, "D1-2": a.players[4].id },
      { acceptOpenings: true, now: new Date(m2.startsAt.getTime() - DAY) },
    );
    expect(pub2.ok).toBe(true);
    await saveLineResults(
      db,
      a.team.id,
      m2.id,
      [
        { line: "S1", outcome: "won", score: "6-2 6-3", completion: "completed" },
        { line: "S2", outcome: "lost", score: null, completion: "default" },
        { line: "D1", outcome: "won", score: "6-4 6-4", completion: "completed" },
      ],
      new Date(m2.startsAt.getTime() + DAY),
    );

    const afterM2 = new Date(m2.startsAt.getTime() + 2 * DAY);
    const [freshTeam] = await db.select().from(team).where(eq(team.id, a.team.id));
    const report = await championshipReport(freshTeam, afterM2);

    // p0 (3.0C): 1 played + 1 default received = 2 -> Eligible for Districts & Sectionals, needs 1 for Nationals.
    const e0 = report.players.get(p0.id)!;
    expect(e0.districts).toMatchObject({ status: "eligible" });
    expect(e0.districts.counts).toMatchObject({ qualifying: 2, played: 1, defaultsCounted: 1 });
    expect(e0.sectionals.status).toBe("eligible");
    expect(e0.nationals).toMatchObject({ status: "on_track" });
    expect(e0.nationals.counts.remaining).toBe(1);

    // p1 (3.0S): 1 default received (ignored for S) + 1 default given (ignored) = 0 qualifying!
    const e1 = report.players.get(p1.id)!;
    expect(e1.districts.counts).toMatchObject({ qualifying: 0, defaultsReceived: 1, defaultsCounted: 0, defaultsIgnored: 1, defaultsGiven: 1 });

    // p2 (Early Start bumped 3.5C): 2 played (1 retired + 1 completed), eligible locally, INELIGIBLE for Districts/Sectionals/Nationals.
    const e2 = report.players.get(p2.id)!;
    expect(e2.localRating.eligible).toBe(true);
    expect(e2.districts.counts).toMatchObject({ qualifying: 2, played: 1, retired: 1 });
    expect(e2.districts.status).toBe("ineligible");
    expect(e2.sectionals.status).toBe("ineligible");
    expect(e2.nationals.status).toBe("ineligible");

    // p3 (dynamic_dq): ineligible everywhere.
    const e3 = report.players.get(p3.id)!;
    expect(e3.localRating.eligible).toBe(false);
    expect(e3.districts.status).toBe("ineligible");

    // Stats: retired match counts in player W/L record, defaults are skipped.
    const stats = teamStats(await loadSeason(db, a.team.id), fmt);
    expect(stats.players.get(p2.id)?.doubles).toEqual({ w: 1, l: 1 });
    expect(stats.players.get(p0.id)?.singles).toEqual({ w: 1, l: 0 }); // default win skipped from W/L
    expect(stats.players.get(p1.id)).toBeUndefined(); // both lines were defaults

    // Roster flags reflect Early Start note without marking p2 locally red.
    const [ms2] = await db.select().from(membership).where(and(eq(membership.teamId, a.team.id), eq(membership.personId, p2.id)));
    const flags2 = rosterFlags(freshTeam, { ...p2, ntrp: 3.5 }, ms2, {
      today: ymd(afterM2, freshTeam.timezone),
      seasonEnd: report.seasonEnd,
      played: 2,
      required: 2,
      upcoming: 2,
      eligibility: e2,
    });
    expect(flags2.some((f) => f.tone === "red")).toBe(false);
    expect(flags2.some((f) => f.tone === "amber" && /Early Start/i.test(f.text))).toBe(true);

    // Create a District match and a National match to test championship lineup publishing.
    const distStart = new Date(afterM2.getTime() + 10 * DAY);
    const [distMatch] = await db
      .insert(match)
      .values({ teamId: a.team.id, kind: "match", stage: "district", startsAt: distStart, homeAway: "away", opponent: "District Final" })
      .returning();
    for (const p of [p0, p1, p2]) {
      await recordResponse(db, { matchId: distMatch.id, personId: p.id, response: "yes", source: "captain" });
    }

    // p2 (Early Start bumped) and p1 (0 qualifying) cannot be published in District match.
    const badDistBumped = await publishLineup(db, distMatch.id, { "S1-1": p2.id }, { acceptOpenings: true, now: afterM2 });
    expect(badDistBumped.ok).toBe(false);
    const badDistUnder = await publishLineup(db, distMatch.id, { "S1-1": p1.id }, { acceptOpenings: true, now: afterM2 });
    expect(badDistUnder.ok).toBe(false);

    // p0 (2 qualifying) CAN be published in District match!
    const okDist = await publishLineup(db, distMatch.id, { "S1-1": p0.id }, { acceptOpenings: true, now: afterM2 });
    expect(okDist.ok).toBe(true);
    await saveLineResults(
      db,
      a.team.id,
      distMatch.id,
      [{ line: "S1", outcome: "won", score: "6-4 6-4", completion: "completed" }],
      new Date(distStart.getTime() + DAY),
    );

    // Now p0 has 2 local + 1 district = 3 qualifying matches -> CAN be published in National match!
    const natStart = new Date(distStart.getTime() + 14 * DAY);
    const [natMatch] = await db
      .insert(match)
      .values({ teamId: a.team.id, kind: "match", stage: "national", startsAt: natStart, homeAway: "away", opponent: "Nationals R1" })
      .returning();
    await recordResponse(db, { matchId: natMatch.id, personId: p0.id, response: "yes", source: "captain" });
    const natCtx = (await loadMatchContext(db, natMatch.id))!;
    const p0Cand = natCtx.candidates.find((c) => c.personId === p0.id)!;
    expect(p0Cand).toMatchObject({ stageQualifying: 3, stageRequired: 3 });
    const okNat = await publishLineup(db, natMatch.id, { "S1-1": p0.id }, { acceptOpenings: true, now: new Date(distStart.getTime() + 2 * DAY) });
    expect(okNat.ok).toBe(true);
  });

  it("suggests only subs who could be put in the lineup for the match's stage", async () => {
    const [ok, under, dq, clearly, offRoster, expired] = a.players;
    for (const p of [ok, under, dq, clearly, offRoster, expired]) {
      await db.update(person).set({ ntrp: 3.0, ratingType: "C" }).where(eq(person.id, p.id));
      await db
        .update(membership)
        .set({ onTennisLink: true, ustaExpires: null, eligibilityStatus: "normal" })
        .where(and(eq(membership.teamId, a.team.id), eq(membership.personId, p.id)));
    }
    const setMember = (id: string, set: Partial<typeof membership.$inferInsert>) =>
      db.update(membership).set(set).where(and(eq(membership.teamId, a.team.id), eq(membership.personId, id)));

    // `ok` and everyone but `under` plays two local matches.
    for (const m of a.matches.slice(0, 2)) {
      for (const p of [ok, dq, clearly, offRoster, expired]) {
        await recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "captain" });
      }
      const pub = await publishLineup(
        db,
        m.id,
        { "S1-1": ok.id, "S2-1": dq.id, "D1-1": clearly.id, "D1-2": offRoster.id, "D2-1": expired.id },
        { acceptOpenings: true, now: new Date(m.startsAt.getTime() - DAY) },
      );
      expect(pub.ok).toBe(true);
    }
    const startsAt = new Date(a.matches[1].startsAt.getTime() + 60 * DAY);
    const [district] = await db
      .insert(match)
      .values({ teamId: a.team.id, kind: "match", stage: "district", startsAt, homeAway: "away", opponent: "District Final" })
      .returning();
    const [local] = await db
      .insert(match)
      .values({ teamId: a.team.id, kind: "match", startsAt, homeAway: "away", opponent: "Local" })
      .returning();
    await setMember(dq.id, { eligibilityStatus: "dynamic_dq" });
    await setMember(clearly.id, { eligibilityStatus: "clearly_above" });
    await setMember(offRoster.id, { onTennisLink: false });
    await setMember(expired.id, { ustaExpires: ymd(new Date(startsAt.getTime() - 7 * DAY), a.team.timezone) });
    for (const m of [district, local]) {
      for (const p of [ok, under, dq, clearly, offRoster, expired]) {
        await recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "captain" });
      }
    }
    const ids = async (m: typeof local) => availableSubs((await loadMatchContext(db, m.id))!).map((p) => p.personId).sort();
    expect(await ids(district)).toEqual([ok.id]);
    expect(await ids(local)).toEqual([ok.id, under.id].sort());
    // Somebody already in the lineup can't sub for it.
    await saveLineup(db, local.id, { "S1-1": under.id });
    expect(await ids(local)).toEqual([ok.id]);
    await saveLineup(db, local.id, {});

    // A bumped player may still sub locally on an Early Start team, but not at Districts.
    await db
      .update(team)
      .set({ settings: { ...a.team.settings, championshipRules: { ...DEFAULT_CHAMPIONSHIP_RULES, earlyStart: true } } })
      .where(eq(team.id, a.team.id));
    await db.update(person).set({ ntrp: 3.5 }).where(eq(person.id, ok.id));
    await setMember(ok.id, { eligibilityStatus: "early_start_bumped" });
    expect(await ids(district)).toEqual([]);
    expect(await ids(local)).toEqual([ok.id, under.id].sort());
  });

  it("warns about a membership that expires before a scheduled championship match", async () => {
    const lastLocal = a.matches.reduce((d, m) => (m.startsAt > d ? m.startsAt : d), a.matches[0].startsAt);
    const districtStart = new Date(lastLocal.getTime() + 30 * DAY);
    await db.insert(match).values({ teamId: a.team.id, kind: "match", stage: "district", startsAt: districtStart, homeAway: "away", opponent: "District Final" });
    await db
      .update(membership)
      .set({ ustaExpires: ymd(new Date(lastLocal.getTime() + 10 * DAY), a.team.timezone) })
      .where(and(eq(membership.teamId, a.team.id), eq(membership.personId, a.players[0].id)));
    const report = await championshipReport(a.team, new Date(a.matches[0].startsAt.getTime() - DAY));
    expect(report.seasonEnd).toBe(ymd(districtStart, a.team.timezone));
    expect(report.players.get(a.players[0].id)!.districts.reasons.some((r) => /before the season ends/.test(r))).toBe(true);
  });

  it("keeps stats and eligibility in step for a default written without a finish type", async () => {
    const m = a.matches[0];
    const p = a.players[0];
    await db.update(person).set({ ntrp: 3.0, ratingType: "C" }).where(eq(person.id, p.id));
    await recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "captain" });
    expect((await publishLineup(db, m.id, { "S1-1": p.id }, { acceptOpenings: true, now: new Date(m.startsAt.getTime() - DAY) })).ok).toBe(true);
    // What the previous release writes while this one is rolling out.
    await db.insert(lineResult).values({ matchId: m.id, line: "S1", outcome: "won", byDefault: true });
    const report = await championshipReport(a.team, new Date(m.startsAt.getTime() + DAY));
    expect(report.players.get(p.id)!.districts.counts).toMatchObject({ played: 0, defaultsReceived: 1 });
    expect(teamStats(await loadSeason(db, a.team.id), fmt).players.get(p.id)).toBeUndefined();
  });

  it("backfills old default-or-retirement results by whether any tennis was scored", async () => {
    const m = a.matches[0];
    const old = [
      ["S1", null, "default", true],
      ["S2", "6-0 6-0", "default", true],
      ["D1", "0-6, 0-6", "default", true],
      ["D2", "4-6 1-2", "retired", false],
      ["D3", "6-0 2-1", "retired", false],
    ] as const;
    await db.insert(lineResult).values(old.map(([line, score]) => ({ matchId: m.id, line, score, outcome: "won" as const, byDefault: true })));
    await db.insert(lineResult).values({ matchId: a.matches[1].id, line: "S1", score: "6-0 6-0", outcome: "won" });
    const updates = readFileSync("drizzle/0011_skinny_eternity.sql", "utf8")
      .split("--> statement-breakpoint")
      .filter((stmt) => /^UPDATE/m.test(stmt));
    expect(updates).toHaveLength(2);
    for (const stmt of updates) await db.execute(sql.raw(stmt));
    const rows = await db.select().from(lineResult).where(eq(lineResult.matchId, m.id));
    expect(Object.fromEntries(rows.map((r) => [r.line, [r.completion, r.byDefault]]))).toEqual(
      Object.fromEntries(old.map(([line, , completion, byDefault]) => [line, [completion, byDefault]])),
    );
    const [played] = await db.select().from(lineResult).where(eq(lineResult.matchId, a.matches[1].id));
    expect(played.completion).toBe("completed");
  });

  it("keeps a match's stage when an edit doesn't include one", async () => {
    const m = a.matches[0];
    await db.update(match).set({ stage: "district" }).where(eq(match.id, m.id));
    const r = await updateEvent(db, a.team.id, m.id, {
      kind: "match", title: null, opponent: m.opponent, homeAway: m.homeAway, venue: m.venue, notes: "New note",
      priceCents: null, priceNote: null, capacity: null, leader: null, startsAt: m.startsAt, endsAt: null, status: "scheduled",
    });
    expect(r.ok).toBe(true);
    const [after] = await db.select().from(match).where(eq(match.id, m.id));
    expect(after).toMatchObject({ stage: "district", notes: "New note" });
  });

  it("enforces database check constraints on stage, completion, and eligibility_status", async () => {
    await expect(
      db.execute(
        sql`insert into match (team_id, kind, stage, starts_at, home_away, opponent)
            values (${a.team.id}, 'match', 'worlds', '2027-05-01T18:00:00Z', 'home', 'Test')`,
      ),
    ).rejects.toThrow();

    await expect(
      db.execute(
        sql`update membership set eligibility_status = 'banned'
            where team_id = ${a.team.id} and person_id = ${a.players[0].id}`,
      ),
    ).rejects.toThrow();

    await expect(
      db.execute(
        sql`insert into line_result (match_id, line, outcome, completion)
            values (${a.matches[0].id}, 'S1', 'won', 'walkover')`,
      ),
    ).rejects.toThrow();
  });

  it("rejects cross-team writes for eligibilityStatus, match stage, and result completion", async () => {
    // Captain of team A cannot update team B's player eligibilityStatus.
    await expect(
      saveMember(
        db,
        a.team.id,
        b.players[0].id,
        { ntrp: 3.0, ratingType: "C", utr: null, hand: null, courtSide: null },
        { role: "player", prefers: "either", ustaExpires: null, onTennisLink: true, active: true, statusNote: null, eligibilityStatus: "dynamic_dq" },
      ),
    ).rejects.toThrow(/isn't on this team/);

    // Captain of team A cannot update team B's match stage.
    await expect(
      updateEvent(db, a.team.id, b.matches[0].id, {
        kind: "match",
        stage: "district",
        title: null,
        opponent: b.matches[0].opponent,
        homeAway: b.matches[0].homeAway,
        venue: b.matches[0].venue,
        notes: null,
        priceCents: null,
        priceNote: null,
        capacity: null,
        leader: null,
        startsAt: b.matches[0].startsAt,
        endsAt: null,
        status: "scheduled",
      }),
    ).rejects.toThrow(/isn't on this team/);

    // Captain of team A cannot save completion results for team B's match.
    const r = await saveLineResults(
      db,
      a.team.id,
      b.matches[0].id,
      [{ line: "S1", outcome: "won", score: "6-0 6-0", completion: "retired" }],
      new Date(b.matches[0].startsAt.getTime() + DAY),
    );
    expect(r).toMatchObject({ ok: false, error: /isn't on this team/ });
  });
});
