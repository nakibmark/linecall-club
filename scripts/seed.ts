/**
 * Load the Northern Connecticut 3.0 men's test team (Riverbend Aces).
 *   CAPTAIN_EMAIL=you@example.com CAPTAIN_NAME="Your Name" npm run seed
 * Sign in with CAPTAIN_EMAIL to manage the team.
 */
import { seedNct } from "../src/db/seed-data";
import type { DB } from "../src/db";

async function main() {
  let db: DB;
  let close = async () => {};
  if (process.env.DATABASE_URL) {
    const { createPostgresDb } = await import("../src/db/postgres");
    const pg = createPostgresDb(process.env.DATABASE_URL, { max: 1 });
    db = pg as unknown as DB;
    close = () => pg.$client.end();
  } else {
    const { createPgliteDb } = await import("../src/db/pglite");
    db = (await createPgliteDb(process.env.PGLITE_DIR ?? ".data/pglite")) as DB;
  }
  const { team, captain, players, matches } = await seedNct(db, {
    captainEmail: process.env.CAPTAIN_EMAIL,
    captainName: process.env.CAPTAIN_NAME,
    captainPhone: process.env.CAPTAIN_PHONE,
  });
  console.log(`Seeded ${team.name}: captain ${captain.email}, ${players.length} players, ${matches.length} matches.`);
  await close();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
