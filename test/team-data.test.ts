import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "./db";
import { lineResult, lineup, lineupSlot, match, membership, session } from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import { captainOf, getSignedIn } from "@/lib/auth";
import { claimAsks, recordResponse } from "@/lib/availability";
import { subscriptions } from "@/lib/calendar/subscriptions";
import { matchAppearances } from "@/lib/eligibility";
import { LineupConflictError, lineupDrafts, lineupNoticeStatus, loadMatchContext, publishLineup, saveLineup, saveLineupDraft } from "@/lib/lineup-service";
import { rosterWithAnswers } from "@/lib/match-context";
import { rosterTeams } from "@/lib/people";
import { saveLineResults } from "@/lib/results";
import { loadSeason } from "@/lib/season";
import { seasonRecord, teamStats } from "@/lib/stats";
import { getAnswers, getAnswersAndAsks, getTeam } from "@/lib/team-data";
import { hashToken } from "@/lib/tokens";
import { getFormat } from "@/lib/usta";

// The team pages find everything through the team instead of through ids they
// loaded first, so each of these has to stay inside that team by itself.

const DAY = 86400_000;
const fmt = getFormat("usta-18-2s3d");
let db: Awaited<ReturnType<typeof createTestDb>>;
let a: Awaited<ReturnType<typeof seedNct>>;
let b: Awaited<ReturnType<typeof seedNct>>;

vi.mock("@/db", () => ({ getDb: async () => db }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "mine" }) }) }));

/** Runs `work` and counts the statements it sends. */
async function statements(work: () => Promise<unknown>) {
  const query = vi.spyOn(db.$client, "query");
  await work();
  const count = query.mock.calls.length;
  query.mockRestore();
  return count;
}

beforeEach(async () => {
  vi.stubEnv("AUTH_PROVIDER", "legacy");
  db = await createTestDb();
  a = await seedNct(db, { captainEmail: "captain@example.com" });
  b = await seedNct(db, { captainEmail: "other@example.com", captainPhone: "+18605550199" });
  await db.insert(session).values({ tokenHash: hashToken("mine"), personId: a.captain.id, expiresAt: new Date(Date.now() + DAY) });
  return () => vi.unstubAllEnvs();
});

describe("who is signed in", () => {
  it("brings the teams they're active on, in one query, and nobody else's", async () => {
    const second = await seedNct(db, { captainId: a.captain.id, players: [] });
    const left = await seedNct(db, { captainId: a.captain.id, players: [] });
    await db.update(membership).set({ active: false }).where(eq(membership.teamId, left.team.id));
    let me: Awaited<ReturnType<typeof getSignedIn>> = null;
    expect(await statements(async () => (me = await getSignedIn()))).toBe(1);
    expect(me!.person.id).toBe(a.captain.id);
    expect(me!.teams.map((x) => x.team.id).sort()).toEqual([a.team.id, second.team.id].sort());
  });

  it("gives a team only to its captains", async () => {
    expect((await captainOf(a.team.id))?.team.id).toBe(a.team.id);
    expect(await captainOf(b.team.id)).toBeNull();
    expect(await getTeam(b.team.id)).toBeNull();
    expect(await captainOf("not-a-team")).toBeNull();
    await db.update(membership).set({ role: "player" }).where(eq(membership.personId, a.captain.id));
    expect(await captainOf(a.team.id)).toBeNull();
    expect((await getSignedIn())!.teams).toHaveLength(1);
  });

  it("is nobody once the session has expired, and has no teams before joining one", async () => {
    await db.delete(membership).where(eq(membership.personId, a.captain.id));
    expect(await getSignedIn()).toMatchObject({ person: { id: a.captain.id }, teams: [] });
    await db.update(session).set({ expiresAt: new Date(Date.now() - 1) });
    expect(await getSignedIn()).toBeNull();
  });
});

