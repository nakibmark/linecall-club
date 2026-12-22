import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { getRoster, getTeam } from "@/lib/team-data";
import { isCaptainOf } from "@/lib/guards";
import { teamStats } from "@/lib/stats";
import { teamChampionshipEligibility } from "@/lib/eligibility";
import { rosterCsv, rosterFlags, rosterRow } from "@/lib/roster";
import { getFormat } from "@/lib/usta";
import { ymd } from "@/lib/time";

/** Roster and season stats as CSV, for the team's captains only. */
export async function GET(_req: Request, ctx: RouteContext<"/teams/[teamId]/roster/export">) {
  const { teamId } = await ctx.params;
  const user = await getCurrentUser();
  const db = await getDb();
  if (!user || !(await isCaptainOf(db, teamId, user.id))) return new Response("Not found", { status: 404 });
  const t = await getTeam(teamId);
  if (!t) return new Response("Not found", { status: 404 });
  const now = new Date();
  const [members, stats, champ] = await Promise.all([
    getRoster(teamId),
    teamStats(db, teamId, getFormat(t.formatKey)),
    teamChampionshipEligibility(db, t, now),
  ]);
  const today = ymd(now, t.timezone);
  const rows = members.map(({ person: p, membership: ms }) => {
    const eligibility = champ.players.get(p.id);
    const flags = rosterFlags(t, p, ms, {
      today,
      seasonEnd: champ.seasonEnd,
      played: eligibility?.districts.counts.qualifying ?? 0,
      required: eligibility?.districts.counts.required ?? champ.rules.districts.minMatches,
      upcoming: champ.upcomingByStage.local,
      eligibility,
    });
    return {
      ...rosterRow(p, ms, stats.players.get(p.id), flags, eligibility),
      phone: p.phone,
      email: p.email,
    };
  });
  const name = t.name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || "team";
  return new Response(rosterCsv(rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}-roster.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
