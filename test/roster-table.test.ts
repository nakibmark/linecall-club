import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ProfileNav } from "@/app/teams/[teamId]/roster/profile-nav";
import { RosterTable } from "@/app/teams/[teamId]/roster/roster-table";

it.each([0, 1])("links every roster cell to its player section with %i eligibility flags", flags => {
  const html = renderToStaticMarkup(createElement(RosterTable, {
    teamId: "team", levels: [],
    rows: [{
      id: "pat", name: "Pat", role: "player", active: true, flags, optedOut: null,
      status: flags ? "Check eligibility" : "Active", statusTone: flags ? "red" : "neutral",
      ntrp: "3.5", ntrpValue: 3.5, utr: null, prefers: "either", hand: null, courtSide: null, plays: "",
      singles: "0-0", doubles: "0-0", total: "0-0", winPct: null, form: "",
    }],
  }));
  const overview = "/teams/team/roster?player=pat";
  const history = overview + "&amp;tab=history";
  expect(Array.from(html.matchAll(/<a [^>]*href="([^"]+)"/g), match => match[1])).toEqual(
    [overview, overview, history, history, history, flags ? overview : overview + "&amp;tab=contact"]
      .map(url => url + "#player-detail"),
  );
});

it("marks a player who opted out beside their name, whatever their status says", () => {
  const row = {
    id: "pat", name: "Pat", role: "player" as const, active: true, flags: 1, optedOut: "email", status: "Injured (wrist)", statusTone: "amber" as const,
    ntrp: "3.5", ntrpValue: 3.5, utr: null, prefers: "either" as const, hand: null, courtSide: null, plays: "",
    singles: "0-0", doubles: "0-0", total: "0-0", winPct: null, form: "",
  };
  const html = (r: typeof row | (Omit<typeof row, "optedOut"> & { optedOut: null })) => renderToStaticMarkup(createElement(RosterTable, { teamId: "team", levels: [], rows: [r] }));
  expect(html(row)).toMatch(/Opted out of (<!-- -->)?email/);
  expect(html(row)).toContain("Injured (wrist)");
  expect(html({ ...row, optedOut: null })).not.toContain("Opted out");
});

it("marks only the current profile section and keeps links scoped to the player", () => {
  const playerUrl = "/teams/team/roster?player=pat";
  const html = renderToStaticMarkup(createElement(ProfileNav, { playerUrl, active: "history" }));
  const links = html.match(/<a [^>]+>/g) ?? [];
  expect(links).toHaveLength(3);
  expect(links.filter(link => link.includes('aria-current="page"'))).toEqual([links[1]]);
  expect(links[0]).toContain(`href="${playerUrl}#player-detail"`);
  expect(links[1]).toContain(`href="${playerUrl}&amp;tab=history#player-detail"`);
  expect(links[2]).toContain(`href="${playerUrl}&amp;tab=contact#player-detail"`);
});
