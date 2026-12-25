"use server";

import { redirect } from "next/navigation";
import { refresh, revalidatePath } from "next/cache";
import { format } from "date-fns";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import {
  BROADCAST_KINDS,
  DEFAULT_TEAM_SETTINGS,
  EVENT_KINDS,
  RESPONSES,
  lineupDraft,
  match,
  membership,
  person,
  team,
  type BroadcastKind,
  type EventKind,
  type LineCompletion,
  type Response,
} from "@/db/schema";
import {
  confirmSupabaseLogin,
  consumeLoginToken,
  getCurrentUser,
  loginWithDemoEmail,
  logout,
  requestLogin,
  requireCaptain,
  requireOutboxAdmin,
  requireUser,
  startDemoSession,
} from "@/lib/auth";
import { createDemoTeam, demoCodeMatches, demoPlayerLink, demoTeamCap, demoTeamCount } from "@/lib/demo";
import {
  answerFromLink,
  askPlayers,
  handleInboundSms,
  nudgePlayers,
  recordResponse,
  runScheduled,
  seasonEventIds,
  startAutoAsks,
  stopAutoAsks,
  undoCaptainAnswer,
  type UndoAnswerResult,
} from "@/lib/availability";
import {
  LINEUP_RESULTS_LOCKED,
  LineupConflictError,
  PUBLISHED_LINEUP_LOCKED,
  STALE_DRAFT_ERROR,
  STALE_REVIEW_ERROR,
  STALE_LINEUP_ERROR,
  loadMatchContext,
  publishLineup,
  retryLineupNotices,
  saveLineup,
  saveLineupDraft,
} from "@/lib/lineup-service";
import { deliverySummary, sendSummary } from "@/lib/messaging/outcomes";
import { suggestLineup, type Slots } from "@/lib/lineup";
import {
  answerBroadcast,
  BroadcastAnswerError,
  deleteBroadcast,
  markBroadcastOpened,
  pingNonResponders,
  saveBroadcast,
  broadcastProblem,
  reviewBroadcast,
  BroadcastChangedError,
  type BroadcastPreview,
} from "@/lib/broadcast";
import { normalizePhone, parseRoster, parseSchedule, playerRating } from "@/lib/parse";
import { fromLocalInput, inTz, sendWhen, shortWhen, toLocalInput, ymd } from "@/lib/time";
import { defaultEventEnd, eventName, eventTimesError } from "@/lib/events";
import { eventOnTeam, personOnTeam } from "@/lib/guards";
import { saveLineResults } from "@/lib/results";
import { deleteEvent, sendScheduleNoticeNow, updateEvent } from "@/lib/schedule";
import { hasPlaceholderName, importRoster, saveMember, setOwnName } from "@/lib/people";
import { NTRP_LEVELS } from "@/lib/usta";
import { playStyleInput } from "@/lib/play-style";
import { setAccountColorMode, setAccountTheme, setAccountWhimsy } from "@/lib/preferences";
import {
  eligibilityStatusSchema,
  lineCompletionSchema,
  matchStageSchema,
  parseChampionshipRulesForm,
  presetChampionshipRules,
  resolveChampionshipRules,
  withDistrictMinimum,
} from "@/lib/eligibility";

export type BroadcastReview = BroadcastPreview & {
  intent: "send" | "schedule";
  key: string;
  submissionId: string;
  event: string | null;
  title: string;
  body: string;
  options: string[];
  includeSchedule: boolean;
  changed: boolean;
  /** "Monday at 6:30 PM ET" in the team's time zone. Null sends right away. */
  when: string | null;
};

export type FormState =
  | {
      error?: string;
      message?: string;
      devLink?: string;
      /** The form field `error` is about. */
      field?: string;
      /** New field values, e.g. the pasted lines that still need fixing. */
      values?: Record<string, string>;
      /** A message to look over before it goes out. */
      review?: BroadcastReview;
    }
  | undefined;

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

// --- Auth -------------------------------------------------------------------

export async function loginAction(_: FormState, fd: FormData): Promise<FormState> {
  const email = str(fd, "email");
  const demo = await loginWithDemoEmail(email);
  if (demo) {
    if (!demo.ok) return { error: demo.error };
    redirect(`/teams/${demo.teamId}`);
  }
  const r = await requestLogin(email);
  if (!r.ok) return { error: r.error };
  if (r.devLink) return { devLink: r.devLink };
  return { message: "If that address has an account, a sign-in link is on its way" };
}

export async function confirmSupabaseLoginAction(fd: FormData) {
  const ok = await confirmSupabaseLogin(str(fd, "token_hash"));
  redirect(ok ? "/teams" : "/?expired=1");
}

/** Verify the new SSR cookies before leaving the sign-in form. */
export async function checkPasskeyLoginAction() {
  const user = await getCurrentUser();
  return !!user?.authUserId && !user.demo;
}

export async function confirmLoginAction(fd: FormData) {
  const ok = await consumeLoginToken(str(fd, "token"));
  redirect(ok ? "/teams" : "/?expired=1");
}

export async function logoutAction() {
  await logout();
  redirect("/");
}

export async function saveThemeAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const result = await setAccountTheme(await getDb(), user, fd.get("theme"));
  if (!result.error) refresh();
  return result;
}

