import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import type { DB } from "@/db";
import {
  availability,
  availabilityEvent,
  availabilityRequest,
  delivery,
  inboundMessage,
  lineup,
  lineupNotice,
  lineupSlot,
  match,
  membership,
  person,
  responseToken,
  team,
  type Match,
  type Person,
  type Response,
  type Source,
  type Team,
  type TeamSettings,
  DEFAULT_TEAM_SETTINGS,
} from "@/db/schema";
import { claimable } from "./messaging/claim";
import { appUrl, notifyAll } from "./messaging/notify";
import { channelsFor, deliveryMode } from "./messaging/channels";
import { escapeHtml } from "./messaging/email";
import type { Outcome } from "./messaging/outcomes";
import { needsCaptain, spotNote, type PlayerSpot } from "./player-spot";
import { parseSmsReply, type Reply } from "./parse";
import { hashToken, newToken } from "./tokens";
import { countQualifyingMatches, loadMatchAppearances, resolveChampionshipRules, stageRuleFor } from "./eligibility";
import { isCandidateEligible } from "./lineup";
import { inTz, shortWhen, ymd } from "./time";
import { getFormat, totalSlots } from "./usta";
import { eventLine } from "./events";
import { NotOnTeamError } from "./guards";

const HOUR = 3600_000;
const DAY = 24 * HOUR;

export function settingsOf(t: Team): TeamSettings {
  return { ...DEFAULT_TEAM_SETTINGS, ...(t.settings ?? {}) };
}

const ANSWER_LABEL: Record<Response, string> = { yes: "Yes", maybe: "If needed", no: "No" };

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

type NewToken = {
  kind: "availability" | "lineup" | "broadcast";
  personId: string;
  teamId: string;
  matchId?: string;
  broadcastId?: string;
  expiresAt: Date;
};

/** A new link for each person given, in order. */
export async function issueTokens(db: DB, tokens: NewToken[]) {
  if (!tokens.length) return [];
  const issued = tokens.map((t) => {
    const token = newToken();
    // An availability invitation also carries an independent calendar management
    // secret. The RSVP credential alone still works, but cannot manage feeds.
    const link = t.kind === "availability" && !t.broadcastId ? `${token}.${newToken()}` : token;
    return { link, row: { ...t, tokenHash: hashToken(token), calendarAccessHash: link === token ? null : hashToken(link) } };
  });
  await db.insert(responseToken).values(issued.map((i) => i.row));
  return issued.map((i) => i.link);
}

export async function issueToken(db: DB, t: NewToken) {
  const [link] = await issueTokens(db, [t]);
  return link;
}

export async function resolveToken(db: DB, token: string, now = new Date()) {
  const [answerKey, calendarKey, extra] = token.split(".");
  if (extra !== undefined || calendarKey === "") return null;
  const [row] = await db
    .select()
    .from(responseToken)
    .where(eq(responseToken.tokenHash, hashToken(answerKey)))
    .limit(1);
  if (!row || row.revokedAt || row.expiresAt <= now) return null;
  if (calendarKey && row.calendarAccessHash !== hashToken(token)) return null;
  return row;
}

export function responseUrl(token: string) {
  return `${appUrl()}/r/${token}`;
}

// ---------------------------------------------------------------------------
// Recording answers
// ---------------------------------------------------------------------------

type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];

type ResponseInput = {
  matchId: string;
  personId: string;
  response: Response;
  source: Source;
  note?: string | null;
};

/** Now, or just after this player's last history entry: two changes in the same millisecond still need an order. */
async function nextEntryTime(tx: Tx, matchId: string, personId: string) {
  const [last] = await tx
    .select({ at: availabilityEvent.createdAt })
    .from(availabilityEvent)
    .where(and(eq(availabilityEvent.matchId, matchId), eq(availabilityEvent.personId, personId)))
    .orderBy(desc(availabilityEvent.createdAt))
    .limit(1);
  return new Date(Math.max(Date.now(), last ? last.at.getTime() + 1 : 0));
}

/** Write the current availability row and its append-only history inside a caller's transaction. */
async function writeResponse(tx: Tx, input: ResponseInput, gaveUpConfirmation?: "confirmed" | "pending") {
  const [prev] = await tx
    .select()
    .from(availability)
    .where(and(eq(availability.matchId, input.matchId), eq(availability.personId, input.personId)));
  const note = input.note ?? null;
  const respondedAt = new Date();
  if (prev && prev.response === input.response && note === (prev.note ?? null)) {
    // The player has now said it themselves, so a captain can't undo it as their own slip.
    if (prev.source === "captain" && input.source !== "captain") {
      await tx.update(availability).set({ source: input.source, respondedAt }).where(eq(availability.id, prev.id));
    }
    return { changed: false as const };
  }
  await tx
    .insert(availability)
    .values({ ...input, note, respondedAt })
    .onConflictDoUpdate({
      target: [availability.matchId, availability.personId],
      set: { response: input.response, note, source: input.source, respondedAt },
    });
  const [event] = await tx
    .insert(availabilityEvent)
    .values({
      matchId: input.matchId,
      personId: input.personId,
      response: input.response,
      previous: prev?.response ?? null,
      previousNote: prev?.note ?? null,
      previousSource: prev?.source ?? null,
      previousAt: prev?.respondedAt ?? null,
      gaveUpConfirmation,
      source: input.source,
      createdAt: await nextEntryTime(tx, input.matchId, input.personId),
    })
    .returning({ id: availabilityEvent.id });
  return { changed: true as const, previous: prev?.response ?? null, eventId: event.id };
}

/** This player's slot in the match's published lineup, if they have one. */
async function publishedSlot(db: DB | Tx, matchId: string, personId: string) {
  const [row] = await db
    .select({ slot: lineupSlot })
    .from(lineupSlot)
    .innerJoin(lineup, eq(lineup.id, lineupSlot.lineupId))
    .where(and(eq(lineup.matchId, matchId), eq(lineupSlot.personId, personId), isNotNull(lineup.publishedAt)));
  return row?.slot ?? null;
}

/**
 * Record a player's answer for a match. Keeps one current row plus an
 * append-only history in a single transaction. If a player who is in the
 * published lineup says No, their slot is marked declined in the same
 * transaction and captains are told after commit. With `askBeforeDropout`,
 * that No is turned down with a SpotAtStakeError instead, so the player can
 * be told what it means first.
 */
