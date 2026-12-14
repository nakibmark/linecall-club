/**
 * Delete all demo data: every demo team and demo person, plus (by cascade)
 * their matches, answers, lineups, results, broadcasts, messages, links and
 * sessions. Real teams and people are untouched. See docs/demo.md.
 *
 *   POSTGRES_URL=... npm run demo:wipe      # or DATABASE_URL=...
 *   npm run demo:wipe                       # local PGlite dev DB
 */
import * as schema from "../src/db/schema";
import { appDatabaseUrl } from "../src/db/url";
import { wipeDemoData } from "../src/lib/demo";
import type { DB } from "../src/db";

async function main() {
  let db: DB;
  let close = async () => {};
  const url = appDatabaseUrl();
  if (url) {
    const { default: postgres } = await import("postgres");
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const client = postgres(url, { max: 1, prepare: false });
    db = drizzle(client, { schema }) as unknown as DB;
    close = async () => void (await client.end());
  } else {
    const { createPgliteDb } = await import("../src/db/pglite");
    db = (await createPgliteDb(process.env.PGLITE_DIR ?? ".data/pglite")) as DB;
  }
  const r = await wipeDemoData(db);
  console.log(`Removed ${r.teams} demo team(s) and ${r.people} demo person(s).`);
  await close();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
