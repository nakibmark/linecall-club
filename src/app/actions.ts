"use server";

import { redirect } from "next/navigation";
import { refresh, revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import {
  BROADCAST_KINDS,
  DEFAULT_TEAM_SETTINGS,
  EVENT_KINDS,
  RESPONSES,
  lineupDraft,
  match,
  membership,
  responseToken,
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
  logout,
  requestLogin,
  requireCaptain,
  requireOutboxAdmin,
  requireUser,
  startDemoSession,
} from "@/lib/auth";
import { createDemoTeam, demoCodeMatches, demoPlayerLink, demoTeamCap, demoTeamCount } from "@/lib/demo";
import {
  handleInboundSms,
  recordResponse,
  remindNow,
  resolveToken,
  runScheduled,
  sendAsks,
  setSlotConfirmation,
} from "@/lib/availability";
import {
  LINEUP_RESULTS_LOCKED,
  LineupConflictError,
  PUBLISHED_LINEUP_LOCKED,
  STALE_DRAFT_ERROR,
  STALE_LINEUP_ERROR,
  loadMatchContext,
  publishLineup,
  retryLineupNotices,
  saveLineup,
  saveLineupDraft,
} from "@/lib/lineup-service";
import { deliverySummary } from "@/lib/messaging/outcomes";
import { suggestLineup, type Slots } from "@/lib/lineup";
import {
  answerBroadcast,
  deleteBroadcast,
  markBroadcastOpened,
  pingNonResponders,
  saveBroadcast,
  sendBroadcast,
  validateBroadcast,
} from "@/lib/broadcast";
import { normalizePhone, parseRoster, parseSchedule } from "@/lib/parse";
import { fromLocalInput, ymd } from "@/lib/time";
import { eventOnTeam, personOnTeam } from "@/lib/guards";
import { saveLineResults } from "@/lib/results";
import { deleteEvent, updateEvent } from "@/lib/schedule";
import { hasPlaceholderName, importRoster, saveMember, setOwnName } from "@/lib/people";
import { playStyleInput } from "@/lib/play-style";
import { setAccountColorMode, setAccountTheme } from "@/lib/preferences";
import {
  eligibilityStatusSchema,
  lineCompletionSchema,
  matchStageSchema,
  parseChampionshipRulesForm,
  presetChampionshipRules,
  resolveChampionshipRules,
  withDistrictMinimum,
} from "@/lib/eligibility";

export type FormState = { error?: string; message?: string; devLink?: string } | undefined;

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

// --- Auth -------------------------------------------------------------------

export async function loginAction(_: FormState, fd: FormData): Promise<FormState> {
  const r = await requestLogin(str(fd, "email"));
  if (!r.ok) return { error: r.error };
  if (r.devLink) return { devLink: r.devLink };
  return { message: "If that address can sign in, a link is on its way. Check your email." };
}

export async function confirmSupabaseLoginAction(fd: FormData) {
  const ok = await confirmSupabaseLogin(str(fd, "token_hash"));
  redirect(ok ? "/" : "/?expired=1");
}

/** Verify the new SSR cookies before leaving the sign-in form. */
export async function checkPasskeyLoginAction() {
  const user = await getCurrentUser();
  return !!user?.authUserId && !user.demo;
}

export async function confirmLoginAction(fd: FormData) {
  const ok = await consumeLoginToken(str(fd, "token"));
  redirect(ok ? "/" : "/?expired=1");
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

// --- Teams --------------------------------------------------------------------

export async function saveMyNameAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const firstTime = hasPlaceholderName(user);
  const r = await setOwnName(await getDb(), user.id, fd.get("name"));
  if ("error" in r) return { error: r.error };
  revalidatePath("/", "layout");
  return { message: firstTime ? `Thanks, ${r.name}.` : `Name updated to ${r.name}.` };
}

export async function createTeamAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const name = str(fd, "name");
  const level = Number(str(fd, "level"));
  const gender = str(fd, "gender") === "women" ? "women" : "men";
  if (!name) return { error: "Give the team a name." };
  if (!(level >= 2.5 && level <= 5)) return { error: "Pick an NTRP level." };
  const db = await getDb();
  const section = str(fd, "section") || null;
  const district = str(fd, "district") || null;
  const playoffMinMatches = Number(str(fd, "playoffMinMatches") || DEFAULT_TEAM_SETTINGS.playoffMinMatches);
  const championshipRules = withDistrictMinimum(presetChampionshipRules(section, district), playoffMinMatches);
  if (!championshipRules) return { error: "Matches for playoffs must be a whole number from 0 to 20." };
  const [t] = await db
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
  await db.insert(membership).values({ teamId: t.id, personId: user.id, role: "captain" });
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
  return { message: "Saved." };
}

