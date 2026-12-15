import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestProject } from "vitest/node";
import { createPgliteDb } from "../src/db/pglite";

declare module "vitest" {
  export interface ProvidedContext {
    pgliteTemplate: string;
  }
}

/**
 * Starting PGlite from scratch runs initdb, which costs about half a second of
 * CPU per database and several seconds when every worker does it at once.
 * Build one migrated database per run and let each test load a copy of it
 * (see test/db.ts).
 */
export default async function setup(project: TestProject) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "linecall-pglite-"));
  const file = path.join(dir, "template.tar");
  const db = await createPgliteDb("memory://");
  const dump = await db.$client.dumpDataDir("none");
  writeFileSync(file, new Uint8Array(await dump.arrayBuffer()));
  await db.$client.close();
  project.provide("pgliteTemplate", file);
  return () => rmSync(dir, { recursive: true, force: true });
}
