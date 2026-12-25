import { and, asc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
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
  scheduleNotice,
  team,
  type EventKind,
  type Match,
  type MatchStage,
  type Person,
  type Response,
  type ScheduleNotice,
  type Team,
} from "@/db/schema";
import { eventOnTeam } from "./guards";
import { eventLine, eventName, eventTimesError } from "./events";
import { claimAsks, issueTokens, responseUrl, settingsOf } from "./availability";
import { channelsFor, deliveryMode } from "./messaging/channels";
import { answerButtons, composeEmail } from "./messaging/email";
import { notifyAll, type Outgoing } from "./messaging/notify";
import type { Outcome } from "./messaging/outcomes";
import { inTz, shortWhen } from "./time";
import { hashToken } from "./tokens";
import { format } from "date-fns";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** Wait after the last edit so quick follow-up edits combine into one message. */
export const SCHEDULE_NOTICE_QUIET_MS = 4 * MINUTE;
/** Maximum wait from the first edit since players were last told. */
export const SCHEDULE_NOTICE_MAX_WAIT_MS = 10 * MINUTE;
/** Edits to an event whose old or new start is within this window go out right away. */
export const SCHEDULE_NOTICE_URGENT_MS = DAY;
/** Tries at sending a due schedule notice before leaving it to the captain. scripts/supabase-cron.sql has the same number. */
export const MAX_SCHEDULE_NOTICE_ATTEMPTS = 8;
/** Wait after the first failed send try; each retry doubles from here. */
export const SCHEDULE_NOTICE_RETRY_MS = 2 * MINUTE;

/** Its time came and every try failed. It stays until the captain saves again or clicks Send now. */
export const gaveUpScheduleNotice = (n: Pick<ScheduleNotice, "sendAttempts">) => n.sendAttempts >= MAX_SCHEDULE_NOTICE_ATTEMPTS;

const canReach = (t: Team, p: Person) => channelsFor(p, deliveryMode(p.demo || t.demo)).length > 0;

type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];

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
      /** Set when the notice is waiting a few minutes to combine with quick follow-up edits. */
      pending?: { dueAt: Date; recipients: number };
      /** True when this edit brought the event back to what players were last told, cancelling a waiting notice. */
      reverted?: boolean;
      /** True when affected players exist but none have a reachable channel, so nothing was queued. */
      unreachableOnly?: boolean;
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
      // Keep availability_request rows on cancel (sendReminders filters by status='scheduled')
      // so unanswered players are still notified if the event reopens later.
      suppressReminders: false,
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
      suppressReminders: false,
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

const snapshotOf = (m: Pick<Match, "startsAt" | "endsAt" | "venue" | "homeAway" | "kind" | "title" | "opponent" | "status">) => ({
  startsAt: m.startsAt,
  endsAt: m.endsAt,
  venue: m.venue,
  homeAway: m.homeAway,
  kind: m.kind,
  title: m.title,
  opponent: m.opponent,
  status: m.status,
});

const matchAsTold = (current: Match, n: ScheduleNotice): Match => ({
  ...current,
  ...snapshotOf(n),
});

function snapshotChanged(a: Match, b: Match) {
  return (
    a.startsAt.getTime() !== b.startsAt.getTime() ||
    (a.endsAt?.getTime() ?? null) !== (b.endsAt?.getTime() ?? null) ||
    normVenue(a.venue) !== normVenue(b.venue) ||
    a.homeAway !== b.homeAway ||
    a.kind !== b.kind ||
    (a.title ?? null) !== (b.title ?? null) ||
    a.opponent !== b.opponent ||
    a.status !== b.status
  );
}

