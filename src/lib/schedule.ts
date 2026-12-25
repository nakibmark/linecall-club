import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { DB } from "@/db";
import {
  availability,
  availabilityRequest,
  broadcast,
  broadcastRecipient,
  lineup,
  lineupNotice,
  lineupSlot,
  match,
  membership,
  person,
  responseToken,
  team,
  type EventKind,
  type Match,
  type MatchStage,
  type Person,
  type Response,
  type Team,
} from "@/db/schema";
import { eventOnTeam } from "./guards";
import { eventLine, eventName, eventTimesError } from "./events";
import { claimAsks, issueTokens, responseUrl, settingsOf } from "./availability";
import { answerButtons, composeEmail } from "./messaging/email";
import { notifyAll, type Outgoing } from "./messaging/notify";
import type { Outcome } from "./messaging/outcomes";
import { inTz, shortWhen } from "./time";
import { hashToken } from "./tokens";
import { format } from "date-fns";

const DAY = 86400_000;

export type EventUpdateInput = {
  kind: EventKind;
  stage?: MatchStage;
  title: string | null;
  opponent: string;
  homeAway: "home" | "away";
  venue: string | null;
  notes: string | null;
  priceCents: number | null;
  priceNote: string | null;
  capacity: number | null;
  leader: string | null;
  startsAt: Date;
  endsAt: Date | null;
  status: "scheduled" | "played" | "cancelled";
};

export type ScheduleChangeKind = "none" | "cancelled" | "rescheduled" | "location" | "reopened";

export const STALE_EVENT_ERROR = "Nothing was saved because the event changed first";

/** Everything a captain can edit. A new field in EventUpdateInput has to be added here to compile. */
const EDITABLE = {
  kind: true, title: true, opponent: true, homeAway: true, venue: true, notes: true, priceCents: true, priceNote: true,
  capacity: true, leader: true, startsAt: true, endsAt: true, status: true, stage: true,
} satisfies Record<keyof EventUpdateInput, true>;

/**
 * Identifies what a captain saw when they opened an event, so an edit based on
 * something older can be turned away. It's made from the editable fields, not
 * kept in a column: the scheduler also writes to matches (`captainAlertedAt`),
 * and that shouldn't get in the way of someone's edit.
 */
export function eventVersion(m: Pick<Match, keyof EventUpdateInput>) {
  return hashToken(JSON.stringify((Object.keys(EDITABLE) as (keyof EventUpdateInput)[]).map((k) => m[k] ?? null)));
}

export type ScheduleChangeResult =
  | { ok: false; error: string; stale?: boolean }
  | {
      ok: true;
      change: ScheduleChangeKind;
      notified: number;
      outcomes: Outcome[];
    };

type PublishedSlotInfo = {
  line: string;
  position: number;
  confirmation: "pending" | "confirmed" | "declined";
  partnerName: string | null;
};

type AffectedRecipient = {
  person: Person;
  answer: Response | null;
  wasAsked: boolean;
  slot: PublishedSlotInfo | null;
};

type ChangeAnalysis = {
  change: ScheduleChangeKind;
  notify: boolean;
  startChanged: boolean;
  endChanged: boolean;
  locationChanged: boolean;
  suppressReminders: boolean;
  resetCaptainAlert: boolean;
  resetConfirmations: boolean;
  revokeLineupTokens: boolean;
  skipPendingNotices: boolean;
  unscheduleRsvpBroadcasts: boolean;
};

const ANSWER_TEXT: Record<Response, string> = {
  yes: "Yes",
  maybe: "If needed",
  no: "No",
};

function normVenue(v: string | null | undefined) {
  return (v ?? "").trim();
}

function whereLabel(m: Pick<Match, "kind" | "homeAway" | "venue">) {
  if (m.venue) return ` @ ${m.venue}`;
  if (m.kind === "match") return ` (${m.homeAway})`;
  return "";
}

