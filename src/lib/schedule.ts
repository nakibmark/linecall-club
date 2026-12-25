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

/** What the Schedule page says about a waiting notice. */
export function scheduleNoticeStatus(
  n: Pick<ScheduleNotice, "sendAttempts" | "retryAfter" | "dueAt" | "owedPersonIds">,
  tz: string,
  now: Date,
) {
  const around = (d: Date) => format(inTz(d > now ? d : now, tz), "h:mm a");
  if (!n.sendAttempts) return { isError: false, text: `Schedule update goes out around ${around(n.dueAt)}` };
  const owed = n.owedPersonIds?.length;
  const players = owed === 1 ? "1 player" : `${owed} players`;
  const retryAt = around(n.retryAfter ?? n.dueAt);
  if (gaveUpScheduleNotice(n)) {
    return {
      isError: true,
      text: owed
        ? `Couldn’t reach ${players} with the schedule update after ${MAX_SCHEDULE_NOTICE_ATTEMPTS} tries, so let them know yourself`
        : `Couldn’t send schedule update after ${MAX_SCHEDULE_NOTICE_ATTEMPTS} tries`,
    };
  }
  return {
    isError: true,
    text: owed
      ? `Schedule update hasn’t reached ${players} yet, retrying around ${retryAt}`
      : `Couldn’t send schedule update yet, retrying around ${retryAt}`,
  };
}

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
      /** Affected players with no working phone or email. When that's all of them, nothing was queued. */
      unreachable?: number;
      /** Players an immediate notice didn't reach. Nothing retries it, so the captain has to tell them. */
      missed?: string[];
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

/**
 * Whether players who said No hear it too. Once a notice is partly told, one of
 * them may have missed a change that only a new time or a reopen would tell them.
 */
const hearsIncludeNo = (analysis: ChangeAnalysis, partlyTold: boolean) =>
  analysis.change === "rescheduled" || analysis.change === "reopened" || (partlyTold && analysis.change !== "cancelled");

/** Has a published spot they haven't confirmed. */
const needsToConfirm = (r: AffectedRecipient) => r.slot !== null && r.slot.confirmation !== "confirmed";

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

/**
 * What a new venue or end time says. Once a notice is partly told, some players
 * may have heard a venue or time that's since been undone, so it gives both as
 * they are now, whichever of them differs from the baseline.
 */
function updateText(after: Match, analysis: ChangeAnalysis, tz: string, partlyTold: boolean) {
  const where =
    !partlyTold || after.venue
      ? `Location is now ${locationDisplay(after)}`
      : after.kind === "match" ? `No venue is set (${after.homeAway})` : "No location is set";
  return [
    (partlyTold || analysis.locationChanged) && where,
    (partlyTold || analysis.endChanged) && `time is now ${timeRange(after, tz)}`,
  ].filter(Boolean).join("; ");
}

/** Some players heard about a change, the captain undid it, and everyone now needs to know it's off. */
const isStillOn = (analysis: ChangeAnalysis, partlyTold: boolean) => partlyTold && analysis.change === "none";

