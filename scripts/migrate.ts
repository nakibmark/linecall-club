/** Apply migrations in ./drizzle to the configured database (see src/db/url.ts), or the local PGlite dev DB. */
import path from "node:path";
import { logMigrationNotice } from "../src/db/notices";
import { migrationDatabaseUrl } from "../src/db/url";

async function main() {
  const folder = path.join(process.cwd(), "drizzle");
  const url = migrationDatabaseUrl();
  if (url) {
    const { createPostgresDb } = await import("../src/db/postgres");
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    const db = createPostgresDb(url, { max: 1 });
    db.$client.on("connect", (client) => client.on("notice", (notice) => logMigrationNotice(notice)));
    await migrate(db, { migrationsFolder: folder });
    await db.$client.end();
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