export function describeScheduleChange(before: Match, after: Match, analysis: ChangeAnalysis, tz: string) {
  const oldWhen = timeRange(before, tz);
  const newWhen = timeRange(after, tz);
  const where = whereLabel(after);
  if (analysis.change === "reopened") {
    return {
      intro: `${eventLine(after)} is back on for ${newWhen}${where}.`,
      smsIntro: `${eventName(after)} is back on for ${newWhen}${where}.`,
      asksAvailability: true,
    };
  }
  if (analysis.change === "rescheduled") {
    return {
      intro: `${eventLine(after)} moved from ${oldWhen} to ${newWhen}${where}.`,
      smsIntro: `${eventName(after)} moved from ${oldWhen} to ${newWhen}${where}.`,
      asksAvailability: true,
    };
  }
  if (analysis.change === "location") {
    const details: string[] = [];
    if (analysis.locationChanged) details.push(`Location is now ${locationDisplay(after)}`);
    if (analysis.endChanged) details.push(`time is now ${newWhen}`);
    const changeText = details.join("; ");
    return {
      intro: `${eventLine(after)} on ${newWhen} has been updated: ${changeText}.`,
      smsIntro: `Update for ${newWhen} ${eventName(after)} — ${changeText}.`,
      asksAvailability: false,
    };
  }
  return null;
}

