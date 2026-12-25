import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { TestProject } from "vitest/node";
import { createPgliteDb } from "../src/db/pglite";

declare module "vitest" {
  export interface ProvidedContext {
    pgliteTemplate: string;
  }
}

const CACHE = "node_modules/.cache/linecall-test-db";

/** Changes with anything that shapes the database: the migrations, and what runs them. */
function fingerprint() {
  const hash = createHash("sha256");
  const add = (file: string) => hash.update(file).update("\0").update(readFileSync(file)).update("\0");
  for (const entry of readdirSync("drizzle", { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name)).sort()) add(entry);
  add("src/db/pglite.ts");
  add("test/global-setup.ts");
  for (const name of ["@electric-sql/pglite", "drizzle-orm"]) add(`node_modules/${name}/package.json`);
  return hash.digest("hex").slice(0, 16);
}

/**
 * Starting PGlite from scratch runs initdb and every migration, which costs
 * over a second of CPU per database and several seconds when every worker does
 * it at once. Build one migrated database, let each test load a copy of it
 * (see test/db.ts), and keep it for later runs until a migration changes.
 */
export default async function setup(project: TestProject) {
  const file = path.resolve(CACHE, `${fingerprint()}.tar`);
  if (!existsSync(file)) {
    const db = await createPgliteDb("memory://");
    const dump = await db.$client.dumpDataDir("none");
    await db.$client.close();
    mkdirSync(CACHE, { recursive: true });
    // Another run may be reading or writing here too, so it only ever appears whole.
    const partial = `${file}.${process.pid}`;
    writeFileSync(partial, new Uint8Array(await dump.arrayBuffer()));
    renameSync(partial, file);
    // Each is 40 MB. One from today may belong to a run that's still going.
    for (const old of readdirSync(CACHE).map((name) => path.resolve(CACHE, name))) {
      if (old !== file && Date.now() - (statSync(old, { throwIfNoEntry: false })?.mtimeMs ?? Infinity) > 86400_000) rmSync(old, { force: true });
    }
  }
  project.provide("pgliteTemplate", file);
}
