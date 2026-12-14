import { redirect } from "next/navigation";

/** Old match links (in messages already sent) now open the Lineup Builder. */
export default async function OldMatchPage({ params }: PageProps<"/teams/[teamId]/matches/[matchId]">) {
  const { teamId, matchId } = await params;
  redirect(`/teams/${teamId}/lineup/${matchId}`);
}