export async function saveColorModeAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const result = await setAccountColorMode(await getDb(), user, fd.get("colorMode"));
  if (!result.error) refresh();
  return result;
}

export async function saveWhimsyAction(disabled: boolean): Promise<FormState> {
  const user = await requireUser();
  const result = await setAccountWhimsy(await getDb(), user, typeof disabled === "boolean" ? !disabled : disabled);
  if (!result.error) refresh();
  return result;
}

// --- Teams --------------------------------------------------------------------

export async function saveMyNameAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const firstTime = hasPlaceholderName(user);
  const r = await setOwnName(await getDb(), user.id, fd.get("name"));
  if ("error" in r) return { error: r.error };
  revalidatePath("/", "layout");
  return { message: firstTime ? `Thanks, ${r.name}` : `Name updated to ${r.name}` };
}

export async function createTeamAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const name = str(fd, "name");
  const level = Number(str(fd, "level"));
  const gender = str(fd, "gender") === "women" ? "women" : "men";
  if (!name) return { error: "Give the team a name", field: "name" };
  if (!z.literal(NTRP_LEVELS).safeParse(level).success) return { error: "Pick an NTRP level", field: "level" };
  const db = await getDb();
  const section = str(fd, "section") || null;
  const district = str(fd, "district") || null;
  const playoffMinMatches = Number(str(fd, "playoffMinMatches") || DEFAULT_TEAM_SETTINGS.playoffMinMatches);
  const championshipRules = withDistrictMinimum(presetChampionshipRules(section, district), playoffMinMatches);
  if (!championshipRules) return { error: "Matches for playoffs must be a whole number from 0 to 20." };
  const t = await db.transaction(async (tx) => {
    const [t] = await tx
      .insert(team)
      .values({
        name,
        gender,
        level,
        section,
        district,
        league: str(fd, "league") || null,
        flight: str(fd, "flight") || null,
        homeVenue: str(fd, "homeVenue") || null,
        timezone: str(fd, "timezone") || "America/New_York",
        // A demo captain's teams are sandboxes too, so they're wiped with the demo.
        demo: user.demo,
        settings: {
          ...DEFAULT_TEAM_SETTINGS,
          playoffMinMatches,
          championshipRules,
          matchFee: Number(str(fd, "matchFee")) || undefined,
        },
      })
      .returning();
    await tx.insert(membership).values({ teamId: t.id, personId: user.id, role: "captain" });
    // A new account joins its first roster as captain. Never replace a saved rating.
    if (!user.demo && user.ntrp == null) {
      await tx.update(person).set({ ntrp: level }).where(and(eq(person.id, user.id), isNull(person.ntrp)));
    }
    return t;
  });
  redirect(`/teams/${t.id}/roster`);
}

export async function updateTeamSettingsAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const [t] = await db.select().from(team).where(eq(team.id, teamId));
  const num = (k: string, d: number) => {
    const v = Number(str(fd, k));
    return Number.isFinite(v) && str(fd, k) !== "" ? v : d;
  };
  const s = { ...DEFAULT_TEAM_SETTINGS, ...t.settings };
  const currentRules = resolveChampionshipRules(t);
  let nextRules = currentRules;
  if (fd.has("championshipRulesPresent")) {
    const parsed = parseChampionshipRulesForm(fd, currentRules);
    if (!parsed.ok) return { error: parsed.error };
    nextRules = parsed.rules;
  } else if (str(fd, "playoffMinMatches")) {
    // A settings page opened before the rules table existed.
    const updated = withDistrictMinimum(currentRules, Number(str(fd, "playoffMinMatches")));
    if (!updated) return { error: "Matches for playoffs must be a whole number from 0 to 20." };
    nextRules = updated;
  }
  await db
    .update(team)
    .set({
      homeVenue: str(fd, "homeVenue") || null,
      settings: {
        ...s, // keep what this form doesn't show, such as broadcastChannels
        askDaysAhead: num("askDaysAhead", s.askDaysAhead),
        firstReminderAfterHours: num("firstReminderAfterHours", s.firstReminderAfterHours),
        finalReminderHoursBefore: num("finalReminderHoursBefore", s.finalReminderHoursBefore),
        captainAlertHoursBefore: num("captainAlertHoursBefore", s.captainAlertHoursBefore),
        playoffMinMatches: nextRules.districts.minMatches,
        championshipRules: nextRules,
        matchFee: num("matchFee", s.matchFee ?? 0) || undefined,
      },
    })
    .where(eq(team.id, teamId));
  revalidatePath(`/teams/${teamId}`, "layout");
  return { message: "Saved" };
}

// --- Roster -------------------------------------------------------------------

export async function addRosterAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const { rows, unread } = parseRoster(str(fd, "roster"));
  if (!rows.length) return {
    error: unread.length ? "Check each player’s name and NTRP rating (for example, 3.5 or 3.5C)" : "No players found (put one player per line)",
    field: "roster",
  };
  const { added, updated, conflicts } = await importRoster(await getDb(), teamId, rows);
  revalidatePath(`/teams/${teamId}`, "layout");
  const done = `Added ${added} player${added === 1 ? "" : "s"}${updated ? `, updated ${updated}` : ""}.${
    conflicts ? ` Skipped ${conflicts} requiring contact, rating or role review.` : ""
  }`;
  if (!unread.length) return { message: done };
  return {
    message: done,
    error: "Check the names and NTRP ratings left in the box and add again.",
    field: "roster",
    values: { roster: unread.join("\n") },
  };
}