export function describeScheduleChange(before: Match, after: Match, analysis: ChangeAnalysis, tz: string, partlyTold = false) {
  const oldWhen = timeRange(before, tz);
  const newWhen = timeRange(after, tz);
  // Some may have heard a venue that's since been removed.
  const where = `${whereLabel(after)}${partlyTold && !after.venue ? ". No venue is set" : ""}`;
  if (isStillOn(analysis, partlyTold)) {
    const rest = `is still on for ${newWhen}${where}. Your captain made a change and then changed it back.`;
    return { intro: `${eventLine(after)} ${rest}`, smsIntro: `${eventName(after)} ${rest}`, asksAvailability: true, newTime: false };
  }
  if (analysis.change === "reopened") {
    return {
      intro: `${eventLine(after)} is back on for ${newWhen}${where}.`,
      smsIntro: `${eventName(after)} is back on for ${newWhen}${where}.`,
      asksAvailability: true,
      newTime: true,
    };
  }
  if (analysis.change === "rescheduled") {
    return {
      intro: `${eventLine(after)} moved from ${oldWhen} to ${newWhen}${where}.`,
      smsIntro: `${eventName(after)} moved from ${oldWhen} to ${newWhen}${where}.`,
      asksAvailability: true,
      newTime: true,
    };
  }
  if (analysis.change === "location") {
    const changeText = updateText(after, analysis, tz, partlyTold);
    return {
      intro: `${eventLine(after)} on ${newWhen} has been updated: ${changeText}.`,
      smsIntro: `Update for ${newWhen} ${eventName(after)} — ${changeText}.`,
      asksAvailability: false,
      newTime: false,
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
  opts: { markAsked?: boolean; lineupReset?: boolean; partlyTold?: boolean; onBeforeSend?: () => void } = {},
): Promise<{
  notified: number;
  outcomes: Outcome[];
  toldPersonIds: string[];
  outcomesByPerson: Map<string, Outcome>;
  channelByPerson: Map<string, "sms" | "email">;
  /** Reachable players every channel definitely refused. */
  refused: Person[];
  unreachable: Person[];
}> {
  const tz = t.timezone;
  const oldWhen = timeRange(before, tz);
  const newWhen = timeRange(after, tz);
  const s = settingsOf(t);
  const partlyTold = !!opts.partlyTold;
  const stillOn = isStillOn(analysis, partlyTold);
  const note = describeScheduleChange(before, after, analysis, tz, partlyTold);
  const asksAgain = analysis.suppressReminders || stillOn;
  const reAskInWindow =
    asksAgain &&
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
    if (note?.asksAvailability) {
      const { intro, smsIntro } = note;
      const subjectPrefix = analysis.change === "reopened" ? "Back on the schedule" : stillOn ? "Still on" : "Rescheduled";

      // A new start time resets confirmations, so a confirmed spot was confirmed
      // for this one. They hear the change and aren't asked again.
      if (slot?.confirmation === "confirmed") {
        return {
          kind: "lineup",
          context: { type: "lineup", matchIds: [after.id] },
          sms: `Line Call Club (${t.name}): ${smsIntro} You're on ${slot.line}${partner} and still confirmed. Reply N if you can't make it, or tap ${url}`,
          subject: `${subjectPrefix}: ${newWhen} ${eventName(after)} (${slot.line})`,
          ...composeEmail([
            `Hi ${first},`,
            intro,
            `You're on ${slot.line}${partner} and still confirmed.`,
            { buttons: [{ label: "Can't make it after all", href: `${url}?a=no` }] },
          ]),
        };
      }
      if (slot) {
        return {
          kind: "lineup",
          context: { type: "lineup", matchIds: [after.id] },
          sms: `Line Call Club (${t.name}): ${smsIntro} You're on ${slot.line}${partner} — reply Y to ${stillOn ? "confirm" : "re-confirm"} or N if you can't make it: ${url}`,
          subject: `${subjectPrefix}: ${newWhen} ${eventName(after)} (${slot.line})`,
          ...composeEmail([
            `Hi ${first},`,
            intro,
            stillOn
              ? `You're on ${slot.line}${partner}. Please confirm your spot${opts.lineupReset ? " again" : ""}:`
              : `You're on ${slot.line}${partner}. Please re-confirm for the updated schedule:`,
            { buttons: [{ label: "Confirm", href: `${url}?a=yes`, primary: true }, { label: "Can't make it", href: `${url}?a=no` }] },
          ]),
        };
      }
      return {
        kind: "ask",
        context: { type: "availability", matchIds: [after.id] },
        sms: `Line Call Club (${t.name}): ${smsIntro} Reply Y, N or M${note.newTime ? " for the new time" : ""}, or tap ${url}`,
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
        sms: `Line Call Club (${t.name}): ${eventName(after)} is still on for ${newWhen}${where}. Your captain changed the time and then changed it back, so please confirm your spot again. You're on ${slot.line}${partner} — reply Y to confirm or N if you can't make it: ${url}`,
        subject: `Please re-confirm: ${newWhen} ${eventName(after)} (${slot.line})`,
        ...composeEmail([
          `Hi ${first},`,
          `${eventLine(after)} is still on for ${newWhen}${where}. Your captain changed the time and then changed it back, so please confirm your spot again.`,
          `You're on ${slot.line}${partner}.`,
          { buttons: [{ label: "Confirm", href: `${url}?a=yes`, primary: true }, { label: "Can't make it", href: `${url}?a=no` }] },
        ]),
      };
    }
    // Location or end-time update (start time unchanged).
    const changeText = updateText(after, analysis, tz, partlyTold);
    if (slot && slot.confirmation !== "confirmed" && opts.lineupReset) {
      return {
        kind: "lineup",
        context: { type: "lineup", matchIds: [after.id] },
        sms: `Line Call Club (${t.name}): update for ${newWhen} ${eventName(after)} — ${changeText}. Your captain also changed the start time at one point, so please confirm your spot again. You're on ${slot.line}${partner} — reply Y to confirm or N if you can't make it: ${url}`,
        subject: `Schedule update: ${newWhen} ${eventName(after)} (${slot.line})`,
        ...composeEmail([
          `Hi ${first},`,
          `${eventLine(after)} on ${newWhen} has been updated: ${changeText}.`,
          `You're on ${slot.line}${partner}. Your captain also changed the start time at one point, so please confirm your spot again:`,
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
  const channelByPerson = new Map(recipients.flatMap((r, i) => (sent[i] ? [[r.person.id, sent[i].channel] as const] : [])));
  const confirmed = recipients.filter((_, i) => outcomes[i] === "sent" || outcomes[i] === "outbox");
  // Non-refused includes "unknown" (provider may have accepted), so we don't double-ask them.
  const nonRefused = recipients.filter((_, i) => sent[i] !== null);
  const missed = recipients.filter((_, i) => sent[i] === null).map((r) => r.person);

  if (analysis.suppressReminders && nonRefused.length) {
    // Replace old ask/reminder clocks only for players the notice reached. Others keep
    // theirs, and clocks a lineup email just started for someone else stay.
    await db.delete(availabilityRequest).where(
      and(eq(availabilityRequest.matchId, after.id), inArray(availabilityRequest.personId, nonRefused.map((r) => r.person.id))),
    );
  }
  // If an event that asks again is already inside the ask window (or flushed by a
  // captain's ask/nudge/RSVP broadcast), start a reminder clock from now for every
  // non-refused unanswered player so they aren't double-asked by the next run.
  if (asksAgain && (reAskInWindow || opts.markAsked)) {
    await claimAsks(db, nonRefused.filter((r) => r.answer === null && !r.slot).map((r) => ({ matchId: after.id, personId: r.person.id })), now);
  }
  return {
    notified: confirmed.length,
    outcomes,
    toldPersonIds: nonRefused.map((r) => r.person.id),
    outcomesByPerson,
    channelByPerson,
    refused: missed.filter((p) => canReach(t, p)),
    unreachable: missed.filter((p) => !canReach(t, p)),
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
  /** Players still owed the notice who stayed queued when these were taken out of it. */
  leftBehind?: string[];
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
  opts: { now: Date; onlyIfDue?: boolean; resetAttempts?: boolean },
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

  const upcoming = after.status === "scheduled" && after.startsAt > opts.now;
  const stillOn = isStillOn(analysis, existing.partlyTold) && upcoming;
  const onlySlottedReconfirm = !analysis.notify && !stillOn && existing.lineupReset && upcoming;
  if (!analysis.notify && !stillOn && !onlySlottedReconfirm) return null;

  const includeNoResponders = hearsIncludeNo(analysis, existing.partlyTold);
  const affected = await loadAffectedRecipients(tx, after.teamId, after.id, includeNoResponders);
  const owed = existing.owedPersonIds && new Set(existing.owedPersonIds);
  const recipients = affected.recipients.filter((r) => (!onlySlottedReconfirm || needsToConfirm(r)) && (!owed || owed.has(r.person.id)));
  const notice = opts.resetAttempts ? { ...existing, sendAttempts: 0, retryAfter: null } : existing;
  return { team: t, notice, told, after, analysis, recipients, lineupReset: existing.lineupReset };
}

/**
 * Take some players out of a waiting notice because another message, a lineup
 * resend, is about to tell them. The others stay queued with the same timing.
 * Needs the same `match ... FOR UPDATE` lock as claiming.
 */
export async function takeFromScheduleNoticeInTx(
  tx: Tx,
  t: Team,
  after: Match,
  personIds: Set<string>,
  now: Date,
): Promise<ClaimedScheduleNotice | null> {
  const claimed = await claimScheduleNoticeInTx(tx, t, after, { now });
  if (!claimed) return null;
  const taken = claimed.recipients.filter((r) => personIds.has(r.person.id));
  const leftBehind = claimed.recipients.filter((r) => !personIds.has(r.person.id)).map((r) => r.person.id);
  if (!taken.length) await tx.insert(scheduleNotice).values(claimed.notice);
  // The ones taken are about to hear something newer than the rest know.
  else if (leftBehind.length) await tx.insert(scheduleNotice).values({ ...claimed.notice, owedPersonIds: leftBehind, partlyTold: true });
  return taken.length ? { ...claimed, recipients: taken, leftBehind } : null;
}

/**
 * Keep a notice queued for the players it didn't reach, with exponential
 * backoff. Bails out if the event was cancelled, played, started, or has
 * since had a newer message sent right away that covers it. Once anyone has
 * been told, the notice keeps comparing with the claimed snapshot, the oldest
 * state anyone still has, and is marked partly told. A newer edit that queued
 * its own notice meanwhile then goes to everyone affected.
 */
async function putBackScheduleNotice(
  db: DB,
  claimed: ClaimedScheduleNotice,
  now: Date,
  owed: string[],
  nobodyTold: boolean,
) {
  const { notice } = claimed;
  const exp = Math.min(notice.sendAttempts, MAX_SCHEDULE_NOTICE_ATTEMPTS);
  const retryAfter = new Date(now.getTime() + SCHEDULE_NOTICE_RETRY_MS * 2 ** exp);
  // Nobody heard this round, and no one was taken out of it to hear separately.
  const noneThisTime = nobodyTold && !claimed.leftBehind?.length;
  const partlyTold = notice.partlyTold || !noneThisTime;
  await db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(match)
      .where(and(eq(match.id, notice.matchId), eq(match.teamId, notice.teamId)))
      .for("update");
    if (!current || current.status === "played" || current.status === "cancelled" || current.startsAt <= now) return;
    const [queued] = await tx.select().from(scheduleNotice).where(eq(scheduleNotice.matchId, notice.matchId));
    if (!queued) {
      // Another edit already sent immediately while we failed. A new time says
      // everything again; a new location or end time says only itself.
      const newer = classifyScheduleChange(claimed.after, current, now);
      if (newer.change === "rescheduled" || newer.change === "reopened") return;
      await tx.insert(scheduleNotice).values({
        teamId: notice.teamId,
        matchId: notice.matchId,
        ...snapshotOf(claimed.told),
        firstChangedAt: notice.firstChangedAt,
        lastChangedAt: notice.lastChangedAt,
        dueAt: notice.dueAt,
        sendAttempts: notice.sendAttempts + 1,
        retryAfter,
        lineupReset: notice.lineupReset,
        owedPersonIds: noneThisTime ? null : owed,
        partlyTold: partlyTold || newer.notify,
      });
      return;
    }
    const lineupReset = queued.lineupReset || notice.lineupReset;
    // A cancellation went out meanwhile, so that's what players last heard.
    if (queued.status === "cancelled") {
      await tx.update(scheduleNotice).set({ lineupReset }).where(eq(scheduleNotice.id, queued.id));
      return;
    }
    if (!snapshotChanged(matchAsTold(current, queued), claimed.told)) {
      // Never widen: whoever the queued notice leaves out has heard it.
      const owedPersonIds = queued.owedPersonIds && [...new Set([...queued.owedPersonIds, ...owed])];
      await tx
        .update(scheduleNotice)
        .set({ owedPersonIds, lineupReset, partlyTold: queued.partlyTold || partlyTold })
        .where(eq(scheduleNotice.id, queued.id));
      return;
    }
    const set = {
      ...snapshotOf(claimed.told),
      firstChangedAt: queued.firstChangedAt < notice.firstChangedAt ? queued.firstChangedAt : notice.firstChangedAt,
      lineupReset,
      owedPersonIds: null,
      partlyTold: queued.partlyTold || partlyTold,
    };
    const merged = classifyScheduleChange(claimed.told, current, now);
    if (!set.partlyTold && !merged.notify && !(lineupReset && current.status === "scheduled")) {
      await tx.delete(scheduleNotice).where(eq(scheduleNotice.id, queued.id));
      return;
    }
    await tx.update(scheduleNotice).set(set).where(eq(scheduleNotice.id, queued.id));
  });
}

/**
 * Send a previously claimed schedule notice outside its transaction, and keep
 * it queued for anyone it didn't reach. `alsoOwed` are players another message
 * was meant to tell and didn't; `toldElsewhere` says it told someone.
 */
export async function deliverClaimedScheduleNotice(
  db: DB,
  claimed: ClaimedScheduleNotice,
  now: Date,
  opts: { markAsked?: boolean; alsoOwed?: string[]; toldElsewhere?: boolean } = {},
) {
  const alsoOwed = opts.alsoOwed ?? [];
  const neverTold = claimed.notice.owedPersonIds === null && !opts.toldElsewhere;
  const putBack = async (owed: string[], nobodyTold: boolean) => {
    if (!owed.length) return;
    await putBackScheduleNotice(db, claimed, now, owed, nobodyTold).catch((e) =>
      console.error("Couldn't put a schedule notice back", claimed.notice.matchId, e),
    );
  };
  let deliveryStarted = false;
  let res: Awaited<ReturnType<typeof sendScheduleNotices>> | undefined;
  try {
    if (claimed.recipients.length) {
      res = await sendScheduleNotices(db, claimed.team, claimed.told, claimed.after, claimed.analysis, claimed.recipients, now, {
        markAsked: opts.markAsked,
        lineupReset: claimed.lineupReset,
        partlyTold: claimed.notice.partlyTold,
        onBeforeSend: () => {
          deliveryStarted = true;
        },
      });
    }
  } catch (error) {
    // Once delivery has started, nobody it covered goes back: they may have it.
    await putBack(deliveryStarted ? alsoOwed : [...claimed.recipients.map((r) => r.person.id), ...alsoOwed], neverTold);
    throw error;
  }
  const refused = res?.refused ?? [];
  const toldPersonIds = res?.toldPersonIds ?? [];
  await putBack([...refused.map((p) => p.id), ...alsoOwed], neverTold && !toldPersonIds.length);
  const { change } = claimed.analysis;
  return {
    /** The message asked for an answer again, so an ask or nudge needn't. */
    reAsked: change === "rescheduled" || change === "reopened" || isStillOn(claimed.analysis, claimed.notice.partlyTold),
    sent: !!res && (res.notified > 0 || res.outcomes.includes("unknown")),
    /** Someone who can be reached wasn't, so the notice is queued for them again. */
    failed: refused.length > 0 || alsoOwed.length > 0,
    notified: res?.notified ?? 0,
    outcomes: res?.outcomes ?? [],
    toldPersonIds,
    outcomesByPerson: res?.outcomesByPerson ?? new Map<string, Outcome>(),
    channelByPerson: res?.channelByPerson ?? new Map<string, "sms" | "email">(),
    refused: refused.map((p) => p.name),
    unreachable: (res?.unreachable ?? []).map((p) => p.name),
  };
}

/**
 * Flush any waiting schedule notice for one event right away (used by Send now,
 * askPlayers, nudgePlayers, and RSVP broadcasts). Enforces team ownership.
 */
export async function flushScheduleNotice(
  db: DB,
  teamId: string,
  matchId: string,
  opts: { now?: Date; markAsked?: boolean; resetAttempts?: boolean } = {},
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
      resetAttempts: opts.resetAttempts,
    });
  });
  if (!claimed) return null;
  const result = await deliverClaimedScheduleNotice(db, claimed, now, { markAsked: opts.markAsked });
  return { change: claimed.analysis.change, ...result };
}

/** Captain clicks "Send now" on a pending schedule notice. Restarts backoff cleanly on failure. */
export async function sendScheduleNoticeNow(db: DB, teamId: string, matchId: string, now = new Date()) {
  const r = await flushScheduleNotice(db, teamId, matchId, { now, resetAttempts: true });
  return {
    ok: true as const,
    sent: r?.sent ?? false,
    failed: r?.failed ?? false,
    notified: r?.notified ?? 0,
    outcomes: r?.outcomes ?? [],
    refused: r?.refused ?? [],
    unreachable: r?.unreachable ?? [],
  };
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
      const res = await deliverClaimedScheduleNotice(db, claimed, now);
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
    const stepAnalysis = classifyScheduleChange(before, nextCandidate, now);
    // A waiting notice keeps comparing with the oldest state any affected player has.
    // Once some have heard something newer, a further change goes to everyone.
    const partlyTold = existing?.partlyTold ?? false;
    const owedPersonIds = stepAnalysis.notify ? null : (existing?.owedPersonIds ?? null);
    // A cancellation describes the details from just before it, which some have heard.
    const told = existing && !(partlyTold && nextCandidate.status === "cancelled") ? matchAsTold(before, existing) : before;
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
      return { mode: "none" as const, change: netAnalysis.change, reverted: false, unreachable: 0 };
    }

    const upcoming = after.status === "scheduled" && after.startsAt > now;
    // Undone after some heard it: everyone still has to be told it's back.
    const stillOn = isStillOn(netAnalysis, partlyTold) && upcoming;
    const onlySlottedReconfirm = !netAnalysis.notify && !stillOn && nextLineupReset && upcoming;
    if (!netAnalysis.notify && !stillOn && !onlySlottedReconfirm) {
      if (existing) await tx.delete(scheduleNotice).where(eq(scheduleNotice.id, existing.id));
      return { mode: "none" as const, change: netAnalysis.change, reverted: !!existing, unreachable: 0 };
    }

    const includeNoResponders = hearsIncludeNo(netAnalysis, partlyTold);
    const affected = await loadAffectedRecipients(tx, teamId, matchId, includeNoResponders);
    const owed = owedPersonIds && new Set(owedPersonIds);
    const recipients = affected.recipients.filter((r) => (!onlySlottedReconfirm || needsToConfirm(r)) && (!owed || owed.has(r.person.id)));
    const reachable = recipients.filter((r) => canReach(t, r.person)).length;
    if (!recipients.length || reachable === 0) {
      if (existing) await tx.delete(scheduleNotice).where(eq(scheduleNotice.id, existing.id));
      return { mode: "none" as const, change: netAnalysis.change, reverted: false, unreachable: recipients.length };
    }

    const urgent =
      told.startsAt.getTime() - now.getTime() <= SCHEDULE_NOTICE_URGENT_MS ||
      (partlyTold && before.startsAt.getTime() - now.getTime() <= SCHEDULE_NOTICE_URGENT_MS) ||
      after.startsAt.getTime() - now.getTime() <= SCHEDULE_NOTICE_URGENT_MS;
    const immediate = netAnalysis.change === "cancelled" || urgent;

    if (immediate) {
      if (existing) await tx.delete(scheduleNotice).where(eq(scheduleNotice.id, existing.id));
      return { mode: "immediate" as const, told, after, analysis: netAnalysis, recipients, lineupReset: nextLineupReset, partlyTold };
    }

    // Don't push back a waiting notice on a notes-only edit or identical duplicate save,
    // unless the notice had exhausted retries (saving again starts it over per docs/dispatch.md).
    if (existing && !snapshotChanged(before, after)) {
      if (existing.sendAttempts >= MAX_SCHEDULE_NOTICE_ATTEMPTS) {
        const dueAt = new Date(now.getTime() + SCHEDULE_NOTICE_QUIET_MS);
        await tx
          .update(scheduleNotice)
          .set({ firstChangedAt: now, lastChangedAt: now, dueAt, sendAttempts: 0, retryAfter: null })
          .where(eq(scheduleNotice.id, existing.id));
        return { mode: "pending" as const, change: netAnalysis.change, dueAt, recipients: reachable, unreachable: recipients.length - reachable };
      }
      return {
        mode: "pending" as const,
        change: beforeVer === nextVer ? ("none" as const) : netAnalysis.change,
        dueAt: existing.retryAfter ?? existing.dueAt,
        recipients: reachable,
        unreachable: recipients.length - reachable,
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
        .set({ ...snapshotOf(told), owedPersonIds, lastChangedAt, dueAt, lineupReset: nextLineupReset })
        .where(eq(scheduleNotice.id, existing.id));
    } else if (existing) {
      // Partly delivered, retrying or exhausted: restart the wait and the attempts
      // from now, so dueAt is never in the past.
      dueAt = new Date(now.getTime() + SCHEDULE_NOTICE_QUIET_MS);
      await tx
        .update(scheduleNotice)
        .set({
          ...snapshotOf(told),
          owedPersonIds,
          firstChangedAt: now,
          lastChangedAt: now,
          dueAt,
          sendAttempts: 0,
          retryAfter: null,
          lineupReset: nextLineupReset,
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

    return { mode: "pending" as const, change: netAnalysis.change, dueAt, recipients: reachable, unreachable: recipients.length - reachable };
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
      ...(committed.unreachable ? { unreachable: committed.unreachable } : {}),
    };
  }
  if (committed.mode === "pending") {
    return {
      ok: true,
      change: committed.change,
      notified: 0,
      outcomes: [],
      ...(committed.unreachable ? { unreachable: committed.unreachable } : {}),
      // A wait that has already run out goes on the next dispatch, not in the past.
      pending: { dueAt: committed.dueAt > now ? committed.dueAt : now, recipients: committed.recipients },
    };
  }

  const { notified, outcomes, refused, unreachable } = await sendScheduleNotices(
    db,
    t,
    committed.told,
    committed.after,
    committed.analysis,
    committed.recipients,
    now,
    { lineupReset: committed.lineupReset, partlyTold: committed.partlyTold },
  );
  const missed = [...refused, ...unreachable].map((p) => p.name);
  return { ok: true, change: committed.analysis.change, notified, outcomes, ...(missed.length ? { missed } : {}) };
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
      // A partly told notice means players have the current details.
      const told = existing && !existing.partlyTold ? matchAsTold(before, existing) : before;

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
