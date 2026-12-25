import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import type { DB } from "@/db";
import {
  availabilityRequest,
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
import { type Slots, lineupOpenings, publishAudience, slotKeys, validateLineup, wantsLineupNews } from "./lineup";
import { loadMatchContext, type MatchContext } from "./match-context";
import { getFormat } from "./usta";
import { issueTokens, responseUrl, settingsOf, claimAsks } from "./availability";
import { NotOnTeamError } from "./guards";
import { claimable } from "./messaging/claim";
import { answerButtons, composeEmail, type EmailBlock } from "./messaging/email";
import { channelsFor, deliveryMode } from "./messaging/channels";
import { appUrl, notifyAll, type Notice } from "./messaging/notify";
import { hashToken } from "./tokens";
import type { Outcome } from "./messaging/outcomes";
import {
  claimScheduleNoticeInTx,
  deliverClaimedScheduleNotice,
  describeScheduleChange,
  takeFromScheduleNoticeInTx,
  type ClaimedScheduleNotice,
} from "./schedule";
import { shortWhen, ymd } from "./time";

export { loadMatchContext };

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

/** A lineup revision alone can't detect roster changes, a player giving up
 * their spot, or a rescheduled match while the review is on screen. */
export function lineupReviewKey(ctx: MatchContext) {
  const { match: m, team: t } = ctx;
  const roster = ctx.candidates.map((c) => [c.personId, c.name, c.answer, c.reachable]).sort();
  const saved = savedSlots(ctx.slotRows).sort((a, b) => a.key.localeCompare(b.key));
  return hashToken(JSON.stringify([m.id, m.startsAt, m.venue, m.opponent, m.homeAway, m.stage, t.formatKey, roster, saved]));
}

export const STALE_REVIEW_ERROR = "The match, players or their answers changed. Check the updated review before publishing.";

/** Lock the match, so all edits, publishes and confirmations for it happen one at a time. */
async function lockMatch(tx: Tx, matchId: string) {
  const [m] = await tx
    .select({ id: match.id, teamId: match.teamId, kind: match.kind, formatKey: team.formatKey })
    .from(match)
    .innerJoin(team, eq(team.id, match.teamId))
    .where(eq(match.id, matchId))
    .for("update", { of: match });
  return m;
}

/** What a lineup edit is checked against and changes. Much less than the whole match context. */
type LineupEdit = Pick<MatchContext, "format" | "lineup" | "slotRows"> & { rosterIds: string[] };

async function activeRosterIds(tx: Tx, teamId: string) {
  const rows = await tx
    .select({ id: membership.personId })
    .from(membership)
    .where(and(eq(membership.teamId, teamId), eq(membership.active, true)));
  return rows.map((r) => r.id);
}

function checkedSlots({ format, rosterIds }: Pick<LineupEdit, "format" | "rosterIds">, slots: Slots) {
  const keys = new Set(slotKeys(format));
  const roster = new Set(rosterIds);
  const clean = Object.entries(slots).filter((e): e is [string, string] => !!e[1]);
  if (clean.some(([key, id]) => !keys.has(key) || !roster.has(id))) {
    throw new LineupConflictError("A spot or player isn’t on this team’s lineup anymore. Check your choices before saving.");
  }
  return Object.fromEntries(clean);
}

async function writeLineupSlots(tx: Tx, matchId: string, edit: LineupEdit, slots: Slots, now: Date) {
  const roster = new Set(edit.rosterIds);
  const existing = new Map(edit.slotRows.map((s) => [`${s.line}-${s.position}`, s]));
  const before = new Map(edit.slotRows.map((s) => [s.personId, s]));

  let l = edit.lineup;
  if (!l) {
    [l] = await tx.insert(lineup).values({ matchId, revision: 1, updatedAt: now }).returning();
  } else {
    [l] = await tx
      .update(lineup)
      .set({ revision: l.revision + 1, updatedAt: now })
      .where(eq(lineup.id, l.id))
      .returning();
  }
  const askAgain: string[] = [];
  const emptied: string[] = [];
  const filled: (typeof lineupSlot.$inferInsert)[] = [];
  for (const key of slotKeys(edit.format)) {
    const pid = slots[key];
    const cur = existing.get(key);
    const wanted = pid && roster.has(pid) ? pid : undefined;
    if (cur && cur.personId === wanted) {
      // They gave this spot up and the captain is keeping them in it anyway, so
      // they can play after all: ask them to confirm again. (Publishing with a
      // player whose answer is No is refused before this.)
      if (cur.confirmation === "declined") askAgain.push(cur.id);
      continue;
    }
    if (cur) emptied.push(cur.id);
    if (wanted) {
      filled.push({
        lineupId: l.id,
        ...parseSlotKey(key),
        personId: wanted,
        // Keep a confirmation when someone moves lines; new players start pending.
        confirmation: before.get(wanted)?.confirmation === "confirmed" ? "confirmed" : "pending",
      });
    }
  }
  if (askAgain.length) await tx.update(lineupSlot).set({ confirmation: "pending", notifiedVersion: null }).where(inArray(lineupSlot.id, askAgain));
  // Emptied first: a spot can only hold one player at a time.
  if (emptied.length) await tx.delete(lineupSlot).where(inArray(lineupSlot.id, emptied));
  if (filled.length) await tx.insert(lineupSlot).values(filled);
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
    const m = await lockMatch(tx, matchId);
    if (!m) throw new Error("Match not found");
    if (opts.teamId && m.teamId !== opts.teamId) throw new NotOnTeamError("That match isn't on this team.");
    if (m.kind !== "match") throw new Error("Lineups are only for matches.");
    const [resRow] = await tx
      .select({ id: lineResult.id })
      .from(lineResult)
      .where(eq(lineResult.matchId, matchId))
      .limit(1);
    if (resRow) throw new Error(LINEUP_RESULTS_LOCKED);

    const rosterIds = await activeRosterIds(tx, m.teamId);
    const rows = await tx
      .select({ lineup, slot: lineupSlot })
      .from(lineup)
      .leftJoin(lineupSlot, eq(lineupSlot.lineupId, lineup.id))
      .where(eq(lineup.matchId, matchId));
    const edit = { format: getFormat(m.formatKey), rosterIds, lineup: rows[0]?.lineup ?? null, slotRows: rows.flatMap((r) => r.slot ?? []) };
    const currentRevision = edit.lineup?.revision ?? 0;
    if (opts.expectedRevision !== undefined && currentRevision !== opts.expectedRevision) {
      throw new LineupConflictError(STALE_LINEUP_ERROR);
    }
    if (edit.lineup?.publishedAt && !opts.publishing) throw new Error(PUBLISHED_LINEUP_LOCKED);

    return writeLineupSlots(tx, matchId, edit, checkedSlots(edit, slots), now);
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
    const m = await lockMatch(tx, matchId);
    if (!m || m.teamId !== teamId || m.kind !== "match") throw new NotOnTeamError("That match isn't on this team.");
    const clean = checkedSlots({ format: getFormat(m.formatKey), rosterIds: await activeRosterIds(tx, teamId) }, slots);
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
 * On the first publish, the rest of the team gets the lineup for information,
 * except players who said No (see publishAudience).
 *
 * A first publish with nobody in it is always refused: it could only tell
 * people they're sitting out. Open positions are refused unless the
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
    const m = await lockMatch(tx, matchId);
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
    const l = await writeLineupSlots(tx, matchId, { ...current, rosterIds: current.candidates.map((c) => c.personId) }, slots, now);
    const next = l.version + 1;
    const rows = await tx.select().from(lineupSlot).where(eq(lineupSlot.lineupId, l.id));
    const audience = publishAudience({
      firstPublish: !wasPublished,
      saved: savedSlots(current.slotRows),
      slots: Object.fromEntries(rows.map((r) => [`${r.line}-${r.position}`, r.personId])),
      roster: current.candidates,
    });
    const kinds = new Map<string, typeof lineupNotice.$inferInsert.kind>();
    for (const kind of ["assignment", "removal", "info"] as const) for (const id of audience[kind]) kinds.set(id, kind);
    await tx.update(lineup).set({ version: next, publishedAt: now, updatedAt: now }).where(eq(lineup.id, l.id));
    if (kinds.size) {
      await tx
        .insert(lineupNotice)
        .values(Array.from(kinds, ([personId, kind]) => ({ lineupId: l.id, version: next, personId, kind })));
    }
    // If a schedule edit is waiting to go out for this match, claim it now: the
    // lineup messages carry it, so nobody gets two emails a second apart.
    const schedule = await claimScheduleNoticeInTx(tx, current.team, current.match, { now });
    return {
      ok: true as const,
      version: next,
      revision: l.revision,
      warnings: issues.filter((i) => i.level === "warning"),
      schedule,
      recipients: new Set(kinds.keys()),
    };
  });

  if (!committed.ok) {
    return { ok: false as const, conflict: committed.conflict, errors: committed.errors, openings: committed.openings };
  }

  const { schedule } = committed;
  const carried = schedule?.recipients.filter((r) => committed.recipients.has(r.person.id)) ?? [];
  // On a partly delivered notice, only players still owed it are told the change.
  const owed = schedule?.notice.owedPersonIds ? new Set(schedule.recipients.map((r) => r.person.id)) : null;
  const news = scheduleNews(schedule, (id) => !owed || owed.has(id));
  const progress = newProgress();
  let result: { notified: number; outcomes: Outcome[] } | undefined;
  let lineupError: unknown;
  try {
    result = await sendLineupNotices(db, matchId, committed.version, "queued", { news, progress, now });
  } catch (error) {
    lineupError = error;
  }

  let scheduleOutcomes: Outcome[] = [];
  let scheduleFailed = false;
  if (schedule) {
    const rest = { ...schedule, recipients: schedule.recipients.filter((r) => !committed.recipients.has(r.person.id)) };
    try {
      const sched = await deliverClaimedScheduleNotice(db, rest, now, unreached(schedule.team, carried, progress));
      scheduleOutcomes = sched.outcomes;
      scheduleFailed = sched.failed;
      if (sched.failed) console.error("Couldn't deliver every schedule change after lineup publish", matchId, sched.outcomes);
    } catch (error) {
      scheduleFailed = true;
      console.error("Couldn't send remaining schedule notices after lineup publish", matchId, error);
    }
  }

  if (lineupError) throw lineupError;
  return {
    ok: true as const,
    version: committed.version,
    revision: committed.revision,
    ...result!,
    warnings: committed.warnings,
    ...(schedule ? { scheduleOutcomes, scheduleFailed } : {}),
  };
}