export async function recordResponse(db: DB, { askBeforeDropout, giveUpLine, ...input }: ResponseInput & { askBeforeDropout?: boolean; giveUpLine?: string }) {
  const result = await db.transaction(async (tx) => {
    // Serialize per-match writes with lineup edits/publishes and slot confirmations.
    const [m] = await tx.select({ id: match.id }).from(match).where(eq(match.id, input.matchId)).for("update");
    if (!m) throw new Error("Match not found");

    const slot = input.response === "no" ? await publishedSlot(tx, input.matchId, input.personId) : null;
    const giving = slot && slot.confirmation !== "declined" ? slot : null;
    if (giving && (askBeforeDropout || giveUpLine !== undefined) && giving.line !== giveUpLine) throw new SpotAtStakeError(giving.line);

    const change = await writeResponse(tx, input, giving?.confirmation === "declined" ? undefined : giving?.confirmation);
    if (!change.changed) return { changed: false as const, dropoutLine: null };
    if (giving) {
      await tx.update(lineupSlot).set({ confirmation: "declined" }).where(eq(lineupSlot.id, giving.id));
    }
    return { ...change, dropoutLine: giving?.line ?? null };
  });

  if (result.dropoutLine) {
    await alertCaptainsOfDropout(db, input.matchId, input.personId, result.dropoutLine);
  }
  return result.changed
    ? { changed: true as const, previous: result.previous, eventId: result.eventId, dropoutLine: result.dropoutLine }
    : { changed: false as const };
}

export type UndoAnswerResult =
  | { ok: false; error: string }
  | { ok: true; restored: Response | null; /** The lineup spot this put back, if the mistaken No had given one up. */ spotBack: string | null };

/**
 * Take back an answer a captain just entered by mistake, including back to no
 * answer at all. Names the exact history entry, and only works while that is
 * still the player's latest answer: anything the player or another captain has
 * said since stays. History keeps both the entry and the correction. Messages
 * already triggered (a dropout alert) can't be recalled.
 */
export async function undoCaptainAnswer(db: DB, teamId: string, eventId: string): Promise<UndoAnswerResult> {
  const newer: UndoAnswerResult = { ok: false, error: "This answer has changed since, so it was left as it is" };
  return db.transaction(async (tx): Promise<UndoAnswerResult> => {
    const [found] = await tx
      .select({ event: availabilityEvent })
      .from(availabilityEvent)
      .innerJoin(match, eq(match.id, availabilityEvent.matchId))
      .where(and(eq(availabilityEvent.id, eventId), eq(match.teamId, teamId)));
    if (!found) throw new NotOnTeamError("That answer isn't on this team.");
    const { event } = found;
    const { matchId, personId } = event;
    // Same lock as every other write about this match.
    await tx.select({ id: match.id }).from(match).where(eq(match.id, matchId)).for("update");
    const [[latest], [current]] = await Promise.all([
      tx
        .select({ id: availabilityEvent.id })
        .from(availabilityEvent)
        .where(and(eq(availabilityEvent.matchId, matchId), eq(availabilityEvent.personId, personId)))
        .orderBy(desc(availabilityEvent.createdAt))
        .limit(1),
      tx.select().from(availability).where(and(eq(availability.matchId, matchId), eq(availability.personId, personId))),
    ]);
    if (event.source !== "captain" || !event.response || latest?.id !== event.id || (event.previous && !event.previousSource)) return newer;
    if (!current || current.source !== "captain" || current.response !== event.response) return newer;

    const slot = await publishedSlot(tx, matchId, personId);
    if (event.previous === "no" && slot && slot.confirmation !== "declined") {
      return { ok: false, error: "They’re in the published lineup now, so take them out of it before putting back their No" };
    }
    if (event.previous) {
      await tx
        .update(availability)
        .set({
          response: event.previous,
          note: event.previousNote,
          source: event.previousSource ?? "captain",
          respondedAt: event.previousAt ?? new Date(),
        })
        .where(eq(availability.id, current.id));
    } else {
      await tx.delete(availability).where(eq(availability.id, current.id));
    }
    await tx.insert(availabilityEvent).values({
      matchId,
      personId,
      response: event.previous,
      previous: event.response,
      previousNote: current.note,
      previousSource: current.source,
      previousAt: current.respondedAt,
      source: "captain",
      createdAt: await nextEntryTime(tx, matchId, personId),
    });
    const back = event.gaveUpConfirmation && slot?.confirmation === "declined" ? slot : null;
    if (back) await tx.update(lineupSlot).set({ confirmation: event.gaveUpConfirmation! }).where(eq(lineupSlot.id, back.id));
    return { ok: true, restored: event.previous, spotBack: back?.line ?? null };
  });
}

/** This player's own place in each published lineup. Matches with nothing to say are left out. */
export async function playerSpots(db: DB, personId: string, matchIds: string[]): Promise<Map<string, PlayerSpot>> {
  const spots = new Map<string, PlayerSpot>();
  if (!matchIds.length) return spots;
  const [slots, told, history] = await Promise.all([
    db
      .select({ matchId: lineup.matchId, line: lineupSlot.line, confirmation: lineupSlot.confirmation })
      .from(lineupSlot)
      .innerJoin(lineup, eq(lineup.id, lineupSlot.lineupId))
      .where(and(eq(lineupSlot.personId, personId), inArray(lineup.matchId, matchIds), isNotNull(lineup.publishedAt))),
    db
      .selectDistinct({ matchId: lineup.matchId })
      .from(lineupNotice)
      .innerJoin(lineup, eq(lineup.id, lineupNotice.lineupId))
      .where(and(eq(lineupNotice.personId, personId), eq(lineupNotice.kind, "assignment"), inArray(lineup.matchId, matchIds), isNotNull(lineup.publishedAt))),
    db
      .select({ matchId: availabilityEvent.matchId, previous: availabilityEvent.previous, response: availabilityEvent.response })
      .from(availabilityEvent)
      .where(and(eq(availabilityEvent.personId, personId), inArray(availabilityEvent.matchId, matchIds)))
      .orderBy(asc(availabilityEvent.createdAt)),
  ]);
  // They were given a place, said No, and took it back, but the place is gone.
  // Keep the warning through further edits, including No → If needed → Yes.
  const backFromNo = new Set<string>();
  for (const h of history) {
    if (!h.response || h.response === "no") backFromNo.delete(h.matchId);
    else if (h.previous === "no") backFromNo.add(h.matchId);
  }
  for (const { matchId } of told) if (backFromNo.has(matchId)) spots.set(matchId, { state: "replaced" });
  for (const s of slots) spots.set(s.matchId, { state: s.confirmation === "declined" ? "gave-up" : "playing", line: s.line });
  return spots;
}

/** An answer that can't be accepted, with a reason to show the player. Trying again won't help. */
export class AnswerRefusedError extends Error {}

/** A No that would give up a place in the published lineup, from a page that asks the player first. */
export class SpotAtStakeError extends AnswerRefusedError {
  constructor(readonly line: string) {
    super(`You’re playing ${line}. Tap No again to give it up and tell your captain`);
  }
}

/**
 * Record an answer from a one-tap link. The link's token is the only
 * authorization, so the match is checked against the token's team (and match,
 * for lineup links). Safe to repeat: the same answer twice changes nothing.
 */