function locationDisplay(m: Pick<Match, "kind" | "homeAway" | "venue">) {
  if (m.venue) {
    return m.kind === "match" ? `${m.venue} (${m.homeAway})` : m.venue;
  }
  return m.kind === "match" ? (m.homeAway === "home" ? "Home" : "Away") : "Location TBD";
}

function timeRange(m: Pick<Match, "startsAt" | "endsAt">, tz: string) {
  const base = shortWhen(m.startsAt, tz);
  if (!m.endsAt) return base;
  return `${base}–${format(inTz(m.endsAt, tz), "h:mma").toLowerCase()}`;
}

export function classifyScheduleChange(before: Match, after: Match, now: Date): ChangeAnalysis {
  const wasUpcoming = before.startsAt > now;
  const isUpcoming = after.startsAt > now;
  const startChanged = before.startsAt.getTime() !== after.startsAt.getTime();
  const endChanged = (before.endsAt?.getTime() ?? null) !== (after.endsAt?.getTime() ?? null);
  const locationChanged =
    normVenue(before.venue) !== normVenue(after.venue) ||
    (after.kind === "match" && before.homeAway !== after.homeAway);

  if (before.status !== "cancelled" && after.status === "cancelled") {
    return {
      change: "cancelled",
      notify: wasUpcoming,
      startChanged,
      endChanged,
      locationChanged,
      suppressReminders: true,
      resetCaptainAlert: true,
      resetConfirmations: false,
      revokeLineupTokens: true,
      skipPendingNotices: true,
      unscheduleRsvpBroadcasts: true,
    };
  }

  if (before.status === "cancelled" && after.status === "scheduled") {
    return {
      change: "reopened",
      notify: isUpcoming,
      startChanged,
      endChanged,
      locationChanged,
      suppressReminders: true,
      resetCaptainAlert: true,
      resetConfirmations: true,
      revokeLineupTokens: true,
      skipPendingNotices: true,
      unscheduleRsvpBroadcasts: false,
    };
  }

  if (after.status === "played") {
    return {
      change: "none",
      notify: false,
      startChanged,
      endChanged,
      locationChanged,
      suppressReminders: true,
      resetCaptainAlert: false,
      resetConfirmations: false,
      revokeLineupTokens: false,
      skipPendingNotices: false,
      unscheduleRsvpBroadcasts: true,
    };
  }

  if (before.status === "scheduled" && after.status === "scheduled") {
    if (startChanged) {
      return {
        change: "rescheduled",
        notify: wasUpcoming || isUpcoming,
        startChanged,
        endChanged,
        locationChanged,
        suppressReminders: true,
        resetCaptainAlert: true,
        resetConfirmations: true,
        revokeLineupTokens: true,
        skipPendingNotices: true,
        unscheduleRsvpBroadcasts: false,
      };
    }
    if (locationChanged || endChanged) {
      return {
        change: "location",
        notify: wasUpcoming || isUpcoming,
        startChanged: false,
        endChanged,
        locationChanged,
        suppressReminders: false,
        resetCaptainAlert: false,
        resetConfirmations: false,
        revokeLineupTokens: false,
        skipPendingNotices: false,
        unscheduleRsvpBroadcasts: false,
      };
    }
  }

  return {
    change: "none",
    notify: false,
    startChanged,
    endChanged,
    locationChanged,
    suppressReminders: false,
    resetCaptainAlert: false,
    resetConfirmations: false,
    revokeLineupTokens: false,
    skipPendingNotices: false,
    unscheduleRsvpBroadcasts: false,
  };
}

