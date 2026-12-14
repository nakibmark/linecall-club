import { and, asc, eq, inArray, isNotNull, lt, ne } from "drizzle-orm";
import type { DB } from "@/db";
import {
  availability,
  lineup,
  lineupSlot,
  match,
  membership,
  person,
  team,
  type Match,
  type Person,
  type Team,
} from "@/db/schema";
import { type Candidate, type Slots, slotKeys, validateLineup } from "./lineup";
import { getFormat } from "./usta";
import { issueToken, responseUrl, settingsOf } from "./availability";
import { appUrl, notifyPerson } from "./messaging/notify";
import { shortWhen, ymd } from "./time";
import type { PlayStyle } from "./play-style";

/** Matches each player has played (in a published lineup, not declined) before `before`. */
export async function matchesPlayed(db: DB, teamId: string, before: Date) {
  const rows = await db
    .select({ personId: lineupSlot.personId, matchId: match.id })
    .from(lineupSlot)
    .innerJoin(lineup, eq(lineup.id, lineupSlot.lineupId))
    .innerJoin(match, eq(match.id, lineup.matchId))
    .where(
      and(
        eq(match.teamId, teamId),
        lt(match.startsAt, before),
        ne(match.status, "cancelled"),
        isNotNull(lineup.publishedAt),
        ne(lineupSlot.confirmation, "declined"),
      ),
    );
  const counts = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!counts.has(r.personId)) counts.set(r.personId, new Set());
    counts.get(r.personId)!.add(r.matchId);
  }
  return new Map([...counts].map(([k, v]) => [k, v.size]));
}

export async function loadMatchContext(db: DB, matchId: string) {
  const [m] = await db.select().from(match).where(eq(match.id, matchId));
  if (!m) return null;
  const [t] = await db.select().from(team).where(eq(team.id, m.teamId));
  const roster = await db
    .select({ person, membership })
    .from(membership)
    .innerJoin(person, eq(person.id, membership.personId))
    .where(and(eq(membership.teamId, t.id), eq(membership.active, true)))
    .orderBy(asc(person.name));
  const answers = await db.select().from(availability).where(eq(availability.matchId, m.id));
  const answerBy = new Map(answers.map((a) => [a.personId, a]));
  const played = await matchesPlayed(db, t.id, m.startsAt);
  const candidates: (Candidate & PlayStyle & { note: string | null; answeredAt: Date | null; source: string | null })[] =
    roster.map(({ person: p, membership: ms }) => ({
      personId: p.id,
      name: p.name,
      ntrp: p.ntrp,
      ratingType: p.ratingType,
      prefers: ms.prefers,
      hand: p.hand,
      courtSide: p.courtSide,
      answer: answerBy.get(p.id)?.response ?? null,
      note: answerBy.get(p.id)?.note ?? null,
      answeredAt: answerBy.get(p.id)?.respondedAt ?? null,
      source: answerBy.get(p.id)?.source ?? null,
      matchesPlayed: played.get(p.id) ?? 0,
      ustaExpires: ms.ustaExpires,
      onTennisLink: ms.onTennisLink,
    }));
  const [l] = await db.select().from(lineup).where(eq(lineup.matchId, m.id));
  const slotRows = l ? await db.select().from(lineupSlot).where(eq(lineupSlot.lineupId, l.id)) : [];
  const slots: Slots = {};
  for (const s of slotRows) slots[`${s.line}-${s.position}`] = s.personId;
  return { match: m, team: t, format: getFormat(t.formatKey), candidates, lineup: l ?? null, slotRows, slots };
}

function parseSlotKey(key: string) {
  const [line, pos] = key.split("-");
  return { line, position: Number(pos) };
}

export const PUBLISHED_LINEUP_LOCKED =
  "This lineup has been sent to players, so it only changes when you publish the changes. Save a what-if draft to try ideas without sending anything.";

/**
 * Save the captain's working lineup without notifying anyone.
 *
 * Once a lineup is published it is locked: players have been told their
 * lines, and their links show the saved lineup, so the only way to change it
 * is publishLineup (which notifies whoever moved). Pass `publishing` from
 * there.
 *
 * Confirmation belongs to the player, not the line: "I'll play that day".
 * A player who moves to another line keeps their confirmation; the moved
 * slot is marked un-notified so publishing tells them their new line.
 */
