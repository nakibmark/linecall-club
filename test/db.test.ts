import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createTestDb } from "./db";
import { team } from "@/db/schema";

// Tests in a file share databases, one after the other. These run in order:
// each checks that nothing of the one before it is left.
type TestDb = Awaited<ReturnType<typeof createTestDb>>;
const addTeam = (db: TestDb, name: string) => db.insert(team).values({ name, gender: "women", level: 35 });
const names = async (db: TestDb) => (await db.select({ name: team.name }).from(team)).map((t) => t.name);
const setting = async (db: TestDb) => (await db.execute<{ enable_seqscan: string }>(sql`show enable_seqscan`)).rows[0].enable_seqscan;

let before: TestDb;

describe("createTestDb", () => {
  it("gives each call a database of its own", async () => {
    const [one, two] = [await createTestDb(), await createTestDb()];
    await addTeam(one, "Aces");
    expect(await names(one)).toEqual(["Aces"]);
    expect(await names(two)).toEqual([]);
    await one.execute(sql`set enable_seqscan = off`);
    await two.execute(sql`set enable_seqscan = off`);
    before = one;
  });

  it("starts without the last test's rows and settings, and ends that test's access", async () => {
    const [one, two] = [await createTestDb(), await createTestDb()];
    for (const db of [one, two]) {
      expect(await names(db)).toEqual([]);
      expect(await setting(db)).toBe("on");
    }
    await expect((async () => addTeam(before, "Late"))()).rejects.toThrow();
    expect([...(await names(one)), ...(await names(two))]).toEqual([]);
  });

  it.each([
    "create table extra (id int)",
    "alter table team add column extra int",
    "alter table team alter column name drop not null",
    "alter table team disable trigger all",
    "create function extra() returns int language sql as 'select 1'",
    "create role extra",
    "create schema extra",
    "drop table spot_alert",
    "begin",
  ])("starts over after a test that ran: %s", async (change) => {
    const db = await createTestDb();
    const { rows } = await db.execute<{ changed: boolean }>(sql`select
      to_regclass('extra') is not null or to_regclass('spot_alert') is null or to_regproc('extra') is not null
      or exists (select from pg_attribute where attrelid = 'team'::regclass and (attname = 'extra' or (attname = 'name' and not attnotnull)))
      or exists (select from pg_trigger where tgenabled = 'D') or exists (select from pg_roles where rolname = 'extra')
      or exists (select from pg_namespace where nspname = 'extra') as changed`);
    expect(rows[0].changed).toBe(false);
    await db.$client.exec(change);
  });

  it("is itself again after the last of those", async () => {
    const db = await createTestDb();
    await db.transaction((tx) => tx.insert(team).values({ name: "Aces", gender: "women", level: 35 }));
    expect(await names(db)).toEqual(["Aces"]);
  });
});