async function sendScheduleNotices(
  db: DB,
  t: Team,
  before: Match,
  after: Match,
  analysis: ChangeAnalysis,
  recipients: AffectedRecipient[],
  now: Date,
  opts: { markAsked?: boolean; lineupReset?: boolean; onBeforeSend?: () => void } = {},
): Promise<{
  notified: number;
  outcomes: Outcome[];
  toldPersonIds: string[];
  outcomesByPerson: Map<string, Outcome>;
  allReachableRefused: boolean;
}> {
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
    const where = whereLabel(after);
    if (analysis.change === "rescheduled" || analysis.change === "reopened") {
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
    // Start time was moved and reverted on a published lineup, so slotted players
    // need fresh confirmation links for the original time.
    if (analysis.change === "none" && slot && opts.lineupReset) {
      return {
        kind: "lineup",
        context: { type: "lineup", matchIds: [after.id] },
        sms: `Line Call Club (${t.name}): ${eventName(after)} is back at ${newWhen}${where}. You're on ${slot.line}${partner} — reply Y to re-confirm or N if you can't make it: ${url}`,
        subject: `Please re-confirm: ${newWhen} ${eventName(after)} (${slot.line})`,
        ...composeEmail([
          `Hi ${first},`,
          `${eventLine(after)} is back at ${newWhen}${where}.`,
          `You're on ${slot.line}${partner}. Please re-confirm your spot:`,
          { buttons: [{ label: "Confirm", href: `${url}?a=yes`, primary: true }, { label: "Can't make it", href: `${url}?a=no` }] },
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
    if (slot && opts.lineupReset) {
      return {
        kind: "lineup",
        context: { type: "lineup", matchIds: [after.id] },
        sms: `Line Call Club (${t.name}): update for ${newWhen} ${eventName(after)} — ${changeText}. You're on ${slot.line}${partner} — reply Y to re-confirm or N if you can't make it: ${url}`,
        subject: `Schedule update: ${newWhen} ${eventName(after)} (${slot.line})`,
        ...composeEmail([
          `Hi ${first},`,
          `${eventLine(after)} on ${newWhen} has been updated: ${changeText}.`,
          `You're on ${slot.line}${partner}. Please re-confirm your spot:`,
          { buttons: [{ label: "Confirm", href: `${url}?a=yes`, primary: true }, { label: "Can't make it", href: `${url}?a=no` }] },
        ]),
      };
    }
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

  // Mark external delivery started right before invoking Resend/Twilio so post-send
  // DB errors never re-queue and double-send the notice (ADR 0013 / ADR 0014).
  opts.onBeforeSend?.();
  const sent = await notifyAll(db, t.id, recipients.map((r, i) => ({ person: r.person, msg: { ...compose(r, links[i]), at: now } })));
  const outcomes = sent.map((r): Outcome => r?.status ?? "failed");
  const outcomesByPerson = new Map(recipients.map((r, i) => [r.person.id, outcomes[i]]));
  const confirmed = recipients.filter((_, i) => outcomes[i] === "sent" || outcomes[i] === "outbox");
  // Non-refused includes "unknown" (provider may have accepted), so we don't double-ask them.
  const nonRefused = recipients.filter((_, i) => sent[i] !== null);
  const reachableCount = recipients.filter((r) => canReach(t, r.person)).length;
  const anyAcceptedOrUnknown = sent.some((r, i) => canReach(t, recipients[i].person) && r !== null);
  const allReachableRefused = reachableCount > 0 && !anyAcceptedOrUnknown;

  if (!allReachableRefused && analysis.suppressReminders) {
    // Replace old ask/reminder clocks only once the reschedule/reopen notice goes out.
    await db.delete(availabilityRequest).where(eq(availabilityRequest.matchId, after.id));
    // If a rescheduled/reopened event is already inside the ask window (or flushed by
    // a captain's ask/nudge/RSVP broadcast), start a fresh reminder clock from now for
    // every non-refused unanswered player so they aren't double-asked by the next run.
    if (reAskInWindow || opts.markAsked) {
      await claimAsks(db, nonRefused.filter((r) => r.answer === null && !r.slot).map((r) => ({ matchId: after.id, personId: r.person.id })), now);
    }
  }
  return {
    notified: confirmed.length,
    outcomes,
    toldPersonIds: nonRefused.map((r) => r.person.id),
    outcomesByPerson,
    allReachableRefused,
  };
}

export type ClaimedScheduleNotice = {
  team: Team;
  notice: ScheduleNotice;
  told: Match;
  after: Match;
  analysis: ChangeAnalysis;
  recipients: AffectedRecipient[];
  lineupReset: boolean;
};

/**
 * Claim a pending schedule notice inside a transaction that already holds
 * `match ... FOR UPDATE`. Deletes the row before anything goes out, so
 * overlapping dispatches or captain actions can't send it twice.
 */
export async function claimScheduleNoticeInTx(
  tx: Tx,
  t: Team,
  after: Match,
  opts: { now: Date; onlyIfDue?: boolean; excludePersonIds?: Set<string>; resetAttempts?: boolean },
): Promise<ClaimedScheduleNotice | null> {
  const [existing] = await tx.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, after.id));
  if (!existing) return null;
  if (opts.onlyIfDue) {
    if (existing.sendAttempts >= MAX_SCHEDULE_NOTICE_ATTEMPTS) return null;
    const effectiveDue = existing.retryAfter ?? existing.dueAt;
    if (effectiveDue > opts.now) return null;
  }
  // Clear obsolete notices if the event was played or its start time passed before send.
  if (after.status === "played" || after.startsAt <= opts.now) {
    await tx.delete(scheduleNotice).where(eq(scheduleNotice.id, existing.id));
    return null;
  }
  const told = matchAsTold(after, existing);
  const analysis = classifyScheduleChange(told, after, opts.now);
  await tx.delete(scheduleNotice).where(eq(scheduleNotice.id, existing.id));

  const onlySlottedReconfirm = !analysis.notify && existing.lineupReset && after.status === "scheduled" && after.startsAt > opts.now;
  if (!analysis.notify && !onlySlottedReconfirm) return null;

  const exclude = new Set(opts.excludePersonIds ?? []);
  if (existing.skipLineupVersion != null) {
    const [l] = await tx.select({ id: lineup.id }).from(lineup).where(eq(lineup.matchId, after.id));
    if (l) {
      const alreadyTold = await tx
        .select({ personId: lineupNotice.personId })
        .from(lineupNotice)
        .where(
          and(
            eq(lineupNotice.lineupId, l.id),
            eq(lineupNotice.version, existing.skipLineupVersion),
            inArray(lineupNotice.status, ["sent", "outbox", "unknown"]),
          ),
        );
      for (const r of alreadyTold) exclude.add(r.personId);
    }
  }

  const includeNoResponders = analysis.change === "rescheduled" || analysis.change === "reopened";
  const affected = await loadAffectedRecipients(tx, after.teamId, after.id, includeNoResponders);
  const recipients = affected.recipients.filter((r) => (!onlySlottedReconfirm || r.slot !== null) && !exclude.has(r.person.id));
  const notice = opts.resetAttempts ? { ...existing, sendAttempts: 0, retryAfter: null } : existing;
  return { team: t, notice, told, after, analysis, recipients, lineupReset: existing.lineupReset };
}

/**
 * Put back a schedule notice whose send failed before external delivery began
 * or when every reachable channel definitively refused, with exponential
 * backoff. Bails out if the event was cancelled, played, started, or superseded
 * by an immediate edit in the meantime. If a concurrent batched edit arrived,
 * keeps the newer edit's timer while restoring the older "last told" snapshot.
 */
async function putBackScheduleNotice(
  db: DB,
  claimed: ClaimedScheduleNotice,
  now: Date,
  opts: { skipLineupVersion?: number } = {},
) {
  const { notice } = claimed;
  const nextAttempts = notice.sendAttempts + 1;
  const exp = Math.min(notice.sendAttempts, MAX_SCHEDULE_NOTICE_ATTEMPTS);
  const retryAfter = new Date(now.getTime() + SCHEDULE_NOTICE_RETRY_MS * 2 ** exp);
  const skipLineupVersion = opts.skipLineupVersion ?? notice.skipLineupVersion ?? null;
  await db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(match)
      .where(and(eq(match.id, notice.matchId), eq(match.teamId, notice.teamId)))
      .for("update");
    if (!current || current.status === "played" || current.status === "cancelled" || current.startsAt <= now) return;
    const [concurrent] = await tx.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, notice.matchId));
    if (!concurrent) {
      // Another edit changed the event and already sent immediately while we failed.
      if (snapshotChanged(claimed.after, current)) return;
      await tx.insert(scheduleNotice).values({
        teamId: notice.teamId,
        matchId: notice.matchId,
        ...snapshotOf(claimed.told),
        firstChangedAt: notice.firstChangedAt,
        lastChangedAt: notice.lastChangedAt,
        dueAt: notice.dueAt,
        sendAttempts: nextAttempts,
        retryAfter,
        lineupReset: notice.lineupReset,
        skipLineupVersion,
      });
      return;
    }
    const mergedTold = matchAsTold(current, notice);
    const mergedAnalysis = classifyScheduleChange(mergedTold, current, now);
    const mergedLineupReset = concurrent.lineupReset || notice.lineupReset;
    if (!mergedAnalysis.notify && !(mergedLineupReset && current.status === "scheduled" && current.startsAt > now)) {
      await tx.delete(scheduleNotice).where(eq(scheduleNotice.id, concurrent.id));
      return;
    }
    await tx
      .update(scheduleNotice)
      .set({
        ...snapshotOf(claimed.told),
        firstChangedAt: concurrent.firstChangedAt < notice.firstChangedAt ? concurrent.firstChangedAt : notice.firstChangedAt,
        lineupReset: mergedLineupReset,
        skipLineupVersion: null,
      })
      .where(eq(scheduleNotice.id, concurrent.id));
  });
}

