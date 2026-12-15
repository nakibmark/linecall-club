import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, afterEach, beforeEach, inject } from "vitest";
import * as schema from "@/db/schema";

let template: Blob | undefined;
// Databases made inside a test (or its beforeEach) close after that test;
// ones made in beforeAll close after the file.
const perTest = new Set<PGlite>();
const perFile = new Set<PGlite>();
let inTest = false;

/**
 * A fresh in-memory database with every migration applied, copied from the
 * template test/global-setup.ts builds once per run. Each call is isolated.
 */
export async function createTestDb() {
  template ??= new Blob([readFileSync(inject("pgliteTemplate"))]);
  const client = new PGlite({ dataDir: "memory://", loadDataDir: template });
  (inTest ? perTest : perFile).add(client);
  // Finish starting now: some tests stub browser globals right after this.
  await client.waitReady;
  return drizzle(client, { schema });
}

async function closeAll(clients: Set<PGlite>) {
  await Promise.all([...clients].map((c) => (c.closed ? undefined : c.close())));
  clients.clear();
}

// Each PGlite holds tens of MB of WASM memory; leaving them open makes
// workers slow down under GC pressure as a file runs.
beforeEach(() => {
  inTest = true;
});
afterEach(async () => {
  inTest = false;
  await closeAll(perTest);
});
afterAll(() => closeAll(perFile));
