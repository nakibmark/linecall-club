import { describe, expect, it } from "vitest";
import { getFormat, isRatingEligible, playableLines } from "@/lib/usta";
import { type Candidate, scoreSheetText, suggestLineup, validateLineup } from "@/lib/lineup";
import { scheduleWindowWarning } from "@/lib/time";

const format = getFormat("usta-18-2s3d");

function cand(name: string, over: Partial<Candidate> = {}): Candidate {
  return {
    personId: name,
    name,
    ntrp: 3.0,
    ratingType: "C",
    prefers: "either",
    answer: "yes",
    matchesPlayed: 0,
    ustaExpires: "2027-12-31",
    onTennisLink: true,
    ...over,
  };
}

describe("eligibility (NCT 2.2)", () => {
  it("allows own level or 0.5 below the team level", () => {
    expect(isRatingEligible(3.0, 3.0)).toBe(true);
    expect(isRatingEligible(2.5, 3.0)).toBe(true);
    expect(isRatingEligible(3.5, 3.0)).toBe(false);
    expect(isRatingEligible(2.0, 3.0)).toBe(false);
    expect(isRatingEligible(null, 3.0)).toBe(false);
  });
});

describe("playableLines (NCT 3.12.2, 5.1.3)", () => {
  it("plays everything with 8 (2 singles + 3 doubles)", () => {
    expect(playableLines(format, 8)).toMatchObject({ positions: 5, defaulted: [], valid: true });
  });
  it("with 7, plays 4 lines and uses all 7 players", () => {
    expect(playableLines(format, 7)).toMatchObject({ played: ["S1", "D1", "D2", "D3"], defaulted: ["S2"] });
  });
  it("defaults from the bottom up", () => {
    expect(playableLines(format, 6)).toMatchObject({ played: ["S1", "S2", "D1", "D2"], defaulted: ["D3"] });
    expect(playableLines(format, 4)).toMatchObject({ played: ["S1", "S2", "D1"], defaulted: ["D3", "D2"], valid: true });
    expect(playableLines(format, 2)).toMatchObject({ positions: 2, defaulted: ["D3", "D2", "D1"], valid: false });
  });
});

describe("suggestLineup", () => {
  it("fills 8 slots from yes players, singles to singles players, skipping ineligible", () => {
    const cands = [
      cand("A", { prefers: "singles" }),
      cand("B", { prefers: "singles" }),
      cand("C"), cand("D"), cand("E"), cand("F"),
      cand("G", { answer: "maybe" }),
      cand("H", { answer: "maybe" }),
      cand("I", { answer: "maybe" }),
      cand("Up", { ntrp: 3.5 }),
      cand("No", { answer: "no" }),
      cand("Lapsed", { ustaExpires: "2026-12-31" }),
    ];
    const slots = suggestLineup({ format, teamLevel: 3.0, matchDate: "2027-01-08", candidates: cands });
    const used = Object.values(slots).filter(Boolean);
    expect(used).toHaveLength(8);
    expect(new Set(used).size).toBe(8);
    expect([slots["S1-1"], slots["S2-1"]].sort()).toEqual(["A", "B"]);
    expect(used).not.toContain("Up");
    expect(used).not.toContain("No");
    expect(used).not.toContain("Lapsed");
    expect(used).toContain("H"); // maybes fill the last spots
    expect(used).not.toContain("I");
  });

  it("rotates playing time: fewer matches played go first", () => {
    const cands = Array.from({ length: 10 }, (_, i) => cand(`P${i}`, { matchesPlayed: i < 2 ? 5 : 0 }));
    const used = Object.values(suggestLineup({ format, teamLevel: 3, matchDate: "2027-01-08", candidates: cands }));
    expect(used).not.toContain("P0");
    expect(used).not.toContain("P1");
  });

  it("leaves bottom lines empty when short", () => {
    const cands = ["A", "B", "C", "D", "E"].map((n) => cand(n));
    const slots = suggestLineup({ format, teamLevel: 3, matchDate: "2027-01-08", candidates: cands });
    // 5 players: S1, D1, D2 (3 positions); S2 and D3 default.
    expect(slots["D3-1"]).toBeUndefined();
    expect(slots["S2-1"]).toBeUndefined();
    expect(slots["S1-1"]).toBeTruthy();
    expect(slots["D2-2"]).toBeTruthy();
  });
});

describe("validateLineup", () => {
  it("flags double-booking, ineligible ratings, lapsed and off-roster players", () => {
    const cands = [cand("A"), cand("Up", { ntrp: 3.5 }), cand("Lapsed", { ustaExpires: "2027-01-01" }), cand("New", { onTennisLink: false }), cand("Quiet", { answer: null })];
    const issues = validateLineup({
      format,
      teamLevel: 3,
      matchDate: "2027-01-08",
      candidates: cands,
      slots: { "S1-1": "A", "D1-1": "A", "D1-2": "Up", "D2-1": "Lapsed", "D2-2": "New", "S2-1": "Quiet" },
    });
    const msgs = issues.map((i) => `${i.level}: ${i.message}`);
    expect(msgs).toContain("error: A is in both S1 and D1");
    expect(msgs).toContain("error: Up (3.5C) isn't eligible for a 3.0 team");
    expect(msgs.some((m) => m.startsWith("error: Lapsed's USTA membership expires"))).toBe(true);
    expect(msgs).toContain("error: New isn't on the TennisLink roster yet");
    expect(msgs).toContain("warning: Quiet hasn't answered yet");
  });

  it("treats a player who said no as a rule problem, not a warning", () => {
    const issues = validateLineup({
      format,
      teamLevel: 3,
      matchDate: "2027-01-08",
      candidates: [cand("A"), cand("Out", { answer: "no" }), cand("Unsure", { answer: "maybe" })],
      slots: { "S1-1": "A", "S2-1": "Out", "D1-1": "Unsure" },
    });
    expect(issues.find((i) => i.slot === "S2-1")).toMatchObject({ level: "error", message: expect.stringMatching(/^Out said they can't play/) });
    expect(issues.filter((i) => i.slot === "D1-1" && i.level === "error")).toEqual([]);
  });
});

describe("scoreSheetText", () => {
  it("renders lines and desk list", () => {
    const cands = ["A", "B", "C", "D", "E"].map((n) => cand(n));
    const text = scoreSheetText({
      teamName: "Riverbend Aces",
      opponent: "Sample Team A",
      when: "Fri 1/8 7:30pm",
      venue: "Home club",
      format,
      candidates: cands,
      slots: { "S1-1": "A", "S2-1": "B", "D1-1": "C", "D1-2": "D" },
      matchFee: 30,
    });
    expect(text).toContain("S1: A");
    expect(text).toContain("D1: C / D");
    expect(text).toContain("D2: (default)");
    expect(text).toContain("Desk list (4 players · match fee $30 each):");
  });
});

describe("scheduleWindowWarning (NCT 2.8.3)", () => {
  const tz = "America/New_York";
  it("warns on late Friday and out-of-window weekend starts", () => {
    expect(scheduleWindowWarning(new Date("2027-01-08T19:30:00-05:00"), tz)).toBeNull();
    expect(scheduleWindowWarning(new Date("2027-01-08T20:30:00-05:00"), tz)).toMatch(/Friday/);
    expect(scheduleWindowWarning(new Date("2027-01-09T18:00:00-05:00"), tz)).toMatch(/Weekend/);
    expect(scheduleWindowWarning(new Date("2027-01-09T09:00:00-05:00"), tz)).toBeNull();
  });
});
