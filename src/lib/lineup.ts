import {
  DEFAULT_CHAMPIONSHIP_RULES,
  type ChampionshipRules,
  type EligibilityStatus,
  type MatchStage,
  STAGE_LABEL,
  evaluateRatingForStage,
} from "./championship-rules";
import { type Format, playableLines, playersPerLine, formatNtrp } from "./usta";

export type Answer = "yes" | "maybe" | "no" | null;

export type Candidate = {
  personId: string;
  name: string;
  ntrp: number | null;
  ratingType: string | null;
  prefers: "singles" | "doubles" | "either";
  answer: Answer;
  matchesPlayed: number;
  ustaExpires: string | null; // YYYY-MM-DD
  onTennisLink: boolean;
  eligibilityStatus?: EligibilityStatus;
  /**
   * Qualifying matches before this one for its championship stage (when stage !== "local"),
   * counting published lineups whose results aren't entered yet.
   */
  stageQualifying?: number;
  /** Minimum qualifying matches required for this match's championship stage. */
  stageRequired?: number;
};

/** Slot key is `${line}-${position}`, e.g. "S1-1", "D2-2". */
export type Slots = Record<string, string | undefined>;

export function slotKeys(format: Format) {
  return format.lines.flatMap((l) =>
    Array.from({ length: playersPerLine(l) }, (_, i) => `${l.key}-${i + 1}`),
  );
}

export type Issue = { level: "error" | "warning"; slot?: string; message: string };

type EligibilityFacts = Pick<Candidate, "ntrp" | "ratingType" | "eligibilityStatus" | "onTennisLink" | "ustaExpires" | "stageQualifying" | "stageRequired">;
type EligibilityContext = {
  teamLevel: number;
  matchDate: string;
  matchStage?: MatchStage;
  championshipRules?: ChampionshipRules;
};

/** The first hard eligibility rule a candidate fails for a specific match, in words. Null when they can play. */
export function eligibilityProblem(c: EligibilityFacts, opts: EligibilityContext): string | null {
  const stage = opts.matchStage ?? "local";
  const rules = opts.championshipRules ?? DEFAULT_CHAMPIONSHIP_RULES;
  const rating = evaluateRatingForStage({
    ntrp: c.ntrp,
    ratingType: c.ratingType,
    eligibilityStatus: c.eligibilityStatus ?? "normal",
    teamLevel: opts.teamLevel,
    stage,
    rules,
  });
  if (!rating.eligible) return rating.reason ?? "Rating isn't eligible for this team";
  if (!c.onTennisLink) return "Not on the TennisLink roster yet";
  if (c.ustaExpires && c.ustaExpires < opts.matchDate) return `USTA membership expires ${c.ustaExpires}`;
  if (stage !== "local" && c.stageRequired != null && (c.stageQualifying ?? 0) < c.stageRequired) {
    return `${c.stageQualifying ?? 0} of ${c.stageRequired} qualifying matches for ${STAGE_LABEL[stage]}`;
  }
  return null;
}

/** Whether a candidate passes all hard eligibility rules for a specific match. */
export function isCandidateEligible(c: EligibilityFacts, opts: EligibilityContext): boolean {
  return eligibilityProblem(c, opts) === null;
}

