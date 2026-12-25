import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "./db";
import { resendReply } from "./resend";
import type { DB } from "@/db";
import { delivery, lineupNotice, person, type Response } from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import { LineupReview } from "@/app/teams/[teamId]/lineup/[matchId]/review";
import { recordResponse, setSlotConfirmation } from "@/lib/availability";
import { lineupOpenings, publishAudience, suggestLineup, type Slots } from "@/lib/lineup";
import { lineupReviewKey, loadMatchContext, publishLineup, retryLineupNotices, savedSlots, STALE_REVIEW_ERROR } from "@/lib/lineup-service";
import { ymd } from "@/lib/time";

// Who hears about a lineup. The review a captain sees and the messages that go
// out both come from publishAudience, so these check them against each other.

let db: DB;
let a: Awaited<ReturnType<typeof seedNct>>;
const now = new Date("2027-01-01T12:00:00Z");
const matchId = () => a.matches[0].id;
const named = (name: string) => a.players.find((p) => p.name === name)!.id;

beforeEach(async () => {
  db = (await createTestDb()) as DB;
  a = await seedNct(db);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const say = (personId: string, response: Response) => recordResponse(db, { matchId: matchId(), personId, response, source: "web" });

/** Eight players in the lineup, and others who said Yes, If needed, No (two of them) and nothing (two, with the captain). */
async function lineupWithEveryAnswer() {
  const out = { yes: named("Paul Nguyen"), maybe: named("Greg Hall"), no: named("Nate Brooks"), none: named("Kevin Liu"), captain: a.captain.id, spare: named("Luis Ortega") };
  for (const p of a.players) if (!Object.values(out).includes(p.id)) await say(p.id, "yes");
  const ctx = (await loadMatchContext(db, matchId()))!;
  const slots = suggestLineup({ format: ctx.format, teamLevel: 3, matchDate: ymd(ctx.match.startsAt, ctx.team.timezone), candidates: ctx.candidates });
  for (const answer of ["yes", "maybe", "no"] as const) await say(out[answer], answer);
  await say(out.spare, "no");
  return { slots, out };
}

/** What the captain's review shows, from the same things the Lineup Builder gives it. */
async function review(slots: Slots) {
  const ctx = (await loadMatchContext(db, matchId()))!;
  const live = !!ctx.lineup?.publishedAt;
  const audience = publishAudience({ firstPublish: !live, saved: savedSlots(ctx.slotRows), slots, roster: ctx.candidates });
  const nameOf = (id: string) => ctx.candidates.find((c) => c.personId === id)!.name;
  const html = renderToStaticMarkup(createElement(LineupReview, {
    format: ctx.format, slots, nameOf, issues: [], openings: lineupOpenings(ctx.format, slots), audience, reachable: () => true,
    version: 1, live, pending: false, onPublish: () => {}, onFix: () => {}, onClose: () => {},
  }));
  const shown = (title: string) => html.match(new RegExp(`${title}</dt><dd[^>]*>([^<]*)</dd>`))?.[1].split(", ").sort() ?? [];
  return {
    audience, nameOf, key: lineupReviewKey(ctx),
    assignment: shown("Get their line and partner to confirm"),
    removal: shown("Told they’re out of the lineup"),
    info: shown("Told they’re sitting this one out"),
    leftOut: shown("Not messaged because they said No"),
  };
}
type Review = Awaited<ReturnType<typeof review>>;

/** Publishes from a review, and checks that exactly the people in it were messaged, each about what it said. */
async function publishReviewed(slots: Slots, r: Review) {
  const before = new Set((await db.select({ id: delivery.id }).from(delivery)).map((d) => d.id));
  const res = await publishLineup(db, matchId(), slots, { now, expectedReview: r.key });
  if (!res.ok) throw new Error(res.errors[0].message);
  const sent = (await db.select().from(delivery)).filter((d) => !before.has(d.id));
  const notices = await db.select().from(lineupNotice).where(eq(lineupNotice.version, res.version));
  for (const kind of ["assignment", "removal", "info"] as const) {
    expect(notices.filter((n) => n.kind === kind).map((n) => r.nameOf(n.personId)).sort(), kind).toEqual(r[kind]);
  }
  expect(sent.map((d) => r.nameOf(d.personId!)).sort()).toEqual([...r.assignment, ...r.removal, ...r.info].sort());
  expect(res.outcomes).toHaveLength(sent.length);
  return sent;
}

describe("the first time a lineup is published", () => {
  it("tells players sitting out, unless they said No, and the review says the same", async () => {
    const { slots, out } = await lineupWithEveryAnswer();
    const r = await review(slots);
    expect(r.assignment).toHaveLength(8);
    expect(r.removal).toEqual([]);
    expect(r.info).toEqual([out.yes, out.maybe, out.none, out.captain].map(r.nameOf).sort());
    expect(r.leftOut).toEqual([out.no, out.spare].map(r.nameOf).sort());

    const sent = await publishReviewed(slots, r);
    const to = (id: string) => sent.filter((d) => d.personId === id);
    for (const id of [out.yes, out.maybe]) expect(to(id)).toMatchObject([{ body: expect.stringContaining("but you may be asked to sub") }]);
    expect(to(out.none)[0].body).toMatch(/You're not playing this one\.\n/);
    expect(to(out.no)).toEqual([]);
  });

  it("goes by the answer at the time of publishing, which the captain has to have seen", async () => {
    const { slots, out } = await lineupWithEveryAnswer();
    const old = await review(slots);
    await say(out.yes, "no");
    await say(out.no, "maybe");
    expect(await publishLineup(db, matchId(), slots, { now, expectedReview: old.key })).toMatchObject({ ok: false, errors: [{ message: STALE_REVIEW_ERROR }] });
    expect(await db.select().from(delivery)).toEqual([]);

    const r = await review(slots);
    expect(r.info).toEqual([out.no, out.maybe, out.none, out.captain].map(r.nameOf).sort());
    expect(r.leftOut).toEqual([out.yes, out.spare].map(r.nameOf).sort());
    await publishReviewed(slots, r);
  });

  it("drops a failed message about it if the player says No before it's resent", async () => {
    const { slots, out } = await lineupWithEveryAnswer();
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "Line Call Club <club@example.com>");
    vi.stubEnv("TWILIO_ACCOUNT_SID", "");
    const people = await db.select().from(person);
    const refused = [out.yes, out.maybe].map((id) => people.find((p) => p.id === id)!.email);
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => resendReply(url, init, (e) => refused.includes(e.to) && "Invalid `to` field"));
    vi.stubGlobal("fetch", fetchMock);
    const res = await publishLineup(db, matchId(), slots, now);
    if (!res.ok) throw new Error(res.errors[0].message);
    expect(res.outcomes.filter((o) => o === "failed")).toHaveLength(2);

    await say(out.yes, "no");
    fetchMock.mockImplementation(async (url, init) => resendReply(url, init));
    expect((await retryLineupNotices(db, a.team.id, matchId(), res.version, now))!.outcomes.sort()).toEqual(["sent", "skipped"]);
    const [notice] = await db.select().from(lineupNotice).where(eq(lineupNotice.personId, out.yes));
    expect(notice.status).toBe("skipped");
  });
});

describe("publishing changes", () => {
  it("tells whoever is given or loses a spot, whatever they answered, and nobody else", async () => {
    const { slots, out } = await lineupWithEveryAnswer();
    await publishReviewed(slots, await review(slots));

    // One player gives up their spot by saying No, and one just loses theirs.
    const [dropped, benched] = [slots["D3-2"]!, slots["D3-1"]!];
    await setSlotConfirmation(db, matchId(), dropped, "declined", "web");
    await say(out.spare, "maybe");
    const next = { ...slots, "D3-1": out.spare, "D3-2": undefined };
    const r = await review(next);
    expect(r).toMatchObject({ assignment: [r.nameOf(out.spare)], removal: [dropped, benched].map(r.nameOf).sort(), info: [], leftOut: [] });

    const before = (await db.select().from(delivery)).length;
    const res = await publishLineup(db, matchId(), next, { now, expectedReview: r.key, acceptOpenings: true });
    expect(res.ok).toBe(true);
    const sent = (await db.select().from(delivery)).slice(before);
    expect(sent.map((d) => d.personId).sort()).toEqual([dropped, benched, out.spare].sort());
  });
});

describe("publishAudience", () => {
  const roster = (["yes", "maybe", "no", null] as const).map((answer) => ({ personId: String(answer), answer }));

  it("leaves out only players who said No and have no spot, and only on the first publish", () => {
    expect(publishAudience({ firstPublish: true, saved: [], slots: {}, roster })).toEqual({ assignment: [], removal: [], info: ["yes", "maybe", "null"], leftOut: ["no"] });
    expect(publishAudience({ firstPublish: true, saved: [], slots: { "S1-1": "no" }, roster })).toMatchObject({ assignment: ["no"], leftOut: [] });
    expect(publishAudience({ firstPublish: false, saved: [{ key: "S1-1", personId: "no", told: true }], slots: {}, roster }))
      .toEqual({ assignment: [], removal: ["no"], info: [], leftOut: [] });
  });
});
