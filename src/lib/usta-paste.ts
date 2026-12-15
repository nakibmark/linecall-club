import { NTRP_LEVELS } from "./usta";
import {
  detectLocationFromLeague,
  lookupUstaDistrict,
  lookupUstaSection,
} from "./usta-directory";

export type ParsedUstaTeam = {
  /** Cleaned team name (e.g. "Mid-Court Crisis" or "ACES"). */
  name: string;
  /** Original team string from TennisLink (e.g. "FV:ACES:Moir/Ha"). */
  rawName: string;
  /** Facility prefix extracted from a colon-delimited TennisLink name, if any. */
  facilityCode: string | null;
  year: number | null;
  division: "men" | "women" | "mixed" | null;
  level: number | null;
  section: string | null;
  district: string | null;
  league: string | null;
  flight: string | null;
  homeVenue: string | null;
  captain: string | null;
  timezone: string | null;
  playoffMinMatches: number | null;
  /** Helpful notices when a pasted team uses a format not yet supported. */
  notes: string[];
};

const YEAR_LINE = /^(20\d{2})$/;
const CAPTAIN_LINE = /^(?:co-?)?captain\s*:\s*(.+)$/i;
const LABELED_LINE =
  /^(section|district|area|local\s*league|sub[\s-]*area|league(?:\s*name)?|sub[\s-]*flight|flight|team(?:\s*name)?|home\s*(?:facility|courts|club)|facility|club|(?:co-?)?captain|division|gender|ntrp|level|year|season)\s*(?::|\t)\s*(.+)$/i;
const LEAGUE_KEYWORDS =
  /\b(?:adult|mixed|combo|tri-?level|18\s*&\s*over|40\s*&\s*over|55\s*&\s*over|65\s*&\s*over|one\s*doubles)\b/i;
const NTRP_TOKEN = /\b(10\.0|[2-9]\.[05])\+?(?=\s|$|\/)/;
const SUPPORTED_LEVELS: ReadonlySet<number> = new Set(NTRP_LEVELS);

function looksLikeLeagueLine(line: string) {
  return /^20\d{2}\s+/.test(line) || LEAGUE_KEYWORDS.test(line) || /^(?:10\.0|[2-9]\.[05])\b/.test(line);
}

/**
 * TennisLink team names commonly look like "FV:ACES:Moir/Ha" or
 * "RFL:Mid-Court Crisis:Spencer" (facility code : team name : captain last name).
 */
export function cleanTennisLinkTeamName(
  raw: string,
  captain?: string | null,
): { name: string; facilityCode: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) return { name: "", facilityCode: null };
  const parts = trimmed.split(":").map((p) => p.trim());
  if (parts.length === 3 && parts[1]) {
    const [prefix, middle, suffix] = parts;
    const isShortCode = /^[A-Z0-9][A-Z0-9 .&-]{0,7}$/.test(prefix);
    const captainLast = captain?.trim().split(/\s+/).at(-1)?.toLowerCase();
    const matchesCaptain = !!captainLast && suffix.toLowerCase().includes(captainLast);
    if (isShortCode || matchesCaptain) {
      return { name: middle, facilityCode: prefix || null };
    }
  }
  if (parts.length === 2 && parts[1] && /^[A-Z0-9]{2,6}$/.test(parts[0])) {
    return { name: parts[1], facilityCode: parts[0] };
  }
  return { name: trimmed, facilityCode: null };
}

function splitLeagueAndFlight(line: string): {
  league: string | null;
  flight: string | null;
  level: number | null;
} {
  const clean = line.trim().replace(/\s+/g, " ");
  if (!clean) return { league: null, flight: null, level: null };
  const m = clean.match(NTRP_TOKEN);
  if (!m || m.index == null) {
    return { league: clean, flight: null, level: null };
  }
  const level = Number(m[1]);
  if (m.index === 0) {
    return { league: null, flight: clean, level };
  }
  const league = clean
    .slice(0, m.index)
    .replace(/[\s\-–—|/]+$/, "")
    .trim();
  const flight = clean.slice(m.index).trim();
  return { league: league || null, flight: flight || null, level };
}

