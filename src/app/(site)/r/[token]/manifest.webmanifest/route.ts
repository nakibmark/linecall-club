import { PLAYER_PATH } from "@/lib/player-link";

/**
 * Added to a phone's Home Screen from a player's page, the app has to open
 * that page again. The site's own manifest starts at the captains' sign-in.
 */
export async function GET(_req: Request, ctx: RouteContext<"/r/[token]/manifest.webmanifest">) {
  const start = `/r/${(await ctx.params).token}`;
  if (!PLAYER_PATH.test(start)) return new Response("Not found", { status: 404 });
  return Response.json(
    {
      name: "Line Call Club",
      short_name: "Line Call",
      // Its own identity, so it never replaces a captain's installed app.
      id: start,
      start_url: start,
      scope: "/",
      display: "standalone",
      background_color: "#ffffff",
      theme_color: "#ffffff",
      icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }],
    },
    { headers: { "Content-Type": "application/manifest+json", "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" } },
  );
}