function ratingFields(fd: FormData) {
  return playerRating.safeParse({
    ntrp: Number(str(fd, "ntrp")),
    ratingType: str(fd, "ratingType") || null,
  });
}

export async function addPlayerAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const name = str(fd, "name");
  if (!name) return { error: "Enter the player's name", field: "name" };
  const rating = ratingFields(fd);
  if (!rating.success) return { error: "Choose a valid NTRP rating", field: "ntrp" };
  const phone = normalizePhone(str(fd, "phone"));
  if (str(fd, "phone") && !phone) return { error: "Enter a valid mobile number", field: "phone" };
  const email = str(fd, "email").toLowerCase() || null;
  if (email && !z.email().safeParse(email).success) return { error: "Enter a valid email address", field: "email" };
  const result = await importRoster(await getDb(), teamId, [{ name, phone, email, ...rating.data }], "single");
  if (result.conflicts) return { error: "Check the player’s contact details, rating and team role before adding them" };
  revalidatePath(`/teams/${teamId}`, "layout");
  return { message: result.added ? "Added 1 player" : result.updated ? "Updated 1 player" : "Already on the roster" };
}

export async function saveNotesAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const ms = await personOnTeam(db, teamId, str(fd, "personId"));
  await db.update(membership).set({ notes: str(fd, "notes") || null }).where(eq(membership.id, ms.id));
  revalidatePath(`/teams/${teamId}/roster`);
  return { message: "Notes saved" };
}

export async function updateMemberAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const style = playStyleInput.safeParse({ hand: str(fd, "hand"), courtSide: str(fd, "courtSide") });
  if (!style.success) return { error: "Choose a valid hand and doubles side." };
  const rating = ratingFields(fd);
  if (!rating.success) return { error: "Choose a valid NTRP rating", field: "ntrp" };
  const utr = Number(str(fd, "utr"));
  const phoneRaw = str(fd, "phone");
  // Both decide who can open the team. A form left open may hold older ones, so only a change made in it counts.
  const role = str(fd, "role");
  const active = fd.get("active") === "on";
  const prefers = str(fd, "prefers");
  const eligibilityRaw = str(fd, "eligibilityStatus");
  const eligibilityParsed = eligibilityRaw ? eligibilityStatusSchema.safeParse(eligibilityRaw) : null;
  if (eligibilityParsed && !eligibilityParsed.success) return { error: "Choose a valid eligibility status." };
  const result = await saveMember(await getDb(), teamId, str(fd, "personId"), {
    ...style.data,
    name: str(fd, "name") || undefined,
    contact: fd.has("channel") ? {
      phone: phoneRaw ? normalizePhone(phoneRaw) : null,
      email: str(fd, "email").toLowerCase() || null,
      channel: str(fd, "channel") === "email" ? "email" : "sms",
    } : undefined,
    ...rating.data,
    utr: str(fd, "utr") && Number.isFinite(utr) && utr > 0 && utr <= 16.5 ? utr : null,
  }, {
    role: str(fd, "roleWas") === role ? undefined : role === "captain" || role === "co-captain" ? role : "player",
    prefers: prefers === "singles" || prefers === "doubles" ? prefers : "either",
    ustaExpires: str(fd, "ustaExpires") || null,
    onTennisLink: fd.get("onTennisLink") === "on",
    eligibilityStatus: eligibilityParsed ? eligibilityParsed.data : undefined,
    active: str(fd, "activeWas") === (active ? "on" : "off") ? undefined : active,
    statusNote: str(fd, "statusNote") || null,
  });
  if ("error" in result) return result;
  revalidatePath(`/teams/${teamId}`, "layout");
  return result;
}

// --- Schedule -----------------------------------------------------------------

export async function addScheduleAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const [t] = await db.select().from(team).where(eq(team.id, teamId));
  const { rows, errors, rejected } = parseSchedule(str(fd, "schedule"), {
    timezone: t.timezone,
    reference: new Date(),
    homeVenue: t.homeVenue,
  });
  if (!rows.length) return { error: errors.join(" ") || "No matches found", field: "schedule" };
  await db.insert(match).values(rows.map((r) => ({ teamId, ...r, endsAt: defaultEventEnd("match", r.startsAt) })));
  revalidatePath(`/teams/${teamId}`, "layout");
  const done = `Added ${rows.length} match${rows.length === 1 ? "" : "es"}: ${rows.map((r) => `${shortWhen(r.startsAt, t.timezone)} vs ${r.opponent}`).join(", ")}.`;
  if (!errors.length) return { message: done };
  return {
    message: done,
    // Only the lines that didn't work stay in the box, so adding again can't repeat the others.
    error: `Still in the box to fix: ${errors.join(" ")}`,
    field: "schedule",
    values: { schedule: rejected.join("\n") },
  };
}