// --- Roster -------------------------------------------------------------------

export async function addRosterAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const { rows, skipped } = parseRoster(str(fd, "roster"));
  if (!rows.length) return { error: "No players found. Put one player per line." };
  const { added, updated, conflicts } = await importRoster(await getDb(), teamId, rows);
  revalidatePath(`/teams/${teamId}`, "layout");
  return {
    message: `Added ${added} player${added === 1 ? "" : "s"}${updated ? `, updated ${updated}` : ""}.${
      skipped.length ? ` Skipped ${skipped.length} line${skipped.length === 1 ? "" : "s"}.` : ""
    }${conflicts ? ` Skipped ${conflicts} requiring contact or role review.` : ""}`,
  };
}

export async function addPlayerAction(_: FormState, fd: FormData): Promise<FormState> {
  const row = [str(fd, "name"), str(fd, "phone"), str(fd, "email"), str(fd, "ntrp")].filter(Boolean).join(", ");
  if (!str(fd, "name")) return { error: "Enter the player's name." };
  const next = new FormData();
  next.set("teamId", str(fd, "teamId"));
  next.set("roster", row);
  return addRosterAction(undefined, next);
}

export async function saveNotesAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const ms = await personOnTeam(db, teamId, str(fd, "personId"));
  await db.update(membership).set({ notes: str(fd, "notes") || null }).where(eq(membership.id, ms.id));
  revalidatePath(`/teams/${teamId}/roster`);
  return { message: "Notes saved." };
}

export async function updateMemberAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const style = playStyleInput.safeParse({ hand: str(fd, "hand"), courtSide: str(fd, "courtSide") });
  if (!style.success) return { error: "Choose a valid hand and doubles side." };
  const ntrp = Number(str(fd, "ntrp"));
  const utr = Number(str(fd, "utr"));
  const phoneRaw = str(fd, "phone");
  const role = str(fd, "role");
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
    ntrp: Number.isFinite(ntrp) && ntrp > 0 ? ntrp : null,
    ratingType: str(fd, "ratingType") || null,
    utr: str(fd, "utr") && Number.isFinite(utr) && utr > 0 && utr <= 16.5 ? utr : null,
  }, {
    role: role === "captain" || role === "co-captain" ? role : "player",
    prefers: prefers === "singles" || prefers === "doubles" ? prefers : "either",
    ustaExpires: str(fd, "ustaExpires") || null,
    onTennisLink: fd.get("onTennisLink") === "on",
    eligibilityStatus: eligibilityParsed ? eligibilityParsed.data : undefined,
    active: fd.get("active") === "on",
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
  const { rows, errors } = parseSchedule(str(fd, "schedule"), {
    timezone: t.timezone,
    reference: new Date(),
    homeVenue: t.homeVenue,
  });
  if (!rows.length) return { error: errors.join(" ") || "No matches found." };
  await db.insert(match).values(rows.map((r) => ({ teamId, ...r })));
  revalidatePath(`/teams/${teamId}`, "layout");
  return {
    message: `Added ${rows.length} match${rows.length === 1 ? "" : "es"}.`,
    error: errors.length ? `Couldn't read: ${errors.join(" ")}` : undefined,
  };
}

export async function updateMatchAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const [t] = await db.select().from(team).where(eq(team.id, teamId));
  const startsAt = fromLocalInput(str(fd, "startsAt"), t.timezone);
  if (!startsAt) return { error: "Pick a date and time." };
  const status = str(fd, "status");
  const fields = eventFields(fd, t.timezone);
  if ("error" in fields) return { error: fields.error };
  const r = await updateEvent(db, teamId, str(fd, "matchId"), {
    ...fields,
    startsAt,
    status: status === "cancelled" || status === "played" ? status : "scheduled",
  });
  if (!r.ok) return { error: r.error };
  revalidatePath(`/teams/${teamId}`, "layout");
  const summary = deliverySummary(r.outcomes);
  if (!summary) return { message: "Saved." };
  const label =
    r.change === "cancelled"
      ? "Cancellation notices"
      : r.change === "rescheduled" || r.change === "reopened"
        ? "Reschedule notices"
        : "Update notices";
  return { message: `Saved. ${label}: ${summary}.` };
}

