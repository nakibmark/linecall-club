import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { getRoster, getTeam } from "@/lib/team-data";
import { isCaptainOf } from "@/lib/guards";
import { teamStats } from "@/lib/stats";
import { playoffTracker } from "@/lib/lineup-service";
import { rosterCsv, rosterFlags, rosterRow } from "@/lib/roster";
import { getFormat } from "@/lib/usta";

/** Roster and season stats as CSV, for the team's captains only. */
export async function GET(_req: Request, ctx: RouteContext<"/teams/[teamId]/roster/export">) {
  const { teamId } = await ctx.params;
  const user = await getCurrentUser();
  const db = await getDb();
  if (!user || !(await isCaptainOf(db, teamId, user.id))) return new Response("Not found", { status: 404 });
  const t = await getTeam(teamId);
  if (!t) return new Response("Not found", { status: 404 });
  const [members, stats, tracker] = await Promise.all([getRoster(teamId), teamStats(db, teamId, getFormat(t.formatKey)), playoffTracker(db, t)]);
  const today = new Date().toISOString().slice(0, 10);
  const rows = members.map(({ person: p, membership: ms }) => ({
    ...rosterRow(p, ms, stats.players.get(p.id), rosterFlags(t, p, ms, { today, seasonEnd: tracker.seasonEnd, played: tracker.played.get(p.id) ?? 0, required: tracker.required, upcoming: tracker.upcoming })),
    phone: p.phone,
    email: p.email,
  }));
  const name = t.name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || "team";
  return new Response(rosterCsv(rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}-roster.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
