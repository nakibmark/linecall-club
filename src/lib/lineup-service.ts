import { and, asc, eq, inArray } from "drizzle-orm";
import type { DB } from "@/db";
import { readAll } from "@/db/read-all";
import {
  availability,
  lineResult,
  lineup,
  lineupDraft,
  lineupSlot,
  lineupNotice,
  match,
  membership,
  person,
  team,
  type Match,
  type Team,
} from "@/db/schema";
import { type Candidate, type Slots, lineupOpenings, publishAudience, slotKeys, validateLineup } from "./lineup";
import { countQualifyingMatches, loadMatchAppearances, resolveChampionshipRules, stageRuleFor } from "./eligibility";
import { getFormat } from "./usta";
import { issueTokens, responseUrl, settingsOf } from "./availability";
import { NotOnTeamError } from "./guards";
import { claimable } from "./messaging/claim";
import { appUrl, notifyAll, type Notice } from "./messaging/notify";
import { hashToken } from "./tokens";
import { channelsFor, deliveryMode } from "./messaging/channels";
import type { Outcome } from "./messaging/outcomes";
import { shortWhen, ymd } from "./time";
import type { PlayStyle } from "./play-style";

/** Matches each player has played (in a published lineup, not declined, excluding defaults given) before `before`. */
export async function matchesPlayed(db: DB, teamId: string, before: Date) {
  const { byPerson } = await loadMatchAppearances(db, teamId, { before });
  const counts = new Map<string, number>();
  for (const [personId, apps] of byPerson) {
    const ids = new Set(apps.filter((a) => a.outcome !== "default_given").map((a) => a.matchId));
    if (ids.size) counts.set(personId, ids.size);
  }
  return counts;
}

export async function loadMatchContext(db: DB, matchId: string) {
  const [m] = await db.select().from(match).where(eq(match.id, matchId));
  if (!m) return null;
  const [[t], roster, answers, { byPerson }, [l]] = await readAll(db, [
    () => db.select().from(team).where(eq(team.id, m.teamId)),
    () => db
      .select({ person, membership })
      .from(membership)
      .innerJoin(person, eq(person.id, membership.personId))
      .where(and(eq(membership.teamId, m.teamId), eq(membership.active, true)))
      .orderBy(asc(person.name)),
    () => db.select().from(availability).where(eq(availability.matchId, m.id)),
    () => loadMatchAppearances(db, m.teamId, { before: m.startsAt, excludeMatchId: m.id }),
    () => db.select().from(lineup).where(eq(lineup.matchId, m.id)),
  ]);
  const rules = resolveChampionshipRules(t);
  const answerBy = new Map(answers.map((a) => [a.personId, a]));
  const stageRule = m.stage !== "local" ? stageRuleFor(rules, m.stage) : null;
  const candidates: (Candidate & PlayStyle & { reachable: boolean; utr: number | null; note: string | null; answeredAt: Date | null; source: string | null })[] =
    roster.map(({ person: p, membership: ms }) => {
      const apps = byPerson.get(p.id) ?? [];
      const playedIds = new Set(apps.filter((a) => a.outcome !== "default_given").map((a) => a.matchId));
      const stageCounts = stageRule ? countQualifyingMatches(apps, p.ratingType, stageRule) : null;
      return {
        personId: p.id,
        name: p.name,
        reachable: channelsFor(p, deliveryMode(p.demo || t.demo)).length > 0,
        ntrp: p.ntrp,
        ratingType: p.ratingType,
        utr: p.utr,
        prefers: ms.prefers,
        hand: p.hand,
        courtSide: p.courtSide,
        answer: answerBy.get(p.id)?.response ?? null,
        note: answerBy.get(p.id)?.note ?? null,
        answeredAt: answerBy.get(p.id)?.respondedAt ?? null,
        source: answerBy.get(p.id)?.source ?? null,
        matchesPlayed: playedIds.size,
        ustaExpires: ms.ustaExpires,
        onTennisLink: ms.onTennisLink,
        eligibilityStatus: ms.eligibilityStatus,
        stageQualifying: stageCounts?.qualifying,
        stageRequired: stageCounts?.required,
      };
    });
  const slotRows = l ? await db.select().from(lineupSlot).where(eq(lineupSlot.lineupId, l.id)) : [];
  const slots: Slots = {};
  for (const s of slotRows) slots[`${s.line}-${s.position}`] = s.personId;
  return { match: m, team: t, format: getFormat(t.formatKey), rules, candidates, lineup: l ?? null, slotRows, slots };
}

