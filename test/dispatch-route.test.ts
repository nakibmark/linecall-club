import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asc, eq, sql } from "drizzle-orm";
import { setClock, wait } from "./captain-alerts";
import { createTestDb } from "./db";
import type { DB } from "@/db";
import { broadcast, delivery, scheduleNotice, spotAlert } from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import { recordResponse, sendAsks } from "@/lib/availability";
import { BROADCAST_RETRY_MS, saveBroadcast } from "@/lib/broadcast";
import { suggestLineup } from "@/lib/lineup";
import { loadMatchContext, publishLineup } from "@/lib/lineup-service";
import { SCHEDULE_NOTICE_QUIET_MS, SCHEDULE_NOTICE_RETRY_MS, updateEvent } from "@/lib/schedule";
import { CAPTAIN_ALERT_WAIT_MS } from "@/lib/spot-alerts";
import { ymd } from "@/lib/time";

// Called by a job in the production database (scripts/supabase-cron.sql).

let db: DB;
let teamId: string;
let seed: Awaited<ReturnType<typeof seedNct>>;
const getDb = vi.fn(async () => db);
vi.mock("@/db", () => ({ getDb: () => getDb() }));
const route = await import("@/app/api/dispatch/route");

const SECRET = "s3cret-for-this-route-only";
const call = (authorization?: string, body?: string) =>
  route.POST(new Request("http://localhost/api/dispatch", { method: "POST", body, headers: authorization === undefined ? {} : { authorization } }));
const dispatch = async () => {
  const res = await call(`Bearer ${SECRET}`);
  return [res.status, await res.json()];
};
const NONE_FAILED = { spotAlerts: 0, broadcasts: 0, scheduleNotices: 0 };
const sent = (kind: "captain-alert" | "broadcast" | "ask" | "other") => db.select().from(delivery).where(eq(delivery.kind, kind));
const messages = () => db.select({ title: broadcast.title, status: broadcast.status }).from(broadcast).orderBy(asc(broadcast.scheduledFor));
/** An announcement to the whole team, for when the captain alert is due unless told otherwise. */
const schedule = (title: string, inMs = CAPTAIN_ALERT_WAIT_MS) =>
  saveBroadcast(db, teamId, { kind: "announcement", title, body: "Bring water", channels: ["email"], scheduledFor: new Date(Date.now() + inMs) }, { intent: "schedule" });

/** Queue a batched schedule-change notice on another match of the team. */
async function editLaterMatch(matchIndex = 1, venue = "Eastside Club") {
  const m = seed.matches[matchIndex];
  await sendAsks(db, teamId, { matchIds: [m.id], now: new Date() });
  const { kind, stage, title, opponent, homeAway, notes, priceCents, priceNote, capacity, leader, startsAt, endsAt, status } = m;
  await updateEvent(db, teamId, m.id, { kind, stage, title, opponent, homeAway, venue, notes, priceCents, priceNote, capacity, leader, startsAt, endsAt, status }, { now: new Date() });
  return m;
}

/** Takes a table away, so whatever starts by reading it fails, and gives a way to put it back. */
async function without(table: "spot_alert" | "broadcast" | "schedule_notice") {
  await db.execute(sql.raw(`alter table ${table} rename to away`));
  return () => db.execute(sql.raw(`alter table away rename to ${table}`));
}

/** Someone in the team's first published lineup can't make it anymore. */
async function dropout(seed: Awaited<ReturnType<typeof seedNct>>) {
  const m = seed.matches[0];
  for (const p of seed.players) await recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "web" });
  const ctx = (await loadMatchContext(db, m.id))!;
  const slots = suggestLineup({ format: ctx.format, teamLevel: 3, matchDate: ymd(m.startsAt, ctx.team.timezone), candidates: ctx.candidates });
  await publishLineup(db, m.id, slots, new Date());
  await recordResponse(db, { matchId: m.id, personId: slots["D2-1"]!, response: "no", source: "web" });
}

