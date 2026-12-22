import { and, asc, eq, inArray, isNotNull, ne } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "@/db";
import {
  DEFAULT_CHAMPIONSHIP_RULES,
  DEFAULT_TEAM_SETTINGS,
  ELIGIBILITY_STATUSES,
  LINE_COMPLETIONS,
  MATCH_STAGES,
  lineResult,
  lineup,
  lineupSlot,
  match,
  membership,
  person,
  type ChampionshipRules,
  type ChampionshipStageRule,
  type EligibilityStatus,
  type LineCompletion,
  type LineResult,
  type MatchStage,
  type Membership,
  type Person,
  type Team,
} from "@/db/schema";
import { formatNtrp, isRatingEligible } from "./usta";
import { USTA_DISTRICTS, USTA_SECTIONS } from "./usta-directory";
import { ymd } from "./time";

export const CHAMPIONSHIP_STAGES = ["district", "sectional", "national"] as const;
export type ChampionshipStage = (typeof CHAMPIONSHIP_STAGES)[number];

export const STAGE_LABEL: Record<MatchStage, string> = {
  local: "Local season",
  district: "Districts",
  sectional: "Sectionals",
  national: "Nationals",
};

export const STAGE_SHORT: Record<ChampionshipStage, string> = {
  district: "Districts",
  sectional: "Sectionals",
  national: "Nationals",
};

export const ELIGIBILITY_STATUS_LABEL: Record<EligibilityStatus, string> = {
  normal: "Standard",
  early_start_bumped: "Early Start bumped up",
  clearly_above: "Clearly above level",
  dynamic_dq: "Dynamic DQ / grievance",
};

export const LINE_COMPLETION_LABEL: Record<LineCompletion, string> = {
  completed: "Played",
  retired: "Retired",
  default: "Default",
};

export const matchStageSchema = z.enum(MATCH_STAGES);
export const lineCompletionSchema = z.enum(LINE_COMPLETIONS);
export const eligibilityStatusSchema = z.enum(ELIGIBILITY_STATUSES);

const stageRuleSchema = z.object({
  minMatches: z.number().int().min(0).max(20),
  maxDefaultsReceived: z.number().int().min(0).max(10),
  selfRatedMinMatches: z.number().int().min(0).max(20),
  selfRatedMaxDefaultsReceived: z.number().int().min(0).max(10),
  countsStages: z.array(matchStageSchema).min(1),
});

export const championshipRulesSchema = z.object({
  earlyStart: z.boolean(),
  earlyStartAllowsDistricts: z.boolean(),
  earlyStartAllowsSectionals: z.boolean(),
  districts: stageRuleSchema,
  sectionals: stageRuleSchema,
  nationals: stageRuleSchema,
});

function cloneStage(s: ChampionshipStageRule): ChampionshipStageRule {
  return { ...s, countsStages: [...s.countsStages] };
}

function mergeRules(base: ChampionshipRules, over?: Partial<ChampionshipRules>): ChampionshipRules {
  if (!over) {
    return {
      earlyStart: base.earlyStart,
      earlyStartAllowsDistricts: base.earlyStartAllowsDistricts,
      earlyStartAllowsSectionals: base.earlyStartAllowsSectionals,
      districts: cloneStage(base.districts),
      sectionals: cloneStage(base.sectionals),
      nationals: cloneStage(base.nationals),
    };
  }
  return {
    earlyStart: over.earlyStart ?? base.earlyStart,
    earlyStartAllowsDistricts: over.earlyStartAllowsDistricts ?? base.earlyStartAllowsDistricts,
    earlyStartAllowsSectionals: over.earlyStartAllowsSectionals ?? base.earlyStartAllowsSectionals,
    districts: cloneStage(over.districts ?? base.districts),
    sectionals: cloneStage(over.sectionals ?? base.sectionals),
    nationals: cloneStage(over.nationals ?? base.nationals),
  };
}

/** Section/district preset rules, falling back to USTA National 2.03A(3)/(4) defaults. */
export function presetChampionshipRules(section?: string | null, district?: string | null): ChampionshipRules {
  const sec = section
    ? USTA_SECTIONS.find((s) => s.name.toLowerCase() === section.trim().toLowerCase())
    : undefined;
  const dist = district
    ? USTA_DISTRICTS.find(
        (d) =>
          d.name.toLowerCase() === district.trim().toLowerCase() &&
          (!sec || d.section === sec.name),
      )
    : undefined;
  let rules = mergeRules(DEFAULT_CHAMPIONSHIP_RULES, sec?.championshipRules);
  if (dist?.championshipRules) rules = mergeRules(rules, dist.championshipRules);
  return rules;
}

