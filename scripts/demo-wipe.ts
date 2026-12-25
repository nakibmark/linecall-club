/**
 * Delete all demo data: every demo team and demo person, plus (by cascade)
 * their matches, answers, lineups, results, broadcasts, messages, links and
 * sessions. Real teams and people are untouched. See docs/demo.md.
 *
 *   POSTGRES_URL=... npm run demo:wipe      # or DATABASE_URL=...
 *   npm run demo:wipe                       # local PGlite dev DB
 */
import { appDatabaseUrl } from "../src/db/url";
import { wipeDemoData } from "../src/lib/demo";
import type { DB } from "../src/db";

async function main() {
  let db: DB;
  let close = async () => {};
  const url = appDatabaseUrl();
  if (url) {
    const { createPostgresDb } = await import("../src/db/postgres");
    const pg = createPostgresDb(url, { max: 1 });
    db = pg as unknown as DB;
    close = () => pg.$client.end();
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