beforeEach(async () => {
  db = (await createTestDb()) as DB;
  seed = await seedNct(db);
  teamId = seed.team.id;
  setClock(seed.matches[0].startsAt.getTime() - 7 * 86400_000);
  await dropout(seed);
  vi.stubEnv("DISPATCH_SECRET", SECRET);
  getDb.mockClear();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("POST /api/dispatch", () => {
  it("refuses a missing or wrong secret before reading anything", async () => {
    await schedule("Practice");
    wait(CAPTAIN_ALERT_WAIT_MS);
    for (const given of [undefined, "", "Bearer", "Bearer ", SECRET, `Bearer ${SECRET}x`, `Bearer ${SECRET.slice(0, -1)}`, `bearer ${SECRET}`]) {
      const res = await call(given);
      expect(res.status, given).toBe(401);
      expect(await res.text()).toBe("Unauthorized");
      expect(res.headers.get("cache-control")).toBe("private, no-store");
    }
    expect(getDb).not.toHaveBeenCalled();
    expect([...(await sent("captain-alert")), ...(await sent("broadcast"))]).toEqual([]);
  });

  it("refuses everyone while no secret is set", async () => {
    wait(CAPTAIN_ALERT_WAIT_MS);
    for (const unset of [undefined, ""]) {
      vi.stubEnv("DISPATCH_SECRET", unset);
      // The scheduler's secret opens the scheduler and not this.
      vi.stubEnv("CRON_SECRET", SECRET);
      for (const given of [undefined, "Bearer ", "Bearer undefined", `Bearer ${SECRET}`]) expect((await call(given)).status).toBe(401);
    }
    expect(getDb).not.toHaveBeenCalled();
  });

  it("does nothing when nothing is due", async () => {
    await schedule("Practice");
    const res = await call(`Bearer ${SECRET}`);
    expect([res.status, await res.json()]).toEqual([200, { spotAlerts: 0, broadcasts: 0, scheduleNotices: 0, failed: NONE_FAILED }]);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect([...(await sent("captain-alert")), ...(await sent("broadcast"))]).toEqual([]);
    expect(await db.select().from(spotAlert)).toMatchObject([{ dueAt: expect.any(Date) }]);
    expect(await messages()).toEqual([{ title: "Practice", status: "scheduled" }]);
  });

  it("sends all three kinds, each only when it's due", async () => {
    await schedule("Practice", 60_000);
    await editLaterMatch(1);
    wait(60_000);
    expect(await dispatch()).toEqual([200, { spotAlerts: 0, broadcasts: 1, scheduleNotices: 0, failed: NONE_FAILED }]);
    wait(SCHEDULE_NOTICE_QUIET_MS - 60_000);
    expect(await dispatch()).toEqual([200, { spotAlerts: 0, broadcasts: 0, scheduleNotices: 1, failed: NONE_FAILED }]);
    wait(CAPTAIN_ALERT_WAIT_MS - SCHEDULE_NOTICE_QUIET_MS);
    expect(await dispatch()).toEqual([200, { spotAlerts: 1, broadcasts: 0, scheduleNotices: 0, failed: NONE_FAILED }]);
    expect(await dispatch()).toEqual([200, { spotAlerts: 0, broadcasts: 0, scheduleNotices: 0, failed: NONE_FAILED }]);
    expect(await sent("captain-alert")).toHaveLength(1);
    expect(new Set((await sent("broadcast")).map((d) => d.subject))).toEqual(new Set(["Riverbend Aces: Practice"]));
    expect(await sent("other")).toHaveLength(seed.players.length + 1);
  });

  it("sends due schedule notices before broadcasts, so an RSVP push finds nothing left to flush", async () => {
    const event = seed.matches[1];
    await saveBroadcast(db, teamId, { kind: "rsvp", title: "Answers", body: "", channels: ["email"], matchId: event.id, scheduledFor: new Date(Date.now() + SCHEDULE_NOTICE_QUIET_MS) }, { intent: "schedule" });
    await editLaterMatch(1);
    wait(SCHEDULE_NOTICE_QUIET_MS);
    expect(await dispatch()).toEqual([200, { spotAlerts: 0, broadcasts: 1, scheduleNotices: 1, failed: NONE_FAILED }]);
  });

  it("sends once for two calls at the same time, and says only how many", async () => {
    await schedule("Practice");
    await editLaterMatch(1);
    wait(CAPTAIN_ALERT_WAIT_MS);
    const replies = await Promise.all([dispatch(), dispatch()]);
    expect(replies.map(([status]) => status)).toEqual([200, 200]);
    for (const kind of ["spotAlerts", "broadcasts", "scheduleNotices"]) expect(replies.map(([, body]) => body[kind]).sort()).toEqual([0, 1]);
    for (const kind of ["captain-alert", "broadcast", "other"] as const) {
      const people = (await sent(kind)).map((d) => d.personId);
      expect(people.length).toBeGreaterThan(0);
      expect(new Set(people).size).toBe(people.length);
    }
  });

  it("ignores anything in the request", async () => {
    const res = await call(`Bearer ${SECRET}`, JSON.stringify({ now: "2030-01-01", teamId: "x" }));
    expect(await res.json()).toEqual({ spotAlerts: 0, broadcasts: 0, scheduleNotices: 0, failed: NONE_FAILED });
  });

  it("has no other way in", () => {
    expect(Object.keys(route)).toEqual(["POST"]);
  });
});

describe("when something fails", () => {
  let error: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    error = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("still sends broadcasts and schedule notices, and captain alerts once they work again", async () => {
    await schedule("Practice");
    await editLaterMatch(1);
    wait(CAPTAIN_ALERT_WAIT_MS);
    const putBack = await without("spot_alert");
    expect(await dispatch()).toEqual([500, { spotAlerts: null, broadcasts: 1, scheduleNotices: 1, failed: { spotAlerts: null, broadcasts: 0, scheduleNotices: 0 } }]);
    expect(error).toHaveBeenCalledOnce();
    await putBack();
    expect(await dispatch()).toEqual([200, { spotAlerts: 1, broadcasts: 0, scheduleNotices: 0, failed: NONE_FAILED }]);
  });

  it("still sends captain alerts, and broadcasts once they work again", async () => {
    await schedule("Practice");
    wait(CAPTAIN_ALERT_WAIT_MS);
    const putBack = await without("broadcast");
    expect(await dispatch()).toEqual([500, { spotAlerts: 1, broadcasts: null, scheduleNotices: 0, failed: { spotAlerts: 0, broadcasts: null, scheduleNotices: 0 } }]);
    expect(error).toHaveBeenCalledOnce();
    await putBack();
    expect(await dispatch()).toEqual([200, { spotAlerts: 0, broadcasts: 1, scheduleNotices: 0, failed: NONE_FAILED }]);
  });

  it("still sends captain alerts and broadcasts, and schedule notices once they work again", async () => {
    await schedule("Practice");
    await editLaterMatch(1);
    wait(CAPTAIN_ALERT_WAIT_MS);
    const putBack = await without("schedule_notice");
    expect(await dispatch()).toEqual([500, { spotAlerts: 1, broadcasts: 1, scheduleNotices: null, failed: { spotAlerts: 0, broadcasts: 0, scheduleNotices: null } }]);
    expect(error).toHaveBeenCalledOnce();
    await putBack();
    expect(await dispatch()).toEqual([200, { spotAlerts: 0, broadcasts: 0, scheduleNotices: 1, failed: NONE_FAILED }]);
  });

  it("carries on with other schedule notices when one fails before delivery, and tries that one again after backoff", async () => {
    const first = await editLaterMatch(1, "North Club");
    await editLaterMatch(2, "South Club");
    wait(CAPTAIN_ALERT_WAIT_MS);
    // Fail pre-send (during response_token issuance, before notifyAll starts) for the first match only.
    const firstExpires = new Date(first.startsAt.getTime() + 2 * 86400_000).toISOString();
    await db.execute(sql.raw(`
      create function refuse() returns trigger language plpgsql as $$ begin
        if new.expires_at = '${firstExpires}'::timestamptz then raise exception 'refused'; end if;
        return new;
      end $$`));
    await db.execute(sql`create trigger refuse before insert on response_token for each row execute function refuse()`);
    expect(await dispatch()).toEqual([500, { spotAlerts: 1, broadcasts: 0, scheduleNotices: 1, failed: { spotAlerts: 0, broadcasts: 0, scheduleNotices: 1 } }]);
    expect(error).toHaveBeenCalledOnce();
    expect(await db.select().from(scheduleNotice)).toMatchObject([{ matchId: first.id, sendAttempts: 1 }]);

    await db.execute(sql`drop function refuse cascade`);
    expect(await dispatch()).toEqual([200, { spotAlerts: 0, broadcasts: 0, scheduleNotices: 0, failed: NONE_FAILED }]);
    wait(SCHEDULE_NOTICE_RETRY_MS);
    expect(await dispatch()).toEqual([200, { spotAlerts: 0, broadcasts: 0, scheduleNotices: 1, failed: NONE_FAILED }]);
    expect(await db.select().from(scheduleNotice)).toEqual([]);
  });

  it("returns 500 without re-inserting or double-sending when a DB error happens after delivery starts", async () => {
    await editLaterMatch(1, "North Club");
    wait(CAPTAIN_ALERT_WAIT_MS);
    await db.execute(sql.raw(`
      create function refuse_delivery() returns trigger language plpgsql as $$ begin
        if new.body like '%North Club%' then raise exception 'db write failed after send'; end if;
        return new;
      end $$`));
    await db.execute(sql`create trigger refuse_delivery before insert on delivery for each row execute function refuse_delivery()`);
    expect(await dispatch()).toEqual([500, { spotAlerts: 1, broadcasts: 0, scheduleNotices: 0, failed: { spotAlerts: 0, broadcasts: 0, scheduleNotices: 1 } }]);
    expect(error).toHaveBeenCalledOnce();
    // Never put back after external delivery has begun, so the next tick cannot double-send.
    expect(await db.select().from(scheduleNotice)).toEqual([]);

    await db.execute(sql`drop function refuse_delivery cascade`);
    wait(SCHEDULE_NOTICE_RETRY_MS);
    expect(await dispatch()).toEqual([200, { spotAlerts: 0, broadcasts: 0, scheduleNotices: 0, failed: NONE_FAILED }]);
  });

  it("carries on with other broadcasts when one fails, and tries that one again", async () => {
    const { broadcast: first } = await schedule("Practice", 60_000);
    await schedule("Dinner", 120_000);
    wait(CAPTAIN_ALERT_WAIT_MS);
    await db.execute(sql.raw(`
      create function refuse() returns trigger language plpgsql as $$ begin
        if new.broadcast_id = '${first.id}' then raise exception 'refused'; end if;
        return new;
      end $$`));
    await db.execute(sql`create trigger refuse before insert on broadcast_recipient for each row execute function refuse()`);
    // The database keeps the status, so even one failure has to show in it.
    expect(await dispatch()).toEqual([500, { spotAlerts: 1, broadcasts: 1, scheduleNotices: 0, failed: { spotAlerts: 0, broadcasts: 1, scheduleNotices: 0 } }]);
    expect(error).toHaveBeenCalledOnce();
    // Not left as "sending", which nothing picks up and a captain can't change.
    expect(await messages()).toEqual([{ title: "Practice", status: "scheduled" }, { title: "Dinner", status: "sent" }]);

    await db.execute(sql`drop function refuse cascade`);
    expect(await dispatch()).toEqual([200, { spotAlerts: 0, broadcasts: 0, scheduleNotices: 0, failed: NONE_FAILED }]);
    wait(BROADCAST_RETRY_MS);
    expect(await dispatch()).toEqual([200, { spotAlerts: 0, broadcasts: 1, scheduleNotices: 0, failed: NONE_FAILED }]);
    expect(await messages()).toEqual([{ title: "Practice", status: "sent" }, { title: "Dinner", status: "sent" }]);
    const each = (await sent("broadcast")).map((d) => `${d.personId} ${d.subject}`);
    expect(new Set(each).size).toBe(each.length);
  });

  it("carries on with other teams when one's captain alerts fail, and tries that one again", async () => {
    const other = await seedNct(db, { captainEmail: "other@example.com", captainPhone: "+18605550199" });
    await dropout(other);
    await schedule("Practice");
    wait(CAPTAIN_ALERT_WAIT_MS);
    await db.execute(sql.raw(`
      create function refuse() returns trigger language plpgsql as $$ begin
        if new.team_id = '${teamId}' then raise exception 'refused'; end if;
        return new;
      end $$`));
    await db.execute(sql`create trigger refuse before update on spot_alert for each row execute function refuse()`);
    expect(await dispatch()).toEqual([500, { spotAlerts: 1, broadcasts: 1, scheduleNotices: 0, failed: { spotAlerts: 1, broadcasts: 0, scheduleNotices: 0 } }]);
    expect(error).toHaveBeenCalledOnce();
    expect(await sent("captain-alert")).toMatchObject([{ teamId: other.team.id }]);

    await db.execute(sql`drop function refuse cascade`);
    expect(await dispatch()).toEqual([200, { spotAlerts: 1, broadcasts: 0, scheduleNotices: 0, failed: NONE_FAILED }]);
    expect((await sent("captain-alert")).map((d) => d.teamId).sort()).toEqual([teamId, other.team.id].sort());
  });

  it("doesn't send a broadcast again to people who already have it", async () => {
    await schedule("Practice");
    wait(CAPTAIN_ALERT_WAIT_MS);
    // Everyone has been sent it by the time it's marked as sent.
    await db.execute(sql.raw(`
      create function refuse() returns trigger language plpgsql as $$ begin
        if new.status = 'sent' then raise exception 'refused'; end if;
        return new;
      end $$`));
    await db.execute(sql`create trigger refuse before update on broadcast for each row execute function refuse()`);
    expect(await dispatch()).toEqual([500, { spotAlerts: 1, broadcasts: 0, scheduleNotices: 0, failed: { spotAlerts: 0, broadcasts: 1, scheduleNotices: 0 } }]);
    const before = await sent("broadcast");
    expect(before.length).toBeGreaterThan(0);
    await db.execute(sql`drop function refuse cascade`);
    wait(BROADCAST_RETRY_MS);
    expect(await dispatch()).toEqual([200, { spotAlerts: 0, broadcasts: 1, scheduleNotices: 0, failed: NONE_FAILED }]);
    expect(await sent("broadcast")).toHaveLength(before.length);
    expect(await messages()).toEqual([{ title: "Practice", status: "sent" }]);
  });
});