/** Shared fields of the add/edit event forms. */
function eventFields(fd: FormData, tz: string) {
  const kindRaw = str(fd, "kind");
  const kind: EventKind = (EVENT_KINDS as readonly string[]).includes(kindRaw) ? (kindRaw as EventKind) : "match";
  const stageRaw = str(fd, "stage");
  const stageParsed = stageRaw ? matchStageSchema.safeParse(stageRaw) : null;
  if (stageParsed && !stageParsed.success) return { error: "Choose a valid match stage." };
  const opponent = str(fd, "opponent");
  if (kind === "match" && !opponent) return { error: "Enter the opponent." };
  const price = str(fd, "price").replace(/[$,]/g, "");
  const priceNum = Number(price);
  const capacity = Number(str(fd, "capacity"));
  const endsRaw = str(fd, "endsAt");
  return {
    kind,
    // Undefined when the form didn't send it: new matches default to local, edits keep their stage.
    stage: kind === "match" ? stageParsed?.data : ("local" as const),
    title: kind === "match" ? null : str(fd, "title") || null,
    opponent: kind === "match" ? opponent : "",
    homeAway: (str(fd, "homeAway") === "away" ? "away" : "home") as "home" | "away",
    venue: str(fd, "venue") || null,
    notes: str(fd, "notes") || null,
    priceCents: price !== "" && Number.isFinite(priceNum) && priceNum >= 0 ? Math.round(priceNum * 100) : null,
    priceNote: str(fd, "priceNote") || null,
    capacity: Number.isInteger(capacity) && capacity > 0 ? capacity : null,
    leader: str(fd, "leader") || null,
    endsAt: endsRaw ? fromLocalInput(endsRaw, tz) : null,
  };
}

export async function createEventAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const [t] = await db.select().from(team).where(eq(team.id, teamId));
  const startsAt = fromLocalInput(str(fd, "startsAt"), t.timezone);
  if (!startsAt) return { error: "Pick a date and time." };
  const fields = eventFields(fd, t.timezone);
  if ("error" in fields) return { error: fields.error };
  if (fields.endsAt && fields.endsAt <= startsAt) return { error: "The end time must be after the start." };
  await db.insert(match).values({ teamId, startsAt, ...fields });
  revalidatePath(`/teams/${teamId}`, "layout");
  return { message: `Added ${fields.kind === "match" ? `the match vs ${fields.opponent}` : `the ${fields.kind}`}.` };
}

export async function deleteMatchAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const r = await deleteEvent(db, teamId, str(fd, "matchId"));
  if (!r.ok) return { error: r.error };
  revalidatePath(`/teams/${teamId}`, "layout");
  redirect(`/teams/${teamId}/schedule`);
}

// --- Availability -------------------------------------------------------------

export async function askNowAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const scope = str(fd, "scope");
  let matchIds: string[] | undefined;
  if (scope === "season") {
    matchIds = (
      await db.select({ id: match.id }).from(match).where(and(eq(match.teamId, teamId), eq(match.status, "scheduled")))
    ).map((m) => m.id);
  } else if (scope) {
    matchIds = [scope];
  }
  const r = await sendAsks(db, teamId, { matchIds });
  revalidatePath(`/teams/${teamId}`, "layout");
  if (!r.messages) return { message: "Everyone has already been asked or has answered." };
  return { message: `Sent ${r.messages} message${r.messages === 1 ? "" : "s"} covering ${r.asked} answer${r.asked === 1 ? "" : "s"} needed.` };
}

/** Captain records an answer on a player's behalf (e.g. told in person). */
export async function captainSetAnswerAction(fd: FormData) {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const response = str(fd, "response") as Response;
  if (!RESPONSES.includes(response)) return;
  const db = await getDb();
  const m = await eventOnTeam(db, teamId, str(fd, "matchId"));
  const ms = await personOnTeam(db, teamId, str(fd, "personId"));
  await recordResponse(db, { matchId: m.id, personId: ms.personId, response, source: "captain" });
  revalidatePath(`/teams/${teamId}`, "layout");
}