function detectDivision(text: string): "men" | "women" | "mixed" | null {
  if (/\bmixed\b/i.test(text)) return "mixed";
  if (/\bwomen(?:'?s)?\b|\bfemale\b|\bladies\b/i.test(text)) return "women";
  if (/\bmen(?:'?s)?\b|\bmale\b/i.test(text)) return "men";
  return null;
}

function unsupportedNotes(leagueAndFlight: string, division: ParsedUstaTeam["division"], level: number | null) {
  const notes: string[] = [];
  if (division === "mixed") {
    notes.push("Mixed doubles isn't supported yet — Line Call Club currently uses 18 & Over men's/women's (2S + 3D).");
  } else {
    const otherFormat = leagueAndFlight.match(/\b(40\s*&\s*over|55\s*&\s*over|65\s*&\s*over|combo|tri-?level)\b/i);
    if (otherFormat) {
      notes.push(`${otherFormat[1]} isn't a separate format yet — Line Call Club currently uses 18 & Over (2S + 3D).`);
    }
  }
  if (level != null && !SUPPORTED_LEVELS.has(level)) {
    notes.push(`NTRP ${level.toFixed(1)} isn't in the 2.5–5.0 list — pick an NTRP level below.`);
  }
  return notes;
}

function finalizeTeam(fields: {
  rawName: string;
  year: number | null;
  section: string | null;
  district: string | null;
  league: string | null;
  flight: string | null;
  homeVenue: string | null;
  captain: string | null;
  division: ParsedUstaTeam["division"];
  level: number | null;
}): ParsedUstaTeam {
  const { name, facilityCode } = cleanTennisLinkTeamName(fields.rawName, fields.captain);
  const combined = [fields.league, fields.flight].filter(Boolean).join(" ");

  let year = fields.year;
  if (year == null && fields.league) {
    const ym = fields.league.match(/^(20\d{2})\b/);
    if (ym) year = Number(ym[1]);
  }

  let level = fields.level;
  if (level == null && combined) {
    const lm = combined.match(NTRP_TOKEN);
    if (lm) level = Number(lm[1]);
  }

  const division = fields.division ?? detectDivision(combined);

  let section = fields.section;
  let district = fields.district;
  let timezone: string | null = null;
  let playoffMinMatches: number | null = null;

  if (district) {
    const d = lookupUstaDistrict(district);
    if (d) {
      district = d.name;
      section ??= d.section;
      timezone = d.timezone;
      if (d.playoffMinMatches != null) playoffMinMatches = d.playoffMinMatches;
    }
  }
  if (section) {
    const s = lookupUstaSection(section);
    if (s) {
      section = s.name;
      timezone ??= s.timezone;
    }
  }
  if ((!section || !district || !timezone) && combined) {
    const loc = detectLocationFromLeague(combined);
    if (loc) {
      section ??= loc.section;
      district ??= loc.district;
      timezone ??= loc.timezone;
      if (playoffMinMatches == null && loc.playoffMinMatches != null) {
        playoffMinMatches = loc.playoffMinMatches;
      }
    }
  }

  return {
    name,
    rawName: fields.rawName.trim(),
    facilityCode,
    year,
    division,
    level,
    section,
    district,
    league: fields.league,
    flight: fields.flight,
    homeVenue: fields.homeVenue,
    captain: fields.captain,
    timezone,
    playoffMinMatches,
    notes: unsupportedNotes(combined, division, level),
  };
}

function isKeyValueBlock(lines: string[]) {
  let nonCaptainLabels = 0;
  for (const line of lines) {
    const m = line.match(LABELED_LINE);
    if (m && !/^(?:co-?)?captain$/i.test(m[1])) nonCaptainLabels += 1;
  }
  return nonCaptainLabels >= 1 && (nonCaptainLabels >= 2 || lines.length <= 3);
}

function parseKeyValueBlock(lines: string[]): ParsedUstaTeam | null {
  let rawName = "";
  let year: number | null = null;
  let section: string | null = null;
  let district: string | null = null;
  let league: string | null = null;
  let flight: string | null = null;
  let homeVenue: string | null = null;
  let captain: string | null = null;
  let division: ParsedUstaTeam["division"] = null;
  let level: number | null = null;

  for (const line of lines) {
    const m = line.match(LABELED_LINE);
    if (!m) continue;
    const key = m[1].toLowerCase().replace(/[\s-]+/g, " ");
    const val = m[2].trim();
    if (!val) continue;
    if (key === "section") section = val;
    else if (key === "district" || key === "area" || key === "local league" || key === "sub area") district = val;
    else if (key === "league" || key === "league name") league = val;
    else if (key === "flight" || key === "sub flight") flight = val;
    else if (key === "team" || key === "team name") rawName = val;
    else if (key === "home facility" || key === "home courts" || key === "home club" || key === "facility" || key === "club") {
      homeVenue = val;
    } else if (key === "captain") captain = val;
    else if (key === "co captain") captain ??= val;
    else if (key === "division" || key === "gender") division = detectDivision(val);
    else if (key === "ntrp" || key === "level") {
      const lm = val.match(NTRP_TOKEN);
      if (lm) level = Number(lm[1]);
    } else if (key === "year" || key === "season") {
      const ym = val.match(/20\d{2}/);
      if (ym) year = Number(ym[0]);
    }
  }

  if (league && !flight) {
    const split = splitLeagueAndFlight(league);
    if (split.flight) {
      league = split.league;
      flight = split.flight;
      level ??= split.level;
    }
  }

  if (!rawName && !league && !flight && !section && !district) return null;
  return finalizeTeam({ rawName, year, section, district, league, flight, homeVenue, captain, division, level });
}

function splitCardBlocks(lines: string[]): string[][] {
  const blocks: string[][] = [];
  let current: string[] = [];
  let sawCaptain = false;

  for (const line of lines) {
    const isYear = YEAR_LINE.test(line);
    const isCaptain = CAPTAIN_LINE.test(line);

    if (current.length > 0 && ((isYear && current.length >= 2) || (sawCaptain && !isCaptain))) {
      blocks.push(current);
      current = [];
      sawCaptain = false;
    }

    current.push(line);
    if (isCaptain) sawCaptain = true;
  }

  if (current.length > 0) blocks.push(current);
  return blocks;
}

function parseCardBlock(lines: string[]): ParsedUstaTeam | null {
  let year: number | null = null;
  let captain: string | null = null;
  const rest: string[] = [];

  for (const line of lines) {
    const ym = line.match(YEAR_LINE);
    if (ym && year == null) {
      year = Number(ym[1]);
      continue;
    }
    const cm = line.match(CAPTAIN_LINE);
    if (cm) {
      if (!captain || !/^co-/i.test(line)) captain = cm[1].trim();
      continue;
    }
    rest.push(line);
  }

  let rawName = "";
  let league: string | null = null;
  let flight: string | null = null;
  let level: number | null = null;

  if (rest.length === 1) {
    if (looksLikeLeagueLine(rest[0])) {
      ({ league, flight, level } = splitLeagueAndFlight(rest[0]));
    } else if (year != null || captain != null || rest[0].includes(":")) {
      rawName = rest[0];
    } else {
      return null;
    }
  } else if (rest.length === 2) {
    if (looksLikeLeagueLine(rest[1]) || !looksLikeLeagueLine(rest[0])) {
      rawName = rest[0];
      ({ league, flight, level } = splitLeagueAndFlight(rest[1]));
    } else {
      ({ league, flight, level } = splitLeagueAndFlight(rest[0]));
      rawName = rest[1];
    }
  } else if (rest.length >= 3) {
    rawName = rest[0];
    if (/^(?:10\.0|[2-9]\.[05])\b/.test(rest[2])) {
      league = rest[1];
      flight = rest[2];
      const lm = rest[2].match(NTRP_TOKEN);
      if (lm) level = Number(lm[1]);
    } else {
      ({ league, flight, level } = splitLeagueAndFlight(rest[1]));
    }
  } else {
    return null;
  }

  // Require at least one TennisLink signal so arbitrary pasted text isn't misread.
  const hasSignal =
    year != null ||
    captain != null ||
    league != null ||
    flight != null ||
    rawName.includes(":");
  if (!hasSignal) return null;

  return finalizeTeam({
    rawName,
    year,
    section: null,
    district: null,
    league,
    flight,
    homeVenue: null,
    captain,
    division: null,
    level,
  });
}

/**
 * Parse one or more USTA teams pasted from TennisLink ("My Teams" cards or
 * labeled Team Summary / Captain's Report lines).
 */
export function parseUstaTeams(raw: string): ParsedUstaTeam[] {
  const normalized = raw.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return [];

  const chunks = normalized.split(/\n\s*\n+/);
  const results: ParsedUstaTeam[] = [];

  for (const chunk of chunks) {
    const lines = chunk
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (!lines.length) continue;

    if (isKeyValueBlock(lines)) {
      const team = parseKeyValueBlock(lines);
      if (team) results.push(team);
      continue;
    }

    for (const block of splitCardBlocks(lines)) {
      const team = isKeyValueBlock(block) ? parseKeyValueBlock(block) : parseCardBlock(block);
      if (team) results.push(team);
    }
  }

  return results;
}