/** Send a previously claimed schedule notice outside its transaction. */
export async function deliverClaimedScheduleNotice(
  db: DB,
  claimed: ClaimedScheduleNotice,
  now: Date,
  opts: { retryOnFailure?: boolean; markAsked?: boolean; skipLineupVersion?: number } = {},
): Promise<{
  sent: boolean;
  failed: boolean;
  notified: number;
  outcomes: Outcome[];
  toldPersonIds: string[];
  outcomesByPerson: Map<string, Outcome>;
}> {
  const retryOnFailure = opts.retryOnFailure ?? true;
  if (!claimed.recipients.length) {
    if (claimed.analysis.suppressReminders) {
      await db.delete(availabilityRequest).where(eq(availabilityRequest.matchId, claimed.after.id));
    }
    return { sent: false, failed: false, notified: 0, outcomes: [], toldPersonIds: [], outcomesByPerson: new Map() };
  }
  let deliveryStarted = false;
  try {
    const res = await sendScheduleNotices(db, claimed.team, claimed.told, claimed.after, claimed.analysis, claimed.recipients, now, {
      markAsked: opts.markAsked,
      lineupReset: claimed.lineupReset,
      onBeforeSend: () => {
        deliveryStarted = true;
      },
    });
    if (res.allReachableRefused) {
      if (retryOnFailure) {
        await putBackScheduleNotice(db, claimed, now, { skipLineupVersion: opts.skipLineupVersion }).catch((e) =>
          console.error("Couldn't put a schedule notice back", claimed.notice.matchId, e),
        );
      }
      return {
        sent: false,
        failed: true,
        notified: 0,
        outcomes: res.outcomes,
        toldPersonIds: [],
        outcomesByPerson: res.outcomesByPerson,
      };
    }
    return {
      sent: res.notified > 0 || res.outcomes.includes("unknown"),
      failed: false,
      notified: res.notified,
      outcomes: res.outcomes,
      toldPersonIds: res.toldPersonIds,
      outcomesByPerson: res.outcomesByPerson,
    };
  } catch (error) {
    // Only put back if the error happened BEFORE external delivery started.
    if (retryOnFailure && !deliveryStarted) {
      await putBackScheduleNotice(db, claimed, now, { skipLineupVersion: opts.skipLineupVersion }).catch((e) =>
        console.error("Couldn't put a schedule notice back", claimed.notice.matchId, e),
      );
    }
    throw error;
  }
}

