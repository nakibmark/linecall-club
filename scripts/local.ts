import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, renameSync } from "node:fs";
import { createPgliteDb } from "../src/db/pglite";
import { seedNct } from "../src/db/seed-data";
import { localEnv } from "./local-env";

async function main() {
  const env = localEnv(process.env);
  const dir = env.PGLITE_DIR!;
  if (!existsSync(dir)) {
    // Publish only a fully migrated, seeded database. Never reopen a live
    // PGlite directory from a second process just to check for seed rows.
    mkdirSync(".data", { recursive: true });
    const staging = mkdtempSync(".data/season-");
    const db = await createPgliteDb(staging);
    try {
      await seedNct(db);
    } finally {
      await db.$client.close();
    }
    renameSync(staging, dir);
  }

  console.log(`Local season · ${env.APP_URL} · captain@example.com · Outbox only`);
  const url = new URL(env.APP_URL!);
  const server = spawn(process.execPath, [
    require.resolve("next/dist/bin/next"), "dev", "--hostname", url.hostname, "--port", url.port,
  ], { env, stdio: "inherit" });
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => server.kill(signal));
  }
  server.on("exit", code => { process.exitCode = code ?? 1; });
}

void main();
