import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { DB } from "@/db";
import {
  availability,
  availabilityEvent,
  availabilityRequest,
  broadcast,
  broadcastRecipient,
  lineResult,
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
  type Person,
  type Response,
  type Team,
} from "@/db/schema";
import { eventOnTeam } from "./guards";
import { eventLine, eventName } from "./events";
import { issueToken, responseUrl, settingsOf } from "./availability";
import { notifyPerson } from "./messaging/notify";
import type { Outcome } from "./messaging/outcomes";
import { inTz, shortWhen } from "./time";
import { format } from "date-fns";

const DAY = 86400_000;

export type EventUpdateInput = {
  kind: EventKind;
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

export type ScheduleChangeResult =
  | { ok: false; error: string }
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
  const [members, answers, reqs, rsvpBroadcasts, [l]] = await Promise.all([
    tx
      .select({ person })
      .from(membership)
      .innerJoin(person, eq(person.id, membership.personId))
      .where(and(eq(membership.teamId, teamId), eq(membership.active, true)))
      .orderBy(asc(person.name)),
    tx.select().from(availability).where(eq(availability.matchId, matchId)),
    tx
      .select({ personId: availabilityRequest.personId })
      .from(availabilityRequest)
      .where(eq(availabilityRequest.matchId, matchId)),
    tx
      .select({ personId: broadcastRecipient.personId })
      .from(broadcastRecipient)
      .innerJoin(broadcast, eq(broadcast.id, broadcastRecipient.broadcastId))
      .where(and(eq(broadcast.teamId, teamId), eq(broadcast.kind, "rsvp"), eq(broadcast.matchId, matchId))),
    tx.select().from(lineup).where(eq(lineup.matchId, matchId)),
  ]);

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
  const outcomes: Outcome[] = [];
  let notified = 0;
  const tz = t.timezone;
  const oldWhen = timeRange(before, tz);
  const newWhen = timeRange(after, tz);
  const s = settingsOf(t);
  const reAskInWindow =
    (analysis.change === "rescheduled" || analysis.change === "reopened") &&
    after.status === "scheduled" &&
    after.startsAt > now &&
    after.startsAt.getTime() <= now.getTime() + s.askDaysAhead * DAY;

  for (const rec of recipients) {
    const { person: p, answer, slot } = rec;
    const first = p.name.split(" ")[0];
    const partner = slot?.partnerName ? ` with ${slot.partnerName}` : "";

    let res: Awaited<ReturnType<typeof notifyPerson>>;

    if (analysis.change === "cancelled") {
      const where = whereLabel(before);
      const lineNote = slot ? `\n\nYou were scheduled to play ${slot.line}${partner}.` : "";
      res = await notifyPerson(db, p, {
        kind: "other",
        teamId: t.id,
        at: now,
        sms: `Line Call Club (${t.name}): cancelled — ${oldWhen} ${eventLine(before)}.`,
        subject: `Cancelled: ${oldWhen} ${eventName(before)}`,
        email: `Hi ${first},\n\n${eventLine(before)} on ${oldWhen}${where} has been cancelled.${lineNote}\n`,
      });
    } else if (analysis.change === "rescheduled" || analysis.change === "reopened") {
      const where = whereLabel(after);
      const tokenExpires = new Date(Math.max(after.startsAt.getTime(), now.getTime()) + 2 * DAY);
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
        const token = await issueToken(db, {
          kind: "lineup",
          personId: p.id,
          teamId: t.id,
          matchId: after.id,
          expiresAt: tokenExpires,
        });
        const url = responseUrl(token);
        res = await notifyPerson(db, p, {
          kind: "lineup",
          teamId: t.id,
          at: now,
          context: { type: "lineup", matchIds: [after.id] },
          sms: `Line Call Club (${t.name}): ${smsIntro} You're on ${slot.line}${partner} — reply Y to re-confirm or N if you can't make it: ${url}`,
          subject: `${subjectPrefix}: ${newWhen} ${eventName(after)} (${slot.line})`,
          email:
            `Hi ${first},\n\n${intro}\n\n` +
            `You're on ${slot.line}${partner}. Please re-confirm for the updated schedule:\n\n` +
            `Confirm: ${url}?a=yes\n` +
            `Can't make it: ${url}?a=no\n`,
        });
      } else {
        const token = await issueToken(db, {
          kind: "availability",
          personId: p.id,
          teamId: t.id,
          expiresAt: tokenExpires,
        });
        const url = responseUrl(token);
        const currentNote = answer ? `\n\nYour current answer is ${ANSWER_TEXT[answer]}.` : "";
        res = await notifyPerson(db, p, {
          kind: "ask",
          teamId: t.id,
          at: now,
          context: { type: "availability", matchIds: [after.id] },
          sms: `Line Call Club (${t.name}): ${smsIntro} Reply Y, N or M for the new time, or tap ${url}`,
          subject: `${subjectPrefix}: ${newWhen} ${eventName(after)}`,
          email:
            `Hi ${first},\n\n${intro}${currentNote}\n\n` +
            `Update your availability: ${url}?m=${after.id}\n`,
        });
      }
    } else {
      // Location or end-time update (start time unchanged).
      const details: string[] = [];
      if (analysis.locationChanged) {
        details.push(`Location is now ${locationDisplay(after)}`);
      }
      if (analysis.endChanged) {
        details.push(`time is now ${newWhen}`);
      }
      const changeText = details.join("; ");
      const tokenExpires = new Date(Math.max(after.startsAt.getTime(), now.getTime()) + 2 * DAY);
      const token = await issueToken(
        db,
        slot
          ? { kind: "lineup", personId: p.id, teamId: t.id, matchId: after.id, expiresAt: tokenExpires }
          : { kind: "availability", personId: p.id, teamId: t.id, expiresAt: tokenExpires },
      );
      const url = responseUrl(token);
      const linkLine = slot
        ? `View or update your confirmation: ${url}`
        : `Update your availability if needed: ${url}?m=${after.id}`;
      res = await notifyPerson(db, p, {
        kind: "other",
        teamId: t.id,
        at: now,
        sms: `Line Call Club (${t.name}): update for ${newWhen} ${eventName(after)} — ${changeText}. ${url}`,
        subject: `Schedule update: ${newWhen} ${eventName(after)}`,
        email: `Hi ${first},\n\n${eventLine(after)} on ${newWhen} has been updated: ${changeText}.\n\n${linkLine}\n`,
      });
    }

    const status: Outcome = res?.status ?? "failed";
    outcomes.push(status);
    if (status === "sent" || status === "outbox") {
      notified++;
      // If a rescheduled/reopened event is already inside the ask window and the
      // player hasn't answered yet, start a fresh reminder clock from now so
      // they aren't double-asked by the next scheduler run.
      if (reAskInWindow && answer === null && !slot) {
        await db
          .insert(availabilityRequest)
          .values({ matchId: after.id, personId: p.id, sentAt: now })
          .onConflictDoNothing();
      }
    }
  }

  return { notified, outcomes };
}

