import { and, asc, eq, inArray, isNotNull, lte, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { DB } from "@/db";
import { lineup, lineupSlot, match, membership, person, spotAlert, team, type Match, type Team } from "@/db/schema";
import { captainRole } from "./guards";
import { slotKeys } from "./lineup";
import { availableSubs, loadMatchContext, subsForLine, suggestedSubPath, type MatchContext } from "./match-context";
import { composeEmail, type EmailBlock, type EmailButton } from "./messaging/email";
import { appUrl, notifyAll } from "./messaging/notify";
import { shortWhen } from "./time";
import { getFormat } from "./usta";

/**
 * Telling captains that a player gave up, or got back, a place in a published
 * lineup. Players change their minds, so nothing goes out at once: the first
 * change starts a wait, and then each captain gets one message with where
 * every player ended up (ADR 0014).
 *
 * `spot_alert` holds what each captain was last told and whether there may be
 * news. Every write to it and every send first takes the team's lock, so a
 * change lands wholly in one message or wholly in the next.
 */

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** How long captains wait to hear about a change, counted from the first one they haven't heard about. */
export const CAPTAIN_ALERT_WAIT_MS = 10 * MINUTE;
/** The same for a match that starts within a day. It brings everything else forward with it. */
export const URGENT_CAPTAIN_ALERT_WAIT_MS = 2 * MINUTE;

/** Subs offered for one line. The lineup page has the rest. */
const SUBS_PER_LINE = 3;
/** Changes and subs named in a text before "+2 more". */
const CHANGES_PER_TEXT = 5;
const SUBS_PER_TEXT = 3;

type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];

/**
 * One writer or sender at a time per team, until the transaction ends. Its own
 * lock and not the team's row: a player's answer has locked their row by now,
 * and editing a member locks the team first and then the player.
 */