export async function answerFromLink(
  db: DB,
  input: { token: string; matchId: string; response: Response; note?: string | null; askBeforeDropout?: boolean; giveUpLine?: string },
): Promise<{ spot: PlayerSpot | null }> {
  const tok = await resolveToken(db, input.token);
  if (!tok) throw new AnswerRefusedError("This link has expired. Ask your captain for a new one.");
  const [m] = await db.select().from(match).where(eq(match.id, input.matchId));
  if (!m || m.teamId !== tok.teamId) throw new AnswerRefusedError("That match isn't on this team.");
  if (m.status === "cancelled") throw new AnswerRefusedError("This event was cancelled.");
  if (tok.kind === "lineup") {
    if (tok.matchId !== m.id) throw new AnswerRefusedError("Wrong match");
    if (input.response === "maybe") throw new AnswerRefusedError("Confirm your spot or tell your captain you can’t play.");
    await setSlotConfirmation(db, m.id, tok.personId, input.response === "yes" ? "confirmed" : "declined", "web");
  } else if (tok.kind === "availability") {
    await recordResponse(db, { matchId: m.id, personId: tok.personId, response: input.response, source: "web", note: input.note ?? null, askBeforeDropout: input.askBeforeDropout, giveUpLine: input.giveUpLine });
  } else {
    // Broadcast links only grant reading and answering that broadcast (ADR 0006).
    throw new AnswerRefusedError("This link can't record availability.");
  }
  await db.update(responseToken).set({ lastUsedAt: new Date() }).where(eq(responseToken.id, tok.id));
  if (tok.kind !== "availability") return { spot: null };
  return { spot: (await playerSpots(db, tok.personId, [m.id])).get(m.id) ?? null };
}

export async function alertCaptainsOfDropout(db: DB, matchId: string, personId: string, line: string) {
  const [m] = await db.select().from(match).where(eq(match.id, matchId));
  if (!m) return;
  const [t] = await db.select().from(team).where(eq(team.id, m.teamId));
  const [p] = await db.select().from(person).where(eq(person.id, personId));
  if (!t || !p) return;
  const subs = await availableSubs(db, m);
  const when = shortWhen(m.startsAt, t.timezone);
  const subText = subs.length ? `Available subs: ${subs.map((s) => s.name).join(", ")}.` : "No eligible unused players have said yes.";
  const link = `${appUrl()}/teams/${t.id}/lineup/${m.id}`;
  await alertCaptains(db, t.id, {
    sms: `Line Call Club: ${p.name} can't make ${line} on ${when} vs ${m.opponent}. ${subText} ${link}`,
    subject: `${p.name} dropped out of ${line} (${when})`,
    email: `${p.name} can't make ${line} on ${when} vs ${m.opponent}.\n\n${subText}\n\nOpen the lineup: ${link}`,
  });
}

export async function alertCaptainsOfReconfirm(db: DB, matchId: string, personId: string, line: string) {
  const [m] = await db.select().from(match).where(eq(match.id, matchId));
  if (!m) return;
  const [t] = await db.select().from(team).where(eq(team.id, m.teamId));
  const [p] = await db.select().from(person).where(eq(person.id, personId));
  if (!t || !p) return;
  const when = shortWhen(m.startsAt, t.timezone);
  const link = `${appUrl()}/teams/${t.id}/lineup/${m.id}`;
  await alertCaptains(db, t.id, {
    sms: `Line Call Club: ${p.name} can play ${line} on ${when} vs ${m.opponent} after all and re-confirmed. ${link}`,
    subject: `${p.name} re-confirmed for ${line} (${when})`,
    email: `${p.name} previously dropped out of ${line} on ${when} vs ${m.opponent}, and has now re-confirmed their spot.\n\nOpen the lineup: ${link}`,
  });
}

async function alertCaptains(db: DB, teamId: string, msg: { sms: string; subject: string; email: string }) {
  const captains = await captainsOf(db, teamId);
  await notifyAll(db, teamId, captains.map((person) => ({ person, msg: { kind: "captain-alert", ...msg } })));
}

/** Players who said yes/maybe, aren't in this match's lineup and could be put in it under its eligibility rules. */
export async function availableSubs(db: DB, m: Match) {
  const [rows, playing, [t], appearances] = await Promise.all([
    db
      .select({ person, membership, answer: availability.response })
      .from(availability)
      .innerJoin(person, eq(person.id, availability.personId))
      .innerJoin(membership, and(eq(membership.personId, person.id), eq(membership.teamId, m.teamId)))
      .where(and(eq(availability.matchId, m.id), inArray(availability.response, ["yes", "maybe"]), eq(membership.active, true))),
    db
      .select({ personId: lineupSlot.personId })
      .from(lineupSlot)
      .innerJoin(lineup, eq(lineup.id, lineupSlot.lineupId))
      .where(eq(lineup.matchId, m.id)),
    db.select().from(team).where(eq(team.id, m.teamId)),
    // Only championship matches have a match minimum to check.
    m.stage !== "local" ? loadMatchAppearances(db, m.teamId, { before: m.startsAt, excludeMatchId: m.id }) : null,
  ]);
  const inLineup = new Set(playing.map((r) => r.personId));
  const rules = resolveChampionshipRules(t);
  const stageRule = m.stage !== "local" ? stageRuleFor(rules, m.stage) : null;
  const matchDate = ymd(m.startsAt, t.timezone);
  const eligible = ({ person: p, membership: ms }: (typeof rows)[number]) => {
    const counts = stageRule ? countQualifyingMatches(appearances?.byPerson.get(p.id) ?? [], p.ratingType, stageRule) : null;
    return isCandidateEligible(
      {
        ntrp: p.ntrp,
        ratingType: p.ratingType,
        eligibilityStatus: ms.eligibilityStatus,
        onTennisLink: ms.onTennisLink,
        ustaExpires: ms.ustaExpires,
        stageQualifying: counts?.qualifying,
        stageRequired: counts?.required,
      },
      { teamLevel: t.level, matchDate, matchStage: m.stage, championshipRules: rules },
    );
  };
  return rows
    .filter((r) => !inLineup.has(r.person.id) && eligible(r))
    .sort((a, b) => (a.answer === b.answer ? a.person.name.localeCompare(b.person.name) : a.answer === "yes" ? -1 : 1))
    .map((r) => r.person);
}

export async function captainsOf(db: DB, teamId: string) {
  const rows = await db
    .select({ person })
    .from(membership)
    .innerJoin(person, eq(person.id, membership.personId))
    .where(and(eq(membership.teamId, teamId), inArray(membership.role, ["captain", "co-captain"]), eq(membership.active, true)));
  return rows.map((r) => r.person);
}

// ---------------------------------------------------------------------------
// Asking
// ---------------------------------------------------------------------------

function matchLine(m: Match, tz: string) {
  return `${shortWhen(m.startsAt, tz)} ${eventLine(m)}`;
}

