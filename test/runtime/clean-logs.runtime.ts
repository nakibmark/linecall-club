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

it("sends old match links to the lineup", async () => {
  const { app, oldMatchLink } = season;
  const res = await fetch(`${app.url}${oldMatchLink.from}?from=email`, { redirect: "manual" });
  expect(res.status).toBe(307);
  expect(res.headers.get("location")).toBe(`${oldMatchLink.to}?from=email`);
});
