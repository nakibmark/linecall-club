import { describe, expect, it } from "vitest";
import { normalizePhone, parseRoster, parseSchedule, parseSmsReply } from "@/lib/parse";
import { shortWhen } from "@/lib/time";

describe("parseSmsReply", () => {
  it.each([
    ["Y", "yes"], ["yes", "yes"], ["Yes!", "yes"], ["n", "no"], ["No.", "no"], ["M", "maybe"],
    ["maybe", "maybe"], ["if needed", "maybe"], ["yes but I need to leave by 8", "yes"],
  ])("%s -> %s", (text, reply) => {
    expect(parseSmsReply(text)).toEqual({ kind: "answers", answers: [{ index: null, reply }] });
  });

  it("parses numbered answers", () => {
    expect(parseSmsReply("1Y 2N 3m")).toEqual({
      kind: "answers",
      answers: [
        { index: 1, reply: "yes" },
        { index: 2, reply: "no" },
        { index: 3, reply: "maybe" },
      ],
    });
    expect(parseSmsReply("1 yes, 2 no")).toMatchObject({ answers: [{ index: 1 }, { index: 2 }] });
    expect(parseSmsReply("1y2n")).toMatchObject({ answers: [{ index: 1, reply: "yes" }, { index: 2, reply: "no" }] });
  });

  it("parses one letter per match", () => {
    expect(parseSmsReply("YNY")).toMatchObject({ answers: [{ index: 1 }, { index: 2, reply: "no" }, { index: 3 }] });
  });

  it("handles keywords and junk", () => {
    expect(parseSmsReply("STOP")).toEqual({ kind: "stop" });
    expect(parseSmsReply("start")).toEqual({ kind: "start" });
    expect(parseSmsReply("help")).toEqual({ kind: "help" });
    expect(parseSmsReply("what time is it?")).toEqual({ kind: "unknown" });
  });
});

describe("normalizePhone", () => {
  it("normalizes US numbers", () => {
    expect(normalizePhone("(860) 555-0101")).toBe("+18605550101");
    expect(normalizePhone("1-860-555-0101")).toBe("+18605550101");
    expect(normalizePhone("555-0101")).toBeNull();
  });
});

describe("parseRoster", () => {
  it("reads mixed separators and field order", () => {
    const { rows, skipped } = parseRoster(
      [
        "Name, Phone, Email",
        "Dan Reyes, (860) 555-0101, dan@example.com, 3.0C",
        "Kevin Liu\t860.555.0104\t2.5",
        "kevin2@example.com | Joe Ferraro",
        "",
      ].join("\n"),
    );
    expect(skipped).toHaveLength(1);
    expect(rows).toEqual([
      { name: "Dan Reyes", phone: "+18605550101", email: "dan@example.com", ntrp: 3, ratingType: "C" },
      { name: "Kevin Liu", phone: "+18605550104", email: null, ntrp: 2.5, ratingType: null },
      { name: "Joe Ferraro", phone: null, email: "kevin2@example.com", ntrp: null, ratingType: null },
    ]);
  });

  it("hands back the lines it couldn't read, but not headings", () => {
    const { rows, unread } = parseRoster("Name, Phone\nDan Reyes, (860) 555-0101\n(860) 555-0102, 3.0C");
    expect(rows.map((r) => r.name)).toEqual(["Dan Reyes"]);
    expect(unread).toEqual(["(860) 555-0102, 3.0C"]);
  });
});

describe("parseSchedule", () => {
  const tz = "America/New_York";
  const reference = new Date("2026-12-03T12:00:00Z");

  it("keeps invalid and skipped local times for correction", () => {
    const bad = ["3/14/2027 2:30am vs Hawks", "1/8 14pm vs Aces", "1/9 6:72pm vs Foxes"];
    const parsed = parseSchedule(bad.join("\n"), { timezone: tz, reference });
    expect(parsed.rows).toEqual([]);
    expect(parsed.rejected).toEqual(bad);
  });

  it("parses common formats", () => {
    const { rows, errors, rejected } = parseSchedule(
      [
        "1/8 7:30pm vs Glastonbury @ home",
        "Sat 1/16/2027 3 PM at Wethersfield (Wethersfield Tennis Club)",
        "Jan 24 1:00pm vs Bloomfield",
        "Fri 1/29 8pm @ Riverside Racquet",
        "no date here",
      ].join("\n"),
      { timezone: tz, reference, homeVenue: "Home club" },
    );
    expect(errors).toEqual(['No date found: "no date here"']);
    expect(rejected).toEqual(["no date here"]);
    expect(rows.map((r) => [shortWhen(r.startsAt, tz), r.opponent, r.homeAway, r.venue])).toEqual([
      ["Fri 1/8 7:30pm", "Glastonbury", "home", "Home club"],
      ["Sat 1/16 3:00pm", "Wethersfield", "away", "Wethersfield Tennis Club"],
      ["Sun 1/24 1:00pm", "Bloomfield", "home", "Home club"],
      ["Fri 1/29 8:00pm", "Riverside Racquet", "away", "Riverside Racquet"],
    ]);
    expect(rows[0].startsAt.getUTCFullYear()).toBe(2027);
  });
});
