import type { Metadata } from "next";
import { getEvents } from "@/lib/team-data";
import { teamPageTitle } from "@/lib/page-title";
import { openFromPrefetch } from "@/lib/tab-cache";
import { MatchLineup } from "./match-lineup";

// Hold the current tab until this one is ready; see "No flash of skeleton" in docs/design.md.
export const instant = false;

export async function generateMetadata({ params }: PageProps<"/teams/[teamId]/lineup/[matchId]">): Promise<Metadata> {
  const { teamId, matchId } = await params;
  return teamPageTitle(params, async () => {
    const m = (await getEvents(teamId)).find((e) => e.id === matchId);
    return m ? `Lineup vs ${m.opponent}` : null;
  });
}

export default async function LineupPage({ params, searchParams }: PageProps<"/teams/[teamId]/lineup/[matchId]">) {
  "use cache: private";
  openFromPrefetch();
  const { teamId, matchId } = await params;
  const { draft, spot, sub } = await searchParams;
  return <MatchLineup teamId={teamId} matchId={matchId} draftId={draft} suggested={{ spot, sub }} />;
}
