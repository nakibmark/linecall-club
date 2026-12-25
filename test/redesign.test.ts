import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "./db";
import type { DB } from "@/db";
import { broadcast, broadcastRecipient, delivery, lineResult, match } from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import { remindNow } from "@/lib/availability";
import {
  answerBroadcast,
  broadcastDetail,
  markBroadcastOpened,
  pendingBroadcasts,
  pingNonResponders,
  saveBroadcast,
  sendBroadcast,
  sendDueBroadcasts,
  teamBroadcasts,
} from "@/lib/broadcast";
import { eventOnTeam, personOnTeam } from "@/lib/guards";
import { loadMatchContext, publishLineup } from "@/lib/lineup-service";
import { suggestLineup } from "@/lib/lineup";
import { saveLineResults, validScore } from "@/lib/results";
import { matchOutcome, teamStats } from "@/lib/stats";
import { rosterCsv } from "@/lib/roster";
import { loadSeason } from "@/lib/season";
import { captainActions, scoreAction } from "@/lib/dashboard";
import { getFormat } from "@/lib/usta";
import { ymd } from "@/lib/time";

const fmt = getFormat("usta-18-2s3d");
const DAY = 86400_000;
let db: DB;
let a: Awaited<ReturnType<typeof seedNct>>;
let b: Awaited<ReturnType<typeof seedNct>>;

beforeEach(async () => {
  db = (await createTestDb()) as DB;
  a = await seedNct(db);
  b = await seedNct(db, { captainEmail: "other@example.com", captainPhone: "+18605550199" });
});

/** The URL token inside the last message sent to an address. */
async function lastToken(to: string) {
  const rows = await db.select().from(delivery).where(eq(delivery.to, to));
  const last = rows.sort((x, y) => +x.createdAt - +y.createdAt).at(-1)!;
  return last.body.match(/\/r\/([A-Za-z0-9_-]{22})/)![1];
}

describe("matchOutcome", () => {
  it("is decided by a majority of lines, undecided before", () => {
    expect(matchOutcome(fmt, [])).toMatchObject({ result: null, entered: 0 });
    const won3 = ["S1", "S2", "D1"].map((line) => ({ line, outcome: "won" as const }));
    expect(matchOutcome(fmt, won3)).toMatchObject({ won: 3, lost: 0, result: "W" });
    expect(matchOutcome(fmt, [...won3.slice(0, 2), { line: "D1", outcome: "lost" }, { line: "D2", outcome: "lost" }])).toMatchObject({ result: null });
    expect(matchOutcome(fmt, ["S1", "D1", "D2"].map((line) => ({ line, outcome: "lost" as const })))).toMatchObject({ result: "L" });
  });
});

describe("validScore", () => {
  it("accepts common score formats and rejects junk", () => {
    for (const s of ["6-3 6-4", "6-3, 4-6, 10-8", "7-6(5) 6-0", "6-0"]) expect(validScore(s)).toBe(true);
    for (const s of ["won", "6-3 6-4 6-2 6-1", "=1+1"]) expect(validScore(s)).toBe(false);
  });
});

