import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, afterEach, beforeEach, inject } from "vitest";
import * as schema from "@/db/schema";

let template: Blob | undefined;
// Every database this file has open, and which of them are free for the next test.
const open = new Set<PGlite>();
const free: PGlite[] = [];
// Databases handed out inside a test (or its beforeEach) are emptied after that
// test; ones made in beforeAll keep their rows until the end of the file.
const perTest = new Set<PGlite>();
let inTest = false;

/** What the migrations made. Set from the first database, before a test can change it. */
let migrated: { schema: string; empty: string } | undefined;

/**
 * Everything a test could have changed about the database other than its rows.
 * Objects made by the migrations or a test have an oid from 16384 up.
 */
const SCHEMA = `select md5(concat(
  (select string_agg(concat_ws(':', oid, relname, relrowsecurity, relacl), ',' order by oid) from pg_class where oid >= 16384),
  (select string_agg(concat_ws(':', attrelid, attname, atttypid, attnotnull, atthasdef, attisdropped), ',' order by attrelid, attnum) from pg_attribute where attrelid >= 16384),
  (select string_agg(concat_ws(':', oid, tgenabled), ',' order by oid) from pg_trigger),
  (select string_agg(concat_ws(':', oid, conname), ',' order by oid) from pg_constraint where oid >= 16384),
  (select string_agg(concat_ws(':', oid, proname, proacl), ',' order by oid) from pg_proc where oid >= 16384),
  (select string_agg(concat_ws(':', oid, nspname, nspacl), ',' order by oid) from pg_namespace),
  (select string_agg(concat_ws(':', oid, rolname), ',' order by oid) from pg_roles)
)) as schema`;
const schemaOf = async (client: PGlite) => (await client.query<{ schema: string }>(SCHEMA)).rows[0].schema;

/**
 * An empty in-memory database with every migration applied. Each call is
 * isolated. The first is copied from the template test/global-setup.ts builds
 * once per run. Later tests in the file get the same one with its rows removed:
 * starting PGlite costs more CPU than most tests do.
 */
export async function createTestDb() {
  let client = free.pop();
  if (!client) {
    template ??= new Blob([readFileSync(inject("pgliteTemplate"))]);
    client = new PGlite({ dataDir: "memory://", loadDataDir: template });
    open.add(client);
    // Finish starting now: some tests stub browser globals right after this.
    await client.waitReady;
    if (!migrated) {
      const { rows } = await client.query<{ tables: string }>("select string_agg(format('%I.%I', schemaname, tablename), ', ') as tables from pg_tables where schemaname = 'public'");
      migrated = { schema: await schemaOf(client), empty: `truncate ${rows[0].tables} restart identity cascade` };
    }
  }
  if (inTest) perTest.add(client);
  return drizzle(client, { schema });
}

/** Makes a database ready for the next test, or closes it if this one changed more than rows. */
async function recycle(client: PGlite) {
  if (client.closed) return void open.delete(client);
  if (migrated && (await schemaOf(client)) === migrated.schema) {
    await client.exec(migrated.empty);
    free.push(client);
  } else {
    open.delete(client);
    await client.close();
  }
}

beforeEach(() => {
  inTest = true;
});
afterEach(async () => {
  inTest = false;
  const used = [...perTest];
  perTest.clear();
  await Promise.all(used.map(recycle));
});
afterAll(async () => {
  await Promise.all([...open].map((c) => (c.closed ? undefined : c.close())));
});
