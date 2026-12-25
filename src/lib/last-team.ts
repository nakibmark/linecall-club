import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { z } from "zod";
import { getDb } from "@/db";
import { getCurrentUser, LAST_TEAM_COOKIE } from "./auth";
import { isCaptainOf } from "./guards";
import { getTeam } from "./team-data";

/** Browsers cap a cookie's life at 400 days. Opening a team starts it again. */
const MAX_AGE = 400 * 86400;

/**
 * The team this browser had open last, if the signed-in person still captains
 * it. The cookie is only a preference, so what it names is checked every time.
 */
export const getLastTeam = cache(async () => {
  const user = await getCurrentUser();
  if (!user) return null;
  const id = z.uuid().safeParse((await cookies()).get(LAST_TEAM_COOKIE)?.value);
  if (!id.success || !(await isCaptainOf(await getDb(), id.data, user.id))) return null;
  return getTeam(id.data);
});

/** Where a signed-in person starts: their last team, or the list of teams. */
export async function startPath() {
  const last = await getLastTeam();
  return last ? `/teams/${last.id}` : "/teams";
}

/** Notes the team as the last one opened. False if the signed-in person doesn't captain it. */
export async function rememberTeam(teamId: string) {
  const user = await getCurrentUser();
  const id = z.uuid().safeParse(teamId);
  if (!user || !id.success || !(await isCaptainOf(await getDb(), id.data, user.id))) return false;
  (await cookies()).set(LAST_TEAM_COOKIE, id.data, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: MAX_AGE,
  });
  return true;
}