/** Notice outcomes for the lineup's current published version, if this team has such a match. */
export async function lineupNoticeStatus(db: DB, teamId: string, matchId: string) {
  const rows = await db
    .select({ version: lineup.version, status: lineupNotice.status, name: person.name })
    .from(lineup)
    .innerJoin(match, eq(match.id, lineup.matchId))
    .leftJoin(lineupNotice, and(eq(lineupNotice.lineupId, lineup.id), eq(lineupNotice.version, lineup.version)))
    .leftJoin(person, eq(person.id, lineupNotice.personId))
    .where(and(eq(lineup.matchId, matchId), eq(match.teamId, teamId), isNotNull(lineup.publishedAt)))
    .orderBy(asc(person.name));
  if (!rows.length) return null;
  return { version: rows[0].version, rows: rows.flatMap(({ status, name }) => (status && name ? [{ status, name }] : [])) };
}

/** The match's what-if drafts, oldest change first, if it's this team's. */
export async function lineupDrafts(db: DB, teamId: string, matchId: string) {
  const rows = await db
    .select({ draft: lineupDraft })
    .from(lineupDraft)
    .innerJoin(match, eq(match.id, lineupDraft.matchId))
    .where(and(eq(lineupDraft.matchId, matchId), eq(match.teamId, teamId)))
    .orderBy(asc(lineupDraft.updatedAt));
  return rows.map((r) => r.draft);
}

