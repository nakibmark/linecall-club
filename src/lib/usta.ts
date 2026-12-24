/**
 * USTA league formats and rules. First release: 18 & Over men's and women's,
 * two singles + three doubles. Other NCT divisions are listed so other local
 * captains can join without custom setup, but only the 2S+3D format is used
 * in the lineup builder for now.
 */

export type LineDef = { key: string; type: "singles" | "doubles" };

export type Format = {
  key: string;
  label: string;
  /** Lines in order, top (S1) to bottom. */
  lines: LineDef[];
  /** Minimum positions played for the match to count (NCT 3.12.2). */
  minPositions: number;
  /** Third set: full set for men, match tiebreak for women (NCT 3.9.1). */
};

export const FORMATS: Record<string, Format> = {
  "usta-18-2s3d": {
    key: "usta-18-2s3d",
    label: "18 & Over: 2 singles + 3 doubles",
    lines: [
      { key: "S1", type: "singles" },
      { key: "S2", type: "singles" },
      { key: "D1", type: "doubles" },
      { key: "D2", type: "doubles" },
      { key: "D3", type: "doubles" },
    ],
    minPositions: 3,
  },
};

export function getFormat(key: string): Format {
  return FORMATS[key] ?? FORMATS["usta-18-2s3d"];
}

export function playersPerLine(line: LineDef) {
  return line.type === "singles" ? 1 : 2;
}

export function totalSlots(format: Format) {
  return format.lines.reduce((n, l) => n + playersPerLine(l), 0);
}

export const NTRP_LEVELS = [2.5, 3.0, 3.5, 4.0, 4.5, 5.0] as const;

// An individual's rating can be outside the divisions the app currently offers.
export const PLAYER_NTRP_LEVELS = [1.5, 2.0, ...NTRP_LEVELS, 5.5, 6.0, 6.5, 7.0] as const;
export const NTRP_TYPES = ["C", "S", "A", "M", "T", "D"] as const;

/**
 * NCT 2.2: a player may play at their NTRP level or 0.5 above it.
 * So on a 3.0 team, 2.5 and 3.0 players are eligible.
 */
export function isRatingEligible(playerNtrp: number | null | undefined, teamLevel: number) {
  if (playerNtrp == null) return false;
  const diff = Math.round((teamLevel - playerNtrp) * 10);
  return diff === 0 || diff === 5;
}

export function formatNtrp(ntrp: number | null | undefined, ratingType?: string | null) {
  if (ntrp == null) return "unrated";
  return `${ntrp.toFixed(1)}${ratingType ?? ""}`;
}

/**
 * Positions default from the bottom up within singles and doubles
 * (NCT 5.1.3: S2 before S1; D3 before D2 before D1). Given how many players
 * are available, choose how many singles and doubles lines can be played,
 * maximizing positions played (each position is a point) and, on a tie,
 * players used.
 */
export function playableLines(format: Format, available: number) {
  const singles = format.lines.filter((l) => l.type === "singles");
  const doubles = format.lines.filter((l) => l.type === "doubles");
  let best = { s: 0, d: 0 };
  for (let s = 0; s <= singles.length; s++) {
    for (let d = 0; d <= doubles.length; d++) {
      if (s + 2 * d > available) continue;
      const better =
        s + d > best.s + best.d ||
        (s + d === best.s + best.d && s + 2 * d > best.s + 2 * best.d);
      if (better) best = { s, d };
    }
  }
  const played = [...singles.slice(0, best.s), ...doubles.slice(0, best.d)].map((l) => l.key);
  // Defaults are listed in the order they're conceded: bottom-up.
  const defaulted = [
    ...singles.slice(best.s).reverse(),
    ...doubles.slice(best.d).reverse(),
  ].map((l) => l.key);
  return {
    played,
    defaulted,
    positions: best.s + best.d,
    valid: best.s + best.d >= format.minPositions,
  };
}