export async function updateMatchAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const [t] = await db.select().from(team).where(eq(team.id, teamId));
  const startsAt = fromLocalInput(str(fd, "startsAt"), t.timezone);
  if (!startsAt) return { error: "Pick a date and time", field: "startsAt" };
  const status = str(fd, "status");
  const fields = eventFields(fd, t.timezone, startsAt);
  if ("error" in fields) return fields;
  const times = eventTimesError(startsAt, fields.endsAt);
  if (times) return { error: times, field: "endsAt" };
  const r = await updateEvent(
    db,
    teamId,
    str(fd, "matchId"),
    {
      ...fields,
      startsAt,
      status: status === "cancelled" || status === "played" ? status : "scheduled",
    },
    { expectedVersion: str(fd, "eventVersion") },
  );
  if (!r.ok) {
    // Bring in what changed, so the captain can decide what to do about it.
    if (r.stale) revalidatePath(`/teams/${teamId}`, "layout");
    return { error: r.error };
  }
  revalidatePath(`/teams/${teamId}`, "layout");
  if (r.reverted) return { message: "Saved, and nobody needs a message because it’s back to what they were told" };
  const cutOff = r.unreachable
    ? `${r.unreachable === 1 ? "1 affected player has" : `${r.unreachable} affected players have`} no working phone or email, so let them know yourself`
    : "";
  if (r.pending) {
    const who = r.pending.recipients === 1 ? "1 player" : `${r.pending.recipients} players`;
    const when = format(inTz(r.pending.dueAt, t.timezone), "h:mm a");
    return { message: `Saved, and ${who} will hear about it around ${when}${cutOff && `. Also, ${cutOff}`}` };
  }
  if (cutOff) return { message: `Saved, but ${cutOff}` };
  // Nothing retries a notice that went out right away, so name who it missed.
  const summary = [
    sendSummary({ outcomes: r.outcomes.filter((o) => o !== "failed"), unreachable: [] }),
    r.missed && `Couldn’t reach ${r.missed.join(", ")}, so let them know yourself`,
  ].filter(Boolean).join(". ");
  if (!summary) return { message: "Saved" };
  return { message: `Saved. ${summary}` };
}

export async function sendScheduleNoticeNowAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const r = await sendScheduleNoticeNow(db, teamId, str(fd, "matchId"));
  revalidatePath(`/teams/${teamId}`, "layout");
  const summary = [
    sendSummary({ outcomes: r.outcomes.filter((o) => o !== "failed"), unreachable: [] }),
    r.refused.length && `Couldn’t reach ${r.refused.join(", ")} yet, so we’ll keep trying`,
    r.unreachable.length && `${r.unreachable.join(", ")} ${r.unreachable.length === 1 ? "has" : "have"} no working phone or email, so let them know yourself`,
  ].filter(Boolean).join(". ");
  if (r.failed && !r.notified && !r.outcomes.includes("unknown")) return { error: summary };
  return { message: summary || "Nothing waiting to send" };
}

/** Shared fields of the add/edit event forms. */
function eventFields(fd: FormData, tz: string, startsAt: Date) {
  const kindRaw = str(fd, "kind");
  const kind: EventKind = (EVENT_KINDS as readonly string[]).includes(kindRaw) ? (kindRaw as EventKind) : "match";
  const stageRaw = str(fd, "stage");
  const stageParsed = stageRaw ? matchStageSchema.safeParse(stageRaw) : null;
  if (stageParsed && !stageParsed.success) return { error: "Choose a valid match stage.", field: "stage" };
  const opponent = str(fd, "opponent");
  if (kind === "match" && !opponent) return { error: "Enter the opponent", field: "opponent" };
  const price = str(fd, "price").replace(/[$,]/g, "");
  const priceNum = Number(price);
  const capacity = Number(str(fd, "capacity"));
  const endsRaw = str(fd, "endsAt");
  // A fall-back hour can occur twice. Prefer the instant that gives the suggested duration.
  const suggested = defaultEventEnd(kind, startsAt);
  const endsAt = endsRaw === toLocalInput(suggested, tz) ? suggested : endsRaw ? fromLocalInput(endsRaw, tz) : null;
  if (endsRaw && !endsAt) return { error: "Choose a valid end time in the team’s time zone", field: "endsAt" };
  if (price && (!/^\d*(?:\.\d{1,2})?$/.test(price) || !Number.isFinite(priceNum) || priceNum > 21474836.47)) {
    return { error: "Enter a price in dollars and cents", field: "price" };
  }
  return {
    kind,
    // Undefined when the form didn't send it: new matches default to local, edits keep their stage.
    stage: kind === "match" ? stageParsed?.data : ("local" as const),
    title: kind === "match" ? null : str(fd, "title") || null,
    opponent: kind === "match" ? opponent : "",
    homeAway: (str(fd, "homeAway") === "away" ? "away" : "home") as "home" | "away",
    venue: str(fd, "venue") || null,
    notes: str(fd, "notes") || null,
    priceCents: price ? Math.round(priceNum * 100) : null,
    priceNote: str(fd, "priceNote") || null,
    capacity: Number.isInteger(capacity) && capacity > 0 ? capacity : null,
    leader: str(fd, "leader") || null,
    endsAt,
  };
}