async function loadAffectedRecipients(
  tx: Parameters<Parameters<DB["transaction"]>[0]>[0],
  teamId: string,
  matchId: string,
  includeNoResponders: boolean,
): Promise<{ recipients: AffectedRecipient[]; lineupId: string | null; lineupPublished: boolean }> {
  // One at a time: a transaction has a single connection.
  const members = await tx
    .select({ person })
    .from(membership)
    .innerJoin(person, eq(person.id, membership.personId))
    .where(and(eq(membership.teamId, teamId), eq(membership.active, true)))
    .orderBy(asc(person.name));
  const answers = await tx.select().from(availability).where(eq(availability.matchId, matchId));
  const reqs = await tx
    .select({ personId: availabilityRequest.personId })
    .from(availabilityRequest)
    .where(eq(availabilityRequest.matchId, matchId));
  const rsvpBroadcasts = await tx
    .select({ personId: broadcastRecipient.personId })
    .from(broadcastRecipient)
    .innerJoin(broadcast, eq(broadcast.id, broadcastRecipient.broadcastId))
    .where(and(eq(broadcast.teamId, teamId), eq(broadcast.kind, "rsvp"), eq(broadcast.matchId, matchId)));
  const [l] = await tx.select().from(lineup).where(eq(lineup.matchId, matchId));

  const lineupPublished = !!l?.publishedAt;
  const slots = l && lineupPublished ? await tx.select().from(lineupSlot).where(eq(lineupSlot.lineupId, l.id)) : [];
  const personById = new Map(members.map((m) => [m.person.id, m.person]));
  const answerByPerson = new Map(answers.map((a) => [a.personId, a.response]));
  const askedIds = new Set([...reqs.map((r) => r.personId), ...rsvpBroadcasts.map((r) => r.personId)]);
  const slotByPerson = new Map<string, PublishedSlotInfo>();

  for (const s of slots) {
    const partnerSlot = s.line.startsWith("D")
      ? slots.find((o) => o.line === s.line && o.personId !== s.personId)
      : undefined;
    slotByPerson.set(s.personId, {
      line: s.line,
      position: s.position,
      confirmation: s.confirmation,
      partnerName: partnerSlot ? (personById.get(partnerSlot.personId)?.name ?? null) : null,
    });
  }

  const recipients: AffectedRecipient[] = [];
  for (const { person: p } of members) {
    const answer = answerByPerson.get(p.id) ?? null;
    const wasAsked = askedIds.has(p.id);
    const rawSlot = slotByPerson.get(p.id) ?? null;
    const activeSlot = rawSlot && rawSlot.confirmation !== "declined" ? rawSlot : null;

    if (includeNoResponders) {
      if (activeSlot || answer !== null || wasAsked) {
        recipients.push({ person: p, answer, wasAsked, slot: activeSlot });
      }
    } else {
      const affected =
        !!activeSlot ||
        answer === "yes" ||
        answer === "maybe" ||
        (wasAsked && answer !== "no");
      if (affected) {
        recipients.push({ person: p, answer, wasAsked, slot: activeSlot });
      }
    }
  }

  return { recipients, lineupId: l?.id ?? null, lineupPublished };
}

