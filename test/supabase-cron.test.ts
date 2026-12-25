import { readFileSync } from "node:fs";
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "./db";
import type { DB } from "@/db";
import { broadcast, scheduleNotice, spotAlert } from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import { MAX_BROADCAST_ATTEMPTS } from "@/lib/broadcast";
import { MAX_SCHEDULE_NOTICE_ATTEMPTS } from "@/lib/schedule";

// The script that sets up the production database's own job. PGlite has none
// of Supabase's extensions, so these stand in for the few parts it uses, and
// the script and the job's SQL run as they are against the app's schema.
const STAND_INS = `
  create role anon nologin;
  create role authenticated nologin;
  create schema extensions;
  create schema cron;
  create table cron.job (jobname text primary key, schedule text not null, command text not null);
  create table cron.job_run_details (runid serial, end_time timestamptz);
  create function cron.schedule(text, text, text) returns void language sql as
    'insert into cron.job values ($1, $2, $3) on conflict (jobname) do update set schedule = $2, command = $3';
  create schema net;
  grant usage on schema net to public;
  create table net.http_request_queue (id serial, url text not null, headers jsonb not null, timeout_milliseconds int not null);
  create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 5000)
    returns bigint language sql as
    'insert into net.http_request_queue (url, headers, timeout_milliseconds) values ($1, $4, $5) returning id::bigint';
  create schema vault;
  create table vault.secrets (id uuid primary key default gen_random_uuid(), name text unique, description text, secret text not null);
  create view vault.decrypted_secrets as select id, name, secret as decrypted_secret from vault.secrets;
  create function vault.create_secret(text, text, text) returns uuid language sql as
    'insert into vault.secrets (secret, name, description) values ($1, $2, $3) returning id';
  create function vault.update_secret(uuid, text) returns void language sql as 'update vault.secrets set secret = $2 where id = $1';
`;
const file = readFileSync("scripts/supabase-cron.sql", "utf8");
const script = file.replace(/^create extension .*$/gm, "");

let db: Awaited<ReturnType<typeof createTestDb>>;
const rows = async <T>(query: string) => (await db.$client.query<T>(query)).rows;
const command = async (job: string) => (await rows<{ command: string }>(`select command from cron.job where jobname = '${job}'`))[0].command;
const requests = () => rows<{ url: string; headers: Record<string, string>; timeout_milliseconds: number }>("select url, headers, timeout_milliseconds from net.http_request_queue");

beforeEach(async () => {
  db = await createTestDb();
  await db.$client.exec(STAND_INS);
});