export async function createEventAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const [t] = await db.select().from(team).where(eq(team.id, teamId));
  const startsAt = fromLocalInput(str(fd, "startsAt"), t.timezone);
  if (!startsAt) return { error: "Pick a date and time", field: "startsAt" };
  const fields = eventFields(fd, t.timezone, startsAt);
  if ("error" in fields) return fields;
  const times = eventTimesError(startsAt, fields.endsAt);
  if (times) return { error: times, field: "endsAt" };
  await db.insert(match).values({ teamId, startsAt, ...fields, endsAt: fields.endsAt ?? defaultEventEnd(fields.kind, startsAt) });
  revalidatePath(`/teams/${teamId}`, "layout");
  return { message: `Added ${fields.kind === "match" ? `the match vs ${fields.opponent}` : `the ${fields.kind}`}.` };
}

export async function deleteMatchAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const r = await deleteEvent(db, teamId, str(fd, "matchId"), { expectedVersion: str(fd, "eventVersion") });
  if (!r.ok) {
    if (r.stale) revalidatePath(`/teams/${teamId}`, "layout");
    return { error: r.error };
  }
  revalidatePath(`/teams/${teamId}`, "layout");
  redirect(`/teams/${teamId}/schedule`);
}

// --- Availability -------------------------------------------------------------

/** Ask everyone who hasn't been asked yet about the events in a range the captain just looked over. */
export async function askNowAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const scope = str(fd, "scope");
  if (scope !== "window" && scope !== "season") return { error: "Choose a date range to review first" };
  const season = scope === "season";
  const matchIds = season ? await seasonEventIds(db, teamId) : undefined;
  const r = await askPlayers(db, teamId, { matchIds, review: str(fd, "review") });
  revalidatePath(`/teams/${teamId}`, "layout");
  if (r.stale) return { error: "The events or players changed. Check the updated list before sending" };
  return { message: sendSummary(r) || "Nobody new to ask. Everyone has been asked already or has answered" };
}

/** Approve automatic requests and reminders, sending the first ones the captain just looked over. */
export async function startAutoAsksAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const r = await startAutoAsks(await getDb(), teamId, { review: str(fd, "review") });
  revalidatePath(`/teams/${teamId}`, "layout");
  if (r.stale) return { error: "The events or players changed. Check the updated list before turning this on" };
  return { message: sendSummary(r) || "Turned on" };
}

export async function stopAutoAsksAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  await stopAutoAsks(await getDb(), teamId);
  revalidatePath(`/teams/${teamId}`, "layout");
  return { message: "Turned off" };
}

export type SetAnswerResult = {
  /** Names this entry for undoAnswerAction. Null when the answer was already that. */
  eventId: string | null;
  /** The published lineup spot a No just gave up. Captains get a message about it in a few minutes. */
  dropoutLine: string | null;
};

/** Captain records an answer on a player's behalf (e.g. told in person). */
export async function captainSetAnswerAction(fd: FormData): Promise<SetAnswerResult | undefined> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const response = str(fd, "response") as Response;
  if (!RESPONSES.includes(response)) return;
  const db = await getDb();
  const [m, ms] = await Promise.all([
    eventOnTeam(db, teamId, str(fd, "matchId")),
    personOnTeam(db, teamId, str(fd, "personId")),
  ]);
  const r = await recordResponse(db, { matchId: m.id, personId: ms.personId, response, source: "captain" });
  revalidatePath(`/teams/${teamId}`, "layout");
  return { eventId: r.changed ? r.eventId : null, dropoutLine: (r.changed && r.dropoutLine) || null };
}

/** Take back an answer this captain just entered by mistake. */
export async function undoAnswerAction(teamId: string, eventId: string): Promise<UndoAnswerResult> {
  await requireCaptain(teamId);
  const id = z.uuid().safeParse(eventId);
  if (!id.success) return { ok: false, error: "Reload and try again" };
  const r = await undoCaptainAnswer(await getDb(), teamId, id.data);
  revalidatePath(`/teams/${teamId}`, "layout");
  return r;
}

/** Captain asks or reminds one event's players (or one player) right now. */
export async function remindAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const people = z.array(z.uuid()).nonempty().safeParse(fd.getAll("personId"));
  if (!people.success) return { error: "Review who to contact before sending" };
  const r = await nudgePlayers(db, teamId, str(fd, "matchId"), {
    personIds: people.data,
    reviewedStart: str(fd, "startsAt"),
    includeMaybe: str(fd, "includeMaybe") === "1",
  });
  revalidatePath(`/teams/${teamId}`, "layout");
  if ("stale" in r) return { error: "The start time changed. Review this event again before sending" };
  return { message: sendSummary(r) || "Nobody to message. Everyone has answered or was asked in the last few minutes" };
}

/** Captain records an answer from a form with a response select (no-JS friendly). */
export async function captainSetAnswerFormAction(_: FormState, fd: FormData): Promise<FormState> {
  await captainSetAnswerAction(fd);
  return { message: "Saved" };
}

/** Lineup confirmation from a player, authorized by their link token. Availability answers go to /api/answer. */
export async function playerAnswerAction(fd: FormData) {
  const token = str(fd, "token");
  const response = str(fd, "response") as Response;
  if (!RESPONSES.includes(response)) throw new Error("Bad answer");
  await answerFromLink(await getDb(), { token, matchId: str(fd, "matchId"), response, note: str(fd, "note") || null });
  revalidatePath(`/r/${token}`);
}

