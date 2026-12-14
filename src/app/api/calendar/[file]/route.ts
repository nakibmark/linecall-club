import { z } from "zod";
import { getDb } from "@/db";
import { calendarFeed } from "@/lib/calendar/feed";

const filename = z.string().regex(/^[A-Za-z0-9_-]{22}\.ics$/);

export async function GET(_request: Request, ctx: RouteContext<"/api/calendar/[file]">) {
  const file = filename.safeParse((await ctx.params).file);
  const body = file.success ? await calendarFeed(await getDb(), file.data.slice(0, -4)) : null;
  const headers = {
    "Cache-Control": "private, no-store",
    "X-Robots-Tag": "noindex, nofollow",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  };
  if (!body) return new Response("Not found", { status: 404, headers });
  return new Response(body, {
    headers: { ...headers, "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": 'inline; filename="schedule.ics"' },
  });
}
