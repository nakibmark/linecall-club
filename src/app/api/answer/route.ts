import { z } from "zod";
import { getDb } from "@/db";
import { RESPONSES } from "@/db/schema";
import { AnswerRefusedError, answerFromLink } from "@/lib/availability";

const body = z.object({
  token: z.string().min(1).max(100),
  matchId: z.uuid(),
  response: z.enum(RESPONSES),
});

/**
 * An availability answer from a player's one-tap page. A route rather than a
 * Server Action because players leave the page open for days while they check
 * a calendar: action IDs change with each deploy, and this URL doesn't. Keep
 * accepting the current request and reply shapes for pages already open.
 *
 * 200 saved, 400 or 409 with `error` when trying again won't help. Anything
 * else means the page should keep the answer and try again.
 */
export async function POST(req: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  const input = body.safeParse(await req.json().catch(() => null));
  if (!input.success) return Response.json({ error: "That answer didn't come through. Reload the page and try again." }, { status: 400, headers });
  try {
    await answerFromLink(await getDb(), input.data);
  } catch (e) {
    if (e instanceof AnswerRefusedError) return Response.json({ error: e.message }, { status: 409, headers });
    throw e;
  }
  return Response.json({ ok: true }, { headers });
}
