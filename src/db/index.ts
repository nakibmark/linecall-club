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

const g = globalThis as unknown as { __courtcallDb?: Promise<{ db: DB; openTogether?: () => void }> };

/**
 * Every DB read is request-time data: `io()` tells Next.js (Cache Components)
 * not to prerender past this point, which also makes `new Date()` safe after it.
 *
 * `manyQueries` is for pages that send several queries at once: it opens the
 * connections for them now. Everything else opens only what it uses.
 */
export async function getDb({ manyQueries = false } = {}): Promise<DB> {
  await io();
  g.__courtcallDb ??= connect();
  const { db, openTogether } = await g.__courtcallDb;
  if (manyQueries) openTogether?.();
  return db;
}

async function connect(): Promise<{ db: DB; openTogether?: () => void }> {
  const url = appDatabaseUrl();
  if (url) {
    const { createPostgresDb, openTogether } = await import("./postgres");
    const db = createPostgresDb(url, { max: 5 });
    // Vercel suspends an idle instance, and pg's idle timers with it. This keeps
    // the instance up until they have closed its connections (10 seconds), so
    // the next request doesn't start on one the pooler has since dropped.
    attachDatabasePool(db.$client);
    return { db: db as unknown as DB, openTogether: () => openTogether(db.$client) };
  }
  if (process.env.VERCEL) {
    throw new Error("No database configured. Set POSTGRES_URL (Supabase) or DATABASE_URL for this environment.");
  }
  const { createPgliteDb } = await import("./pglite");
  return { db: await createPgliteDb(process.env.PGLITE_DIR ?? ".data/pglite") };
}
