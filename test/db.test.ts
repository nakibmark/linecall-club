import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { person } from "@/db/schema";
import { createTestDb } from "./db";

/** createTestDb() gives later tests in a file the same database. These run in order, and each leaves something behind for the next. */
describe("a database from createTestDb()", { shuffle: false }, () => {
  const names = async (db: Awaited<ReturnType<typeof createTestDb>>) => (await db.select({ name: person.name }).from(person)).map((p) => p.name);
  let first: unknown;

  it("starts empty", async () => {
    const db = await createTestDb();
    first = db.$client;
    expect(await names(db)).toEqual([]);
    await db.insert(person).values({ name: "Left behind" });
  });

  it("is used again without the rows of the test before", async () => {
    const db = await createTestDb();
    expect(db.$client).toBe(first);
    expect(await names(db)).toEqual([]);
  });

  it("is separate from another one in the same test", async () => {
    const [a, b] = [await createTestDb(), await createTestDb()];
    await a.insert(person).values({ name: "Only in a" });
    expect(await names(b)).toEqual([]);
  });

  it.each([
    ["a trigger", "create function refuse() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$; create trigger refuse before insert on person for each row execute function refuse()"],
    ["a renamed table", "alter table person rename to away"],
    ["a dropped column", "alter table person drop column name cascade"],
    ["a dropped constraint", "alter table membership drop constraint membership_person_id_person_id_fk"],
    ["a granted role", "create role visitor; grant select on person to visitor"],
  ])("isn't used again after %s", async (_, change) => {
    const db = await createTestDb();
    first = db.$client;
    await db.$client.exec(change);
  });

  it("has the migrated schema after all of those", async () => {
    const db = await createTestDb();
    expect(db.$client).not.toBe(first);
    await db.insert(person).values({ name: "Fine" });
    expect(await names(db)).toEqual(["Fine"]);
    const { rows } = await db.execute(sql`select 1 from pg_roles where rolname = 'visitor' union all select 1 from pg_trigger where tgname = 'refuse'`);
    expect(rows).toEqual([]);
  });
});
