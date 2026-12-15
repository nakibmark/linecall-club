import { getDb } from "@/db";
import { runScheduled } from "@/lib/availability";
import { sendDueBroadcasts } from "@/lib/broadcast";

/**
 * Scheduler, run every 15 minutes by the `scheduler` Vercel Schedule
 * (vercel.json): asks that are due, reminders to non-responders, captain
 * alerts, and scheduled team broadcasts. Protected by CRON_SECRET (Vercel
 * sends it as a Bearer token automatically).
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const db = await getDb();
  const result = await runScheduled(db);
  const broadcasts = await sendDueBroadcasts(db);
  return Response.json({ ...result, broadcasts: broadcasts.sent });
}
