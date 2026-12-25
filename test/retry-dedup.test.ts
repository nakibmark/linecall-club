import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { setClock, wait } from "./captain-alerts";
import { createTestDb } from "./db";
import type { DB } from "@/db";
import { availabilityRequest, delivery, lineupNotice, match, person, team } from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import {
  REMIND_NOW_COOLDOWN_MS,
  recordResponse,
  remindNow,
  runScheduled,
  sendAsks,
  sendCaptainAlerts,
  sendReminders,
} from "@/lib/availability";
import { loadMatchContext, publishLineup, retryLineupNotices } from "@/lib/lineup-service";
import { suggestLineup } from "@/lib/lineup";
import { CAPTAIN_ALERT_WAIT_MS } from "@/lib/spot-alerts";
import { ymd } from "@/lib/time";

// Retries and overlapping runs must never send the same logical message twice
// (ADR 0003: at-least-once execution, idempotent sends). Each test runs the
// same entry point twice at once, or again right after, and counts deliveries.

const HOUR = 3600_000;
const DAY = 24 * HOUR;
let db: DB;
let seed: Awaited<ReturnType<typeof seedNct>>;

beforeEach(async () => {
  db = (await createTestDb()) as DB;
  seed = await seedNct(db);
});

afterEach(async () => {
  await (db as unknown as { $client: { close: () => Promise<void> } }).$client.close();
});

const sent = async (kind: (typeof delivery.$inferSelect)["kind"], personId?: string) =>
  (await db.select().from(delivery).where(eq(delivery.kind, kind))).filter((d) => !personId || d.personId === personId);

/** Give a player no usable address, so every send to them fails. */
async function unreachable(personId: string) {
  await db.update(person).set({ phone: null, email: null }).where(eq(person.id, personId));
}

describe("asks", () => {
  it("asks each player once when two scheduler runs overlap", async () => {
    const now = new Date(seed.matches[0].startsAt.getTime() - 9 * DAY);
    const [a, b] = await Promise.all([sendAsks(db, seed.team.id, { now }), sendAsks(db, seed.team.id, { now })]);
    expect(a.messages + b.messages).toBe(14);
    expect(a.asked + b.asked).toBe(14);
    const asks = await sent("ask");
    expect(asks).toHaveLength(14);
    expect(new Set(asks.map((d) => d.personId)).size).toBe(14);
  });

  it("asks once when a captain double-submits Send asks", async () => {
    const ids = [seed.matches[0].id, seed.matches[1].id];
    await Promise.all([sendAsks(db, seed.team.id, { matchIds: ids }), sendAsks(db, seed.team.id, { matchIds: ids })]);
    expect(await sent("ask")).toHaveLength(14);
    // Each player got both matches in one message.
    for (const d of await sent("ask")) expect(d.context?.matchIds).toHaveLength(2);
  });

  it("releases the claim when nothing could be sent, so the next run asks again", async () => {
    const [dan] = seed.players;
    const phone = dan.phone;
    await unreachable(dan.id);
    const now = new Date(seed.matches[0].startsAt.getTime() - 9 * DAY);
    const r = await sendAsks(db, seed.team.id, { now });
    expect(r.messages).toBe(13);
    expect(await db.select().from(availabilityRequest).where(eq(availabilityRequest.personId, dan.id))).toHaveLength(0);

    await db.update(person).set({ phone }).where(eq(person.id, dan.id));
    const again = await sendAsks(db, seed.team.id, { now });
    expect(again).toEqual({ asked: 1, messages: 1 });
    expect(await sent("ask", dan.id)).toHaveLength(1);
  });
});