function parseSlotKey(key: string) {
  const [line, pos] = key.split("-");
  return { line, position: Number(pos) };
}

export const PUBLISHED_LINEUP_LOCKED =
  "This lineup is published, so it only changes when you publish the changes. Save a what-if draft to try ideas without sending anything.";
export const STALE_LINEUP_ERROR =
  "Someone else changed this lineup while you were editing. Reload to see the latest version.";
export const STALE_DRAFT_ERROR =
  "Someone else changed this draft while you were editing. Reload to see the latest version.";
export const LINEUP_RESULTS_LOCKED =
  "Results are already entered for this match, so its lineup is locked.";

export class LineupConflictError extends Error {
  constructor(message = STALE_LINEUP_ERROR) {
    super(message);
    this.name = "LineupConflictError";
  }
}

type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];
type MatchContext = NonNullable<Awaited<ReturnType<typeof loadMatchContext>>>;

/** A lineup revision alone can't detect roster changes, a player giving up
 * their spot, or a rescheduled match while the review is on screen. */
export function lineupReviewKey(ctx: MatchContext) {
  const { match: m, team: t } = ctx;
  const roster = ctx.candidates.map((c) => [c.personId, c.name, c.answer, c.reachable]).sort();
  const saved = savedSlots(ctx.slotRows).sort((a, b) => a.key.localeCompare(b.key));
  return hashToken(JSON.stringify([m.id, m.startsAt, m.venue, m.opponent, m.homeAway, m.stage, t.formatKey, roster, saved]));
}

export const STALE_REVIEW_ERROR = "The match, players or their answers changed. Check the updated review before publishing.";

function checkedSlots(ctx: MatchContext, slots: Slots) {
  const keys = new Set(slotKeys(ctx.format));
  const roster = new Set(ctx.candidates.map((c) => c.personId));
  const clean = Object.entries(slots).filter((e): e is [string, string] => !!e[1]);
  if (clean.some(([key, id]) => !keys.has(key) || !roster.has(id))) {
    throw new LineupConflictError("A spot or player isn’t on this team’s lineup anymore. Check your choices before saving.");
  }
  return Object.fromEntries(clean);
}