/**
 * Flush any waiting schedule notice for one event right away (used by Send now,
 * askPlayers, nudgePlayers, and RSVP broadcasts). Enforces team ownership.
 */
export async function flushScheduleNotice(
  db: DB,
  teamId: string,
  matchId: string,
  opts: { now?: Date; excludePersonIds?: Set<string>; markAsked?: boolean; resetAttempts?: boolean } = {},
) {
  const now = opts.now ?? new Date();
  await eventOnTeam(db, teamId, matchId);
  const claimed = await db.transaction(async (tx) => {
    const [m] = await tx
      .select()
      .from(match)
      .where(and(eq(match.id, matchId), eq(match.teamId, teamId)))
      .for("update");
    if (!m) return null;
    const [t] = await tx.select().from(team).where(eq(team.id, teamId));
    if (!t) return null;
    return claimScheduleNoticeInTx(tx, t, m, {
      now,
      onlyIfDue: false,
      excludePersonIds: opts.excludePersonIds,
      resetAttempts: opts.resetAttempts,
    });
  });
  if (!claimed) return null;
  const result = await deliverClaimedScheduleNotice(db, claimed, now, { retryOnFailure: true, markAsked: opts.markAsked });
  return { change: claimed.analysis.change, ...result };
}

/** Captain clicks "Send now" on a pending schedule notice. Restarts backoff cleanly on failure. */
export async function sendScheduleNoticeNow(db: DB, teamId: string, matchId: string, now = new Date()) {
  const r = await flushScheduleNotice(db, teamId, matchId, { now, resetAttempts: true });
  if (!r) return { ok: true as const, sent: false, failed: false, notified: 0, outcomes: [] as Outcome[] };
  return { ok: true as const, sent: r.sent, failed: r.failed, notified: r.notified, outcomes: r.outcomes };
}

/**
 * Send every schedule notice whose wait (or retry backoff) has passed. In
 * production the database asks for this every minute that one is due
 * (docs/dispatch.md), and the scheduler runs it as the backup. Not held by
 * SEND_WINDOW. One failing event doesn't hold up the others.
 */