// --- Lineups --------------------------------------------------------------------

function slotsFrom(fd: FormData): Slots {
  const slots: Slots = {};
  for (const [k, v] of fd.entries()) {
    if (k.startsWith("slot:") && typeof v === "string" && v) slots[k.slice(5)] = v;
  }
  return slots;
}

function parseRevision(raw: string): number | null {
  if (!raw) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

function lineupActionError(err: unknown): FormState {
  if (err instanceof LineupConflictError) return { error: err.message };
  if (err instanceof Error && (err.message === PUBLISHED_LINEUP_LOCKED || err.message === LINEUP_RESULTS_LOCKED)) {
    return { error: err.message };
  }
  throw err;
}

/** The next match's lineup is on the Lineups tab as well as on its own page. */
function revalidateLineups(teamId: string) {
  revalidatePath(`/teams/${teamId}/lineup`, "layout");
}

export async function saveLineupAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const matchId = str(fd, "matchId");
  const [m] = await db.select().from(match).where(and(eq(match.id, matchId), eq(match.teamId, teamId)));
  if (!m || m.kind !== "match") return { error: "Lineups are only for matches" };
  const intent = str(fd, "intent");
  const slots = slotsFrom(fd);

  if (intent === "save-as") {
    const name = str(fd, "draftName") || "Untitled draft";
    try {
      await saveLineupDraft(db, teamId, matchId, null, slots, { name });
    } catch (err) {
      return lineupActionError(err);
    }
    revalidateLineups(teamId);
    return { message: `Saved “${name}” (nobody was notified)` };
  }

  if (intent === "publish") {
    const expectedRevision = parseRevision(str(fd, "lineupRevision"));
    if (expectedRevision === null) return { error: STALE_LINEUP_ERROR };
    const r = await publishLineup(db, matchId, slots, {
      expectedRevision, teamId, expectedReview: str(fd, "reviewKey"), acceptOpenings: str(fd, "acceptOpenings") === "1",
    });
    if (!r.ok) {
      if (r.errors.some((e) => e.message === STALE_REVIEW_ERROR)) revalidateLineups(teamId);
      return { error: r.errors.map((e) => e.message).join(" ") };
    }
    revalidatePath(`/teams/${teamId}`, "layout");
    const summary = deliverySummary(r.outcomes);
    return { message: `Published version ${r.version}${summary ? ` (${summary})` : " (nobody needed a message)"}` };
  }

  if (intent === "suggest") {
    // Fallback when the builder runs without JavaScript.
    const expectedRevision = parseRevision(str(fd, "lineupRevision"));
    if (expectedRevision === null) return { error: STALE_LINEUP_ERROR };
    const ctx = (await loadMatchContext(db, matchId))!;
    try {
      await saveLineup(
        db,
        matchId,
        suggestLineup({
          format: ctx.format,
          teamLevel: ctx.team.level,
          matchDate: ymd(m.startsAt, ctx.team.timezone),
          matchStage: ctx.match.stage,
          championshipRules: ctx.rules,
          candidates: ctx.candidates,
        }),
        { expectedRevision, teamId },
      );
    } catch (err) {
      return lineupActionError(err);
    }
    revalidateLineups(teamId);
    return { message: "Suggested a lineup from available players." };
  }

  const draftId = str(fd, "draftId");
  if (draftId) {
    const expectedRevision = parseRevision(str(fd, "draftRevision"));
    if (expectedRevision === null || expectedRevision < 1) return { error: STALE_DRAFT_ERROR };
    try {
      await saveLineupDraft(db, teamId, matchId, draftId, slots, { expectedRevision });
    } catch (err) {
      return lineupActionError(err);
    }
    revalidateLineups(teamId);
    return { message: "Draft saved (nobody was notified)" };
  }

  const expectedRevision = parseRevision(str(fd, "lineupRevision"));
  if (expectedRevision === null) return { error: STALE_LINEUP_ERROR };
  try {
    await saveLineup(db, matchId, slots, { expectedRevision, teamId });
  } catch (err) {
    return lineupActionError(err);
  }
  revalidateLineups(teamId);
  return { message: "Lineup saved (nobody was notified)" };
}

export async function retryLineupNoticesAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const matchId = str(fd, "matchId");
  const version = Number(str(fd, "version"));
  if (!Number.isInteger(version) || version < 1) return { error: "Reload and try again" };
  // retryLineupNotices loads the match by both IDs, so another team's match is rejected.
  const r = await retryLineupNotices(db, teamId, matchId, version);
  if (!r) return { error: "This match has started or isn't scheduled, so nothing was resent" };
  revalidateLineups(teamId);
  const summary = deliverySummary(r.outcomes);
  return summary ? { message: `Resent: ${summary}` } : { error: "Nothing left to resend (reload if the lineup changed)" };
}

