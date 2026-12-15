import { handleSchedule } from "@vercel/schedules";
import { getDb } from "@/db";
import { runScheduled } from "@/lib/availability";
import { sendDueBroadcasts } from "@/lib/broadcast";

/**
 * Scheduler: asks that are due, reminders to non-responders, captain alerts,
 * and scheduled team broadcasts. Every send is claimed first, so overlapping
 * or repeated runs are safe.
 */
async function run() {
  const db = await getDb();
  const result = await runScheduled(db);
  const broadcasts = await sendDueBroadcasts(db);
  return { ...result, broadcasts: broadcasts.sent };
}

const scheduled = handleSchedule(async (metadata) => {
  const result = await run();
  console.log(JSON.stringify({ schedule: metadata.name, executionId: metadata.executionId, ...result }));
});

/**
 * On Vercel, the `scheduler` schedule (vercel.json) invokes this every 15
 * minutes. The function's schedule/v1beta trigger makes it private: it has no
 * public URL and only Vercel's scheduler can reach it, so there is no secret.
 * `handleSchedule` only checks the dispatch headers, which anyone could forge,
 * so off Vercel, where nothing makes the route private, refuse it.
 */
export async function POST(req: Request) {
  if (process.env.VERCEL !== "1") return new Response("Not found", { status: 404 });
  return scheduled(req);
}

/** Self-hosted installs: call this from any cron with `Authorization: Bearer $CRON_SECRET`. */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  return Response.json(await run());
}