async function writeLineupSlots(tx: Tx, ctx: MatchContext, slots: Slots, now: Date) {
  const valid = new Set(slotKeys(ctx.format));
  const rosterIds = new Set(ctx.candidates.map((c) => c.personId));
  const existing = new Map(ctx.slotRows.map((s) => [`${s.line}-${s.position}`, s]));
  const before = new Map(ctx.slotRows.map((s) => [s.personId, s]));

  let l = ctx.lineup;
  if (!l) {
    [l] = await tx.insert(lineup).values({ matchId: ctx.match.id, revision: 1, updatedAt: now }).returning();
  } else {
    [l] = await tx
      .update(lineup)
      .set({ revision: l.revision + 1, updatedAt: now })
      .where(eq(lineup.id, l.id))
      .returning();
  }
  const inserts: { key: string; personId: string }[] = [];
  for (const key of valid) {
    const pid = slots[key];
    const cur = existing.get(key);
    const wanted = pid && rosterIds.has(pid) ? pid : undefined;
    if (cur && cur.personId === wanted) {
      // They gave this spot up and the captain is keeping them in it anyway, so
      // they can play after all: ask them to confirm again. (Publishing with a
      // player whose answer is No is refused before this.)
      if (cur.confirmation === "declined") {
        await tx.update(lineupSlot).set({ confirmation: "pending", notifiedVersion: null }).where(eq(lineupSlot.id, cur.id));
      }
      continue;
    }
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
}

/**
 * Save the captain's working lineup without notifying anyone.
 *
 * Once a lineup is published it is locked: players have been told their
 * lines, and their links show the saved lineup, so the only way to change it
 * is publishLineup (which notifies whoever moved). Pass `publishing` from
 * there. Pass `expectedRevision` to reject stale co-captain edits.
 *
 * Confirmation belongs to the player, not the line: "I'll play that day".
 * A player who moves to another line keeps their confirmation; the moved
 * slot is marked un-notified so publishing tells them their new line.
 */
export async function saveLineup(
  db: DB,
  matchId: string,
  slots: Slots,
  opts: { publishing?: boolean; expectedRevision?: number; teamId?: string; now?: Date } = {},
) {
  const now = opts.now ?? new Date();
  return db.transaction(async (tx) => {
    // Serialize all edits, publishes and confirmations for this match.
    const [m] = await tx
      .select({ id: match.id, teamId: match.teamId, kind: match.kind })
      .from(match)
      .where(eq(match.id, matchId))
      .for("update");
    if (!m) throw new Error("Match not found");
    if (opts.teamId && m.teamId !== opts.teamId) throw new NotOnTeamError("That match isn't on this team.");
    if (m.kind !== "match") throw new Error("Lineups are only for matches.");
    const [resRow] = await tx
      .select({ id: lineResult.id })
      .from(lineResult)
      .where(eq(lineResult.matchId, matchId))
      .limit(1);
    if (resRow) throw new Error(LINEUP_RESULTS_LOCKED);

    const ctx = (await loadMatchContext(tx, matchId))!;
    const currentRevision = ctx.lineup?.revision ?? 0;
    if (opts.expectedRevision !== undefined && currentRevision !== opts.expectedRevision) {
      throw new LineupConflictError(STALE_LINEUP_ERROR);
    }
    if (ctx.lineup?.publishedAt && !opts.publishing) throw new Error(PUBLISHED_LINEUP_LOCKED);

    return writeLineupSlots(tx, ctx, checkedSlots(ctx, slots), now);
  });
}

/**
 * Update a named what-if draft, rejecting stale concurrent edits when
 * `expectedRevision` is supplied.
 */
export async function saveLineupDraft(
  db: DB,
  teamId: string,
  matchId: string,
  draftId: string | null,
  slots: Slots,
  opts: { expectedRevision?: number; now?: Date; name?: string } = {},
) {
  const now = opts.now ?? new Date();
  return db.transaction(async (tx) => {
    const [m] = await tx
      .select({ id: match.id, kind: match.kind })
      .from(match)
      .where(and(eq(match.id, matchId), eq(match.teamId, teamId)))
      .for("update");
    if (!m || m.kind !== "match") throw new NotOnTeamError("That match isn't on this team.");
    const clean = checkedSlots((await loadMatchContext(tx, matchId))!, slots);
    if (draftId === null) {
      const [draft] = await tx.insert(lineupDraft).values({ matchId, name: opts.name || "Untitled draft", slots: clean }).returning();
      return draft;
    }
    const [existing] = await tx
      .select()
      .from(lineupDraft)
      .where(and(eq(lineupDraft.id, draftId), eq(lineupDraft.matchId, matchId)))
      .for("update");
    if (!existing) throw new LineupConflictError("This draft was deleted. Reload to see the latest lineup.");
    if (opts.expectedRevision !== undefined && existing.revision !== opts.expectedRevision) {
      throw new LineupConflictError(STALE_DRAFT_ERROR);
    }
    const [updated] = await tx
      .update(lineupDraft)
      .set({ slots: clean, revision: existing.revision + 1, updatedAt: now })
      .where(eq(lineupDraft.id, existing.id))
      .returning();
    return updated;
  });
}

export type PublishLineupOptions = {
  now?: Date;
  expectedRevision?: number;
  teamId?: string;
  /** The captain has seen which positions are open and publishes them as defaults on purpose. */
  acceptOpenings?: boolean;
  expectedReview?: string;
};

export const EMPTY_LINEUP_ERROR = "Add at least one player before you publish. Nobody was notified.";

/** Saved slots in the shape publishAudience takes. */
export function savedSlots(rows: Pick<typeof lineupSlot.$inferSelect, "line" | "position" | "personId" | "notifiedVersion" | "confirmation">[]) {
  return rows.map((r) => ({
    key: `${r.line}-${r.position}`,
    personId: r.personId,
    told: r.notifiedVersion != null,
    gaveUp: r.confirmation === "declined",
  }));
}

/** "S2, D3 (1 open)": the lines a publish would leave open. */
export function openingsText({ open }: Pick<ReturnType<typeof lineupOpenings>, "open">) {
  return open.map((l) => (l.open < l.of ? `${l.line} (${l.open} open)` : l.line)).join(", ");
}

/**
 * Publish: bump the version and notify only players whose spot is new or
 * changed since they were last told, plus anyone taken off the lineup.
 * On the first publish, the rest of the team gets the lineup for information.
 *
 * A first publish with nobody in it is always refused: it could only tell the
 * whole team they're sitting out. Open positions are refused unless the
 * caller passes `acceptOpenings` (see ADR 0005).
 */
export async function publishLineup(
  db: DB,
  matchId: string,
  slots: Slots,
  nowOrOpts: Date | PublishLineupOptions = new Date(),
) {
  const opts: PublishLineupOptions = nowOrOpts instanceof Date ? { now: nowOrOpts } : nowOrOpts;
  const now = opts.now ?? new Date();
  let baseRevision = opts.expectedRevision;
  if (baseRevision === undefined) {
    const [snap] = await db.select({ revision: lineup.revision }).from(lineup).where(eq(lineup.matchId, matchId));
    baseRevision = snap?.revision ?? 0;
  }

  // Commit the player list and notice queue together. Never hold the
  // transaction open while waiting for a provider.
  const committed = await db.transaction(async (tx) => {
    const [m] = await tx
      .select({ id: match.id, teamId: match.teamId, kind: match.kind })
      .from(match)
      .where(eq(match.id, matchId))
      .for("update");
    if (!m) throw new Error("Match not found");
    if (opts.teamId && m.teamId !== opts.teamId) throw new NotOnTeamError("That match isn't on this team.");
    if (m.kind !== "match") {
      return { ok: false as const, conflict: false as const, errors: [{ message: "Lineups are only for matches." }] };
    }
    const [resRow] = await tx
      .select({ id: lineResult.id })
      .from(lineResult)
      .where(eq(lineResult.matchId, matchId))
      .limit(1);
    if (resRow) {
      return { ok: false as const, conflict: false as const, errors: [{ message: LINEUP_RESULTS_LOCKED }] };
    }

    const current = (await loadMatchContext(tx, matchId))!;
    const currentRevision = current.lineup?.revision ?? 0;
    if (currentRevision !== baseRevision) {
      return { ok: false as const, conflict: true as const, errors: [{ message: STALE_LINEUP_ERROR }] };
    }

    if (current.match.status === "cancelled") {
      return { ok: false as const, conflict: false as const, errors: [{ message: "This match was cancelled. Nobody was notified." }] };
    }
    if (opts.expectedReview !== undefined && opts.expectedReview !== lineupReviewKey(current)) {
      return { ok: false as const, conflict: true as const, errors: [{ message: STALE_REVIEW_ERROR }] };
    }

    const issues = validateLineup({
      format: current.format,
      teamLevel: current.team.level,
      matchDate: ymd(current.match.startsAt, current.team.timezone),
      matchStage: current.match.stage,
      championshipRules: current.rules,
      candidates: current.candidates,
      slots,
    });
    const errors = issues.filter((i) => i.level === "error");
    if (errors.length) {
      return { ok: false as const, conflict: false as const, errors };
    }

    const wasPublished = !!current.lineup?.publishedAt;
    const openings = lineupOpenings(current.format, slots);
    if (!wasPublished && !openings.players) {
      return { ok: false as const, conflict: false as const, errors: [{ message: EMPTY_LINEUP_ERROR }] };
    }
    if (openings.open.length && !opts.acceptOpenings) {
      return {
        ok: false as const,
        conflict: false as const,
        openings,
        errors: [{ message: `Still open: ${openingsText(openings)}. Fill them, or choose to publish them as defaults.` }],
      };
    }
    const l = await writeLineupSlots(tx, current, slots, now);
    const next = l.version + 1;
    const rows = await tx.select().from(lineupSlot).where(eq(lineupSlot.lineupId, l.id));
    const audience = publishAudience({
      firstPublish: !wasPublished,
      saved: savedSlots(current.slotRows),
      slots: Object.fromEntries(rows.map((r) => [`${r.line}-${r.position}`, r.personId])),
      rosterIds: current.candidates.map((c) => c.personId),
    });
    const kinds = new Map<string, typeof lineupNotice.$inferInsert.kind>();
    for (const kind of ["assignment", "removal", "info"] as const) for (const id of audience[kind]) kinds.set(id, kind);
    await tx.update(lineup).set({ version: next, publishedAt: now, updatedAt: now }).where(eq(lineup.id, l.id));
    if (kinds.size) {
      await tx
        .insert(lineupNotice)
        .values(Array.from(kinds, ([personId, kind]) => ({ lineupId: l.id, version: next, personId, kind })));
    }
    return {
      ok: true as const,
      version: next,
      revision: l.revision,
      warnings: issues.filter((i) => i.level === "warning"),
    };
  });

  if (!committed.ok) {
    return { ok: false as const, conflict: committed.conflict, errors: committed.errors, openings: committed.openings };
  }
  const result = await sendLineupNotices(db, matchId, committed.version, "queued");
  return { ok: true as const, version: committed.version, revision: committed.revision, ...result, warnings: committed.warnings };
}

/** Notice outcomes for the lineup's current published version. */
export async function lineupNoticeStatus(db: DB, matchId: string) {
  const [l] = await db.select().from(lineup).where(eq(lineup.matchId, matchId));
  if (!l?.publishedAt) return null;
  const rows = await db
    .select({ status: lineupNotice.status, name: person.name })
    .from(lineupNotice)
    .innerJoin(person, eq(person.id, lineupNotice.personId))
    .where(and(eq(lineupNotice.lineupId, l.id), eq(lineupNotice.version, l.version)));
  return { version: l.version, rows };
}

export async function retryLineupNotices(db: DB, teamId: string, matchId: string, version: number, now = new Date()) {
  const [m] = await db.select().from(match).where(and(eq(match.id, matchId), eq(match.teamId, teamId)));
  if (!m || m.kind !== "match" || m.startsAt <= now || m.status !== "scheduled") return null;
  return sendLineupNotices(db, matchId, version, "retry");
}

async function sendLineupNotices(db: DB, matchId: string, version: number, mode: "queued" | "retry") {
  const ctx = await loadMatchContext(db, matchId);
  const none = { notified: 0, outcomes: [] as Outcome[] };
  if (!ctx?.lineup?.publishedAt || ctx.lineup.version !== version) return none;
  const l = ctx.lineup;
  const pending = await db.select().from(lineupNotice).where(and(
    eq(lineupNotice.lineupId, l.id), eq(lineupNotice.version, version),
    inArray(lineupNotice.status, mode === "queued" ? ["queued"] : ["failed", "queued"]),
  ));
  if (!pending.length) return none;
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

  const { candidates, slotRows, slots } = ctx;
  // Only one request can claim this version and recipient. A timeout
  // after the claim needs reconciliation, never an automatic resend.
  const claims = await db.update(lineupNotice).set({ status: "sending", updatedAt: new Date() })
    .where(and(
      claimable(db, lineupNotice, pending.map((n) => and(eq(lineupNotice.id, n.id), eq(lineupNotice.status, n.status)))),
      eq(lineupNotice.version, db.select({ version: lineup.version }).from(lineup).where(eq(lineup.id, l.id))),
    ))
    .returning({ id: lineupNotice.id });
  const mine = new Set(claims.map((c) => c.id));
  const claimed = pending.filter((n) => mine.has(n.id));

  // Leave out notices that no longer apply: the player left the team, or an
  // assignment they already know about or have given up.
  const current = claimed.flatMap((notice) => {
    const p = people.get(notice.personId);
    const row = notice.kind === "assignment" ? slotRows.find((slot) => slot.personId === notice.personId) : undefined;
    if (!p || (notice.kind === "assignment" && (!row || row.notifiedVersion != null || row.confirmation === "declined"))) return [];
    return [{ notice, p, row }];
  });
  const assigned = current.filter((c) => c.row);
  const links = await issueTokens(db, assigned.map(({ p }) => ({
    kind: "lineup",
    personId: p.id,
    teamId: t.id,
    matchId: m.id,
    expiresAt: new Date(m.startsAt.getTime() + 2 * 86400_000),
  })));
  const urlOf = new Map(assigned.map(({ notice }, i) => [notice.id, responseUrl(links[i])]));

  function compose({ notice, p, row }: (typeof current)[number]): Notice {
    if (!row) {
      if (notice.kind === "removal") {
        return { person: p, msg: {
          kind: "lineup",
          sms: `Line Call Club (${t.name}): lineup change for ${when} vs ${m.opponent}. You're not in the lineup now. Thanks for being available!`,
          subject: `Lineup change: ${when} vs ${m.opponent}`,
          email: `The lineup for ${when} vs ${m.opponent} changed and you're no longer in it. Thanks for being available!\n\n${summary}\n`,
        } };
      }
      const c = candidates.find(candidate => candidate.personId === p.id)!;
      // Information only, so prefer email to save texts.
      return { person: { ...p, channel: p.email ? "email" : p.channel }, msg: {
        kind: "lineup",
        sms: `Line Call Club (${t.name}): lineup for ${when} vs ${m.opponent} is out. You're not playing this one${c.answer === "yes" || c.answer === "maybe" ? ", but you may be asked to sub" : ""}. ${appUrl()}`,
        subject: `Lineup: ${when} vs ${m.opponent}`,
        email: `The lineup for ${when} vs ${m.opponent}${where} is out. You're not playing this one${c.answer === "yes" || c.answer === "maybe" ? ", but you may be asked to sub" : ""}.\n\n${summary}\n`,
      } };
    }
    const partnerId = row.line.startsWith("D") ? slots[`${row.line}-${row.position === 1 ? 2 : 1}`] : undefined;
    const partner = partnerId ? ` with ${nameOf(partnerId)}` : "";
    const url = urlOf.get(notice.id);
    if (row.confirmation === "confirmed") {
      // Moved after confirming: they're still playing, just on another line.
      return { person: p, msg: {
        kind: "lineup",
        context: { type: "lineup", matchIds: [m.id] },
        sms: `Line Call Club (${t.name}): lineup change for ${when} vs ${m.opponent}. You're now playing ${row.line}${partner}${where}. You're still confirmed. Reply N if you can't make it, or tap ${url}`,
        subject: `Lineup change: you're now playing ${row.line}`,
        email: `Lineup change for ${when} vs ${m.opponent}: you're now playing ${row.line}${partner}${where}. You're still confirmed.\n\nCan't make it after all: ${url}?a=no\n\nFull lineup:\n${summary}\n`,
      } };
    }
    return { person: p, msg: {
      kind: "lineup",
      context: { type: "lineup", matchIds: [m.id] },
      sms: `Line Call Club (${t.name}): you're playing ${row.line}${partner}, ${when} vs ${m.opponent}${where}.${fee} Reply Y to confirm or N if you can't make it, or tap ${url}`,
      subject: `You're playing ${row.line}: ${when} vs ${m.opponent}`,
      email: `You're playing ${row.line}${partner} on ${when} vs ${m.opponent}${where}.${fee}\n\nConfirm: ${url}?a=yes\nCan't make it: ${url}?a=no\n\nFull lineup:\n${summary}\n`,
    } };
  }

  const sent = await notifyAll(db, t.id, current.map(compose));
  const statusOf = new Map<string, Outcome>(current.map(({ notice }, i) => [notice.id, sent[i]?.status ?? "failed"]));
  const results = claimed.map((notice) => ({ notice, status: statusOf.get(notice.id) ?? ("skipped" as const) }));
  const accepted = (status: Outcome) => status === "sent" || status === "outbox";
  const told = current.flatMap(({ row }, i) => (row && sent[i] && accepted(sent[i].status) ? [row.id] : []));
  if (results.length) {
    await db.transaction(async (tx) => {
      // Everything that changes several of a match's lineup rows locks the match first.
      await tx.select({ id: match.id }).from(match).where(eq(match.id, matchId)).for("update");
      for (const [status, group] of Map.groupBy(results, (r) => r.status)) {
        await tx.update(lineupNotice).set({ status, updatedAt: new Date() }).where(inArray(lineupNotice.id, group.map((r) => r.notice.id)));
      }
      if (told.length) await tx.update(lineupSlot).set({ notifiedVersion: version }).where(inArray(lineupSlot.id, told));
    });
  }
  return { notified: results.filter((r) => accepted(r.status) && r.notice.kind !== "info").length, outcomes: results.map((r) => r.status) };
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

export function matchLink(t: Team, m: Match) {
  return `/teams/${t.id}/lineup/${m.id}`;
}
