import { describe, expect, it } from "vitest";
import {
  detectLocationFromLeague,
  districtsForSection,
  lookupUstaDistrict,
  lookupUstaSection,
} from "@/lib/usta-directory";
import { cleanTennisLinkTeamName, parseUstaTeams } from "@/lib/usta-paste";

const MY_TEAMS_PASTE = `2027
RFL:Mid-Court Crisis:Spencer
2027 NCT Mixed 18 & Over 6.0 18 & Over Mixed
Captain: Kathryn Spencer

2027
FV:ACES:Moir/Ha
2027 NCT Adult 18 & Over Men 3.0 Adult Men 1/5
Captain: Chad Moir

2026
FV:Aces:Moir/Ha
2026 NCT Summer Adult 18 & Over Men 3.0 Adult Men Summer
Captain: Chad Moir

2026
RFL:Mid-Court Crisis:Spencer/Castrogiovanni
2026 NCT Mixed 18 & Over 6.0 18 & Over Mixed
Captain: Kathryn Spencer`;

describe("cleanTennisLinkTeamName", () => {
  it("extracts team name and facility code from colon-delimited TennisLink names", () => {
    expect(cleanTennisLinkTeamName("FV:ACES:Moir/Ha", "Chad Moir")).toEqual({
      name: "ACES",
      facilityCode: "FV",
    });
    expect(cleanTennisLinkTeamName("RFL:Mid-Court Crisis:Spencer", "Kathryn Spencer")).toEqual({
      name: "Mid-Court Crisis",
      facilityCode: "RFL",
    });
    expect(cleanTennisLinkTeamName("RFL:Mid-Court Crisis:Spencer/Castrogiovanni")).toEqual({
      name: "Mid-Court Crisis",
      facilityCode: "RFL",
    });
  });

  it("leaves plain team names untouched", () => {
    expect(cleanTennisLinkTeamName("Riverbend Aces")).toEqual({
      name: "Riverbend Aces",
      facilityCode: null,
    });
  });
});

