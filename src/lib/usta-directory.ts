/**
 * Static directory of USTA sections, common local leagues/districts, and their
 * default IANA time zones. Used for form autocomplete and inferring section +
 * time zone from pasted TennisLink text.
 */

import type { ChampionshipRules } from "./championship-rules";

export const TIMEZONE_OPTIONS = [
  { value: "America/New_York", label: "Eastern" },
  { value: "America/Chicago", label: "Central" },
  { value: "America/Denver", label: "Mountain" },
  { value: "America/Phoenix", label: "Arizona" },
  { value: "America/Los_Angeles", label: "Pacific" },
  { value: "America/Anchorage", label: "Alaska" },
  { value: "Pacific/Honolulu", label: "Hawaii" },
  { value: "America/Puerto_Rico", label: "Atlantic (Puerto Rico)" },
] as const;

export type UstaSectionEntry = {
  /** Canonical TennisLink label, e.g. "USTA/New England". */
  name: string;
  /** Default IANA timezone for this section. */
  timezone: string;
  /** Short name without the "USTA/" prefix, e.g. "New England". */
  shortName: string;
  /**
   * Unambiguous abbreviations used in league titles. Single-word directional
   * names (Eastern, Southern, Northern) are only matched when paired with "USTA".
   */
  codes: readonly string[];
  /** Whether shortName is a single directional word that requires "USTA" nearby. */
  directionalOnly?: boolean;
  /** Optional section-wide championship eligibility rule preset. */
  championshipRules?: Partial<ChampionshipRules>;
};

export const USTA_SECTIONS: readonly UstaSectionEntry[] = [
  { name: "USTA/Caribbean", shortName: "Caribbean", timezone: "America/Puerto_Rico", codes: [] },
  { name: "USTA/Eastern", shortName: "Eastern", timezone: "America/New_York", codes: [], directionalOnly: true },
  { name: "USTA/Florida", shortName: "Florida", timezone: "America/New_York", codes: [] },
  { name: "USTA/Hawaii Pacific", shortName: "Hawaii Pacific", timezone: "Pacific/Honolulu", codes: ["HPS"] },
  { name: "USTA/Intermountain", shortName: "Intermountain", timezone: "America/Denver", codes: [] },
  { name: "USTA/Mid-Atlantic", shortName: "Mid-Atlantic", timezone: "America/New_York", codes: ["MAS"] },
  { name: "USTA/Middle States", shortName: "Middle States", timezone: "America/New_York", codes: [] },
  { name: "USTA/Midwest", shortName: "Midwest", timezone: "America/Chicago", codes: [] },
  { name: "USTA/Missouri Valley", shortName: "Missouri Valley", timezone: "America/Chicago", codes: [] },
  {
    name: "USTA/New England",
    shortName: "New England",
    timezone: "America/New_York",
    codes: ["USTA-NE"],
    championshipRules: {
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
    },
  },
  { name: "USTA/Northern", shortName: "Northern", timezone: "America/Chicago", codes: [], directionalOnly: true },
  { name: "USTA/Northern California", shortName: "Northern California", timezone: "America/Los_Angeles", codes: ["NORCAL"] },
  { name: "USTA/Pacific Northwest", shortName: "Pacific Northwest", timezone: "America/Los_Angeles", codes: ["PNW"] },
  { name: "USTA/Southern", shortName: "Southern", timezone: "America/New_York", codes: [], directionalOnly: true },
  { name: "USTA/Southern California", shortName: "Southern California", timezone: "America/Los_Angeles", codes: ["SOCAL", "SCTA"] },
  { name: "USTA/Southwest", shortName: "Southwest", timezone: "America/Phoenix", codes: [] },
  { name: "USTA/Texas", shortName: "Texas", timezone: "America/Chicago", codes: [] },
];

export type UstaDistrictEntry = {
  /** Local league or district name, e.g. "Northern Connecticut". */
  name: string;
  /** Canonical USTA section name. */
  section: string;
  /** Default IANA timezone. */
  timezone: string;
  /** Unambiguous codes that appear in TennisLink league titles (e.g. "NCT"). */
  codes: readonly string[];
  /** Optional local rule default for matches needed for playoffs. */
  playoffMinMatches?: number;
  /** Optional district-specific championship eligibility rule preset. */
  championshipRules?: Partial<ChampionshipRules>;
};

