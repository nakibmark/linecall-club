import {
  pgTable,
  uuid,
  text,
  timestamp,
  real,
  numeric,
  integer,
  boolean,
  date,
  jsonb,
  uniqueIndex,
  unique,
  foreignKey,
  index,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { ELIGIBILITY_STATUSES, LINE_COMPLETIONS, MATCH_STAGES, type ChampionshipRules } from "../lib/championship-rules";

// Defined outside the schema so client components can use them without
// pulling Drizzle into the browser bundle.
export { DEFAULT_CHAMPIONSHIP_RULES, ELIGIBILITY_STATUSES, LINE_COMPLETIONS, MATCH_STAGES } from "../lib/championship-rules";
export type {
  ChampionshipRules,
  ChampionshipStageRule,
  EligibilityStatus,
  LineCompletion,
  MatchStage,
} from "../lib/championship-rules";

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const HANDS = ["right", "left"] as const;
export type Hand = (typeof HANDS)[number];
/** Doubles side a player likes to return from. "both" = happy on either. */
export const COURT_SIDES = ["deuce", "ad", "both"] as const;
export type CourtSide = (typeof COURT_SIDES)[number];
/** Stored values, in the order Preferences lists them. The names people see are in lib/courts.ts, and the first few themes are older than those names. */
export const THEMES = [
  "quiet",
  "hardcourt",
  "wisteria",
  "lagoon",
  "montecarlo",
  "madrid",
  "rome",
  "clay",
  "grass",
  "toronto",
  "cincinnati",
  "newyork",
  "shanghai",
  "ladefense",
] as const;
export type Theme = (typeof THEMES)[number];
export const COLOR_MODES = ["light", "dark", "system"] as const;
export type ColorMode = (typeof COLOR_MODES)[number];

/** One row per human, across every team they belong to. */
export const person = pgTable(
  "person",
  {
    id: id(),
    name: text("name").notNull(),
    /** E.164, e.g. +18605550101 */
    phone: text("phone"),
    email: text("email"),
    /** NTRP level, e.g. 3.0 */
    ntrp: real("ntrp"),
    /** C = computer, S = self, A = appeal, M = mixed exclusive, T = tournament, D = disqualified (USTA rating types) */
    ratingType: text("rating_type"),
    channel: text("channel", { enum: ["sms", "email"] }).notNull().default("sms"),
    smsOptOut: boolean("sms_opt_out").notNull().default(false),
    /**
     * The address (lowercase) this person stopped email to, from the link in
     * an email. It belongs to the address, so a different one works again; see
     * emailOptedOut. Only that link clears it.
     */
    optedOutEmail: text("opted_out_email"),
    emailOptOutAt: timestamp("email_opt_out_at", { withTimezone: true }),
    /** UTR rating, entered by hand for now (e.g. 6.85). */
    utr: numeric("utr", { precision: 4, scale: 2, mode: "number" }),
    /** Dominant hand. Null means not known yet, not "right". */
    hand: text("hand", { enum: HANDS }),
    /** Preferred doubles side. Null means not known yet. */
    courtSide: text("court_side", { enum: COURT_SIDES }),
    /**
     * Supabase Auth user (auth.users.id) this person signs in as. Linked on
     * first sign-in by verified email. No foreign key: auth.users is owned by
     * Supabase Auth, and local/test databases don't have it.
     */
    authUserId: uuid("auth_user_id"),
    theme: text("theme", { enum: THEMES }).notNull().default("quiet"),
    colorMode: text("color_mode", { enum: COLOR_MODES }).notNull().default("system"),
    /** Whether a court theme comes with its court and ball, or only its colors. Quiet never has them. */
    whimsy: boolean("whimsy").notNull().default(true),
    /**
     * Made-up person created by the demo (see src/lib/demo.ts). Never matched
     * to real people by phone or email, never signs in by email, and removed
     * by `npm run demo:wipe`.
     */
    demo: boolean("demo").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    index("person_phone_idx").on(t.phone),
    // Sign-in and contact matching compare lower(email), so index that.
    index("person_email_lower_idx").on(sql`lower(${t.email})`),
    uniqueIndex("person_auth_user_id_key").on(t.authUserId),
    check("person_theme_valid", sql`${t.theme} in ('quiet', 'hardcourt', 'wisteria', 'lagoon', 'montecarlo', 'madrid', 'rome', 'clay', 'grass', 'toronto', 'cincinnati', 'newyork', 'shanghai', 'ladefense')`),
    check("person_color_mode_valid", sql`${t.colorMode} in ('light', 'dark', 'system')`),
    check("person_email_opt_out_dated", sql`(${t.optedOutEmail} is null) = (${t.emailOptOutAt} is null)`),
    check("person_hand_valid", sql`${t.hand} is null or ${t.hand} in ('right', 'left')`),
    check("person_court_side_valid", sql`${t.courtSide} is null or ${t.courtSide} in ('deuce', 'ad', 'both')`),
  ],
);

export type TeamSettings = {
  /** Ask each match this many days ahead (default 10). */
  askDaysAhead: number;
  /** First reminder to non-responders this many hours after the ask. */
  firstReminderAfterHours: number;
  /** Final reminder this many hours before the match. */
  finalReminderHoursBefore: number;
  /** Alert the captain if lineup isn't full this many hours out (NCT 5.1.5). */
  captainAlertHoursBefore: number;
  /** Matches needed on this team for playoff eligibility (NCT 2.3.7.1). */
  playoffMinMatches: number;
  /** Configurable USTA championship and Early Start rules for this team. */
  championshipRules?: ChampionshipRules;
  /** Match fee per player at the home club, in dollars (NCT 2.6.2). */
  matchFee?: number;
  /** Channels team broadcasts use by default. */
  broadcastChannels?: ("sms" | "email")[];
};

export const DEFAULT_TEAM_SETTINGS: TeamSettings = {
  askDaysAhead: 10,
  firstReminderAfterHours: 72,
  finalReminderHoursBefore: 96,
  captainAlertHoursBefore: 72,
  playoffMinMatches: 2,
};

export const team = pgTable("team", {
  id: id(),
  name: text("name").notNull(),
  /** e.g. "USTA/New England · Northern Connecticut" */
  section: text("section"),
  district: text("district"),
  /** e.g. "2027 NCT Adult 18 & Over Men" */
  league: text("league"),
  /** e.g. "3.0 Adult Men 1/5" */
  flight: text("flight"),
  gender: text("gender", { enum: ["men", "women"] }).notNull(),
  level: real("level").notNull(),
  formatKey: text("format_key").notNull().default("usta-18-2s3d"),
  timezone: text("timezone").notNull().default("America/New_York"),
  homeVenue: text("home_venue"),
  settings: jsonb("settings").$type<TeamSettings>().notNull().default(DEFAULT_TEAM_SETTINGS),
  /**
   * When a captain approved automatic availability requests and reminders.
   * Null means players only hear from the team when a captain sends something.
   */
  autoAsksSince: timestamp("auto_asks_since", { withTimezone: true }),
  /**
   * Sandbox team created by the demo. Its messages always stay in the Outbox
   * (never reach a provider), and `npm run demo:wipe` deletes it.
   */
  demo: boolean("demo").notNull().default(false),
  createdAt: createdAt(),
});

export const membership = pgTable(
  "membership",
  {
    id: id(),
    teamId: uuid("team_id").notNull().references(() => team.id, { onDelete: "cascade" }),
    personId: uuid("person_id").notNull().references(() => person.id, { onDelete: "cascade" }),
    role: text("role", { enum: ["captain", "co-captain", "player"] }).notNull().default("player"),
    prefers: text("prefers", { enum: ["singles", "doubles", "either"] }).notNull().default("either"),
    /** USTA membership expiry (NCT 2.3.1). */
    ustaExpires: date("usta_expires"),
    /** On the TennisLink roster (NCT 2.3.3). */
    onTennisLink: boolean("on_tennislink").notNull().default(true),
    /** Team-specific NTRP standing for Early Start bumps and dynamic DQ (USTA 2.04B, 2.05B(3)). */
    eligibilityStatus: text("eligibility_status", { enum: ELIGIBILITY_STATUSES }).notNull().default("normal"),
    active: boolean("active").notNull().default(true),
    /** Short status shown on the roster, e.g. "Injured (wrist)". */
    statusNote: text("status_note"),
    /** Captain's private notes about the player. Never shown to players. */
    notes: text("notes"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("membership_team_person").on(t.teamId, t.personId),
    // "Which teams is this person on?": every signed-in page asks.
    index("membership_person_idx").on(t.personId),
    check("membership_eligibility_status_valid", sql`${t.eligibilityStatus} in ('normal', 'early_start_bumped', 'clearly_above', 'dynamic_dq')`),
  ],
);

export const EVENT_KINDS = ["match", "practice", "clinic", "social"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/**
 * Every team event: league matches plus practices, clinics and socials.
 * Availability/RSVPs work the same for all kinds; lineups and results only
 * apply to kind = "match".
 */
export const match = pgTable(
  "match",
  {
    id: id(),
    teamId: uuid("team_id").notNull().references(() => team.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: EVENT_KINDS }).notNull().default("match"),
    /** Competition stage for matches: local season vs. championship tiers. */
    stage: text("stage", { enum: MATCH_STAGES }).notNull().default("local"),
    /** Name for non-match events, e.g. "Doubles strategy clinic". */
    title: text("title"),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    homeAway: text("home_away", { enum: ["home", "away"] }).notNull(),
    /** Opposing team for matches; empty for other events. */
    opponent: text("opponent").notNull().default(""),
    /** Price per player in cents (court fee, clinic fee). */
    priceCents: integer("price_cents"),
    priceNote: text("price_note"),
    /** Spots available (clinics, practices). Null = no limit. */
    capacity: integer("capacity"),
    /** Coach or organizer, for clinics and practices. */
    leader: text("leader"),
    venue: text("venue"),
    status: text("status", { enum: ["scheduled", "played", "cancelled"] })
      .notNull()
      .default("scheduled"),
    notes: text("notes"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
    /** When the captain was alerted that the lineup isn't full (once). */
    captainAlertedAt: timestamp("captain_alerted_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index("match_team_starts").on(t.teamId, t.startsAt),
    // Lets another table's foreign key prove that a match belongs to a team.
    uniqueIndex("match_id_team").on(t.id, t.teamId),
    check("match_kind_valid", sql`${t.kind} in ('match', 'practice', 'clinic', 'social')`),
    check("match_stage_valid", sql`${t.stage} in ('local', 'district', 'sectional', 'national')`),
    check("match_price_nonneg", sql`${t.priceCents} is null or ${t.priceCents} >= 0`),
    check("match_capacity_pos", sql`${t.capacity} is null or ${t.capacity} > 0`),
    check("match_ends_after_start", sql`${t.endsAt} is null or ${t.endsAt} > ${t.startsAt}`),
  ],
);

export const RESPONSES = ["yes", "maybe", "no"] as const;
export type Response = (typeof RESPONSES)[number];
export const SOURCES = ["sms", "email", "web", "captain"] as const;
export type Source = (typeof SOURCES)[number];

/** Current answer per player per match. */
export const availability = pgTable(
  "availability",
  {
    id: id(),
    matchId: uuid("match_id").notNull().references(() => match.id, { onDelete: "cascade" }),
    personId: uuid("person_id").notNull().references(() => person.id, { onDelete: "cascade" }),
    response: text("response", { enum: RESPONSES }).notNull(),
    note: text("note"),
    source: text("source", { enum: SOURCES }).notNull(),
    respondedAt: timestamp("responded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("availability_match_person").on(t.matchId, t.personId)],
);

/**
 * Append-only history of every answer, so captains see "changed to No by text".
 * `response` is null when a captain takes back an answer they entered by
 * mistake and the player had none before.
 */
export const availabilityEvent = pgTable("availability_event", {
  id: id(),
  matchId: uuid("match_id").notNull().references(() => match.id, { onDelete: "cascade" }),
  personId: uuid("person_id").notNull().references(() => person.id, { onDelete: "cascade" }),
  response: text("response", { enum: RESPONSES }),
  previous: text("previous", { enum: RESPONSES }),
  source: text("source", { enum: SOURCES }).notNull(),
  /** What this answer replaced, beyond `previous`, so a captain's Undo puts all of it back. */
  previousNote: text("previous_note"),
  previousSource: text("previous_source", { enum: SOURCES }),
  previousAt: timestamp("previous_at", { withTimezone: true }),
  /** Set when this No gave up a published lineup spot: its confirmation before. */
  gaveUpConfirmation: text("gave_up_confirmation", { enum: ["pending", "confirmed"] }),
  createdAt: createdAt(),
}, (t) => [
  // Every new answer looks up this player's last entry for the match, and this table only grows.
  index("availability_event_match_person").on(t.matchId, t.personId, t.createdAt),
]);

/** One "can you play?" ask per player per match; drives reminders to non-responders only. */
export const availabilityRequest = pgTable(
  "availability_request",
  {
    id: id(),
    matchId: uuid("match_id").notNull().references(() => match.id, { onDelete: "cascade" }),
    personId: uuid("person_id").notNull().references(() => person.id, { onDelete: "cascade" }),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
    remindersSent: integer("reminders_sent").notNull().default(0),
    lastRemindedAt: timestamp("last_reminded_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("request_match_person").on(t.matchId, t.personId)],
);

export const LINES = ["S1", "S2", "D1", "D2", "D3"] as const;
export type Line = (typeof LINES)[number];

export const lineup = pgTable(
  "lineup",
  {
    id: id(),
    matchId: uuid("match_id").notNull().references(() => match.id, { onDelete: "cascade" }),
    /** Bumped on every publish. 0 = never published. */
    version: integer("version").notNull().default(0),
    /** Bumped on every save or publish so stale concurrent edits are rejected. */
    revision: integer("revision").notNull().default(1),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("lineup_match").on(t.matchId),
    check("lineup_version_nonneg", sql`${t.version} >= 0`),
    check("lineup_revision_positive", sql`${t.revision} > 0`),
  ],
);

export const lineupSlot = pgTable(
  "lineup_slot",
  {
    id: id(),
    lineupId: uuid("lineup_id").notNull().references(() => lineup.id, { onDelete: "cascade" }),
    line: text("line").notNull(),
    /** 1 for singles; 1 or 2 for doubles partners */
    position: integer("position").notNull(),
    personId: uuid("person_id").notNull().references(() => person.id, { onDelete: "cascade" }),
    confirmation: text("confirmation", { enum: ["pending", "confirmed", "declined"] })
      .notNull()
      .default("pending"),
    /** Version in which this player was last notified. */
    notifiedVersion: integer("notified_version"),
  },
  (t) => [uniqueIndex("slot_lineup_line_pos").on(t.lineupId, t.line, t.position)],
);

/** One logical notice per player per published version. Never store a player link here. */
export const lineupNotice = pgTable(
  "lineup_notice",
  {
    id: id(),
    lineupId: uuid("lineup_id").notNull().references(() => lineup.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    personId: uuid("person_id").notNull().references(() => person.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["assignment", "removal", "info"] }).notNull(),
    status: text("status", { enum: ["queued", "sending", "sent", "outbox", "failed", "unknown", "skipped"] }).notNull().default("queued"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("lineup_notice_recipient").on(t.lineupId, t.version, t.personId),
    check("notice_version_positive", sql`${t.version} > 0`),
    check("notice_kind_valid", sql`${t.kind} in ('assignment', 'removal', 'info')`),
    check("notice_status_valid", sql`${t.status} in ('queued', 'sending', 'sent', 'outbox', 'failed', 'unknown', 'skipped')`),
  ],
).enableRLS();

/**
 * What each captain knows about a player giving up, or getting back, a place
 * in a published lineup. The place itself is in lineup_slot: this holds only
 * what the captain was last told, and since when there may be news for them
 * (see lib/spot-alerts.ts).
 */
export const spotAlert = pgTable(
  "spot_alert",
  {
    id: id(),
    teamId: uuid("team_id").notNull(),
    matchId: uuid("match_id").notNull(),
    /** The player whose place it is. */
    personId: uuid("person_id").notNull(),
    captainId: uuid("captain_id").notNull(),
    /**
     * The lineup version in which this captain was told the player can't play.
     * It says nothing about a later version: publishing one gives everyone in
     * it their place afresh.
     */
    toldOutVersion: integer("told_out_version"),
    /** The first change since the captain was last told. Null when there's none. */
    changedAt: timestamp("changed_at", { withTimezone: true }),
    /** When to tell them. */
    dueAt: timestamp("due_at", { withTimezone: true }),
  },
  (t) => [
    unique("spot_alert_captain").on(t.matchId, t.personId, t.captainId),
    // The match, the player and the captain all belong to this one team.
    foreignKey({ columns: [t.matchId, t.teamId], foreignColumns: [match.id, match.teamId] }).onDelete("cascade"),
    foreignKey({ columns: [t.teamId, t.personId], foreignColumns: [membership.teamId, membership.personId] }).onDelete("cascade"),
    foreignKey({ columns: [t.teamId, t.captainId], foreignColumns: [membership.teamId, membership.personId] }).onDelete("cascade"),
    index("spot_alert_player").on(t.teamId, t.personId),
    index("spot_alert_team_captain").on(t.teamId, t.captainId),
    index("spot_alert_due").on(t.dueAt).where(sql`${t.dueAt} is not null`),
    check("spot_alert_waiting", sql`(${t.changedAt} is null) = (${t.dueAt} is null)`),
    check("spot_alert_due_later", sql`${t.dueAt} > ${t.changedAt}`),
    check("spot_alert_version_positive", sql`${t.toldOutVersion} > 0`),
  ],
).enableRLS();

/**
 * A schedule edit waiting a few minutes to combine with quick follow-up edits
 * before notifying players. Holds the event's fields as players were last told,
 * so the message describes the net change (or nothing if edited back).
 */
export const scheduleNotice = pgTable(
  "schedule_notice",
  {
    id: id(),
    teamId: uuid("team_id").notNull(),
    matchId: uuid("match_id").notNull(),
    /** Snapshot of every field classifyScheduleChange and sendScheduleNotices read. */
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    venue: text("venue"),
    homeAway: text("home_away", { enum: ["home", "away"] }).notNull(),
    kind: text("kind", { enum: EVENT_KINDS }).notNull(),
    title: text("title"),
    opponent: text("opponent").notNull().default(""),
    status: text("status", { enum: ["scheduled", "played", "cancelled"] }).notNull(),
    /** First edit since players were last told, and the most recent one. */
    firstChangedAt: timestamp("first_changed_at", { withTimezone: true }).notNull(),
    lastChangedAt: timestamp("last_changed_at", { withTimezone: true }).notNull(),
    /** When the notice is due to go out (4 min after last edit, capped at 10 min from first). */
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    /** Times sending when due has failed, and when to try again (see sendDueScheduleNotices). */
    sendAttempts: integer("send_attempts").notNull().default(0),
    retryAfter: timestamp("retry_after", { withTimezone: true }),
    /**
     * True once an edit in this batch revoked active lineup links or reset
     * confirmations on a published lineup, so reverting the time still sends
     * slotted players a fresh confirmation link instead of leaving them stranded.
     */
    lineupReset: boolean("lineup_reset").notNull().default(false),
    /**
     * Who is still owed this notice. Null means everyone the change affects;
     * otherwise others have already been told, and only these players haven't.
     */
    owedPersonIds: uuid("owed_person_ids").array(),
    /**
     * Some players have heard something newer than the snapshot above, which
     * stays the oldest state anyone still has. An undone change is then still sent.
     */
    partlyTold: boolean("partly_told").notNull().default(false),
  },
  (t) => [
    unique("schedule_notice_match").on(t.matchId),
    foreignKey({ columns: [t.matchId, t.teamId], foreignColumns: [match.id, match.teamId] }).onDelete("cascade"),
    index("schedule_notice_team").on(t.teamId),
    // What's due is looked up every minute (scripts/supabase-cron.sql).
    index("schedule_notice_due").on(sql`coalesce(${t.retryAfter}, ${t.dueAt})`).where(sql`${t.sendAttempts} < 8`),
    check("schedule_notice_kind_valid", sql`${t.kind} in ('match', 'practice', 'clinic', 'social')`),
    check("schedule_notice_home_away_valid", sql`${t.homeAway} in ('home', 'away')`),
    check("schedule_notice_status_valid", sql`${t.status} in ('scheduled', 'played', 'cancelled')`),
    check("schedule_notice_ends_after_start", sql`${t.endsAt} is null or ${t.endsAt} > ${t.startsAt}`),
    check("schedule_notice_changed_order", sql`${t.lastChangedAt} >= ${t.firstChangedAt}`),
    check("schedule_notice_due_order", sql`${t.dueAt} >= ${t.firstChangedAt}`),
    check("schedule_notice_send_attempts_valid", sql`${t.sendAttempts} >= 0`),
    check("schedule_notice_retry_has_attempts", sql`${t.retryAfter} is null or ${t.sendAttempts} > 0`),
    check("schedule_notice_owed_not_empty", sql`${t.owedPersonIds} is null or cardinality(${t.owedPersonIds}) > 0`),
    check("schedule_notice_owed_is_partly_told", sql`${t.owedPersonIds} is null or ${t.partlyTold}`),
  ],
).enableRLS();

/** Result of one line of a played match. */
export const lineResult = pgTable(
  "line_result",
  {
    id: id(),
    matchId: uuid("match_id").notNull().references(() => match.id, { onDelete: "cascade" }),
    line: text("line").notNull(),
    outcome: text("outcome", { enum: ["won", "lost"] }).notNull(),
    /** e.g. "6-3 4-6 1-0" */
    score: text("score"),
    /** Legacy boolean mirror of completion === "default". */
    byDefault: boolean("by_default").notNull().default(false),
    /** How the line ended: played out, retired (counts for both sides), or defaulted. */
    completion: text("completion", { enum: LINE_COMPLETIONS }).notNull().default("completed"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("line_result_match_line").on(t.matchId, t.line),
    check("line_result_outcome_valid", sql`${t.outcome} in ('won', 'lost')`),
    check("line_result_completion_valid", sql`${t.completion} in ('completed', 'retired', 'default')`),
  ],
);

/** Named what-if lineups a captain keeps alongside the real one. */
export const lineupDraft = pgTable(
  "lineup_draft",
  {
    id: id(),
    matchId: uuid("match_id").notNull().references(() => match.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slots: jsonb("slots").$type<Record<string, string>>().notNull(),
    /** Bumped on every save so stale concurrent edits are rejected. */
    revision: integer("revision").notNull().default(1),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("lineup_draft_match").on(t.matchId),
    check("lineup_draft_revision_positive", sql`${t.revision} > 0`),
  ],
);

export const BROADCAST_KINDS = ["announcement", "newsletter", "survey", "rsvp"] as const;
export type BroadcastKind = (typeof BROADCAST_KINDS)[number];

/** A team-wide communication: announcement, newsletter, survey or RSVP push. */
export const broadcast = pgTable(
  "broadcast",
  {
    id: id(),
    teamId: uuid("team_id").notNull().references(() => team.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: BROADCAST_KINDS }).notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    channels: jsonb("channels").$type<("sms" | "email")[]>().notNull(),
    /** Survey choices. */
    options: jsonb("options").$type<string[]>(),
    /** RSVP push: the event whose availability is being collected. */
    matchId: uuid("match_id").references(() => match.id, { onDelete: "set null" }),
    /** Newsletter: append the upcoming schedule when sending. */
    includeSchedule: boolean("include_schedule").notNull().default(false),
    /** sending = claimed by a sender, so a retry or a second scheduler run can't send it twice. */
    status: text("status", { enum: ["draft", "scheduled", "sending", "sent"] }).notNull().default("draft"),
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }),
    /** Times that sending it when it was due has failed, and when to try again (see sendDueBroadcasts). */
    sendAttempts: integer("send_attempts").notNull().default(0),
    retryAfter: timestamp("retry_after", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => person.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("broadcast_team").on(t.teamId, t.createdAt),
    // What's due is looked up every minute (scripts/supabase-cron.sql).
    index("broadcast_due").on(sql`coalesce(${t.retryAfter}, ${t.scheduledFor})`).where(sql`${t.status} = 'scheduled'`),
    check("broadcast_kind_valid", sql`${t.kind} in ('announcement', 'newsletter', 'survey', 'rsvp')`),
    check("broadcast_status_valid", sql`${t.status} in ('draft', 'scheduled', 'sending', 'sent')`),
    check("broadcast_send_attempts_valid", sql`${t.sendAttempts} >= 0`),
    check("broadcast_scheduled_has_time", sql`${t.status} <> 'scheduled' or ${t.scheduledFor} is not null`),
  ],
);

/** One row per person a broadcast went to: what was sent and how they engaged. */
export const broadcastRecipient = pgTable(
  "broadcast_recipient",
  {
    id: id(),
    broadcastId: uuid("broadcast_id").notNull().references(() => broadcast.id, { onDelete: "cascade" }),
    personId: uuid("person_id").notNull().references(() => person.id, { onDelete: "cascade" }),
    /** Channels it actually went out on. */
    channels: jsonb("channels").$type<("sms" | "email")[]>().notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
    /** First time the person opened their link (the page, not an email pixel). */
    openedAt: timestamp("opened_at", { withTimezone: true }),
    /** Survey choice, "ack" for announcements, or the RSVP answer. */
    answer: text("answer"),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    pings: integer("pings").notNull().default(0),
  },
  (t) => [uniqueIndex("broadcast_recipient_unique").on(t.broadcastId, t.personId)],
);

/**
 * Signed one-tap tokens. Only the SHA-256 hash is stored.
 * kind=availability: personId + teamId (covers all of that team's upcoming matches)
 * kind=lineup: personId + matchId (confirm / can't make it)
 * kind=broadcast: personId + broadcastId (read, answer a survey, acknowledge)
 */
export const responseToken = pgTable(
  "response_token",
  {
    id: id(),
    tokenHash: text("token_hash").notNull().unique(),
    calendarAccessHash: text("calendar_access_hash"),
    kind: text("kind", { enum: ["availability", "lineup", "broadcast"] }).notNull(),
    personId: uuid("person_id").notNull().references(() => person.id, { onDelete: "cascade" }),
    teamId: uuid("team_id").notNull().references(() => team.id, { onDelete: "cascade" }),
    matchId: uuid("match_id").references(() => match.id, { onDelete: "cascade" }),
    /** Set when the link was sent as part of a broadcast, to track opens. */
    broadcastId: uuid("broadcast_id").references(() => broadcast.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  // Changing an event revokes its lineup links. Other tokens have no match.
  (t) => [index("response_token_match_idx").on(t.matchId).where(sql`${t.matchId} is not null`)],
);

export const CALENDAR_SCOPES = ["team", "matches", "other", "all-teams", "player-team", "personal"] as const;
export type CalendarScope = (typeof CALENDAR_SCOPES)[number];

export const calendarSubscription = pgTable(
  "calendar_subscription",
  {
    id: id(),
    tokenHash: text("token_hash").notNull().unique(),
    personId: uuid("person_id").notNull().references(() => person.id, { onDelete: "cascade" }),
    teamId: uuid("team_id"),
    scope: text("scope", { enum: CALENDAR_SCOPES }).notNull(),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    foreignKey({ columns: [t.teamId, t.personId], foreignColumns: [membership.teamId, membership.personId] }).onDelete("cascade"),
    unique("calendar_owner_scope").on(t.personId, t.teamId, t.scope).nullsNotDistinct(),
    index("calendar_team_person").on(t.teamId, t.personId),
    check("calendar_scope_valid", sql`${t.scope} in ('team', 'matches', 'other', 'all-teams', 'player-team', 'personal')`),
    check("calendar_team_required", sql`(${t.scope} = 'all-teams') = (${t.teamId} is null)`),
    check("calendar_positive_lifetime", sql`${t.expiresAt} > ${t.createdAt}`),
  ],
).enableRLS();

/** Every outbound message (audit log + dev outbox). */
export const delivery = pgTable(
  "delivery",
  {
    id: id(),
    personId: uuid("person_id").references(() => person.id, { onDelete: "set null" }),
    teamId: uuid("team_id").references(() => team.id, { onDelete: "cascade" }),
    channel: text("channel", { enum: ["sms", "email"] }).notNull(),
    to: text("to").notNull(),
    subject: text("subject"),
    body: text("body").notNull(),
    kind: text("kind", {
      enum: ["ask", "reminder", "lineup", "captain-alert", "login", "reply", "broadcast", "other"],
    }).notNull(),
    /**
     * For SMS: the questions this message asked, in order, so a reply like
     * "Y" or "1Y 2N" can be matched to the right match.
     */
    context: jsonb("context").$type<{ type: "availability" | "lineup"; matchIds: string[] }>(),
    status: text("status", { enum: ["queued", "sent", "failed", "outbox", "unknown"] }).notNull(),
    provider: text("provider").notNull(),
    providerId: text("provider_id"),
    error: text("error"),
    /** For email: hash of the token in its "stop email" link. */
    unsubscribeHash: text("unsubscribe_hash").unique(),
    createdAt: createdAt(),
  },
  (t) => [index("delivery_to_idx").on(t.to, t.createdAt), index("delivery_team_idx").on(t.teamId, t.createdAt)],
);

/** Inbound SMS log. */
export const inboundMessage = pgTable("inbound_message", {
  id: id(),
  from: text("from").notNull(),
  body: text("body").notNull(),
  personId: uuid("person_id").references(() => person.id, { onDelete: "set null" }),
  outcome: text("outcome"),
  createdAt: createdAt(),
});

/** Captain sign-in (magic link). */
export const loginToken = pgTable("login_token", {
  id: id(),
  tokenHash: text("token_hash").notNull().unique(),
  email: text("email").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: createdAt(),
});

export const session = pgTable("session", {
  id: id(),
  tokenHash: text("token_hash").notNull().unique(),
  personId: uuid("person_id").notNull().references(() => person.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: createdAt(),
});

export type Person = typeof person.$inferSelect;
export type Team = typeof team.$inferSelect;
export type Membership = typeof membership.$inferSelect;
export type Match = typeof match.$inferSelect;
export type Availability = typeof availability.$inferSelect;
export type LineupSlot = typeof lineupSlot.$inferSelect;
export type LineResult = typeof lineResult.$inferSelect;
export type LineupDraft = typeof lineupDraft.$inferSelect;
export type Broadcast = typeof broadcast.$inferSelect;
export type BroadcastRecipient = typeof broadcastRecipient.$inferSelect;
export type ScheduleNotice = typeof scheduleNotice.$inferSelect;