export async function deleteDraftAction(fd: FormData) {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const matchId = str(fd, "matchId");
  const [m] = await db.select().from(match).where(and(eq(match.id, matchId), eq(match.teamId, teamId)));
  if (!m) return;
  await db.delete(lineupDraft).where(and(eq(lineupDraft.id, str(fd, "draftId")), eq(lineupDraft.matchId, matchId)));
  revalidateLineups(teamId);
  redirect(`/teams/${teamId}/lineup/${matchId}`);
}

/** Per-line results of a played match. */
export async function saveResultsAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const matchId = str(fd, "matchId");
  const lines = fd.getAll("line").map(String);
  const completions = new Map<string, LineCompletion>();
  for (const line of lines) {
    // The checkbox is from a results form opened before finish types existed.
    const parsed = lineCompletionSchema.safeParse(str(fd, `completion:${line}`) || (fd.get(`default:${line}`) === "on" ? "default" : "completed"));
    if (!parsed.success) return { error: `${line}: choose how the line finished.` };
    completions.set(line, parsed.data);
  }
  const r = await saveLineResults(
    db,
    teamId,
    matchId,
    lines.map((line) => {
      const o = str(fd, `outcome:${line}`);
      return {
        line,
        outcome: o === "won" || o === "lost" ? o : null,
        score: str(fd, `score:${line}`) || null,
        completion: completions.get(line),
      };
    }),
  );
  if (!r.ok) return { error: r.error };
  revalidatePath(`/teams/${teamId}`, "layout");
  return { message: r.saved ? `Saved results for ${r.saved} line${r.saved === 1 ? "" : "s"}` : "Cleared results" };
}

// --- Communications -------------------------------------------------------------

function broadcastInput(fd: FormData, tz: string, userId: string) {
  const kindRaw = str(fd, "kind");
  const kind: BroadcastKind = (BROADCAST_KINDS as readonly string[]).includes(kindRaw) ? (kindRaw as BroadcastKind) : "announcement";
  const channels = fd.getAll("channels").map(String).filter((c): c is "sms" | "email" => c === "sms" || c === "email");
  return {
    kind,
    title: str(fd, "title"),
    body: str(fd, "body"),
    channels,
    options: str(fd, "options")
      .split("\n")
      .map((o) => o.trim())
      .filter(Boolean),
    matchId: str(fd, "matchId") || null,
    includeSchedule: fd.get("includeSchedule") === "on",
    scheduledFor: str(fd, "scheduledFor") ? fromLocalInput(str(fd, "scheduledFor"), tz) : null,
    createdBy: userId,
  };
}

/** Someone else got to the message first. */
function changedFirst(e: unknown, teamId: string): FormState {
  if (!(e instanceof BroadcastChangedError)) throw e;
  // Bring in a newer draft, so the captain can decide what to do about it. One that was
  // sent has no form to come back to, so leave what they typed on screen.
  if (e.newer) revalidatePath(`/teams/${teamId}`, "layout");
  return { error: e.message };
}

/** Save a draft, or review a message and then send or schedule it. */
export async function saveBroadcastAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  const user = await requireCaptain(teamId);
  const db = await getDb();
  const [t] = await db.select().from(team).where(eq(team.id, teamId));
  const input = broadcastInput(fd, t.timezone, user.id);
  const intent = str(fd, "intent");
  const id = str(fd, "broadcastId") || undefined;
  const done = (what: string) => {
    revalidatePath(`/teams/${teamId}`, "layout");
    redirect(`/teams/${teamId}/communications?done=${what}`);
  };
  const expectedUpdate = z.iso.datetime().safeParse(str(fd, "updatedAt"));
  const version = expectedUpdate.success ? new Date(expectedUpdate.data) : undefined;
  if (intent === "draft") {
    if (!input.title) return { error: "Give it a title", field: "title" };
    if (str(fd, "scheduledFor") && !input.scheduledFor) return { error: "Pick a valid date and time, or clear it", field: "scheduledFor" };
    try {
      await saveBroadcast(db, teamId, input, { id, intent: "draft", expectedUpdate: version });
    } catch (e) {
      return changedFirst(e, teamId);
    }
    done("draft");
  }
  const problem = broadcastProblem(input);
  if (problem) return problem;
  const now = new Date();
  if (str(fd, "scheduledFor") && (!input.scheduledFor || input.scheduledFor <= now)) {
    return { error: "Pick a time in the future, or clear it to send right away", field: "scheduledFor" };
  }
  const next = input.scheduledFor ? "schedule" : "send";
  const live = await reviewBroadcast(db, teamId, input, now, id);
  if (!live.preview) return { error: live.error, field: live.field };
  const submission = z.uuid().safeParse(str(fd, "submissionId"));
  const reviewed = str(fd, "reviewed");
  if (intent !== next || reviewed !== live.key || !submission.success || !live.preview.recipients.length) {
    return {
      review: {
        ...live.preview, key: live.key, intent: next, submissionId: crypto.randomUUID(), changed: !!reviewed,
        title: input.title, body: input.body, options: input.options, includeSchedule: input.includeSchedule,
        event: live.event ? `${shortWhen(live.event.startsAt, t.timezone)} ${eventName(live.event)}` : null,
        when: input.scheduledFor && sendWhen(input.scheduledFor, t.timezone, now),
      },
    };
  }
  try {
    const r = await saveBroadcast(db, teamId, input, {
      id, intent: next, expectedUpdate: version, newId: submission.data, reviewed: live.preview.recipients,
    });
    const counts = ["sent", "outbox", "unknown", "failed", "skipped"].map((s) => r.outcomes.filter((o) => o === s).length);
    done(next === "send" ? `sent-${counts.join("-")}` : "scheduled");
  } catch (e) {
    return changedFirst(e, teamId);
  }
}