export async function retryLineupNotices(db: DB, teamId: string, matchId: string, version: number, now = new Date()) {
  const [m] = await db.select().from(match).where(and(eq(match.id, matchId), eq(match.teamId, teamId)));
  if (!m || m.kind !== "match" || m.startsAt <= now || m.status !== "scheduled") return null;
  const progress = newProgress();
  let schedule: ClaimedScheduleNotice | null = null;
  const settle = async () => {
    if (!schedule) return;
    await deliverClaimedScheduleNotice(db, { ...schedule, recipients: [] }, now, unreached(schedule.team, schedule.recipients, progress));
  };
  try {
    return await sendLineupNotices(db, matchId, version, "retry", {
      progress,
      now,
      // Under the same lock as the claim, so the resend and the automatic retry
      // of a waiting schedule notice can't both tell the same player.
      take: async (tx, t, current, personIds) => {
        schedule = await takeFromScheduleNoticeInTx(tx, t, current, personIds, now);
        // As when publishing: everyone hears the change while nobody has, and
        // after that only those still owed it.
        const owed = schedule?.notice.owedPersonIds ? new Set(schedule.recipients.map((r) => r.person.id)) : null;
        return scheduleNews(schedule, (id) => !owed || owed.has(id));
      },
    });
  } finally {
    await settle();
  }
}