describe("what a team page loads", () => {
  const before = (m: { startsAt: Date }) => new Date(m.startsAt.getTime() - DAY);

  async function play(t: typeof a) {
    const [m] = t.matches;
    const [p, q] = t.players;
    for (const x of [p, q]) await recordResponse(db, { matchId: m.id, personId: x.id, response: "yes", source: "captain" });
    await claimAsks(db, [{ matchId: t.matches[1].id, personId: p.id }], before(m));
    await saveLineupDraft(db, t.team.id, m.id, null, { "S1-1": p.id }, { name: "What if" });
    expect((await publishLineup(db, m.id, { "S1-1": p.id, "S2-1": q.id }, { now: before(m), acceptOpenings: true })).ok).toBe(true);
    await saveLineResults(db, t.team.id, m.id, [{ line: "S1", outcome: "won", score: "6-1 6-1" }], new Date(m.startsAt.getTime() + DAY));
    return { m, p, q };
  }

  it("is only that team's", async () => {
    await play(a);
    const { m, p } = await play(b);
    const season = await loadSeason(db, b.team.id);
    expect(new Set(season.events.map((e) => e.teamId))).toEqual(new Set([b.team.id]));
    expect(season.lineups.map((l) => l.matchId)).toEqual([m.id]);
    expect(season.slots.map((s) => s.lineupId)).toEqual([season.lineups[0].id, season.lineups[0].id]);
    expect(season.results.map((r) => r.matchId)).toEqual([m.id]);

    const { answers, asks } = await getAnswersAndAsks(b.team.id);
    expect(answers.map((x) => x.matchId)).toEqual([m.id, m.id]);
    expect(asks).toMatchObject([{ matchId: b.matches[1].id, personId: p.id }]);
    const later = await getAnswersAndAsks(b.team.id, m.startsAt);
    expect([later.answers.length, later.asks.length]).toEqual([0, 1]);
    expect(await getAnswers(b.team.id)).toEqual(answers);

    const roster = await rosterWithAnswers(db, b.team.id, m.id);
    expect(roster.filter((r) => r.answer)).toHaveLength(2);
    expect(new Set(roster.map((r) => r.membership.teamId))).toEqual(new Set([b.team.id]));
    expect([...(await rosterTeams(db, b.team.id)).keys()].sort()).toEqual([b.captain, ...b.players].map((x) => x.id).sort());
  });

  it("finds nothing for another team's match", async () => {
    const { m } = await play(b);
    expect(await lineupDrafts(db, b.team.id, m.id)).toHaveLength(1);
    expect((await lineupNoticeStatus(db, b.team.id, m.id))?.rows).toHaveLength(b.players.length + 1);
    expect(await lineupDrafts(db, a.team.id, m.id)).toEqual([]);
    expect(await lineupNoticeStatus(db, a.team.id, m.id)).toBeNull();
    // Somebody on both teams has answered for the other one's match.
    const [shared] = b.players;
    await db.insert(membership).values({ teamId: a.team.id, personId: shared.id });
    const roster = await rosterWithAnswers(db, a.team.id, m.id);
    expect(roster.map((r) => r.person.id)).toContain(shared.id);
    expect(roster.filter((r) => r.answer)).toEqual([]);
    expect(await subscriptions(db, { captainId: a.captain.id, teamId: b.team.id })).toBeNull();
  });

  it("credits only players who kept their spot, in published lineups, for matches that are on", async () => {
    const { m, p, q } = await play(a);
    const [, unpublished, cancelled] = a.matches;
    await db.update(lineupSlot).set({ confirmation: "declined" }).where(eq(lineupSlot.personId, q.id));
    await saveLineup(db, unpublished.id, { "S1-1": p.id });
    await publishLineup(db, cancelled.id, { "S1-1": p.id }, { now: before(m), acceptOpenings: true });
    await db.insert(lineResult).values([
      { matchId: m.id, line: "S2", outcome: "lost" },
      { matchId: unpublished.id, line: "S1", outcome: "lost" },
      { matchId: cancelled.id, line: "S1", outcome: "lost" },
    ]);
    await db.update(match).set({ status: "cancelled" }).where(eq(match.id, cancelled.id));
    const season = await loadSeason(db, a.team.id);
    const stats = teamStats(season, fmt);
    expect([...stats.players].map(([id, r]) => [id, r.singles])).toEqual([[p.id, { w: 1, l: 0 }]]);
    expect(stats.perMatch.map((x) => x.match.id)).toEqual(a.matches.filter((x) => x.id !== cancelled.id).map((x) => x.id));
    expect([...matchAppearances(season).byPerson].map(([id, played]) => [id, played.map((x) => x.matchId)])).toEqual([[p.id, [m.id]]]);
    expect((await seasonRecord(db, a.team.id, fmt)).record).toEqual(stats.record);
  });

  it("keeps the sidebar's record the same as the full stats", async () => {
    await play(a);
    const [, m] = a.matches;
    await publishLineup(db, m.id, { "S1-1": a.players[0].id }, { now: before(m), acceptOpenings: true });
    await saveLineResults(db, a.team.id, m.id, fmt.lines.map((l) => ({ line: l.key, outcome: "lost" as const, score: null })), new Date(m.startsAt.getTime() + DAY));
    const stats = teamStats(await loadSeason(db, a.team.id), fmt);
    expect(stats.record).toEqual({ w: 0, l: 1, linesWon: 1, linesLost: 5 });
    expect(await seasonRecord(db, a.team.id, fmt)).toEqual({ record: stats.record, matches: a.matches.length });
  });
});

