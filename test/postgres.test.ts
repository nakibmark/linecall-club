import { randomUUID } from "node:crypto";
import path from "node:path";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { setClock, wait } from "./captain-alerts";
import type { DB } from "@/db";
import { createPostgresDb, openTogether } from "@/db/postgres";
import { broadcast, broadcastRecipient, delivery, lineup, lineupNotice, lineupSlot, membership, person, responseToken, scheduleNotice, spotAlert } from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import { linkAuthUser } from "@/lib/auth-link";
import { recordResponse, sendAsks } from "@/lib/availability";
import { answerBroadcast, sendDueBroadcasts } from "@/lib/broadcast";
import { suggestLineup } from "@/lib/lineup";
import { loadMatchContext, publishLineup, retryLineupNotices } from "@/lib/lineup-service";
import { saveMember } from "@/lib/people";
import {
  deleteEvent,
  EVENT_HAS_HISTORY,
  SCHEDULE_NOTICE_QUIET_MS,
  sendDueScheduleNotices,
  updateEvent,
} from "@/lib/schedule";
import { CAPTAIN_ALERT_WAIT_MS, noteSpotChange, sendDueSpotAlerts } from "@/lib/spot-alerts";
import { ymd } from "@/lib/time";
import { hashToken } from "@/lib/tokens";

/**
 * Every other test runs on PGlite, which has its own driver. These run the one
 * production uses, on a Postgres server named by TEST_DATABASE_URL (CI has
 * one), and are skipped without it. They work in a database of their own.
 */
const server = process.env.TEST_DATABASE_URL;
if (server && !["localhost", "127.0.0.1", "[::1]"].includes(new URL(server).hostname)) {
  throw new Error("TEST_DATABASE_URL must be a Postgres on this machine: these tests create and drop a database.");
}