export async function pingAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const reviewed = z.array(z.string().regex(/^[0-9a-f-]{36}:\d+$/)).nonempty().safeParse(fd.getAll("reminder"));
  if (!reviewed.success) return { error: "Review the reminder list first" };
  const expectedPings = new Map(reviewed.data.map((value) => {
    const [id, n] = value.split(":");
    return [id, Number(n)];
  }));
  const r = await pingNonResponders(db, teamId, str(fd, "broadcastId"), { expectedPings });
  revalidatePath(`/teams/${teamId}/communications`);
  return { message: r.outcomes.length ? `Reminder deliveries · ${deliverySummary(r.outcomes)}` : "No reminders needed for this list" };
}

export async function deleteBroadcastAction(fd: FormData) {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  await deleteBroadcast(db, teamId, str(fd, "broadcastId"));
  revalidatePath(`/teams/${teamId}/communications`);
}

export async function updateChannelsAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const [t] = await db.select().from(team).where(eq(team.id, teamId));
  const channels = fd.getAll("channels").map(String).filter((c): c is "sms" | "email" => c === "sms" || c === "email");
  if (!channels.length) return { error: "Keep at least one channel on" };
  await db
    .update(team)
    .set({ settings: { ...DEFAULT_TEAM_SETTINGS, ...t.settings, broadcastChannels: channels } })
    .where(eq(team.id, teamId));
  revalidatePath(`/teams/${teamId}/communications`);
  return { message: "Default channels saved" };
}

/** Player opened their broadcast link. Posted from the browser so link scanners don't count. */
export async function broadcastOpenedAction(fd: FormData) {
  const db = await getDb();
  await markBroadcastOpened(db, str(fd, "token"));
}

export async function broadcastAnswerAction(fd: FormData) {
  const token = str(fd, "token");
  const db = await getDb();
  await answerBroadcast(db, token, str(fd, "answer"));
  revalidatePath(`/r/${token}`);
}

export async function surveyAnswerAction(_: FormState, fd: FormData): Promise<FormState> {
  const token = str(fd, "token");
  const db = await getDb();
  try {
    await answerBroadcast(db, token, str(fd, "answer"));
  } catch (e) {
    if (e instanceof BroadcastAnswerError) return { error: e.message.replace(/\.$/, "") };
    throw e;
  }
  revalidatePath(`/r/${token}`);
  return {};
}

// --- Demo ---------------------------------------------------------------------

/**
 * Start a fresh demo: a made-up captain with their own sandbox team. Needs the
 * shared demo code, and stops at the demo team cap. A POST (not the GET of the
 * link) so link previews and scanners don't create teams.
 */
export async function startDemoAction(_: FormState, fd: FormData): Promise<FormState> {
  if (!demoCodeMatches(str(fd, "code"))) return { error: "This demo link isn't active" };
  const db = await getDb();
  if ((await demoTeamCount(db)) >= demoTeamCap()) return { error: "The demo is full right now, ask Mark to clear it" };
  const { team: t, captain } = await createDemoTeam(db);
  await startDemoSession(captain.id);
  redirect(`/teams/${t.id}`);
}

/** From a demo team: open the player's one-tap page as one of its made-up players. */
export async function demoPlayerViewAction(fd: FormData) {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const token = await demoPlayerLink(db, teamId);
  redirect(`/r/${token}`);
}

// --- Dev tools --------------------------------------------------------------------

export async function simulateSmsAction(_: FormState, fd: FormData): Promise<FormState> {
  await requireOutboxAdmin();
  const from = normalizePhone(str(fd, "from"));
  if (!from) return { error: "Enter a phone number" };
  const db = await getDb();
  const reply = await handleInboundSms(db, from, str(fd, "body"));
  revalidatePath("/dev/outbox");
  return { message: reply ? `Line Call Club replied: "${reply}"` : "No reply (unknown number, opt-out, or nothing to answer)." };
}

export async function runSchedulerAction(): Promise<FormState> {
  await requireOutboxAdmin();
  const db = await getDb();
  // A manual run shouldn't wait for daytime in the team's time zone.
  const r = await runScheduled(db, new Date(), { ignoreSendWindow: true });
  revalidatePath("/", "layout");
  return {
    message: `Scheduler ran: ${r.askMessages} ask message(s), ${r.reminders} reminder(s), ${r.captainAlerts + r.spotAlerts} captain alert(s), ${r.scheduleNotices} schedule update(s)`,
  };
}

/** Outbox tool: load the Northern Connecticut sample team with you as captain. */
export async function loadSampleTeamAction(): Promise<FormState> {
  const user = await requireOutboxAdmin();
  const db = await getDb();
  const { seedNct } = await import("@/db/seed-data");
  const { team: t } = await seedNct(db, { captainId: user.id });
  redirect(`/teams/${t.id}`);
}