describe("scripts/supabase-cron.sql", () => {
  it("installs only the two extensions it needs", () => {
    expect(file.match(/^create extension .*$/gm)).toEqual([
      "create extension if not exists pg_cron with schema pg_catalog;",
      "create extension if not exists pg_net with schema extensions;",
    ]);
  });

  /** Sets the job up, and gives a way to run it that says how many times it has called the app. */
  async function theJob() {
    await db.$client.exec(script);
    const job = await command("dispatch-due");
    return async () => {
      await db.$client.exec(job);
      return (await requests()).length;
    };
  }

  it("calls the app only while a captain alert is due", async () => {
    const run = await theJob();
    expect(await run()).toBe(0);

    const seed = await seedNct(db as DB);
    const now = Date.now();
    const alert = { teamId: seed.team.id, matchId: seed.matches[0].id, personId: seed.players[0].id, captainId: seed.captain.id };
    await db.insert(spotAlert).values({ ...alert, changedAt: new Date(now), dueAt: new Date(now + 600_000) });
    expect(await run()).toBe(0);
    await db.update(spotAlert).set({ changedAt: new Date(now - 700_000), dueAt: new Date(now - 60_000) });
    expect(await run()).toBe(1);
    // Still due, so the next minute asks again.
    expect(await run()).toBe(2);
    await db.update(spotAlert).set({ changedAt: null, dueAt: null, toldOutVersion: 1 }).where(eq(spotAlert.teamId, seed.team.id));
    expect(await run()).toBe(2);
  });

  it("calls the app only while a scheduled broadcast is due", async () => {
    const run = await theJob();
    const seed = await seedNct(db as DB);
    const past = new Date(Date.now() - 60_000);
    const message = { teamId: seed.team.id, kind: "announcement" as const, title: "Bring water", channels: ["email" as const] };
    // A draft keeps the time it was going to go out at.
    await db.insert(broadcast).values([
      { ...message, status: "scheduled", scheduledFor: new Date(Date.now() + 600_000) },
      { ...message, status: "draft", scheduledFor: past },
      { ...message, status: "sending", scheduledFor: past },
      { ...message, status: "sent", scheduledFor: past },
    ]);
    expect(await run()).toBe(0);
    const [due] = await db.insert(broadcast).values({ ...message, status: "scheduled", scheduledFor: past }).returning();
    expect(await run()).toBe(1);

    // One call is enough for both kinds.
    const now = Date.now();
    await db.insert(spotAlert).values({
      teamId: seed.team.id, matchId: seed.matches[0].id, personId: seed.players[0].id, captainId: seed.captain.id,
      changedAt: new Date(now - 700_000), dueAt: new Date(now - 60_000),
    });
    expect(await run()).toBe(2);
    await db.delete(spotAlert);
    await db.update(broadcast).set({ status: "sent" }).where(eq(broadcast.id, due.id));
    expect(await run()).toBe(2);
  });

  it("waits between tries at a broadcast that fails, and stops asking after the app's last one", async () => {
    const run = await theJob();
    const seed = await seedNct(db as DB);
    const past = new Date(Date.now() - 60_000);
    const failed = (sendAttempts: number, retryAfter: Date) => db.update(broadcast).set({ sendAttempts, retryAfter });
    await db.insert(broadcast).values({ teamId: seed.team.id, kind: "announcement", title: "Bring water", channels: ["email"], status: "scheduled", scheduledFor: past });
    await failed(1, new Date(Date.now() + 60_000));
    expect(await run()).toBe(0);
    await failed(MAX_BROADCAST_ATTEMPTS - 1, past);
    expect(await run()).toBe(1);
    await failed(MAX_BROADCAST_ATTEMPTS, past);
    expect(await run()).toBe(1);
  });

  it("looks for due broadcasts with the index made for it", async () => {
    await db.$client.exec(script);
    const condition = (await command("dispatch-due")).match(/exists \((select from public\.broadcast .*)\)$/m)![1];
    // The table is empty here, so reading all of it would be cheaper.
    await db.$client.exec("set enable_seqscan = off");
    const plan = (await rows<{ "QUERY PLAN": string }>(`explain ${condition}`)).map((r) => r["QUERY PLAN"]).join("\n");
    expect(plan).toContain("broadcast_due");
    expect(plan).toMatch(/Index Cond: \(COALESCE\(retry_after, scheduled_for\) <= now\(\)\)/);
  });

  it("calls the app only while a schedule notice is due, respects backoff, and stops at the retry cap", async () => {
    const run = await theJob();
    const seed = await seedNct(db as DB);
    const m = seed.matches[0];
    const now = Date.now();
    const past = new Date(now - 60_000);
    const snapshot = {
      teamId: seed.team.id,
      matchId: m.id,
      startsAt: m.startsAt,
      endsAt: m.endsAt,
      venue: m.venue,
      homeAway: m.homeAway,
      kind: m.kind,
      title: m.title,
      opponent: m.opponent,
      status: m.status,
    };
    await db.insert(scheduleNotice).values({
      ...snapshot,
      firstChangedAt: new Date(now),
      lastChangedAt: new Date(now),
      dueAt: new Date(now + 240_000),
    });
    expect(await run()).toBe(0);
    await db.update(scheduleNotice).set({ firstChangedAt: new Date(now - 300_000), lastChangedAt: new Date(now - 300_000), dueAt: past });
    expect(await run()).toBe(1);
    await db.update(scheduleNotice).set({ sendAttempts: 1, retryAfter: new Date(now + 120_000) });
    expect(await run()).toBe(1);
    await db.update(scheduleNotice).set({ sendAttempts: MAX_SCHEDULE_NOTICE_ATTEMPTS - 1, retryAfter: past });
    expect(await run()).toBe(2);
    await db.update(scheduleNotice).set({ sendAttempts: MAX_SCHEDULE_NOTICE_ATTEMPTS, retryAfter: past });
    expect(await run()).toBe(2);
  });

  it("looks for due schedule notices with the partial expression index made for it", async () => {
    await db.$client.exec(script);
    const condition = (await command("dispatch-due")).match(/exists \((select from public\.schedule_notice .*)\)$/m)![1];
    await db.$client.exec("set enable_seqscan = off");
    const plan = (await rows<{ "QUERY PLAN": string }>(`explain ${condition}`)).map((r) => r["QUERY PLAN"]).join("\n");
    expect(plan).toContain("schedule_notice_due");
    expect(plan).toMatch(/Index Cond: \(COALESCE\(retry_after, due_at\) <= now\(\)\)/);
  });

  it("sends the secret it keeps in Vault, and never writes it into the job", async () => {
    await db.$client.exec(script);
    const [{ secret }] = await rows<{ secret: string }>("select secret from vault.secrets where name = 'dispatch_secret'");
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    const job = await command("dispatch-due");
    expect(job).not.toContain(secret);
    await db.$client.exec(job.replace(/where exists[^]*$/, ""));
    expect(await requests()).toEqual([
      { url: "https://linecall.club/api/dispatch", headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}` }, timeout_milliseconds: 30000 },
    ]);
  });

  it("can be run again without changing the secret or adding a job", async () => {
    await db.$client.exec(script);
    const before = await rows("select name, secret from vault.secrets order by name");
    await db.$client.exec(script);
    expect(await rows("select name, secret from vault.secrets order by name")).toEqual(before);
    expect(await rows("select jobname, schedule from cron.job order by jobname")).toEqual([
      { jobname: "cron-history-cleanup", schedule: "15 8 * * *" },
      { jobname: "dispatch-due", schedule: "* * * * *" },
    ]);
  });

  it("keeps a week of pg_cron's history", async () => {
    await db.$client.exec(script);
    await db.$client.exec("insert into cron.job_run_details (end_time) values (now() - interval '8 days'), (now() - interval '6 days'), (null)");
    await db.$client.exec(await command("cron-history-cleanup"));
    expect(await rows("select runid from cron.job_run_details")).toHaveLength(2);
  });

  it("gives the browser-facing roles nothing, and says so", async () => {
    const report = (await db.$client.exec(script)).at(-1)!.rows;
    const nothing = { cron: false, vault: false, net: false, spot_alert: false, broadcast: false, schedule_notice: false };
    expect(report).toEqual([{ role: "anon", ...nothing }, { role: "authenticated", ...nothing }]);
  });

  it.each([
    "drop table spot_alert",
    "drop table schedule_notice",
    "alter table broadcast drop column send_attempts",
    "alter table broadcast drop column retry_after",
  ])("stops before changing anything when the app hasn't been deployed: %s", async (missing) => {
    await db.execute(sql.raw(missing));
    await expect(db.$client.exec(script)).rejects.toThrow("Deploy the app first");
    expect(await rows("select * from cron.job")).toEqual([]);
  });
});