type ScheduleNote = NonNullable<ReturnType<typeof describeScheduleChange>>;
/** The schedule change the lineup messages pass on, for each player who is to hear it. */
type ScheduleNews = (personId: string) => ScheduleNote | null;

function scheduleNews(schedule: ClaimedScheduleNotice | null, includes: (personId: string) => boolean): ScheduleNews {
  const note = schedule && describeScheduleChange(schedule.told, schedule.after, schedule.analysis, schedule.team.timezone, schedule.notice.partlyTold);
  return (id) => (note && includes(id) ? note : null);
}

/** How far a round of lineup messages got, readable even if it threw. */
const newProgress = () => ({ started: false, done: false, reached: new Set<string>() });
type Progress = ReturnType<typeof newProgress>;

/**
 * Of the players the lineup messages were to tell about a schedule change, the
 * ones still owed it: everyone if nothing was attempted, otherwise those every
 * channel refused. After an error once sending has started, nobody.
 */
function unreached(t: Team, carried: ClaimedScheduleNotice["recipients"], { started, done, reached }: Progress) {
  const owed = !started ? carried : done ? carried.filter((r) => !reached.has(r.person.id)) : [];
  return {
    alsoOwed: owed.filter((r) => channelsFor(r.person, deliveryMode(r.person.demo || t.demo)).length).map((r) => r.person.id),
    toldElsewhere: started && (!done || reached.size > 0),
  };
}

const ANSWER_TEXT = { yes: "Yes", maybe: "If needed", no: "No" } as const;