export async function saveLineup(db: DB, matchId: string, slots: Slots, opts: { publishing?: boolean } = {}) {
  const ctx = await loadMatchContext(db, matchId);
  if (!ctx) throw new Error("Match not found");
  if (ctx.lineup?.publishedAt && !opts.publishing) throw new Error(PUBLISHED_LINEUP_LOCKED);
  const valid = new Set(slotKeys(ctx.format));
  const rosterIds = new Set(ctx.candidates.map((c) => c.personId));
  const existing = new Map(ctx.slotRows.map((s) => [`${s.line}-${s.position}`, s]));
  const before = new Map(ctx.slotRows.map((s) => [s.personId, s]));

  return db.transaction(async (tx) => {
    let l = ctx.lineup;
    if (!l) {
      [l] = await tx.insert(lineup).values({ matchId }).returning();
    } else {
      await tx.update(lineup).set({ updatedAt: new Date() }).where(eq(lineup.id, l.id));
    }
    const inserts: { key: string; personId: string }[] = [];
    for (const key of valid) {
      const pid = slots[key];
      const cur = existing.get(key);
      const wanted = pid && rosterIds.has(pid) ? pid : undefined;
      if (cur && cur.personId === wanted) continue;
      if (cur) await tx.delete(lineupSlot).where(eq(lineupSlot.id, cur.id));
      if (wanted) inserts.push({ key, personId: wanted });
    }
    for (const { key, personId } of inserts) {
      const prev = before.get(personId);
      await tx.insert(lineupSlot).values({
        lineupId: l.id,
        ...parseSlotKey(key),
        personId,
        // Keep a confirmation when someone moves lines; new players start pending.
        confirmation: prev?.confirmation === "confirmed" ? "confirmed" : "pending",
      });
    }
    return l;
  });
}

/**
 * Publish: bump the version and notify only players whose spot is new or
 * changed since they were last told, plus anyone taken off the lineup.
 * On the first publish, the rest of the team gets the lineup for information.
 */
