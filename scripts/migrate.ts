/** Apply migrations in ./drizzle to the configured database (see src/db/url.ts), or the local PGlite dev DB. */
import path from "node:path";
import { logMigrationNotice } from "../src/db/notices";
import { migrationDatabaseUrl } from "../src/db/url";

async function main() {
  const folder = path.join(process.cwd(), "drizzle");
  const url = migrationDatabaseUrl();
  if (url) {
    const { default: postgres } = await import("postgres");
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const { migrate } = await import("drizzle-orm/postgres-js/migrator");
    // prepare: false because Supabase's transaction pooler can't hold prepared statements.
    const client = postgres(url, { max: 1, prepare: false, onnotice: (notice) => logMigrationNotice(notice) });
    await migrate(drizzle(client), { migrationsFolder: folder });
    await client.end();
  } else if (process.env.VERCEL) {
    throw new Error("No database configured. Set POSTGRES_URL (Supabase) or DATABASE_URL for this environment, then redeploy.");
  } else {
    const { createPgliteDb } = await import("../src/db/pglite");
    await createPgliteDb(process.env.PGLITE_DIR ?? ".data/pglite");
  }
  console.log("Migrations applied.");
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