export async function sendDueScheduleNotices(db: DB, now = new Date()) {
  const effectiveDue = sql`coalesce(${scheduleNotice.retryAfter}, ${scheduleNotice.dueAt})`;
  const isDue = and(
    lt(scheduleNotice.sendAttempts, MAX_SCHEDULE_NOTICE_ATTEMPTS),
    sql`${effectiveDue} <= ${now.toISOString()}::timestamptz`,
  );
  const due = await db
    .select({ id: scheduleNotice.id, matchId: scheduleNotice.matchId, teamId: scheduleNotice.teamId })
    .from(scheduleNotice)
    .where(isDue)
    .orderBy(effectiveDue, asc(scheduleNotice.id));

  const count = { sent: 0, failed: 0 };
  for (const row of due) {
    try {
      const claimed = await db.transaction(async (tx) => {
        const [m] = await tx
          .select()
          .from(match)
          .where(and(eq(match.id, row.matchId), eq(match.teamId, row.teamId)))
          .for("update");
        if (!m) return null;
        const [t] = await tx.select().from(team).where(eq(team.id, row.teamId));
        if (!t) return null;
        return claimScheduleNoticeInTx(tx, t, m, { now, onlyIfDue: true });
      });
      if (!claimed) continue;
      const res = await deliverClaimedScheduleNotice(db, claimed, now, { retryOnFailure: true });
      if (res.failed) {
        count.failed++;
        console.error("Couldn't deliver a due schedule notice", row.matchId, res.outcomes);
      } else if (res.sent) {
        count.sent++;
      }
    } catch (error) {
      count.failed++;
      console.error("Couldn't send a due schedule notice", row.matchId, error);
    }
  }
  return count;
}