/** Lineup rule checks shown inline before publishing. */
export function validateLineup(opts: {
  format: Format;
  teamLevel: number;
  matchDate: string; // YYYY-MM-DD in team timezone
  matchStage?: MatchStage;
  championshipRules?: ChampionshipRules;
  candidates: Candidate[];
  slots: Slots;
}): Issue[] {
  const { format, teamLevel, matchDate, candidates, slots } = opts;
  const matchStage = opts.matchStage ?? "local";
  const championshipRules = opts.championshipRules ?? DEFAULT_CHAMPIONSHIP_RULES;
  const byId = new Map(candidates.map((c) => [c.personId, c]));
  const issues: Issue[] = [];
  const seen = new Map<string, string>();

  for (const key of slotKeys(format)) {
    const pid = slots[key];
    if (!pid) continue;
    const c = byId.get(pid);
    if (!c) {
      issues.push({ level: "error", slot: key, message: `${key}: player is not on the roster` });
      continue;
    }
    const prev = seen.get(pid);
    if (prev) {
      // NCT 2.1.1: no player may play in two positions.
      issues.push({
        level: "error",
        slot: key,
        message: `${c.name} is in both ${prev.split("-")[0]} and ${key.split("-")[0]}`,
      });
    }
    seen.set(pid, key);
    const status = c.eligibilityStatus ?? "normal";
    const rating = evaluateRatingForStage({
      ntrp: c.ntrp,
      ratingType: c.ratingType,
      eligibilityStatus: status,
      teamLevel,
      stage: matchStage,
      rules: championshipRules,
    });
    if (!rating.eligible) {
      issues.push({
        level: "error",
        slot: key,
        message:
          status === "normal"
            ? `${c.name} (${formatNtrp(c.ntrp, c.ratingType)}) isn't eligible for a ${teamLevel.toFixed(1)} team`
            : `${c.name}: ${rating.reason}`,
      });
    } else if (rating.note) {
      issues.push({ level: "warning", slot: key, message: `${c.name}: ${rating.note}` });
    }
    if (matchStage !== "local" && c.stageRequired != null && (c.stageQualifying ?? 0) < c.stageRequired) {
      issues.push({
        level: "error",
        slot: key,
        message: `${c.name} has ${c.stageQualifying ?? 0} of ${c.stageRequired} qualifying matches needed for ${STAGE_LABEL[matchStage]}`,
      });
    }
    if (c.answer === "no") {
      // Availability is a hard constraint: a lineup can't be published with
      // someone who said no. If they can play after all, change their answer.
      issues.push({
        level: "error",
        slot: key,
        message: `${c.name} said they can't play. Replace them, or change their answer if they can play after all.`,
      });
    } else if (c.answer === null) {
      issues.push({ level: "warning", slot: key, message: `${c.name} hasn't answered yet` });
    }
    if (c.ustaExpires && c.ustaExpires < matchDate) {
      issues.push({
        level: "error",
        slot: key,
        message: `${c.name}'s USTA membership expires ${c.ustaExpires}, before this match`,
      });
    }
    if (!c.onTennisLink) {
      issues.push({
        level: "error",
        slot: key,
        message: `${c.name} isn't on the TennisLink roster yet`,
      });
    }
  }

  // Doubles lines need both partners or neither.
  for (const line of format.lines.filter((l) => l.type === "doubles")) {
    const a = slots[`${line.key}-1`];
    const b = slots[`${line.key}-2`];
    if (!!a !== !!b) {
      issues.push({ level: "warning", slot: `${line.key}-1`, message: `${line.key} needs a partner` });
    }
  }

  const filledLines = format.lines.filter((l) =>
    Array.from({ length: playersPerLine(l) }, (_, i) => slots[`${l.key}-${i + 1}`]).every(Boolean),
  );
  if (filledLines.length < format.minPositions) {
    issues.push({
      level: "warning",
      message: `Only ${filledLines.length} of ${format.lines.length} lines are full. A match needs at least ${format.minPositions} positions to count.`,
    });
  }
  return issues;
}

/** Which lines have open positions. A line with any open position is a default unless someone fills it. */
export function lineupOpenings(format: Format, slots: Slots) {
  const open = format.lines
    .map((l) => ({
      line: l.key,
      open: Array.from({ length: playersPerLine(l) }, (_, i) => `${l.key}-${i + 1}`).filter((k) => !slots[k]).length,
      of: playersPerLine(l),
    }))
    .filter((l) => l.open);
  const full = format.lines.length - open.length;
  return {
    /** Lines with an open position, top to bottom. */
    open,
    full,
    players: slotKeys(format).filter((k) => slots[k]).length,
    /** Too few full lines for the match to count under this format. */
    belowMinimum: full < format.minPositions,
  };
}

/** Someone who said they can't play has no use for a lineup they aren't in. */
export const wantsLineupNews = (c: Pick<Candidate, "answer">) => c.answer !== "no";

/**
 * Who hears about a publish, given who holds which line now and whether they
 * were told: players whose line is new or changed and anyone taken off,
 * whatever they answered. The first publish also tells players sitting out,
 * except the ones who said No.
 */
export function publishAudience(input: {
  firstPublish: boolean;
  /** The saved lineup's slots, whether each player was told about theirs, and whether they gave it up since. */
  saved: { key: string; personId: string; told: boolean; gaveUp?: boolean }[];
  slots: Slots;
  roster: Pick<Candidate, "personId" | "answer">[];
}) {
  const { firstPublish, saved, slots, roster } = input;
  const now = new Map(Object.entries(slots).flatMap(([key, id]) => (id ? [[id, key] as const] : [])));
  const sittingOut = firstPublish ? roster.filter((c) => !now.has(c.personId)) : [];
  const settled = new Set(saved.filter((s) => s.told && !s.gaveUp && now.get(s.personId) === s.key).map((s) => s.personId));
  return {
    assignment: [...now.keys()].filter((id) => !settled.has(id)),
    removal: saved.filter((s) => s.told && !now.has(s.personId)).map((s) => s.personId),
    info: sittingOut.filter(wantsLineupNews).map((c) => c.personId),
    /** Sitting out and not told, because they said No. */
    leftOut: sittingOut.filter((c) => !wantsLineupNews(c)).map((c) => c.personId),
  };
}

