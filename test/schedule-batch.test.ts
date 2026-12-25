import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb } from "./db";
import { resendReply } from "./resend";
import type { DB } from "@/db";
import {
  availability,
  availabilityRequest,
  delivery,
  lineupSlot,
  match,
  membership,
  person,
  scheduleNotice,
  team,
  type Match,
} from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import {
  askPlayers,
  handleInboundSms,
  nudgePlayers,
  recordResponse,
  resolveToken,
  runScheduled,
  sendAsks,
  sendReminders,
} from "@/lib/availability";
import { pingNonResponders, saveBroadcast, sendDueBroadcasts } from "@/lib/broadcast";
import { suggestLineup } from "@/lib/lineup";
import { loadMatchContext, publishLineup, retryLineupNotices } from "@/lib/lineup-service";
import { saveLineResults } from "@/lib/results";
import {
  deleteEvent,
  eventVersion,
  gaveUpScheduleNotice,
  MAX_SCHEDULE_NOTICE_ATTEMPTS,
  SCHEDULE_NOTICE_MAX_WAIT_MS,
  SCHEDULE_NOTICE_QUIET_MS,
  SCHEDULE_NOTICE_RETRY_MS,
  scheduleNoticeStatus,
  sendDueScheduleNotices,
  sendScheduleNoticeNow,
  updateEvent,
  type EventUpdateInput,
} from "@/lib/schedule";
import { shortWhen, toLocalInput, ymd } from "@/lib/time";
import { sendScheduleNoticeNowAction, updateMatchAction } from "@/app/actions";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const auth = vi.hoisted(() => ({ teamId: "", revalidatePath: vi.fn() }));
let db: DB;