/**
 * Update a team event, immediately revoke obsolete lineup tokens/confirmations
 * when its start time changes or it is cancelled/reopened, and either queue a
 * short-wait batched notice (4 min after the last edit, capped at 10 min from
 * the first) or send right away for cancellations and events starting within
 * 24 hours. With an `expectedVersion`, an event that has changed since is left
 * alone, unless it already says what's being saved (the same save sent twice).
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
    const beforeVer = eventVersion(before);
    const nextVer = eventVersion(nextCandidate);
    if (opts.expectedVersion !== undefined && ![opts.expectedVersion, nextVer].includes(beforeVer)) return "stale";

    const [existing] = await tx.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, matchId));
    const told = existing ? matchAsTold(before, existing) : before;
    const stepAnalysis = classifyScheduleChange(before, nextCandidate, now);
    const netAnalysis = classifyScheduleChange(told, nextCandidate, now);

    const [after] = await tx
      .update(match)
      .set({
        ...input,
        stage: nextStage,
        ...(stepAnalysis.resetCaptainAlert ? { captainAlertedAt: null } : {}),
      })
      .where(and(eq(match.id, matchId), eq(match.teamId, teamId)))
      .returning();

    let lineupRow: { id: string; publishedAt: Date | null } | undefined;
    if (stepAnalysis.revokeLineupTokens || stepAnalysis.resetConfirmations || stepAnalysis.skipPendingNotices) {
      [lineupRow] = await tx.select({ id: lineup.id, publishedAt: lineup.publishedAt }).from(lineup).where(eq(lineup.matchId, matchId));
    }

    let revokedTokens = 0;
    if (stepAnalysis.revokeLineupTokens) {
      const revoked = await tx
        .update(responseToken)
        .set({ revokedAt: now })
        .where(and(eq(responseToken.matchId, matchId), isNull(responseToken.revokedAt)))
        .returning({ id: responseToken.id });
      revokedTokens = revoked.length;
    }

    let resetConfirmations = 0;
    if (stepAnalysis.resetConfirmations && lineupRow) {
      const reset = await tx
        .update(lineupSlot)
        .set({ confirmation: "pending" })
        .where(and(eq(lineupSlot.lineupId, lineupRow.id), eq(lineupSlot.confirmation, "confirmed")))
        .returning({ id: lineupSlot.id });
      resetConfirmations = reset.length;
    }

    if (stepAnalysis.skipPendingNotices && lineupRow) {
      await tx
        .update(lineupNotice)
        .set({ status: "skipped", updatedAt: now })
        .where(and(eq(lineupNotice.lineupId, lineupRow.id), inArray(lineupNotice.status, ["queued", "failed"])));
    }

    if (stepAnalysis.unscheduleRsvpBroadcasts) {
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

    let hasPublishedActiveSlots = false;
    if ((stepAnalysis.revokeLineupTokens || stepAnalysis.resetConfirmations) && lineupRow?.publishedAt) {
      const activeSlots = await tx
        .select({ id: lineupSlot.id })
        .from(lineupSlot)
        .where(and(eq(lineupSlot.lineupId, lineupRow.id), inArray(lineupSlot.confirmation, ["pending", "confirmed"])))
        .limit(1);
      hasPublishedActiveSlots = activeSlots.length > 0;
    }
    const didResetLineup =
      (stepAnalysis.revokeLineupTokens || stepAnalysis.resetConfirmations) &&
      (revokedTokens > 0 || resetConfirmations > 0 || hasPublishedActiveSlots);
    const nextLineupReset = (existing?.lineupReset ?? false) || didResetLineup;

    if (after.status === "played") {
      if (existing) await tx.delete(scheduleNotice).where(eq(scheduleNotice.id, existing.id));
      return { mode: "none" as const, change: netAnalysis.change, reverted: false, unreachableOnly: false };
    }

    const onlySlottedReconfirm = !netAnalysis.notify && nextLineupReset && after.status === "scheduled" && after.startsAt > now;
    if (!netAnalysis.notify && !onlySlottedReconfirm) {
      if (existing) await tx.delete(scheduleNotice).where(eq(scheduleNotice.id, existing.id));
      return { mode: "none" as const, change: netAnalysis.change, reverted: !!existing, unreachableOnly: false };
    }

    const includeNoResponders = netAnalysis.change === "rescheduled" || netAnalysis.change === "reopened";
    const affected = await loadAffectedRecipients(tx, teamId, matchId, includeNoResponders);
    const recipients = onlySlottedReconfirm ? affected.recipients.filter((r) => r.slot !== null) : affected.recipients;
    const reachable = recipients.filter((r) => canReach(t, r.person)).length;
    if (!recipients.length || reachable === 0) {
      if (existing) await tx.delete(scheduleNotice).where(eq(scheduleNotice.id, existing.id));
      return { mode: "none" as const, change: netAnalysis.change, reverted: false, unreachableOnly: recipients.length > 0 };
    }

    const urgent =
      told.startsAt.getTime() - now.getTime() <= SCHEDULE_NOTICE_URGENT_MS ||
      after.startsAt.getTime() - now.getTime() <= SCHEDULE_NOTICE_URGENT_MS;
    const immediate = netAnalysis.change === "cancelled" || urgent;

    if (immediate) {
      if (existing) await tx.delete(scheduleNotice).where(eq(scheduleNotice.id, existing.id));
      return { mode: "immediate" as const, told, after, analysis: netAnalysis, recipients, lineupReset: nextLineupReset };
    }

    // Don't push back a waiting notice on a notes-only edit or identical duplicate save,
    // unless the notice had exhausted retries (saving again starts it over per docs/dispatch.md).
    if (existing && !snapshotChanged(before, after)) {
      if (existing.sendAttempts >= MAX_SCHEDULE_NOTICE_ATTEMPTS) {
        const dueAt = new Date(now.getTime() + SCHEDULE_NOTICE_QUIET_MS);
        await tx
          .update(scheduleNotice)
          .set({ firstChangedAt: now, lastChangedAt: now, dueAt, sendAttempts: 0, retryAfter: null, skipLineupVersion: null })
          .where(eq(scheduleNotice.id, existing.id));
        return { mode: "pending" as const, change: netAnalysis.change, dueAt, recipients: reachable };
      }
      return {
        mode: "pending" as const,
        change: beforeVer === nextVer ? ("none" as const) : netAnalysis.change,
        dueAt: existing.retryAfter ?? existing.dueAt,
        recipients: reachable,
      };
    }

    let dueAt: Date;
    if (existing && existing.sendAttempts === 0) {
      const firstChangedAt = existing.firstChangedAt;
      const lastChangedAt = now > firstChangedAt ? now : firstChangedAt;
      dueAt = new Date(
        Math.max(
          firstChangedAt.getTime(),
          Math.min(lastChangedAt.getTime() + SCHEDULE_NOTICE_QUIET_MS, firstChangedAt.getTime() + SCHEDULE_NOTICE_MAX_WAIT_MS),
        ),
      );
      await tx
        .update(scheduleNotice)
        .set({ lastChangedAt, dueAt, lineupReset: nextLineupReset, skipLineupVersion: null })
        .where(eq(scheduleNotice.id, existing.id));
    } else if (existing) {
      // Previously failed/retrying or exhausted: keep what players were last told,
      // restart firstChangedAt/dueAt from now so dueAt is never in the past.
      dueAt = new Date(now.getTime() + SCHEDULE_NOTICE_QUIET_MS);
      await tx
        .update(scheduleNotice)
        .set({
          firstChangedAt: now,
          lastChangedAt: now,
          dueAt,
          sendAttempts: 0,
          retryAfter: null,
          lineupReset: nextLineupReset,
          skipLineupVersion: null,
        })
        .where(eq(scheduleNotice.id, existing.id));
    } else {
      dueAt = new Date(now.getTime() + SCHEDULE_NOTICE_QUIET_MS);
      await tx.insert(scheduleNotice).values({
        teamId,
        matchId,
        ...snapshotOf(told),
        firstChangedAt: now,
        lastChangedAt: now,
        dueAt,
        lineupReset: nextLineupReset,
      });
    }

    return { mode: "pending" as const, change: netAnalysis.change, dueAt, recipients: reachable };
  });

  if (!committed) return { ok: false, error: "That event isn't on this team." };
  if (committed === "stale") return { ok: false, stale: true, error: STALE_EVENT_ERROR };
  if (committed.mode === "none") {
    return {
      ok: true,
      change: committed.change,
      notified: 0,
      outcomes: [],
      ...(committed.reverted ? { reverted: true } : {}),
      ...(committed.unreachableOnly ? { unreachableOnly: true } : {}),
    };
  }
  if (committed.mode === "pending") {
    return {
      ok: true,
      change: committed.change,
      notified: 0,
      outcomes: [],
      pending: { dueAt: committed.dueAt, recipients: committed.recipients },
    };
  }

  const { notified, outcomes } = await sendScheduleNotices(
    db,
    t,
    committed.told,
    committed.after,
    committed.analysis,
    committed.recipients,
    now,
    { lineupReset: committed.lineupReset },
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
 * them right away using the details they were last told (including any waiting
 * schedule notice snapshot). With an `expectedVersion`, an event that has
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

  let deleted: { told: Match; recipients: AffectedRecipient[] } | "stale" | null;
  try {
    deleted = await db.transaction(async (tx) => {
      const [before] = await tx
        .select()
        .from(match)
        .where(and(eq(match.id, matchId), eq(match.teamId, teamId)))
        .for("update");
      if (!before) return null;
      if (opts.expectedVersion !== undefined && eventVersion(before) !== opts.expectedVersion) return "stale";

      const [existing] = await tx.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, matchId));
      const told = existing ? matchAsTold(before, existing) : before;

      const shouldNotify = told.status === "scheduled" && told.startsAt > now;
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
      // restrict_violation (23001), rolling back the transaction. Deleting the
      // match cascades any waiting schedule_notice row.
      await tx.delete(match).where(and(eq(match.id, matchId), eq(match.teamId, teamId)));
      return { told, recipients: affected.recipients };
    });
  } catch (err) {
    if (isRestrictViolation(err)) return { ok: false, error: EVENT_HAS_HISTORY };
    throw err;
  }

  if (deleted === "stale") return { ok: false, stale: true, error: "Someone else changed this event first, so check it before deleting it" };
  if (!deleted || !deleted.recipients.length) return { ok: true, notified: 0, outcomes: [] };
  const cancelledMatch: Match = { ...deleted.told, status: "cancelled" };
  const sent = await sendScheduleNotices(
    db,
    t,
    deleted.told,
    cancelledMatch,
    classifyScheduleChange(deleted.told, cancelledMatch, now),
    deleted.recipients,
    now,
  );
  return { ok: true, notified: sent.notified, outcomes: sent.outcomes };
}