describe("saving several rows at once", () => {
  it("swaps two players and fills a spot, keeping confirmations", async () => {
    const [m] = a.matches;
    const [p, q, r] = a.players;
    await saveLineup(db, m.id, { "S1-1": p.id, "S2-1": q.id });
    const { lineup: l } = (await loadMatchContext(db, m.id))!;
    await db.update(lineupSlot).set({ confirmation: "confirmed" }).where(eq(lineupSlot.personId, p.id));
    await saveLineup(db, m.id, { "S1-1": q.id, "S2-1": p.id, "D1-1": r.id }, { expectedRevision: 1 });
    const slots = await db.select().from(lineupSlot).where(eq(lineupSlot.lineupId, l!.id));
    expect(Object.fromEntries(slots.map((s) => [`${s.line}-${s.position}`, [s.personId, s.confirmation]]))).toEqual({
      "S1-1": [q.id, "pending"], "S2-1": [p.id, "confirmed"], "D1-1": [r.id, "pending"],
    });
    expect((await db.select().from(lineup))[0].revision).toBe(2);
  });

  it("refuses a player who has left the team", async () => {
    const [m] = a.matches;
    const [gone] = a.players;
    await db.update(membership).set({ active: false }).where(eq(membership.personId, gone.id));
    await expect(saveLineup(db, m.id, { "S1-1": gone.id })).rejects.toThrow(LineupConflictError);
    await expect(saveLineupDraft(db, a.team.id, m.id, null, { "S1-1": gone.id }, { name: "What if" })).rejects.toThrow(LineupConflictError);
    expect(await db.select().from(lineup)).toEqual([]);
  });

  it("takes the last entry for a line, and clears the ones without an outcome", async () => {
    const [m] = a.matches;
    await publishLineup(db, m.id, { "S1-1": a.players[0].id }, { now: new Date(m.startsAt.getTime() - DAY), acceptOpenings: true });
    const after = new Date(m.startsAt.getTime() + DAY);
    const won = (line: string, score: string) => ({ line, outcome: "won" as const, score });
    expect(await saveLineResults(db, a.team.id, m.id, [won("S1", "6-0 6-0"), won("S2", "6-1 6-1"), won("S1", "6-2 6-2")], after)).toEqual({ ok: true, saved: 2 });
    expect(await saveLineResults(db, a.team.id, m.id, [won("S1", "6-3 6-3"), { line: "S2", outcome: null, score: null }], after)).toEqual({ ok: true, saved: 1 });
    expect(await db.select({ line: lineResult.line, score: lineResult.score }).from(lineResult)).toEqual([{ line: "S1", score: "6-3 6-3" }]);
  });
});
