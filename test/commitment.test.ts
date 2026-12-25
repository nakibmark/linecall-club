import { beforeEach, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { afterWait, setClock } from "./captain-alerts";
import { createTestDb } from "./db";
import type { DB } from "@/db";
import { availability, availabilityEvent, availabilityRequest, broadcastRecipient, delivery, lineupNotice, lineupSlot, match, membership, person } from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import {
  AnswerRefusedError,
  SpotAtStakeError,
  answerFromLink,
  askPlan,
  askPlayers,
  handleInboundSms,
  issueToken,
  nudgePlayers,
  playerSpots,
  recordResponse,
  requestPlan,
  setSlotConfirmation,
  undoCaptainAnswer,
} from "@/lib/availability";
import { previewBroadcast, saveBroadcast } from "@/lib/broadcast";
import { suggestLineup, type Slots } from "@/lib/lineup";
import { EMPTY_LINEUP_ERROR, loadMatchContext, publishLineup, saveLineup } from "@/lib/lineup-service";
import { ymd } from "@/lib/time";

// What a player and a captain each believe about who is playing has to agree,
// and nothing goes out to a team by accident (docs/usability-audit.md).

const DAY = 86400_000;
const later = new Date("2100-01-01");
let db: DB;
let a: Awaited<ReturnType<typeof seedNct>>;
let b: Awaited<ReturnType<typeof seedNct>>;
let now: Date;
const m = () => a.matches[0];

beforeEach(async () => {
  db = (await createTestDb()) as DB;
  a = await seedNct(db);
  b = await seedNct(db, { captainEmail: "other@example.com", captainPhone: "+18605550199" });
  now = new Date(m().startsAt.getTime() - 5 * DAY);
  setClock(now);
});

/** Every alert the captain has once the wait for any new one is over. */
const alerts = async () => {
  await afterWait(db, a.team.id);
  return db.select().from(delivery).where(eq(delivery.kind, "captain-alert"));
};
const answerOf = async (personId: string) =>
  (await db.select().from(availability).where(and(eq(availability.matchId, m().id), eq(availability.personId, personId))))[0] ?? null;
const planned = async () =>
  requestPlan({
    team: a.team,
    match: m(),
    members: await db.select({ person, membership }).from(membership).innerJoin(person, eq(person.id, membership.personId)).where(eq(membership.teamId, a.team.id)),
    answers: await db.select().from(availability),
    asks: await db.select().from(availabilityRequest),
  }, now);
const slotOf = async (personId: string) => (await db.select().from(lineupSlot).where(eq(lineupSlot.personId, personId)))[0] ?? null;
const historyOf = (personId: string) =>
  db.select().from(availabilityEvent).where(eq(availabilityEvent.personId, personId)).orderBy(asc(availabilityEvent.createdAt));

async function fullLineup(): Promise<Slots> {
  for (const p of a.players) await recordResponse(db, { matchId: m().id, personId: p.id, response: "yes", source: "web" });
  const ctx = (await loadMatchContext(db, m().id))!;
  return suggestLineup({ format: ctx.format, teamLevel: 3, matchDate: ymd(m().startsAt, ctx.team.timezone), candidates: ctx.candidates });
}
async function published() {
  const slots = await fullLineup();
  const r = await publishLineup(db, m().id, slots, { now, teamId: a.team.id });
  if (!r.ok) throw new Error("publish failed");
  return { slots, id: slots["D2-1"]!, revision: r.revision };
}
const invite = (personId: string) => issueToken(db, { kind: "availability", personId, teamId: a.team.id, expiresAt: later });
const spot = async (personId: string) => (await playerSpots(db, personId, [m().id])).get(m().id);

describe("a player's place in the lineup", () => {
  it("asks before a No gives up a spot, and changes nothing until the player agrees", async () => {
    const { id } = await published();
    const input = { token: await invite(id), matchId: m().id, response: "no" as const };
    await expect(answerFromLink(db, { ...input, askBeforeDropout: true })).rejects.toMatchObject({ line: "D2" });
    await expect(answerFromLink(db, { ...input, askBeforeDropout: true })).rejects.toBeInstanceOf(SpotAtStakeError);
    expect((await answerOf(id))!.response).toBe("yes");
    expect((await slotOf(id))!.confirmation).toBe("pending");
    expect(await alerts()).toHaveLength(0);

    expect(await answerFromLink(db, input)).toEqual({ spot: { state: "gave-up", line: "D2" } });
    expect((await slotOf(id))!.confirmation).toBe("declined");
    expect(await alerts()).toHaveLength(1);
  });

  it("keeps ordinary answers to one tap", async () => {
    await published();
    const other = a.matches[1].id;
    const token = await invite(a.players[2].id);
    expect(await answerFromLink(db, { token, matchId: other, response: "no", askBeforeDropout: true })).toEqual({ spot: null });
  });

  it("never puts a player back when they change No to Yes", async () => {
    const { id } = await published();
    const token = await invite(id);
    await answerFromLink(db, { token, matchId: m().id, response: "no" });
    expect(await answerFromLink(db, { token, matchId: m().id, response: "yes" })).toEqual({ spot: { state: "gave-up", line: "D2" } });
    expect((await slotOf(id))!.confirmation).toBe("declined");
    // The captain hears about the dropout once, and isn't told they're back.
    expect(await alerts()).toMatchObject([{ body: expect.stringContaining("can't make D2") }]);
    await answerFromLink(db, { token, matchId: m().id, response: "maybe" });
    expect(await alerts()).toHaveLength(1);
    // The page says the same after it loads again.
    expect(await spot(id)).toEqual({ state: "gave-up", line: "D2" });
  });

  it("tells a player whose spot was filled meanwhile, from an old link too", async () => {
    const { id } = await published();
    const old = await invite(id);
    await answerFromLink(db, { token: old, matchId: m().id, response: "no" });
    const ctx = (await loadMatchContext(db, m().id))!;
    const without = suggestLineup({ format: ctx.format, teamLevel: 3, matchDate: ymd(m().startsAt, ctx.team.timezone), candidates: ctx.candidates });
    expect(Object.values(without)).not.toContain(id);
    const r = await publishLineup(db, m().id, without, { now, acceptOpenings: true });
    expect(r.ok).toBe(true);
    expect(await spot(id)).toBeUndefined();
    expect(await answerFromLink(db, { token: old, matchId: m().id, response: "yes" })).toEqual({ spot: { state: "replaced" } });
    expect(await slotOf(id)).toBeNull();
    for (const response of ["maybe", "yes"] as const) {
      expect(await answerFromLink(db, { token: old, matchId: m().id, response })).toEqual({ spot: { state: "replaced" } });
    }
  });

  it("rechecks the line a player agreed to give up, even on a delayed retry", async () => {
    const { id } = await published();
    const input = { token: await invite(id), matchId: m().id, response: "no" as const, askBeforeDropout: true };
    await expect(answerFromLink(db, { ...input, giveUpLine: "D1" })).rejects.toMatchObject({ line: "D2" });
    expect((await slotOf(id))!.confirmation).toBe("pending");
    expect(await alerts()).toHaveLength(0);
    expect(await answerFromLink(db, { ...input, giveUpLine: "D2" })).toEqual({ spot: { state: "gave-up", line: "D2" } });
    expect(await alerts()).toHaveLength(1);
  });

  it("shows nothing about a lineup that isn't published, or anyone else's place", async () => {
    const slots = await fullLineup();
    await saveLineup(db, m().id, slots);
    expect(await spot(slots["D2-1"]!)).toBeUndefined();
    await publishLineup(db, m().id, slots, { now });
    const out = a.players.find((p) => !Object.values(slots).includes(p.id))!;
    expect(await spot(out.id)).toBeUndefined();
  });

  it("says the same by text", async () => {
    const { id } = await published();
    const p = a.players.find((x) => x.id === id)!;
    await db.insert(delivery).values({ personId: id, teamId: a.team.id, channel: "sms", to: p.phone!, body: "?", kind: "reminder", status: "outbox", provider: "test", context: { type: "availability", matchIds: [m().id] } });
    expect(await handleInboundSms(db, p.phone!, "N")).toMatch(/You gave up D2\./);
    const back = await handleInboundSms(db, p.phone!, "Y");
    expect(back).toMatch(/You're available again\. Check with your captain about D2\./);
  });

  it("lets the captain put them back, and asks them to confirm again", async () => {
    const { id, slots, revision } = await published();
    await setSlotConfirmation(db, m().id, id, "declined", "web");
    // Still a No: can't be published.
    expect((await publishLineup(db, m().id, slots, { now, expectedRevision: revision })).ok).toBe(false);
    await recordResponse(db, { matchId: m().id, personId: id, response: "yes", source: "web" });
    const r = await publishLineup(db, m().id, slots, { now, expectedRevision: revision });
    expect(r).toMatchObject({ ok: true, notified: 1 });
    expect(await slotOf(id)).toMatchObject({ confirmation: "pending", notifiedVersion: 2 });
    expect(await spot(id)).toEqual({ state: "playing", line: "D2" });
  });
});

describe("taking back a captain's mistaken entry", () => {
  const enter = async (personId: string, response: "yes" | "maybe" | "no") => {
    const r = await recordResponse(db, { matchId: m().id, personId, response, source: "captain" });
    if (!r.changed) throw new Error("nothing changed");
    return r;
  };

  it("goes back to no answer and keeps both steps in the history", async () => {
    const id = a.players[0].id;
    const { eventId } = await enter(id, "yes");
    expect(await undoCaptainAnswer(db, a.team.id, eventId)).toEqual({ ok: true, restored: null, spotBack: null });
    expect(await answerOf(id)).toBeNull();
    expect(await historyOf(id)).toMatchObject([
      { response: "yes", previous: null },
      { response: null, previous: "yes" },
    ]);
    // A second tap on Undo does nothing.
    expect(await undoCaptainAnswer(db, a.team.id, eventId)).toMatchObject({ ok: false });
    expect(await historyOf(id)).toHaveLength(2);
  });

  it("restores the player's own answer with its note and source", async () => {
    const id = a.players[0].id;
    await recordResponse(db, { matchId: m().id, personId: id, response: "maybe", source: "sms", note: "after 7" });
    const before = await answerOf(id);
    const { eventId } = await enter(id, "no");
    expect(await undoCaptainAnswer(db, a.team.id, eventId)).toMatchObject({ ok: true, restored: "maybe" });
    expect(await answerOf(id)).toEqual(before);
  });

  it("never undoes something newer, even the same answer from the player", async () => {
    const [p, q] = a.players;
    const first = await enter(p.id, "yes");
    await recordResponse(db, { matchId: m().id, personId: p.id, response: "no", source: "sms" });
    expect(await undoCaptainAnswer(db, a.team.id, first.eventId)).toMatchObject({ ok: false });
    expect((await answerOf(p.id))!.response).toBe("no");

    const second = await enter(q.id, "yes");
    await recordResponse(db, { matchId: m().id, personId: q.id, response: "yes", source: "web" });
    expect(await undoCaptainAnswer(db, a.team.id, second.eventId)).toMatchObject({ ok: false });
    expect(await answerOf(q.id)).toMatchObject({ response: "yes", source: "web" });
  });

  it("doesn't undo a captain's No after the player also declines from their lineup link", async () => {
    const { id } = await published();
    const r = await enter(id, "no");
    await setSlotConfirmation(db, m().id, id, "declined", "web");
    expect((await undoCaptainAnswer(db, a.team.id, r.eventId)).ok).toBe(false);
    expect((await slotOf(id))?.confirmation).toBe("declined");
    expect(await alerts()).toHaveLength(1);
  });

  it("puts back a spot the mistake gave up, with its confirmation", async () => {
    const { id } = await published();
    await setSlotConfirmation(db, m().id, id, "confirmed", "web");
    const r = await enter(id, "no");
    expect(r.dropoutLine).toBe("D2");
    expect(await undoCaptainAnswer(db, a.team.id, r.eventId)).toEqual({ ok: true, restored: "yes", spotBack: "D2" });
    expect((await slotOf(id))!.confirmation).toBe("confirmed");
    // Undone before the captains were told, so there's nothing to tell them.
    expect(await alerts()).toHaveLength(0);
  });

  it("tells captains a player is back when the mistake is undone after they heard about it", async () => {
    const { id } = await published();
    const r = await enter(id, "no");
    expect(await alerts()).toHaveLength(1);
    expect(await undoCaptainAnswer(db, a.team.id, r.eventId)).toMatchObject({ ok: true, spotBack: "D2" });
    // The first alert stays in the record. They never confirmed, and the second one says so.
    expect((await alerts()).map((d) => d.body)).toEqual([
      expect.stringContaining("can't make D2"),
      expect.stringMatching(/can play D2 .* after all but hasn't confirmed yet/),
    ]);
  });

  it("won't put back a No for someone who has been published since", async () => {
    const slots = await fullLineup();
    const id = slots["D2-1"]!;
    await recordResponse(db, { matchId: m().id, personId: id, response: "no", source: "web" });
    const { eventId } = await enter(id, "yes");
    expect((await publishLineup(db, m().id, slots, { now })).ok).toBe(true);
    expect(await undoCaptainAnswer(db, a.team.id, eventId)).toMatchObject({ ok: false, error: expect.stringMatching(/published lineup/) });
    expect((await answerOf(id))!.response).toBe("yes");
  });

  it("refuses another team's captain", async () => {
    const id = a.players[0].id;
    const { eventId } = await enter(id, "yes");
    await expect(undoCaptainAnswer(db, b.team.id, eventId)).rejects.toThrow(/isn't on this team/);
    expect((await answerOf(id))!.response).toBe("yes");
  });
});

describe("publishing", () => {
  it("never tells a team about an empty first lineup, even when openings are accepted", async () => {
    for (const acceptOpenings of [false, true]) {
      expect(await publishLineup(db, m().id, {}, { now, acceptOpenings })).toMatchObject({ ok: false, errors: [{ message: EMPTY_LINEUP_ERROR }] });
    }
    expect(await db.select().from(lineupNotice)).toHaveLength(0);
    expect(await db.select().from(delivery)).toHaveLength(0);
    expect((await loadMatchContext(db, m().id))!.lineup).toBeNull();
  });

  it("names the open lines and waits for the captain to accept them", async () => {
    const full = await fullLineup();
    const partial = { ...full, "D3-1": undefined, "D3-2": undefined, "D2-2": undefined };
    const refused = await publishLineup(db, m().id, partial, { now });
    expect(refused).toMatchObject({ ok: false, conflict: false, openings: { full: 3, belowMinimum: false } });
    expect(!refused.ok && refused.errors[0].message).toMatch(/^Still open: D2 \(1 open\), D3\./);
    expect(await db.select().from(lineupNotice)).toHaveLength(0);
    expect((await publishLineup(db, m().id, partial, { now, acceptOpenings: true })).ok).toBe(true);
  });

  it("still rejects a stale review", async () => {
    const { slots, revision } = await published();
    expect((await publishLineup(db, m().id, { ...slots, "S1-1": slots["S2-1"], "S2-1": slots["S1-1"] }, { now, expectedRevision: revision })).ok).toBe(true);
    expect(await publishLineup(db, m().id, slots, { now, expectedRevision: revision, acceptOpenings: true })).toMatchObject({ ok: false, conflict: true });
  });
});

describe("an answer on its own", () => {
  it("is refused, not an error, when the match id isn't one", async () => {
    for (const token of [await invite(a.players[0].id), "expired"]) {
      await expect(answerFromLink(db, { token, matchId: "nope", response: "yes" })).rejects.toBeInstanceOf(AnswerRefusedError);
    }
  });

  it("leaves a spot in an unpublished lineup alone, and tells nobody", async () => {
    const p = a.players[0];
    await saveLineup(db, m().id, { "S1-1": p.id });
    expect(await recordResponse(db, { matchId: m().id, personId: p.id, response: "no", source: "web" })).toMatchObject({ changed: true, dropoutLine: null });
    expect((await slotOf(p.id))?.confirmation).toBe("pending");
    expect(await alerts()).toHaveLength(0);
  });

  it("goes after the player's last one in their history, whatever the clock says", async () => {
    const p = a.players[0];
    await recordResponse(db, { matchId: m().id, personId: p.id, response: "yes", source: "web" });
    const ahead = new Date(Date.now() + 60_000);
    await db.update(availabilityEvent).set({ createdAt: ahead });
    await recordResponse(db, { matchId: m().id, personId: p.id, response: "no", source: "web" });
    expect((await historyOf(p.id)).map((e) => [e.response, e.createdAt.getTime() - ahead.getTime()])).toEqual([["yes", 0], ["no", 1]]);
  });
});

describe("looking over a request before it goes out", () => {
  it("plans exactly what the send does, and names who can't be reached", async () => {
    const [first, answered, maybe, unreachable, optedOut, gone] = a.players;
    await recordResponse(db, { matchId: m().id, personId: answered.id, response: "no", source: "web" });
    await recordResponse(db, { matchId: m().id, personId: maybe.id, response: "maybe", source: "web" });
    await db.update(person).set({ phone: null, email: null }).where(eq(person.id, unreachable.id));
    await db.update(person).set({ smsOptOut: true, email: null }).where(eq(person.id, optedOut.id));
    await db.update(membership).set({ active: false }).where(eq(membership.personId, gone.id));
    await nudgePlayers(db, a.team.id, m().id, { personIds: [first.id], now: new Date(now.getTime() - DAY) });
    expect(await db.select().from(delivery)).toHaveLength(1);

    const plan = (await planned())!;
    expect(plan.again.map((p) => p.name)).toEqual([first.name]);
    expect(plan.ifNeeded.map((p) => p.name)).toEqual([maybe.name]);
    expect(plan.unreachable.map((p) => p.name).sort()).toEqual([unreachable.name, optedOut.name].sort());
    expect(plan.first).toHaveLength(a.players.length + 1 - 6); // the captain plays too
    expect(await db.select().from(delivery)).toHaveLength(1);

    const sent = await nudgePlayers(db, a.team.id, m().id, { includeMaybe: true, now });
    expect(sent.messages).toBe(plan.first.length + plan.again.length + plan.ifNeeded.length);
    expect(sent.unreachable.sort()).toEqual(plan.unreachable.map((p) => p.name).sort());
    expect(new Set(sent.outcomes)).toEqual(new Set(["outbox"]));
    // Asked a moment ago, so another request reaches nobody.
    expect((await planned())!).toMatchObject({ first: [], again: [], justAsked: expect.arrayContaining([first.name]) });
  });

  it("never expands a reviewed request or nudges somebody who answered meanwhile", async () => {
    const p = a.players[0];
    const first = await askPlan(db, a.team.id, { matchIds: [m().id], now });
    const changed = await askPlayers(db, a.team.id, { matchIds: [m().id, a.matches[1].id], now, review: first.review });
    expect(changed.stale).toBe(true);
    await recordResponse(db, { matchId: m().id, personId: p.id, response: "yes", source: "web" });
    const nudge = await nudgePlayers(db, a.team.id, m().id, { personIds: [p.id], includeMaybe: true, now });
    expect(nudge.messages).toBe(0);
    expect(await db.select().from(delivery)).toHaveLength(0);
  });

  it("covers a range of events, and says when there are none in it", async () => {
    const early = new Date(m().startsAt.getTime() - 60 * DAY);
    expect(await askPlan(db, a.team.id, { now: early })).toEqual({ events: 0, ask: [], unreachable: [] });
    const all = a.matches.map((x) => x.id);
    const season = await askPlan(db, a.team.id, { matchIds: all, now: early });
    expect(season.events).toBe(all.length);
    const r = await askPlayers(db, a.team.id, { matchIds: all, now: early });
    expect(r.messages).toBe(season.ask.length);
    expect(r.outcomes).toHaveLength(r.messages);
  });

  it("doesn't plan for, or send about, another team's event", async () => {
    expect((await nudgePlayers(db, a.team.id, b.matches[0].id, { now })).messages).toBe(0);
    expect(await askPlan(db, a.team.id, { matchIds: [b.matches[0].id], now })).toMatchObject({ events: 0, ask: [] });
    await expect(previewBroadcast(db, a.team.id, { kind: "rsvp", channels: ["sms"], matchId: b.matches[0].id })).rejects.toThrow(/isn't on this team/);
    expect(await db.select().from(delivery)).toHaveLength(0);
  });

  it("plans nothing for an event that has started or isn't on", async () => {
    now = m().startsAt;
    expect(await planned()).toBeNull();
    now = new Date(m().startsAt.getTime() - DAY);
    a.matches[0] = (await db.update(match).set({ status: "cancelled" }).where(eq(match.id, m().id)).returning())[0];
    expect(await planned()).toBeNull();
  });

  it("previews a message's distinct recipients and exclusions, then sends to just those", async () => {
    const [emailOnly, nobody, done] = a.players;
    await db.update(person).set({ phone: null, email: "e@example.com" }).where(eq(person.id, emailOnly.id));
    await db.update(person).set({ phone: null, email: null }).where(eq(person.id, nobody.id));
    const text = { kind: "announcement" as const, title: "Hi", body: "Hello", channels: ["sms" as const] };
    const preview = await previewBroadcast(db, a.team.id, text);
    expect(preview.excluded).toEqual(
      expect.arrayContaining([
        { name: emailOnly.name, reason: "only reachable by email" },
        { name: nobody.name, reason: "no phone or email" },
      ]),
    );
    expect(await db.select().from(delivery)).toHaveLength(0);
    expect((await saveBroadcast(db, a.team.id, text, { intent: "send", now })).sent).toBe(preview.recipients.length);

    // An RSVP push leaves out whoever already answered.
    await recordResponse(db, { matchId: m().id, personId: done.id, response: "no", source: "web" });
    const rsvp = { kind: "rsvp" as const, title: "RSVP", body: "", channels: ["sms" as const, "email" as const], matchId: m().id };
    expect((await previewBroadcast(db, a.team.id, rsvp)).answered).toEqual([done.name]);
    const r = await saveBroadcast(db, a.team.id, rsvp, { intent: "send", now });
    const asked = await db.select().from(broadcastRecipient).where(eq(broadcastRecipient.broadcastId, r.broadcast.id));
    expect(asked.map((x) => x.personId)).not.toContain(done.id);
  });
});

it("refusals stay a kind of refused answer, for pages that don't ask first", () => {
  expect(new SpotAtStakeError("D2")).toBeInstanceOf(AnswerRefusedError);
});