/**
 * Resolve effective championship rules for a team, preserving compatibility with
 * legacy teams that only stored `settings.playoffMinMatches`.
 */
export function resolveChampionshipRules(t: Pick<Team, "section" | "district" | "settings">): ChampionshipRules {
  const preset = presetChampionshipRules(t.section, t.district);
  const raw = t.settings?.championshipRules;
  if (raw) {
    const parsed = championshipRulesSchema.safeParse(raw);
    if (parsed.success) return parsed.data;
    return mergeRules(preset, raw);
  }
  const legacyMin = t.settings?.playoffMinMatches;
  if (typeof legacyMin === "number" && Number.isFinite(legacyMin) && legacyMin >= 0 && legacyMin !== DEFAULT_TEAM_SETTINGS.playoffMinMatches) {
    return {
      ...preset,
      districts: {
        ...preset.districts,
        minMatches: legacyMin,
        selfRatedMinMatches: Math.max(legacyMin, preset.districts.selfRatedMinMatches),
      },
    };
  }
  return preset;
}

export function stageRuleFor(rules: ChampionshipRules, stage: ChampionshipStage): ChampionshipStageRule {
  if (stage === "district") return rules.districts;
  if (stage === "sectional") return rules.sectionals;
  return rules.nationals;
}

/** Self-rated (S) and computer-appealed (A) players have stricter match/default rules under USTA 2.03A(3)/(4). */
export function isStrictRatingType(ratingType: string | null | undefined): boolean {
  const rt = ratingType?.trim().toUpperCase();
  return rt === "S" || rt === "A";
}

export type AppearanceOutcome = "played" | "retired" | "default_received" | "default_given" | "unrecorded";

export type MatchAppearance = {
  matchId: string;
  stage: MatchStage;
  outcome: AppearanceOutcome;
  startsAt: Date;
};

/** Classify a line result for USTA eligibility counting (2.03A(3)/(4)). */
export function classifyLineOutcome(
  result: Pick<LineResult, "outcome" | "completion" | "byDefault"> | null | undefined,
): AppearanceOutcome {
  if (!result) return "unrecorded";
  const completion: LineCompletion = result.completion ?? (result.byDefault ? "default" : "completed");
  if (completion === "default" || result.byDefault) {
    return result.outcome === "won" ? "default_received" : "default_given";
  }
  if (completion === "retired") return "retired";
  return "played";
}

const OUTCOME_PRIORITY: Record<AppearanceOutcome, number> = {
  played: 4,
  retired: 3,
  unrecorded: 2,
  default_received: 1,
  default_given: 0,
};

export type QualifyingMatchCounts = {
  qualifying: number;
  required: number;
  remaining: number;
  played: number;
  retired: number;
  unrecorded: number;
  defaultsReceived: number;
  defaultsCounted: number;
  defaultsIgnored: number;
  defaultsGiven: number;
  strictRating: boolean;
};

/**
 * Count qualifying matches for one championship stage.
 * - Completed and retired matches count for all players involved.
 * - Unrecorded past published lineups count as played until results say otherwise.
 * - Defaults received count up to the stage cap (typically 1 for C/M/T, 0 for S/A).
 * - Defaults given never count.
 */
export function countQualifyingMatches(
  appearances: MatchAppearance[],
  ratingType: string | null | undefined,
  rule: ChampionshipStageRule,
): QualifyingMatchCounts {
  const allowed = new Set(rule.countsStages);
  // Deduplicate defensively by matchId in case a player ever appeared twice.
  const byMatch = new Map<string, MatchAppearance>();
  for (const a of appearances) {
    if (!allowed.has(a.stage)) continue;
    const prev = byMatch.get(a.matchId);
    if (!prev || OUTCOME_PRIORITY[a.outcome] > OUTCOME_PRIORITY[prev.outcome]) {
      byMatch.set(a.matchId, a);
    }
  }

  let played = 0;
  let retired = 0;
  let unrecorded = 0;
  let defaultsReceived = 0;
  let defaultsGiven = 0;
  for (const a of byMatch.values()) {
    if (a.outcome === "played") played++;
    else if (a.outcome === "retired") retired++;
    else if (a.outcome === "unrecorded") unrecorded++;
    else if (a.outcome === "default_received") defaultsReceived++;
    else defaultsGiven++;
  }

  const strictRating = isStrictRatingType(ratingType);
  const required = strictRating ? rule.selfRatedMinMatches : rule.minMatches;
  const maxDefaults = strictRating ? rule.selfRatedMaxDefaultsReceived : rule.maxDefaultsReceived;
  const defaultsCounted = Math.min(defaultsReceived, maxDefaults);
  const defaultsIgnored = Math.max(0, defaultsReceived - defaultsCounted);
  const qualifying = played + retired + unrecorded + defaultsCounted;
  const remaining = Math.max(0, required - qualifying);

  return {
    qualifying,
    required,
    remaining,
    played,
    retired,
    unrecorded,
    defaultsReceived,
    defaultsCounted,
    defaultsIgnored,
    defaultsGiven,
    strictRating,
  };
}

