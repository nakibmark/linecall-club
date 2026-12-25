import { rememberTeam } from "@/lib/last-team";

/**
 * The team's frame calls this when it comes on screen (see RememberTeam). The
 * page's own request can't tell: Next.js also sends it to prefetch a link. The
 * server sets the cookie because Safari drops ones set by scripts after a week.
 */
export async function POST(_req: Request, ctx: RouteContext<"/teams/[teamId]/opened">) {
  const { teamId } = await ctx.params;
  return new Response(null, { status: (await rememberTeam(teamId)) ? 204 : 404, headers: { "Cache-Control": "private, no-store" } });
}
