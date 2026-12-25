import "server-only";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import { attachDatabasePool } from "@vercel/functions";
import { io } from "next/cache";
import type * as schema from "./schema";
import { appDatabaseUrl } from "./url";

/**
 * Database access.
 *
 * - POSTGRES_URL (Supabase, production) or DATABASE_URL (Neon, previews) set:
 *   real Postgres via pg (./postgres.ts). See ./url.ts for which one wins.
 * - Otherwise: embedded PGlite stored in ./.data/pglite, migrated on first use,
 *   so `npm run dev` works with nothing else installed.
 *
 * Both drivers expose the same Drizzle query API, so we type them as one.
 */
export type DB = PgliteDatabase<typeof schema>;

const g = globalThis as unknown as { __courtcallDb?: Promise<DB> };

/**
 * Every DB read is request-time data: `io()` tells Next.js (Cache Components)
 * not to prerender past this point, which also makes `new Date()` safe after it.
 */
export async function getDb(): Promise<DB> {
  await io();
  if (!g.__courtcallDb) g.__courtcallDb = connect();
  return g.__courtcallDb;
}

async function connect(): Promise<DB> {
  const url = appDatabaseUrl();
  if (url) {
    const { createPostgresDb } = await import("./postgres");
    const db = createPostgresDb(url, { max: 5 });
    // Vercel suspends an idle instance, and pg's idle timers with it. This keeps
    // the instance up until they have closed its connections (10 seconds), so
    // the next request doesn't start on one the pooler has since dropped.
    attachDatabasePool(db.$client);
    return db as unknown as DB;
  }
  if (process.env.VERCEL) {
    throw new Error("No database configured. Set POSTGRES_URL (Supabase) or DATABASE_URL for this environment.");
  }
  const { createPgliteDb } = await import("./pglite");
  return createPgliteDb(process.env.PGLITE_DIR ?? ".data/pglite");
}