export type RatingCheck = {
  eligible: boolean;
  reason: string | null;
  note: string | null;
};

/**
 * Evaluate a player's NTRP and Early Start / DQ standing for a given match stage.
 * Enforces USTA Reg 2.04B (Dynamic DQ), 3.03E (Grievance DQ), and 2.05B(3)
 * (Early Start year-end bumps, "clearly above level", and the 2.5 team exception).
 */
export function evaluateRatingForStage(opts: {
  ntrp: number | null | undefined;
  ratingType?: string | null;
  eligibilityStatus?: EligibilityStatus | null;
  teamLevel: number;
  stage: MatchStage;
  rules: ChampionshipRules;
}): RatingCheck {
  const { ntrp, ratingType, teamLevel, stage, rules } = opts;
  const status: EligibilityStatus = opts.eligibilityStatus ?? "normal";

  if (status === "dynamic_dq") {
    return {
      eligible: false,
      reason: "Dynamically disqualified (3 strikes / NTRP grievance) — ineligible at this level",
      note: null,
    };
  }
  if (status === "clearly_above") {
    return {
      eligible: false,
      reason: "Year-end rating is clearly above level — must move up immediately",
      note: null,
    };
  }
  if (ntrp == null) {
    return { eligible: false, reason: "No NTRP rating", note: null };
  }

  if (status === "early_start_bumped") {
    const diffTenths = Math.round((ntrp - teamLevel) * 10);
    // Allow players already updated to teamLevel + 0.5, or not yet updated (still at teamLevel).
    if (diffTenths > 5) {
      return {
        eligible: false,
        reason: `${formatNtrp(ntrp, ratingType)} is more than 0.5 above a ${teamLevel.toFixed(1)} team`,
        note: null,
      };
    }
    if (diffTenths < -5) {
      return {
        eligible: false,
        reason: `${formatNtrp(ntrp, ratingType)} can't play on a ${teamLevel.toFixed(1)} team`,
        note: null,
      };
    }
    if (!rules.earlyStart) {
      return {
        eligible: false,
        reason: "Bumped up at year-end — this team isn't set as an Early Start league",
        note: null,
      };
    }
    // USTA Reg 2.05B(3): 2.5 Early Start teams may play through all championships unless clearly above.
    if (Math.round(teamLevel * 10) === 25) {
      return {
        eligible: true,
        reason: null,
        note: "Early Start bump — 2.5 team exception allows play through championships",
      };
    }
    if (stage === "local") {
      const allowedBeyond = [
        rules.earlyStartAllowsDistricts ? "Districts" : null,
        rules.earlyStartAllowsSectionals ? "Sectionals" : null,
      ].filter(Boolean);
      return {
        eligible: true,
        reason: null,
        note: allowedBeyond.length
          ? `Early Start bump — eligible for local play and ${allowedBeyond.join(" & ")} (not Nationals)`
          : "Early Start bump — eligible for local play only, not championships",
      };
    }
    if (stage === "district") {
      return rules.earlyStartAllowsDistricts
        ? { eligible: true, reason: null, note: "Early Start bump — allowed for Districts by team rules" }
        : { eligible: false, reason: "Bumped up at year-end — ineligible for Districts at this level", note: null };
    }
    if (stage === "sectional") {
      return rules.earlyStartAllowsSectionals
        ? { eligible: true, reason: null, note: "Early Start bump — allowed for Sectionals by team rules" }
        : { eligible: false, reason: "Bumped up at year-end — ineligible for Sectionals at this level", note: null };
    }
    return {
      eligible: false,
      reason: "Bumped up at year-end — ineligible for Nationals at this level (USTA 2.05B(3))",
      note: null,
    };
  }

  if (!isRatingEligible(ntrp, teamLevel)) {
    return {
      eligible: false,
      reason: `${formatNtrp(ntrp, ratingType)} can't play on a ${teamLevel.toFixed(1)} team`,
      note: null,
    };
  }
  return { eligible: true, reason: null, note: null };
}