const lockAlerts = (tx: Tx, teamId: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`spot_alert:${teamId}`}, 0))`);

/**
 * Note that a player gave up or got back their place, for every captain, in
 * the transaction that changed it. Lock the match first, as every write about
 * a lineup does.
 */
export async function noteSpotChange(tx: Tx, m: Pick<Match, "id" | "teamId" | "startsAt">, personId: string, now = new Date()) {
  await lockAlerts(tx, m.teamId);
  const captains = await tx
    .select({ id: membership.personId })
    .from(membership)
    .where(and(eq(membership.teamId, m.teamId), eq(membership.active, true), inArray(membership.role, ["captain", "co-captain"])));
  if (!captains.length) return;
  const urgent = m.startsAt.getTime() - now.getTime() <= DAY;
  const dueAt = new Date(now.getTime() + (urgent ? URGENT_CAPTAIN_ALERT_WAIT_MS : CAPTAIN_ALERT_WAIT_MS));
  await tx
    .insert(spotAlert)
    .values(captains.map((c) => ({ teamId: m.teamId, matchId: m.id, personId, captainId: c.id, changedAt: now, dueAt })))
    .onConflictDoUpdate({
      target: [spotAlert.matchId, spotAlert.personId, spotAlert.captainId],
      // The wait runs from the first change, so later ones never push it back.
      set: { changedAt: sql`least(${spotAlert.changedAt}, excluded.changed_at)`, dueAt: sql`least(${spotAlert.dueAt}, excluded.due_at)` },
    });
}

const captain = alias(person, "captain");
const captainMembership = alias(membership, "captain_membership");

/** Changes a team's captains haven't heard about, with where each player and match stands now. */
async function waitingChanges(tx: Tx, teamId: string, now: Date) {
  const rows = await tx
    .select({
      id: spotAlert.id,
      toldOutVersion: spotAlert.toldOutVersion,
      changedAt: spotAlert.changedAt,
      dueAt: spotAlert.dueAt,
      captain,
      captainRole: captainMembership.role,
      captainActive: captainMembership.active,
      name: person.name,
      active: membership.active,
      match,
      version: lineup.version,
      line: lineupSlot.line,
      position: lineupSlot.position,
      confirmation: lineupSlot.confirmation,
    })
    .from(spotAlert)
    .innerJoin(match, eq(match.id, spotAlert.matchId))
    .innerJoin(membership, and(eq(membership.teamId, spotAlert.teamId), eq(membership.personId, spotAlert.personId)))
    .innerJoin(person, eq(person.id, spotAlert.personId))
    .innerJoin(captainMembership, and(eq(captainMembership.teamId, spotAlert.teamId), eq(captainMembership.personId, spotAlert.captainId)))
    .innerJoin(captain, eq(captain.id, spotAlert.captainId))
    .leftJoin(lineup, and(eq(lineup.matchId, match.id), isNotNull(lineup.publishedAt)))
    .leftJoin(lineupSlot, and(eq(lineupSlot.lineupId, lineup.id), eq(lineupSlot.personId, spotAlert.personId)))
    .where(and(eq(spotAlert.teamId, teamId), isNotNull(spotAlert.dueAt)))
    .orderBy(asc(match.startsAt), asc(match.id), asc(captain.name), asc(captain.id));
  // Nothing in the database stops a lineup from having a player twice, and claimAlerts may write each row only once.
  const once = rows.filter((r, i) => rows.findIndex((o) => o.id === r.id) === i);
  return once.flatMap((r) => (r.changedAt && r.dueAt ? [{
    ...r,
    changedAt: r.changedAt,
    dueAt: r.dueAt,
    /** Nobody needs to hear about a match that's off or under way, or a player who left, and only captains are told. */
    matters: r.match.status === "scheduled" && r.match.startsAt > now && r.active && r.captainActive && captainRole(r.captainRole),
  }] : []));
}
type Waiting = Awaited<ReturnType<typeof waitingChanges>>[number];

/** Where a player ended up, if that isn't what this captain was last told. */
export type SpotChange = { name: string; spot: string; line: string; now: "out" | "confirmed" | "pending" };

function newsIn(r: Waiting): SpotChange | null {
  // Without a place they were replaced, or taken out by a captain.
  if (!r.matters || !r.line || !r.confirmation) return null;
  const toldOut = r.toldOutVersion !== null && r.toldOutVersion === r.version;
  if ((r.confirmation === "declined") === toldOut) return null;
  return { name: r.name, spot: `${r.line}-${r.position}`, line: r.line, now: r.confirmation === "declined" ? "out" : r.confirmation };
}

export type MatchNews = { match: Match; changes: SpotChange[]; ctx: MatchContext | null };

/** Take what's due off the list and write the messages about it. The caller sends them once this has committed. */
async function claimAlerts(tx: Tx, teamId: string, now: Date) {
  await lockAlerts(tx, teamId);
  const [t] = await tx.select().from(team).where(eq(team.id, teamId));
  if (!t) return [];
  const byCaptain = [...Map.groupBy(await waitingChanges(tx, teamId, now), (r) => r.captain.id).values()];
  const due = byCaptain.filter((rows) => rows.some((r) => r.dueAt <= now));
  const claimed = due.flat();
  if (!claimed.length) return [];

  // Even what isn't worth a message comes off the list, so "due" always means there's something to do.
  // Each row is written once: a second time, Postgres would check its match again and wait for whoever has that locked.
  const toldNow = (r: Waiting) => (!r.matters ? r.toldOutVersion : r.confirmation === "declined" ? r.version : null);
  for (const [toldOutVersion, rows] of Map.groupBy(claimed, toldNow)) {
    await tx.update(spotAlert).set({ toldOutVersion, changedAt: null, dueAt: null }).where(inArray(spotAlert.id, rows.map((r) => r.id)));
  }

  // Subs are read here, so they are the ones available now and not when the player dropped out.
  const contexts = new Map<string, MatchContext | null>();
  for (const r of claimed) {
    if (newsIn(r)?.now === "out" && !contexts.has(r.match.id)) contexts.set(r.match.id, await loadMatchContext(tx, r.match.id));
  }
  const order = slotKeys(getFormat(t.formatKey));
  return due.flatMap((rows) => {
    const news = [...Map.groupBy(rows, (r) => r.match.id).values()].flatMap((group): MatchNews[] => {
      const changes = group.flatMap((r) => newsIn(r) ?? []).sort((a, b) => order.indexOf(a.spot) - order.indexOf(b.spot));
      return changes.length ? [{ match: group[0].match, changes, ctx: contexts.get(group[0].match.id) ?? null }] : [];
    });
    return news.length ? [{ captain: rows[0].captain, rows, msg: composeSpotAlert(t, news) }] : [];
  });
}

/**
 * Tell each captain, in one message, about every change they haven't heard
 * of, once the first of them has waited long enough. Safe to run early, twice
 * or at the same time as another run: what's sent depends only on the
 * database. Returns how many were told.
 */
export async function sendSpotAlerts(db: DB, teamId: string, now = new Date()) {
  const alerts = await db.transaction((tx) => claimAlerts(tx, teamId, now));
  const sent = await notifyAll(db, teamId, alerts.map(({ captain, msg }) => ({ person: captain, msg: { kind: "captain-alert", at: now, ...msg } })));
  const refused = alerts.filter((_, i) => !sent[i]);
  if (refused.length) await giveBack(db, teamId, refused.map((r) => r.rows), now);
  return alerts.length - refused.length;
}

/**
 * Put back what a captain wasn't told because every channel refused it, or
 * they have none. Each try waits as long again as the change already has, so a
 * dead address is tried less and less. A change noted meanwhile keeps its own,
 * sooner time.
 */
async function giveBack(db: DB, teamId: string, refused: Waiting[][], now: Date) {
  await db.transaction(async (tx) => {
    await lockAlerts(tx, teamId);
    for (const rows of refused) {
      const since = Math.min(...rows.map((r) => r.changedAt.getTime()));
      const retryAt = new Date(now.getTime() + Math.max(now.getTime() - since, URGENT_CAPTAIN_ALERT_WAIT_MS));
      for (const r of rows) {
        await tx
          .update(spotAlert)
          .set({
            toldOutVersion: r.toldOutVersion,
            changedAt: sql`least(${spotAlert.changedAt}, ${r.changedAt.toISOString()}::timestamptz)`,
            dueAt: sql`least(${spotAlert.dueAt}, ${retryAt.toISOString()}::timestamptz)`,
          })
          .where(eq(spotAlert.id, r.id));
      }
    }
  });
}

/**
 * Send whatever is due, for every team. In production the database asks for
 * this every minute that something is (docs/dispatch.md), and the
 * scheduler does it on every run. One team's trouble doesn't hold up the
 * others. Returns how many captains were told, and how many teams failed.
 */
export async function sendDueSpotAlerts(db: DB, now = new Date()) {
  const teams = await db.selectDistinct({ id: spotAlert.teamId }).from(spotAlert).where(lte(spotAlert.dueAt, now));
  const count = { sent: 0, failed: 0 };
  for (const { id } of teams) {
    try {
      count.sent += await sendSpotAlerts(db, id, now);
    } catch (error) {
      count.failed++;
      console.error("Couldn't send a team's lineup changes to its captains", id, error);
    }
  }
  return count;
}

const subName = (s: { name: string; answer: string | null }) => (s.answer === "maybe" ? `${s.name} (if needed)` : s.name);
const matchName = (t: Pick<Team, "timezone">, m: Match) => `${shortWhen(m.startsAt, t.timezone)} vs ${m.opponent}`;
/** Who could fill in, or null when no place opened up. */
const subsOf = ({ ctx, changes }: MatchNews) => (ctx && changes.some((c) => c.now === "out") ? availableSubs(ctx) : null);
const SUB_BUTTONS = "A sub's button opens the lineup with them in the spot, ready to review and publish.";

/** "Dana Lee can't make D2", with the match in the middle when nothing around it says which one. */
function sentence({ name, line, now }: SpotChange, on = "") {
  if (now === "out") return `${name} can't make ${line}${on}`;
  return `${name} can play ${line}${on} after all ${now === "confirmed" ? "and is confirmed again" : "but hasn't confirmed yet"}`;
}