describe("parseUstaTeams", () => {
  it("parses multiple TennisLink My Teams cards separated by blank lines", () => {
    const teams = parseUstaTeams(MY_TEAMS_PASTE);
    expect(teams).toHaveLength(4);

    expect(teams[0]).toEqual({
      name: "Mid-Court Crisis",
      rawName: "RFL:Mid-Court Crisis:Spencer",
      facilityCode: "RFL",
      year: 2027,
      division: "mixed",
      level: 6,
      section: "USTA/New England",
      district: "Northern Connecticut",
      league: "2027 NCT Mixed 18 & Over",
      flight: "6.0 18 & Over Mixed",
      homeVenue: null,
      captain: "Kathryn Spencer",
      timezone: "America/New_York",
      playoffMinMatches: 2,
      notes: [
        "Mixed doubles isn't supported yet — Line Call Club currently uses 18 & Over men's/women's (2S + 3D).",
        "NTRP 6.0 isn't in the 2.5–5.0 list — pick an NTRP level below.",
      ],
    });

    expect(teams[1]).toEqual({
      name: "ACES",
      rawName: "FV:ACES:Moir/Ha",
      facilityCode: "FV",
      year: 2027,
      division: "men",
      level: 3,
      section: "USTA/New England",
      district: "Northern Connecticut",
      league: "2027 NCT Adult 18 & Over Men",
      flight: "3.0 Adult Men 1/5",
      homeVenue: null,
      captain: "Chad Moir",
      timezone: "America/New_York",
      playoffMinMatches: 2,
      notes: [],
    });

    expect(teams[2]).toMatchObject({
      name: "Aces",
      year: 2026,
      division: "men",
      level: 3,
      section: "USTA/New England",
      district: "Northern Connecticut",
      league: "2026 NCT Summer Adult 18 & Over Men",
      flight: "3.0 Adult Men Summer",
      captain: "Chad Moir",
      notes: [],
    });

    expect(teams[3]).toMatchObject({
      name: "Mid-Court Crisis",
      year: 2026,
      division: "mixed",
      level: 6,
      league: "2026 NCT Mixed 18 & Over",
      flight: "6.0 18 & Over Mixed",
    });
  });

  it("splits concatenated cards even without blank lines between them", () => {
    const compact = MY_TEAMS_PASTE.replace(/\n\n+/g, "\n");
    const teams = parseUstaTeams(compact);
    expect(teams).toHaveLength(4);
    expect(teams.map((t) => [t.year, t.name, t.flight])).toEqual([
      [2027, "Mid-Court Crisis", "6.0 18 & Over Mixed"],
      [2027, "ACES", "3.0 Adult Men 1/5"],
      [2026, "Aces", "3.0 Adult Men Summer"],
      [2026, "Mid-Court Crisis", "6.0 18 & Over Mixed"],
    ]);
  });

  it("parses women's teams and other sections/time zones", () => {
    const [team] = parseUstaTeams(
      [
        "2027",
        "SF:Bay Breakers:Chen",
        "2027 USTA NorCal Adult 18 & Over Women 3.5 Women",
        "Captain: Maya Chen",
      ].join("\n"),
    );
    expect(team).toMatchObject({
      name: "Bay Breakers",
      facilityCode: "SF",
      division: "women",
      level: 3.5,
      section: "USTA/Northern California",
      district: "Northern California",
      league: "2027 USTA NorCal Adult 18 & Over Women",
      flight: "3.5 Women",
      timezone: "America/Los_Angeles",
      notes: [],
    });
  });

  it("parses labeled Team Summary / Captain's Report pastes", () => {
    const [team] = parseUstaTeams(
      [
        "Section: USTA/New England",
        "District: Eastern Massachusetts",
        "League: 2027 EMA Adult 18 & Over Women",
        "Flight: 4.0 Adult Women",
        "Team Name: BTC:Net Gains:Patel",
        "Home Facility: Boston Tennis Club",
        "Captain: Priya Patel",
      ].join("\n"),
    );
    expect(team).toEqual({
      name: "Net Gains",
      rawName: "BTC:Net Gains:Patel",
      facilityCode: "BTC",
      year: 2027,
      division: "women",
      level: 4,
      section: "USTA/New England",
      district: "Eastern Massachusetts",
      league: "2027 EMA Adult 18 & Over Women",
      flight: "4.0 Adult Women",
      homeVenue: "Boston Tennis Club",
      captain: "Priya Patel",
      timezone: "America/New_York",
      playoffMinMatches: null,
      notes: [],
    });
  });

  it("notes non-18&Over formats honestly", () => {
    const [team] = parseUstaTeams(
      [
        "2027",
        "WTC:Baseline Bandits:Lopez",
        "2027 NCT Adult 40 & Over Men 3.5 Adult 40 & Over Men",
        "Captain: Carlos Lopez",
      ].join("\n"),
    );
    expect(team.division).toBe("men");
    expect(team.level).toBe(3.5);
    expect(team.notes).toEqual([
      "40 & Over isn't a separate format yet — Line Call Club currently uses 18 & Over (2S + 3D).",
    ]);
  });

  it("ignores arbitrary text that doesn't look like a USTA team", () => {
    expect(parseUstaTeams("hello world")).toEqual([]);
    expect(parseUstaTeams("")).toEqual([]);
  });
});

describe("usta-directory", () => {
  it("looks up sections and districts case-insensitively", () => {
    expect(lookupUstaSection("new england")).toMatchObject({
      name: "USTA/New England",
      timezone: "America/New_York",
    });
    expect(lookupUstaSection("USTA/Southwest")).toMatchObject({
      name: "USTA/Southwest",
      timezone: "America/Phoenix",
    });
    expect(lookupUstaDistrict("NCT")).toMatchObject({
      name: "Northern Connecticut",
      section: "USTA/New England",
      timezone: "America/New_York",
      playoffMinMatches: 2,
    });
  });

  it("does not misclassify directional district names as standalone sections", () => {
    expect(detectLocationFromLeague("2027 Southern Connecticut Adult 18 & Over Men")).toMatchObject({
      section: "USTA/New England",
      district: "Southern Connecticut",
    });
    expect(detectLocationFromLeague("2027 Northern California Adult 18 & Over Women")).toMatchObject({
      section: "USTA/Northern California",
      district: "Northern California",
      timezone: "America/Los_Angeles",
    });
    expect(detectLocationFromLeague("2027 USTA Southern Adult 18 & Over Men")).toMatchObject({
      section: "USTA/Southern",
      district: null,
      timezone: "America/New_York",
    });
  });

  it("filters district autocomplete options by section when recognized", () => {
    const ne = districtsForSection("USTA/New England");
    expect(ne.length).toBeGreaterThan(0);
    expect(ne.every((d) => d.section === "USTA/New England")).toBe(true);
    expect(districtsForSection("")).toHaveLength(districtsForSection("unknown").length);
  });
});
