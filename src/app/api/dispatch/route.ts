import { createHash, timingSafeEqual } from "node:crypto";
import { getDb } from "@/db";
import { sendDueBroadcasts } from "@/lib/broadcast";
import { sendDueSpotAlerts } from "@/lib/spot-alerts";

const digest = (s: string) => createHash("sha256").update(s).digest();

/** How many went out, or null if it failed. What wasn't sent stays due. */
async function attempt(what: string, send: () => Promise<number>) {
  try {
    return await send();
  } catch (error) {
    console.error(`Couldn't send the ${what} that are due`, error);
    return null;
  }
}

/**
 * Sends whatever has to go out on time: captains' messages about lineup spots,
 * and scheduled broadcasts. A job in the production database calls this every
 * minute that something is due (docs/dispatch.md). It takes no input, so a
 * caller can't choose what is sent or to whom, and calling it early or twice
 * sends nothing.
 *
 * The job's secret is its own, not CRON_SECRET: Postgres keeps it in Vault and
 * writes it to a request queue, and there it should open only this.
 */
export async function POST(req: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  const secret = process.env.DISPATCH_SECRET;
  // Digests have one length, which timingSafeEqual needs, and say nothing about the secret's.
  if (!secret || !timingSafeEqual(digest(req.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`))) {
    return new Response("Unauthorized", { status: 401, headers });
  }
  const db = await getDb();
  const spotAlerts = await attempt("captain alerts", () => sendDueSpotAlerts(db));
  const broadcasts = await attempt("broadcasts", async () => (await sendDueBroadcasts(db)).sent);
  // The database keeps the status, so a failure shows up there too.
  return Response.json({ spotAlerts, broadcasts }, { status: spotAlerts === null || broadcasts === null ? 500 : 200, headers });
}