export function composeAsk(opts: {
  team: Team;
  person: Person;
  matches: Match[];
  url: string;
  reminder: boolean;
}) {
  const { team: t, matches, url, reminder } = opts;
  const tz = t.timezone;
  const first = opts.person.name.split(" ")[0];
  const prefix = reminder ? "Reminder from " : "";
  const allMatches = matches.every((m) => m.kind === "match");
  const noun = allMatches ? "matches" : "events";
  let sms: string;
  if (matches.length === 1) {
    sms = `${prefix}Line Call Club (${t.name}): ${first}, can you play ${matchLine(matches[0], tz)}? Reply Y, N or M (if needed), or tap ${url}`;
  } else {
    sms =
      `${prefix}Line Call Club (${t.name}): ${first}, can you play?\n` +
      matches.map((m, i) => `${i + 1}) ${matchLine(m, tz)}`).join("\n") +
      `\nReply like 1Y 2N${matches.length > 2 ? " 3M" : ""}, or tap ${url}`;
  }
  if (!reminder) sms += "\nSTOP to opt out";

  const subject = `${reminder ? "Reminder: " : ""}${allMatches ? "Can you play?" : "Can you make it?"} ${t.name}${matches.length === 1 ? ` ${shortWhen(matches[0].startsAt, tz)}` : ` (${matches.length} ${noun})`}`;
  const email =
    `Hi ${first},\n\n${reminder ? "We still need your answer. " : ""}${allMatches ? "Can you play" : "Can you make"} these ${t.name} ${noun}?\n\n` +
    matches
      .map(
        (m) =>
          `${matchLine(m, tz)}${m.venue ? ` @ ${m.venue}` : ""}\n` +
          `  Yes: ${url}?m=${m.id}&a=yes\n  If needed: ${url}?m=${m.id}&a=maybe\n  No: ${url}?m=${m.id}&a=no`,
      )
      .join("\n\n") +
    `\n\nSee or change all your answers: ${url}\n`;
  const btn = (href: string, label: string, bg: string) =>
    `<a href="${href}" style="display:inline-block;padding:10px 16px;margin:4px 6px 4px 0;border-radius:8px;background:${bg};color:#fff;text-decoration:none;font-weight:600">${label}</a>`;
  const html =
    `<div style="font-family:system-ui,sans-serif;font-size:15px;color:#111">` +
    `<p>Hi ${escapeHtml(first)},</p><p>${reminder ? "We still need your answer. " : ""}${allMatches ? "Can you play" : "Can you make"} these <b>${escapeHtml(t.name)}</b> ${noun}?</p>` +
    matches
      .map(
        (m) =>
          `<div style="margin:16px 0;padding:12px;border:1px solid #ddd;border-radius:10px">` +
          `<div style="font-weight:600">${escapeHtml(matchLine(m, tz))}</div>` +
          (m.venue ? `<div style="color:#555">${escapeHtml(m.venue)}</div>` : "") +
          `<div style="margin-top:8px">${btn(`${url}?m=${m.id}&a=yes`, "Yes", "#15803d")}${btn(`${url}?m=${m.id}&a=maybe`, "If needed", "#b45309")}${btn(`${url}?m=${m.id}&a=no`, "No", "#b91c1c")}</div></div>`,
      )
      .join("") +
    `<p><a href="${url}">See or change all your answers</a></p></div>`;
  return { sms, subject, email, html };
}

type Question = { person: Person; matches: Match[]; reminder: boolean };

/** Send each player one question covering their matches. A null means nothing went out to that player. */
async function sendQuestions(db: DB, t: Team, questions: Question[], now: Date) {
  const links = await issueTokens(db, questions.map(({ person: p, matches }) => ({
    kind: "availability",
    personId: p.id,
    teamId: t.id,
    expiresAt: new Date(matches[matches.length - 1].startsAt.getTime() + 2 * DAY),
  })));
  return notifyAll(db, t.id, questions.map((q, i) => ({
    person: q.person,
    msg: {
      kind: q.reminder ? "reminder" : "ask",
      at: now,
      ...composeAsk({ team: t, ...q, url: responseUrl(links[i]) }),
      context: { type: "availability", matchIds: q.matches.map((m) => m.id) },
    },
  })));
}

/**
 * Claim first asks before sending them: the unique (match, person) row lets
 * only one overlapping run or duplicate submission ask about each match.
 * Returns the rows this call won.
 */
export async function claimAsks(db: DB, asks: { matchId: string; personId: string }[], now: Date) {
  if (!asks.length) return [];
  // Overlapping claims insert in the same order, so they can't deadlock.
  const order = (a: (typeof asks)[number]) => `${a.personId}:${a.matchId}`;
  return db
    .insert(availabilityRequest)
    .values(asks.map((a) => ({ ...a, sentAt: now })).sort((a, b) => (order(a) < order(b) ? -1 : 1)))
    .onConflictDoNothing()
    .returning({ id: availabilityRequest.id, matchId: availabilityRequest.matchId, personId: availabilityRequest.personId });
}

async function releaseAsks(db: DB, ids: string[]) {
  if (ids.length) await db.delete(availabilityRequest).where(inArray(availabilityRequest.id, ids));
}

async function activeMembers(db: DB, teamId: string) {
  const rows = await db
    .select({ person, membership })
    .from(membership)
    .innerJoin(person, eq(person.id, membership.personId))
    .where(and(eq(membership.teamId, teamId), eq(membership.active, true)))
    .orderBy(asc(person.name));
  return rows;
}

/** How a captain's send went: one outcome per message tried, and who had no channel that works. */
export type SendReport = { outcomes: Outcome[]; unreachable: string[] };

const canReach = (t: Team, p: Person) => channelsFor(p, deliveryMode(p.demo || t.demo)).length > 0;

/**
 * Who still has to be asked about which matches: the given ones, or by
 * default every scheduled match inside the team's ask window. Players who
 * already answered a match, or were asked about it, aren't included.
 */
async function openAsks(db: DB, teamId: string, opts: { matchIds?: string[]; now: Date }) {
  const { now } = opts;
  const [t] = await db.select().from(team).where(eq(team.id, teamId));
  if (!t) throw new Error("Team not found");
  const s = settingsOf(t);
  const matches = opts.matchIds?.length === 0 ? [] : await db
    .select()
    .from(match)
    .where(
      and(
        eq(match.teamId, teamId),
        eq(match.status, "scheduled"),
        gt(match.startsAt, now),
        opts.matchIds ? inArray(match.id, opts.matchIds) : lte(match.startsAt, new Date(now.getTime() + s.askDaysAhead * DAY)),
      ),
    )
    .orderBy(asc(match.startsAt));
  if (!matches.length) return { team: t, matches, targets: [] };

  const matchIds = matches.map((m) => m.id);
  const [answered, requested, members] = await Promise.all([
    db
      .select({ matchId: availability.matchId, personId: availability.personId })
      .from(availability)
      .where(inArray(availability.matchId, matchIds)),
    db
      .select({ matchId: availabilityRequest.matchId, personId: availabilityRequest.personId })
      .from(availabilityRequest)
      .where(inArray(availabilityRequest.matchId, matchIds)),
    activeMembers(db, teamId),
  ]);
  const skip = new Set([...answered, ...requested].map((r) => `${r.matchId}:${r.personId}`));
  const targets = members
    .map(({ person: p }) => ({ person: p, matches: matches.filter((m) => !skip.has(`${m.id}:${p.id}`)) }))
    .filter((x) => x.matches.length);
  return { team: t, matches, targets };
}

