import "server-only";
import type { Metadata } from "next";
import { captainOf } from "./auth";

/**
 * "Roster · Ace Angels · Line Call Club", so tabs, history and screen readers
 * can tell pages apart. Metadata renders beside the page and its access
 * check, so a team's name is only given to that team's captains.
 */
export async function teamPageTitle(params: Promise<{ teamId: string }>, page: string | (() => Promise<string | null>)): Promise<Metadata> {
  const { teamId } = await params;
  const mine = await captainOf(teamId);
  if (!mine) return {};
  const name = typeof page === "string" ? page : await page();
  return { title: [name, mine.team.name, "Line Call Club"].filter(Boolean).join(" · ") };
}
