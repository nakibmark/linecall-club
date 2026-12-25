import { beforeEach, describe, expect, it } from "vitest";
import { and, desc, eq } from "drizzle-orm";
import { createTestDb } from "./db";
import type { DB } from "@/db";
import {
  availability,
  availabilityRequest,
  broadcast,
  delivery,
  lineResult,
  lineup,
  lineupDraft,
  lineupNotice,
  lineupSlot,
  match,
  membership,
  responseToken,
  team,
  type Match,
} from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import {
  handleInboundSms,
  recordResponse,
  resolveToken,
  runScheduled,
  sendAsks,
  sendReminders,
} from "@/lib/availability";
import { saveBroadcast, sendDueBroadcasts } from "@/lib/broadcast";
import { loadMatchContext, publishLineup, saveLineup } from "@/lib/lineup-service";
import { suggestLineup } from "@/lib/lineup";
import {
  deleteEvent,
  EVENT_HAS_HISTORY,
  SCHEDULE_NOTICE_QUIET_MS,
  sendDueScheduleNotices,
  updateEvent,
  type EventUpdateInput,
} from "@/lib/schedule";
import { ymd } from "@/lib/time";

const HOUR = 3600_000;
const DAY = 24 * HOUR;

let db: DB;
let a: Awaited<ReturnType<typeof seedNct>>;
let b: Awaited<ReturnType<typeof seedNct>>;

function inputFrom(m: Match, overrides: Partial<EventUpdateInput> = {}): EventUpdateInput {
  return {
    kind: m.kind,
    title: m.title,
    opponent: m.opponent,
    homeAway: m.homeAway,
    venue: m.venue,
    notes: m.notes,
    priceCents: m.priceCents,
    priceNote: m.priceNote,
    capacity: m.capacity,
    leader: m.leader,
    startsAt: m.startsAt,
    endsAt: m.endsAt,
    status: m.status,
    ...overrides,
  };
}

beforeEach(async () => {
  db = (await createTestDb()) as DB;
  a = await seedNct(db);
  b = await seedNct(db, { captainEmail: "other@example.com", captainPhone: "+18605550199" });
});