vi.mock("@/db", () => ({ getDb: async () => db }));
vi.mock("next/cache", () => ({ revalidatePath: auth.revalidatePath }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${to}`); } }));
vi.mock("@/lib/auth", () => ({
  requireCaptain: async (teamId: string) => {
    if (teamId !== auth.teamId) throw new Error("Only captains can do that.");
    const [cap] = await db
      .select({ personId: membership.personId })
      .from(membership)
      .where(and(eq(membership.teamId, teamId), eq(membership.role, "captain"), eq(membership.active, true)))
      .limit(1);
    if (!cap) throw new Error("Only captains can do that.");
    return { id: cap.personId };
  },
}));

function inputFrom(m: Match, overrides: Partial<EventUpdateInput> = {}): EventUpdateInput {
  return {
    kind: m.kind,
    stage: m.stage,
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

function formFor(m: Match, tz: string, overrides: Record<string, string | null> = {}) {
  const fd = new FormData();
  const base: Record<string, string | null> = {
    teamId: m.teamId,
    matchId: m.id,
    eventVersion: eventVersion(m),
    kind: m.kind,
    stage: m.stage,
    title: m.title ?? "",
    opponent: m.opponent,
    homeAway: m.homeAway,
    venue: m.venue ?? "",
    startsAt: toLocalInput(m.startsAt, tz),
    endsAt: m.endsAt ? toLocalInput(m.endsAt, tz) : "",
    price: m.priceCents != null ? String(m.priceCents / 100) : "",
    priceNote: m.priceNote ?? "",
    capacity: m.capacity != null ? String(m.capacity) : "",
    leader: m.leader ?? "",
    notes: m.notes ?? "",
    status: m.status,
    ...overrides,
  };
  for (const [k, v] of Object.entries(base)) if (v !== null) fd.set(k, v);
  return fd;
}

let a: Awaited<ReturnType<typeof seedNct>>;
let b: Awaited<ReturnType<typeof seedNct>>;

beforeEach(async () => {
  db = (await createTestDb()) as DB;
  a = await seedNct(db);
  b = await seedNct(db, { captainEmail: "other@example.com", captainPhone: "+18605550199" });
  auth.teamId = a.team.id;
  auth.revalidatePath.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("batched schedule-edit notices", () => {
  it("waits 4 minutes after the last edit, combines quick follow-ups into one net-change message, and caps at 10 minutes", async () => {
    const m = a.matches[0];
    const t0 = new Date(m.startsAt.getTime() - 5 * DAY);
    await sendAsks(db, a.team.id, { matchIds: [m.id], now: new Date(t0.getTime() - HOUR) });
    const before = (await db.select().from(delivery)).length;

    // Edit 1 at t0: move start time (+1 hour). Due at t0 + 4m.
    const movedStart = new Date(m.startsAt.getTime() + HOUR);
    const r1 = await updateEvent(db, a.team.id, m.id, inputFrom(m, { startsAt: movedStart }), { now: t0 });
    expect(r1).toMatchObject({
      ok: true,
      change: "rescheduled",
      notified: 0,
      pending: { dueAt: new Date(t0.getTime() + SCHEDULE_NOTICE_QUIET_MS), recipients: 14 },
    });
    expect((await db.select().from(delivery)).length).toBe(before);

    // Nothing goes out 1ms before dueAt.
    expect(await sendDueScheduleNotices(db, new Date(t0.getTime() + SCHEDULE_NOTICE_QUIET_MS - 1))).toEqual({ sent: 0, failed: 0 });

    // Edit 2 at t0 + 3m: change venue. Pushes dueAt to t0 + 7m (still <= t0 + 10m).
    const [m1] = await db.select().from(match).where(eq(match.id, m.id));
    const t3 = new Date(t0.getTime() + 3 * MINUTE);
    const r2 = await updateEvent(db, a.team.id, m.id, inputFrom(m1, { venue: "Eastside Indoor" }), { now: t3 });
    expect(r2).toMatchObject({
      ok: true,
      change: "rescheduled",
      pending: { dueAt: new Date(t3.getTime() + SCHEDULE_NOTICE_QUIET_MS), recipients: 14 },
    });

    // Notes-only edit at t0 + 5m does NOT extend dueAt.
    const [m2] = await db.select().from(match).where(eq(match.id, m.id));
    const rNotes = await updateEvent(db, a.team.id, m.id, inputFrom(m2, { notes: "Bring towels" }), { now: new Date(t0.getTime() + 5 * MINUTE) });
    expect(rNotes).toMatchObject({
      ok: true,
      pending: { dueAt: new Date(t3.getTime() + SCHEDULE_NOTICE_QUIET_MS) },
    });

    // Edit 3 at t0 + 6m and Edit 4 at t0 + 8m: dueAt caps at t0 + 10m (not t0 + 12m).
    const [m3] = await db.select().from(match).where(eq(match.id, m.id));
    const finalStart = new Date(m.startsAt.getTime() + 2 * HOUR);
    await updateEvent(db, a.team.id, m.id, inputFrom(m3, { startsAt: finalStart }), { now: new Date(t0.getTime() + 6 * MINUTE) });
    const [m4] = await db.select().from(match).where(eq(match.id, m.id));
    const r4 = await updateEvent(db, a.team.id, m.id, inputFrom(m4, { venue: "Westside Club" }), { now: new Date(t0.getTime() + 8 * MINUTE) });
    const cap = new Date(t0.getTime() + SCHEDULE_NOTICE_MAX_WAIT_MS);
    expect(r4).toMatchObject({ ok: true, pending: { dueAt: cap } });

    // Still quiet at t0 + 9m59s; sends ONE combined message at t0 + 10m.
    expect(await sendDueScheduleNotices(db, new Date(cap.getTime() - 1000))).toEqual({ sent: 0, failed: 0 });
    expect(await sendDueScheduleNotices(db, cap)).toEqual({ sent: 1, failed: 0 });

    const sent = (await db.select().from(delivery)).slice(before);
    expect(sent).toHaveLength(14);
    expect(sent[0].body).toContain("7:30pm");
    expect(sent[0].body).toContain("9:30pm");
    expect(sent[0].body).toContain("Westside Club");
    expect(sent[0].body).not.toContain("Eastside Indoor");
    expect(sent[0].body).not.toContain("8:30pm");
    expect(await db.select().from(scheduleNotice)).toEqual([]);
  });

  it("sends nothing and clears the pending row if edited back to what players were last told", async () => {
    const m = a.matches[0];
    const t0 = new Date(m.startsAt.getTime() - 5 * DAY);
    await sendAsks(db, a.team.id, { matchIds: [m.id], now: new Date(t0.getTime() - HOUR) });
    const before = (await db.select().from(delivery)).length;

    await updateEvent(db, a.team.id, m.id, inputFrom(m, { startsAt: new Date(m.startsAt.getTime() + HOUR), venue: "Other Club" }), { now: t0 });
    expect(await db.select().from(scheduleNotice)).toHaveLength(1);

    const [edited] = await db.select().from(match).where(eq(match.id, m.id));
    const back = await updateEvent(db, a.team.id, m.id, inputFrom(edited, { startsAt: m.startsAt, venue: m.venue }), {
      now: new Date(t0.getTime() + 2 * MINUTE),
    });
    expect(back).toEqual({ ok: true, change: "none", notified: 0, outcomes: [], reverted: true });
    expect(await db.select().from(scheduleNotice)).toEqual([]);
    expect((await db.select().from(delivery)).length).toBe(before);
  });

  it("sends immediately when old or new start time is within 24 hours, combining any waiting edit", async () => {
    const m = a.matches[0];
    const t0 = new Date(m.startsAt.getTime() - 2 * DAY);
    await sendAsks(db, a.team.id, { matchIds: [m.id], now: new Date(t0.getTime() - DAY) });
    const before = (await db.select().from(delivery)).length;

    // First edit at 2 days out queues a pending venue edit.
    const r1 = await updateEvent(db, a.team.id, m.id, inputFrom(m, { venue: "Indoor Bubble" }), { now: t0 });
    expect(r1).toMatchObject({ ok: true, pending: { recipients: 14 } });

    // Second edit moves the match to 12 hours from now -> sends immediately with BOTH time and venue!
    const [m1] = await db.select().from(match).where(eq(match.id, m.id));
    const soonStart = new Date(t0.getTime() + 12 * HOUR);
    const r2 = await updateEvent(db, a.team.id, m.id, inputFrom(m1, { startsAt: soonStart }), { now: new Date(t0.getTime() + MINUTE) });
    expect(r2).toMatchObject({ ok: true, change: "rescheduled", notified: 14 });
    expect(await db.select().from(scheduleNotice)).toEqual([]);
    const sent = (await db.select().from(delivery)).slice(before);
    expect(sent).toHaveLength(14);
    expect(sent[0].body).toContain("Indoor Bubble");

    // Moving a match whose OLD start is within 24h out to next week also sends immediately.
    const before2 = (await db.select().from(delivery)).length;
    const [m2] = await db.select().from(match).where(eq(match.id, m.id));
    const r3 = await updateEvent(
      db,
      a.team.id,
      m.id,
      inputFrom(m2, { startsAt: new Date(soonStart.getTime() + 7 * DAY) }),
      { now: new Date(soonStart.getTime() - 6 * HOUR) },
    );
    expect(r3).toMatchObject({ ok: true, change: "rescheduled", notified: 14 });
    expect((await db.select().from(delivery)).length - before2).toBe(14);
  });

  it("sends cancellation or deletion immediately describing the details players were last told", async () => {
    const [mCancel, mDelete] = a.matches;
    const t0 = new Date(mCancel.startsAt.getTime() - 5 * DAY);
    await sendAsks(db, a.team.id, { matchIds: [mCancel.id, mDelete.id], now: new Date(t0.getTime() - HOUR) });

    // Move mCancel +3 hours (queued), then cancel 1 minute later -> cancellation cites the ORIGINAL time.
    await updateEvent(db, a.team.id, mCancel.id, inputFrom(mCancel, { startsAt: new Date(mCancel.startsAt.getTime() + 3 * HOUR), venue: "Unsent Club" }), { now: t0 });
    const [editedCancel] = await db.select().from(match).where(eq(match.id, mCancel.id));
    const beforeCancel = (await db.select().from(delivery)).length;
    const cancelled = await updateEvent(db, a.team.id, mCancel.id, inputFrom(editedCancel, { status: "cancelled" }), { now: new Date(t0.getTime() + MINUTE) });
    expect(cancelled).toMatchObject({ ok: true, change: "cancelled", notified: 14 });
    const cancelMsgs = (await db.select().from(delivery)).slice(beforeCancel);
    expect(cancelMsgs[0].body).toContain("7:30pm");
    expect(cancelMsgs[0].body).not.toContain("10:30pm");
    expect(cancelMsgs[0].body).not.toContain("Unsent Club");
    expect(await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, mCancel.id))).toEqual([]);

    // Move mDelete +3 hours (queued), then delete 1 minute later -> cancellation cites the ORIGINAL time.
    await updateEvent(db, a.team.id, mDelete.id, inputFrom(mDelete, { startsAt: new Date(mDelete.startsAt.getTime() + 3 * HOUR), venue: "Ghost Club" }), { now: t0 });
    const beforeDel = (await db.select().from(delivery)).length;
    const deleted = await deleteEvent(db, a.team.id, mDelete.id, { now: new Date(t0.getTime() + MINUTE) });
    expect(deleted).toMatchObject({ ok: true, notified: 14 });
    const delMsgs = (await db.select().from(delivery)).slice(beforeDel);
    expect(delMsgs[0].body).toContain("3:00pm");
    expect(delMsgs[0].body).not.toContain("6:00pm");
    expect(delMsgs[0].body).not.toContain("Ghost Club");
    expect(await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, mDelete.id))).toEqual([]);
  });

  it("preserves availability_request on cancel so unanswered players are notified if the event reopens", async () => {
    const m = a.matches[0];
    const askAt = new Date(m.startsAt.getTime() - 6 * DAY);
    await sendAsks(db, a.team.id, { matchIds: [m.id], now: askAt });
    const [answered, silent] = a.players;
    await recordResponse(db, { matchId: m.id, personId: answered.id, response: "yes", source: "web" });

    // Cancel: availability_request stays, reminders skip cancelled matches.
    const cancelAt = new Date(askAt.getTime() + DAY);
    await updateEvent(db, a.team.id, m.id, inputFrom(m, { status: "cancelled" }), { now: cancelAt });
    expect(await db.select().from(availabilityRequest).where(eq(availabilityRequest.matchId, m.id))).toHaveLength(14);
    expect((await sendReminders(db, a.team.id, new Date(cancelAt.getTime() + 3 * DAY))).messages).toBe(0);

    // Reopen: queued, then once due, BOTH answered and silent (never answered!) are notified.
    const [cancelledRow] = await db.select().from(match).where(eq(match.id, m.id));
    const reopenAt = new Date(cancelAt.getTime() + 2 * HOUR);
    const beforeReopen = (await db.select().from(delivery)).length;
    const reopened = await updateEvent(db, a.team.id, m.id, inputFrom(cancelledRow, { status: "scheduled" }), { now: reopenAt });
    expect(reopened).toMatchObject({ ok: true, change: "reopened", pending: { recipients: 14 } });

    expect(await sendDueScheduleNotices(db, new Date(reopenAt.getTime() + SCHEDULE_NOTICE_QUIET_MS))).toEqual({ sent: 1, failed: 0 });
    const reopenMsgs = (await db.select().from(delivery)).slice(beforeReopen);
    expect(reopenMsgs).toHaveLength(14);
    const silentMsg = reopenMsgs.find((d) => d.personId === silent.id)!;
    expect(silentMsg.body).toContain("is back on for");
    if (silentMsg.channel === "email") {
      expect(silentMsg.subject).toMatch(/^Back on the schedule:/);
      expect(silentMsg.body).toContain("Can you play?");
    } else {
      expect(silentMsg.body).toContain("Reply Y, N or M");
    }
  });

  it("revokes old lineup tokens and resets confirmations immediately on save, even while the notice waits", async () => {
    const m = a.matches[0];
    const now = new Date(m.startsAt.getTime() - 5 * DAY);
    for (const p of a.players) await recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "web" });
    const ctx = (await loadMatchContext(db, m.id))!;
    const slots = suggestLineup({ format: ctx.format, teamLevel: 3, matchDate: ymd(m.startsAt, ctx.team.timezone), candidates: ctx.candidates });
    await publishLineup(db, m.id, slots, now);
    const s1Id = slots["S1-1"]!;
    await db.update(lineupSlot).set({ confirmation: "confirmed" }).where(eq(lineupSlot.personId, s1Id));
    const [lineupMsg] = await db.select().from(delivery).where(and(eq(delivery.personId, s1Id), eq(delivery.kind, "lineup")));
    const oldToken = lineupMsg.body.match(/\/r\/([A-Za-z0-9_-]{22})/)![1];
    expect(await resolveToken(db, oldToken, now)).not.toBeNull();

    const moveAt = new Date(now.getTime() + HOUR);
    const before = (await db.select().from(delivery)).length;
    const res = await updateEvent(db, a.team.id, m.id, inputFrom(m, { startsAt: new Date(m.startsAt.getTime() + DAY) }), { now: moveAt });
    expect(res).toMatchObject({ ok: true, pending: { recipients: a.players.length } });
    // Message hasn't gone out yet, yet token is already revoked and confirmation is already pending!
    expect((await db.select().from(delivery)).length).toBe(before);
    expect(await resolveToken(db, oldToken, moveAt)).toBeNull();
    const [slot] = await db.select().from(lineupSlot).where(eq(lineupSlot.personId, s1Id));
    expect(slot.confirmation).toBe("pending");
  });

  it("sends due schedule notices outside SEND_WINDOW, skips actively pending events for asks/reminders, and never blocks captain alerts or exhausted notices", async () => {
    const m = a.matches[0];
    const askAt = new Date(m.startsAt.getTime() - 7 * DAY);
    await db.update(team).set({ autoAsksSince: askAt }).where(eq(team.id, a.team.id));
    await sendAsks(db, a.team.id, { matchIds: [m.id], now: askAt });

    // Add a player who hasn't been asked yet, to prove auto-asks skip actively pending events.
    const [unasked] = await db
      .insert(person)
      .values({ name: "Auto Ask Skip", email: "autoask@example.com", channel: "email" })
      .returning();
    await db.insert(membership).values({ teamId: a.team.id, personId: unasked.id, role: "player" });

    // Edit venue inside the 72h captain alert window and reminder window at 9:30 AM local.
    const alertWindowTime = new Date(m.startsAt.getTime() - 58 * HOUR); // 9:30am local
    await updateEvent(db, a.team.id, m.id, inputFrom(m, { venue: "New Club" }), { now: alertWindowTime });

    // While actively pending (t + 1m): runScheduled skips reminders and auto-asks,
    // but captain alerts (72h court-fee warning) are NEVER blocked!
    const duringWait = new Date(alertWindowTime.getTime() + MINUTE);
    const skippedRun = await runScheduled(db, duringWait);
    expect(skippedRun.scheduleNotices).toBe(0);
    expect(skippedRun.reminders).toBe(0);
    const [alerted] = await db.select().from(match).where(eq(match.id, m.id));
    expect(alerted.captainAlertedAt).not.toBeNull();
    expect(
      await db.select().from(availabilityRequest).where(and(eq(availabilityRequest.matchId, m.id), eq(availabilityRequest.personId, unasked.id))),
    ).toEqual([]);
    expect((await sendReminders(db, a.team.id, duringWait)).messages).toBe(0);

    // If a notice is exhausted (sendAttempts >= 8), reminders and auto-asks are NOT blocked!
    await db
      .update(scheduleNotice)
      .set({ sendAttempts: MAX_SCHEDULE_NOTICE_ATTEMPTS, retryAfter: duringWait })
      .where(eq(scheduleNotice.matchId, m.id));
    expect((await sendReminders(db, a.team.id, duringWait)).messages).toBeGreaterThan(0);
    const afterExhaustedRun = await runScheduled(db, duringWait);
    expect(afterExhaustedRun.askMessages).toBeGreaterThan(0);

    // Reset notice to actively pending and test 2:00 AM Eastern (outside SEND_WINDOW): schedule notice STILL goes out!
    await db
      .update(scheduleNotice)
      .set({ sendAttempts: 0, retryAfter: null })
      .where(eq(scheduleNotice.matchId, m.id));
    const night = new Date("2027-01-07T07:00:00Z"); // 2:00 AM EST
    const nightRun = await runScheduled(db, night);
    expect(nightRun).toMatchObject({ outsideWindow: 2, scheduleNotices: 1, reminders: 0, captainAlerts: 0 });
    expect(await db.select().from(scheduleNotice)).toEqual([]);
  });

  it("clears pending schedule notices when an event is marked played or its start time passes before send", async () => {
    const [m1, m2] = a.matches;
    const t0 = new Date(m1.startsAt.getTime() - 5 * DAY);
    for (const p of a.players) await recordResponse(db, { matchId: m1.id, personId: p.id, response: "yes", source: "web" });
    await sendAsks(db, a.team.id, { matchIds: [m2.id], now: t0 });

    const ctx = (await loadMatchContext(db, m1.id))!;
    const slots = suggestLineup({ format: ctx.format, teamLevel: 3, matchDate: ymd(m1.startsAt, ctx.team.timezone), candidates: ctx.candidates });
    await publishLineup(db, m1.id, slots, t0);

    // Queue pending notices on both matches.
    await updateEvent(db, a.team.id, m1.id, inputFrom(m1, { venue: "Club X" }), { now: new Date(t0.getTime() + HOUR) });
    await updateEvent(db, a.team.id, m2.id, inputFrom(m2, { venue: "Club Y" }), { now: new Date(t0.getTime() + HOUR) });
    expect(await db.select().from(scheduleNotice)).toHaveLength(2);

    // Entering results marks m1 played and clears its pending schedule notice immediately.
    const scored = await saveLineResults(db, a.team.id, m1.id, [{ line: "S1", outcome: "won", score: "6-2 6-3" }], new Date(m1.startsAt.getTime() + HOUR));
    expect(scored.ok).toBe(true);
    expect(await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, m1.id))).toEqual([]);

    // m2's start time passes before dispatch -> cleared silently without sending.
    const before = (await db.select().from(delivery)).length;
    expect(await sendDueScheduleNotices(db, new Date(m2.startsAt.getTime() + MINUTE))).toEqual({ sent: 0, failed: 0 });
    expect(await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, m2.id))).toEqual([]);
    expect((await db.select().from(delivery)).length).toBe(before);
  });

  it("backs off exponentially when delivery fails, stops at 8 attempts, and resets on a new edit or Send now", async () => {
    const m = a.matches[0];
    const t0 = new Date(m.startsAt.getTime() - 5 * DAY);
    await sendAsks(db, a.team.id, { matchIds: [m.id], now: new Date(t0.getTime() - HOUR) });
    await updateEvent(db, a.team.id, m.id, inputFrom(m, { startsAt: new Date(m.startsAt.getTime() + HOUR) }), { now: t0 });

    // Configure Resend to refuse every email, Twilio off -> every reachable send fails.
    vi.stubEnv("APP_URL", "https://linecall.example");
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "Line Call Club <club@example.com>");
    vi.stubEnv("TWILIO_ACCOUNT_SID", "");
    vi.stubEnv("TWILIO_AUTH_TOKEN", "");
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => resendReply(url, init, () => "Provider down"));
    vi.stubGlobal("fetch", fetchMock);
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    let clock = new Date(t0.getTime() + SCHEDULE_NOTICE_QUIET_MS);
    for (let attempt = 0; attempt < MAX_SCHEDULE_NOTICE_ATTEMPTS; attempt++) {
      expect(await sendDueScheduleNotices(db, clock)).toEqual({ sent: 0, failed: 1 });
      const [row] = await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, m.id));
      expect(row.sendAttempts).toBe(attempt + 1);
      const expectedWait = SCHEDULE_NOTICE_RETRY_MS * 2 ** attempt;
      expect(row.retryAfter!.getTime() - clock.getTime()).toBe(expectedWait);
      // Preserves availability_request while retrying so unanswered players aren't lost.
      expect(await db.select().from(availabilityRequest).where(eq(availabilityRequest.matchId, m.id))).toHaveLength(14);
      // Not retried before retryAfter.
      expect(await sendDueScheduleNotices(db, new Date(row.retryAfter!.getTime() - 1000))).toEqual({ sent: 0, failed: 0 });
      clock = row.retryAfter!;
    }
    expect(errSpy).toHaveBeenCalledTimes(MAX_SCHEDULE_NOTICE_ATTEMPTS);

    // At 8 attempts: gaveUpScheduleNotice is true, and dispatch no longer retries it.
    const [exhausted] = await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, m.id));
    expect(gaveUpScheduleNotice(exhausted)).toBe(true);
    expect(await sendDueScheduleNotices(db, new Date(clock.getTime() + DAY))).toEqual({ sent: 0, failed: 0 });

    // Provider recovers; Send now succeeds and clears the exhausted notice (still describing original -> moved).
    fetchMock.mockImplementation(async (url, init) => resendReply(url, init));
    const sentNow = await sendScheduleNoticeNow(db, a.team.id, m.id, new Date(clock.getTime() + DAY));
    expect(sentNow).toMatchObject({ ok: true, sent: true, failed: false, notified: 14 });
    expect(await db.select().from(scheduleNotice)).toEqual([]);
  });

  it("deduplicates publishLineup during a pending schedule notice (first publish and republish)", async () => {
    // --- First publish ---
    const m1 = a.matches[0];
    const t0 = new Date(m1.startsAt.getTime() - 5 * DAY);
    const noPlayer = a.players[a.players.length - 1];
    for (const p of a.players) {
      await recordResponse(db, { matchId: m1.id, personId: p.id, response: p.id === noPlayer.id ? "no" : "yes", source: "web" });
    }
    const moved1 = new Date(m1.startsAt.getTime() + HOUR);
    await updateEvent(db, a.team.id, m1.id, inputFrom(m1, { startsAt: moved1, venue: "Eastside" }), { now: t0 });
    expect(await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, m1.id))).toHaveLength(1);

    const ctx1 = (await loadMatchContext(db, m1.id))!;
    const slots1 = suggestLineup({ format: ctx1.format, teamLevel: 3, matchDate: ymd(moved1, ctx1.team.timezone), candidates: ctx1.candidates });
    const beforePub1 = (await db.select().from(delivery)).length;
    const pub1 = await publishLineup(db, m1.id, slots1, new Date(t0.getTime() + MINUTE));
    expect(pub1.ok).toBe(true);
    expect(await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, m1.id))).toEqual([]);

    const msgs1 = (await db.select().from(delivery)).slice(beforePub1);
    const assignedIds = new Set(Object.values(slots1));
    // Every single active player got EXACTLY ONE message:
    // - assigned & sitting-out (info) players got a lineup email that ALSO explains the move (+ answer buttons for info)
    // - No player (skipped from info) got the reschedule notice directly!
    for (const p of a.players) {
      const mine = msgs1.filter((d) => d.personId === p.id);
      expect(mine, p.name).toHaveLength(1);
      expect(mine[0].body).toContain("moved from");
      expect(mine[0].body).toContain("Eastside");
      if (p.id === noPlayer.id) {
        expect(mine[0].kind).toBe("ask");
      } else {
        expect(mine[0].kind).toBe("lineup");
        if (!assignedIds.has(p.id)) {
          // Sitting-out (info) players get answer buttons/prompt for the new time in the same email!
          expect(mine[0].body).toMatch(/Yes:|Reply Y, N or M/);
        }
      }
    }

    // --- Republish (v2) during a pending reschedule ---
    const [m1Now] = await db.select().from(match).where(eq(match.id, m1.id));
    const moved2 = new Date(moved1.getTime() + HOUR);
    await updateEvent(db, a.team.id, m1.id, inputFrom(m1Now, { startsAt: moved2 }), { now: new Date(t0.getTime() + 10 * MINUTE) });
    // Swap S1-1 out for an unused Yes player (everyone else's spot is unchanged).
    const unusedYes = a.players.find((p) => p.id !== noPlayer.id && !Object.values(slots1).includes(p.id))!;
    const removedS1 = slots1["S1-1"]!;
    const unchangedS2 = slots1["S2-1"]!;
    const slots2 = { ...slots1, "S1-1": unusedYes.id };
    const beforePub2 = (await db.select().from(delivery)).length;
    const pub2 = await publishLineup(db, m1.id, slots2, new Date(t0.getTime() + 11 * MINUTE));
    expect(pub2.ok).toBe(true);
    expect(await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, m1.id))).toEqual([]);

    const msgs2 = (await db.select().from(delivery)).slice(beforePub2);
    // Newly assigned & removed got ONLY their lineup change email (with move context + answer buttons for removal!).
    expect(msgs2.filter((d) => d.personId === unusedYes.id)).toHaveLength(1);
    expect(msgs2.filter((d) => d.personId === unusedYes.id)[0].kind).toBe("lineup");
    expect(msgs2.filter((d) => d.personId === unusedYes.id)[0].body).toContain("moved from");
    expect(msgs2.filter((d) => d.personId === removedS1)).toHaveLength(1);
    expect(msgs2.filter((d) => d.personId === removedS1)[0].kind).toBe("lineup");
    expect(msgs2.filter((d) => d.personId === removedS1)[0].body).toContain("moved from");
    expect(msgs2.filter((d) => d.personId === removedS1)[0].body).toMatch(/Yes:|Reply Y, N or M/);
    // Unchanged S2 player STILL got the reschedule notice asking them to re-confirm!
    expect(msgs2.filter((d) => d.personId === unchangedS2)).toHaveLength(1);
    expect(msgs2.filter((d) => d.personId === unchangedS2)[0].body).toContain("moved from");
    // No player STILL got the reschedule notice!
    expect(msgs2.filter((d) => d.personId === noPlayer.id)).toHaveLength(1);
    expect(msgs2.filter((d) => d.personId === noPlayer.id)[0].body).toContain("moved from");
  });

  it("flushes waiting schedule notices in askPlayers and nudgePlayers without double-emailing", async () => {
    const [m1, m2] = a.matches;
    const t0 = new Date(m1.startsAt.getTime() - 5 * DAY);
    await sendAsks(db, a.team.id, { matchIds: [m1.id, m2.id], now: new Date(t0.getTime() - HOUR) });

    // Add a brand-new player who was never asked about m1.
    const [newbie] = await db
      .insert(person)
      .values({ name: "New Player", email: "newbie@example.com", channel: "email" })
      .returning();
    await db.insert(membership).values({ teamId: a.team.id, personId: newbie.id, role: "player" });

    // Reschedule m1 (queued), then call askPlayers -> flushes reschedule to existing 14, asks newbie with NEW time, zero double-emails!
    const moved1 = new Date(m1.startsAt.getTime() + HOUR);
    await updateEvent(db, a.team.id, m1.id, inputFrom(m1, { startsAt: moved1 }), { now: t0 });
    const beforeAsk = (await db.select().from(delivery)).length;
    const askRes = await askPlayers(db, a.team.id, { matchIds: [m1.id], now: new Date(t0.getTime() + MINUTE) });
    expect(askRes).toMatchObject({ asked: 1, messages: 1, stale: false });
    expect(await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, m1.id))).toEqual([]);
    const askMsgs = (await db.select().from(delivery)).slice(beforeAsk);
    expect(askMsgs).toHaveLength(15); // 14 reschedule + 1 ask to newbie
    for (const p of [...a.players, newbie]) {
      expect(askMsgs.filter((d) => d.personId === p.id), p.name).toHaveLength(1);
    }
    expect(askMsgs.find((d) => d.personId === newbie.id)!.body).toContain("8:30pm");

    // Reschedule m2 (queued), then call nudgePlayers -> flushes reschedule once, no duplicate reminders!
    const moved2 = new Date(m2.startsAt.getTime() + HOUR);
    await updateEvent(db, a.team.id, m2.id, inputFrom(m2, { startsAt: moved2 }), { now: t0 });
    const beforeNudge = (await db.select().from(delivery)).length;
    const nudgeRes = await nudgePlayers(db, a.team.id, m2.id, { now: new Date(t0.getTime() + MINUTE) });
    expect(nudgeRes.messages).toBe(15); // 14 got flushed reschedule + newbie got first ask
    expect(await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, m2.id))).toEqual([]);
    const nudgeMsgs = (await db.select().from(delivery)).slice(beforeNudge);
    expect(nudgeMsgs).toHaveLength(15);
    for (const p of [...a.players, newbie]) {
      expect(nudgeMsgs.filter((d) => d.personId === p.id), p.name).toHaveLength(1);
    }
  });

  it("shows clear captain status messages and enforces cross-team authorization on Send now", async () => {
    const m = a.matches[0];
    await sendAsks(db, a.team.id, { matchIds: [m.id], now: new Date(m.startsAt.getTime() - 5 * DAY) });

    // Captain edits venue -> status says when players will hear about it.
    const r1 = await updateMatchAction(undefined, formFor(m, a.team.timezone, { venue: "Eastside Indoor" }));
    expect(r1?.message).toMatch(/^Saved, and 14 players will hear about it around \d{1,2}:\d{2} [AP]M$/);
    expect(await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, m.id))).toHaveLength(1);

    // Captain edits venue back -> status says nobody needs a message.
    const [edited] = await db.select().from(match).where(eq(match.id, m.id));
    const rBack = await updateMatchAction(undefined, formFor(edited, a.team.timezone, { venue: m.venue ?? "" }));
    expect(rBack?.message).toBe("Saved, and nobody needs a message because it’s back to what they were told");
    expect(await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, m.id))).toEqual([]);

    // Queue again and click Send now via server action.
    const [restored] = await db.select().from(match).where(eq(match.id, m.id));
    await updateMatchAction(undefined, formFor(restored, a.team.timezone, { venue: "Westside Club" }));
    const fd = new FormData();
    fd.set("teamId", a.team.id);
    fd.set("matchId", m.id);
    const nowRes = await sendScheduleNoticeNowAction(undefined, fd);
    expect(nowRes?.message).toMatch(/^Simulated for 14 players/);
    expect(await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, m.id))).toEqual([]);

    // Cross-team authorization: Team A's captain cannot flush Team B's pending schedule notice.
    const theirs = b.matches[0];
    await sendAsks(db, b.team.id, { matchIds: [theirs.id], now: new Date(theirs.startsAt.getTime() - 5 * DAY) });
    await updateEvent(db, b.team.id, theirs.id, inputFrom(theirs, { venue: "Their Club" }), { now: new Date(theirs.startsAt.getTime() - 4 * DAY) });

    const badTeamFd = new FormData();
    badTeamFd.set("teamId", b.team.id);
    badTeamFd.set("matchId", theirs.id);
    await expect(sendScheduleNoticeNowAction(undefined, badTeamFd)).rejects.toThrow("Only captains");

    const spoofedFd = new FormData();
    spoofedFd.set("teamId", a.team.id);
    spoofedFd.set("matchId", theirs.id);
    await expect(sendScheduleNoticeNowAction(undefined, spoofedFd)).rejects.toThrow(/isn't on this team/);
    await expect(sendScheduleNoticeNow(db, a.team.id, theirs.id)).rejects.toThrow(/isn't on this team/);
    // Team B's pending notice is untouched.
    expect(await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, theirs.id))).toHaveLength(1);
  });

  it("enforces database check constraints and composite team FK on schedule_notice", async () => {
    const m = a.matches[0];
    const now = "2027-01-01T12:00:00Z";
    const later = "2027-01-01T12:04:00Z";
    const earlier = "2027-01-01T11:59:00Z";
    const badQueries = [
      // Cross-team FK mismatch
      sql`insert into schedule_notice (team_id, match_id, starts_at, home_away, kind, status, first_changed_at, last_changed_at, due_at)
          values (${b.team.id}, ${m.id}, ${m.startsAt.toISOString()}, 'home', 'match', 'scheduled', ${now}, ${now}, ${later})`,
      // last_changed_at < first_changed_at
      sql`insert into schedule_notice (team_id, match_id, starts_at, home_away, kind, status, first_changed_at, last_changed_at, due_at)
          values (${a.team.id}, ${m.id}, ${m.startsAt.toISOString()}, 'home', 'match', 'scheduled', ${now}, ${earlier}, ${later})`,
      // due_at < first_changed_at
      sql`insert into schedule_notice (team_id, match_id, starts_at, home_away, kind, status, first_changed_at, last_changed_at, due_at)
          values (${a.team.id}, ${m.id}, ${m.startsAt.toISOString()}, 'home', 'match', 'scheduled', ${now}, ${now}, ${earlier})`,
      // negative send_attempts
      sql`insert into schedule_notice (team_id, match_id, starts_at, home_away, kind, status, first_changed_at, last_changed_at, due_at, send_attempts)
          values (${a.team.id}, ${m.id}, ${m.startsAt.toISOString()}, 'home', 'match', 'scheduled', ${now}, ${now}, ${later}, -1)`,
      // retry_after set with send_attempts = 0
      sql`insert into schedule_notice (team_id, match_id, starts_at, home_away, kind, status, first_changed_at, last_changed_at, due_at, send_attempts, retry_after)
          values (${a.team.id}, ${m.id}, ${m.startsAt.toISOString()}, 'home', 'match', 'scheduled', ${now}, ${now}, ${later}, 0, ${later})`,
    ];
    for (const q of badQueries) {
      await expect(db.execute(q)).rejects.toThrow();
    }
  });

  it("keeps slotted players' re-confirmation notice when a start-time change is reverted on a published lineup (with or without a venue edit)", async () => {
    const [m1, m2] = a.matches;
    const t0 = new Date(m1.startsAt.getTime() - 5 * DAY);
    for (const m of [m1, m2]) {
      for (const p of a.players) await recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "web" });
      const ctx = (await loadMatchContext(db, m.id))!;
      const slots = suggestLineup({ format: ctx.format, teamLevel: 3, matchDate: ymd(m.startsAt, ctx.team.timezone), candidates: ctx.candidates });
      await publishLineup(db, m.id, slots, t0);
      await db.update(lineupSlot).set({ confirmation: "confirmed" }).where(eq(lineupSlot.personId, slots["S1-1"]!));
    }

    // Variant 1: move startsAt then revert startsAt back to original on m1.
    await updateEvent(db, a.team.id, m1.id, inputFrom(m1, { startsAt: new Date(m1.startsAt.getTime() + HOUR) }), { now: new Date(t0.getTime() + HOUR) });
    const [m1Moved] = await db.select().from(match).where(eq(match.id, m1.id));
    const reverted1 = await updateEvent(db, a.team.id, m1.id, inputFrom(m1Moved, { startsAt: m1.startsAt }), { now: new Date(t0.getTime() + HOUR + MINUTE) });
    // Must NOT silently drop the notice or claim reverted: true — 8 slotted players need fresh confirmation links!
    expect(reverted1).toMatchObject({ ok: true, pending: { recipients: 8 } });
    expect(reverted1.ok && reverted1.reverted).toBeFalsy();
    const [n1] = await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, m1.id));
    expect(n1.lineupReset).toBe(true);

    const before1 = (await db.select().from(delivery)).length;
    expect(await sendDueScheduleNotices(db, new Date(t0.getTime() + HOUR + MINUTE + SCHEDULE_NOTICE_QUIET_MS))).toEqual({ sent: 1, failed: 0 });
    const msgs1 = (await db.select().from(delivery)).slice(before1);
    expect(msgs1).toHaveLength(8);
    expect(msgs1.every((d) => d.kind === "lineup" && d.body.includes("Your captain changed the time and then changed it back, so please confirm your spot again."))).toBe(true);
    expect(msgs1[0].body).toContain("is still on for");
    // Fresh token works!
    const freshToken = msgs1[0].body.match(/\/r\/([A-Za-z0-9_-]{22})/)![1];
    expect(await resolveToken(db, freshToken, new Date(t0.getTime() + 2 * HOUR))).not.toBeNull();

    // Variant 2: move startsAt + change venue, then revert startsAt while keeping venue change on m2.
    await updateEvent(db, a.team.id, m2.id, inputFrom(m2, { startsAt: new Date(m2.startsAt.getTime() + HOUR), venue: "New Bubble" }), { now: new Date(t0.getTime() + HOUR) });
    const [m2Moved] = await db.select().from(match).where(eq(match.id, m2.id));
    await updateEvent(db, a.team.id, m2.id, inputFrom(m2Moved, { startsAt: m2.startsAt }), { now: new Date(t0.getTime() + HOUR + MINUTE) });
    const before2 = (await db.select().from(delivery)).length;
    expect(await sendDueScheduleNotices(db, new Date(t0.getTime() + HOUR + MINUTE + SCHEDULE_NOTICE_QUIET_MS))).toEqual({ sent: 1, failed: 0 });
    const msgs2 = (await db.select().from(delivery)).slice(before2);
    expect(msgs2).toHaveLength(a.players.length);
    const lineupReconfirms = msgs2.filter((d) => d.kind === "lineup");
    expect(lineupReconfirms).toHaveLength(8);
    expect(lineupReconfirms.every((d) => d.body.includes("New Bubble") && d.body.includes("Your captain also changed the start time at one point, so please confirm your spot again"))).toBe(true);
  });

  it("treats Resend 500 (unknown) as non-refused so asks, reminders, and nudges don't double-send", async () => {
    const m = a.matches[0];
    const t0 = new Date(m.startsAt.getTime() - 5 * DAY);
    await sendAsks(db, a.team.id, { matchIds: [m.id], now: new Date(t0.getTime() - HOUR) });
    await updateEvent(db, a.team.id, m.id, inputFrom(m, { startsAt: new Date(m.startsAt.getTime() + HOUR) }), { now: t0 });

    vi.stubEnv("APP_URL", "https://linecall.example");
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "Line Call Club <club@example.com>");
    vi.stubEnv("TWILIO_ACCOUNT_SID", "");
    vi.stubEnv("TWILIO_AUTH_TOKEN", "");
    // Resend 500 => status: "unknown" (provider may have accepted).
    const fetchMock = vi.fn<typeof fetch>(async () => new Response("Internal Error", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);

    // Flush via nudgePlayers: Resend 500 produces unknown, which MUST NOT trigger a second email in nudgePlayers!
    const nudge = await nudgePlayers(db, a.team.id, m.id, { now: new Date(t0.getTime() + MINUTE) });
    expect(fetchMock).toHaveBeenCalledTimes(1); // single batch request from flushed reschedule; zero duplicate nudge!
    expect(nudge.outcomes.every((o) => o === "unknown")).toBe(true);
    // availability_request was re-claimed for every non-refused unanswered player so sendAsks doesn't double-ask!
    expect(await db.select().from(availabilityRequest).where(eq(availabilityRequest.matchId, m.id))).toHaveLength(14);
    expect(await sendAsks(db, a.team.id, { matchIds: [m.id], now: new Date(t0.getTime() + 2 * MINUTE) })).toEqual({ asked: 0, messages: 0 });
  });

  it("retries only failed remaining schedule notices after publishLineup and handles cancel -> reopen -> publish", async () => {
    // --- Cancel -> reopen -> first publish: info players see "is back on" + answer buttons ---
    const m = a.matches[0];
    const t0 = new Date(m.startsAt.getTime() - 6 * DAY);
    const noPlayer = a.players[a.players.length - 1];
    for (const p of a.players) {
      await recordResponse(db, { matchId: m.id, personId: p.id, response: p.id === noPlayer.id ? "no" : "yes", source: "web" });
    }
    await updateEvent(db, a.team.id, m.id, inputFrom(m, { status: "cancelled" }), { now: t0 });
    const [cancelled] = await db.select().from(match).where(eq(match.id, m.id));
    await updateEvent(db, a.team.id, m.id, inputFrom(cancelled, { status: "scheduled" }), { now: new Date(t0.getTime() + HOUR) });

    // Configure Resend to succeed for lineup emails, but refuse ONLY noPlayer's remaining schedule email!
    vi.stubEnv("APP_URL", "https://linecall.example");
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "Line Call Club <club@example.com>");
    vi.stubEnv("TWILIO_ACCOUNT_SID", "");
    vi.stubEnv("TWILIO_AUTH_TOKEN", "");
    const fetchMock = vi.fn<typeof fetch>(async (url, init) =>
      resendReply(url, init, (e) => (e.to === noPlayer.email ? "Temp bounce" : false)),
    );
    vi.stubGlobal("fetch", fetchMock);

    const ctx = (await loadMatchContext(db, m.id))!;
    const slots = suggestLineup({ format: ctx.format, teamLevel: 3, matchDate: ymd(m.startsAt, ctx.team.timezone), candidates: ctx.candidates });
    const assignedIds = new Set(Object.values(slots));
    const pubAt = new Date(t0.getTime() + HOUR + MINUTE);
    const beforePub = (await db.select().from(delivery)).length;
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const pub = await publishLineup(db, m.id, slots, pubAt);
    expect(pub.ok).toBe(true);
    if (!pub.ok) return;
    expect(pub.scheduleFailed).toBe(true);
    expect(errorSpy).toHaveBeenCalled();

    // Sitting-out (info) players got ONE email saying "is back on for" + Yes/If needed/No buttons.
    const pubMsgs = (await db.select().from(delivery)).slice(beforePub);
    const infoPlayer = a.players.find((p) => p.id !== noPlayer.id && !assignedIds.has(p.id))!;
    const infoMsg = pubMsgs.find((d) => d.personId === infoPlayer.id)!;
    expect(infoMsg.body).toContain("is back on for");
    expect(infoMsg.body).toContain("Yes:");

    // The lineup messages reached everyone else, so only the refused player is still owed the change.
    const [pendingRetry] = await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, m.id));
    expect(pendingRetry).toMatchObject({ sendAttempts: 1, owedPersonIds: [noPlayer.id] });

    // Provider recovers -> retry sends ONLY to noPlayer (and captain if excluded? captain had no answer/ask), NEVER re-notifying lineup recipients!
    fetchMock.mockImplementation(async (url, init) => resendReply(url, init));
    const beforeRetry = (await db.select().from(delivery)).length;
    expect(await sendDueScheduleNotices(db, pendingRetry.retryAfter!)).toEqual({ sent: 1, failed: 0 });
    const retryMsgs = (await db.select().from(delivery)).slice(beforeRetry);
    expect(retryMsgs.map((d) => d.personId)).toEqual([noPlayer.id]);
    expect(retryMsgs[0].body).toContain("is back on for");
  });

  it("flushes waiting schedule notices before RSVP broadcasts and pingNonResponders without double-emailing", async () => {
    const [m1, m2] = a.matches;
    const t0 = new Date(m1.startsAt.getTime() - 5 * DAY);
    await sendAsks(db, a.team.id, { matchIds: [m1.id], now: new Date(t0.getTime() - HOUR) });

    // Manual RSVP broadcast send on m1 while reschedule is pending: flushes reschedule, skips double-asking those players.
    await updateEvent(db, a.team.id, m1.id, inputFrom(m1, { startsAt: new Date(m1.startsAt.getTime() + HOUR) }), { now: t0 });
    const beforeSend = (await db.select().from(delivery)).length;
    await saveBroadcast(
      db,
      a.team.id,
      { kind: "rsvp", title: "Need answers", body: "", channels: ["email"], matchId: m1.id },
      { intent: "send", now: new Date(t0.getTime() + MINUTE) },
    );
    expect(await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, m1.id))).toEqual([]);
    const sent1 = (await db.select().from(delivery)).slice(beforeSend);
    expect(sent1).toHaveLength(14);
    for (const p of a.players) expect(sent1.filter((d) => d.personId === p.id)).toHaveLength(1);

    // Scheduled RSVP broadcast + pingNonResponders on m2:
    const sentB = await saveBroadcast(
      db,
      a.team.id,
      { kind: "rsvp", title: "RSVP m2", body: "", channels: ["email"], matchId: m2.id },
      { intent: "send", now: t0 },
    );
    await updateEvent(db, a.team.id, m2.id, inputFrom(m2, { startsAt: new Date(m2.startsAt.getTime() + HOUR) }), { now: new Date(t0.getTime() + MINUTE) });
    const pingAt = new Date(t0.getTime() + 2 * MINUTE);
    const pinged = await pingNonResponders(db, a.team.id, sentB.broadcast.id, { now: pingAt });
    expect(pinged.pinged).toBe(14);
    expect(await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, m2.id))).toEqual([]);
    const pingMsgs = await db.select().from(delivery).where(eq(delivery.createdAt, pingAt));
    expect(pingMsgs).toHaveLength(14);
    for (const p of a.players) expect(pingMsgs.filter((d) => d.personId === p.id), p.name).toHaveLength(1);

    // Scheduled RSVP broadcast due while schedule notice is pending:
    const m3 = a.matches[2];
    await sendAsks(db, a.team.id, { matchIds: [m3.id], now: t0 });
    await saveBroadcast(
      db,
      a.team.id,
      { kind: "rsvp", title: "Scheduled RSVP", body: "", channels: ["email"], matchId: m3.id, scheduledFor: new Date(t0.getTime() + 2 * MINUTE) },
      { intent: "schedule", now: t0 },
    );
    await updateEvent(db, a.team.id, m3.id, inputFrom(m3, { startsAt: new Date(m3.startsAt.getTime() + HOUR) }), { now: new Date(t0.getTime() + MINUTE) });
    const beforeSched = (await db.select().from(delivery)).length;
    expect(await sendDueBroadcasts(db, new Date(t0.getTime() + 2 * MINUTE))).toEqual({ sent: 1, failed: 0 });
    expect(await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, m3.id))).toEqual([]);
    const schedMsgs = (await db.select().from(delivery)).slice(beforeSched);
    expect(schedMsgs).toHaveLength(14);
    for (const p of a.players) expect(schedMsgs.filter((d) => d.personId === p.id)).toHaveLength(1);
  });

  it("blocks SMS Y lineup confirmation during the wait when start time changed or lineup was reset", async () => {
    const m = a.matches[0];
    const t0 = new Date(m.startsAt.getTime() - 5 * DAY);
    for (const p of a.players) await recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "web" });
    const ctx = (await loadMatchContext(db, m.id))!;
    const slots = suggestLineup({ format: ctx.format, teamLevel: 3, matchDate: ymd(m.startsAt, ctx.team.timezone), candidates: ctx.candidates });
    await publishLineup(db, m.id, slots, t0);
    const s1 = a.players.find((p) => p.id === slots["S1-1"])!;

    // Reschedule match (pending notice waits 4 minutes).
    const moveAt = new Date(t0.getTime() + HOUR);
    await updateEvent(db, a.team.id, m.id, inputFrom(m, { startsAt: new Date(m.startsAt.getTime() + 2 * HOUR) }), { now: moveAt });

    // Player replies Y to their old lineup SMS during the wait -> NOT confirmed, told a fresh message is on its way!
    const reply = await handleInboundSms(db, s1.phone!, "Y", new Date(moveAt.getTime() + MINUTE));
    expect(reply).toContain("fresh confirmation message is on its way");
    const [slot] = await db.select().from(lineupSlot).where(eq(lineupSlot.personId, s1.id));
    expect(slot.confirmation).toBe("pending");
  });

  it("handles concurrent cancellation or batched edit during a failing send, retry resets, and unreachable-only saves", async () => {
    // --- Unreachable-only save does not insert a schedule_notice ---
    const mUnreach = a.matches[3];
    const t0 = new Date(mUnreach.startsAt.getTime() - 5 * DAY);
    const [unreach] = await db.insert(person).values({ name: "No Contact", channel: "email" }).returning();
    await db.insert(membership).values({ teamId: a.team.id, personId: unreach.id, role: "player" });
    await recordResponse(db, { matchId: mUnreach.id, personId: unreach.id, response: "yes", source: "web" });
    const unreachRes = await updateEvent(db, a.team.id, mUnreach.id, inputFrom(mUnreach, { venue: "Quiet Club" }), { now: t0 });
    expect(unreachRes).toEqual({ ok: true, change: "location", notified: 0, outcomes: [], unreachable: 1 });
    expect(await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, mUnreach.id))).toEqual([]);

    // --- Retry reset on manual Send now failure, backing-off new edit, and exhausted notes-only save ---
    const m = a.matches[0];
    const mT0 = new Date(m.startsAt.getTime() - 5 * DAY);
    await sendAsks(db, a.team.id, { matchIds: [m.id], now: new Date(mT0.getTime() - HOUR) });
    await updateEvent(db, a.team.id, m.id, inputFrom(m, { startsAt: new Date(m.startsAt.getTime() + HOUR) }), { now: mT0 });

    // Simulate an exhausted notice 5 hours later.
    const hoursLater = new Date(mT0.getTime() + 5 * HOUR);
    await db
      .update(scheduleNotice)
      .set({ sendAttempts: MAX_SCHEDULE_NOTICE_ATTEMPTS, retryAfter: hoursLater })
      .where(eq(scheduleNotice.matchId, m.id));

    // Notes-only save on exhausted notice restarts wait and clears sendAttempts.
    const [mCur] = await db.select().from(match).where(eq(match.id, m.id));
    const restarted = await updateEvent(db, a.team.id, m.id, inputFrom(mCur, { notes: "Retry now" }), { now: hoursLater });
    expect(restarted).toMatchObject({ ok: true, pending: { dueAt: new Date(hoursLater.getTime() + SCHEDULE_NOTICE_QUIET_MS) } });
    const [afterRestart] = await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, m.id));
    expect(afterRestart).toMatchObject({ sendAttempts: 0, retryAfter: null });

    // Backing-off notice (sendAttempts = 2) with a new snapshot edit restarts dueAt = now + 4m (never in the past!).
    const backingOffAt = new Date(hoursLater.getTime() + 2 * HOUR);
    await db
      .update(scheduleNotice)
      .set({ sendAttempts: 2, retryAfter: new Date(backingOffAt.getTime() + 10 * MINUTE) })
      .where(eq(scheduleNotice.matchId, m.id));
    const [mCur2] = await db.select().from(match).where(eq(match.id, m.id));
    const editedWhileBackingOff = await updateEvent(db, a.team.id, m.id, inputFrom(mCur2, { venue: "Fresh Club" }), { now: backingOffAt });
    expect(editedWhileBackingOff).toMatchObject({
      ok: true,
      pending: { dueAt: new Date(backingOffAt.getTime() + SCHEDULE_NOTICE_QUIET_MS) },
    });
    // A new content edit starts the attempts over.
    const [afterEdit] = await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, m.id));
    expect(afterEdit).toMatchObject({ sendAttempts: 0, retryAfter: null });

    // Failed manual Send now after 8 attempts resets cleanly to attempt 1 (+2m).
    await db
      .update(scheduleNotice)
      .set({ sendAttempts: MAX_SCHEDULE_NOTICE_ATTEMPTS, retryAfter: backingOffAt })
      .where(eq(scheduleNotice.matchId, m.id));
    vi.stubEnv("APP_URL", "https://linecall.example");
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "Line Call Club <club@example.com>");
    vi.stubEnv("TWILIO_ACCOUNT_SID", "");
    vi.stubEnv("TWILIO_AUTH_TOKEN", "");
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => resendReply(url, init, () => "Down")));
    const manualFailAt = new Date(backingOffAt.getTime() + HOUR);
    const manualFail = await sendScheduleNoticeNow(db, a.team.id, m.id, manualFailAt);
    expect(manualFail).toMatchObject({ ok: true, failed: true });
    const [afterManualFail] = await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, m.id));
    expect(afterManualFail.sendAttempts).toBe(1);
    expect(afterManualFail.retryAfter!.getTime() - manualFailAt.getTime()).toBe(SCHEDULE_NOTICE_RETRY_MS);

    // Concurrent cancellation during a failing send: putBackScheduleNotice bails out and does NOT re-insert!
    const mCancelRace = a.matches[1];
    const raceT0 = new Date(mCancelRace.startsAt.getTime() - 5 * DAY);
    await recordResponse(db, { matchId: mCancelRace.id, personId: a.players[0].id, response: "yes", source: "web" });
    await updateEvent(db, a.team.id, mCancelRace.id, inputFrom(mCancelRace, { venue: "Club Race" }), { now: raceT0 });
    const raceDue = new Date(raceT0.getTime() + SCHEDULE_NOTICE_QUIET_MS);
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (url, init) => {
        // Cancel the match mid-flight before the provider returns failure!
        const [cur] = await db.select().from(match).where(eq(match.id, mCancelRace.id));
        if (cur.status !== "cancelled") {
          await db.update(match).set({ status: "cancelled" }).where(eq(match.id, mCancelRace.id));
        }
        return resendReply(url, init, () => "Refused");
      }),
    );
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await sendDueScheduleNotices(db, raceDue)).toEqual({ sent: 0, failed: 1 });
    expect(errSpy).toHaveBeenCalled();
    expect(await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, mCancelRace.id))).toEqual([]);

    // Concurrent batched edit during a failing send preserves the older "last told" snapshot!
    const mEditRace = a.matches[2];
    const editRaceT0 = new Date(mEditRace.startsAt.getTime() - 5 * DAY);
    await recordResponse(db, { matchId: mEditRace.id, personId: a.players[0].id, response: "yes", source: "web" });
    await updateEvent(db, a.team.id, mEditRace.id, inputFrom(mEditRace, { venue: "Mid Club" }), { now: editRaceT0 });
    const editRaceDue = new Date(editRaceT0.getTime() + SCHEDULE_NOTICE_QUIET_MS);
    let injectedEdit = false;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (url, init) => {
        if (!injectedEdit) {
          injectedEdit = true;
          const [cur] = await db.select().from(match).where(eq(match.id, mEditRace.id));
          await updateEvent(db, a.team.id, mEditRace.id, inputFrom(cur, { venue: "Final Club" }), { now: new Date(editRaceDue.getTime() + 1000) });
        }
        return resendReply(url, init, () => "Refused");
      }),
    );
    expect(await sendDueScheduleNotices(db, editRaceDue)).toEqual({ sent: 0, failed: 1 });
    // Snapshot in schedule_notice was restored back to the original venue (not "Mid Club" which failed to send!).
    const [merged] = await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, mEditRace.id));
    expect(merged.venue).toBe(mEditRace.venue);
  });
});

describe("players still owed a schedule notice", () => {
  const m0 = () => a.matches[0];
  const at = (t: Date, ms: number) => new Date(t.getTime() + ms);
  const later = (m: Match, ms = HOUR) => at(m.startsAt, ms);

  /** Real email through a stubbed Resend, refusing whoever `refuse` says. */
  function resend(refuse: (to: string) => boolean = () => false) {
    vi.stubEnv("APP_URL", "https://linecall.example");
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "Line Call Club <club@example.com>");
    vi.stubEnv("TWILIO_ACCOUNT_SID", "");
    vi.stubEnv("TWILIO_AUTH_TOKEN", "");
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => resendReply(url, init, (e) => (refuse(e.to) ? "Temp bounce" : false)));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "error").mockImplementation(() => {});
    return fetchMock;
  }

  /** Everyone answers, with `no` saying No, then the match moves and the notice waits. */
  async function movedMatch(no?: { id: string }) {
    const m = m0();
    const t0 = new Date(m.startsAt.getTime() - 5 * DAY);
    for (const p of a.players) await recordResponse(db, { matchId: m.id, personId: p.id, response: p.id === no?.id ? "no" : "yes", source: "web" });
    await updateEvent(db, a.team.id, m.id, inputFrom(m, { startsAt: later(m) }), { now: t0 });
    return { m, t0 };
  }

  async function lineupFor(m: Match) {
    const ctx = (await loadMatchContext(db, m.id))!;
    return suggestLineup({ format: ctx.format, teamLevel: 3, matchDate: ymd(m.startsAt, ctx.team.timezone), candidates: ctx.candidates });
  }

  const current = async (m: Match) => (await db.select().from(match).where(eq(match.id, m.id)))[0];
  const rowFor = async (m: Match) => (await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, m.id)))[0];
  // By ID: rows come back in no particular order once any has been updated.
  const count = async () => new Set((await db.select().from(delivery)).map((d) => d.id));
  const since = async (seen: Set<string>) => (await db.select().from(delivery)).filter((d) => !seen.has(d.id));
  const sorted = (ids: (string | null)[]) => [...ids].sort();
  const lastPlayer = () => a.players[a.players.length - 1];
  /** The players and their captain. */
  const roster = () => a.players.length + 1;

  it("keeps everyone owed when a publish is refused outright, and a lineup resend carries the move", async () => {
    let down = true;
    resend(() => down);
    const { m, t0 } = await movedMatch();
    await publishLineup(db, m.id, await lineupFor(m), at(t0, MINUTE));
    // Nobody heard anything, so the notice still compares with what they were told before.
    expect(await rowFor(m)).toMatchObject({ owedPersonIds: null, sendAttempts: 1 });

    // A resend that's refused too leaves them owed.
    await retryLineupNotices(db, a.team.id, m.id, 1, at(t0, 2 * MINUTE));
    expect(await rowFor(m)).toMatchObject({ owedPersonIds: null });

    down = false;
    const before = await count();
    await retryLineupNotices(db, a.team.id, m.id, 1, at(t0, 3 * MINUTE));
    const msgs = await since(before);
    expect(msgs).toHaveLength(roster());
    expect(msgs.every((d) => d.body.includes("moved from"))).toBe(true);
    expect(msgs.filter((d) => !d.body.includes("Confirm:")).every((d) => d.body.includes("Yes:"))).toBe(true);
    // The resend took them off the notice, so the automatic retry has nobody left.
    expect(await rowFor(m)).toBeUndefined();
    const after = await count();
    expect(await sendDueScheduleNotices(db, at(t0, DAY))).toEqual({ sent: 0, failed: 0 });
    expect(await count()).toEqual(after);
  });

  it("starts a new sentence after the move in lineup texts", async () => {
    const { m, t0 } = await movedMatch();
    const before = await count();
    await publishLineup(db, m.id, await lineupFor(m), at(t0, MINUTE));
    const texts = (await since(before)).filter((d) => d.channel === "sms").map((d) => d.body);
    expect(texts.length).toBeGreaterThan(0);
    for (const body of texts) expect(body).toMatch(/moved from .+?\. (You're playing|Lineup) /);
  });

  it("owes the move to a player whose lineup email was refused", async () => {
    const quiet = lastPlayer();
    let down = true;
    resend((to) => down && to === quiet.email);
    const { m, t0 } = await movedMatch();
    await publishLineup(db, m.id, await lineupFor(m), at(t0, MINUTE));
    expect(await rowFor(m)).toMatchObject({ owedPersonIds: [quiet.id] });

    down = false;
    const before = await count();
    expect(await sendDueScheduleNotices(db, (await rowFor(m)).retryAfter!)).toEqual({ sent: 1, failed: 0 });
    expect((await since(before)).map((d) => d.personId)).toEqual([quiet.id]);
  });

  it("tells the remaining players and keeps the rest owed when lineup sending throws before delivery", async () => {
    const sittingOutNo = lastPlayer();
    const { m, t0 } = await movedMatch(sittingOutNo);
    const slots = await lineupFor(m);
    await db.execute(sql`create function stop() returns trigger language plpgsql as $$ begin raise exception 'claim failed'; end $$`);
    await db.execute(sql`create trigger stop before update on lineup_notice for each row execute function stop()`);
    const before = await count();
    await expect(publishLineup(db, m.id, slots, at(t0, MINUTE))).rejects.toThrow();
    expect((await since(before)).map((d) => d.personId)).toEqual([sittingOutNo.id]);
    const owed = a.players.filter((p) => p.id !== sittingOutNo.id).map((p) => p.id);
    expect(sorted((await rowFor(m)).owedPersonIds!)).toEqual(sorted(owed));

    await db.execute(sql`drop function stop cascade`);
    const retried = await count();
    await sendDueScheduleNotices(db, (await rowFor(m)).retryAfter!);
    expect(sorted((await since(retried)).map((d) => d.personId))).toEqual(sorted(owed));
  });

  it("puts nobody back after a database error once the lineup has gone out", async () => {
    const { m, t0 } = await movedMatch();
    const slots = await lineupFor(m);
    await db.execute(sql`create function stop() returns trigger language plpgsql as $$ begin
      if new.notified_version is not null then raise exception 'write failed after send'; end if; return new; end $$`);
    await db.execute(sql`create trigger stop before update on lineup_slot for each row execute function stop()`);
    await expect(publishLineup(db, m.id, slots, at(t0, MINUTE))).rejects.toThrow();
    expect(await rowFor(m)).toBeUndefined();
  });

  for (const answeredNo of [true, false]) {
    it(`asks an unanswered sitting-out player once after publishing a moved match (${answeredNo ? "with" : "without"} a No)`, async () => {
      const m = m0();
      const t0 = new Date(m.startsAt.getTime() - 5 * DAY);
      const quiet = lastPlayer();
      const no = a.players[a.players.length - 2];
      for (const p of a.players) if (p.id !== quiet.id) await recordResponse(db, { matchId: m.id, personId: p.id, response: answeredNo && p.id === no.id ? "no" : "yes", source: "web" });
      await db.update(team).set({ autoAsksSince: t0 }).where(eq(team.id, a.team.id));
      await updateEvent(db, a.team.id, m.id, inputFrom(m, { startsAt: later(m) }), { now: t0 });
      await publishLineup(db, m.id, await lineupFor(m), at(t0, MINUTE));
      expect(await db.select().from(availabilityRequest).where(and(eq(availabilityRequest.matchId, m.id), eq(availabilityRequest.personId, quiet.id)))).toHaveLength(1);
      const before = await count();
      await runScheduled(db, at(t0, 15 * MINUTE), { ignoreSendWindow: true });
      expect((await since(before)).filter((d) => d.personId === quiet.id && (d.context as { matchIds?: string[] } | null)?.matchIds?.includes(m.id))).toEqual([]);
    });
  }

  it("retries only the refused player, counts the run as failed, and leaves the others' clocks alone", async () => {
    const m = m0();
    const t0 = new Date(m.startsAt.getTime() - 5 * DAY);
    const quiet = lastPlayer();
    await sendAsks(db, a.team.id, { matchIds: [m.id], now: at(t0, -HOUR) });
    await updateEvent(db, a.team.id, m.id, inputFrom(m, { startsAt: later(m) }), { now: t0 });
    let down = true;
    resend((to) => down && to === quiet.email);
    const due = at(t0, SCHEDULE_NOTICE_QUIET_MS);
    expect(await sendDueScheduleNotices(db, due)).toEqual({ sent: 0, failed: 1 });
    expect(console.error).toHaveBeenCalled();
    const row = await rowFor(m);
    expect(row).toMatchObject({ owedPersonIds: [quiet.id], sendAttempts: 1 });
    expect(scheduleNoticeStatus(row, a.team.timezone, due).text).toContain("Schedule update hasn’t reached 1 player yet, retrying around");
    expect(scheduleNoticeStatus({ ...row, sendAttempts: MAX_SCHEDULE_NOTICE_ATTEMPTS }, a.team.timezone, due).text).toBe(
      "Couldn’t reach 1 player with the schedule update after 8 tries, so let them know yourself",
    );
    expect(scheduleNoticeStatus({ ...row, owedPersonIds: null, sendAttempts: MAX_SCHEDULE_NOTICE_ATTEMPTS }, a.team.timezone, due).text).toBe(
      "Couldn’t send schedule update after 8 tries",
    );

    const told = a.players[0];
    const clocksOfTold = () => db.select().from(availabilityRequest).where(and(eq(availabilityRequest.matchId, m.id), eq(availabilityRequest.personId, told.id)));
    // A clock started for someone already told survives the retry.
    await db.delete(availabilityRequest).where(and(eq(availabilityRequest.matchId, m.id), eq(availabilityRequest.personId, told.id)));
    await db.insert(availabilityRequest).values({ matchId: m.id, personId: told.id, sentAt: due });
    down = false;
    const before = await count();
    expect(await sendDueScheduleNotices(db, row.retryAfter!)).toEqual({ sent: 1, failed: 0 });
    expect((await since(before)).map((d) => d.personId)).toEqual([quiet.id]);
    expect(await clocksOfTold()).toHaveLength(1);
  });

  it("tells everyone when a move is undone after only some heard about it", async () => {
    const quiet = lastPlayer();
    let down = true;
    resend((to) => down && to === quiet.email);
    const { m, t0 } = await movedMatch();
    await publishLineup(db, m.id, await lineupFor(m), at(t0, MINUTE));
    down = false;
    const undone = await updateEvent(db, a.team.id, m.id, inputFrom(await current(m), { startsAt: m.startsAt }), { now: at(t0, 2 * MINUTE) });
    expect(undone).toMatchObject({ pending: { recipients: roster() } });
    expect(await rowFor(m)).toMatchObject({ owedPersonIds: null, partlyTold: true, lineupReset: true, sendAttempts: 0, startsAt: m.startsAt });
    const before = await count();
    await sendDueScheduleNotices(db, at(t0, HOUR));
    const msgs = await since(before);
    expect(msgs).toHaveLength(roster());
    for (const d of msgs) {
      expect(d.body).toContain("is still on for");
      expect(d.body).toContain("Your captain made a change and then changed it back.");
      expect(d.body).not.toContain("changed the time");
      expect(d.body).toMatch(/Confirm:|Yes:/);
    }
  });

  it("follows the same rule for an edit saved while a send is partly failing", async () => {
    const { m, t0 } = await movedMatch();
    const quiet = lastPlayer();
    const fetchMock = resend();
    let edited = false;
    fetchMock.mockImplementation(async (url, init) => {
      if (!edited) {
        edited = true;
        await updateEvent(db, a.team.id, m.id, inputFrom(await current(m), { venue: "Final Club" }), { now: at(t0, 6 * MINUTE) });
      }
      return resendReply(url, init, (e) => (e.to === quiet.email ? "Temp bounce" : false));
    });
    await sendDueScheduleNotices(db, at(t0, SCHEDULE_NOTICE_QUIET_MS));
    // Compared with what the player who missed it last heard, and owed to everyone.
    expect(await rowFor(m)).toMatchObject({ owedPersonIds: null, partlyTold: true, startsAt: m.startsAt, venue: m.venue });
    fetchMock.mockImplementation(async (url, init) => resendReply(url, init));
    const before = await count();
    await sendDueScheduleNotices(db, at(t0, HOUR));
    const msgs = await since(before);
    expect(msgs).toHaveLength(a.players.length);
    expect(msgs.every((d) => d.body.includes("moved from") && d.body.includes("Final Club"))).toBe(true);
  });

  it("says it's still on when the move is undone while its send is partly failing", async () => {
    const { m, t0 } = await movedMatch();
    const quiet = lastPlayer();
    const fetchMock = resend();
    let edited = false;
    fetchMock.mockImplementation(async (url, init) => {
      if (!edited) {
        edited = true;
        await updateEvent(db, a.team.id, m.id, inputFrom(await current(m), { startsAt: m.startsAt }), { now: at(t0, 6 * MINUTE) });
      }
      return resendReply(url, init, (e) => (e.to === quiet.email ? "Temp bounce" : false));
    });
    await sendDueScheduleNotices(db, at(t0, SCHEDULE_NOTICE_QUIET_MS));
    fetchMock.mockImplementation(async (url, init) => resendReply(url, init, (e) => (e.to === quiet.email ? "Temp bounce" : false)));
    const before = await count();
    expect(await sendDueScheduleNotices(db, at(t0, HOUR))).toEqual({ sent: 0, failed: 1 });
    expect((await since(before)).filter((d) => d.status !== "failed")).toHaveLength(a.players.length - 1);
    // Nothing differs from the snapshot, and the player it missed still has to hear.
    expect(await rowFor(m)).toMatchObject({ owedPersonIds: [quiet.id], partlyTold: true, startsAt: m.startsAt });
    fetchMock.mockImplementation(async (url, init) => resendReply(url, init));
    const retried = await count();
    await sendDueScheduleNotices(db, at(t0, DAY));
    const got = await since(retried);
    expect(got.map((d) => d.personId)).toEqual([quiet.id]);
    expect(got[0].body).toContain("is still on for");
  });

  for (const answer of ["yes", "no"] as const) {
    /** The move reaches everyone but one player, who can be reached from here on. */
    async function partlyMoved() {
      const quiet = lastPlayer();
      let down = true;
      resend((to) => down && to === quiet.email);
      const { m, t0 } = await movedMatch(answer === "no" ? quiet : undefined);
      await sendDueScheduleNotices(db, at(t0, SCHEDULE_NOTICE_QUIET_MS));
      down = false;
      expect(await rowFor(m)).toMatchObject({ owedPersonIds: [quiet.id], partlyTold: true });
      return { quiet, m, t0, before: await count() };
    }
    const edit = async (m: Match, t0: Date, minutes: number, change: Partial<EventUpdateInput>) =>
      updateEvent(db, a.team.id, m.id, inputFrom(await current(m), change), { now: at(t0, minutes * MINUTE) });

    it(`tells a player who missed the move and answered ${answer} about it after a venue edit`, async () => {
      const { quiet, m, t0, before } = await partlyMoved();
      await edit(m, t0, 5, { venue: "Final Club" });
      await sendDueScheduleNotices(db, at(t0, HOUR));
      const got = (await since(before)).filter((d) => d.personId === quiet.id);
      expect(got).toHaveLength(1);
      expect(got[0].body).toContain("moved from");
      expect(got[0].body).toContain("Final Club");
      expect(got[0].body).toContain("Yes:");
    });

    it(`still messages a player who missed the move and answered ${answer} after a venue edit is undone`, async () => {
      const { quiet, m, t0, before } = await partlyMoved();
      await edit(m, t0, 5, { venue: "Final Club" });
      expect(await edit(m, t0, 6, { venue: m.venue })).not.toHaveProperty("reverted");
      await sendDueScheduleNotices(db, at(t0, HOUR));
      const got = (await since(before)).filter((d) => d.personId === quiet.id);
      expect(got).toHaveLength(1);
      expect(got[0].body).toContain("moved from");
      expect(got[0].body).not.toContain("still on");
    });

    it(`states the start time when only the venue ends up different, with a player who answered ${answer}`, async () => {
      const { m, t0, before } = await partlyMoved();
      await edit(m, t0, 5, { venue: "Final Club", startsAt: m.startsAt });
      await sendDueScheduleNotices(db, at(t0, HOUR));
      const msgs = await since(before);
      expect(msgs).toHaveLength(a.players.length);
      for (const d of msgs) {
        expect(d.body).toContain("Location is now Final Club");
        expect(d.body).toContain(`time is now ${shortWhen(m.startsAt, a.team.timezone)}`);
      }
    });
  }

  for (const how of ["cancelled", "deleted"] as const) {
    it(`describes a partly told event as it just was when it's ${how}`, async () => {
      // Deleting is only allowed without answers, so these players were asked and never replied.
      const m = m0();
      const t0 = new Date(m.startsAt.getTime() - 5 * DAY);
      const quiet = lastPlayer();
      await sendAsks(db, a.team.id, { matchIds: [m.id], now: at(t0, -HOUR) });
      await updateEvent(db, a.team.id, m.id, inputFrom(m, { startsAt: later(m) }), { now: t0 });
      let down = true;
      resend((to) => down && to === quiet.email);
      await sendDueScheduleNotices(db, at(t0, SCHEDULE_NOTICE_QUIET_MS));
      down = false;
      // A further edit, so everyone is owed again.
      await updateEvent(db, a.team.id, m.id, inputFrom(await current(m), { venue: "Final Club" }), { now: at(t0, 5 * MINUTE) });
      const before = await count();
      if (how === "deleted") await deleteEvent(db, a.team.id, m.id, { now: at(t0, 6 * MINUTE) });
      else await updateEvent(db, a.team.id, m.id, inputFrom(await current(m), { status: "cancelled" }), { now: at(t0, 6 * MINUTE) });
      const msgs = await since(before);
      expect(msgs.map((d) => d.personId)).toContain(quiet.id);
      for (const d of msgs) expect(d.body).toContain(shortWhen(later(m), a.team.timezone));
      expect(await rowFor(m)).toBeUndefined();
    });
  }

  it("doesn't widen who is owed when a refused resend overlaps a partly refused dispatch", async () => {
    const [third, other, quiet] = a.players.slice(-3);
    const fetchMock = resend();
    const { m, t0 } = await movedMatch();
    // The publish is refused outright, so everyone is owed; then only one lineup notice can be resent.
    fetchMock.mockImplementation(async (url, init) => resendReply(url, init, () => "Temp bounce"));
    await publishLineup(db, m.id, await lineupFor(m), at(t0, MINUTE));
    await db.execute(sql`update lineup_notice set status = 'sent' where person_id <> ${quiet.id}`);
    const row = await rowFor(m);
    let dispatched = false;
    const before = await count();
    fetchMock.mockImplementation(async (url, init) => {
      if (!dispatched) {
        dispatched = true;
        await sendDueScheduleNotices(db, row.retryAfter!);
      }
      return resendReply(url, init, (e) => (e.to === quiet.email || e.to === other.email ? "Temp bounce" : false));
    });
    await retryLineupNotices(db, a.team.id, m.id, 1, at(t0, 2 * MINUTE));
    expect(sorted((await rowFor(m)).owedPersonIds!)).toEqual(sorted([quiet.id, other.id]));
    fetchMock.mockImplementation(async (url, init) => resendReply(url, init));
    await sendDueScheduleNotices(db, at(t0, DAY));
    expect((await since(before)).filter((d) => d.personId === third.id && d.status !== "failed")).toHaveLength(1);
  });

  it("tells a player who missed the move when an urgent venue edit goes out during its send", async () => {
    const quiet = lastPlayer();
    const fetchMock = resend();
    const m = m0();
    // Just over a day ahead when moved, within it by the venue edit.
    const t0 = new Date(m.startsAt.getTime() - DAY - 2 * MINUTE);
    for (const p of a.players) await recordResponse(db, { matchId: m.id, personId: p.id, response: p.id === quiet.id ? "no" : "yes", source: "web" });
    await updateEvent(db, a.team.id, m.id, inputFrom(m, { startsAt: later(m) }), { now: t0 });
    let edited = false;
    fetchMock.mockImplementation(async (url, init) => {
      if (!edited) {
        edited = true;
        await updateEvent(db, a.team.id, m.id, inputFrom(await current(m), { venue: "Final Club" }), { now: at(t0, 2 * HOUR) });
      }
      return resendReply(url, init, (e) => (e.to === quiet.email ? "Temp bounce" : false));
    });
    await sendDueScheduleNotices(db, at(t0, SCHEDULE_NOTICE_QUIET_MS));
    expect(await rowFor(m)).toMatchObject({ owedPersonIds: [quiet.id], partlyTold: true });
    fetchMock.mockImplementation(async (url, init) => resendReply(url, init));
    const before = await count();
    await sendDueScheduleNotices(db, (await rowFor(m)).retryAfter!);
    const got = await since(before);
    expect(got.map((d) => d.personId)).toEqual([quiet.id]);
    expect(got[0].body).toContain("moved from");
  });

  it("asks an unanswered player once when an ask flushes a \"still on\" notice", async () => {
    const m = m0();
    const t0 = new Date(m.startsAt.getTime() - 5 * DAY);
    const quiet = lastPlayer();
    await sendAsks(db, a.team.id, { matchIds: [m.id], now: at(t0, -HOUR) });
    await updateEvent(db, a.team.id, m.id, inputFrom(m, { startsAt: later(m) }), { now: t0 });
    let down = true;
    resend((to) => down && to === quiet.email);
    await sendDueScheduleNotices(db, at(t0, SCHEDULE_NOTICE_QUIET_MS));
    down = false;
    await updateEvent(db, a.team.id, m.id, inputFrom(await current(m), { startsAt: m.startsAt }), { now: at(t0, 5 * MINUTE) });
    const before = await count();
    await askPlayers(db, a.team.id, { matchIds: [m.id], now: at(t0, 6 * MINUTE) });
    const got = (await since(before)).filter((d) => d.personId === quiet.id);
    expect(got).toHaveLength(1);
    expect(got[0].body).toContain("is still on for");
  });

  it("keeps lineup_reset through a refused send, and blocks a texted Y until that player has heard", async () => {
    const m = m0();
    const t0 = new Date(m.startsAt.getTime() - 5 * DAY);
    for (const p of a.players) await recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "web" });
    const slots = await lineupFor(m);
    await publishLineup(db, m.id, slots, t0);
    const s1 = a.players.find((p) => p.id === slots["S1-1"])!;
    // Moved and moved back: only the reset says their confirmation needs asking again.
    await updateEvent(db, a.team.id, m.id, inputFrom(m, { startsAt: later(m) }), { now: at(t0, HOUR) });
    await updateEvent(db, a.team.id, m.id, inputFrom(await current(m), { startsAt: m.startsAt }), { now: at(t0, HOUR + MINUTE) });
    expect(await handleInboundSms(db, s1.phone!, "Y", at(t0, HOUR + 2 * MINUTE))).toContain("fresh confirmation message is on its way");

    let down = true;
    resend(() => down);
    await sendDueScheduleNotices(db, at(t0, 2 * HOUR));
    expect(await rowFor(m)).toMatchObject({ lineupReset: true, sendAttempts: 1 });

    await db.update(scheduleNotice).set({ sendAttempts: MAX_SCHEDULE_NOTICE_ATTEMPTS }).where(eq(scheduleNotice.matchId, m.id));
    const gaveUp = await handleInboundSms(db, s1.phone!, "Y", at(t0, 2 * HOUR + MINUTE));
    expect(gaveUp).toContain("please tell your captain");
    expect(gaveUp).not.toContain("on its way");

    // Once someone else is the only one still owed, this player's Y counts.
    await db.update(scheduleNotice).set({ owedPersonIds: [a.players.find((p) => p.id !== s1.id)!.id], partlyTold: true }).where(eq(scheduleNotice.matchId, m.id));
    down = false;
    expect(await handleInboundSms(db, s1.phone!, "Y", at(t0, 2 * HOUR + 2 * MINUTE))).toContain("Confirmed");
  });

  it("doesn't put a notice back over an urgent edit saved while its send was failing", async () => {
    const { m, t0 } = await movedMatch();
    const fetchMock = resend();
    let edited = false;
    fetchMock.mockImplementation(async (url, init) => {
      if (edited) return resendReply(url, init);
      edited = true;
      await updateEvent(db, a.team.id, m.id, inputFrom(await current(m), { startsAt: at(t0, 12 * HOUR) }), { now: at(t0, 5 * MINUTE) });
      return resendReply(url, init, () => "Down");
    });
    await sendDueScheduleNotices(db, at(t0, SCHEDULE_NOTICE_QUIET_MS));
    expect(await rowFor(m)).toBeUndefined();
  });

  it("keeps a notice when only the opponent changes while its send is failing", async () => {
    const { m, t0 } = await movedMatch();
    const fetchMock = resend();
    let edited = false;
    fetchMock.mockImplementation(async (url, init) => {
      if (!edited) {
        edited = true;
        await db.update(match).set({ opponent: "Renamed Club" }).where(eq(match.id, m.id));
      }
      return resendReply(url, init, () => "Down");
    });
    await sendDueScheduleNotices(db, at(t0, SCHEDULE_NOTICE_QUIET_MS));
    expect(await rowFor(m)).toMatchObject({ sendAttempts: 1, startsAt: m.startsAt });
  });

  it("never reports a time in the past", async () => {
    const { m, t0 } = await movedMatch();
    const now = at(t0, 14 * MINUTE);
    const r = await updateEvent(db, a.team.id, m.id, inputFrom(await current(m), { venue: "Late Club" }), { now });
    expect(r).toMatchObject({ pending: { dueAt: now } });
    const row = await rowFor(m);
    expect(scheduleNoticeStatus(row, a.team.timezone, now).text).toBe(scheduleNoticeStatus({ ...row, dueAt: now }, a.team.timezone, t0).text);
  });

  it("names who an immediate notice missed, and says Send now keeps trying", async () => {
    const [m, other] = a.matches;
    const quiet = lastPlayer();
    let down = (to: string) => to === quiet.email;
    resend((to) => down(to));
    for (const e of [m, other]) for (const p of a.players) await recordResponse(db, { matchId: e.id, personId: p.id, response: "yes", source: "web" });
    const cancelled = await updateMatchAction(undefined, formFor(m, a.team.timezone, { status: "cancelled" }));
    expect(cancelled?.message).toContain(`Couldn’t reach ${quiet.name}, so let them know yourself`);
    expect(cancelled?.message).not.toContain("sent again");

    const send = () => {
      const fd = new FormData();
      fd.set("teamId", a.team.id);
      fd.set("matchId", other.id);
      return sendScheduleNoticeNowAction(undefined, fd);
    };
    await updateMatchAction(undefined, formFor(other, a.team.timezone, { venue: "Partial Club" }));
    expect((await send())?.message).toContain(`Couldn’t reach ${quiet.name} yet, so we’ll keep trying`);
    expect(await rowFor(other)).toMatchObject({ owedPersonIds: [quiet.id] });
    down = () => true;
    expect((await send())?.error).toContain("so we’ll keep trying");
  });

  it("says who has no way to be reached", async () => {
    const m = a.matches[3];
    const [unreach] = await db.insert(person).values({ name: "No Contact", channel: "email" }).returning();
    await db.insert(membership).values({ teamId: a.team.id, personId: unreach.id, role: "player" });
    await recordResponse(db, { matchId: m.id, personId: unreach.id, response: "yes", source: "web" });
    expect(await updateMatchAction(undefined, formFor(m, a.team.timezone, { venue: "Quiet Club" }))).toEqual({
      message: "Saved, but 1 affected player has no working phone or email, so let them know yourself",
    });
  });

  it("counts the unreachable alongside those who will hear", async () => {
    const m = a.matches[3];
    const [unreach] = await db.insert(person).values({ name: "No Contact", channel: "email" }).returning();
    await db.insert(membership).values({ teamId: a.team.id, personId: unreach.id, role: "player" });
    for (const p of [unreach, a.players[0]]) await recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "web" });
    const saved = await updateMatchAction(undefined, formFor(m, a.team.timezone, { venue: "Quiet Club" }));
    expect(saved?.message).toMatch(/^Saved, and 1 player will hear about it around .+\. Also, 1 affected player has no working phone or email, so let them know yourself$/);
  });

  /** Everyone says Yes and hears the lineup, except that one player's message fails. */
  async function publishedWithOneFailure() {
    const m = m0();
    const t0 = new Date(m.startsAt.getTime() - 5 * DAY);
    const quiet = lastPlayer();
    for (const p of a.players) await recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "web" });
    let down = true;
    resend((to) => down && to === quiet.email);
    await publishLineup(db, m.id, await lineupFor(m), t0);
    down = false;
    return { m, t0, quiet };
  }

  it("tells those a lineup resend left waiting about the venue, not only a later end time", async () => {
    const { m, t0, quiet } = await publishedWithOneFailure();
    await updateEvent(db, a.team.id, m.id, inputFrom(m, { venue: "Final Club" }), { now: at(t0, HOUR) });
    await retryLineupNotices(db, a.team.id, m.id, 1, at(t0, HOUR + MINUTE));
    expect((await rowFor(m)).owedPersonIds).not.toContain(quiet.id);
    await updateEvent(db, a.team.id, m.id, inputFrom(await current(m), { endsAt: at(m.startsAt, 3 * HOUR) }), { now: at(t0, HOUR + 2 * MINUTE) });
    const before = await count();
    await sendDueScheduleNotices(db, at(t0, 2 * HOUR));
    const msgs = await since(before);
    expect(msgs).toHaveLength(a.players.length);
    for (const d of msgs) {
      expect(d.body).toContain("Final Club");
      expect(d.body).toContain("time is now");
    }
  });

  for (const urgent of [false, true]) {
    it(`tells a player whose venue message was refused about it with a later end time${urgent ? ", sent at once" : ""}`, async () => {
      const m = m0();
      const quiet = lastPlayer();
      const t0 = new Date(m.startsAt.getTime() - DAY - HOUR);
      for (const p of a.players) await recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "web" });
      await updateEvent(db, a.team.id, m.id, inputFrom(m, { venue: "Final Club" }), { now: t0 });
      let down = true;
      resend((to) => down && to === quiet.email);
      await sendDueScheduleNotices(db, at(t0, SCHEDULE_NOTICE_QUIET_MS));
      down = false;
      const before = await count();
      const now = at(t0, urgent ? 2 * HOUR : 5 * MINUTE);
      await updateEvent(db, a.team.id, m.id, inputFrom(await current(m), { endsAt: at(m.startsAt, 3 * HOUR) }), { now });
      if (!urgent) await sendDueScheduleNotices(db, at(now, SCHEDULE_NOTICE_MAX_WAIT_MS));
      const got = (await since(before)).filter((d) => d.personId === quiet.id);
      expect(got).toHaveLength(1);
      expect(got[0].body).toContain("Final Club");
      expect(got[0].body).toContain("time is now");
    });
  }

  it("tells a player who missed the venue when an urgent end time goes out during the send", async () => {
    const m = m0();
    const quiet = lastPlayer();
    const t0 = new Date(m.startsAt.getTime() - DAY - HOUR);
    for (const p of a.players) await recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "web" });
    await updateEvent(db, a.team.id, m.id, inputFrom(m, { venue: "Final Club" }), { now: t0 });
    const fetchMock = resend();
    let edited = false;
    fetchMock.mockImplementation(async (url, init) => {
      if (!edited) {
        edited = true;
        await updateEvent(db, a.team.id, m.id, inputFrom(await current(m), { endsAt: at(m.startsAt, 3 * HOUR) }), { now: at(t0, 2 * HOUR) });
      }
      return resendReply(url, init, (e) => (e.to === quiet.email ? "Temp bounce" : false));
    });
    await sendDueScheduleNotices(db, at(t0, SCHEDULE_NOTICE_QUIET_MS));
    fetchMock.mockImplementation(async (url, init) => resendReply(url, init));
    const before = await count();
    await sendDueScheduleNotices(db, (await rowFor(m)).retryAfter!);
    const got = await since(before);
    expect(got.map((d) => d.personId)).toEqual([quiet.id]);
    expect(got[0].body).toContain("Final Club");
  });

  it("doesn't ask a confirmed player again, or turn away their Y, after a later venue edit", async () => {
    const m = m0();
    const t0 = new Date(m.startsAt.getTime() - 5 * DAY);
    for (const p of a.players) await recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "web" });
    const slots = await lineupFor(m);
    await publishLineup(db, m.id, slots, t0);
    const s1 = a.players.find((p) => p.id === slots["S1-1"])!;
    await updateEvent(db, a.team.id, m.id, inputFrom(m, { startsAt: later(m) }), { now: at(t0, HOUR) });
    // The move reaches them, but not everyone.
    const missed = a.players.find((p) => p.id === slots["S2-1"])!;
    let down = true;
    resend((to) => down && to === missed.email);
    await sendDueScheduleNotices(db, at(t0, 2 * HOUR));
    down = false;
    await db.update(lineupSlot).set({ confirmation: "confirmed" }).where(eq(lineupSlot.personId, s1.id));
    await updateEvent(db, a.team.id, m.id, inputFrom(await current(m), { venue: "Final Club" }), { now: at(t0, 3 * HOUR) });
    expect(await handleInboundSms(db, s1.phone!, "Y", at(t0, 3 * HOUR + MINUTE))).toContain("Confirmed");
    const before = await count();
    await sendDueScheduleNotices(db, at(t0, 4 * HOUR));
    const [got] = (await since(before)).filter((d) => d.personId === s1.id);
    expect(got.body).toContain("Final Club");
    expect(got.body).toContain("still confirmed");
    expect(got.body).not.toMatch(/re-confirm|Confirm:/);
  });

  it("still owes only the resent player when dispatch finished the rest before their resend was refused", async () => {
    const { m, t0, quiet } = await publishedWithOneFailure();
    await updateEvent(db, a.team.id, m.id, inputFrom(m, { venue: "Final Club" }), { now: at(t0, HOUR) });
    const fetchMock = resend();
    let dispatched = false;
    fetchMock.mockImplementation(async (url, init) => {
      if (!dispatched) {
        dispatched = true;
        await sendDueScheduleNotices(db, at(t0, 2 * HOUR));
      }
      return resendReply(url, init, (e) => (e.to === quiet.email ? "Temp bounce" : false));
    });
    await retryLineupNotices(db, a.team.id, m.id, 1, at(t0, HOUR + MINUTE));
    expect(await rowFor(m)).toMatchObject({ owedPersonIds: [quiet.id], partlyTold: true });
  });

  for (const [name, heard, then, expected] of [
    // Some hear Birch; then an end time is set and the venue goes back.
    ["venue", { venue: "Birch Club" }, { venue: "Aspen Club", end: true }, "Location is now Aspen Club"],
    // Some hear an end time; then it's cleared and the venue changes.
    ["end time", { end: true }, { venue: "Birch Club", end: false }, "Location is now Birch Club"],
    // Some hear Birch; then the venue is removed altogether.
    ["removed venue", { venue: "Birch Club" }, { venue: null, end: true }, "No venue is set (home)"],
  ] as const) {
    for (const urgent of [false, true]) it(`gives the current venue and time after a partly told ${name} change${urgent ? ", sent at once" : ""}`, async () => {
      const m = m0();
      const t0 = new Date(m.startsAt.getTime() - 5 * DAY);
      const quiet = lastPlayer();
      const end = at(m.startsAt, 4 * HOUR);
      const change = (c: { venue?: string | null; end?: boolean }) => ({
        ...(c.venue === undefined ? {} : { venue: c.venue }),
        ...(c.end === undefined ? {} : { endsAt: c.end ? end : null }),
      });
      for (const p of a.players) await recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "web" });
      await updateEvent(db, a.team.id, m.id, inputFrom(m, { venue: "Aspen Club" }), { now: at(t0, -DAY) });
      await sendDueScheduleNotices(db, at(t0, -HOUR));
      let down = true;
      resend((to) => down && to === quiet.email);
      await updateEvent(db, a.team.id, m.id, inputFrom(await current(m), change(heard)), { now: t0 });
      await sendDueScheduleNotices(db, at(t0, SCHEDULE_NOTICE_QUIET_MS));
      down = false;
      const before = await count();
      const now = urgent ? at(m.startsAt, -12 * HOUR) : at(t0, 5 * MINUTE);
      await updateEvent(db, a.team.id, m.id, inputFrom(await current(m), change(then)), { now });
      if (!urgent) await sendDueScheduleNotices(db, at(t0, HOUR));
      const msgs = await since(before);
      expect(msgs).toHaveLength(a.players.length);
      const ends = (await current(m)).endsAt ? "–" : ".";
      for (const d of msgs) {
        expect(d.body).toContain(expected);
        expect(d.body).toContain(`time is now ${shortWhen(m.startsAt, a.team.timezone)}${ends}`);
      }
    });
  }

  it("still says it's back on after a cancel and reopen while a move is being refused", async () => {
    const { m, t0 } = await movedMatch();
    const fetchMock = resend();
    let edited = false;
    fetchMock.mockImplementation(async (url, init) => {
      if (edited) return resendReply(url, init, () => "Down");
      edited = true;
      fetchMock.mockImplementation(async (u, i) => resendReply(u, i));
      await updateEvent(db, a.team.id, m.id, inputFrom(await current(m), { status: "cancelled" }), { now: at(t0, 5 * MINUTE) });
      await updateEvent(db, a.team.id, m.id, inputFrom(await current(m), { status: "scheduled", startsAt: m.startsAt }), { now: at(t0, 6 * MINUTE) });
      fetchMock.mockImplementation(async (u, i) => resendReply(u, i, () => "Down"));
      return resendReply(url, init, () => "Down");
    });
    await sendDueScheduleNotices(db, at(t0, SCHEDULE_NOTICE_QUIET_MS));
    expect(await rowFor(m)).toMatchObject({ status: "cancelled" });
    fetchMock.mockImplementation(async (u, i) => resendReply(u, i));
    const before = await count();
    await sendDueScheduleNotices(db, at(t0, HOUR));
    const msgs = await since(before);
    expect(msgs).toHaveLength(a.players.length);
    expect(msgs.every((d) => d.body.includes("is back on for"))).toBe(true);
  });

  it("marks a notice partly told when a newer edit is sent at once while every message is refused", async () => {
    const m = m0();
    const t0 = new Date(m.startsAt.getTime() - DAY - HOUR);
    for (const p of a.players) await recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "web" });
    await updateEvent(db, a.team.id, m.id, inputFrom(m, { venue: "Birch Club" }), { now: t0 });
    const fetchMock = resend();
    let edited = false;
    fetchMock.mockImplementation(async (url, init) => {
      if (edited) return resendReply(url, init);
      edited = true;
      fetchMock.mockImplementation(async (u, i) => resendReply(u, i));
      await updateEvent(db, a.team.id, m.id, inputFrom(await current(m), { venue: "Cedar Club" }), { now: at(t0, 2 * HOUR) });
      return resendReply(url, init, () => "Down");
    });
    await sendDueScheduleNotices(db, at(t0, SCHEDULE_NOTICE_QUIET_MS));
    expect(await rowFor(m)).toMatchObject({ partlyTold: true, owedPersonIds: null });
  });

  it("asks an unanswered player once when an RSVP push flushes a \"still on\" notice", async () => {
    const m = m0();
    const t0 = new Date(m.startsAt.getTime() - 5 * DAY);
    const quiet = lastPlayer();
    await sendAsks(db, a.team.id, { matchIds: [m.id], now: at(t0, -HOUR) });
    await updateEvent(db, a.team.id, m.id, inputFrom(m, { startsAt: later(m) }), { now: t0 });
    let down = true;
    resend((to) => down && to === quiet.email);
    await sendDueScheduleNotices(db, at(t0, SCHEDULE_NOTICE_QUIET_MS));
    down = false;
    await updateEvent(db, a.team.id, m.id, inputFrom(await current(m), { startsAt: m.startsAt }), { now: at(t0, 5 * MINUTE) });
    const before = await count();
    await saveBroadcast(db, a.team.id, { kind: "rsvp", title: "Answers", body: "", channels: ["email"], matchId: m.id }, { intent: "send", now: at(t0, 6 * MINUTE) });
    const got = (await since(before)).filter((d) => d.personId === quiet.id);
    expect(got).toHaveLength(1);
    expect(got[0].body).toContain("is still on for");
  });

  it("sends at once when the time some players heard is within a day, though the baseline and the new time aren't", async () => {
    const m = m0();
    const t0 = new Date(m.startsAt.getTime() - 5 * DAY);
    const sooner = at(m.startsAt, -2 * DAY);
    const quiet = lastPlayer();
    for (const p of a.players) await recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "web" });
    await updateEvent(db, a.team.id, m.id, inputFrom(m, { startsAt: sooner }), { now: t0 });
    let down = true;
    resend((to) => down && to === quiet.email);
    await sendDueScheduleNotices(db, at(t0, SCHEDULE_NOTICE_QUIET_MS));
    down = false;
    const r = await updateEvent(db, a.team.id, m.id, inputFrom(await current(m), { startsAt: later(m) }), { now: at(sooner, -12 * HOUR) });
    expect(r).not.toHaveProperty("pending");
    expect(r).toMatchObject({ notified: a.players.length });
    expect(await rowFor(m)).toBeUndefined();
  });

  it("says it's still on in the lineup messages that carry a partly told undo", async () => {
    const quiet = lastPlayer();
    let down = true;
    resend((to) => down && to === quiet.email);
    const { m, t0 } = await movedMatch();
    await sendDueScheduleNotices(db, at(t0, SCHEDULE_NOTICE_QUIET_MS));
    down = false;
    await updateEvent(db, a.team.id, m.id, inputFrom(await current(m), { startsAt: m.startsAt }), { now: at(t0, 5 * MINUTE) });
    const before = await count();
    await publishLineup(db, m.id, await lineupFor(m), at(t0, 6 * MINUTE));
    const msgs = (await since(before)).filter((d) => d.kind === "lineup");
    expect(msgs.length).toBeGreaterThan(0);
    for (const d of msgs) expect(d.body).toContain("is still on for");
    expect(await rowFor(m)).toBeUndefined();
  });

  it("counts players a waiting notice asked in the RSVP push that flushed it", async () => {
    const { m, t0 } = await movedMatch();
    await db.delete(availability).where(eq(availability.matchId, m.id));
    await sendAsks(db, a.team.id, { matchIds: [m.id], now: at(t0, MINUTE), skipPendingSchedule: false });
    await db.delete(availabilityRequest).where(eq(availabilityRequest.matchId, m.id));
    // Asked and unanswered when the edit is saved, so a notice is waiting for them.
    await db.insert(availabilityRequest).values(a.players.map((p) => ({ matchId: m.id, personId: p.id, sentAt: t0 })));
    await updateEvent(db, a.team.id, m.id, inputFrom(await current(m), { startsAt: later(m, 2 * HOUR) }), { now: at(t0, 2 * MINUTE) });
    expect(await rowFor(m)).toBeDefined();
    const push = await saveBroadcast(db, a.team.id, { kind: "rsvp", title: "Answers", body: "", channels: ["email"], matchId: m.id }, { intent: "send", now: at(t0, 3 * MINUTE) });
    expect(push.sent).toBe(roster());
    expect(push.outcomes).toHaveLength(roster());
    const nudged = await pingNonResponders(db, a.team.id, push.broadcast.id, { now: at(t0, DAY) });
    expect(nudged.pinged).toBe(roster());
  });
});
