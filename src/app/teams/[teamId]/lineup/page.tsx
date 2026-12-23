import type { Metadata } from "next";
import { io } from "next/cache";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getEvents, getTeam } from "@/lib/team-data";
import { EmptyState, PageHeader } from "@/components/kit";
import { captainOrRedirect } from "@/lib/auth";
import { teamPageTitle } from "@/lib/page-title";

// Hold the current tab until this one is ready; see "No flash of skeleton" in docs/design.md.
export const instant = false;

export function generateMetadata({ params }: PageProps<"/teams/[teamId]/lineup">): Promise<Metadata> {
  return teamPageTitle(params, "Lineups");
}

/** Lineup Builder opens on the next match (or the most recent one). */
export default async function LineupIndex({ params }: PageProps<"/teams/[teamId]/lineup">) {
  await io();
  const { teamId } = await params;
  // Each page checks access itself: with Partial Prerendering the layout and
  // the page render in parallel, so the layout's check alone doesn't stop the
  // page's data from streaming.
  await captainOrRedirect(teamId);
  const [t, events] = await Promise.all([getTeam(teamId), getEvents(teamId)]);
  if (!t) notFound();
  const matches = events.filter((e) => e.kind === "match" && e.status !== "cancelled");
  const now = new Date();
  const target = matches.find((m) => m.startsAt > now) ?? matches[matches.length - 1];
  if (target) redirect(`/teams/${teamId}/lineup/${target.id}`);
  return (
    <div className="space-y-6">
      <PageHeader title="Lineups" />
      <EmptyState title="No matches yet" action={<Link href={`/teams/${teamId}/schedule?add=match#add-event`} className="btn-primary">Add a match</Link>}>
        Add your league matches to start building lineups
      </EmptyState>
    </div>
  );
}
