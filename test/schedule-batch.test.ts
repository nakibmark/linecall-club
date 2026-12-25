import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb } from "./db";
import { resendReply } from "./resend";
import type { DB } from "@/db";
import {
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
  nudgePlayers,
  recordResponse,
  resolveToken,
  runScheduled,
  sendAsks,
  sendCaptainAlerts,
  sendReminders,
} from "@/lib/availability";
import { suggestLineup } from "@/lib/lineup";
import { loadMatchContext, publishLineup } from "@/lib/lineup-service";
import { saveLineResults } from "@/lib/results";
import {
  deleteEvent,
  eventVersion,
  gaveUpScheduleNotice,
  MAX_SCHEDULE_NOTICE_ATTEMPTS,
  SCHEDULE_NOTICE_MAX_WAIT_MS,
  SCHEDULE_NOTICE_QUIET_MS,
  SCHEDULE_NOTICE_RETRY_MS,
  sendDueScheduleNotices,
  sendScheduleNoticeNow,
  updateEvent,
  type EventUpdateInput,
} from "@/lib/schedule";
import { toLocalInput, ymd } from "@/lib/time";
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

  it("sends due schedule notices outside SEND_WINDOW and skips pending events in runScheduled asks, reminders, and captain alerts", async () => {
    const m = a.matches[0];
    const askAt = new Date(m.startsAt.getTime() - 7 * DAY);
    await db.update(team).set({ autoAsksSince: askAt }).where(eq(team.id, a.team.id));
    await sendAsks(db, a.team.id, { matchIds: [m.id], now: askAt });

    // Add a player who hasn't been asked yet, to prove auto-asks skip pending events too.
    const [unasked] = await db
      .insert(person)
      .values({ name: "Auto Ask Skip", email: "autoask@example.com", channel: "email" })
      .returning();
    await db.insert(membership).values({ teamId: a.team.id, personId: unasked.id, role: "player" });

    // Move match slightly (still inside 72h captain alert window and reminder window) at 9:30 AM local.
    const alertWindowTime = new Date(m.startsAt.getTime() - 58 * HOUR); // 9:30am local
    await updateEvent(db, a.team.id, m.id, inputFrom(m, { venue: "New Club" }), { now: alertWindowTime });

    // While pending (t + 1m): runScheduled skips reminders, auto-asks, and captain alerts for this match.
    const duringWait = new Date(alertWindowTime.getTime() + MINUTE);
    const skippedRun = await runScheduled(db, duringWait);
    expect(skippedRun.scheduleNotices).toBe(0);
    expect(skippedRun.reminders).toBe(0);
    // Team a's match was NOT alerted or auto-asked because its schedule notice is pending.
    const [stillPending] = await db.select().from(match).where(eq(match.id, m.id));
    expect(stillPending.captainAlertedAt).toBeNull();
    expect(
      await db.select().from(availabilityRequest).where(and(eq(availabilityRequest.matchId, m.id), eq(availabilityRequest.personId, unasked.id))),
    ).toEqual([]);
    expect((await sendReminders(db, a.team.id, duringWait)).messages).toBe(0);
    expect((await sendCaptainAlerts(db, a.team.id, duringWait)).alerts).toBe(0);

    // Move to 2:00 AM Eastern the next morning (outside SEND_WINDOW) after dueAt: schedule notice STILL goes out!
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
    // Every single active player got EXACTLY ONE message (assigned/info got lineup email; No player got reschedule email!).
    for (const p of a.players) {
      const mine = msgs1.filter((d) => d.personId === p.id);
      expect(mine, p.name).toHaveLength(1);
      if (p.id === noPlayer.id) {
        expect(mine[0].body).toContain("moved from");
        expect(mine[0].body).toContain("Eastside");
      } else {
        expect(mine[0].kind).toBe("lineup");
        expect(mine[0].body).toContain("Eastside");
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
    // Newly assigned & removed got ONLY their lineup change email (not a second reschedule email).
    expect(msgs2.filter((d) => d.personId === unusedYes.id)).toHaveLength(1);
    expect(msgs2.filter((d) => d.personId === unusedYes.id)[0].kind).toBe("lineup");
    expect(msgs2.filter((d) => d.personId === removedS1)).toHaveLength(1);
    expect(msgs2.filter((d) => d.personId === removedS1)[0].kind).toBe("lineup");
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
    expect(nowRes?.message).toMatch(/^Schedule update went out:/);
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
});
