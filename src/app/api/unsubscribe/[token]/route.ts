import { getDb } from "@/db";
import { setEmailStopped } from "@/lib/messaging/email-opt-out";

const headers = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer" };

/** 303, so the browser follows with a GET. */
const toPage = (token: string) => new Response(null, { status: 303, headers: { ...headers, Location: `/unsubscribe/${encodeURIComponent(token)}` } });

/**
 * Stops or restarts email to the address a link was sent to. Mail apps post
 * here from their own unsubscribe button (RFC 8058) and need a plain 200. The
 * /unsubscribe page posts the same way with a `choice`. A route rather than a
 * Server Action, so a link keeps working however old the email is.
 */
export async function POST(req: Request, ctx: RouteContext<"/api/unsubscribe/[token]">) {
  const { token } = await ctx.params;
  const choice = (await req.formData().catch(() => null))?.get("choice");
  const found = await setEmailStopped(await getDb(), token, choice !== "start");
  if (choice) return toPage(token);
  return new Response(null, { status: found ? 200 : 404, headers });
}

/** Someone opened the mail app's link in a browser. Opening it never changes anything. */
export async function GET(_req: Request, ctx: RouteContext<"/api/unsubscribe/[token]">) {
  return toPage((await ctx.params).token);
}
