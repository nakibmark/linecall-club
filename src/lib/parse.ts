import { TZDate } from "@date-fns/tz";
import { z } from "zod";
import { NTRP_TYPES, PLAYER_NTRP_LEVELS } from "./usta";

export const playerRating = z.object({
  ntrp: z.literal(PLAYER_NTRP_LEVELS),
  ratingType: z.enum(NTRP_TYPES).nullable(),
});

export type Reply = "yes" | "no" | "maybe";

const WORDS: Record<string, Reply> = {
  y: "yes", yes: "yes", yep: "yes", yeah: "yes", in: "yes", ok: "yes", "👍": "yes", c: "yes", confirm: "yes",
  n: "no", no: "no", nope: "no", out: "no", "👎": "no",
  m: "maybe", maybe: "maybe", "if needed": "maybe", ifneeded: "maybe", "?": "maybe",
};

export type ParsedSms =
  | { kind: "answers"; answers: { index: number | null; reply: Reply }[] }
  | { kind: "stop" }
  | { kind: "start" }
  | { kind: "help" }
  | { kind: "unknown" };

/**
 * Parse an SMS reply. Accepts:
 *   "Y", "no", "maybe"            -> one answer for the only open question
 *   "1Y 2N 3M", "1 y, 2 n", "1y2n" -> numbered answers when several were asked
 *   "YNM"                          -> one letter per listed match, in order
 *   STOP / START / HELP keywords
 */
export function parseSmsReply(raw: string): ParsedSms {
  const text = raw.trim().toLowerCase().replace(/[.!]+$/g, "");
  if (/^(stop|stopall|unsubscribe|cancel|end|quit)$/.test(text)) return { kind: "stop" };
  if (/^(start|unstop|subscribe)$/.test(text)) return { kind: "start" };
  if (/^(help|info)$/.test(text)) return { kind: "help" };

  if (WORDS[text]) return { kind: "answers", answers: [{ index: null, reply: WORDS[text] }] };

  const NUM = /(\d+)\s*[-:=)]?\s*(yes|no|maybe|y|n|m)(?![a-z])/g;
  const numbered = [...text.matchAll(NUM)];
  if (numbered.length) {
    const leftover = text.replace(NUM, "").replace(/[\s,;]/g, "");
    if (!leftover) {
      return {
        kind: "answers",
        answers: numbered.map((m) => ({ index: Number(m[1]), reply: WORDS[m[2]] })),
      };
    }
  }

  if (/^[ynm]{2,}$/.test(text)) {
    return {
      kind: "answers",
      answers: [...text].map((ch, i) => ({ index: i + 1, reply: WORDS[ch] })),
    };
  }

  // "yes but I need to leave by 8" -> leading yes/no/maybe word
  const lead = text.match(/^(yes|no|maybe|y|n|m)\b/);
  if (lead) return { kind: "answers", answers: [{ index: null, reply: WORDS[lead[1]] }] };

  return { kind: "unknown" };
}

/** Normalize a US phone number to E.164, or null. */
export function normalizePhone(input: string): string | null {
  const digits = input.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  if (input.trim().startsWith("+") && digits.length >= 10 && digits.length <= 15) return `+${digits}`;
  return null;
}

export type RosterRow = {
  name: string;
  phone: string | null;
  email: string | null;
  ntrp: number | null;
  ratingType: string | null;
};

/**
 * Parse a pasted roster (e.g. copied from TeamReach or a spreadsheet).
 * One player per line; fields separated by commas, tabs or 2+ spaces, in any
 * order. Phone, email and NTRP (e.g. "3.0C") are recognized by shape; the
 * remaining text is the name.
 */
export function parseRoster(text: string): { rows: RosterRow[]; skipped: string[]; /** Skipped lines worth fixing: not headings. */ unread: string[] } {
  const rows: RosterRow[] = [];
  const skipped: string[] = [];
  const unread: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split(/\t|,|;|\s{2,}|\|/).map((p) => p.trim()).filter(Boolean);
    if (parts.every((p) => /^(name|full name|phone|cell|mobile|email|e-mail|rating|ntrp|level)$/i.test(p))) {
      skipped.push(line);
      continue;
    }
    let phone: string | null = null;
    let email: string | null = null;
    let ntrp: number | null = null;
    let ratingType: string | null = null;
    let invalidRating = false;
    const nameParts: string[] = [];
    for (const p of parts) {
      const rating = p.match(/^(?:ntrp\s*)?(\d(?:\.\d+)?)\s*([a-z])?$/i);
      if (!email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(p)) email = p.toLowerCase();
      else if (!phone && normalizePhone(p) && /\d{3}.*\d{4}/.test(p)) phone = normalizePhone(p);
      else if (rating) {
        const parsed = playerRating.safeParse({ ntrp: Number(rating[1]), ratingType: rating[2]?.toUpperCase() ?? null });
        if (ntrp != null || !parsed.success) {
          invalidRating = true;
          break;
        }
        ntrp = parsed.data.ntrp;
        ratingType = parsed.data.ratingType;
      } else if (/^(?:ntrp\b|unrated$|[+-]?\d+\.\d)/i.test(p)) {
        invalidRating = true;
        break;
      } else nameParts.push(p);
    }
    const name = nameParts.join(" ").replace(/\s+/g, " ").trim();
    if (invalidRating || !name || /^name$/i.test(name)) {
      skipped.push(line);
      if (invalidRating || !name) unread.push(line);
      continue;
    }
    rows.push({ name, phone, email, ntrp, ratingType });
  }
  return { rows, skipped, unread };
}