export const USTA_DISTRICTS: readonly UstaDistrictEntry[] = [
  // USTA/New England
  { name: "Northern Connecticut", section: "USTA/New England", timezone: "America/New_York", codes: ["NCT"], playoffMinMatches: 2 },
  { name: "Southern Connecticut", section: "USTA/New England", timezone: "America/New_York", codes: ["SCT"] },
  { name: "Eastern Massachusetts", section: "USTA/New England", timezone: "America/New_York", codes: ["EMA"] },
  { name: "Western Massachusetts", section: "USTA/New England", timezone: "America/New_York", codes: ["WMA"] },
  { name: "Rhode Island", section: "USTA/New England", timezone: "America/New_York", codes: [] },
  { name: "New Hampshire", section: "USTA/New England", timezone: "America/New_York", codes: [] },
  { name: "Maine", section: "USTA/New England", timezone: "America/New_York", codes: [] },
  { name: "Vermont", section: "USTA/New England", timezone: "America/New_York", codes: [] },

  // USTA/Eastern
  { name: "Metro New York", section: "USTA/Eastern", timezone: "America/New_York", codes: [] },
  { name: "Long Island", section: "USTA/Eastern", timezone: "America/New_York", codes: [] },
  { name: "New Jersey", section: "USTA/Eastern", timezone: "America/New_York", codes: [] },
  { name: "Southern New York", section: "USTA/Eastern", timezone: "America/New_York", codes: [] },
  { name: "Northern New York", section: "USTA/Eastern", timezone: "America/New_York", codes: [] },
  { name: "Western New York", section: "USTA/Eastern", timezone: "America/New_York", codes: [] },

  // USTA/Middle States
  { name: "Philadelphia Area", section: "USTA/Middle States", timezone: "America/New_York", codes: ["PATD"] },
  { name: "Central Pennsylvania", section: "USTA/Middle States", timezone: "America/New_York", codes: ["CPD"] },
  { name: "Eastern Pennsylvania", section: "USTA/Middle States", timezone: "America/New_York", codes: ["EPD"] },
  { name: "Allegheny Mountain", section: "USTA/Middle States", timezone: "America/New_York", codes: ["AMD"] },
  { name: "Delaware", section: "USTA/Middle States", timezone: "America/New_York", codes: [] },

  // USTA/Mid-Atlantic
  { name: "Northern Virginia", section: "USTA/Mid-Atlantic", timezone: "America/New_York", codes: ["NOVA"] },
  { name: "Maryland", section: "USTA/Mid-Atlantic", timezone: "America/New_York", codes: [] },
  { name: "Virginia", section: "USTA/Mid-Atlantic", timezone: "America/New_York", codes: [] },
  { name: "Washington DC", section: "USTA/Mid-Atlantic", timezone: "America/New_York", codes: [] },

  // USTA/Southern
  { name: "Atlanta", section: "USTA/Southern", timezone: "America/New_York", codes: [] },
  { name: "Georgia", section: "USTA/Southern", timezone: "America/New_York", codes: [] },
  { name: "North Carolina", section: "USTA/Southern", timezone: "America/New_York", codes: [] },
  { name: "South Carolina", section: "USTA/Southern", timezone: "America/New_York", codes: [] },
  { name: "Kentucky", section: "USTA/Southern", timezone: "America/New_York", codes: [] },
  { name: "Tennessee", section: "USTA/Southern", timezone: "America/Chicago", codes: [] },
  { name: "Alabama", section: "USTA/Southern", timezone: "America/Chicago", codes: [] },
  { name: "Louisiana", section: "USTA/Southern", timezone: "America/Chicago", codes: [] },
  { name: "Mississippi", section: "USTA/Southern", timezone: "America/Chicago", codes: [] },
  { name: "Arkansas", section: "USTA/Southern", timezone: "America/Chicago", codes: [] },

  // USTA/Florida
  { name: "Miami-Dade", section: "USTA/Florida", timezone: "America/New_York", codes: [] },
  { name: "Broward", section: "USTA/Florida", timezone: "America/New_York", codes: [] },
  { name: "Palm Beach", section: "USTA/Florida", timezone: "America/New_York", codes: [] },
  { name: "Central Florida", section: "USTA/Florida", timezone: "America/New_York", codes: [] },
  { name: "Tampa Bay", section: "USTA/Florida", timezone: "America/New_York", codes: [] },
  { name: "Northeast Florida", section: "USTA/Florida", timezone: "America/New_York", codes: [] },
  { name: "Southwest Florida", section: "USTA/Florida", timezone: "America/New_York", codes: [] },

  // USTA/Midwest
  { name: "Chicago", section: "USTA/Midwest", timezone: "America/Chicago", codes: [] },
  { name: "Northern Illinois", section: "USTA/Midwest", timezone: "America/Chicago", codes: [] },
  { name: "Wisconsin", section: "USTA/Midwest", timezone: "America/Chicago", codes: [] },
  { name: "Central Indiana", section: "USTA/Midwest", timezone: "America/New_York", codes: [] },
  { name: "Northeast Ohio", section: "USTA/Midwest", timezone: "America/New_York", codes: [] },
  { name: "Greater Cincinnati", section: "USTA/Midwest", timezone: "America/New_York", codes: [] },
  { name: "Southeastern Michigan", section: "USTA/Midwest", timezone: "America/New_York", codes: [] },

  // USTA/Northern
  { name: "Minnesota", section: "USTA/Northern", timezone: "America/Chicago", codes: [] },
  { name: "North Dakota", section: "USTA/Northern", timezone: "America/Chicago", codes: [] },
  { name: "South Dakota", section: "USTA/Northern", timezone: "America/Chicago", codes: [] },

  // USTA/Missouri Valley
  { name: "Heart of America", section: "USTA/Missouri Valley", timezone: "America/Chicago", codes: [] },
  { name: "St. Louis", section: "USTA/Missouri Valley", timezone: "America/Chicago", codes: [] },
  { name: "Kansas", section: "USTA/Missouri Valley", timezone: "America/Chicago", codes: [] },
  { name: "Nebraska", section: "USTA/Missouri Valley", timezone: "America/Chicago", codes: [] },
  { name: "Iowa", section: "USTA/Missouri Valley", timezone: "America/Chicago", codes: [] },
  { name: "Oklahoma", section: "USTA/Missouri Valley", timezone: "America/Chicago", codes: [] },

  // USTA/Texas
  { name: "Dallas", section: "USTA/Texas", timezone: "America/Chicago", codes: ["DTA"] },
  { name: "Houston", section: "USTA/Texas", timezone: "America/Chicago", codes: ["HTA"] },
  { name: "Austin", section: "USTA/Texas", timezone: "America/Chicago", codes: ["CATA"] },
  { name: "San Antonio", section: "USTA/Texas", timezone: "America/Chicago", codes: ["SATA"] },
  { name: "Fort Worth", section: "USTA/Texas", timezone: "America/Chicago", codes: [] },

  // USTA/Intermountain
  { name: "Colorado", section: "USTA/Intermountain", timezone: "America/Denver", codes: [] },
  { name: "Utah", section: "USTA/Intermountain", timezone: "America/Denver", codes: [] },
  { name: "Idaho", section: "USTA/Intermountain", timezone: "America/Denver", codes: [] },
  { name: "Montana", section: "USTA/Intermountain", timezone: "America/Denver", codes: [] },
  { name: "Wyoming", section: "USTA/Intermountain", timezone: "America/Denver", codes: [] },
  { name: "Nevada", section: "USTA/Intermountain", timezone: "America/Los_Angeles", codes: [] },

  // USTA/Southwest
  { name: "Central Arizona", section: "USTA/Southwest", timezone: "America/Phoenix", codes: [] },
  { name: "Southern Arizona", section: "USTA/Southwest", timezone: "America/Phoenix", codes: [] },
  { name: "New Mexico", section: "USTA/Southwest", timezone: "America/Denver", codes: [] },
  { name: "El Paso", section: "USTA/Southwest", timezone: "America/Denver", codes: [] },

  // USTA/Northern California
  { name: "Northern California", section: "USTA/Northern California", timezone: "America/Los_Angeles", codes: ["NORCAL"] },

  // USTA/Southern California
  { name: "Los Angeles", section: "USTA/Southern California", timezone: "America/Los_Angeles", codes: [] },
  { name: "Orange County", section: "USTA/Southern California", timezone: "America/Los_Angeles", codes: [] },
  { name: "San Diego", section: "USTA/Southern California", timezone: "America/Los_Angeles", codes: [] },

  // USTA/Pacific Northwest
  { name: "Western Washington", section: "USTA/Pacific Northwest", timezone: "America/Los_Angeles", codes: [] },
  { name: "Eastern Washington", section: "USTA/Pacific Northwest", timezone: "America/Los_Angeles", codes: [] },
  { name: "Oregon", section: "USTA/Pacific Northwest", timezone: "America/Los_Angeles", codes: [] },
  { name: "Alaska", section: "USTA/Pacific Northwest", timezone: "America/Anchorage", codes: [] },

  // USTA/Hawaii Pacific
  { name: "Oahu", section: "USTA/Hawaii Pacific", timezone: "Pacific/Honolulu", codes: [] },
  { name: "Maui", section: "USTA/Hawaii Pacific", timezone: "Pacific/Honolulu", codes: [] },
  { name: "Hawaii Island", section: "USTA/Hawaii Pacific", timezone: "Pacific/Honolulu", codes: [] },
  { name: "Kauai", section: "USTA/Hawaii Pacific", timezone: "Pacific/Honolulu", codes: [] },

  // USTA/Caribbean
  { name: "Puerto Rico", section: "USTA/Caribbean", timezone: "America/Puerto_Rico", codes: [] },
];