export async function publishLineup(db: DB, matchId: string, slots: Slots, now = new Date()) {
  const before = await loadMatchContext(db, matchId);
  if (!before) throw new Error("Match not found");
  const issues = validateLineup({
    format: before.format,
    teamLevel: before.team.level,
    matchDate: ymd(before.match.startsAt, before.team.timezone),
    candidates: before.candidates,
    slots,
  });
  const errors = issues.filter((i) => i.level === "error");
  if (errors.length) return { ok: false as const, errors };

  const previouslyNotified = new Set(
    before.slotRows.filter((s) => s.notifiedVersion != null).map((s) => s.personId),
  );
  await saveLineup(db, matchId, slots, { publishing: true });
  const ctx = (await loadMatchContext(db, matchId))!;
  const firstPublish = !ctx.lineup!.publishedAt;
  const version = ctx.lineup!.version + 1;
  await db.update(lineup).set({ version, publishedAt: now, updatedAt: now }).where(eq(lineup.id, ctx.lineup!.id));

  const { match: m, team: t } = ctx;
  const people = new Map(
    (
      await db
        .select()
        .from(person)
        .where(inArray(person.id, ctx.candidates.map((c) => c.personId)))
    ).map((p) => [p.id, p]),
  );
  const nameOf = (id?: string) => (id ? people.get(id)?.name ?? "?" : "TBD");
  const s = settingsOf(t);
  const when = shortWhen(m.startsAt, t.timezone);
  const where = m.venue ? ` @ ${m.venue}` : m.homeAway === "home" ? " (home)" : " (away)";
  const fee = s.matchFee ? ` Match fee $${s.matchFee}.` : "";
  const summary = lineupSummary(ctx.format.lines.map((l) => l.key), ctx.slots, nameOf);

  let notified = 0;
  for (const row of ctx.slotRows) {
    const p = people.get(row.personId)!;
    const changed = row.notifiedVersion == null; // new or moved slots are re-inserted with null
    if (!changed) continue;
    const partnerId = row.line.startsWith("D") ? ctx.slots[`${row.line}-${row.position === 1 ? 2 : 1}`] : undefined;
    const partner = partnerId ? ` with ${nameOf(partnerId)}` : "";
    const token = await issueToken(db, {
      kind: "lineup",
      personId: p.id,
      teamId: t.id,
      matchId: m.id,
      expiresAt: new Date(m.startsAt.getTime() + 2 * 86400_000),
    });
    const url = responseUrl(token);
    if (row.confirmation === "confirmed") {
      // Moved after confirming: they're still playing, just on another line.
      await notifyPerson(db, p, {
        kind: "lineup",
        teamId: t.id,
        context: { type: "lineup", matchIds: [m.id] },
        sms: `Line Call Club (${t.name}): lineup change for ${when} vs ${m.opponent}. You're now playing ${row.line}${partner}${where}. You're still confirmed. Reply N if you can't make it, or tap ${url}`,
        subject: `Lineup change: you're now playing ${row.line}`,
        email: `Lineup change for ${when} vs ${m.opponent}: you're now playing ${row.line}${partner}${where}. You're still confirmed.\n\nCan't make it after all: ${url}?a=no\n\nFull lineup:\n${summary}\n`,
      });
      await db.update(lineupSlot).set({ notifiedVersion: version }).where(eq(lineupSlot.id, row.id));
      notified++;
      continue;
    }
    await notifyPerson(db, p, {
      kind: "lineup",
      teamId: t.id,
      context: { type: "lineup", matchIds: [m.id] },
      sms: `Line Call Club (${t.name}): you're playing ${row.line}${partner}, ${when} vs ${m.opponent}${where}.${fee} Reply Y to confirm or N if you can't make it, or tap ${url}`,
      subject: `You're playing ${row.line}: ${when} vs ${m.opponent}`,
      email: `You're playing ${row.line}${partner} on ${when} vs ${m.opponent}${where}.${fee}\n\nConfirm: ${url}?a=yes\nCan't make it: ${url}?a=no\n\nFull lineup:\n${summary}\n`,
    });
    await db.update(lineupSlot).set({ notifiedVersion: version, confirmation: "pending" }).where(eq(lineupSlot.id, row.id));
    notified++;
  }

  // Players who were told they're playing but no longer are.
  const nowIn = new Set(ctx.slotRows.map((r) => r.personId));
  for (const pid of previouslyNotified) {
    if (nowIn.has(pid)) continue;
    const p = people.get(pid);
    if (!p) continue;
    await notifyPerson(db, p, {
      kind: "lineup",
      teamId: t.id,
      sms: `Line Call Club (${t.name}): lineup change for ${when} vs ${m.opponent}. You're not in the lineup now. Thanks for being available!`,
      subject: `Lineup change: ${when} vs ${m.opponent}`,
      email: `The lineup for ${when} vs ${m.opponent} changed and you're no longer in it. Thanks for being available!\n\n${summary}\n`,
    });
    notified++;
  }

  if (firstPublish) {
    for (const c of ctx.candidates) {
      if (nowIn.has(c.personId)) continue;
      const p = people.get(c.personId)!;
      // Information only, so prefer email to save texts.
      await notifyPerson(db, { ...p, channel: p.email ? "email" : p.channel } as Person, {
        kind: "lineup",
        teamId: t.id,
        sms: `Line Call Club (${t.name}): lineup for ${when} vs ${m.opponent} is out. You're not playing this one${c.answer === "yes" || c.answer === "maybe" ? ", but you may be asked to sub" : ""}. ${appUrl()}`,
        subject: `Lineup: ${when} vs ${m.opponent}`,
        email: `The lineup for ${when} vs ${m.opponent}${where} is out. You're not playing this one${c.answer === "yes" || c.answer === "maybe" ? ", but you may be asked to sub" : ""}.\n\n${summary}\n`,
      });
    }
  }
  return { ok: true as const, version, notified, warnings: issues.filter((i) => i.level === "warning") };
}

export function lineupSummary(lines: string[], slots: Slots, nameOf: (id?: string) => string) {
  return lines
    .map((l) =>
      l.startsWith("S")
        ? `${l}: ${nameOf(slots[`${l}-1`])}`
        : `${l}: ${nameOf(slots[`${l}-1`])} / ${nameOf(slots[`${l}-2`])}`,
    )
    .join("\n");
}

/** Per-player playoff eligibility (NCT 2.3.7.1) for the roster page. */
export async function playoffTracker(db: DB, t: Team, now = new Date()) {
  const s = settingsOf(t);
  const played = await matchesPlayed(db, t.id, now);
  const all = (await db.select().from(match).where(eq(match.teamId, t.id))).filter(
    (m: Match) => m.status !== "cancelled" && m.kind === "match",
  );
  const upcoming = all.filter((m) => m.startsAt > now && m.status === "scheduled").length;
  const last = all.reduce<Date | null>((d, m) => (!d || m.startsAt > d ? m.startsAt : d), null);
  return {
    required: s.playoffMinMatches,
    played,
    upcoming,
    seasonEnd: last ? ymd(last, t.timezone) : null,
  };
}

export function matchLink(t: Team, m: Match) {
  return `/teams/${t.id}/lineup/${m.id}`;
}