async function sendScheduleNotices(
  db: DB,
  t: Team,
  before: Match,
  after: Match,
  analysis: ChangeAnalysis,
  recipients: AffectedRecipient[],
  now: Date,
): Promise<{ notified: number; outcomes: Outcome[] }> {
  const tz = t.timezone;
  const oldWhen = timeRange(before, tz);
  const newWhen = timeRange(after, tz);
  const s = settingsOf(t);
  const reAskInWindow =
    (analysis.change === "rescheduled" || analysis.change === "reopened") &&
    after.status === "scheduled" &&
    after.startsAt > now &&
    after.startsAt.getTime() <= now.getTime() + s.askDaysAhead * DAY;

  // A cancellation has nothing left to answer.
  const expiresAt = new Date(Math.max(after.startsAt.getTime(), now.getTime()) + 2 * DAY);
  const links = analysis.change === "cancelled" ? [] : await issueTokens(db, recipients.map(({ person: p, slot }) =>
    slot
      ? { kind: "lineup", personId: p.id, teamId: t.id, matchId: after.id, expiresAt }
      : { kind: "availability", personId: p.id, teamId: t.id, expiresAt },
  ));

  function compose({ person: p, answer, slot }: AffectedRecipient, link: string | undefined): Omit<Outgoing, "at"> {
    const first = p.name.split(" ")[0];
    const partner = slot?.partnerName ? ` with ${slot.partnerName}` : "";
    if (link === undefined) {
      return {
        kind: "other",
        sms: `Line Call Club (${t.name}): cancelled — ${oldWhen} ${eventLine(before)}.`,
        subject: `Cancelled: ${oldWhen} ${eventName(before)}`,
        ...composeEmail([
          `Hi ${first},`,
          `${eventLine(before)} on ${oldWhen}${whereLabel(before)} has been cancelled.`,
          slot ? `You were scheduled to play ${slot.line}${partner}.` : "",
        ]),
      };
    }
    const url = responseUrl(link);
    if (analysis.change === "rescheduled" || analysis.change === "reopened") {
      const where = whereLabel(after);
      const intro =
        analysis.change === "reopened"
          ? `${eventLine(after)} is back on for ${newWhen}${where}.`
          : `${eventLine(after)} moved from ${oldWhen} to ${newWhen}${where}.`;
      const smsIntro =
        analysis.change === "reopened"
          ? `${eventName(after)} is back on for ${newWhen}${where}.`
          : `${eventName(after)} moved from ${oldWhen} to ${newWhen}${where}.`;
      const subjectPrefix = analysis.change === "reopened" ? "Back on the schedule" : "Rescheduled";

      if (slot) {
        return {
          kind: "lineup",
          context: { type: "lineup", matchIds: [after.id] },
          sms: `Line Call Club (${t.name}): ${smsIntro} You're on ${slot.line}${partner} — reply Y to re-confirm or N if you can't make it: ${url}`,
          subject: `${subjectPrefix}: ${newWhen} ${eventName(after)} (${slot.line})`,
          ...composeEmail([
            `Hi ${first},`,
            intro,
            `You're on ${slot.line}${partner}. Please re-confirm for the updated schedule:`,
            { buttons: [{ label: "Confirm", href: `${url}?a=yes`, primary: true }, { label: "Can't make it", href: `${url}?a=no` }] },
          ]),
        };
      }
      return {
        kind: "ask",
        context: { type: "availability", matchIds: [after.id] },
        sms: `Line Call Club (${t.name}): ${smsIntro} Reply Y, N or M for the new time, or tap ${url}`,
        subject: `${subjectPrefix}: ${newWhen} ${eventName(after)}`,
        ...composeEmail([
          `Hi ${first},`,
          intro,
          answer
            ? `Your current answer is ${ANSWER_TEXT[answer]}, and you can change it here:`
            : after.kind === "match" ? "Can you play?" : "Can you make it?",
          { buttons: answerButtons(url, after.id) },
        ]),
      };
    }
    // Location or end-time update (start time unchanged).
    const details: string[] = [];
    if (analysis.locationChanged) {
      details.push(`Location is now ${locationDisplay(after)}`);
    }
    if (analysis.endChanged) {
      details.push(`time is now ${newWhen}`);
    }
    const changeText = details.join("; ");
    const update = slot
      ? { label: "View or update your confirmation", href: url }
      : { label: "Update your availability if needed", href: `${url}?m=${after.id}` };
    return {
      kind: "other",
      sms: `Line Call Club (${t.name}): update for ${newWhen} ${eventName(after)} — ${changeText}. ${url}`,
      subject: `Schedule update: ${newWhen} ${eventName(after)}`,
      ...composeEmail([`Hi ${first},`, `${eventLine(after)} on ${newWhen} has been updated: ${changeText}.`, { buttons: [update] }]),
    };
  }

  const sent = await notifyAll(db, t.id, recipients.map((r, i) => ({ person: r.person, msg: { ...compose(r, links[i]), at: now } })));
  const outcomes = sent.map((r): Outcome => r?.status ?? "failed");
  const told = recipients.filter((_, i) => outcomes[i] === "sent" || outcomes[i] === "outbox");
  // If a rescheduled/reopened event is already inside the ask window and the
  // player hasn't answered yet, start a fresh reminder clock from now so
  // they aren't double-asked by the next scheduler run.
  if (reAskInWindow) {
    await claimAsks(db, told.filter((r) => r.answer === null && !r.slot).map((r) => ({ matchId: after.id, personId: r.person.id })), now);
  }
  return { notified: told.length, outcomes };
}