/** Every scheduled event of the team's, for asking about the rest of the season. */
export async function seasonEventIds(db: DB, teamId: string) {
  const rows = await db.select({ id: match.id }).from(match).where(and(eq(match.teamId, teamId), eq(match.status, "scheduled")));
  return rows.map((m) => m.id);
}

/** Detect changes in which people would be contacted about which events between review and send. */
function askReview(t: Team, targets: Awaited<ReturnType<typeof openAsks>>["targets"]) {
  const pairs = targets.filter((x) => canReach(t, x.person)).flatMap(({ person, matches }) =>
    matches.map((m) => [person.id, m.id, m.startsAt.getTime()]));
  return hashToken(JSON.stringify(pairs.sort()));
}

/** What askPlayers would send right now, for a captain to look over first. */
export async function askPlan(db: DB, teamId: string, opts: { matchIds?: string[]; now?: Date } = {}) {
  const { team: t, matches, targets } = await openAsks(db, teamId, { ...opts, now: opts.now ?? new Date() });
  return {
    /** Events in the range, asked about or not. */
    events: matches.length,
    ...(targets.length && { review: askReview(t, targets) }),
    ask: targets.filter((x) => canReach(t, x.person)).map((x) => ({ id: x.person.id, name: x.person.name, events: x.matches.length })),
    unreachable: targets.filter((x) => !canReach(t, x.person)).map((x) => x.person.name),
  };
}

/**
 * Send "can you play?" for the given matches (or, by default, every scheduled
 * match inside the team's ask window that hasn't been asked yet). Each player
 * gets ONE message covering all their unasked matches. Players who already
 * answered a match aren't asked about it.
 */
export async function askPlayers(db: DB, teamId: string, opts: { matchIds?: string[]; now?: Date; review?: string } = {}) {
  const now = opts.now ?? new Date();
  const { team: t, targets } = await openAsks(db, teamId, { ...opts, now });
  const report: SendReport = { outcomes: [], unreachable: [] };
  // A plan with nobody left to ask has no review key.
  if (opts.review !== undefined && opts.review !== (targets.length ? askReview(t, targets) : "")) {
    return { asked: 0, messages: 0, ...report, stale: true };
  }
  const reachable = targets.filter((x) => canReach(t, x.person));
  report.unreachable = targets.filter((x) => !canReach(t, x.person)).map((x) => x.person.name);

  const claimed = await claimAsks(db, reachable.flatMap((x) => x.matches.map((m) => ({ matchId: m.id, personId: x.person.id }))), now);
  const mine = new Set(claimed.map((c) => `${c.matchId}:${c.personId}`));
  const questions = reachable
    .map((x) => ({ person: x.person, matches: x.matches.filter((m) => mine.has(`${m.id}:${x.person.id}`)), reminder: false }))
    .filter((q) => q.matches.length);
  const sent = await sendQuestions(db, t, questions, now);
  report.outcomes = sent.map((r) => r?.status ?? "failed");
  // Where nothing went out, let the next run ask again.
  const failed = new Set(questions.filter((_, i) => !sent[i]).map((q) => q.person.id));
  await releaseAsks(db, claimed.filter((c) => failed.has(c.personId)).map((c) => c.id));

  const told = questions.filter((_, i) => sent[i]);
  return { asked: told.reduce((n, q) => n + q.matches.length, 0), messages: told.length, ...report, stale: false };
}

/** askPlayers for the scheduler, which only counts what it sent. */
export async function sendAsks(db: DB, teamId: string, opts: { matchIds?: string[]; now?: Date } = {}) {
  const { asked, messages } = await askPlayers(db, teamId, opts);
  return { asked, messages };
}

/**
 * A captain approves automatic requests and reminders for the team. It sends
 * the requests they just looked over, and the scheduler keeps going from
 * there. Nothing goes out, and it stays off, if the list has changed.
 */
export async function startAutoAsks(db: DB, teamId: string, opts: { review: string; now?: Date }) {
  const now = opts.now ?? new Date();
  const report = await askPlayers(db, teamId, { review: opts.review, now });
  if (!report.stale) {
    await db.update(team).set({ autoAsksSince: now }).where(and(eq(team.id, teamId), isNull(team.autoAsksSince)));
  }
  return report;
}

/** Players hear nothing more unless a captain sends it. Captains still get their own alerts. */
export async function stopAutoAsks(db: DB, teamId: string) {
  await db.update(team).set({ autoAsksSince: null }).where(eq(team.id, teamId));
}

type ReminderState = { id: string; remindersSent: number; lastRemindedAt: Date | null };

/** Matches an ask row only if no other reminder has touched it since `r` was read. */
function unchangedSince(r: ReminderState) {
  return and(
    eq(availabilityRequest.id, r.id),
    eq(availabilityRequest.remindersSent, r.remindersSent),
    r.lastRemindedAt ? eq(availabilityRequest.lastRemindedAt, r.lastRemindedAt) : isNull(availabilityRequest.lastRemindedAt),
  );
}

/** Undo a reminder claim whose message could not be sent, unless something else has since changed the row. */
async function releaseReminder(db: DB, r: ReminderState, claimed: { remindersSent: number; at: Date }) {
  await db
    .update(availabilityRequest)
    .set({ remindersSent: r.remindersSent, lastRemindedAt: r.lastRemindedAt })
    .where(
      and(
        eq(availabilityRequest.id, r.id),
        eq(availabilityRequest.remindersSent, claimed.remindersSent),
        eq(availabilityRequest.lastRemindedAt, claimed.at),
      ),
    );
}

/**
 * Whether a non-responder is due a reminder. At most two reminders:
 * one `firstReminderAfterHours` after the ask, and a final one inside
 * `finalReminderHoursBefore` the match. At most one a day.
 */
export function reminderDue(
  req: { sentAt: Date; remindersSent: number; lastRemindedAt: Date | null },
  startsAt: Date,
  s: TeamSettings,
  now: Date,
) {
  if (now >= startsAt) return false;
  if (req.remindersSent >= 2) return false;
  const last = req.lastRemindedAt ?? req.sentAt;
  // 20h, not 24h, so a reminder sent late in one day's send window can go
  // out at the same time the next day despite scheduler jitter.
  if (now.getTime() - last.getTime() < 20 * HOUR) return false;
  const inFinalWindow = now.getTime() >= startsAt.getTime() - s.finalReminderHoursBefore * HOUR;
  if (req.remindersSent === 0 && now.getTime() - req.sentAt.getTime() >= s.firstReminderAfterHours * HOUR) return true;
  if (inFinalWindow) return true;
  return false;
}

