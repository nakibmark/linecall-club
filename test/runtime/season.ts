import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { and, eq, gt } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { inject } from "vitest";
import * as schema from "@/db/schema";
import { broadcast, broadcastRecipient, delivery, lineup, lineupSlot, match, membership, person, session, type Theme } from "@/db/schema";
import { issueTokens } from "@/lib/availability";
import { createSubscription } from "@/lib/calendar/subscriptions";
import { createDemoTeam, demoPlayerLink } from "@/lib/demo";
import { loadMatchContext, subsForLine, suggestedSubPath } from "@/lib/match-context";
import { hashToken } from "@/lib/tokens";
import { startApp } from "./app-server";
import { startSupabaseStub } from "./supabase-stub";

const CAPTAIN = { id: "11111111-1111-4111-8111-111111111111", email: "captain@example.com" };
export const CAPTAIN_NAME = "Pat Captain";
export const DEMO_CAPTAIN_NAME = "Demo Captain";
export const TEAM_NAME = "Ace Angels";

/** The app serving a mid-season team that both a real captain and a demo captain run. `theme` is how they both see it. */
export async function serveSeason(mode: "start" | "dev", { ended = false, theme = "quiet" as Theme } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "linecall-runtime-"));
  const data = path.join(dir, "db");
  // A copy of the migrated database that test/global-setup.ts builds once per run.
  const client = new PGlite({ dataDir: data, loadDataDir: new Blob([readFileSync(inject("pgliteTemplate"))]) });
  const db = drizzle(client, { schema });
  const { team, captain, players, matches } = await createDemoTeam(db);
  if (ended) await db.update(match).set({ status: "cancelled" }).where(gt(match.startsAt, new Date()));
  if (theme !== "quiet") await db.update(person).set({ theme }).where(eq(person.id, captain.id));
  const [real] = await db.insert(person).values({ name: CAPTAIN_NAME, email: CAPTAIN.email, channel: "email", theme }).returning();
  await db.insert(membership).values({ teamId: team.id, personId: real.id, role: "captain" });
  await db.insert(session).values({
    tokenHash: hashToken("demo-session"), personId: captain.id, expiresAt: new Date(Date.now() + 86400_000),
  });
  // Signed in, but not on this team.
  const [outsider] = await db.insert(person).values({ name: "Other Captain", channel: "email", demo: true }).returning();
  await db.insert(session).values({
    tokenHash: hashToken("outsider-session"), personId: outsider.id, expiresAt: new Date(Date.now() + 86400_000),
  });
  await db.insert(delivery).values({
    channel: "email", to: "player@example.com", body: "Hello", kind: "ask", status: "outbox", provider: "outbox",
    personId: players[0].id, teamId: team.id, unsubscribeHash: hashToken("stop-email"),
  });
  const player = `/r/${await demoPlayerLink(db, team.id)}`;
  const calendar = await createSubscription(db, { captainId: real.id, teamId: team.id }, "team");
  const [{ matchId }] = await db.select({ matchId: lineup.matchId }).from(lineup).limit(1);
  // Links to the forms on a player's page: a place in the next lineup, a survey and an announcement.
  const expiresAt = new Date(Date.now() + 86400_000);
  const [spot] = await db.select({ personId: lineupSlot.personId, matchId: lineup.matchId }).from(lineupSlot)
    .innerJoin(lineup, eq(lineup.id, lineupSlot.lineupId)).where(and(eq(lineup.matchId, matches[3].id), eq(lineupSlot.confirmation, "pending"))).limit(1);
  // The button captains would get for a sub if that player dropped out.
  const ctx = (await loadMatchContext(db, spot.matchId))!;
  const { line, position } = ctx.slotRows.find((s) => s.personId === spot.personId)!;
  const [stepsIn] = subsForLine(ctx, line);
  const messages = await db.insert(broadcast).values([
    { teamId: team.id, kind: "survey" as const, title: "Practice night?", channels: [], options: ["Tuesday", "Wednesday"], status: "sent" as const, sentAt: new Date() },
    { teamId: team.id, kind: "announcement" as const, title: "Bring water", channels: [], status: "sent" as const, sentAt: new Date() },
  ]).returning();
  const reader = { personId: players[0].id, teamId: team.id };
  await db.insert(broadcastRecipient).values(messages.map((m) => ({ broadcastId: m.id, personId: reader.personId, channels: [] })));
  const [lineupLink, surveyLink, announcementLink] = (await issueTokens(db, [
    { kind: "lineup", ...spot, teamId: team.id, expiresAt },
    ...messages.map((m) => ({ kind: "broadcast" as const, ...reader, broadcastId: m.id, expiresAt })),
  ])).map((token) => `/r/${token}`);
  // PGlite allows one process at a time: hand the directory over to the app.
  await client.close();

  const home = `/teams/${team.id}`;
  const supabase = await startSupabaseStub(CAPTAIN);
  const app = await startApp(mode, {
    PGLITE_DIR: data,
    NEXT_PUBLIC_SUPABASE_URL: supabase.url,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "test",
    TRUSTED_LOGIN_EMAILS: CAPTAIN.email,
  });

  return {
    app,
    supabase,
    demoCookie: "cc_session=demo-session",
    outsiderCookie: "cc_session=outsider-session",
    playerName: players[0].name,
    lastMatch: matches[2],
    previousMatch: matches[1],
    laterMatch: matches[5],
    timezone: team.timezone,
    pages: {
      team: ["", "/availability", "/communications", "/lineup", `/lineup/${matchId}`, "/roster", "/schedule", "/settings"].map((p) => home + p),
      account: ["/", "/teams", "/preferences", "/teams/new"],
      open: ["/", player, "/unsubscribe/stop-email", "/demo/local-season", "/auth/confirm?token_hash=x&type=email", "/auth/old-link"],
    },
    sub: { name: stepsIn.name, line, link: suggestedSubPath(team.id, spot.matchId, { spot: `${line}-${position}`, sub: stepsIn.personId }) },
    links: { lineup: lineupLink, survey: surveyLink, announcement: announcementLink },
    files: { roster: `${home}/roster/export`, calendar: `/api/calendar/${calendar}.ics`, manifest: `${player}/manifest.webmanifest` },
    oldMatchLink: { from: `${home}/matches/${matchId}`, to: `${home}/lineup/${matchId}` },
    /** Reads to the end: Next.js streams its follow-up prerender after the page. */
    async open(url: string, cookie = "", headers: Record<string, string> = {}) {
      const res = await fetch(app.url + url, { headers: { ...headers, cookie } });
      return { status: res.status, body: await res.text() };
    },
    async stop() {
      await app.stop();
      await supabase.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