describe.skipIf(!server)("Postgres through pg", () => {
  const name = `linecall_test_${randomUUID().replaceAll("-", "")}`;
  let db: ReturnType<typeof createPostgresDb>;
  let app: DB;
  let seed: Awaited<ReturnType<typeof seedNct>>;
  const warnings: string[] = [];
  const onWarning = (w: Error) => warnings.push(`${w.name}: ${w.message}`);

  async function onServer(statement: string) {
    const client = new Client({ connectionString: server });
    await client.connect();
    await client.query(statement);
    await client.end();
  }

  beforeAll(async () => {
    process.on("warning", onWarning);
    await onServer(`create database ${name}`);
    const url = new URL(server!);
    url.pathname = `/${name}`;
    // What Supabase's Vercel integration adds, and its docs suggest.
    url.search = "?supa=base-pooler.x&workaround=supabase-pooler.vercel&pgbouncer=true";
    db = createPostgresDb(url.toString(), { max: 5 });
    app = db as unknown as DB;
    // Twice, as every deploy after the first does.
    for (let i = 0; i < 2; i++) await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
    seed = await seedNct(app);
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    process.off("warning", onWarning);
    await db?.$client.end();
    await onServer(`drop database if exists ${name}`);
  });

  /** Resolves once some connection to this database is waiting for a lock. */
  const someoneWaits = () => vi.waitFor(async () => {
    const { rows } = await db.execute(sql`select 1 from pg_stat_activity where datname = ${name} and wait_event_type = 'Lock'`);
    expect(rows).toHaveLength(1);
  });

  /** To tell new messages apart: Postgres doesn't keep rows in the order they went in. */
  const deliveryIds = async () => new Set((await db.select({ id: delivery.id }).from(delivery)).map((d) => d.id));

  it("opens a page's connections together, unless some are already open and free", async () => {
    const pool = createPostgresDb(server!, { max: 3 }).$client;
    const connected = vi.fn();
    pool.on("connect", connected);
    const first = pool.query("select 1 as one"); // the page's title can get there first
    openTogether(pool);
    openTogether(pool);
    expect([pool.totalCount, pool.waitingCount]).toEqual([3, 0]);
    expect((await first).rows).toEqual([{ one: 1 }]);
    await vi.waitFor(() => expect(pool.idleCount).toBe(3));
    expect(connected).toHaveBeenCalledTimes(3);
    expect(pool.totalCount).toBe(3);
    const connect = vi.spyOn(pool, "connect");
    openTogether(pool);
    expect(connect).not.toHaveBeenCalled();
    await pool.end();
  });

  it("leaves it to the query to say the server can't be reached", async () => {
    const pool = createPostgresDb("postgres://u:pw@localhost:1/none", { max: 3 }).$client;
    openTogether(pool);
    await expect(pool.query("select 1")).rejects.toMatchObject({ code: "ECONNREFUSED" });
    await vi.waitFor(() => expect(pool.totalCount).toBe(0));
    await pool.end();
  });

  it("reads back every kind of value the schema stores", async () => {
    const at = new Date("2027-03-14T06:59:59.123Z");
    const [p] = await db.insert(person)
      .values({ name: "O'Neil “Ace” 🎾", email: "values@example.com", channel: "email", ntrp: 3.5, utr: 4.25, createdAt: at })
      .returning();
    expect(p).toMatchObject({ name: "O'Neil “Ace” 🎾", ntrp: 3.5, utr: 4.25, createdAt: at, demo: false, phone: null });
    const [m] = await db.insert(membership).values({ teamId: seed.team.id, personId: p.id, ustaExpires: "2027-03-14" }).returning();
    expect(m).toMatchObject({ ustaExpires: "2027-03-14", active: true });
    const [d] = await db.insert(delivery).values({
      channel: "email", to: "values@example.com", body: "Hi", kind: "ask", status: "outbox", provider: "outbox",
      personId: p.id, teamId: seed.team.id, context: { type: "availability", matchIds: [seed.matches[0].id] },
    }).returning();
    expect(d.context).toEqual({ type: "availability", matchIds: [seed.matches[0].id] });
    expect(await db.select().from(person).where(eq(person.id, p.id))).toEqual([p]);
  });

  it("commits a transaction whole or not at all", async () => {
    const add = (label: string, fail: boolean) => db.transaction(async (tx) => {
      await tx.insert(person).values({ name: label, channel: "email" });
      if (fail) throw new Error("changed my mind");
    });
    await add("kept", false);
    await expect(add("undone", true)).rejects.toThrow("changed my mind");
    expect(await db.select().from(person).where(eq(person.name, "kept"))).toHaveLength(1);
    expect(await db.select().from(person).where(eq(person.name, "undone"))).toHaveLength(0);
  });

  it("recognizes a unique violation, so the loser of two first sign-ins gets the winner's person", async () => {
    const authUserId = randomUUID();
    const [winner, loser] = await db.insert(person)
      .values(["winner", "loser"].map((n) => ({ name: n, email: `${n}@example.com`, channel: "email" as const })))
      .returning();
    let losing: ReturnType<typeof linkAuthUser>;
    await db.transaction(async (tx) => {
      await tx.update(person).set({ authUserId }).where(eq(person.id, winner.id));
      losing = linkAuthUser(app, authUserId, loser.email);
      await someoneWaits();
    });
    expect((await losing!)?.id).toBe(winner.id);
  });

  it("recognizes the trigger that keeps an event with history", async () => {
    const m = seed.matches[7];
    await recordResponse(app, { matchId: m.id, personId: seed.players[0].id, response: "yes", source: "web" });
    expect(await deleteEvent(app, seed.team.id, m.id)).toEqual({ ok: false, error: EVENT_HAS_HISTORY });
  });

  it("lets one of two captains publish the same lineup, one query at a time in each transaction", async () => {
    const m = seed.matches[0];
    for (const p of seed.players.slice(0, 10)) await recordResponse(app, { matchId: m.id, personId: p.id, response: "yes", source: "captain" });
    const ctx = (await loadMatchContext(app, m.id))!;
    const slots = suggestLineup({
      format: ctx.format, teamLevel: ctx.team.level, matchDate: ymd(m.startsAt, ctx.team.timezone), candidates: ctx.candidates,
    });
    const publish = () => publishLineup(app, m.id, slots, { now: new Date("2027-01-01T12:00:00Z"), expectedRevision: 0 });
    const results = await Promise.all([publish(), publish()]);
    expect(results.map((r) => r.ok).sort()).toEqual([false, true]);
    expect(results.find((r) => !r.ok)).toMatchObject({ conflict: true });
    // pg warns when a transaction's connection gets a query before the last one finished.
    expect(warnings).toEqual([]);
  });

  it("tells captains once about players who drop out while other runs are sending", async () => {
    const published = await Promise.all([1, 2].map(async (i) => {
      const m = seed.matches[i];
      setClock(m.startsAt.getTime() - 14 * 86400_000);
      for (const p of seed.players) await recordResponse(app, { matchId: m.id, personId: p.id, response: "yes", source: "captain" });
      const ctx = (await loadMatchContext(app, m.id))!;
      const slots = suggestLineup({
        format: ctx.format, teamLevel: ctx.team.level, matchDate: ymd(m.startsAt, ctx.team.timezone), candidates: ctx.candidates,
      });
      expect(await publishLineup(app, m.id, slots, new Date())).toMatchObject({ ok: true });
      return { m, players: Object.values(slots).filter((id) => id !== undefined) };
    }));
    setClock(seed.matches[1].startsAt.getTime() - 7 * 86400_000);
    const alerts = () => db.select().from(delivery).where(eq(delivery.kind, "captain-alert"));
    const drop = ({ m, players }: (typeof published)[number], i: number) =>
      recordResponse(app, { matchId: m.id, personId: players[i], response: "no", source: "web" });
    await drop(published[0], 0);
    await drop(published[1], 0);
    wait(CAPTAIN_ALERT_WAIT_MS);

    expect((await Promise.all([1, 2, 3].map(() => sendDueSpotAlerts(app)))).map((r) => r.sent).sort()).toEqual([0, 0, 1]);
    expect(await alerts()).toHaveLength(1);

    // Dropouts from both matches race three runs. Each is in one message or still waiting.
    const [, ...rest] = published[0].players;
    await drop(published[0], 1);
    wait(CAPTAIN_ALERT_WAIT_MS);
    await Promise.all([
      ...rest.slice(1).map((_, i) => drop(published[0], i + 2)),
      ...published[1].players.slice(1).map((_, i) => drop(published[1], i + 1)),
      ...[1, 2, 3].map(() => sendDueSpotAlerts(app)),
    ]);
    wait(CAPTAIN_ALERT_WAIT_MS);
    await Promise.all([sendDueSpotAlerts(app), sendDueSpotAlerts(app)]);
    const said = (await alerts()).flatMap((d) => d.body.match(/can't make (?:S|D)\d/g) ?? []);
    expect(said).toHaveLength(published[0].players.length + published[1].players.length);
    expect(await db.select().from(spotAlert).where(isNotNull(spotAlert.dueAt))).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("lets a captain edit a player who is dropping out at that moment", async () => {
    const m = seed.matches[3];
    setClock(m.startsAt.getTime() - 7 * 86400_000);
    for (const p of seed.players) await recordResponse(app, { matchId: m.id, personId: p.id, response: "yes", source: "captain" });
    const ctx = (await loadMatchContext(app, m.id))!;
    const slots = suggestLineup({
      format: ctx.format, teamLevel: ctx.team.level, matchDate: ymd(m.startsAt, ctx.team.timezone), candidates: ctx.candidates,
    });
    expect(await publishLineup(app, m.id, slots, new Date())).toMatchObject({ ok: true });
    const personId = Object.values(slots)[0]!;
    // The edit has the team and waits for the player, whose answer has them.
    let edit: ReturnType<typeof saveMember>;
    await app.transaction(async (tx) => {
      await tx.select({ id: person.id }).from(person).where(eq(person.id, personId)).for("key share");
      edit = saveMember(app, seed.team.id, personId, { ntrp: 3, ratingType: "C", utr: null, hand: null, courtSide: null }, { prefers: "either", ustaExpires: null, onTennisLink: true, statusNote: null });
      await someoneWaits();
      await noteSpotChange(tx, m, personId);
    });
    expect(await edit!).toEqual({ message: "Profile saved." });
  });

  it("sends each scheduled broadcast once, to each player once, when runs overlap", async () => {
    const at = new Date("2027-01-02T14:00:00Z");
    const titles = ["Practice", "Dinner", "Shirts", "Carpool"];
    await db.insert(broadcast).values(titles.map((title) => ({
      teamId: seed.team.id, kind: "announcement" as const, title, channels: ["email" as const], status: "scheduled" as const, scheduledFor: at,
    })));
    const runs = await Promise.all([1, 2, 3].map(() => sendDueBroadcasts(app, at)));
    expect(runs.reduce((n, r) => n + r.sent, 0)).toBe(titles.length);
    const sent = await db.select().from(delivery).where(eq(delivery.kind, "broadcast"));
    const each = sent.map((d) => `${d.personId} ${d.subject}`);
    expect(new Set(sent.map((d) => d.subject)).size).toBe(titles.length);
    expect(new Set(each).size).toBe(each.length);
    expect(await db.select().from(broadcast).where(eq(broadcast.status, "sent"))).toHaveLength(titles.length);
    expect(warnings).toEqual([]);
  });

  it("sends each due schedule notice once when dispatch runs overlap", async () => {
    const m = seed.matches[4];
    const t0 = new Date(m.startsAt.getTime() - 5 * 86400_000);
    const activeCount = (
      await db
        .select({ id: membership.personId })
        .from(membership)
        .where(and(eq(membership.teamId, seed.team.id), eq(membership.active, true)))
    ).length;
    await sendAsks(app, seed.team.id, { matchIds: [m.id], now: new Date(t0.getTime() - 3600_000) });
    const { kind, stage, title, opponent, homeAway, notes, priceCents, priceNote, capacity, leader, startsAt, endsAt, status } = m;
    await updateEvent(
      app,
      seed.team.id,
      m.id,
      { kind, stage, title, opponent, homeAway, venue: "Postgres Club", notes, priceCents, priceNote, capacity, leader, startsAt, endsAt, status },
      { now: t0 },
    );
    const dueAt = new Date(t0.getTime() + SCHEDULE_NOTICE_QUIET_MS);
    const earlier = await deliveryIds();
    const runs = await Promise.all([1, 2, 3].map(() => sendDueScheduleNotices(app, dueAt)));
    expect(runs.map((r) => r.sent).sort()).toEqual([0, 0, 1]);
    expect(runs.every((r) => r.failed === 0)).toBe(true);
    const sent = (await db.select().from(delivery).where(eq(delivery.kind, "other"))).filter((d) => !earlier.has(d.id));
    expect(sent).toHaveLength(activeCount);
    expect(new Set(sent.map((d) => d.personId)).size).toBe(activeCount);
    expect(await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, m.id))).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("tells each player a waiting change once when lineup resends and dispatch overlap", async () => {
    const m = seed.matches[5];
    const t0 = new Date(m.startsAt.getTime() - 5 * 86400_000);
    for (const p of seed.players) await recordResponse(app, { matchId: m.id, personId: p.id, response: "yes", source: "web" });
    const ctx = (await loadMatchContext(app, m.id))!;
    const slots = suggestLineup({ format: ctx.format, teamLevel: 3, matchDate: ymd(m.startsAt, ctx.team.timezone), candidates: ctx.candidates });
    expect((await publishLineup(app, m.id, slots, t0)).ok).toBe(true);
    // As if the provider had refused every lineup message.
    const [published] = await db.select().from(lineup).where(eq(lineup.matchId, m.id));
    await db.update(lineupNotice).set({ status: "failed" }).where(eq(lineupNotice.lineupId, published.id));
    await db.update(lineupSlot).set({ notifiedVersion: null }).where(eq(lineupSlot.lineupId, published.id));
    const { kind, stage, title, opponent, homeAway, notes, priceCents, priceNote, capacity, leader, startsAt, endsAt, status } = m;
    await updateEvent(
      app,
      seed.team.id,
      m.id,
      { kind, stage, title, opponent, homeAway, venue: "Overlap Club", notes, priceCents, priceNote, capacity, leader, startsAt, endsAt, status },
      { now: t0 },
    );
    const dueAt = new Date(t0.getTime() + SCHEDULE_NOTICE_QUIET_MS);
    const earlier = await deliveryIds();
    await Promise.all([
      retryLineupNotices(app, seed.team.id, m.id, published.version, dueAt),
      sendDueScheduleNotices(app, dueAt),
      retryLineupNotices(app, seed.team.id, m.id, published.version, dueAt),
    ]);
    const told = (await db.select().from(delivery)).filter((d) => !earlier.has(d.id) && d.body.includes("Location is now Overlap Club")).map((d) => d.personId);
    expect(told.length).toBeGreaterThanOrEqual(seed.players.length);
    expect(new Set(told).size).toBe(told.length);
    expect(await db.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, m.id))).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("keeps a lineup resend from carrying a change while a dispatch is claiming it", async () => {
    const m = seed.matches[2];
    const t0 = new Date(m.startsAt.getTime() - 5 * 86400_000);
    for (const p of seed.players) await recordResponse(app, { matchId: m.id, personId: p.id, response: "yes", source: "web" });
    const ctx = (await loadMatchContext(app, m.id))!;
    const slots = suggestLineup({ format: ctx.format, teamLevel: 3, matchDate: ymd(m.startsAt, ctx.team.timezone), candidates: ctx.candidates });
    expect((await publishLineup(app, m.id, slots, t0)).ok).toBe(true);
    const [published] = await db.select().from(lineup).where(eq(lineup.matchId, m.id));
    await db.update(lineupNotice).set({ status: "failed" }).where(eq(lineupNotice.lineupId, published.id));
    await db.update(lineupSlot).set({ notifiedVersion: null }).where(eq(lineupSlot.lineupId, published.id));
    const { kind, stage, title, opponent, homeAway, notes, priceCents, priceNote, capacity, leader, startsAt, endsAt, status } = m;
    await updateEvent(
      app,
      seed.team.id,
      m.id,
      { kind, stage, title, opponent, homeAway, venue: "Claimed Club", notes, priceCents, priceNote, capacity, leader, startsAt, endsAt, status },
      { now: t0 },
    );
    const earlier = await deliveryIds();
    let resend: ReturnType<typeof retryLineupNotices> | undefined;
    // A dispatch's claim: it holds the match while it takes the notice.
    await db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from match where id = ${m.id} for update`);
      await tx.delete(scheduleNotice).where(eq(scheduleNotice.matchId, m.id));
      resend = retryLineupNotices(app, seed.team.id, m.id, published.version, t0);
      await someoneWaits();
    });
    await resend;
    const sent = (await db.select().from(delivery)).filter((d) => !earlier.has(d.id));
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.filter((d) => d.body.includes("Location is now"))).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("records a survey answer, which passes a Date to a raw SQL expression", async () => {
    const now = new Date("2027-01-02T03:04:05.678Z");
    const [player] = seed.players;
    const [b] = await db.insert(broadcast)
      .values({ teamId: seed.team.id, kind: "survey", title: "Shirts", body: "Which size?", channels: ["email"], options: ["M", "L"], status: "sent" })
      .returning();
    await db.insert(broadcastRecipient).values({ broadcastId: b.id, personId: player.id, channels: ["email"] });
    await db.insert(responseToken).values({
      tokenHash: hashToken("survey"), kind: "broadcast", personId: player.id, teamId: seed.team.id, broadcastId: b.id,
      expiresAt: new Date("2027-02-01T00:00:00Z"),
    });
    await answerBroadcast(app, "survey", "L", now);
    expect(await db.select().from(broadcastRecipient).where(eq(broadcastRecipient.broadcastId, b.id)))
      .toMatchObject([{ answer: "L", answeredAt: now, openedAt: now }]);
  });

  it("survives losing its connections, in use or idle", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const others = sql`select pg_terminate_backend(pid) from pg_stat_activity where datname = ${name} and pid <> pg_backend_pid()`;
    await expect(db.transaction(async (tx) => {
      await tx.execute(sql`select 1`);
      await onServer(`select pg_terminate_backend(pid) from pg_stat_activity where datname = '${name}'`);
      await vi.waitFor(() => expect(warn).toHaveBeenCalled());
      await tx.execute(sql`select 1`);
    })).rejects.toThrow();
    await vi.waitFor(() => expect(db.$client.totalCount).toBe(0));
    // Leave several connections idle, then have one of them close the rest.
    await Promise.all(Array.from({ length: 5 }, () => db.execute(sql`select pg_sleep(0.05)`)));
    await db.execute(others);
    await vi.waitFor(() => expect(db.$client.totalCount).toBe(1));
    expect(await db.select().from(person).where(eq(person.id, seed.captain.id))).toHaveLength(1);
  });

  it("leaves no prepared statement behind, which a transaction pooler couldn't use", async () => {
    const connections = await Promise.all(Array.from({ length: 5 }, () => db.$client.connect()));
    const left = await Promise.all(connections.map((c) => c.query("select name from pg_prepared_statements")));
    connections.forEach((c) => c.release());
    expect(left.flatMap((r) => r.rows)).toEqual([]);
  });
});
