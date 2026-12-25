import { addDays, format } from "date-fns";
import { inTz } from "@/lib/time";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { CAPTAIN_NAME, DEMO_CAPTAIN_NAME, serveSeason, TEAM_NAME } from "./season";

/**
 * A healthy production server prints nothing while it serves pages. This walks
 * every page the ways a browser asks for it, as everyone who can open it, and
 * fails on any output at all. Next.js reports problems it recovers from (such
 * as a prerender it had to abandon) only here: the page still loads.
 */

// What the App Router sends to open a link and to prefetch one.
const REQUESTS: Record<string, Record<string, string>> = {
  "page load": {},
  navigation: { rsc: "1" },
  "app shell prefetch": { rsc: "1", "next-router-prefetch": "3" },
  "full prefetch": { rsc: "1", "next-router-prefetch": "2" },
};

let season: Awaited<ReturnType<typeof serveSeason>>;
let seen = 0;
beforeAll(async () => {
  season = await serveSeason("start");
});
afterAll(() => season?.stop());
afterEach(() => {
  // Report each test's own output, once.
  const log = season.app.log();
  const added = log.slice(seen);
  seen = log.length;
  expect(added).toBe("");
});

it("starts without warnings", () => {
  expect(season.app.banner).toContain("Ready in");
  expect(season.app.banner).not.toMatch(/warn|error|deprecat|⚠|⨯/i);
});

describe.each(Object.entries(REQUESTS))("%s", (kind, headers) => {
  // A prefetch may hold only the outline; the others must prove the session
  // was accepted and the real page rendered.
  const complete = kind === "page load" || kind === "navigation";

  it("prints nothing for a captain signed in with Supabase", async () => {
    const { pages, supabase, open } = season;
    for (const page of [...pages.team, ...pages.account]) {
      const { status, body } = await open(page, supabase.signedIn(), headers);
      expect(status, page).toBe(200);
      if (complete) expect(body, page).toContain(pages.team.includes(page) ? TEAM_NAME : CAPTAIN_NAME);
    }
  });

  it("prints nothing for a demo captain", async () => {
    const { pages, demoCookie, open } = season;
    for (const page of [...pages.team, ...pages.account]) {
      const { status, body } = await open(page, demoCookie, headers);
      expect(status, page).toBe(200);
      if (complete) expect(body, page).toContain(DEMO_CAPTAIN_NAME);
    }
  });

  it("prints nothing for players and signed-out visitors", async () => {
    const { pages, supabase, open } = season;
    // A captain can also open a player's link.
    for (const cookie of ["", supabase.signedIn()]) {
      for (const page of pages.open) expect((await open(page, cookie, headers)).status, page).toBe(200);
    }
    for (const page of [...pages.team, ...pages.account]) {
      const { status, body } = await open(page, "", headers);
      expect(status, page).toBe(200);
      expect(body, page).not.toContain(TEAM_NAME);
    }
  });
});

it("prints nothing while refreshing an expired session", async () => {
  const { status, body } = await season.open("/", season.supabase.expired());
  expect(status).toBe(200);
  expect(body).toContain(CAPTAIN_NAME);
  expect(season.supabase.refreshes()).toBeGreaterThan(0);
});

it("prints nothing for downloads, feeds and missing pages", async () => {
  const { files, supabase, open } = season;
  expect((await open(files.roster, supabase.signedIn())).status).toBe(200);
  expect((await open(files.calendar)).body).toContain("BEGIN:VCALENDAR");
  expect((await open(files.manifest)).status).toBe(200);
  expect((await open("/no-such-page")).status).toBe(404);
});

it("has an icon for the tab and the Home Screen on a captain's and a player's page", async () => {
  const { app, files, pages, open } = season;
  const loads = async (src: string) => {
    const res = await fetch(new URL(src, app.url));
    expect(res.status, src).toBe(200);
    expect(res.headers.get("content-type"), src).toMatch(/^image\//);
  };
  for (const page of ["/", pages.open[1]]) {
    const { body } = await open(page);
    for (const rel of ["icon", "apple-touch-icon"]) {
      const href = body.match(new RegExp(`<link rel="${rel}" href="([^"]+)"`))?.[1];
      expect(href, `${rel} on ${page}`).toBeTruthy();
      await loads(href!);
    }
  }
  for (const manifest of ["/manifest.webmanifest", files.manifest]) {
    const { icons } = JSON.parse((await open(manifest)).body);
    for (const { src } of icons) await loads(src);
  }
});

it("sends old match links to the lineup", async () => {
  const { app, oldMatchLink } = season;
  const res = await fetch(`${app.url}${oldMatchLink.from}?from=email`, { redirect: "manual" });
  expect(res.status).toBe(307);
  expect(res.headers.get("location")).toBe(`${oldMatchLink.to}?from=email`);
});

it("links the latest past match to scores above the lineup from both schedule views", async () => {
  const { lastMatch, timezone, demoCookie, open } = season;
  const team = `/teams/${lastMatch.teamId}`;
  const match = `${team}/lineup/${lastMatch.id}`;
  const { body: list } = await open(`${team}/schedule?when=past`, demoCookie);
  expect(list).toContain(`href="${match}#results"`);
  expect(list).toContain(`href="${match}#lineup"`);
  const { body: page } = await open(match, demoCookie);
  expect(page).toContain('aria-label="S1 score"');
  // Next streams the form inputs separately from their section.
  expect(page).toContain('id="results"');
  expect(page.indexOf('id="results"')).toBeLessThan(page.indexOf('id="lineup"'));

  const day = inTz(lastMatch.startsAt, timezone);
  const month = format(day, "yyyy-MM");
  const { body: calendar } = await open(`${team}/schedule?view=calendar&month=${month}`, demoCookie);
  expect(calendar).toContain(`href="${match}#results"`);
  const add = (d: Date) => `aria-label="Add event on ${format(d, "EEEE, MMMM d, yyyy")}"`;
  expect(calendar).not.toContain(add(day));
  // Both the phone grid and the desktop month offer the same empty day.
  const empty = addDays(day, day.getDate() === 1 ? 1 : -1);
  expect(calendar.split(add(empty))).toHaveLength(3);
});

it("requires a player rating on both roster forms and starts a new player at the team level", async () => {
  const { demoCookie, lastMatch, open } = season;
  const { body } = await open(`/teams/${lastMatch.teamId}/roster?add=1`, demoCookie);
  for (const id of ["np-ntrp", "f-ntrp"]) {
    const select = body.match(new RegExp(`<select id="${id}"[^>]*>[\\s\\S]*?</select>`))?.[0];
    expect(select).toContain('name="ntrp"');
    expect(select).toContain("required");
    expect(select).not.toContain('value=""');
    expect(select).toContain('>3.5</option>');
    if (id === "np-ntrp") expect(select).toMatch(/<option[^>]*selected=""[^>]*>3\.0<\/option>/);
  }
});
