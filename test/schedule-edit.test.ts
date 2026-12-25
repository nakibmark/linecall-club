import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "./db";
import type { DB } from "@/db";
import { delivery, match, membership, type Match } from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import { recordResponse, runScheduled, sendAsks } from "@/lib/availability";
import { loadMatchContext, publishLineup } from "@/lib/lineup-service";
import { suggestLineup } from "@/lib/lineup";
import { saveLineResults } from "@/lib/results";
import {
  deleteEvent,
  eventVersion,
  SCHEDULE_NOTICE_QUIET_MS,
  sendDueScheduleNotices,
  STALE_EVENT_ERROR,
  updateEvent,
  type EventUpdateInput,
} from "@/lib/schedule";
import { toLocalInput, ymd } from "@/lib/time";
import { deleteMatchAction, updateMatchAction } from "@/app/actions";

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

const HOUR = 3600_000;
const DAY = 24 * HOUR;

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
  for (const [k, v] of Object.entries(base)) {
    if (v !== null) fd.set(k, v);
  }
  return fd;
}

describe("saving an event someone else has changed", () => {
  let a: Awaited<ReturnType<typeof seedNct>>;
  let b: Awaited<ReturnType<typeof seedNct>>;

  beforeEach(async () => {
    db = (await createTestDb()) as DB;
    a = await seedNct(db);
    b = await seedNct(db, { captainEmail: "other@example.com", captainPhone: "+18605550199" });
    auth.teamId = a.team.id;
    auth.revalidatePath.mockReset();
  });

  it("changes eventVersion for every editable field and ignores captainAlertedAt bookkeeping", () => {
    const m = a.matches[0];
    const base = eventVersion(m);
    const changes: Partial<Match>[] = [
      { kind: "practice" },
      { stage: "district" },
      { title: "Drills" },
      { opponent: "New Opponent" },
      { homeAway: m.homeAway === "home" ? "away" : "home" },
      { venue: "Other Club" },
      { startsAt: new Date(m.startsAt.getTime() + HOUR) },
      { endsAt: new Date(m.startsAt.getTime() + 3 * HOUR) },
      { priceCents: 2000 },
      { priceNote: "Court fee" },
      { capacity: 12 },
      { leader: "Coach Sam" },
      { notes: "Bring balls" },
      { status: "cancelled" },
    ];
    for (const patch of changes) {
      expect(eventVersion({ ...m, ...patch })).not.toBe(base);
    }
    expect(eventVersion({ ...m, captainAlertedAt: new Date() } as Match)).toBe(base);
  });

  it("rejects stale updateEvent calls without overwriting concurrent reschedules or sending stale notices", async () => {
    const m = a.matches[0];
    const now = new Date(m.startsAt.getTime() - 5 * DAY);
    await sendAsks(db, a.team.id, { now, matchIds: [m.id] });

    const originalVersion = eventVersion(m);
    const movedStart = new Date(m.startsAt.getTime() + 2 * DAY);
    const movedEnd = new Date(movedStart.getTime() + 2 * HOUR);

    // Co-captain reschedules the match and changes the venue.
    const coCaptain = await updateEvent(
      db,
      a.team.id,
      m.id,
      inputFrom(m, { startsAt: movedStart, endsAt: movedEnd, venue: "Eastside Indoor" }),
      { now, expectedVersion: originalVersion },
    );
    expect(coCaptain.ok).toBe(true);
    const deliveriesAfterReschedule = (await db.select().from(delivery)).length;

    // Stale captain tries to save the old time with a notes edit using the old version.
    const stale = await updateEvent(
      db,
      a.team.id,
      m.id,
      inputFrom(m, { notes: "Bring water" }),
      { now: new Date(now.getTime() + HOUR), expectedVersion: originalVersion },
    );
    expect(stale).toEqual({ ok: false, stale: true, error: STALE_EVENT_ERROR });

    // Co-captain's reschedule is intact and zero stale reschedule notifications went out.
    const [current] = await db.select().from(match).where(eq(match.id, m.id));
    expect(current.startsAt.getTime()).toBe(movedStart.getTime());
    expect(current.venue).toBe("Eastside Indoor");
    expect(current.notes).toBe(m.notes);
    expect((await db.select().from(delivery)).length).toBe(deliveriesAfterReschedule);
  });

  it("lets only one of two simultaneous updateEvent calls with the same expectedVersion succeed", async () => {
    const m = a.matches[0];
    const now = new Date(m.startsAt.getTime() - 5 * DAY);
    await sendAsks(db, a.team.id, { now, matchIds: [m.id] });
    const baseVersion = eventVersion(m);
    const beforeDeliveries = (await db.select().from(delivery)).length;

    const startA = new Date(m.startsAt.getTime() + DAY);
    const startB = new Date(m.startsAt.getTime() + 3 * DAY);
    const [rA, rB] = await Promise.all([
      updateEvent(db, a.team.id, m.id, inputFrom(m, { startsAt: startA, endsAt: new Date(startA.getTime() + 2 * HOUR) }), {
        now,
        expectedVersion: baseVersion,
      }),
      updateEvent(db, a.team.id, m.id, inputFrom(m, { startsAt: startB, endsAt: new Date(startB.getTime() + 2 * HOUR) }), {
        now,
        expectedVersion: baseVersion,
      }),
    ]);

    expect([rA.ok, rB.ok].sort()).toEqual([false, true]);
    const loser = rA.ok ? rB : rA;
    expect(loser).toEqual({ ok: false, stale: true, error: STALE_EVENT_ERROR });

    // Exactly one pending reschedule notice was queued, sending one batch of 14 notifications when due.
    expect(await sendDueScheduleNotices(db, new Date(now.getTime() + SCHEDULE_NOTICE_QUIET_MS))).toEqual({ sent: 1, failed: 0 });
    expect((await db.select().from(delivery)).length - beforeDeliveries).toBe(14);
  });

  it("rejects stale schedule edits after score entry marks a match played, but allows saves after captainAlertedAt updates", async () => {
    const m = a.matches[0];
    const openVersion = eventVersion(m);

    // Background scheduler sets captainAlertedAt -> open edit form still saves cleanly.
    await runScheduled(db, new Date(m.startsAt.getTime() - 58 * HOUR));
    const [alerted] = await db.select().from(match).where(eq(match.id, m.id));
    expect(alerted.captainAlertedAt).not.toBeNull();
    const afterAlert = await updateEvent(
      db,
      a.team.id,
      m.id,
      inputFrom(alerted, { notes: "Arrive 15 min early" }),
      { expectedVersion: openVersion },
    );
    expect(afterAlert.ok).toBe(true);

    // Publish lineup and enter results, flipping status from scheduled -> played.
    const [updated] = await db.select().from(match).where(eq(match.id, m.id));
    const preScoreVersion = eventVersion(updated);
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
    await publishLineup(db, m.id, slots, new Date(m.startsAt.getTime() - DAY));
    const scored = await saveLineResults(
      db,
      a.team.id,
      m.id,
      [{ line: "S1", outcome: "won", score: "6-2 6-3" }],
      new Date(m.startsAt.getTime() + HOUR),
    );
    expect(scored.ok).toBe(true);

    // Stale Schedule edit still thinking status === "scheduled" is rejected.
    const staleStatus = await updateEvent(
      db,
      a.team.id,
      m.id,
      inputFrom(updated, { status: "scheduled", notes: "Stale edit" }),
      { expectedVersion: preScoreVersion },
    );
    expect(staleStatus).toEqual({ ok: false, stale: true, error: STALE_EVENT_ERROR });
    const [finalRow] = await db.select().from(match).where(eq(match.id, m.id));
    expect(finalRow.status).toBe("played");
  });

  it("accepts the same save twice without telling players again", async () => {
    const m = a.matches[0];
    const now = new Date(m.startsAt.getTime() - 5 * DAY);
    await sendAsks(db, a.team.id, { now, matchIds: [m.id] });
    const save = () =>
      updateEvent(db, a.team.id, m.id, inputFrom(m, { startsAt: new Date(m.startsAt.getTime() + DAY), endsAt: null }), {
        now, expectedVersion: eventVersion(m),
      });
    expect(await save()).toMatchObject({ ok: true, change: "rescheduled" });
    const told = (await db.select().from(delivery)).length;
    expect(await save()).toMatchObject({ ok: true, change: "none", notified: 0 });
    expect((await db.select().from(delivery)).length).toBe(told);
  });

  it("refuses to delete an event that has changed since, and tells no one", async () => {
    const m = a.matches[0];
    const now = new Date(m.startsAt.getTime() - 5 * DAY);
    await sendAsks(db, a.team.id, { now, matchIds: [m.id] });
    await updateEvent(db, a.team.id, m.id, inputFrom(m, { notes: "Bring water" }), { now });
    const told = (await db.select().from(delivery)).length;
    expect(await deleteEvent(db, a.team.id, m.id, { now, expectedVersion: eventVersion(m) })).toMatchObject({ ok: false, stale: true });
    const [kept] = await db.select().from(match).where(eq(match.id, m.id));
    expect((await db.select().from(delivery)).length).toBe(told);
    expect(await deleteEvent(db, a.team.id, m.id, { now, expectedVersion: eventVersion(kept) })).toMatchObject({ ok: true });
    expect(await db.select().from(match).where(eq(match.id, m.id))).toEqual([]);
  });

  it.each([["save", updateMatchAction], ["delete", deleteMatchAction]])("only lets a team's own captain %s its event", async (_, action) => {
    const theirs = b.matches[0];
    await expect(action(undefined, formFor(theirs, b.team.timezone))).rejects.toThrow("Only captains");
    await expect(action(undefined, formFor(theirs, a.team.timezone, { teamId: a.team.id }))).rejects.toThrow(/isn't on this team/);
    expect(await db.select().from(match).where(eq(match.id, theirs.id))).toEqual([theirs]);
  });

  it("turns away a form with an old version or none, and refreshes the page to show what changed", async () => {
    const tz = a.team.timezone;
    const m = a.matches[0];
    expect((await updateMatchAction(undefined, formFor(m, tz, { venue: "Westside Club" })))?.message).toMatch(/^Saved/);

    for (const version of [eventVersion(m), null]) {
      auth.revalidatePath.mockReset();
      expect(await updateMatchAction(undefined, formFor(m, tz, { eventVersion: version, venue: "Old Club" }))).toEqual({ error: STALE_EVENT_ERROR });
      expect(auth.revalidatePath).toHaveBeenCalledTimes(1);
      auth.revalidatePath.mockReset();
      expect((await deleteMatchAction(undefined, formFor(m, tz, { eventVersion: version })))?.error).toMatch(/check it before deleting/);
      expect(auth.revalidatePath).toHaveBeenCalledTimes(1);
    }
    const [kept] = await db.select().from(match).where(eq(match.id, m.id));
    expect(kept.venue).toBe("Westside Club");
    await expect(deleteMatchAction(undefined, formFor(kept, tz))).rejects.toThrow("redirect");
  });
});