export type StageEligibilityStatus = "eligible" | "on_track" | "at_risk" | "ineligible";

export type StageEligibility = {
  stage: ChampionshipStage;
  status: StageEligibilityStatus;
  counts: QualifyingMatchCounts;
  rating: RatingCheck;
  reasons: string[];
  /** Short label suitable for tables, e.g. "Eligible", "Needs 1", "At risk", "Ineligible". */
  label: string;
};

export type PlayerEligibility = {
  personId: string;
  eligibilityStatus: EligibilityStatus;
  localRating: RatingCheck;
  districts: StageEligibility;
  sectionals: StageEligibility;
  nationals: StageEligibility;
  totalAppearances: number;
};

export type StageCountsByMatch = Record<MatchStage, number>;

export function emptyStageCounts(): StageCountsByMatch {
  return { local: 0, district: 0, sectional: 0, national: 0 };
}

function sumStages(counts: StageCountsByMatch, stages: MatchStage[]) {
  return stages.reduce((sum, s) => sum + (counts[s] ?? 0), 0);
}

/**
 * Evaluate a single player's eligibility across Local, Districts, Sectionals and Nationals.
 */
export function evaluatePlayerEligibility(opts: {
  person: Pick<Person, "id" | "ntrp" | "ratingType">;
  membership: Pick<Membership, "ustaExpires" | "onTennisLink" | "eligibilityStatus">;
  teamLevel: number;
  rules: ChampionshipRules;
  appearances: MatchAppearance[];
  today: string; // YYYY-MM-DD
  seasonEnd: string | null;
  upcomingByStage: StageCountsByMatch;
  totalByStage: StageCountsByMatch;
}): PlayerEligibility {
  const { person: p, membership: ms, teamLevel, rules, appearances, today, seasonEnd, upcomingByStage, totalByStage } = opts;
  const eligibilityStatus: EligibilityStatus = ms.eligibilityStatus ?? "normal";
  const localRating = evaluateRatingForStage({
    ntrp: p.ntrp,
    ratingType: p.ratingType,
    eligibilityStatus,
    teamLevel,
    stage: "local",
    rules,
  });

  const evalStage = (
    stage: ChampionshipStage,
    priorBlocked?: { districts: StageEligibility; sectionals: StageEligibility },
  ): StageEligibility => {
    const rule = stageRuleFor(rules, stage);
    const counts = countQualifyingMatches(appearances, p.ratingType, rule);
    const rating = evaluateRatingForStage({
      ntrp: p.ntrp,
      ratingType: p.ratingType,
      eligibilityStatus,
      teamLevel,
      stage,
      rules,
    });

    const blockers: string[] = [];
    const warnings: string[] = [];

    if (!rating.eligible && rating.reason) blockers.push(rating.reason);
    if (!ms.onTennisLink) blockers.push("Not on the league roster");
    if (ms.ustaExpires && ms.ustaExpires < today) blockers.push("USTA membership expired");
    else if (ms.ustaExpires && seasonEnd && ms.ustaExpires < seasonEnd) {
      warnings.push(`USTA expires ${ms.ustaExpires}, before the season ends`);
    }

    const isLocalOnly = rule.countsStages.every((s) => s === "local");
    const upcomingCount = sumStages(upcomingByStage, rule.countsStages);
    const totalScheduled = sumStages(totalByStage, rule.countsStages);

    if (counts.remaining > 0) {
      if (isLocalOnly) {
        if (totalScheduled > 0 && upcomingCount < counts.remaining) {
          blockers.push(
            upcomingCount === 0
              ? `Needs ${counts.remaining} more local match${counts.remaining === 1 ? "" : "es"} (no local matches left)`
              : `Needs ${counts.remaining} more, only ${upcomingCount} local match${upcomingCount === 1 ? "" : "es"} left`,
          );
        } else if (upcomingCount > 0 && upcomingCount === counts.remaining) {
          warnings.push(`Must play all ${upcomingCount} remaining local match${upcomingCount === 1 ? "" : "es"}`);
        }
      } else if (stage === "national" && priorBlocked) {
        // Reaching Nationals requires advancing through Districts/Sectionals; if a player
        // missed the local match minimum for both lower stages, they cannot earn the remaining matches.
        const missedLower =
          priorBlocked.districts.status === "ineligible" &&
          priorBlocked.sectionals.status === "ineligible" &&
          upcomingByStage.local < counts.remaining;
        if (missedLower) {
          blockers.push("Missed local match requirement for Districts/Sectionals");
        } else if (upcomingByStage.local === 0 && totalByStage.local > 0) {
          warnings.push(`Needs ${counts.remaining} more at Districts/Sectionals`);
        }
      }
    }

    if (counts.defaultsIgnored > 0) {
      warnings.push(
        counts.strictRating
          ? `${counts.defaultsIgnored} default${counts.defaultsIgnored === 1 ? "" : "s"} received don't count for ${p.ratingType}-rated players`
          : `${counts.defaultsIgnored} extra default${counts.defaultsIgnored === 1 ? "" : "s"} received beyond the limit of ${rule.maxDefaultsReceived}`,
      );
    }

    let status: StageEligibilityStatus;
    if (blockers.length > 0) {
      status = "ineligible";
    } else if (counts.remaining === 0) {
      status = "eligible";
    } else if (warnings.some((w) => w.startsWith("Must play all"))) {
      status = "at_risk";
    } else {
      status = "on_track";
    }

    const label =
      status === "eligible"
        ? "Eligible"
        : status === "ineligible"
          ? "Ineligible"
          : status === "at_risk"
            ? `Needs ${counts.remaining} (${upcomingCount} left)`
            : `Needs ${counts.remaining}`;

    return {
      stage,
      status,
      counts,
      rating,
      reasons: [...blockers, ...warnings],
      label,
    };
  };

  const districts = evalStage("district");
  const sectionals = evalStage("sectional");
  const nationals = evalStage("national", { districts, sectionals });

  return {
    personId: p.id,
    eligibilityStatus,
    localRating,
    districts,
    sectionals,
    nationals,
    totalAppearances: appearances.filter((a) => a.outcome !== "default_given").length,
  };
}

