import { expect, it } from "vitest";
import { logMigrationNotice } from "@/db/notices";
import { createTestDb } from "./db";

it("shows what Postgres says about our migrations, not Drizzle's own setup", async () => {
  const { $client } = await createTestDb();
  const raw: unknown[] = [];
  const shown: string[] = [];
  const run = (sql: string) =>
    $client.exec(sql, {
      onNotice: (notice) => {
        raw.push(notice);
        logMigrationNotice(notice, (line) => shown.push(line));
      },
    });

  // What drizzle-orm's migrator runs first, on a database that is already set up.
  await run('CREATE SCHEMA IF NOT EXISTS "drizzle"');
  await run('CREATE TABLE IF NOT EXISTS "drizzle"."__drizzle_migrations" (id SERIAL PRIMARY KEY)');
  expect(raw).toHaveLength(2);
  expect(shown).toEqual([]);

  await run('CREATE TABLE IF NOT EXISTS "team" (id int)');
  await run('DROP TABLE IF EXISTS "nope"');
  expect(shown).toEqual([
    'NOTICE: relation "team" already exists, skipping',
    'NOTICE: table "nope" does not exist, skipping',
  ]);
});
