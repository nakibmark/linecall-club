import { getDb } from "@/db";
import { captainOf } from "@/lib/auth";
import { loadSeason } from "@/lib/season";
import { teamStats } from "@/lib/stats";
import { getRoster } from "@/lib/team-data";
import { teamChampionshipEligibility } from "@/lib/eligibility";
import { rosterCsv, rosterFlags, rosterRow } from "@/lib/roster";
import { ymd } from "@/lib/time";
import { getFormat } from "@/lib/usta";

/** Roster and season stats as CSV, for the team's captains only. */
export async function GET(_req: Request, ctx: RouteContext<"/teams/[teamId]/roster/export">) {
  const { teamId } = await ctx.params;
  const mine = await captainOf(teamId);
  if (!mine) return new Response("Not found", { status: 404 });
  const { team: t } = mine;
  const now = new Date();
  const [members, season] = await Promise.all([getRoster(t.id), loadSeason(await getDb(), t.id)]);
  const stats = teamStats(season, getFormat(t.formatKey));
  const champ = teamChampionshipEligibility(t, members, season, now);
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
