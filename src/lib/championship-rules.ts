/**
 * USTA championship stages, rule defaults and the NTRP standing check. No
 * database or validation imports: the lineup builder runs this in the browser.
 */

import { formatNtrp, isRatingEligible } from "./usta";

export const MATCH_STAGES = ["local", "district", "sectional", "national"] as const;
export type MatchStage = (typeof MATCH_STAGES)[number];
export const LINE_COMPLETIONS = ["completed", "retired", "default"] as const;
export type LineCompletion = (typeof LINE_COMPLETIONS)[number];
/**
 * Per-team NTRP standing for championship and Early Start rules (USTA 2.04B, 2.05B(3)):
 * - normal: standard rating check against team level
 * - early_start_bumped: bumped up at year-end (not "clearly above") in an Early Start League
 * - clearly_above: year-end rating is clearly above level (must move up immediately)
 * - dynamic_dq: dynamically disqualified / NTRP grievance DQ (ineligible immediately)
 */
export const ELIGIBILITY_STATUSES = ["normal", "early_start_bumped", "clearly_above", "dynamic_dq"] as const;
export type EligibilityStatus = (typeof ELIGIBILITY_STATUSES)[number];

export type ChampionshipStageRule = {
  /** Minimum qualifying matches for Computer (C), Mixed (M), Tournament (T) players. */
  minMatches: number;
  /** Max defaults received that count for C/M/T players. */
  maxDefaultsReceived: number;
  /** Minimum qualifying matches for Self-Rated (S) and Appealed (A) players. */
  selfRatedMinMatches: number;
  /** Max defaults received that count for S/A players. */
  selfRatedMaxDefaultsReceived: number;
  /** Match stages that count toward this championship's minimum. */
  countsStages: MatchStage[];
};

export type ChampionshipRules = {
  /** Early Start League starting before Jan 1 year-end ratings (USTA 2.05B(3)). */
  earlyStart: boolean;
  /** Whether normally bumped Early Start players may play Districts at the lower level. */
  earlyStartAllowsDistricts: boolean;
  /** Whether normally bumped Early Start players may play Sectionals at the lower level. */
  earlyStartAllowsSectionals: boolean;
  districts: ChampionshipStageRule;
  sectionals: ChampionshipStageRule;
  nationals: ChampionshipStageRule;
};

export const DEFAULT_CHAMPIONSHIP_RULES: ChampionshipRules = {
  earlyStart: false,
  earlyStartAllowsDistricts: false,
  earlyStartAllowsSectionals: false,
  districts: {
    minMatches: 2,
    maxDefaultsReceived: 1,
    selfRatedMinMatches: 2,
    selfRatedMaxDefaultsReceived: 0,
    countsStages: ["local"],
  },
  sectionals: {
    minMatches: 2,
    maxDefaultsReceived: 1,
    selfRatedMinMatches: 3,
    selfRatedMaxDefaultsReceived: 0,
    countsStages: ["local"],
  },
  nationals: {
    minMatches: 3,
    maxDefaultsReceived: 1,
    selfRatedMinMatches: 4,
    selfRatedMaxDefaultsReceived: 0,
    countsStages: ["local", "district", "sectional"],
  },
};

export const CHAMPIONSHIP_STAGES = ["district", "sectional", "national"] as const;
export type ChampionshipStage = (typeof CHAMPIONSHIP_STAGES)[number];

export const STAGE_LABEL: Record<MatchStage, string> = {
  local: "Local season",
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

export type RatingCheck = {
  eligible: boolean;
  reason: string | null;
  note: string | null;
};

/**
 * Evaluate a player's NTRP and Early Start / DQ standing for a given match stage.
 * Enforces USTA Reg 2.04B (Dynamic DQ), 3.03E (Grievance DQ), and 2.05B(3)
 * (Early Start year-end bumps and "clearly above level"). The old 2.5-team
 * exception, 2.05B(3)c, was removed for 2026, so 2.5 teams follow the same rules.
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
