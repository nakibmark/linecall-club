import "server-only";
import type { Metadata } from "next";
import { getDb } from "@/db";
import { getCurrentUser } from "./auth";
import { isCaptainOf } from "./guards";
import { getTeam } from "./team-data";

/**
 * "Roster · Ace Angels · Line Call Club", so tabs, history and screen readers
 * can tell pages apart. Metadata renders beside the page and its access
 * check, so a team's name is only given to that team's captains.
 */
export async function teamPageTitle(params: Promise<{ teamId: string }>, page: string | (() => Promise<string | null>)): Promise<Metadata> {
  const { teamId } = await params;
  const user = await getCurrentUser();
  if (!user || !(await isCaptainOf(await getDb(), teamId, user.id))) return {};
  const [t, name] = await Promise.all([getTeam(teamId), typeof page === "string" ? page : page()]);
  return { title: [name, t?.name, "Line Call Club"].filter(Boolean).join(" · ") };
}
