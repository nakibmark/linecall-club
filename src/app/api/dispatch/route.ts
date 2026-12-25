import { createHash, timingSafeEqual } from "node:crypto";
import { getDb } from "@/db";
import { sendDueBroadcasts } from "@/lib/broadcast";
import { sendDueScheduleNotices } from "@/lib/schedule";
import { sendDueSpotAlerts } from "@/lib/spot-alerts";

const digest = (s: string) => createHash("sha256").update(s).digest();

/** How many went out and how many failed. Null for both if it failed before getting to any of them. */
async function attempt(what: string, send: () => Promise<{ sent: number; failed: number }>) {
  try {
    return await send();
  } catch (error) {
    console.error(`Couldn't send the ${what} that are due`, error);
    return { sent: null, failed: null };
  }
}

/**
 * Sends whatever has to go out on time: captains' messages about lineup spots,
 * scheduled broadcasts, and batched schedule-change notices. A job in the
 * production database calls this every minute that something is due
 * (docs/dispatch.md). It takes no input, so a caller can't choose what is sent
 * or to whom, and calling it early or twice sends nothing.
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
  // Send schedule updates before scheduled broadcasts so an RSVP broadcast doesn't
  // run ahead of a due schedule edit for the same event.
  const scheduleNotices = await attempt("schedule updates", () => sendDueScheduleNotices(db));
  const broadcasts = await attempt("broadcasts", () => sendDueBroadcasts(db));
  const failed = { spotAlerts: spotAlerts.failed, broadcasts: broadcasts.failed, scheduleNotices: scheduleNotices.failed };
  // The database keeps the status and this answer, so a failure shows up there too.
  const ok = failed.spotAlerts === 0 && failed.broadcasts === 0 && failed.scheduleNotices === 0;
  return Response.json(
    { spotAlerts: spotAlerts.sent, broadcasts: broadcasts.sent, scheduleNotices: scheduleNotices.sent, failed },
    { status: ok ? 200 : 500, headers },
  );
}