describe("cross-team guards", () => {
  it("rejects another team's event and player", async () => {
    await expect(eventOnTeam(db, a.team.id, b.matches[0].id)).rejects.toThrow(/isn't on this team/);
    await expect(personOnTeam(db, a.team.id, b.players[0].id)).rejects.toThrow(/isn't on this team/);
    await expect(eventOnTeam(db, a.team.id, a.matches[0].id)).resolves.toMatchObject({ id: a.matches[0].id });
  });

  it("remindNow ignores another team's event", async () => {
    const now = new Date(b.matches[0].startsAt.getTime() - 5 * DAY);
    expect(await remindNow(db, a.team.id, b.matches[0].id, { now })).toEqual({ messages: 0 });
    expect((await remindNow(db, a.team.id, a.matches[0].id, { now: new Date(a.matches[0].startsAt.getTime() - 5 * DAY) })).messages).toBe(14);
  });
});

describe("results and stats", () => {
  async function publishFor(team: typeof a, i = 0) {
    const m = team.matches[i];
    const before = new Date(m.startsAt.getTime() - 2 * DAY);
    const { recordResponse } = await import("@/lib/availability");
    for (const p of team.players.slice(0, 10)) await recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "captain" });
    const ctx = (await loadMatchContext(db, m.id))!;
    const slots = suggestLineup({ format: ctx.format, teamLevel: ctx.team.level, matchDate: ymd(m.startsAt, ctx.team.timezone), candidates: ctx.candidates });
    const r = await publishLineup(db, m.id, slots, before);
    expect(r.ok).toBe(true);
    return { m, slots };
  }

  it("only offers score entry for started matches with a published lineup", async () => {
    const { m } = await publishFor(a);
    const [published, unpublished] = teamStats(await loadSeason(db, a.team.id), fmt).perMatch;
    expect(scoreAction(published, fmt, new Date(+m.startsAt - 1))).toBeNull();
    expect(scoreAction(published, fmt, m.startsAt)).toBe("Enter scores");
    expect(scoreAction(unpublished, fmt, unpublished.match.startsAt)).toBeNull();
    expect(scoreAction({ ...published, match: { ...m, status: "cancelled" } }, fmt, m.startsAt)).toBeNull();
  });

  it("needs a published lineup and the team's own match", async () => {
    const after = new Date(a.matches[0].startsAt.getTime() + DAY);
    const entry = [{ line: "S1", outcome: "won" as const, score: "6-1 6-1", byDefault: false }];
    expect(await saveLineResults(db, a.team.id, a.matches[0].id, entry, after)).toMatchObject({ ok: false, error: /Publish the lineup/ });
    await publishFor(a);
    expect(await saveLineResults(db, b.team.id, a.matches[0].id, entry, after)).toMatchObject({ ok: false, error: /isn't on this team/ });
    expect(await saveLineResults(db, a.team.id, a.matches[0].id, [{ ...entry[0], score: "great" }], after)).toMatchObject({ ok: false });
    expect(await saveLineResults(db, a.team.id, a.matches[0].id, entry, after)).toEqual({ ok: true, saved: 1 });
    expect(await db.select().from(lineResult)).toHaveLength(1);
  });

  it("credits line results to the players in the published lineup", async () => {
    const { m, slots } = await publishFor(a);
    const after = new Date(m.startsAt.getTime() + DAY);
    await saveLineResults(
      db,
      a.team.id,
      m.id,
      fmt.lines.map((l, i) => ({ line: l.key, outcome: i < 3 ? ("won" as const) : ("lost" as const), score: null, byDefault: false })),
      after,
    );
    const stats = teamStats(await loadSeason(db, a.team.id), fmt);
    expect(stats.record).toMatchObject({ w: 1, l: 0, linesWon: 3, linesLost: 2 });
    expect(stats.players.get(slots["S1-1"]!)?.singles).toEqual({ w: 1, l: 0 });
    expect(stats.players.get(slots["D3-2"]!)?.doubles).toEqual({ w: 0, l: 1 });
    const [played] = await db.select().from(match).where(eq(match.id, m.id));
    expect(played.status).toBe("played");
  });
});

describe("broadcasts", () => {
  const survey = { kind: "survey" as const, title: "Practice night?", body: "", channels: ["sms" as const, "email" as const], options: ["Tue", "Wed"] };

  it("sends once per person on each chosen channel, and tracks opens and answers", async () => {
    const r = await saveBroadcast(db, a.team.id, survey, { intent: "send" });
    expect(r.sent).toBe(14);
    const recipients = await db.select().from(broadcastRecipient).where(eq(broadcastRecipient.broadcastId, r.broadcast.id));
    expect(recipients).toHaveLength(14);
    const dan = a.players[0];
    expect(recipients.find((x) => x.personId === dan.id)!.channels.sort()).toEqual(["email", "sms"]);

    // Sending again (retry, double click) reaches nobody twice.
    await expect(sendBroadcast(db, a.team.id, r.broadcast.id)).rejects.toThrow(/already sent/);

    const token = await lastToken(dan.phone!);
    expect(await markBroadcastOpened(db, token)).toBe(true);
    await expect(answerBroadcast(db, token, "Fri")).rejects.toThrow(/choices/);
    await answerBroadcast(db, token, "Wed");
    const d = (await broadcastDetail(db, r.broadcast.id))!;
    expect(d.summary).toMatchObject({ reached: 14, opened: 1, responded: 1, tally: { Wed: 1 } });
    expect(d.recipients.find((x) => x.person.id === dan.id)!.state).toBe("responded");
  });

  it("keeps teams apart", async () => {
    const r = await saveBroadcast(db, a.team.id, survey, { intent: "send" });
    await expect(pingNonResponders(db, b.team.id, r.broadcast.id)).rejects.toThrow(/not found/);
    await expect(sendBroadcast(db, b.team.id, r.broadcast.id)).rejects.toThrow();
    await expect(saveBroadcast(db, b.team.id, survey, { id: r.broadcast.id, intent: "draft" })).rejects.toThrow();
    await expect(
      saveBroadcast(db, a.team.id, { kind: "rsvp", title: "RSVP", body: "", channels: ["sms"], matchId: b.matches[0].id }, { intent: "draft" }),
    ).rejects.toThrow(/isn't on this team/);
  });

  it("nudges only non-responders", async () => {
    const r = await saveBroadcast(db, a.team.id, survey, { intent: "send" });
    await answerBroadcast(db, await lastToken(a.players[0].phone!), "Tue");
    const p = await pingNonResponders(db, a.team.id, r.broadcast.id);
    expect(p.pinged).toBe(13);
  });

  it("sends scheduled broadcasts once, when due", async () => {
    const at = new Date("2027-01-02T14:00:00Z");
    const { broadcast: row } = await saveBroadcast(
      db,
      a.team.id,
      { kind: "newsletter", title: "Week 1", body: "Hello team", channels: ["email"], includeSchedule: true, scheduledFor: at },
      { intent: "schedule" },
    );
    expect(row.status).toBe("scheduled");
    expect(await sendDueBroadcasts(db, new Date(at.getTime() - 1000))).toEqual({ sent: 0, failed: 0 });
    expect(await sendDueBroadcasts(db, at)).toEqual({ sent: 1, failed: 0 });
    expect(await sendDueBroadcasts(db, at)).toEqual({ sent: 0, failed: 0 });
    const [b2] = await db.select().from(broadcast).where(eq(broadcast.id, row.id));
    expect(b2.status).toBe("sent");
    const emails = await db.select().from(delivery).where(eq(delivery.kind, "broadcast"));
    expect(emails.every((e) => e.channel === "email")).toBe(true);
    expect(emails[0].body).toMatch(/Coming up:\n- .*vs Sample Team A/);
  });

  it("RSVP pushes record answers through the normal availability flow", async () => {
    const m = a.matches[0];
    const now = new Date(m.startsAt.getTime() - 5 * DAY);
    const r = await saveBroadcast(db, a.team.id, { kind: "rsvp", title: "RSVP", body: "", channels: ["sms"], matchId: m.id }, { intent: "send", now });
    expect(r.sent).toBe(14); // every sample player has a phone
    const d = (await broadcastDetail(db, r.broadcast.id))!;
    expect(d.summary.responded).toBe(0);
  });

  it("lists a team's broadcasts in a fixed number of queries, each matching its detail", async () => {
    const rsvp = { kind: "rsvp" as const, title: "Practice?", body: "", channels: ["sms" as const], matchId: a.matches[0].id };
    const sent = await saveBroadcast(db, a.team.id, survey, { intent: "send" });
    await answerBroadcast(db, await lastToken(a.players[0].phone!), "Tue");
    await saveBroadcast(db, a.team.id, rsvp, { intent: "send", now: new Date(a.matches[0].startsAt.getTime() - 5 * DAY) });
    await saveBroadcast(db, a.team.id, { ...survey, title: "Unsent" }, { intent: "draft" });
    await saveBroadcast(db, b.team.id, { ...survey, title: "Other team" }, { intent: "send" });

    const { $client } = db as Awaited<ReturnType<typeof createTestDb>>;
    const query = vi.spyOn($client, "query");
    const list = await teamBroadcasts(db, a.team.id);
    expect(query).toHaveBeenCalledTimes(3);
    query.mockRestore();

    expect(list.map((d) => d.broadcast.title).sort()).toEqual(["Practice night?", "Practice?", "Unsent"]);
    for (const d of list) expect(d).toEqual(await broadcastDetail(db, d.broadcast.id));

    // The Overview's to-do list: sent, still waiting, and only this team's.
    const waiting = await pendingBroadcasts(db, a.team.id);
    expect(waiting.map((w) => w.title).sort()).toEqual(["Practice night?", "Practice?"]);
    expect(waiting.find((w) => w.title === survey.title)!.pending).toBe(sent.sent - 1);
  });
});

describe("captainActions", () => {
  it("puts the latest unfinished scores after dropouts and before routine lineup work", () => {
    const [older, partial, complete, cancelled, latest, next] = a.matches;
    const empty = matchOutcome(fmt, []);
    const actions = captainActions({
      teamId: "t", tz: "America/New_York", now: latest.startsAt, format: fmt,
      nextMatch: next, nextMatchCounts: { yes: 8, maybe: 0, no: 0, none: 0 }, nextMatchPublished: false,
      nextMatchSlots: [{ line: "D1", personId: "p", confirmation: "declined" }],
      nameOf: () => "Dan", pendingBroadcasts: [], ineligiblePlayers: 0,
      results: [
        { published: true, match: older, outcome: empty },
        { published: true, match: partial, outcome: matchOutcome(fmt, [{ line: "S1", outcome: "won" }]) },
        { published: true, match: complete, outcome: matchOutcome(fmt, fmt.lines.map(({ key }) => ({ line: key, outcome: "won" }))) },
        { published: true, match: { ...cancelled, status: "cancelled" }, outcome: empty },
        { published: true, match: latest, outcome: empty },
        { published: true, match: next, outcome: empty },
      ],
    });
    expect(actions.map((a) => a.cta)).toEqual(["Find a sub", "Enter scores", "Finish scores", "Build lineup"]);
    expect(actions[1].href).toBe(`/teams/t/lineup/${latest.id}#results`);
    expect(actions[2].href).toBe(`/teams/t/lineup/${partial.id}#results`);
  });

  it("lists real problems with links", () => {
    const m = { ...a.matches[0] };
    const actions = captainActions({
      teamId: "t",
      tz: "America/New_York",
      now: new Date(m.startsAt.getTime() - 2 * DAY),
      format: fmt,
      nextMatch: m,
      nextMatchCounts: { yes: 6, maybe: 2, no: 1, none: 5 },
      nextMatchPublished: false,
      nextMatchSlots: [{ line: "D2", personId: "p1", confirmation: "declined" }],
      nameOf: () => "Dan Reyes",
      results: [],
      pendingBroadcasts: [],
      ineligiblePlayers: 2,
    });
    expect(actions.map((x) => x.text)).toEqual([
      "Dan Reyes dropped out of D2",
      expect.stringMatching(/isn't published yet$/),
      expect.stringMatching(/^5 players haven't answered/),
      expect.stringMatching(/^2 “if needed” answers/),
      "2 roster players have an eligibility issue",
    ]);
    expect(actions[0]).toMatchObject({ tone: "red", cta: "Find a sub" });
    expect(actions[1].tone).toBe("red");
  });

  it("points out a match nobody was asked about, and players the captain has to contact", () => {
    const m = a.matches[0];
    const actions = (over: Partial<Parameters<typeof captainActions>[0]>) => captainActions({
      teamId: "t", tz: "America/New_York", now: new Date(m.startsAt.getTime() - 5 * DAY), format: fmt,
      nextMatch: m, nextMatchCounts: { yes: 0, maybe: 0, no: 0, none: 14 }, nextMatchPublished: true, nextMatchSlots: [],
      nameOf: () => "", results: [], pendingBroadcasts: [], ineligiblePlayers: 0, ...over,
    }).map((x) => [x.text, x.href]);
    expect(actions({ nextMatchNotAsked: true })).toEqual([["Players haven't been asked who can play", "/teams/t/availability?ask=auto"]]);
    expect(actions({ optedOut: ["Dan Reyes"] })[1]).toEqual(["Dan Reyes opted out of messages, so contact Dan yourself", "/teams/t/roster#opted-out"]);
    expect(actions({ optedOut: ["Dan Reyes", "Tom Becker"] })[1][0]).toBe("2 players opted out of messages, so contact them yourself");
  });
});

describe("rosterCsv", () => {
  it("neutralizes spreadsheet formulas", () => {
    const csv = rosterCsv([
      { id: "1", name: "=HYPERLINK(\"x\")", role: "player", ntrp: "3.0C", ntrpValue: 3, utr: null, prefers: "either", hand: null, courtSide: null, plays: "", singles: "0-0", doubles: "0-0", total: "0-0", winPct: null, form: "", active: true, status: "Active", statusTone: "green", flags: 0, optedOut: null, phone: "+18605550101", email: null },
    ]);
    expect(csv.split("\n")[1]).toMatch(/^"'=HYPERLINK\(""x""\)",/);
    expect(csv).toContain("'+18605550101");
  });
});
