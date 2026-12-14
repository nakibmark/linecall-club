import { TZDate } from "@date-fns/tz";
import { format } from "date-fns";

export function inTz(d: Date, tz: string) {
  return new TZDate(d.getTime(), tz);
}

/** "Sat 1/9 6:00pm" */
export function shortWhen(d: Date, tz: string) {
  return format(inTz(d, tz), "EEE M/d h:mmaaa");
}

/** "Saturday, January 9, 6:00 PM" */
export function longWhen(d: Date, tz: string) {
  return format(inTz(d, tz), "EEEE, MMMM d, h:mm a");
}

/** YYYY-MM-DD in the team's timezone. */
export function ymd(d: Date, tz: string) {
  return format(inTz(d, tz), "yyyy-MM-dd");
}

/** Value for <input type="datetime-local"> in the team's timezone. */
export function toLocalInput(d: Date, tz: string) {
  return format(inTz(d, tz), "yyyy-MM-dd'T'HH:mm");
}

export function fromLocalInput(value: string, tz: string) {
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!m) return null;
  const d = new TZDate(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], tz);
  return new Date(d.getTime());
}

/**
 * NCT 2.8.3 winter window: Friday matches start no later than 8 pm;
 * Saturday and Sunday between 8 am and 5 pm. Returns a warning or null.
 */
export function scheduleWindowWarning(d: Date, tz: string): string | null {
  const t = inTz(d, tz);
  const dow = t.getDay();
  const mins = t.getHours() * 60 + t.getMinutes();
  if (dow === 5 && mins > 20 * 60) return "Friday matches must start by 8 pm (NCT 2.8.3)";
  if ((dow === 0 || dow === 6) && (mins < 8 * 60 || mins > 17 * 60))
    return "Weekend matches must start between 8 am and 5 pm (NCT 2.8.3)";
  return null;
}