/** Captain nudges one event's non-responders (or one player) right now. */
export async function remindAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const personId = str(fd, "personId");
  const r = await remindNow(db, teamId, str(fd, "matchId"), {
    personIds: personId ? [personId] : undefined,
    includeMaybe: str(fd, "includeMaybe") === "1",
  });
  revalidatePath(`/teams/${teamId}`, "layout");
  if (!r.messages) return { message: "Nobody needed a reminder." };
  return { message: `Sent ${r.messages} reminder${r.messages === 1 ? "" : "s"}.` };
}

/** Captain records an answer from a form with a response select (no-JS friendly). */
export async function captainSetAnswerFormAction(_: FormState, fd: FormData): Promise<FormState> {
  await captainSetAnswerAction(fd);
  return { message: "Saved." };
}

/** One-tap / web answer from a player, authorized by their link token. */
export async function playerAnswerAction(fd: FormData) {
  const token = str(fd, "token");
  const db = await getDb();
  const tok = await resolveToken(db, token);
  if (!tok) throw new Error("This link has expired. Ask your captain for a new one.");
  const matchId = str(fd, "matchId");
  const response = str(fd, "response") as Response;
  if (!RESPONSES.includes(response)) throw new Error("Bad answer");
  const [m] = await db.select().from(match).where(eq(match.id, matchId));
  if (!m || m.teamId !== tok.teamId) throw new Error("That match isn't on this team.");
  if (m.status === "cancelled") throw new Error("This event was cancelled.");
  if (tok.kind === "lineup") {
    if (tok.matchId !== matchId) throw new Error("Wrong match");
    await setSlotConfirmation(db, matchId, tok.personId, response === "yes" ? "confirmed" : "declined", "web");
  } else if (tok.kind === "availability") {
    await recordResponse(db, { matchId, personId: tok.personId, response, source: "web", note: str(fd, "note") || null });
  } else {
    // Broadcast links only grant reading and answering that broadcast (ADR 0006).
    throw new Error("This link can't record availability.");
  }
  await db.update(responseToken).set({ lastUsedAt: new Date() }).where(eq(responseToken.id, tok.id));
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

export async function saveLineupAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const matchId = str(fd, "matchId");
  const [m] = await db.select().from(match).where(and(eq(match.id, matchId), eq(match.teamId, teamId)));
  if (!m || m.kind !== "match") return { error: "Lineups are only for matches." };
  const intent = str(fd, "intent");
  const slots = slotsFrom(fd);
  const path = `/teams/${teamId}/lineup/${matchId}`;

  if (intent === "save-as") {
    const clean = Object.fromEntries(Object.entries(slots).filter((e): e is [string, string] => !!e[1]));
    const name = str(fd, "draftName") || "Untitled draft";
    await db.insert(lineupDraft).values({ matchId, name, slots: clean });
    revalidatePath(path);
    return { message: `Saved “${name}”. Nobody has been notified.` };
  }

  if (intent === "publish") {
    const expectedRevision = parseRevision(str(fd, "lineupRevision"));
    if (expectedRevision === null) return { error: STALE_LINEUP_ERROR };
    const r = await publishLineup(db, matchId, slots, { expectedRevision, teamId });
    if (!r.ok) return { error: r.errors.map((e) => e.message).join(" ") };
    revalidatePath(`/teams/${teamId}`, "layout");
    const summary = deliverySummary(r.outcomes);
    return { message: `Published version ${r.version}.${summary ? ` Messages: ${summary}.` : " Nobody needed a message."}` };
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
    revalidatePath(path);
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
    revalidatePath(path);
    return { message: "Draft saved. Nobody has been notified." };
  }

  const expectedRevision = parseRevision(str(fd, "lineupRevision"));
  if (expectedRevision === null) return { error: STALE_LINEUP_ERROR };
  try {
    await saveLineup(db, matchId, slots, { expectedRevision, teamId });
  } catch (err) {
    return lineupActionError(err);
  }
  revalidatePath(path);
  return { message: "Lineup saved. Nobody has been notified." };
}

export async function retryLineupNoticesAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const matchId = str(fd, "matchId");
  const version = Number(str(fd, "version"));
  if (!Number.isInteger(version) || version < 1) return { error: "Reload and try again." };
  // retryLineupNotices loads the match by both IDs, so another team's match is rejected.
  const r = await retryLineupNotices(db, teamId, matchId, version);
  if (!r) return { error: "This match has started or isn't scheduled, so nothing was resent." };
  revalidatePath(`/teams/${teamId}/lineup/${matchId}`);
  const summary = deliverySummary(r.outcomes);
  return summary ? { message: `Resent: ${summary}.` } : { error: "Nothing to resend. The lineup may have changed; reload." };
}