/**
 * Update a team event, suppress obsolete reminders/tokens when its schedule
 * changes or it is cancelled, and notify affected active players. With an
 * `expectedVersion`, an event that has changed since is left alone, unless it
 * already says what's being saved (the same save sent twice).
 */
export async function updateEvent(
  db: DB,
  teamId: string,
  matchId: string,
  input: EventUpdateInput,
  opts: { now?: Date; expectedVersion?: string } = {},
): Promise<ScheduleChangeResult> {
  const now = opts.now ?? new Date();
  const badTimes = eventTimesError(input.startsAt, input.endsAt ?? null);
  if (badTimes) return { ok: false, error: badTimes };
  await eventOnTeam(db, teamId, matchId);
  const [t] = await db.select().from(team).where(eq(team.id, teamId));
  if (!t) return { ok: false, error: "Team not found." };

  const committed = await db.transaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(match)
      .where(and(eq(match.id, matchId), eq(match.teamId, teamId)))
      .for("update");
    if (!before) return null;

    const nextStage: MatchStage = input.kind === "match" ? (input.stage ?? before.stage) : "local";
    const nextCandidate: Match = { ...before, ...input, stage: nextStage };
    if (opts.expectedVersion !== undefined && ![opts.expectedVersion, eventVersion(nextCandidate)].includes(eventVersion(before))) return "stale";
    const analysis = classifyScheduleChange(before, nextCandidate, now);
    const includeNoResponders = analysis.change === "rescheduled" || analysis.change === "reopened";

    const affected = analysis.notify
      ? await loadAffectedRecipients(tx, teamId, matchId, includeNoResponders)
      : { recipients: [] as AffectedRecipient[], lineupId: null as string | null, lineupPublished: false };

    let lineupId = affected.lineupId;
    if (!lineupId && (analysis.resetConfirmations || analysis.skipPendingNotices)) {
      const [l] = await tx.select({ id: lineup.id, publishedAt: lineup.publishedAt }).from(lineup).where(eq(lineup.matchId, matchId));
      if (l) lineupId = l.id;
    }

    const [after] = await tx
      .update(match)
      .set({
        ...input,
        stage: nextStage,
        ...(analysis.resetCaptainAlert ? { captainAlertedAt: null } : {}),
      })
      .where(and(eq(match.id, matchId), eq(match.teamId, teamId)))
      .returning();

    if (analysis.suppressReminders) {
      await tx.delete(availabilityRequest).where(eq(availabilityRequest.matchId, matchId));
    }

    if (analysis.revokeLineupTokens) {
      await tx
        .update(responseToken)
        .set({ revokedAt: now })
        .where(and(eq(responseToken.matchId, matchId), isNull(responseToken.revokedAt)));
    }

    if (analysis.resetConfirmations && lineupId) {
      await tx
        .update(lineupSlot)
        .set({ confirmation: "pending" })
        .where(and(eq(lineupSlot.lineupId, lineupId), eq(lineupSlot.confirmation, "confirmed")));
    }

    if (analysis.skipPendingNotices && lineupId) {
      await tx
        .update(lineupNotice)
        .set({ status: "skipped", updatedAt: now })
        .where(and(eq(lineupNotice.lineupId, lineupId), inArray(lineupNotice.status, ["queued", "failed"])));
    }

    if (analysis.unscheduleRsvpBroadcasts) {
      await tx
        .update(broadcast)
        .set({ status: "draft", scheduledFor: null, updatedAt: now })
        .where(
          and(
            eq(broadcast.teamId, teamId),
            eq(broadcast.kind, "rsvp"),
            eq(broadcast.matchId, matchId),
            eq(broadcast.status, "scheduled"),
          ),
        );
    }

    return { before, after, analysis, recipients: affected.recipients };
  });

  if (!committed) return { ok: false, error: "That event isn't on this team." };
  if (committed === "stale") return { ok: false, stale: true, error: STALE_EVENT_ERROR };
  if (!committed.analysis.notify || !committed.recipients.length) {
    return { ok: true, change: committed.analysis.change, notified: 0, outcomes: [] };
  }

  const { notified, outcomes } = await sendScheduleNotices(
    db,
    t,
    committed.before,
    committed.after,
    committed.analysis,
    committed.recipients,
    now,
  );
  return { ok: true, change: committed.analysis.change, notified, outcomes };
}