/** Remind only players who haven't answered. One message per player. */
export async function sendReminders(db: DB, teamId: string, now = new Date()) {
  const [t] = await db.select().from(team).where(eq(team.id, teamId));
  const s = settingsOf(t);
  const rows = await db
    .select({ req: availabilityRequest, match, person })
    .from(availabilityRequest)
    .innerJoin(match, eq(match.id, availabilityRequest.matchId))
    .innerJoin(person, eq(person.id, availabilityRequest.personId))
    .innerJoin(membership, and(eq(membership.personId, person.id), eq(membership.teamId, teamId)))
    .leftJoin(
      availability,
      and(eq(availability.matchId, availabilityRequest.matchId), eq(availability.personId, availabilityRequest.personId)),
    )
    .where(
      and(
        eq(match.teamId, teamId),
        eq(match.status, "scheduled"),
        gt(match.startsAt, now),
        isNull(availability.id),
        eq(membership.active, true),
      ),
    )
    .orderBy(asc(match.startsAt));

  const due = rows.filter((r) => canReach(t, r.person) && reminderDue(r.req, r.match.startsAt, s, now));
  if (!due.length) return { messages: 0 };
  // Claim each ask row by compare-and-set, so an overlapping run (or a
  // captain's Remind now) that already reminded about it skips it.
  const claimed = await db
    .update(availabilityRequest)
    .set({ remindersSent: sql`${availabilityRequest.remindersSent} + 1`, lastRemindedAt: now })
    .where(claimable(db, availabilityRequest, due.map((r) => unchangedSince(r.req))))
    .returning({ id: availabilityRequest.id });
  const mine = new Set(claimed.map((c) => c.id));
  const groups = [...Map.groupBy(due.filter((r) => mine.has(r.req.id)), (r) => r.person.id).values()];
  const sent = await sendQuestions(db, t, groups.map((g) => ({ person: g[0].person, matches: g.map((r) => r.match), reminder: true })), now);
  for (const { req } of groups.filter((_, i) => !sent[i]).flat()) {
    await releaseReminder(db, req, { remindersSent: req.remindersSent + 1, at: now });
  }
  return { messages: sent.filter(Boolean).length };
}

/**
 * NCT 5.1.5: a default 48+ hours ahead avoids court fees, so alert captains
 * `captainAlertHoursBefore` the match if the lineup isn't published and full.
 */
export async function sendCaptainAlerts(db: DB, teamId: string, now = new Date()) {
  const [t] = await db.select().from(team).where(eq(team.id, teamId));
  const s = settingsOf(t);
  const soon = await db
    .select()
    .from(match)
    .where(
      and(
        eq(match.teamId, teamId),
        eq(match.status, "scheduled"),
        gt(match.startsAt, now),
        lte(match.startsAt, new Date(now.getTime() + s.captainAlertHoursBefore * HOUR)),
        isNull(match.captainAlertedAt),
        eq(match.kind, "match"),
      ),
    );
  let alerts = 0;
  for (const m of soon) {
    const [l] = await db.select().from(lineup).where(eq(lineup.matchId, m.id));
    const slots = l
      ? await db.select().from(lineupSlot).where(eq(lineupSlot.lineupId, l.id))
      : [];
    const filled = slots.filter((x) => x.confirmation !== "declined").length;
    const needed = totalSlots(getFormat(t.formatKey));
    if (l?.publishedAt && filled >= needed) continue;
    const counts = await answerCounts(db, m.id);
    // Claim the alert first so an overlapping run doesn't send it again.
    const [claim] = await db
      .update(match)
      .set({ captainAlertedAt: now })
      .where(and(eq(match.id, m.id), isNull(match.captainAlertedAt)))
      .returning({ id: match.id });
    if (!claim) continue;
    const link = `${appUrl()}/teams/${t.id}/lineup/${m.id}`;
    const status = !l?.publishedAt ? "the lineup isn't published yet" : `only ${filled} of ${needed} spots are filled`;
    await alertCaptains(db, t.id, {
      sms: `Line Call Club: ${shortWhen(m.startsAt, t.timezone)} vs ${m.opponent}: ${status}. ${counts.yes} yes, ${counts.maybe} if needed, ${counts.none} no answer. ${link}`,
      subject: `Lineup needs attention: ${shortWhen(m.startsAt, t.timezone)} vs ${m.opponent}`,
      email: `For ${shortWhen(m.startsAt, t.timezone)} vs ${m.opponent}, ${status}.\n\n${counts.yes} yes, ${counts.maybe} if needed, ${counts.no} no, ${counts.none} no answer.\n\nA full default 48+ hours ahead avoids court fees (NCT 5.1.5).\n\n${link}`,
    });
    alerts++;
  }
  return { alerts };
}

export async function answerCounts(db: DB, matchId: string) {
  const [m] = await db.select().from(match).where(eq(match.id, matchId));
  const members = await db
    .select({ id: membership.personId })
    .from(membership)
    .where(and(eq(membership.teamId, m.teamId), eq(membership.active, true)));
  const answers = await db.select().from(availability).where(eq(availability.matchId, matchId));
  const memberIds = new Set(members.map((x) => x.id));
  const mine = answers.filter((a) => memberIds.has(a.personId));
  const c = { yes: 0, maybe: 0, no: 0, none: 0 };
  for (const a of mine) c[a.response]++;
  c.none = memberIds.size - mine.length;
  return c;
}

/**
 * Automated asks, reminders and captain alerts go out only between these
 * local hours (start inclusive, end exclusive) in each team's time zone, so a
 * scheduler that runs every 15 minutes never texts anyone overnight. Work that
 * falls due outside the window waits for the first run after it opens.
 * Captain-triggered sends and scheduled broadcasts are not held.
 */
export const SEND_WINDOW = { startHour: 9, endHour: 20 } as const;

export function inSendWindow(now: Date, timezone: string) {
  const hour = inTz(now, timezone).getHours();
  return hour >= SEND_WINDOW.startHour && hour < SEND_WINDOW.endHour;
}

/**
 * Everything the scheduler does, for every team. Players hear from it only
 * once a captain has approved that (startAutoAsks). Called by the scheduled
 * route every 15 minutes; overlapping runs are safe because every send is
 * claimed first. `ignoreSendWindow` is for the local Outbox tool only.
 */