export async function deleteDraftAction(fd: FormData) {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const matchId = str(fd, "matchId");
  const [m] = await db.select().from(match).where(and(eq(match.id, matchId), eq(match.teamId, teamId)));
  if (!m) return;
  await db.delete(lineupDraft).where(and(eq(lineupDraft.id, str(fd, "draftId")), eq(lineupDraft.matchId, matchId)));
  revalidatePath(`/teams/${teamId}/lineup/${matchId}`);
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
  return { message: r.saved ? `Saved results for ${r.saved} line${r.saved === 1 ? "" : "s"}.` : "Cleared results." };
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
      .filter(Boolean)
      .slice(0, 8),
    matchId: str(fd, "matchId") || null,
    includeSchedule: fd.get("includeSchedule") === "on",
    scheduledFor: str(fd, "scheduledFor") ? fromLocalInput(str(fd, "scheduledFor"), tz) : null,
    createdBy: userId,
  };
}

export async function saveBroadcastAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  const user = await requireCaptain(teamId);
  const db = await getDb();
  const [t] = await db.select().from(team).where(eq(team.id, teamId));
  const input = broadcastInput(fd, t.timezone, user.id);
  const intent = str(fd, "intent");
  const error = validateBroadcast(input);
  if (error && intent !== "draft") return { error };
  if (!input.title) return { error: "Give it a title." };
  if (intent === "schedule" && (!input.scheduledFor || input.scheduledFor <= new Date())) {
    return { error: "Pick a time in the future to schedule it." };
  }
  const r = await saveBroadcast(db, teamId, input, {
    id: str(fd, "broadcastId") || undefined,
    intent: intent === "send" ? "send" : intent === "schedule" ? "schedule" : "draft",
  });
  revalidatePath(`/teams/${teamId}`, "layout");
  redirect(
    `/teams/${teamId}/communications?done=${intent === "send" ? `sent-${r.sent}` : intent === "schedule" ? "scheduled" : "draft"}`,
  );
}

export async function sendBroadcastNowAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const r = await sendBroadcast(db, teamId, str(fd, "broadcastId"));
  revalidatePath(`/teams/${teamId}`, "layout");
  return { message: `Sent to ${r.sent} player${r.sent === 1 ? "" : "s"}.` };
}

export async function pingAction(_: FormState, fd: FormData): Promise<FormState> {
  const teamId = str(fd, "teamId");
  await requireCaptain(teamId);
  const db = await getDb();
  const personId = str(fd, "personId");
  const r = await pingNonResponders(db, teamId, str(fd, "broadcastId"), { personIds: personId ? [personId] : undefined });
  revalidatePath(`/teams/${teamId}/communications`);
  return { message: r.pinged ? `Sent ${r.pinged} reminder${r.pinged === 1 ? "" : "s"}.` : "Everyone has already responded." };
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
  if (!channels.length) return { error: "Keep at least one channel on." };
  await db
    .update(team)
    .set({ settings: { ...DEFAULT_TEAM_SETTINGS, ...t.settings, broadcastChannels: channels } })
    .where(eq(team.id, teamId));
  revalidatePath(`/teams/${teamId}/communications`);
  return { message: "Default channels saved." };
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

// --- Demo ---------------------------------------------------------------------

/**
 * Start a fresh demo: a made-up captain with their own sandbox team. Needs the
 * shared demo code, and stops at the demo team cap. A POST (not the GET of the
 * link) so link previews and scanners don't create teams.
 */
export async function startDemoAction(_: FormState, fd: FormData): Promise<FormState> {
  if (!demoCodeMatches(str(fd, "code"))) return { error: "This demo link isn't active." };
  const db = await getDb();
  if ((await demoTeamCount(db)) >= demoTeamCap()) return { error: "The demo is full right now. Ask Mark to clear it." };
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
  if (!from) return { error: "Enter a phone number." };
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
    message: `Scheduler ran: ${r.askMessages} ask message(s), ${r.reminders} reminder(s), ${r.captainAlerts} captain alert(s).`,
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