describe("reminders", () => {
  async function askedTenDaysOut() {
    const sentAt = new Date(seed.matches[0].startsAt.getTime() - 10 * DAY);
    await sendAsks(db, seed.team.id, { now: sentAt, matchIds: [seed.matches[0].id] });
    return new Date(sentAt.getTime() + 73 * HOUR);
  }

  it("reminds each non-responder once when two scheduler runs overlap", async () => {
    const later = await askedTenDaysOut();
    const [a, b] = await Promise.all([sendReminders(db, seed.team.id, later), sendReminders(db, seed.team.id, later)]);
    expect(a.messages + b.messages).toBe(14);
    expect(await sent("reminder")).toHaveLength(14);
    const reqs = await db.select().from(availabilityRequest);
    expect(reqs.every((r) => r.remindersSent === 1)).toBe(true);
  });

  it("does not count a reminder that could not be sent", async () => {
    const later = await askedTenDaysOut();
    const [dan] = seed.players;
    await unreachable(dan.id);
    await sendReminders(db, seed.team.id, later);
    const [req] = await db.select().from(availabilityRequest).where(eq(availabilityRequest.personId, dan.id));
    expect(req.remindersSent).toBe(0);
    expect(req.lastRemindedAt).toBeNull();
  });

  it("sends each message once when two whole scheduler runs overlap", async () => {
    const now = new Date(seed.matches[0].startsAt.getTime() - 9 * DAY);
    await db.update(team).set({ autoAsksSince: now });
    await Promise.all([runScheduled(db, now), runScheduled(db, now)]);
    const asks = await sent("ask");
    expect(asks.length).toBeGreaterThan(0);
    const perPerson = new Map<string, number>();
    for (const d of asks) perPerson.set(d.personId!, (perPerson.get(d.personId!) ?? 0) + 1);
    expect(Math.max(...perPerson.values())).toBe(1);
  });
});

describe("remind now", () => {
  const m = () => seed.matches[0];
  const before = () => new Date(m().startsAt.getTime() - 5 * DAY);

  it("nudges each player once when the captain double-taps", async () => {
    await sendAsks(db, seed.team.id, { matchIds: [m().id], now: new Date(before().getTime() - DAY) });
    const now = before();
    const [a, b] = await Promise.all([
      remindNow(db, seed.team.id, m().id, { now }),
      remindNow(db, seed.team.id, m().id, { now }),
    ]);
    expect(a.messages + b.messages).toBe(14);
    expect(await sent("reminder")).toHaveLength(14);
  });

  it("asks a never-asked player once when the captain double-taps", async () => {
    const [dan] = seed.players;
    const now = before();
    await Promise.all([
      remindNow(db, seed.team.id, m().id, { personIds: [dan.id], now }),
      remindNow(db, seed.team.id, m().id, { personIds: [dan.id], now }),
    ]);
    expect(await sent("ask", dan.id)).toHaveLength(1);
    expect(await sent("reminder", dan.id)).toHaveLength(0);
  });

  it("ignores a resubmission inside the cooldown and allows a deliberate nudge after it", async () => {
    await sendAsks(db, seed.team.id, { matchIds: [m().id], now: new Date(before().getTime() - DAY) });
    const [dan] = seed.players;
    const now = before();
    expect((await remindNow(db, seed.team.id, m().id, { personIds: [dan.id], now })).messages).toBe(1);
    const soon = new Date(now.getTime() + REMIND_NOW_COOLDOWN_MS - 1000);
    expect((await remindNow(db, seed.team.id, m().id, { personIds: [dan.id], now: soon })).messages).toBe(0);
    const later = new Date(now.getTime() + REMIND_NOW_COOLDOWN_MS + 1000);
    expect((await remindNow(db, seed.team.id, m().id, { personIds: [dan.id], now: later })).messages).toBe(1);
    expect(await sent("reminder", dan.id)).toHaveLength(2);
  });

  it("does not hold a cooldown for a nudge that could not be sent", async () => {
    await sendAsks(db, seed.team.id, { matchIds: [m().id], now: new Date(before().getTime() - DAY) });
    const [dan] = seed.players;
    const phone = dan.phone;
    await unreachable(dan.id);
    const now = before();
    expect((await remindNow(db, seed.team.id, m().id, { personIds: [dan.id], now })).messages).toBe(0);
    const [req] = await db.select().from(availabilityRequest).where(eq(availabilityRequest.personId, dan.id));
    expect(req.lastRemindedAt).toBeNull();
    await db.update(person).set({ phone }).where(eq(person.id, dan.id));
    expect((await remindNow(db, seed.team.id, m().id, { personIds: [dan.id], now })).messages).toBe(1);
  });

  it("refuses another team's match", async () => {
    const other = await seedNct(db, { captainEmail: "other@example.com", captainPhone: "+18605550199" });
    const r = await remindNow(db, seed.team.id, other.matches[0].id, { now: before() });
    expect(r.messages).toBe(0);
    expect(await db.select().from(delivery)).toHaveLength(0);
    expect(await db.select().from(availabilityRequest)).toHaveLength(0);
  });
});

