import { z } from "zod";
import { getDb } from "@/db";
import { RESPONSES } from "@/db/schema";
import { AnswerRefusedError, SpotAtStakeError, answerFromLink } from "@/lib/availability";

const body = z.object({
  token: z.string().min(1).max(100),
  matchId: z.uuid(),
  response: z.enum(RESPONSES),
  /** Sent by pages that explain what a No costs before giving up a lineup spot. Older pages don't. */
  askBeforeDropout: z.boolean().optional(),
  /** A retry must not give up a different assignment after a captain moves the player. */
  giveUpLine: z.string().min(1).max(64).optional(),
});

/**
 * An availability answer from a player's one-tap page. A route rather than a
 * Server Action because players leave the page open for days while they check
 * a calendar: action IDs change with each deploy, and this URL doesn't. Keep
 * accepting the current request and reply shapes for pages already open.
 *
 * 200 saved, 400 or 409 with `error` when trying again won't help. Anything
 * else means the page should keep the answer and try again.
 *
 * Either reply also has `spot`, the player's own place in the published
 * lineup, when they have (or gave up) one. A 409 with a "playing" spot means
 * a No needs the player's OK first.
 */
export async function POST(req: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  const input = body.safeParse(await req.json().catch(() => null));
  if (!input.success) return Response.json({ error: "That answer didn't come through. Reload the page and try again." }, { status: 400, headers });
  try {
    const { spot } = await answerFromLink(await getDb(), input.data);
    return Response.json({ ok: true, ...(spot && { spot }) }, { headers });
  } catch (e) {
    if (e instanceof SpotAtStakeError) {
      return Response.json({ error: e.message, spot: { state: "playing", line: e.line } }, { status: 409, headers });
    }
    if (e instanceof AnswerRefusedError) return Response.json({ error: e.message }, { status: 409, headers });
    throw e;
  }
}