/**
 * Update a team event, suppress obsolete reminders/tokens when its schedule
 * changes or it is cancelled, and notify affected active players.
 */
export async function updateEvent(
  db: DB,
  teamId: string,
  matchId: string,
  input: EventUpdateInput,
  opts: { now?: Date } = {},
): Promise<ScheduleChangeResult> {
  const now = opts.now ?? new Date();
  if (input.endsAt && input.endsAt <= input.startsAt) {
    return { ok: false, error: "The end time must be after the start." };
  }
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

    const nextCandidate: Match = { ...before, ...input };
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

/**
 * True when deleting the event would erase answers, a saved or published
 * lineup, or results. Asks, reminders, drafts and links carry no history of
 * their own. The `match_keep_history` trigger (migration 0010) enforces the
 * same rule in the database.
 */
async function hasHistory(db: Pick<DB, "select">, matchId: string) {
  const [row] = await db
    .select({ id: match.id })
    .from(match)
    .where(
      and(
        eq(match.id, matchId),
        sql`(
          exists (select 1 from ${availability} where ${availability.matchId} = ${match.id})
          or exists (select 1 from ${availabilityEvent} where ${availabilityEvent.matchId} = ${match.id})
          or exists (select 1 from ${lineResult} where ${lineResult.matchId} = ${match.id})
          or exists (
            select 1 from ${lineupSlot} join ${lineup} on ${lineup.id} = ${lineupSlot.lineupId}
            where ${lineup.matchId} = ${match.id}
          )
        )`,
      ),
    );
  return !!row;
}

/**
 * Delete a team event that was entered by mistake. Events with answers, a
 * lineup or results are refused: the captain cancels them instead, which keeps
 * their history. If it was an upcoming scheduled event that players were
 * already asked about, notify them that it was cancelled.
 */
export async function deleteEvent(
  db: DB,
  teamId: string,
  matchId: string,
  opts: { now?: Date } = {},
): Promise<{ ok: true; notified: number; outcomes: Outcome[] } | { ok: false; error: string }> {
  const now = opts.now ?? new Date();
  await eventOnTeam(db, teamId, matchId);
  const [t] = await db.select().from(team).where(eq(team.id, teamId));
  if (!t) return { ok: true, notified: 0, outcomes: [] };

  const deleted = await db.transaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(match)
      .where(and(eq(match.id, matchId), eq(match.teamId, teamId)))
      .for("update");
    if (!before) return null;
    // Answers and lineup saves lock the match row too, so this check can't race them.
    if (await hasHistory(tx, matchId)) return "history" as const;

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

    await tx.delete(match).where(and(eq(match.id, matchId), eq(match.teamId, teamId)));
    return { before, recipients: affected.recipients };
  });

  if (deleted === "history") return { ok: false, error: EVENT_HAS_HISTORY };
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
