import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, afterEach, beforeEach, inject } from "vitest";
import * as schema from "@/db/schema";

type Lease = { client: PGlite; end(): void };

let template: Blob | undefined;
// Databases made inside a test (or its beforeEach) are handed back after that
// test; ones made in beforeAll after the file.
const perTest = new Set<Lease>();
const perFile = new Set<Lease>();
let inTest = false;
// Emptied databases for the next test, each with the schema it started with.
const idle: PGlite[] = [];
const schemas = new WeakMap<PGlite, string>();

/**
 * An empty in-memory database with every migration applied. Each call is
 * isolated. Loading a copy of the template that test/global-setup.ts builds
 * takes 60ms, and several times that with every worker at it, so a database an
 * earlier test in the file is done with is emptied and used again, in 10ms.
 */
export async function createTestDb() {
  const client = idle.pop() ?? (await load());
  let over = false;
  // What a test left running must not write to the next test's database.
  const leased = new Proxy(client, {
    get(target, key) {
      if (over && key !== "closed") throw new Error("This test's database is gone: the test is over.");
      const value: unknown = over || Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  (inTest ? perTest : perFile).add({ client, end: () => (over = true) });
  return drizzle(leased, { schema });
}

async function load() {
  template ??= new Blob([readFileSync(inject("pgliteTemplate"))]);
  const client = new PGlite({ dataDir: "memory://", loadDataDir: template });
  // Finish starting now: some tests stub browser globals right after this.
  await client.waitReady;
  schemas.set(client, await readSchema(client));
  return client;
}

/** Everything a test could define or alter, as one hash. Objects of our own start at oid 16384. */
async function readSchema(client: PGlite) {
  const all = (catalog: string, where = "true") => `(select string_agg(t::text, ',' order by t::text) from ${catalog} t where ${where})`;
  const { rows } = await client.query<{ hash: string }>(`select md5(concat_ws('|',
    (select string_agg(concat_ws(' ', oid, relname, relnamespace, relkind, relowner, relacl, relrowsecurity, reloptions), ',' order by oid) from pg_class where oid >= 16384),
    ${all("pg_attribute", "attrelid >= 16384")}, ${all("pg_attrdef")}, ${all("pg_index", "indexrelid >= 16384")},
    ${all("pg_constraint", "oid >= 16384")}, ${all("pg_trigger")}, ${all("pg_rewrite", "oid >= 16384")}, ${all("pg_policy")},
    ${all("pg_proc", "oid >= 16384")}, ${all("pg_type", "oid >= 16384")}, ${all("pg_enum")},
    ${all("pg_namespace")}, ${all("pg_extension")}, ${all("pg_authid")}, ${all("pg_db_role_setting")})) as hash`);
  return rows[0].hash;
}

/** Empties a database for the next test, or closes it if that can't make it as good as new. */
async function handBack({ client, end }: Lease) {
  end();
  if (client.closed) return;
  try {
    if ((await readSchema(client)) !== schemas.get(client)) return await client.close();
    // Not `delete`: that leaves gaps for new rows to fill, so they'd come back in another order.
    const { rows } = await client.query<{ name: string }>(
      "select format('%I', relname) as name from pg_class where relkind = 'r' and relnamespace = 'public'::regnamespace and pg_relation_size(oid) > 0");
    if (rows.length) await client.exec(`truncate ${rows.map((r) => r.name).join(", ")} restart identity cascade`);
    // Settings, prepared statements and temporary tables.
    await client.exec("discard all");
    idle.push(client);
  } catch {
    // A transaction left open, for one.
    await client.close();
  }
}

async function handBackAll(leases: Set<Lease>) {
  const done = [...leases];
  leases.clear();
  await Promise.all(done.map(handBack));
}

beforeEach(() => {
  inTest = true;
});
afterEach(async () => {
  inTest = false;
  await handBackAll(perTest);
});
// Each PGlite holds tens of MB of WASM memory, so none outlives its file.
afterAll(async () => {
  await handBackAll(perFile);
  await Promise.all(idle.splice(0).map((client) => client.close()));
});
