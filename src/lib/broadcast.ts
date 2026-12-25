import { and, asc, desc, eq, gt, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import type { DB } from "@/db";
import {
  availability,
  broadcast,
  broadcastRecipient,
  match,
  membership,
  person,
  responseToken,
  team,
  type Broadcast,
  type BroadcastKind,
  type Person,
  type Team,
} from "@/db/schema";
import { composeAsk, issueTokens, resolveToken, responseUrl } from "./availability";
import { flushScheduleNotice } from "./schedule";
import { channelsFor, deliveryMode, emailOptedOut, type Channel } from "./messaging/channels";
import { claimable } from "./messaging/claim";
import { composeEmail } from "./messaging/email";
import { notifyOnChannels } from "./messaging/notify";
import { eventOnTeam } from "./guards";
import { hashToken } from "./tokens";
import type { Outcome } from "./messaging/outcomes";
import { eventLine } from "./events";
import { shortWhen } from "./time";

const DAY = 86400_000;

export const BROADCAST_LABEL: Record<BroadcastKind, string> = {
  announcement: "Announcement",
  newsletter: "Newsletter",
  survey: "Survey",
  rsvp: "RSVP push",
};

export type BroadcastInput = {
  kind: BroadcastKind;
  title: string;
  body: string;
  channels: ("sms" | "email")[];
  options?: string[];
  matchId?: string | null;
  includeSchedule?: boolean;
  scheduledFor?: Date | null;
  createdBy?: string;
};

/** What's missing before a message can go out, and the form field to fix. */
export function broadcastProblem(input: BroadcastInput): { error: string; field: string } | null {
  if (!input.title.trim()) return { error: "Give it a title.", field: "title" };
  if (!input.channels.length) return { error: "Pick at least one channel.", field: "channels" };
  if (input.kind === "survey" && (input.options?.length ?? 0) < 2) return { error: "A survey needs at least two choices.", field: "options" };
  if (input.kind === "survey" && (input.options?.length ?? 0) > 8) return { error: "Keep up to eight choices.", field: "options" };
  if (input.kind === "survey" && new Set(input.options).size !== input.options?.length) return { error: "Give each choice a different name.", field: "options" };
  if (input.kind === "rsvp" && !input.matchId) return { error: "Pick the event to collect RSVPs for.", field: "matchId" };
  if (input.kind !== "rsvp" && input.kind !== "survey" && !input.body.trim()) return { error: "Write the message.", field: "body" };
  return null;
}

export function validateBroadcast(input: BroadcastInput): string | null {
  return broadcastProblem(input)?.error ?? null;
}

export class BroadcastChangedError extends Error {
  /** `newer`: someone saved another version, which can still be edited. */
  constructor(message: string, readonly newer = false) {
    super(message);
  }
}

/** Save a draft, schedule it, or send it immediately. All IDs are checked against the team. */
export async function saveBroadcast(
  db: DB,
  teamId: string,
  input: BroadcastInput,
  opts: { id?: string; intent: "draft" | "schedule" | "send"; now?: Date; newId?: string; expectedUpdate?: Date; reviewed?: BroadcastPreview["recipients"] },
) {
  const now = opts.now ?? new Date();
  if (input.kind === "rsvp" && input.matchId) {
    const [ev] = await db.select({ id: match.id }).from(match).where(and(eq(match.id, input.matchId), eq(match.teamId, teamId)));
    if (!ev) throw new Error("That event isn't on this team.");
  }
  const values = {
    teamId,
    kind: input.kind,
    title: input.title.trim(),
    body: input.body.trim(),
    channels: input.channels,
    options: input.kind === "survey" ? input.options ?? [] : null,
    matchId: input.kind === "rsvp" ? input.matchId ?? null : null,
    includeSchedule: !!input.includeSchedule,
    status: opts.intent === "schedule" ? ("scheduled" as const) : opts.intent === "send" ? ("sending" as const) : ("draft" as const),
    // A draft keeps the time the captain picked. Only a scheduled one goes out at it.
    scheduledFor: opts.intent === "send" ? null : input.scheduledFor ?? null,
    // Whatever stopped it before may be what the captain just fixed.
    sendAttempts: 0,
    retryAfter: null,
    updatedAt: now,
  };
  let row: Broadcast;
  if (opts.id) {
    const [updated] = await db
      .update(broadcast)
      .set(values)
      .where(and(
        eq(broadcast.id, opts.id), eq(broadcast.teamId, teamId), inArray(broadcast.status, ["draft", "scheduled"]),
        opts.expectedUpdate && eq(broadcast.updatedAt, opts.expectedUpdate),
      ))
      .returning();
    if (!updated) {
      const [newer] = await db.select({ id: broadcast.id }).from(broadcast)
        .where(and(eq(broadcast.id, opts.id), eq(broadcast.teamId, teamId), inArray(broadcast.status, ["draft", "scheduled"])));
      if (newer) throw new BroadcastChangedError("Nothing was saved or sent because the message changed first", true);
      throw new BroadcastChangedError("This message changed or was already sent. Reload to check its status before trying again");
    }
    row = updated;
  } else {
    // The same review posted twice must not create two independent broadcasts.
    const [created] = await db.insert(broadcast).values({ ...values, id: opts.newId, createdBy: input.createdBy })
      .onConflictDoNothing().returning();
    if (!created) throw new BroadcastChangedError("Already submitted. Check Messages before sending again");
    row = created;
  }
  if (opts.intent === "send") return sendBroadcast(db, teamId, row.id, now, opts.reviewed);
  return { broadcast: row, sent: 0, outcomes: [] as Outcome[] };
}

async function upcomingEvents(db: DB, t: Team, now: Date) {
  const rows = await db
    .select()
    .from(match)
    .where(and(eq(match.teamId, t.id), eq(match.status, "scheduled"), gt(match.startsAt, now), lte(match.startsAt, new Date(now.getTime() + 21 * DAY))))
    .orderBy(asc(match.startsAt));
  return rows.map((m) => `${shortWhen(m.startsAt, t.timezone)} ${eventLine(m)}${m.venue ? ` @ ${m.venue}` : ""}`);
}

/**
 * What a survey email's button calls its choice in the link. It's made from
 * the choice's words, so a link can only ever mean the words the player read,
 * however long they are and wherever they are in the list.
 */
export const choiceKey = (choice: string) => hashToken(choice).slice(0, 12);

/** The survey's own choice that a link names, if it still has it. */
export function choiceFor(b: Pick<Broadcast, "kind" | "options">, key: string) {
  return b.kind === "survey" ? b.options?.find((o) => choiceKey(o) === key) : undefined;
}

function compose(b: Broadcast, t: Team, p: Person, url: string, comingUp: string[]) {
  const first = p.name.split(" ")[0];
  const action =
    b.kind === "survey" ? "Answer here" : b.kind === "announcement" ? "Read and confirm" : "Read it here";
  const smsBody = b.kind === "survey" ? `${b.title}` : `${b.title}: ${b.body}`.slice(0, 220);
  return {
    sms: `Line Call Club (${t.name}): ${smsBody}${smsBody.length >= 220 ? "…" : ""} ${action}: ${url}`,
    subject: `${t.name}: ${b.title}`,
    ...composeEmail([
      `Hi ${first},`,
      b.body.trim(),
      ...(comingUp.length ? [{ heading: "Coming up", items: comingUp }] : []),
      b.kind === "survey"
        ? { heading: b.title, buttons: (b.options ?? []).map((o) => ({ label: o, href: `${url}?a=${choiceKey(o)}` })) }
        : { buttons: [{ label: action, href: url, primary: true }] },
    ]),
  };
}

async function membersOf(db: DB, teamId: string) {
  const rows = await db
    .select({ person })
    .from(membership)
    .innerJoin(person, eq(person.id, membership.personId))
    .where(and(eq(membership.teamId, teamId), eq(membership.active, true)))
    .orderBy(asc(person.name), asc(person.id));
  return rows.map((r) => r.person);
}

/** An RSVP push asks only players who haven't answered its event. Everything else goes to the whole team. */
async function answeredIds(db: DB, b: Pick<Broadcast, "kind" | "matchId">) {
  if (b.kind !== "rsvp" || !b.matchId) return new Set<string>();
  const rows = await db.select({ id: availability.personId }).from(availability).where(eq(availability.matchId, b.matchId));
  return new Set(rows.map((r) => r.id));
}

export type BroadcastPreview = {
  /** Everyone it would reach now, with the channels that would be used for each. */
  recipients: { id: string; name: string; channels: ("sms" | "email")[] }[];
  /** On the team, but no chosen channel works for them. */
  excluded: { name: string; reason: string }[];
  /** RSVP pushes leave out players who already answered. */
  answered: string[];
};

/** Rebuild from the live roster and event on final submit. The review never grants access. */
export async function reviewBroadcast(db: DB, teamId: string, input: BroadcastInput, now: Date, id?: string) {
  if (id) {
    const [existing] = await db.select({ id: broadcast.id }).from(broadcast)
      .where(and(eq(broadcast.id, id), eq(broadcast.teamId, teamId)));
    if (!existing) throw new Error("That broadcast can't be edited on this team.");
  }
  const event = input.kind === "rsvp" && input.matchId ? await eventOnTeam(db, teamId, input.matchId) : null;
  if (event && (event.status !== "scheduled" || event.startsAt <= now)) {
    return { error: "Choose an upcoming event. This one is no longer available", field: "matchId" };
  }
  if (event && input.scheduledFor && input.scheduledFor >= event.startsAt) {
    return { error: "Choose a time before the event starts", field: "scheduledFor" };
  }
  const preview = await previewBroadcast(db, teamId, input);
  const key = hashToken(JSON.stringify([teamId, id, input, preview.recipients, event?.startsAt, event && eventLine(event)]));
  return { preview, key, event };
}

/** Who a message would go to if it were sent now, for the captain to review first. Sends nothing. */
export async function previewBroadcast(db: DB, teamId: string, input: Pick<BroadcastInput, "kind" | "channels" | "matchId">): Promise<BroadcastPreview> {
  const [t] = await db.select().from(team).where(eq(team.id, teamId));
  if (!t) throw new Error("Team not found");
  if (input.kind === "rsvp" && input.matchId) await eventOnTeam(db, teamId, input.matchId);
  const done = await answeredIds(db, { kind: input.kind, matchId: input.matchId ?? null });
  const out: BroadcastPreview = { recipients: [], excluded: [], answered: [] };
  for (const p of await membersOf(db, teamId)) {
    if (done.has(p.id)) {
      out.answered.push(p.name);
      continue;
    }
    const reachable = channelsFor(p, deliveryMode(p.demo || t.demo));
    const channels = reachable.filter((c) => input.channels.includes(c));
    if (channels.length) out.recipients.push({ id: p.id, name: p.name, channels });
    else out.excluded.push({ name: p.name, reason: unreachableReason(p, input.channels, reachable) });
  }
  return out;
}

function unreachableReason(p: Person, chosen: ("sms" | "email")[], reachable: ("sms" | "email")[]) {
  if (reachable.length) return reachable.includes("email") ? "only reachable by email" : "only reachable by text";
  const optedOut = [p.smsOptOut && chosen.includes("sms") && "texts", emailOptedOut(p) && chosen.includes("email") && "email"].filter(Boolean);
  if (optedOut.length) return `opted out of ${optedOut.join(" and ")}`;
  if (!p.phone && !p.email) return "no phone or email";
  return "no working phone or email";
}

/**
 * Send to every active team member who hasn't received it yet (for an RSVP
 * push, every one who hasn't answered).
 * Safe to retry: each recipient row is claimed (unique per broadcast and
 * person) before the message goes out, so nobody gets it twice.
 */
export async function sendBroadcast(db: DB, teamId: string, broadcastId: string, now = new Date(), reviewed?: BroadcastPreview["recipients"]) {
  const [b] = await db
    .update(broadcast)
    .set({ status: "sending", updatedAt: now })
    .where(and(eq(broadcast.id, broadcastId), eq(broadcast.teamId, teamId), inArray(broadcast.status, ["draft", "scheduled", "sending"])))
    .returning();
  if (!b) throw new Error("That broadcast was already sent, or isn't on this team.");
  const [t] = await db.select().from(team).where(eq(team.id, b.teamId));
  const [members, answered] = await Promise.all([membersOf(db, t.id), answeredIds(db, b)]);
  const comingUp = b.kind === "newsletter" && b.includeSchedule ? await upcomingEvents(db, t, now) : [];
  const [ev] = b.matchId ? await db.select().from(match).where(and(eq(match.id, b.matchId), eq(match.teamId, t.id))) : [];
  // Flush any waiting schedule edit for this RSVP event first so players never
  // hear stale details, and skip double-emailing anyone the reschedule notice just asked.
  const flushed = b.kind === "rsvp" && ev ? await flushScheduleNotice(db, t.id, ev.id, { now, markAsked: true }) : null;
  const flushedReAsked =
    flushed && (flushed.change === "rescheduled" || flushed.change === "reopened")
      ? new Set(flushed.toldPersonIds)
      : new Set<string>();
  const audience = reviewed && new Map(reviewed.map((r) => [r.id, r.channels]));
  const pending = members.filter((p) => !answered.has(p.id) && !flushedReAsked.has(p.id));
  // The notice asked these players, so they count as sent to and a nudge can reach them.
  const askedByNotice = members.flatMap((p) => {
    const channel = !answered.has(p.id) && flushedReAsked.has(p.id) ? flushed!.channelByPerson.get(p.id) : undefined;
    return channel ? [{ broadcastId: b.id, personId: p.id, channels: [channel], sentAt: now }] : [];
  });
  const viaNotice = askedByNotice.length
    ? await db.insert(broadcastRecipient).values(askedByNotice).onConflictDoNothing().returning({ personId: broadcastRecipient.personId })
    : [];
  const claims = pending.length
    ? await db
        .insert(broadcastRecipient)
        // Overlapping sends insert in the same order, so they can't deadlock.
        .values(pending.map((p) => ({ broadcastId: b.id, personId: p.id, channels: [], sentAt: now })).sort((x, y) => (x.personId < y.personId ? -1 : 1)))
        .onConflictDoNothing()
        .returning({ id: broadcastRecipient.id, personId: broadcastRecipient.personId })
    : [];
  // Anyone without a claim was already sent this.
  const claimOf = new Map(claims.map((c) => [c.personId, c.id]));
  const to = pending
    .filter((p) => claimOf.has(p.id))
    // Don't widen an immediate send if the roster changes while the message is being saved.
    .map((person) => ({ person, channels: audience ? audience.get(person.id) ?? [] : b.channels }))
    .filter((x) => x.channels.length);
  const results = await deliverTo(db, b, t, to, ev ?? null, comingUp, now, false);
  const reached = to.map((x, i) => ({ id: claimOf.get(x.person.id)!, channels: results[i].channels })).filter((r) => r.channels.length);
  for (const group of Map.groupBy(reached, (r) => r.channels.join()).values()) {
    await db.update(broadcastRecipient).set({ channels: group[0].channels }).where(inArray(broadcastRecipient.id, group.map((r) => r.id)));
  }
  const [row] = await db
    .update(broadcast)
    .set({ status: "sent", sentAt: b.sentAt ?? now, retryAfter: null, updatedAt: now })
    .where(eq(broadcast.id, b.id))
    .returning();
  return {
    broadcast: row,
    sent: viaNotice.length + reached.length,
    outcomes: [...viaNotice.map((r) => flushed!.outcomesByPerson.get(r.personId)!), ...results.flatMap(outcomesOf)],
  };
}

/** Someone a message was claimed for but not tried for was skipped. */
const outcomesOf = (r: { outcomes: Outcome[] }) => (r.outcomes.length ? r.outcomes : ["skipped" as const]);

/** Send the broadcast to people already claimed for it. One result per person, in order. */
async function deliverTo(
  db: DB,
  b: Broadcast,
  t: Team,
  to: { person: Person; channels: Channel[] }[],
  ev: typeof match.$inferSelect | null,
  comingUp: string[],
  now: Date,
  reminder: boolean,
) {
  const event = b.kind === "rsvp" && ev?.status === "scheduled" && ev.startsAt > now ? ev : null;
  if (b.kind === "rsvp" && !event) return to.map(() => ({ channels: [], outcomes: [] }));
  const links = await issueTokens(db, to.map(({ person: p }) => ({
    kind: event ? "availability" : "broadcast",
    personId: p.id,
    teamId: t.id,
    broadcastId: b.id,
    expiresAt: event ? new Date(event.startsAt.getTime() + 2 * DAY) : new Date(now.getTime() + 30 * DAY),
  })));
  return notifyOnChannels(db, t.id, to.map(({ person: p, channels }, i) => {
    const url = responseUrl(links[i]);
    if (event) {
      const msg = composeAsk({ team: t, person: p, matches: [event], url, reminder });
      return { person: p, channels, msg: { kind: "broadcast", at: now, ...msg, context: { type: "availability", matchIds: [event.id] } } };
    }
    const msg = compose(b, t, p, url, comingUp);
    if (reminder) {
      msg.sms = `Reminder: ${msg.sms}`;
      msg.subject = `Reminder: ${msg.subject}`;
    }
    return { person: p, channels, msg: { kind: "broadcast", at: now, ...msg } };
  }));
}

/**
 * Nudge recipients who haven't responded (surveys, RSVPs) or opened
 * (announcements, newsletters). Pass personIds to ping specific people.
 */
export async function pingNonResponders(
  db: DB,
  teamId: string,
  broadcastId: string,
  opts: { personIds?: string[]; expectedPings?: Map<string, number>; now?: Date } = {},
) {
  const now = opts.now ?? new Date();
  const stats = await broadcastDetail(db, broadcastId);
  if (!stats || stats.broadcast.teamId !== teamId) throw new Error("Broadcast not found");
  const { broadcast: b, recipients } = stats;
  if (b.status !== "sent") throw new Error("Send it before nudging anyone.");
  const [t] = await db.select().from(team).where(eq(team.id, b.teamId));
  const [ev] = b.matchId ? await db.select().from(match).where(eq(match.id, b.matchId)) : [];
  const flushed = b.kind === "rsvp" && ev ? await flushScheduleNotice(db, t.id, ev.id, { now, markAsked: true }) : null;
  const flushedReAsked =
    flushed && (flushed.change === "rescheduled" || flushed.change === "reopened")
      ? new Set(flushed.toldPersonIds)
      : new Set<string>();
  const active = new Set((await membersOf(db, teamId)).map((p) => p.id));
  const targets = recipients.filter((r) =>
    active.has(r.person.id) && (!opts.personIds || opts.personIds.includes(r.person.id)) &&
    (r.state === "pending" || r.state === "unopened"),
  );
  const dueAll = targets.filter((r) => !opts.expectedPings || opts.expectedPings.get(r.id) === r.pings);
  const flushedOutcomes: Outcome[] = [];
  const due: typeof dueAll = [];
  for (const r of dueAll) {
    if (flushedReAsked.has(r.person.id)) {
      flushedOutcomes.push(flushed!.outcomesByPerson.get(r.person.id) ?? "sent");
    } else {
      due.push(r);
    }
  }
  const pingsAre = (r: (typeof due)[number], pings: number) => and(eq(broadcastRecipient.id, r.id), eq(broadcastRecipient.pings, pings));
  const claims = due.length
    ? await db.update(broadcastRecipient).set({ pings: sql`${broadcastRecipient.pings} + 1` })
        .where(claimable(db, broadcastRecipient, due.map((r) => pingsAre(r, r.pings))))
        .returning({ id: broadcastRecipient.id })
    : [];
  const mine = new Set(claims.map((c) => c.id));
  const to = due.filter((r) => mine.has(r.id));
  const results = await deliverTo(db, b, t, to.map((r) => ({ person: r.person, channels: b.channels })), ev ?? null, [], now, true);
  const unsent = to.filter((_, i) => !results[i].channels.length && !results[i].outcomes.includes("unknown"));
  if (unsent.length) {
    await db.update(broadcastRecipient).set({ pings: sql`${broadcastRecipient.pings} - 1` })
      .where(or(...unsent.map((r) => pingsAre(r, r.pings + 1))));
  }
  const flushedPinged = flushedOutcomes.filter((o) => o === "sent" || o === "outbox").length;
  return { pinged: flushedPinged + results.filter((r) => r.channels.length).length, outcomes: [...flushedOutcomes, ...results.flatMap(outcomesOf)] };
}

/** Tries at sending a scheduled broadcast before leaving it to the captain. scripts/supabase-cron.sql has the same number. */
export const MAX_BROADCAST_ATTEMPTS = 8;
/** The wait after the first failed try. Each one after that is twice as long, so the last try is about four hours after the first. */
export const BROADCAST_RETRY_MS = 2 * 60_000;

/** Its time came and every try failed. It stays as it is until the captain saves or sends it again. */
export const gaveUpSending = (b: Pick<Broadcast, "status" | "sendAttempts">) => b.status === "scheduled" && b.sendAttempts >= MAX_BROADCAST_ATTEMPTS;

/**
 * Scheduled broadcasts whose time has come. In production the database asks
 * for this every minute that one is (docs/dispatch.md), and the scheduler does
 * it on every run. One that fails doesn't hold up the others, and is tried
 * again less and less often. Returns how many went out and how many failed.
 */
export async function sendDueBroadcasts(db: DB, now = new Date()) {
  const dueAt = sql`coalesce(${broadcast.retryAfter}, ${broadcast.scheduledFor})`;
  const isDue = and(eq(broadcast.status, "scheduled"), lt(broadcast.sendAttempts, MAX_BROADCAST_ATTEMPTS), sql`${dueAt} <= ${now.toISOString()}::timestamptz`);
  const due = await db.select({ id: broadcast.id }).from(broadcast).where(isDue).orderBy(dueAt, asc(broadcast.id));
  const count = { sent: 0, failed: 0 };
  for (const { id } of due) {
    let b: Broadcast | undefined;
    try {
      // Claimed one at a time, so overlapping runs don't both send it and a run that stops leaves the rest due.
      [b] = await db.update(broadcast).set({ status: "sending", updatedAt: now }).where(and(eq(broadcast.id, id), isDue)).returning();
      if (!b) continue;
      await sendBroadcast(db, b.teamId, b.id, now);
      count.sent++;
    } catch (error) {
      count.failed++;
      console.error("Couldn't send a scheduled broadcast", id, error);
      if (b) await tryAgainLater(db, b, now);
    }
  }
  return count;
}

/**
 * Trying again can't send it to anyone twice, because everyone is claimed
 * before it goes out to them. That also means it won't reach people who were
 * claimed but not sent to when it failed.
 */
async function tryAgainLater(db: DB, b: Broadcast, now: Date) {
  await db
    .update(broadcast)
    .set({ status: "scheduled", sendAttempts: b.sendAttempts + 1, retryAfter: new Date(now.getTime() + BROADCAST_RETRY_MS * 2 ** b.sendAttempts) })
    .where(and(eq(broadcast.id, b.id), eq(broadcast.status, "sending")))
    .catch((error) => console.error("Couldn't put a scheduled broadcast back", b.id, error));
}

/** The player opened their broadcast link (recorded from the browser, not on GET). */
export async function markBroadcastOpened(db: DB, token: string, now = new Date()) {
  const tok = await resolveToken(db, token, now);
  if (!tok?.broadcastId) return false;
  await db
    .update(broadcastRecipient)
    .set({ openedAt: now })
    .where(
      and(
        eq(broadcastRecipient.broadcastId, tok.broadcastId),
        eq(broadcastRecipient.personId, tok.personId),
        isNull(broadcastRecipient.openedAt),
      ),
    );
  await db.update(responseToken).set({ lastUsedAt: now }).where(eq(responseToken.id, tok.id));
  return true;
}

export class BroadcastAnswerError extends Error {}

/** Survey choice, or "ack" for an announcement/newsletter. */
export async function answerBroadcast(db: DB, token: string, answer: string, now = new Date()) {
  const tok = await resolveToken(db, token, now);
  if (!tok || tok.kind !== "broadcast" || !tok.broadcastId) throw new BroadcastAnswerError("This link has expired.");
  const [b] = await db.select().from(broadcast).where(eq(broadcast.id, tok.broadcastId));
  if (!b) throw new BroadcastAnswerError("This link has expired.");
  if (b.kind === "survey" && !(b.options ?? []).includes(answer)) throw new BroadcastAnswerError("Pick one of the choices.");
  if (b.kind !== "survey" && answer !== "ack") throw new BroadcastAnswerError("Bad answer");
  await db
    .update(broadcastRecipient)
    .set({ answer, answeredAt: now, openedAt: sql`coalesce(${broadcastRecipient.openedAt}, ${now})` })
    .where(and(eq(broadcastRecipient.broadcastId, b.id), eq(broadcastRecipient.personId, tok.personId)));
  await db.update(responseToken).set({ lastUsedAt: now }).where(eq(responseToken.id, tok.id));
  return b;
}

export type RecipientState = "responded" | "pending" | "opened" | "unopened" | "unreachable";

type RecipientRow = { r: typeof broadcastRecipient.$inferSelect; person: Person };
type RsvpRow = typeof availability.$inferSelect;

/** Every recipient's current state for one broadcast. RSVP answers come from availability. */
function detailOf(b: Broadcast, rows: RecipientRow[], rsvp: RsvpRow[]) {
  const answers = new Map(b.kind === "rsvp" ? rsvp.map((a) => [a.personId, a]) : []);
  const recipients = rows.map(({ r, person: p }) => {
    const rsvpAnswer = answers.get(p.id);
    const answer = b.kind === "rsvp" ? rsvpAnswer?.response ?? null : r.answer;
    const answeredAt = b.kind === "rsvp" ? rsvpAnswer?.respondedAt ?? null : r.answeredAt;
    const expectsAnswer = b.kind === "survey" || b.kind === "rsvp";
    let state: RecipientState;
    if (!r.channels.length) state = "unreachable";
    else if (expectsAnswer) state = answer ? "responded" : "pending";
    else state = r.answer ? "responded" : r.openedAt ? "opened" : "unopened";
    return { ...r, person: p, answer, answeredAt, state };
  });
  return { broadcast: b, recipients, summary: summarize(b, recipients) };
}

/** Recipients and RSVP answers for any number of broadcasts, in two queries. */
async function detailsOf(db: DB, list: Broadcast[]) {
  if (!list.length) return [];
  const eventIds = [...new Set(list.filter((b) => b.kind === "rsvp" && b.matchId).map((b) => b.matchId!))];
  const [rows, rsvp] = await Promise.all([
    db
      .select({ r: broadcastRecipient, person })
      .from(broadcastRecipient)
      .innerJoin(person, eq(person.id, broadcastRecipient.personId))
      .where(inArray(broadcastRecipient.broadcastId, list.map((b) => b.id)))
      .orderBy(asc(person.name)),
    eventIds.length ? db.select().from(availability).where(inArray(availability.matchId, eventIds)) : [],
  ]);
  const rowsBy = Map.groupBy(rows, (x) => x.r.broadcastId);
  const rsvpBy = Map.groupBy(rsvp, (a) => a.matchId);
  return list.map((b) => detailOf(b, rowsBy.get(b.id) ?? [], (b.matchId && rsvpBy.get(b.matchId)) || []));
}

/** One broadcast with every recipient's current state. */
export async function broadcastDetail(db: DB, broadcastId: string) {
  const list = await db.select().from(broadcast).where(eq(broadcast.id, broadcastId));
  const [detail] = await detailsOf(db, list);
  return detail ?? null;
}

export function summarize(
  b: Pick<Broadcast, "kind">,
  recipients: { channels: string[]; openedAt: Date | null; answer: string | null; state: RecipientState }[],
) {
  const reached = recipients.filter((r) => r.channels.length);
  const opened = reached.filter((r) => r.openedAt || r.answer).length;
  const responded = reached.filter((r) => r.state === "responded").length;
  const tally: Record<string, number> = {};
  for (const r of reached) if (r.answer) tally[r.answer] = (tally[r.answer] ?? 0) + 1;
  return {
    recipients: recipients.length,
    reached: reached.length,
    unreachable: recipients.length - reached.length,
    opened,
    responded,
    /** Share of reached people who opened their link (tracked from the browser, not an email pixel). */
    openRate: reached.length ? opened / reached.length : null,
    responseRate: reached.length ? responded / reached.length : null,
    tally,
  };
}

/** Every broadcast for a team, newest first, with recipients. Three queries however many there are. */
export async function teamBroadcasts(db: DB, teamId: string) {
  return detailsOf(db, await db.select().from(broadcast).where(eq(broadcast.teamId, teamId)).orderBy(desc(broadcast.createdAt)));
}

/** Sent surveys and RSVP pushes still waiting on someone, newest first. For the Overview's to-do list. */
export async function pendingBroadcasts(db: DB, teamId: string) {
  const list = await db
    .select()
    .from(broadcast)
    .where(and(eq(broadcast.teamId, teamId), eq(broadcast.status, "sent"), inArray(broadcast.kind, ["survey", "rsvp"])))
    .orderBy(desc(broadcast.createdAt));
  return (await detailsOf(db, list))
    .map((d) => ({ title: d.broadcast.title, pending: d.recipients.filter((r) => r.state === "pending").length }))
    .filter((b) => b.pending > 0);
}

/** Only drafts and scheduled broadcasts can be deleted; sent ones are the record. */
export async function deleteBroadcast(db: DB, teamId: string, broadcastId: string) {
  await db
    .delete(broadcast)
    .where(and(eq(broadcast.id, broadcastId), eq(broadcast.teamId, teamId), inArray(broadcast.status, ["draft", "scheduled"])));
}