describe("schedule changes and cancellations", () => {
  it("enforces cross-team guards and end-time validation", async () => {
    const m = b.matches[0];
    await expect(updateEvent(db, a.team.id, m.id, inputFrom(m, { status: "cancelled" }))).rejects.toThrow(
      /isn't on this team/,
    );
    await expect(deleteEvent(db, a.team.id, m.id)).rejects.toThrow(/isn't on this team/);

    const mine = a.matches[0];
    const bad = await updateEvent(
      db,
      a.team.id,
      mine.id,
      inputFrom(mine, { endsAt: new Date(mine.startsAt.getTime() - HOUR) }),
    );
    expect(bad).toEqual({ ok: false, error: "The end time must be after the start." });
  });

  it("stays quiet for untouched events, minor edits, and past/played events", async () => {
    const m = a.matches[0];
    const now = new Date(m.startsAt.getTime() - 12 * DAY);

    // Nobody was asked, answered, or in a published lineup yet.
    const movedUntouched = await updateEvent(
      db,
      a.team.id,
      m.id,
      inputFrom(m, { startsAt: new Date(m.startsAt.getTime() + DAY) }),
      { now },
    );
    expect(movedUntouched).toEqual({ ok: true, change: "rescheduled", notified: 0, outcomes: [] });
    expect(await db.select().from(delivery)).toHaveLength(0);

    // Ask everyone, then make a non-schedule edit (notes only).
    const [current] = await db.select().from(match).where(eq(match.id, m.id));
    await sendAsks(db, a.team.id, { now: new Date(current.startsAt.getTime() - 5 * DAY), matchIds: [m.id] });
    const afterAsk = (await db.select().from(delivery)).length;
    const notesOnly = await updateEvent(db, a.team.id, m.id, inputFrom(current, { notes: "Bring new balls" }), {
      now: new Date(current.startsAt.getTime() - 4 * DAY),
    });
    expect(notesOnly).toEqual({ ok: true, change: "none", notified: 0, outcomes: [] });
    expect((await db.select().from(delivery)).length).toBe(afterAsk);

    // Cancelling a match that already started does not notify players.
    const pastCancel = await updateEvent(db, a.team.id, m.id, inputFrom(current, { status: "cancelled" }), {
      now: new Date(current.startsAt.getTime() + 2 * DAY),
    });
    expect(pastCancel).toEqual({ ok: true, change: "cancelled", notified: 0, outcomes: [] });
    expect((await db.select().from(delivery)).length).toBe(afterAsk);
  });

  it("cancels an upcoming match, notifies affected players, suppresses reminders and scheduled RSVP pushes, and blocks late replies", async () => {
    const m = a.matches[0];
    const askAt = new Date(m.startsAt.getTime() - 9 * DAY);
    await sendAsks(db, a.team.id, { now: askAt, matchIds: [m.id] });

    // One player answers yes, one answers no, one becomes inactive, the rest are still pending.
    const [dan, tom, inactivePlayer] = a.players;
    await recordResponse(db, { matchId: m.id, personId: dan.id, response: "yes", source: "web" });
    await recordResponse(db, { matchId: m.id, personId: tom.id, response: "no", source: "web" });
    await db
      .update(membership)
      .set({ active: false })
      .where(and(eq(membership.teamId, a.team.id), eq(membership.personId, inactivePlayer.id)));

    // Schedule an RSVP push for this match.
    const rsvpPush = await saveBroadcast(
      db,
      a.team.id,
      {
        kind: "rsvp",
        title: "Need answers",
        body: "",
        channels: ["email"],
        matchId: m.id,
        scheduledFor: new Date(askAt.getTime() + 2 * DAY),
      },
      { intent: "schedule", now: askAt },
    );

    // Cancel the match.
    const cancelAt = new Date(askAt.getTime() + DAY);
    const beforeDeliveries = (await db.select().from(delivery)).length;
    const res = await updateEvent(db, a.team.id, m.id, inputFrom(m, { status: "cancelled" }), { now: cancelAt });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.change).toBe("cancelled");
    // 14 active members minus Tom (answered no) minus inactivePlayer = 12 notified.
    expect(res.notified).toBe(12);

    const cancelDeliveries = (await db.select().from(delivery)).slice(beforeDeliveries);
    expect(cancelDeliveries).toHaveLength(12);
    const recipientIds = new Set(cancelDeliveries.map((d) => d.personId));
    expect(recipientIds.has(dan.id)).toBe(true);
    expect(recipientIds.has(tom.id)).toBe(false);
    expect(recipientIds.has(inactivePlayer.id)).toBe(false);
    expect(cancelDeliveries.find((d) => d.personId === dan.id)?.body).toMatch(/cancelled/i);

    // Availability requests are preserved on cancel so unanswered players aren't lost
    // if the event reopens, while sendReminders still skips cancelled events.
    expect(await db.select().from(availabilityRequest).where(eq(availabilityRequest.matchId, m.id))).toHaveLength(14);
    const rem = await sendReminders(db, a.team.id, new Date(askAt.getTime() + 5 * DAY));
    expect(rem.messages).toBe(0);

    // Scheduled RSVP broadcast was moved back to draft and won't fire.
    const [bRow] = await db.select().from(broadcast).where(eq(broadcast.id, rsvpPush.broadcast.id));
    expect(bRow.status).toBe("draft");
    expect(bRow.scheduledFor).toBeNull();
    const due = await sendDueBroadcasts(db, new Date(askAt.getTime() + 3 * DAY));
    expect(due.sent).toBe(0);

    // Late SMS reply to the old ask does not record an answer.
    const smsReply = await handleInboundSms(db, a.players[3].phone!, "Y", new Date(cancelAt.getTime() + HOUR));
    expect(smsReply).toMatch(/cancelled/i);
    expect(
      await db
        .select()
        .from(availability)
        .where(and(eq(availability.matchId, m.id), eq(availability.personId, a.players[3].id))),
    ).toHaveLength(0);

    // Editing notes on an already-cancelled match does not send a second cancellation notice.
    const [cancelledRow] = await db.select().from(match).where(eq(match.id, m.id));
    const again = await updateEvent(db, a.team.id, m.id, inputFrom(cancelledRow, { notes: "Rainout" }), {
      now: new Date(cancelAt.getTime() + 2 * HOUR),
    });
    expect(again).toEqual({ ok: true, change: "none", notified: 0, outcomes: [] });
  });

  it("rescheduling outside the ask window notifies everyone (including previous No answers) and suppresses obsolete reminders", async () => {
    const m = a.matches[0];
    const askAt = new Date(m.startsAt.getTime() - 9 * DAY);
    await sendAsks(db, a.team.id, { now: askAt, matchIds: [m.id] });

    const [dan, tom] = a.players;
    await recordResponse(db, { matchId: m.id, personId: dan.id, response: "yes", source: "web" });
    await recordResponse(db, { matchId: m.id, personId: tom.id, response: "no", source: "web" });

    // Trigger captain alert before rescheduling.
    const alertTime = new Date(m.startsAt.getTime() - 58 * HOUR); // 9:30am local, inside the send window
    await runScheduled(db, alertTime);
    const [alerted] = await db.select().from(match).where(eq(match.id, m.id));
    expect(alerted.captainAlertedAt).not.toBeNull();

    // Move match 30 days later (well outside the 10-day ask window).
    const moveAt = new Date(alertTime.getTime() + HOUR);
    const newStart = new Date(m.startsAt.getTime() + 30 * DAY);
    const beforeDeliveries = (await db.select().from(delivery)).length;
    const res = await updateEvent(db, a.team.id, m.id, inputFrom(alerted, { startsAt: newStart }), { now: moveAt });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.change).toBe("rescheduled");
    expect(res.pending).toMatchObject({ recipients: 14 });
    expect(await sendDueScheduleNotices(db, new Date(moveAt.getTime() + SCHEDULE_NOTICE_QUIET_MS))).toEqual({ sent: 1, failed: 0 });

    const notices = (await db.select().from(delivery)).slice(beforeDeliveries);
    // All 14 members (including Tom who previously said No) get notified.
    expect(notices).toHaveLength(14);
    const tomMsg = notices.find((d) => d.personId === tom.id)!;
    expect(tomMsg.body).toMatch(/moved from/i);
    const danMsg = notices.find((d) => d.personId === dan.id)!;
    expect(danMsg.body).toMatch(/moved from/i);

    // Obsolete reminders are suppressed while outside the ask window.
    expect(await db.select().from(availabilityRequest).where(eq(availabilityRequest.matchId, m.id))).toHaveLength(0);
    const rem = await sendReminders(db, a.team.id, new Date(moveAt.getTime() + 5 * DAY));
    expect(rem.messages).toBe(0);

    // Captain alert flag was cleared so it will evaluate again before the new date.
    const [updated] = await db.select().from(match).where(eq(match.id, m.id));
    expect(updated.captainAlertedAt).toBeNull();
  });

  it("rescheduling a match with a published lineup resets confirmations, revokes old lineup tokens, and allows SMS re-confirmation", async () => {
    const m = a.matches[0];
    const now = new Date(m.startsAt.getTime() - 5 * DAY);
    for (const p of a.players) {
      await recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "web" });
    }
    const ctx = (await loadMatchContext(db, m.id))!;
    const slots = suggestLineup({
      format: ctx.format,
      teamLevel: 3,
      matchDate: ymd(m.startsAt, ctx.team.timezone),
      candidates: ctx.candidates,
    });
    const pub = await publishLineup(db, m.id, slots, now);
    expect(pub.ok).toBe(true);

    // S1 confirms, S2 declines.
    const s1 = a.players.find((p) => p.id === slots["S1-1"])!;
    const s2 = a.players.find((p) => p.id === slots["S2-1"])!;
    await handleInboundSms(db, s1.phone!, "Y", now);
    await handleInboundSms(db, s2.phone!, "N", now);

    // Capture S1's original lineup token before reschedule.
    const [oldLineupMsg] = await db
      .select()
      .from(delivery)
      .where(and(eq(delivery.personId, s1.id), eq(delivery.kind, "lineup")))
      .orderBy(desc(delivery.createdAt))
      .limit(1);
    const oldToken = oldLineupMsg.body.match(/\/r\/([A-Za-z0-9_-]{22})/)![1];
    expect(await resolveToken(db, oldToken, now)).not.toBeNull();

    // Reschedule by 2 days (still inside ask window).
    const moveAt = new Date(now.getTime() + DAY);
    const newStart = new Date(m.startsAt.getTime() + 2 * DAY);
    const res = await updateEvent(db, a.team.id, m.id, inputFrom(m, { startsAt: newStart }), { now: moveAt });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.change).toBe("rescheduled");

    // Old lineup token is revoked and S1's confirmation reset immediately on save,
    // even before the 4-minute batched reschedule notice goes out; S2 stays declined.
    expect(await resolveToken(db, oldToken, moveAt)).toBeNull();
    const slotRows = await db.select().from(lineupSlot);
    expect(slotRows.find((s) => s.personId === s1.id)?.confirmation).toBe("pending");
    expect(slotRows.find((s) => s.personId === s2.id)?.confirmation).toBe("declined");

    // Once the quiet window passes, S1 receives a lineup reschedule message and can reply Y to re-confirm.
    const sendAt = new Date(moveAt.getTime() + SCHEDULE_NOTICE_QUIET_MS);
    expect(await sendDueScheduleNotices(db, sendAt)).toEqual({ sent: 1, failed: 0 });
    const [newLineupMsg] = await db
      .select()
      .from(delivery)
      .where(and(eq(delivery.personId, s1.id), eq(delivery.kind, "lineup")))
      .orderBy(desc(delivery.createdAt))
      .limit(1);
    expect(newLineupMsg.body).toMatch(/moved from.*re-confirm/i);
    const confirmReply = await handleInboundSms(db, s1.phone!, "Y", new Date(sendAt.getTime() + HOUR));
    expect(confirmReply).toMatch(/^Confirmed: S1/);
    const [reconfirmed] = await db.select().from(lineupSlot).where(eq(lineupSlot.personId, s1.id));
    expect(reconfirmed.confirmation).toBe("confirmed");
  });

  it("cancelling a match with a published lineup revokes lineup tokens and skips pending/failed notices", async () => {
    const m = a.matches[0];
    const now = new Date(m.startsAt.getTime() - 5 * DAY);
    for (const p of a.players) {
      await recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "web" });
    }
    const ctx = (await loadMatchContext(db, m.id))!;
    const slots = suggestLineup({
      format: ctx.format,
      teamLevel: 3,
      matchDate: ymd(m.startsAt, ctx.team.timezone),
      candidates: ctx.candidates,
    });
    await publishLineup(db, m.id, slots, now);
    const [l] = await db.select().from(lineup).where(eq(lineup.matchId, m.id));
    await db
      .update(lineupNotice)
      .set({ status: "failed" })
      .where(and(eq(lineupNotice.lineupId, l.id), eq(lineupNotice.personId, slots["S1-1"]!)));

    await updateEvent(db, a.team.id, m.id, inputFrom(m, { status: "cancelled" }), { now: new Date(now.getTime() + HOUR) });

    const activeTokens = await db
      .select()
      .from(responseToken)
      .where(and(eq(responseToken.matchId, m.id)));
    expect(activeTokens.every((t) => t.revokedAt !== null)).toBe(true);

    const notices = await db.select().from(lineupNotice).where(eq(lineupNotice.lineupId, l.id));
    expect(notices.find((n) => n.personId === slots["S1-1"])?.status).toBe("skipped");

    const s1 = a.players.find((p) => p.id === slots["S1-1"])!;
    expect(await handleInboundSms(db, s1.phone!, "Y", new Date(now.getTime() + 2 * HOUR))).toMatch(/cancelled/i);
  });

  it("does not leak an unpublished draft lineup when rescheduling or cancelling", async () => {
    const m = a.matches[0];
    const now = new Date(m.startsAt.getTime() - 5 * DAY);
    // Save an unpublished draft without asking or recording answers.
    await saveLineup(db, m.id, { "S1-1": a.players[0].id });
    const res = await updateEvent(db, a.team.id, m.id, inputFrom(m, { status: "cancelled" }), { now });
    expect(res).toEqual({ ok: true, change: "cancelled", notified: 0, outcomes: [] });
    expect(await db.select().from(delivery)).toHaveLength(0);
  });

  it("location-only change notifies non-No players and preserves confirmations and reminder schedule", async () => {
    const m = a.matches[0];
    const askAt = new Date(m.startsAt.getTime() - 5 * DAY);
    await sendAsks(db, a.team.id, { now: askAt, matchIds: [m.id] });
    const [dan, tom] = a.players;
    await recordResponse(db, { matchId: m.id, personId: dan.id, response: "yes", source: "web" });
    await recordResponse(db, { matchId: m.id, personId: tom.id, response: "no", source: "web" });

    const beforeDeliveries = (await db.select().from(delivery)).length;
    const editAt = new Date(askAt.getTime() + HOUR);
    const res = await updateEvent(
      db,
      a.team.id,
      m.id,
      inputFrom(m, { venue: "Eastside Indoor Club", homeAway: "away" }),
      { now: editAt },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.change).toBe("location");
    expect(res.pending).toMatchObject({ recipients: 13 }); // all 14 except Tom (answered no)
    expect(await sendDueScheduleNotices(db, new Date(editAt.getTime() + SCHEDULE_NOTICE_QUIET_MS))).toEqual({ sent: 1, failed: 0 });

    const notices = (await db.select().from(delivery)).slice(beforeDeliveries);
    expect(notices).toHaveLength(13);
    expect(notices.some((d) => d.personId === tom.id)).toBe(false);
    expect(notices.find((d) => d.personId === dan.id)?.body).toContain("Eastside Indoor Club");

    // Existing availability requests remain intact for non-responders.
    expect(await db.select().from(availabilityRequest).where(eq(availabilityRequest.matchId, m.id))).toHaveLength(14);
  });

  it("rescheduling inside the ask window refreshes reminder clocks without double-asking non-responders", async () => {
    const m = a.matches[0];
    const askAt = new Date(m.startsAt.getTime() - 9 * DAY);
    await sendAsks(db, a.team.id, { now: askAt, matchIds: [m.id] });

    // Move by 1 day, 4 days after the original ask (when old reminder would have been due).
    const moveAt = new Date(askAt.getTime() + 4 * DAY);
    const beforeMove = (await db.select().from(delivery)).length;
    const res = await updateEvent(
      db,
      a.team.id,
      m.id,
      inputFrom(m, { startsAt: new Date(m.startsAt.getTime() + DAY) }),
      { now: moveAt },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.pending).toMatchObject({ recipients: 14 });
    const sendAt = new Date(moveAt.getTime() + SCHEDULE_NOTICE_QUIET_MS);
    expect(await sendDueScheduleNotices(db, sendAt)).toEqual({ sent: 1, failed: 0 });
    expect((await db.select().from(delivery)).length - beforeMove).toBe(14);

    // Next ask run immediately after should not double-ask anyone.
    const nextAsk = await sendAsks(db, a.team.id, { now: new Date(sendAt.getTime() + HOUR), matchIds: [m.id] });
    expect(nextAsk).toEqual({ asked: 0, messages: 0 });
    // Reminder immediately after reschedule should be suppressed (fresh 20h+ clock).
    const immediateRem = await sendReminders(db, a.team.id, new Date(sendAt.getTime() + HOUR));
    expect(immediateRem.messages).toBe(0);
  });

  it("deleting an upcoming asked event notifies affected players; deleting an untouched event notifies nobody", async () => {
    const untouched = a.matches[2];
    const r0 = await deleteEvent(db, a.team.id, untouched.id, { now: new Date("2026-12-01T12:00:00Z") });
    expect(r0).toEqual({ ok: true, notified: 0, outcomes: [] });

    const asked = a.matches[0];
    const askAt = new Date(asked.startsAt.getTime() - 5 * DAY);
    await sendAsks(db, a.team.id, { now: askAt, matchIds: [asked.id] });
    const requests = await db.select().from(availabilityRequest).where(eq(availabilityRequest.matchId, asked.id));
    expect(requests.length).toBeGreaterThan(0);

    const beforeDeliveries = (await db.select().from(delivery)).length;
    const r1 = await deleteEvent(db, a.team.id, asked.id, { now: new Date(askAt.getTime() + HOUR) });
    expect(r1).toMatchObject({ ok: true, notified: requests.length });
    expect((await db.select().from(delivery)).length - beforeDeliveries).toBe(requests.length);
    expect(await db.select().from(match).where(eq(match.id, asked.id))).toHaveLength(0);
  });

  it("refuses to delete an event with answers, a saved or published lineup, or results, and rolls back cleanly", async () => {
    const [answered, lined, publishedCleared, scored, draftOnly] = a.matches;
    const now = new Date(answered.startsAt.getTime() - 5 * DAY);
    await recordResponse(db, { matchId: answered.id, personId: a.players[0].id, response: "no", source: "web" });
    const rsvpPush = await saveBroadcast(
      db,
      a.team.id,
      {
        kind: "rsvp",
        title: "Need answers",
        body: "",
        channels: ["email"],
        matchId: answered.id,
        scheduledFor: new Date(now.getTime() + DAY),
      },
      { intent: "schedule", now },
    );

    // A saved (unpublished) lineup with one player in it; nobody has answered.
    await saveLineup(db, lined.id, { "S1-1": a.players[1].id }, { expectedRevision: 0, teamId: a.team.id });
    // A lineup that was published (sending notices) and later cleared to empty slots.
    const pub = await publishLineup(db, publishedCleared.id, { "S1-1": a.players[1].id }, { now, acceptOpenings: true });
    expect(pub.ok).toBe(true);
    if (!pub.ok) return;
    const cleared = await publishLineup(db, publishedCleared.id, {}, { now, acceptOpenings: true, expectedRevision: pub.revision, teamId: a.team.id });
    expect(cleared.ok).toBe(true);
    await db.insert(lineResult).values({ matchId: scored.id, line: "S1", outcome: "won", score: "6-1 6-1" });

    const beforeDeliveries = (await db.select().from(delivery)).length;
    for (const m of [answered, lined, publishedCleared, scored]) {
      const r = await deleteEvent(db, a.team.id, m.id, { now: new Date(m.startsAt.getTime() - DAY) });
      expect(r).toEqual({ ok: false, error: EVENT_HAS_HISTORY });
      expect(await db.select().from(match).where(eq(match.id, m.id))).toHaveLength(1);
    }
    expect((await db.select().from(delivery)).length).toBe(beforeDeliveries);
    expect(await db.select().from(availability).where(eq(availability.matchId, answered.id))).toHaveLength(1);
    expect(await db.select().from(lineResult).where(eq(lineResult.matchId, scored.id))).toHaveLength(1);
    // Refusal rolls back the transaction, so the scheduled RSVP broadcast stays scheduled.
    const [bRow] = await db.select().from(broadcast).where(eq(broadcast.id, rsvpPush.broadcast.id));
    expect(bRow.status).toBe("scheduled");

    // A what-if draft alone does not block deleting an event added by mistake.
    await db.insert(lineupDraft).values({ matchId: draftOnly.id, name: "Idea", slots: { "S1-1": a.players[1].id } });
    const delDraft = await deleteEvent(db, a.team.id, draftOnly.id, { now });
    expect(delDraft).toEqual({ ok: true, notified: 0, outcomes: [] });
    expect(await db.select().from(match).where(eq(match.id, draftOnly.id))).toHaveLength(0);

    // Cancelling keeps the history.
    const c = await updateEvent(db, a.team.id, answered.id, inputFrom(answered, { status: "cancelled" }), {
      now: new Date(answered.startsAt.getTime() - DAY),
    });
    expect(c.ok).toBe(true);
    expect(await db.select().from(availability).where(eq(availability.matchId, answered.id))).toHaveLength(1);
  });

  it("the database refuses a direct delete of an event with history but still lets a whole team be deleted", async () => {
    const [answered, scored, plain] = a.matches;
    await recordResponse(db, { matchId: answered.id, personId: a.players[0].id, response: "yes", source: "web" });
    await db.insert(lineResult).values({ matchId: scored.id, line: "D1", outcome: "lost" });

    for (const m of [answered, scored]) {
      const err = await db.delete(match).where(eq(match.id, m.id)).then(() => null, (e: unknown) => e);
      expect(String((err as { cause?: unknown } | null)?.cause ?? err)).toMatch(/cancel it instead/);
      expect(await db.select().from(match).where(eq(match.id, m.id))).toHaveLength(1);
    }
    // An event with no history can still be removed directly.
    await db.delete(match).where(eq(match.id, plain.id));
    expect(await db.select().from(match).where(eq(match.id, plain.id))).toHaveLength(0);

    // Deleting the team (as the demo wipe does) cascades through its events.
    await db.delete(team).where(eq(team.id, a.team.id));
    expect(await db.select().from(match).where(eq(match.teamId, a.team.id))).toHaveLength(0);
    expect(await db.select().from(availability).where(eq(availability.matchId, answered.id))).toHaveLength(0);
    // The other team is untouched.
    expect((await db.select().from(match).where(eq(match.teamId, b.team.id))).length).toBe(b.matches.length);
  });

  it("formats rescheduled times accurately across a DST spring-forward boundary", async () => {
    // America/New_York springs forward on Sun Mar 14, 2027 at 2:00 AM.
    // Sat Mar 13 6:00 PM EST = 23:00Z; Mon Mar 15 6:00 PM EDT = 22:00Z.
    const beforeDst = new Date("2027-03-13T23:00:00Z");
    const afterDst = new Date("2027-03-15T22:00:00Z");
    const [ev] = await db
      .insert(match)
      .values({
        teamId: a.team.id,
        kind: "match",
        startsAt: beforeDst,
        homeAway: "home",
        opponent: "Spring Opponent",
        venue: "Home club",
      })
      .returning();

    const now = new Date("2027-03-10T15:00:00Z");
    await recordResponse(db, { matchId: ev.id, personId: a.players[0].id, response: "yes", source: "web" });
    const res = await updateEvent(db, a.team.id, ev.id, inputFrom(ev, { startsAt: afterDst }), { now });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.pending).toMatchObject({ recipients: 1 });
    expect(await sendDueScheduleNotices(db, new Date(now.getTime() + SCHEDULE_NOTICE_QUIET_MS))).toEqual({ sent: 1, failed: 0 });

    const [msg] = await db.select().from(delivery).where(eq(delivery.personId, a.players[0].id));
    expect(msg.body).toContain("Sat 3/13 6:00pm");
    expect(msg.body).toContain("Mon 3/15 6:00pm");
  });
});