export type ScheduleRow = {
  startsAt: Date;
  opponent: string;
  homeAway: "home" | "away";
  venue: string | null;
};

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

/**
 * Parse a pasted schedule, one match per line, e.g.
 *   "1/9 6pm vs Glastonbury @ home"
 *   "Sat 1/16/2027 7:30 PM at Wethersfield (Wethersfield Tennis Club)"
 *   "Jan 23 8:00pm vs Bloomfield"
 * "vs X" = home unless the line says away / "@ venue"; "at X" or "@ X" = away.
 * Dates without a year take the next occurrence on or after `reference`,
 * allowing matches up to 30 days in the past.
 */
export function parseSchedule(
  text: string,
  opts: { timezone: string; reference: Date; homeVenue?: string | null },
): { rows: ScheduleRow[]; errors: string[]; /** The lines behind `errors`, as pasted, to fix and add again. */ rejected: string[] } {
  const rows: ScheduleRow[] = [];
  const errors: string[] = [];
  const rejected: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;
    let month: number, day: number, year: number | undefined;
    const numeric = line.match(/\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?\b/);
    const named = line.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?/i);
    if (numeric) {
      month = Number(numeric[1]);
      day = Number(numeric[2]);
      if (numeric[3]) year = Number(numeric[3].length === 2 ? `20${numeric[3]}` : numeric[3]);
      line = line.replace(numeric[0], " ");
    } else if (named) {
      month = MONTHS[named[1].toLowerCase()];
      day = Number(named[2]);
      if (named[3]) year = Number(named[3]);
      line = line.replace(named[0], " ");
    } else {
      errors.push(`No date found: "${rawLine.trim()}"`);
      rejected.push(rawLine.trim());
      continue;
    }

    const time = line.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)\b/i) ?? line.match(/\b(\d{1,2}):(\d{2})\b/);
    if (!time) {
      errors.push(`No time found: "${rawLine.trim()}"`);
      rejected.push(rawLine.trim());
      continue;
    }
    let hour = Number(time[1]);
    const minute = Number(time[2] ?? 0);
    const ampm = time[3]?.toLowerCase();
    if (minute > 59 || (ampm ? hour < 1 || hour > 12 : hour > 23)) {
      errors.push(`Invalid time: "${rawLine.trim()}"`);
      rejected.push(rawLine.trim());
      continue;
    }
    if (ampm?.startsWith("p") && hour < 12) hour += 12;
    if (ampm?.startsWith("a") && hour === 12) hour = 0;
    if (!ampm && hour < 8) hour += 12; // "7:30" for a league match means evening
    line = line.replace(time[0], " ");

    // Strip weekday names.
    line = line.replace(/\b(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)[a-z]*\.?,?/gi, " ");

    let homeAway: "home" | "away" = "home";
    let venue: string | null = null;
    let opponent = "";

    const paren = line.match(/\(([^)]+)\)/);
    if (paren) {
      venue = paren[1].trim();
      line = line.replace(paren[0], " ");
    }
    const atVenue = line.match(/@\s*(.+)$/);
    if (atVenue) {
      const v = atVenue[1].trim();
      line = line.replace(atVenue[0], " ");
      if (/^home$/i.test(v)) homeAway = "home";
      else if (/^away$/i.test(v)) homeAway = "away";
      else {
        venue = v;
        homeAway = "away";
      }
    }
    if (/\b(away)\b/i.test(line)) homeAway = "away";
    if (/\bhome\b/i.test(line)) homeAway = "home";
    line = line.replace(/\b(home|away)\b/gi, " ");

    const vs = line.match(/\b(?:vs\.?|v\.?|versus)\s+(.+)$/i);
    const at = line.match(/\bat\s+(.+)$/i);
    if (vs) opponent = vs[1];
    else if (at) {
      opponent = at[1];
      homeAway = "away";
    } else opponent = line;
    opponent = opponent.replace(/[-–—,]+\s*$/g, "").replace(/\s+/g, " ").trim();
    if (!opponent && venue && homeAway === "away") opponent = venue;
    if (!opponent) {
      errors.push(`No opponent found: "${rawLine.trim()}"`);
      rejected.push(rawLine.trim());
      continue;
    }

    if (homeAway === "home" && !venue) venue = opts.homeVenue ?? null;

    const ref = new TZDate(opts.reference, opts.timezone);
    let y = year ?? ref.getFullYear();
    let d = new TZDate(y, month - 1, day, hour, minute, opts.timezone);
    if (!year && d.getTime() < opts.reference.getTime() - 30 * 86400_000) {
      y += 1;
      d = new TZDate(y, month - 1, day, hour, minute, opts.timezone);
    }
    if (d.getMonth() !== month - 1 || d.getDate() !== day) {
      errors.push(`Invalid date: "${rawLine.trim()}"`);
      rejected.push(rawLine.trim());
      continue;
    }
    if (d.getHours() !== hour || d.getMinutes() !== minute) {
      errors.push(`That time doesn't exist in ${opts.timezone}: "${rawLine.trim()}"`);
      rejected.push(rawLine.trim());
      continue;
    }
    rows.push({ startsAt: new Date(d.getTime()), opponent, homeAway, venue });
  }
  return { rows, errors, rejected };
}