const answerRank: Record<string, number> = { yes: 0, maybe: 1 };

/**
 * Fill lines from available players: eligible "yes" players first, then
 * "maybe"; fewest matches played first (fair rotation), then higher rating.
 * Singles go to players who prefer singles, then "either". If there aren't
 * enough players, lines are filled top-down so defaults come off the bottom.
 */
export type Strategy = "rotation" | "strongest";

export function suggestLineup(opts: {
  format: Format;
  teamLevel: number;
  matchDate: string;
  matchStage?: MatchStage;
  championshipRules?: ChampionshipRules;
  candidates: Candidate[];
  /**
   * rotation (default): fewest matches played first, for fair playing time.
   * strongest: highest rated first, ignoring how much people have played.
   */
  strategy?: Strategy;
}): Slots {
  const { format, teamLevel, matchDate, matchStage, championshipRules } = opts;
  const pool = opts.candidates
    .filter(
      (c) =>
        (c.answer === "yes" || c.answer === "maybe") &&
        isCandidateEligible(c, { teamLevel, matchDate, matchStage, championshipRules }),
    )
    .sort((a, b) =>
      opts.strategy === "strongest"
        ? answerRank[a.answer!] - answerRank[b.answer!] ||
          (b.ntrp ?? 0) - (a.ntrp ?? 0) ||
          a.matchesPlayed - b.matchesPlayed ||
          a.name.localeCompare(b.name)
        : answerRank[a.answer!] - answerRank[b.answer!] ||
          a.matchesPlayed - b.matchesPlayed ||
          (b.ntrp ?? 0) - (a.ntrp ?? 0) ||
          a.name.localeCompare(b.name),
    );

  const plan = playableLines(format, pool.length);
  const playing = pool.slice(0, plan.played.reduce((n, k) => {
    const l = format.lines.find((x) => x.key === k)!;
    return n + playersPerLine(l);
  }, 0));

  const singlesLines = format.lines.filter((l) => l.type === "singles" && plan.played.includes(l.key));
  const doublesLines = format.lines.filter((l) => l.type === "doubles" && plan.played.includes(l.key));

  const prefOrder = { singles: 0, either: 1, doubles: 2 } as const;
  const bySinglesPref = [...playing].sort(
    (a, b) => prefOrder[a.prefers] - prefOrder[b.prefers] || (b.ntrp ?? 0) - (a.ntrp ?? 0),
  );
  const singlesPlayers = bySinglesPref.slice(0, singlesLines.length)
    // Stronger player at S1.
    .sort((a, b) => (b.ntrp ?? 0) - (a.ntrp ?? 0));
  const rest = playing
    .filter((p) => !singlesPlayers.includes(p))
    .sort((a, b) => (b.ntrp ?? 0) - (a.ntrp ?? 0));

  const slots: Slots = {};
  singlesLines.forEach((l, i) => (slots[`${l.key}-1`] = singlesPlayers[i]?.personId));
  doublesLines.forEach((l, i) => {
    slots[`${l.key}-1`] = rest[i * 2]?.personId;
    slots[`${l.key}-2`] = rest[i * 2 + 1]?.personId;
  });
  return slots;
}

/**
 * Ready-to-copy lineup for the TennisLink score sheet (NCT 3.3) plus the
 * desk list for the home club (NCT 2.6.4).
 */
export function scoreSheetText(opts: {
  teamName: string;
  opponent: string;
  when: string;
  venue: string | null;
  format: Format;
  candidates: Candidate[];
  slots: Slots;
  matchFee?: number;
}) {
  const byId = new Map(opts.candidates.map((c) => [c.personId, c]));
  const name = (pid?: string) => (pid ? byId.get(pid)?.name ?? "?" : "(default)");
  const lines = opts.format.lines.map((l) =>
    l.type === "singles"
      ? `${l.key}: ${name(opts.slots[`${l.key}-1`])}`
      : opts.slots[`${l.key}-1`] || opts.slots[`${l.key}-2`]
        ? `${l.key}: ${name(opts.slots[`${l.key}-1`])} / ${name(opts.slots[`${l.key}-2`])}`
        : `${l.key}: (default)`,
  );
  const playing = slotKeys(opts.format)
    .map((k) => opts.slots[k])
    .filter((x): x is string => !!x)
    .map((pid) => byId.get(pid)?.name ?? "?")
    .sort();
  const fee = opts.matchFee ? ` · match fee $${opts.matchFee} each` : "";
  return [
    `${opts.teamName} vs ${opts.opponent}`,
    `${opts.when}${opts.venue ? ` @ ${opts.venue}` : ""}`,
    "",
    ...lines,
    "",
    `Desk list (${playing.length} players${fee}):`,
    ...playing.map((n) => `- ${n}`),
  ].join("\n");
}