/**
 * Load each player's match appearances on a team before `before` (or with results entered).
 * Used by both roster eligibility tracking and championship lineup validation.
 */
export async function loadMatchAppearances(
  db: DB,
  teamId: string,
  opts: { before?: Date; includeWithResults?: boolean; excludeMatchId?: string } = {},
) {
  const matches = await db
    .select()
    .from(match)
    .where(and(eq(match.teamId, teamId), eq(match.kind, "match"), ne(match.status, "cancelled")))
    .orderBy(asc(match.startsAt));

  const ids = matches.map((m) => m.id);
  const [results, slots] = ids.length
    ? await Promise.all([
        db.select().from(lineResult).where(inArray(lineResult.matchId, ids)),
        db
          .select({
            matchId: lineup.matchId,
            line: lineupSlot.line,
            personId: lineupSlot.personId,
          })
          .from(lineupSlot)
          .innerJoin(lineup, eq(lineup.id, lineupSlot.lineupId))
          .where(
            and(
              inArray(lineup.matchId, ids),
              isNotNull(lineup.publishedAt),
              ne(lineupSlot.confirmation, "declined"),
            ),
          ),
      ])
    : [[], []];

  const matchById = new Map(matches.map((m) => [m.id, m]));
  const resultByKey = new Map(results.map((r) => [`${r.matchId}:${r.line}`, r]));
  const hasAnyResult = new Set(results.map((r) => r.matchId));

  const byPerson = new Map<string, MatchAppearance[]>();
  for (const s of slots) {
    if (opts.excludeMatchId && s.matchId === opts.excludeMatchId) continue;
    const m = matchById.get(s.matchId);
    if (!m) continue;
    const started = !opts.before || m.startsAt < opts.before;
    const recorded = opts.includeWithResults && hasAnyResult.has(m.id);
    if (!started && !recorded) continue;

    const r = resultByKey.get(`${m.id}:${s.line}`);
    const outcome = classifyLineOutcome(r);
    const list = byPerson.get(s.personId) ?? [];
    list.push({ matchId: m.id, stage: m.stage, outcome, startsAt: m.startsAt });
    byPerson.set(s.personId, list);
  }

  return { matches, byPerson };
}