function subText(x: MatchNews) {
  const subs = subsOf(x);
  if (!subs) return "";
  return subs.length ? `Available subs: ${subs.map(subName).join(", ")}.` : "No eligible unused players have said yes.";
}

/**
 * A few subs for each line with a place open. Each opens the lineup with that
 * change made but not saved. Partners who both dropped out share one set, for
 * the first of their places, because their buttons would read the same.
 */
function subButtons(t: Pick<Team, "id">, { match: m, ctx, changes }: MatchNews): EmailButton[] {
  const out = changes.filter((c) => c.now === "out");
  return !ctx ? [] : out.filter((c, i) => out.findIndex((o) => o.line === c.line) === i).flatMap((c) =>
    subsForLine(ctx, c.line).slice(0, SUBS_PER_LINE).map((s) => ({
      label: `Put ${s.name} at ${c.line}`,
      href: `${appUrl()}${suggestedSubPath(t.id, m.id, { spot: c.spot, sub: s.personId })}`,
    })));
}

export function composeSpotAlert(t: Pick<Team, "id" | "name" | "timezone">, news: MatchNews[]) {
  const lineupUrl = (m: Match) => `${appUrl()}/teams/${t.id}/lineup/${m.id}`;
  const [first] = news;
  const total = news.reduce((n, x) => n + x.changes.length, 0);

  if (total === 1) {
    const [change] = first.changes;
    const when = shortWhen(first.match.startsAt, t.timezone);
    const said = `${sentence(change, ` on ${matchName(t, first.match)}`)}.`;
    const buttons = subButtons(t, first);
    return {
      sms: [`Line Call Club: ${said}`, subText(first), lineupUrl(first.match)].filter(Boolean).join(" "),
      subject: change.now === "out" ? `${change.name} dropped out of ${change.line} (${when})` : `${change.name} can play ${change.line} after all (${when})`,
      ...composeEmail([
        said,
        subText(first),
        ...(buttons.length ? [SUB_BUTTONS, { buttons }] : []),
        { buttons: [{ label: "Open the lineup", href: lineupUrl(first.match), primary: true }] },
      ]),
    };
  }

  const several = news.length > 1;
  const offers = news.map((x) => subButtons(t, x));
  return {
    sms: textAbout(t, news, `${total} lineup changes`, several ? `${appUrl()}/teams/${t.id}` : lineupUrl(first.match)),
    subject: several ? `${total} lineup changes in ${news.length} matches for ${t.name}` : `${total} lineup changes: ${matchName(t, first.match)}`,
    ...composeEmail([
      `Here's what changed for ${t.name}.${offers.some((o) => o.length) ? ` ${SUB_BUTTONS}` : ""}`,
      ...news.flatMap((x, i): EmailBlock[] => [
        { heading: matchName(t, x.match), items: x.changes.map((c) => sentence(c)) },
        subText(x),
        ...(offers[i].length ? [{ buttons: offers[i] }] : []),
        // The soonest match is the one most captains will open.
        { buttons: [{ label: several ? `Open the lineup for ${shortWhen(x.match.startsAt, t.timezone)}` : "Open the lineup", href: lineupUrl(x.match), primary: i === 0 }] },
      ]),
    ]),
  };
}

/** One line per match and one link, however much changed. */
function textAbout(t: Pick<Team, "name" | "timezone">, news: MatchNews[], count: string, url: string) {
  const lines: string[] = [];
  let room = CHANGES_PER_TEXT;
  for (const x of news) {
    const said = x.changes.slice(0, room).map((c) => (c.now === "out" ? `${c.name} can't make ${c.line}` : `${c.name} can play ${c.line} after all`));
    room -= said.length;
    if (!said.length) break;
    const subs = subsOf(x)?.map(subName);
    const more = subs && subs.length > SUBS_PER_TEXT ? ` +${subs.length - SUBS_PER_TEXT} more` : "";
    lines.push(`${matchName(t, x.match)}: ${said.join(", ")}.${subs ? ` Subs: ${subs.slice(0, SUBS_PER_TEXT).join(", ") || "none yet"}${more}` : ""}`);
  }
  const left = news.reduce((n, x) => n + x.changes.length, 0) - CHANGES_PER_TEXT;
  if (left > 0) lines.push(`+${left} more`);
  return [`Line Call Club (${t.name}): ${count}`, ...lines, url].join("\n");
}
