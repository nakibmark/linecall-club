"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { resumingPlayerPage } from "./last-player-page";

/** On a team's pages: the app opens on this team next time. */
export function RememberTeam({ teamId }: { teamId: string }) {
  useEffect(() => {
    // Best effort: without it, the app opens on the team before this one.
    fetch(`/teams/${teamId}/opened`, { method: "POST", keepalive: true }).catch(() => {});
  }, [teamId]);
  return null;
}

/**
 * On the start page: go on to the captain's team. Not a redirect() from the
 * server, which would race ResumePlayerPage for where an installed app opens.
 */
export function OpenStartPath({ href }: { href: string }) {
  const router = useRouter();
  useEffect(() => {
    if (!resumingPlayerPage()) router.replace(href);
  }, [router, href]);
  return <p className="muted" role="status">Loading…</p>;
}