describe("captain alerts", () => {
  it("alerts captains once when two scheduler runs overlap", async () => {
    const m = seed.matches[0];
    const now = new Date(m.startsAt.getTime() - 60 * HOUR);
    const [a, b] = await Promise.all([sendCaptainAlerts(db, seed.team.id, now), sendCaptainAlerts(db, seed.team.id, now)]);
    expect(a.alerts + b.alerts).toBe(1);
    const alerts = await sent("captain-alert");
    expect(alerts.length).toBeGreaterThan(0);
    expect(new Set(alerts.map((d) => d.personId)).size).toBe(alerts.length);
    const [row] = await db.select().from(match).where(eq(match.id, m.id));
    expect(row.captainAlertedAt).toEqual(now);
  });

  it("tells captains once about a dropout when two whole scheduler runs overlap", async () => {
    const m = seed.matches[0];
    setClock(m.startsAt.getTime() - 9 * DAY);
    for (const p of seed.players) await recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "web" });
    const ctx = (await loadMatchContext(db, m.id))!;
    const slots = suggestLineup({ format: ctx.format, teamLevel: ctx.team.level, matchDate: ymd(m.startsAt, ctx.team.timezone), candidates: ctx.candidates });
    expect(await publishLineup(db, m.id, slots, new Date())).toMatchObject({ ok: true });
    await recordResponse(db, { matchId: m.id, personId: slots["D1-1"]!, response: "no", source: "web" });
    wait(CAPTAIN_ALERT_WAIT_MS);
    const [a, b] = await Promise.all([runScheduled(db), runScheduled(db)]);
    expect(a.spotAlerts + b.spotAlerts).toBe(1);
    expect(await sent("captain-alert")).toHaveLength(1);
    expect((await runScheduled(db)).spotAlerts).toBe(0);
  });
});

describe("lineup publication", () => {
  const now = new Date("2027-01-01T12:00:00Z");

  async function publishWithFailure() {
    const m = seed.matches[0];
    for (const p of seed.players) await recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "web" });
    const ctx = (await loadMatchContext(db, m.id))!;
    const slots = Object.fromEntries(
      Object.entries(
        suggestLineup({
          format: ctx.format,
          teamLevel: ctx.team.level,
          matchDate: ymd(ctx.match.startsAt, ctx.team.timezone),
          candidates: ctx.candidates,
        }),
      ).filter((e): e is [string, string] => !!e[1]),
    );
    const failing = Object.values(slots).slice(0, 2);
    const contacts = await db.select().from(person).where(inArray(person.id, failing));
    for (const id of failing) await unreachable(id);
    const r = await publishLineup(db, m.id, slots, now);
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("publish failed");
    for (const c of contacts) await db.update(person).set({ phone: c.phone, email: c.email }).where(eq(person.id, c.id));
    return { m, version: r.version, failing };
  }

  it("resends a failed notice once when the captain double-taps Resend", async () => {
    const { m, version, failing } = await publishWithFailure();
    const [a, b] = await Promise.all([
      retryLineupNotices(db, seed.team.id, m.id, version, now),
      retryLineupNotices(db, seed.team.id, m.id, version, now),
    ]);
    expect((a?.outcomes.length ?? 0) + (b?.outcomes.length ?? 0)).toBe(2);
    for (const id of failing) expect(await sent("lineup", id)).toHaveLength(1);
    const notices = await db
      .select()
      .from(lineupNotice)
      .where(and(eq(lineupNotice.version, version), inArray(lineupNotice.personId, failing)));
    expect(notices.every((n) => n.status === "outbox")).toBe(true);
  });

  it("does nothing on a retry after every notice went out", async () => {
    const { m, version } = await publishWithFailure();
    await retryLineupNotices(db, seed.team.id, m.id, version, now);
    const before = (await db.select().from(delivery)).length;
    const again = await retryLineupNotices(db, seed.team.id, m.id, version, now);
    expect(again?.outcomes).toEqual([]);
    expect(await db.select().from(delivery)).toHaveLength(before);
  });
});
