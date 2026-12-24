import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getEvents, getTeam } from "@/lib/team-data";
import { EmptyState, PageHeader } from "@/components/kit";
import { captainOrRedirect } from "@/lib/auth";
import { teamPageTitle } from "@/lib/page-title";
import { openFromPrefetch } from "@/lib/tab-cache";
import { MatchLineup } from "./[matchId]/match-lineup";

// Hold the current tab until this one is ready; see "No flash of skeleton" in docs/design.md.
export const instant = false;

export function generateMetadata({ params }: PageProps<"/teams/[teamId]/lineup">): Promise<Metadata> {
  return teamPageTitle(params, async () => {
    const m = await matchToOpen((await params).teamId);
    return m ? `Lineup vs ${m.opponent}` : "Lineups";
  });
}

/** The next match, or the most recent one once the season is over. */
async function matchToOpen(teamId: string) {
  const matches = (await getEvents(teamId)).filter((e) => e.kind === "match" && e.status !== "cancelled");
  const now = new Date();
  return matches.find((m) => m.startsAt > now) ?? matches[matches.length - 1];
}

/**
 * Shows that match right here. Sending people on to its own page would leave
 * the tab blank for a moment, with only the redirect prefetched.
 */
export default async function LineupIndex({ params }: PageProps<"/teams/[teamId]/lineup">) {
  "use cache: private";
  openFromPrefetch();
  const { teamId } = await params;
  // Each page checks access itself: with Partial Prerendering the layout and
  // the page render in parallel, so the layout's check alone doesn't stop the
  // page's data from streaming.
  await captainOrRedirect(teamId);
  const [t, m] = await Promise.all([getTeam(teamId), matchToOpen(teamId)]);
  if (!t) notFound();
  if (m) return <MatchLineup teamId={teamId} matchId={m.id} />;
  return (
    <div className="space-y-6">
      <PageHeader title="Lineups" />
      <EmptyState title="No matches yet" action={<Link href={`/teams/${teamId}/schedule?add=match#add-event`} className="btn-primary">Add a match</Link>}>
        Add your league matches to start building lineups
      </EmptyState>
    </div>
  );
}