async function sendLineupNotices(
  db: DB,
  matchId: string,
  version: number,
  mode: "queued" | "retry",
  opts: {
    progress: Progress;
    now: Date;
    news?: ScheduleNews;
    /** Takes the claimed players out of a waiting schedule notice, under the match lock. */
    take?: (tx: Tx, t: Team, m: Match, personIds: Set<string>) => Promise<ScheduleNews>;
  },
) {
  const { progress, now } = opts;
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
  const fullLineup = { heading: "Full lineup", rows: lineupRows(ctx.format.lines.map((l) => l.key), ctx.slots, nameOf) };

  const { candidates, slotRows, slots } = ctx;
  // Only one request can claim this version and recipient. A timeout
  // after the claim needs reconciliation, never an automatic resend.
  // With a schedule change to take over, the claim and the take happen together
  // under the match lock, as they do when publishing.
  const claim = async (tx: DB | Tx) => {
    const claims = await tx.update(lineupNotice).set({ status: "sending", updatedAt: new Date() })
      .where(and(
        claimable(db, lineupNotice, pending.map((n) => and(eq(lineupNotice.id, n.id), eq(lineupNotice.status, n.status)))),
        eq(lineupNotice.version, db.select({ version: lineup.version }).from(lineup).where(eq(lineup.id, l.id))),
      ))
      .returning({ id: lineupNotice.id });
    const mine = new Set(claims.map((c) => c.id));
    return pending.filter((n) => mine.has(n.id));
  };
  const { take } = opts;
  let news: ScheduleNews = opts.news ?? (() => null);
  const claimed = take
    ? await db.transaction(async (tx) => {
        const [current] = await tx.select().from(match).where(eq(match.id, matchId)).for("update");
        const mine = await claim(tx);
        if (mine.length) news = await take(tx, t, current, new Set(mine.map((n) => n.personId)));
        return mine;
      })
    : await claim(db);

  // Leave out notices that no longer apply: the player left the team, an
  // assignment they already know about or have given up, or a lineup without
  // them when they've said No since (say, before a failed one is resent).
  const current = claimed.flatMap((notice) => {
    const p = people.get(notice.personId);
    const row = notice.kind === "assignment" ? slotRows.find((slot) => slot.personId === notice.personId) : undefined;
    if (!p || (notice.kind === "assignment" && (!row || row.notifiedVersion != null || row.confirmation === "declined"))) return [];
    if (notice.kind === "info" && !candidates.some((c) => c.personId === p.id && wantsLineupNews(c))) return [];
    return [{ notice, p, row }];
  });
  const tokenNeeds = current.filter((c) => c.row || news(c.p.id)?.asksAvailability);
  const expiresAt = new Date(Math.max(m.startsAt.getTime(), now.getTime()) + 2 * 86400_000);
  const links = await issueTokens(db, tokenNeeds.map(({ p, row }) =>
    row
      ? { kind: "lineup", personId: p.id, teamId: t.id, matchId: m.id, expiresAt }
      : { kind: "availability", personId: p.id, teamId: t.id, expiresAt },
  ));
  const urlOf = new Map(tokenNeeds.map(({ notice }, i) => [notice.id, responseUrl(links[i])]));
  function compose({ notice, p, row }: (typeof current)[number]): Notice {
    const url = urlOf.get(notice.id);
    const note = news(p.id);
    const noteIntro = note?.intro;
    /** The text's own news, after the schedule change when there is one. */
    const lead = (text: string) => (note ? `${note.smsIntro} ${text[0].toUpperCase()}${text.slice(1)}` : text);
    if (!row) {
      const c = candidates.find((candidate) => candidate.personId === p.id);
      const answerBlocks: EmailBlock[] =
        note?.asksAvailability && url
          ? [
              c?.answer
                ? `Your current answer is ${ANSWER_TEXT[c.answer]}, and you can change it here:`
                : "Can you play?",
              { buttons: answerButtons(url, m.id) },
            ]
          : [];
      const availContext = note?.asksAvailability ? { type: "availability" as const, matchIds: [m.id] } : undefined;
      if (notice.kind === "removal") {
        const smsTail = note?.asksAvailability && url ? ` Reply Y, N or M${note.newTime ? " for the new time" : ""}, or tap ${url}` : "";
        return { person: p, msg: {
          kind: "lineup",
          context: availContext,
          sms: `Line Call Club (${t.name}): ${lead(`lineup change for ${when} vs ${m.opponent}. You're not in the lineup now. Thanks for being available!`)}${smsTail}`,
          subject: `Lineup change: ${when} vs ${m.opponent}`,
          ...composeEmail([
            ...(noteIntro ? [noteIntro] : []),
            `The lineup for ${when} vs ${m.opponent} changed and you're no longer in it. Thanks for being available!`,
            ...answerBlocks,
            fullLineup,
          ]),
        } };
      }
      // Information only, so prefer email to save texts.
      const subNote = c?.answer === "yes" || c?.answer === "maybe" ? ", but you may be asked to sub" : "";
      const smsTail = note?.asksAvailability && url ? ` Reply Y, N or M${note.newTime ? " for the new time" : ""}, or tap ${url}` : ` ${appUrl()}`;
      return { person: { ...p, channel: p.email ? "email" : p.channel }, msg: {
        kind: "lineup",
        context: availContext,
        sms: `Line Call Club (${t.name}): ${lead(`lineup for ${when} vs ${m.opponent} is out. You're not playing this one${subNote}.`)}${smsTail}`,
        subject: `Lineup: ${when} vs ${m.opponent}`,
        ...composeEmail([
          ...(noteIntro ? [noteIntro] : []),
          `The lineup for ${when} vs ${m.opponent}${where} is out. You're not playing this one${subNote}.`,
          ...answerBlocks,
          fullLineup,
        ]),
      } };
    }
    const partnerId = row.line.startsWith("D") ? slots[`${row.line}-${row.position === 1 ? 2 : 1}`] : undefined;
    const partner = partnerId ? ` with ${nameOf(partnerId)}` : "";
    if (row.confirmation === "confirmed") {
      // Moved after confirming: they're still playing, just on another line.
      return { person: p, msg: {
        kind: "lineup",
        context: { type: "lineup", matchIds: [m.id] },
        sms: `Line Call Club (${t.name}): ${lead(`lineup change for ${when} vs ${m.opponent}. You're now playing ${row.line}${partner}${where}. You're still confirmed.`)} Reply N if you can't make it, or tap ${url}`,
        subject: `Lineup change: you're now playing ${row.line}`,
        ...composeEmail([
          ...(noteIntro ? [noteIntro] : []),
          `Lineup change for ${when} vs ${m.opponent}: you're now playing ${row.line}${partner}${where}. You're still confirmed.`,
          { buttons: [{ label: "Can't make it after all", href: `${url}?a=no` }] },
          fullLineup,
        ]),
      } };
    }
    return { person: p, msg: {
      kind: "lineup",
      context: { type: "lineup", matchIds: [m.id] },
      sms: `Line Call Club (${t.name}): ${lead(`you're playing ${row.line}${partner}, ${when} vs ${m.opponent}${where}.`)}${fee} Reply Y to confirm or N if you can't make it, or tap ${url}`,
      subject: `You're playing ${row.line}: ${when} vs ${m.opponent}`,
      ...composeEmail([
        ...(noteIntro ? [noteIntro] : []),
        `You're playing ${row.line}${partner} on ${when} vs ${m.opponent}${where}.${fee}`,
        { buttons: [{ label: "Confirm", href: `${url}?a=yes`, primary: true }, { label: "Can't make it", href: `${url}?a=no` }] },
        fullLineup,
      ]),
    } };
  }

  const notices = current.map(compose);
  progress.started = true;
  const sent = await notifyAll(db, t.id, notices);
  for (const [i, { p }] of current.entries()) if (sent[i]) progress.reached.add(p.id);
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
  // Players these messages told about a reschedule or reopen start their ask and
  // reminder clocks over, and those sitting out who haven't answered are asked here.
  const asked = current.filter(({ p }, i) => sent[i] && news(p.id)?.asksAvailability);
  if (asked.length) {
    const moved = asked.filter(({ p }) => news(p.id)?.newTime).map(({ p }) => p.id);
    if (moved.length) {
      await db.delete(availabilityRequest).where(and(eq(availabilityRequest.matchId, m.id), inArray(availabilityRequest.personId, moved)));
    }
    if (m.startsAt > now && m.startsAt.getTime() <= now.getTime() + s.askDaysAhead * 86400_000) {
      const unanswered = new Set(candidates.flatMap((c) => (c.answer === null ? [c.personId] : [])));
      await claimAsks(db, asked.flatMap(({ row, p }) => (!row && unanswered.has(p.id) ? [{ matchId: m.id, personId: p.id }] : [])), now);
    }
  }
  progress.done = true;
  return { notified: results.filter((r) => accepted(r.status) && r.notice.kind !== "info").length, outcomes: results.map((r) => r.status) };
}

function lineupRows(lines: string[], slots: Slots, nameOf: (id?: string) => string) {
  return lines.map((l): [string, string] => [
    l,
    l.startsWith("S") ? nameOf(slots[`${l}-1`]) : `${nameOf(slots[`${l}-1`])} / ${nameOf(slots[`${l}-2`])}`,
  ]);
}

export function matchLink(t: Team, m: Match) {
  return `/teams/${t.id}/lineup/${m.id}`;
}
