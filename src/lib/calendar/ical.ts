export type CalendarEvent = {
  id: string;
  summary: string;
  startsAt: Date;
  endsAt: Date | null;
  updatedAt: Date;
  location: string | null;
  description: string;
  url: string;
};

function utc(date: Date) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function escapeText(value: string) {
  return value.replace(/([\\;,])/g, "\\$1").replace(/\r\n?|\n/g, "\\n");
}

// RFC 5545 section 3.1 counts octets, including the continuation space.
// Iterate over code points so a fold never splits a UTF-8 character.
function fold(line: string) {
  let result = "";
  let bytes = 0;
  for (const char of line) {
    const size = Buffer.byteLength(char);
    if (bytes + size > 75) {
      result += "\r\n ";
      bytes = 1;
    }
    result += char;
    bytes += size;
  }
  return result;
}

export function renderCalendar(name: string, events: CalendarEvent[]) {
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Line Call Club//Schedule//EN",
    "CALSCALE:GREGORIAN", `X-WR-CALNAME:${escapeText(name)}`,
  ];
  for (const event of events) {
    lines.push(
      "BEGIN:VEVENT", `UID:${event.id}@linecall.club`, `DTSTAMP:${utc(event.updatedAt)}`,
      `DTSTART:${utc(event.startsAt)}`,
    );
    if (event.endsAt) lines.push(`DTEND:${utc(event.endsAt)}`);
    lines.push(`SUMMARY:${escapeText(event.summary)}`);
    if (event.location) lines.push(`LOCATION:${escapeText(event.location)}`);
    if (event.description) lines.push(`DESCRIPTION:${escapeText(event.description)}`);
    lines.push(`URL:${event.url}`, "CLASS:PRIVATE", "END:VEVENT");
  }
  return [...lines, "END:VCALENDAR", ""].map(fold).join("\r\n");
}