export async function runScheduled(db: DB, now = new Date(), opts: { ignoreSendWindow?: boolean } = {}) {
  const teams = await db.select({ id: team.id, timezone: team.timezone, autoAsksSince: team.autoAsksSince }).from(team);
  const out = { teams: teams.length, outsideWindow: 0, asked: 0, askMessages: 0, reminders: 0, captainAlerts: 0 };
  for (const t of teams) {
    if (!opts.ignoreSendWindow && !inSendWindow(now, t.timezone)) {
      out.outsideWindow++;
      continue;
    }
    if (t.autoAsksSince) {
      const a = await sendAsks(db, t.id, { now });
      const r = await sendReminders(db, t.id, now);
      out.asked += a.asked;
      out.askMessages += a.messages;
      out.reminders += r.messages;
    }
    const c = await sendCaptainAlerts(db, t.id, now);
    out.captainAlerts += c.alerts;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Inbound SMS
// ---------------------------------------------------------------------------

const HELP = "Line Call Club: reply Y, N or M to the latest question, or 1Y 2N when several matches are listed. STOP to opt out.";

/**
 * Handle an inbound text. Matched by phone number to the person, and to the
 * most recent question we sent them. Returns the text to reply with (or null).
 */
export async function handleInboundSms(db: DB, from: string, body: string, now = new Date()): Promise<string | null> {
  // Demo people are made up; a real text never answers for them.
  const people = await db.select().from(person).where(and(eq(person.phone, from), eq(person.demo, false)));
  const p = people[0];
  const parsed = parseSmsReply(body);
  const log = async (outcome: string) =>
    db.insert(inboundMessage).values({ from, body, personId: p?.id ?? null, outcome });

  if (!p) {
    await log("unknown-number");
    return null;
  }
  if (parsed.kind === "stop") {
    await db.update(person).set({ smsOptOut: true }).where(and(eq(person.phone, from), eq(person.demo, false)));
    await log("stop");
    return null; // carrier/Twilio sends the opt-out confirmation
  }
  if (parsed.kind === "start") {
    await db.update(person).set({ smsOptOut: false }).where(and(eq(person.phone, from), eq(person.demo, false)));
    await log("start");
    return "Line Call Club: you're opted back in to texts.";
  }
  if (parsed.kind === "help") {
    await log("help");
    return HELP;
  }

  const [last] = await db
    .select()
    .from(delivery)
    .where(
      and(
        eq(delivery.to, from),
        eq(delivery.channel, "sms"),
        inArray(delivery.kind, ["ask", "reminder", "lineup"]),
        gte(delivery.createdAt, new Date(now.getTime() - 21 * DAY)),
      ),
    )
    .orderBy(desc(delivery.createdAt))
    .limit(1);

  if (parsed.kind === "unknown" || !last?.context) {
    await log(last?.context ? "unparsed" : "no-open-question");
    return last?.context ? `Sorry, I didn't get that. ${HELP}` : null;
  }

  const ctxMatches = await db.select().from(match).where(inArray(match.id, last.context.matchIds));
  const ordered = last.context.matchIds
    .map((id) => ctxMatches.find((m) => m.id === id))
    .filter((m): m is Match => !!m);
  const [t] = ordered.length ? await db.select().from(team).where(eq(team.id, ordered[0].teamId)) : [];
  if (!t) {
    await log("match-missing");
    return null;
  }

  // Resolve which match each answer is for.
  const pairs: { m: Match; reply: Reply }[] = [];
  for (const a of parsed.answers) {
    if (a.index === null) {
      if (ordered.length !== 1) {
        await log("ambiguous");
        return `Which match? Reply like ${ordered.map((_, i) => `${i + 1}Y`).join(" ")} (${ordered
          .map((m, i) => `${i + 1}) ${shortWhen(m.startsAt, t.timezone)}`)
          .join(", ")}).`;
      }
      pairs.push({ m: ordered[0], reply: a.reply });
    } else {
      const m = ordered[a.index - 1];
      if (!m) {
        await log("bad-index");
        return `There's no match #${a.index}. Reply with 1 to ${ordered.length}.`;
      }
      pairs.push({ m, reply: a.reply });
    }
  }

  if (last.context.type === "lineup") {
    const { m, reply } = pairs[0];
    if (m.status === "cancelled") {
      await log("match-cancelled");
      return "That match was cancelled, so no confirmation is needed.";
    }
    if (reply === "maybe") {
      await log("lineup-maybe");
      return "Please reply Y to confirm your spot or N if you can't make it.";
    }
    const r = await setSlotConfirmation(db, m.id, p.id, reply === "yes" ? "confirmed" : "declined", "sms");
    await log(`lineup-${reply}`);
    if (!r) return "You're not in the lineup for that match anymore.";
    return reply === "yes"
      ? r.reconfirmed
        ? `Confirmed: ${r.line} on ${shortWhen(m.startsAt, t.timezone)} vs ${m.opponent}. Your captain has been told you're back in.`
        : `Confirmed: ${r.line} on ${shortWhen(m.startsAt, t.timezone)} vs ${m.opponent}. See you there!`
      : `Thanks for letting us know. Your captain has been told you can't make ${shortWhen(m.startsAt, t.timezone)}.`;
  }

  const activePairs = pairs.filter(({ m }) => m.status !== "cancelled");
  if (!activePairs.length) {
    await log("match-cancelled");
    return "That event was cancelled, so no answer is needed.";
  }
  for (const { m, reply } of activePairs) {
    await recordResponse(db, { matchId: m.id, personId: p.id, response: reply, source: "sms" });
  }
  await log("answered");
  const spots = await playerSpots(db, p.id, activePairs.map(({ m }) => m.id));
  const notes = activePairs.flatMap(({ m, reply }) => {
    const spot = spots.get(m.id);
    const note = needsCaptain(spot, reply) || (reply === "no" && spot?.state === "gave-up") ? spotNote(spot, reply) : null;
    return note ? [` ${activePairs.length > 1 ? `${shortWhen(m.startsAt, t.timezone)}: ` : ""}${note.replaceAll("’", "'")}.`] : [];
  });
  return (
    "Got it: " +
    activePairs.map(({ m, reply }) => `${shortWhen(m.startsAt, t.timezone)} ${ANSWER_LABEL[reply]}`).join("; ") +
    `.${notes.join("")} Text again anytime to change.`
  );
}

/** Player confirms or declines their published lineup spot. */
export async function setSlotConfirmation(
  db: DB,
  matchId: string,
  personId: string,
  confirmation: "confirmed" | "declined",
  source: Source,
) {
  const result = await db.transaction(async (tx) => {
    // Serialize with lineup edits/publishes so confirmations are never lost across line moves.
    const [m] = await tx.select({ id: match.id }).from(match).where(eq(match.id, matchId)).for("update");
    if (!m) return null;

    const [row] = await tx
      .select({ slot: lineupSlot, lineup })
      .from(lineupSlot)
      .innerJoin(lineup, eq(lineup.id, lineupSlot.lineupId))
      .where(and(eq(lineup.matchId, matchId), eq(lineupSlot.personId, personId)));
    if (!row) return null;

    let alert: "dropout" | "reconfirm" | null = null;
    if (row.slot.confirmation !== confirmation) {
      await tx.update(lineupSlot).set({ confirmation }).where(eq(lineupSlot.id, row.slot.id));
      await writeResponse(tx, {
        matchId,
        personId,
        response: confirmation === "declined" ? "no" : "yes",
        source,
      });
      if (row.lineup.publishedAt) {
        if (confirmation === "declined") alert = "dropout";
        else if (row.slot.confirmation === "declined" && confirmation === "confirmed") alert = "reconfirm";
      }
    } else {
      // The captain may have recorded this same answer. A player explicitly
      // agreeing to it makes it their own, so Undo can't take it back.
      await tx.update(availability).set({ source, respondedAt: new Date() }).where(and(
        eq(availability.matchId, matchId), eq(availability.personId, personId),
        eq(availability.response, confirmation === "declined" ? "no" : "yes"), eq(availability.source, "captain"),
      ));
    }
    return { line: row.slot.line, alert };
  });
  if (!result) return null;
  if (result.alert === "dropout") {
    await alertCaptainsOfDropout(db, matchId, personId, result.line);
  } else if (result.alert === "reconfirm") {
    await alertCaptainsOfReconfirm(db, matchId, personId, result.line);
  }
  return { line: result.line, reconfirmed: result.alert === "reconfirm" };
}

/**
 * A captain's Remind now skips players asked or nudged this recently. Long
 * enough to absorb double-taps and resubmitted forms, short enough not to
 * block a deliberate second nudge.
 */
export const REMIND_NOW_COOLDOWN_MS = 10 * 60_000;

type Named = { id: string; name: string };

/**
 * Who a captain's request about one event would reach right now, for them to
 * look over first. Someone never asked gets a first request, the rest a
 * reminder. `ifNeeded` and unanswered players are kept apart because asking
 * the first group again is the captain's choice.
 */
export async function requestPlan(db: DB, teamId: string, matchId: string, now = new Date()) {
  const [[t], [m], answers, asks, members] = await Promise.all([
    db.select().from(team).where(eq(team.id, teamId)),
    db.select().from(match).where(and(eq(match.id, matchId), eq(match.teamId, teamId))),
    db.select().from(availability).where(eq(availability.matchId, matchId)),
    db.select().from(availabilityRequest).where(eq(availabilityRequest.matchId, matchId)),
    activeMembers(db, teamId),
  ]);
  if (!t || !m || m.startsAt <= now || m.status !== "scheduled") return null;
  const plan = { first: [] as Named[], again: [] as Named[], ifNeeded: [] as (Named & { asked: boolean })[], justAsked: [] as string[], unreachable: [] as Named[] };
  for (const { person: p } of members) {
    const a = answers.find((x) => x.personId === p.id);
    if (a && a.response !== "maybe") continue;
    const req = asks.find((x) => x.personId === p.id);
    if (!canReach(t, p)) {
      if (!a) plan.unreachable.push({ id: p.id, name: p.name });
    } else if (req && (req.lastRemindedAt ?? req.sentAt).getTime() > now.getTime() - REMIND_NOW_COOLDOWN_MS) {
      if (!a) plan.justAsked.push(p.name);
    } else if (a) plan.ifNeeded.push({ id: p.id, name: p.name, asked: !!req });
    else plan[req ? "again" : "first"].push({ id: p.id, name: p.name });
  }
  return plan;
}

/**
 * Captain-triggered nudge for one event: everyone who hasn't answered (plus
 * "if needed" answers when includeMaybe), or just the given people. Players
 * never asked get the normal ask; the rest get a reminder. Players asked or
 * nudged within REMIND_NOW_COOLDOWN_MS are skipped.
 */
export async function nudgePlayers(
  db: DB,
  teamId: string,
  matchId: string,
  opts: { personIds?: string[]; includeMaybe?: boolean; now?: Date; reviewedStart?: string } = {},
) {
  const now = opts.now ?? new Date();
  const [t] = await db.select().from(team).where(eq(team.id, teamId));
  const [m] = await db.select().from(match).where(and(eq(match.id, matchId), eq(match.teamId, teamId)));
  const report: SendReport = { outcomes: [], unreachable: [] };
  if (!t || !m || m.startsAt <= now || m.status !== "scheduled") return { messages: 0, ...report };
  if (opts.reviewedStart !== undefined && opts.reviewedStart !== m.startsAt.toISOString()) return { messages: 0, ...report, stale: true };
  const answers = await db.select().from(availability).where(eq(availability.matchId, m.id));
  const asks = await db.select().from(availabilityRequest).where(eq(availabilityRequest.matchId, m.id));
  const targets: { person: Person; req?: (typeof asks)[number] }[] = [];
  for (const { person: p } of await activeMembers(db, teamId)) {
    if (opts.personIds && !opts.personIds.includes(p.id)) continue;
    const a = answers.find((x) => x.personId === p.id);
    if (a && !(opts.includeMaybe && a.response === "maybe")) continue;
    if (!canReach(t, p)) report.unreachable.push(p.name);
    else targets.push({ person: p, req: asks.find((x) => x.personId === p.id) });
  }

  // Claim before sending. An ask row is claimed only if this player wasn't
  // asked or nudged within the cooldown; a missing one is claimed by
  // inserting it. Either way a double-tap or resubmission sends once.
  const cutoff = new Date(now.getTime() - REMIND_NOW_COOLDOWN_MS);
  const asked = targets.flatMap((x) => (x.req ? [x.req.id] : []));
  const again = asked.length
    ? await db
        .update(availabilityRequest)
        .set({ lastRemindedAt: now })
        .where(claimable(db, availabilityRequest, [and(
          inArray(availabilityRequest.id, asked),
          or(
            and(isNull(availabilityRequest.lastRemindedAt), lte(availabilityRequest.sentAt, cutoff)),
            lte(availabilityRequest.lastRemindedAt, cutoff),
          ),
        )]))
        .returning({ id: availabilityRequest.id, personId: availabilityRequest.personId })
    : [];
  const first = await claimAsks(db, targets.filter((x) => !x.req).map((x) => ({ matchId: m.id, personId: x.person.id })), now);
  const mine = new Set([...again, ...first].map((c) => c.personId));
  const claimed = targets.filter((x) => mine.has(x.person.id));

  const sent = await sendQuestions(db, t, claimed.map((x) => ({ person: x.person, matches: [m], reminder: !!x.req })), now);
  report.outcomes = sent.map((r) => r?.status ?? "failed");
  // Where nothing went out, put the row back so the captain can try again.
  const failed = claimed.filter((_, i) => !sent[i]);
  for (const { req } of failed) {
    if (!req) continue;
    await db
      .update(availabilityRequest)
      .set({ lastRemindedAt: req.lastRemindedAt })
      .where(and(eq(availabilityRequest.id, req.id), eq(availabilityRequest.lastRemindedAt, now)));
  }
  const failedIds = new Set(failed.map((x) => x.person.id));
  await releaseAsks(db, first.filter((c) => failedIds.has(c.personId)).map((c) => c.id));
  return { messages: sent.filter(Boolean).length, ...report };
}

/** nudgePlayers, returning only how many messages went out. */
export async function remindNow(...args: Parameters<typeof nudgePlayers>) {
  const { messages } = await nudgePlayers(...args);
  return { messages };
}