function norm(s: string) {
  return s.trim().toLowerCase().replace(/^usta[\s/-]+/, "").replace(/\s+/g, " ");
}

function escapeRegex(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasWholeWord(haystack: string, needle: string) {
  return new RegExp(`(?<![a-z0-9])${escapeRegex(needle)}(?![a-z0-9])`, "i").test(haystack);
}

/** Look up a USTA section by full name, short name, or code (e.g. "USTA/New England", "New England", "NorCal"). */
export function lookupUstaSection(input: string): UstaSectionEntry | null {
  const q = norm(input);
  if (!q) return null;
  for (const s of USTA_SECTIONS) {
    if (s.shortName.toLowerCase() === q || s.name.toLowerCase() === input.trim().toLowerCase()) return s;
    if (s.codes.some((c) => c.toLowerCase() === q)) return s;
  }
  return null;
}

/** Look up a USTA district/local league by name or code (e.g. "Northern Connecticut", "NCT"). */
export function lookupUstaDistrict(input: string): UstaDistrictEntry | null {
  const q = input.trim().toLowerCase().replace(/\s+/g, " ");
  if (!q) return null;
  for (const d of USTA_DISTRICTS) {
    if (d.name.toLowerCase() === q) return d;
    if (d.codes.some((c) => c.toLowerCase() === q)) return d;
  }
  return null;
}

export type LeagueLocation = {
  section: string;
  district: string | null;
  timezone: string;
  playoffMinMatches?: number;
};

// Pre-sorted longest name first so "Northern Connecticut" beats "Northern",
// and "Northern California" beats "Northern".
const DISTRICTS_BY_LENGTH = [...USTA_DISTRICTS].sort((a, b) => b.name.length - a.name.length);
const SECTIONS_BY_LENGTH = [...USTA_SECTIONS].sort((a, b) => b.shortName.length - a.shortName.length);

/**
 * Infer USTA section, district, and timezone from a TennisLink league name
 * such as "2027 NCT Adult 18 & Over Men" or "2026 USTA NorCal Adult 18 & Over".
 */
export function detectLocationFromLeague(text: string): LeagueLocation | null {
  if (!text.trim()) return null;

  // 1. District codes (e.g. NCT, SCT, EMA, WMA, PATD, NOVA, NorCal).
  for (const d of USTA_DISTRICTS) {
    if (d.codes.some((code) => hasWholeWord(text, code))) {
      return {
        section: d.section,
        district: d.name,
        timezone: d.timezone,
        playoffMinMatches: d.playoffMinMatches,
      };
    }
  }

  // 2. Full district names (longest first).
  for (const d of DISTRICTS_BY_LENGTH) {
    if (hasWholeWord(text, d.name)) {
      return {
        section: d.section,
        district: d.name,
        timezone: d.timezone,
        playoffMinMatches: d.playoffMinMatches,
      };
    }
  }

  // 3. Section codes or names (directional-only names require a leading "USTA").
  for (const s of SECTIONS_BY_LENGTH) {
    if (s.codes.some((code) => hasWholeWord(text, code))) {
      return { section: s.name, district: null, timezone: s.timezone };
    }
    if (s.directionalOnly) {
      if (new RegExp(`\\busta[\\s/-]+${escapeRegex(s.shortName)}\\b`, "i").test(text)) {
        return { section: s.name, district: null, timezone: s.timezone };
      }
    } else if (hasWholeWord(text, s.shortName)) {
      return { section: s.name, district: null, timezone: s.timezone };
    }
  }

  return null;
}

/** Districts filtered to a recognized section (or all districts if section is blank/unknown). */
export function districtsForSection(sectionInput: string): readonly UstaDistrictEntry[] {
  const sec = lookupUstaSection(sectionInput);
  if (!sec) return USTA_DISTRICTS;
  return USTA_DISTRICTS.filter((d) => d.section === sec.name);
}