/**
 * Full championship eligibility report for a team's roster: Districts, Sectionals,
 * Nationals, Early Start standing, and remaining match counts.
 */
export async function teamChampionshipEligibility(db: DB, t: Team, now = new Date()) {
  const rules = resolveChampionshipRules(t);
  const [{ matches, byPerson }, roster] = await Promise.all([
    loadMatchAppearances(db, t.id, { before: now, includeWithResults: true }),
    db
      .select({ person, membership })
      .from(membership)
      .innerJoin(person, eq(person.id, membership.personId))
      .where(eq(membership.teamId, t.id))
      .orderBy(asc(person.name)),
  ]);

  const upcomingByStage = emptyStageCounts();
  const totalByStage = emptyStageCounts();
  let lastLocal: Date | null = null;
  let lastMatch: Date | null = null;

  for (const m of matches) {
    totalByStage[m.stage]++;
    if (m.startsAt > now && m.status === "scheduled") upcomingByStage[m.stage]++;
    if (!lastMatch || m.startsAt > lastMatch) lastMatch = m.startsAt;
    if (m.stage === "local" && (!lastLocal || m.startsAt > lastLocal)) lastLocal = m.startsAt;
  }

  const today = ymd(now, t.timezone);
  const seasonEnd = lastMatch ? ymd(lastMatch, t.timezone) : null;
  const localSeasonEnd = lastLocal ? ymd(lastLocal, t.timezone) : seasonEnd;

  const players = new Map<string, PlayerEligibility>();
  for (const { person: p, membership: ms } of roster) {
    players.set(
      p.id,
      evaluatePlayerEligibility({
        person: p,
        membership: ms,
        teamLevel: t.level,
        rules,
        appearances: byPerson.get(p.id) ?? [],
        today,
        seasonEnd: localSeasonEnd,
        upcomingByStage,
        totalByStage,
      }),
    );
  }

  const activeIds = roster.filter((r) => r.membership.active).map((r) => r.person.id);
  const summary = {
    activeCount: activeIds.length,
    districtsEligible: activeIds.filter((id) => players.get(id)?.districts.status === "eligible").length,
    sectionalsEligible: activeIds.filter((id) => players.get(id)?.sectionals.status === "eligible").length,
    nationalsEligible: activeIds.filter((id) => players.get(id)?.nationals.status === "eligible").length,
    atRisk: activeIds.filter((id) => {
      const e = players.get(id);
      return e && (e.districts.status === "at_risk" || e.sectionals.status === "at_risk");
    }).length,
  };

  return {
    rules,
    players,
    upcomingByStage,
    totalByStage,
    seasonEnd: localSeasonEnd,
    summary,
  };
}

/** Parse and validate championship rules from a settings form submission. */
export function parseChampionshipRulesForm(
  fd: FormData,
  fallback: ChampionshipRules,
): { ok: true; rules: ChampionshipRules } | { ok: false; error: string } {
  const num = (key: string, d: number) => {
    const raw = String(fd.get(key) ?? "").trim();
    if (raw === "") return d;
    const v = Number(raw);
    return Number.isInteger(v) ? v : NaN;
  };
  const stage = (prefix: "districts" | "sectionals" | "nationals", fb: ChampionshipStageRule): ChampionshipStageRule => ({
    minMatches: num(`${prefix}_minMatches`, fb.minMatches),
    maxDefaultsReceived: num(`${prefix}_maxDefaultsReceived`, fb.maxDefaultsReceived),
    selfRatedMinMatches: num(`${prefix}_selfRatedMinMatches`, fb.selfRatedMinMatches),
    selfRatedMaxDefaultsReceived: num(`${prefix}_selfRatedMaxDefaultsReceived`, fb.selfRatedMaxDefaultsReceived),
    countsStages: [...fb.countsStages],
  });

  const candidate: ChampionshipRules = {
    earlyStart: fd.get("earlyStart") === "on",
    earlyStartAllowsDistricts: fd.get("earlyStartAllowsDistricts") === "on",
    earlyStartAllowsSectionals: fd.get("earlyStartAllowsSectionals") === "on",
    districts: stage("districts", fallback.districts),
    sectionals: stage("sectionals", fallback.sectionals),
    nationals: stage("nationals", fallback.nationals),
  };

  const parsed = championshipRulesSchema.safeParse(candidate);
  if (!parsed.success) {
    return { ok: false, error: "Enter valid non-negative whole numbers for championship match requirements." };
  }
  return { ok: true, rules: parsed.data };
}