export const EVENT_HAS_HISTORY =
  "This event has answers, a lineup or results, so it can't be deleted. Cancel it instead to keep its history.";

function isRestrictViolation(e: unknown): boolean {
  for (let cur: unknown = e; cur && typeof cur === "object"; cur = (cur as { cause?: unknown }).cause) {
    if ((cur as { code?: unknown }).code === "23001") return true;
  }
  return false;
}

/**
 * Delete a team event that was entered by mistake. Events with answers, a
 * lineup or results are refused by the `match_keep_history` trigger (migration
 * 0010): the captain cancels them instead, which keeps their history. If it was
 * an upcoming scheduled event that players were already asked about, notify
 * them that it was cancelled. With an `expectedVersion`, an event that has
 * changed since is left alone.
 */
export async function deleteEvent(
  db: DB,
  teamId: string,
  matchId: string,
  opts: { now?: Date; expectedVersion?: string } = {},
): Promise<{ ok: true; notified: number; outcomes: Outcome[] } | { ok: false; error: string; stale?: boolean }> {
  const now = opts.now ?? new Date();
  await eventOnTeam(db, teamId, matchId);
  const [t] = await db.select().from(team).where(eq(team.id, teamId));
  if (!t) return { ok: true, notified: 0, outcomes: [] };

  let deleted: { before: Match; recipients: AffectedRecipient[] } | "stale" | null;
  try {
    deleted = await db.transaction(async (tx) => {
      const [before] = await tx
        .select()
        .from(match)
        .where(and(eq(match.id, matchId), eq(match.teamId, teamId)))
        .for("update");
      if (!before) return null;
      if (opts.expectedVersion !== undefined && eventVersion(before) !== opts.expectedVersion) return "stale";

      const shouldNotify = before.status === "scheduled" && before.startsAt > now;
      const affected = shouldNotify
        ? await loadAffectedRecipients(tx, teamId, matchId, false)
        : { recipients: [] as AffectedRecipient[] };

      await tx
        .update(broadcast)
        .set({ status: "draft", scheduledFor: null, updatedAt: now })
        .where(
          and(
            eq(broadcast.teamId, teamId),
            eq(broadcast.kind, "rsvp"),
            eq(broadcast.matchId, matchId),
            eq(broadcast.status, "scheduled"),
          ),
        );

      // The match_keep_history trigger rejects events with history using
      // restrict_violation (23001), rolling back the transaction.
      await tx.delete(match).where(and(eq(match.id, matchId), eq(match.teamId, teamId)));
      return { before, recipients: affected.recipients };
    });
  } catch (err) {
    if (isRestrictViolation(err)) return { ok: false, error: EVENT_HAS_HISTORY };
    throw err;
  }

  if (deleted === "stale") return { ok: false, stale: true, error: "Someone else changed this event first, so check it before deleting it" };
  if (!deleted || !deleted.recipients.length) return { ok: true, notified: 0, outcomes: [] };
  const cancelledMatch: Match = { ...deleted.before, status: "cancelled" };
  const sent = await sendScheduleNotices(
    db,
    t,
    deleted.before,
    cancelledMatch,
    classifyScheduleChange(deleted.before, cancelledMatch, now),
    deleted.recipients,
    now,
  );
  return { ok: true, ...sent };
}
