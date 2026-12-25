import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Window } from "./browser";
import { browser, field, heading, home, mine, says, season, shareTeam, tab, tap, theirs, theySave, type } from "./captains";
import { CAPTAIN_NAME, TEAM_NAME } from "./season";

/**
 * Team tabs open from what the nav prefetched (src/lib/tab-cache.ts). These
 * hold back the server's answer to a tap, to see what's on screen without it,
 * then let it through.
 */
shareTeam();

describe.each([
  ["the sidebar", { width: 1280, height: 900 }],
  ["the phone bar and its More menu", { width: 360, height: 740 }],
])("from %s", (_, size) => {
  let captain: Window;
  beforeAll(async () => {
    captain = await browser.window(season.app.url, season.demoCookie, size);
    await captain.open(home);
    await captain.settle();
  });
  afterEach(() => captain.release());
  afterAll(() => captain?.close());

  it.each([
    ["Schedule", "Schedule"], ["Availability", "Availability"], ["Lineups", "Lineup vs"], ["Roster", "Roster"], ["Messages", "Messages"], ["Overview", "Sample Team"],
  ])("opens %s before the server answers, and still asks it", async (name, title) => {
    // Links in a closed menu are only prefetched once it opens.
    if (size.width < 400) {
      await captain.run(() => document.querySelector<HTMLElement>('nav[aria-label="Team"] details:not([open]) > summary')?.click(), undefined);
      await captain.settle();
    }
    captain.hold();
    await tab(captain, name);
    await heading(captain, title);
    // The prefetched heading can appear before the refresh reaches the proxy.
    // Keep the response blocked until we've seen both.
    await vi.waitFor(() => expect(captain.held()).toBeGreaterThan(0));
    await captain.release();
    await captain.settle();
    await heading(captain, title);
  });
});

it("keeps the current tab up, with no placeholder, when what it has is over a minute old", async () => {
  await mine.open(home);
  await mine.settle();
  await mine.run(() => {
    const now = Date.now.bind(Date);
    Date.now = () => now() + 61_000;
  }, undefined);
  const before = await mine.text();
  mine.hold();
  await tab(mine, "Schedule");
  await mine.until("the loading bar", () => !!document.querySelector(".loading-bar"), undefined);
  expect(await mine.text()).toBe(before);
  await mine.release();
  await heading(mine, "Schedule");
});

it("starts Settings from the server, so saving can't undo a co-captain's change", async () => {
  await mine.open(home);
  await mine.settle();
  await theySave(`${home}/settings`, { "[name=askDaysAhead]": "19" }, "Save settings", "Saved");
  await tab(mine, "Settings");
  await heading(mine, "Settings");
  expect(await field(mine, "[name=askDaysAhead]")).toBe("19");
});

it("shows a captain's own change on the next tab, never the page from before it", async () => {
  await mine.open(`${home}/settings`);
  await type(mine, "[name=askDaysAhead]", "17");
  await tap(mine, "Save settings");
  await says(mine, "Saved");
  await mine.settle();
  mine.hold();
  await tab(mine, "Availability");
  await heading(mine, "Availability");
  // In a menu, so not in the text on screen.
  await mine.until("the new number of days", () => document.querySelector("#main")?.textContent?.includes("Next 17 days"), undefined);
  await vi.waitFor(() => expect(mine.held()).toBeGreaterThan(0));
});

it("shows the default channels a co-captain saved, not the ones it was prefetched with", async () => {
  const texts = "[name=channels][value=sms]";
  const ticked = (w: Window) =>
    w.until("the Text box", (texts) => {
      const box = [...document.querySelectorAll<HTMLInputElement>(texts)].find((e) => e.checkVisibility());
      return box && { on: box.checked };
    }, texts).then((box) => box?.on);
  await mine.open(home);
  await mine.settle();
  await theirs.open(`${home}/communications`);
  await theirs.settle();
  const before = await ticked(theirs);
  await theirs.run((texts) => document.querySelector<HTMLElement>(texts)?.click(), texts);
  await tap(theirs, "Save default channels");
  await says(theirs, "Default channels saved");

  await tab(mine, "Messages");
  await heading(mine, "Messages");
  await mine.settle();
  expect(await ticked(mine)).toBe(!before);
});

it("opens on the last team, and shows the list of teams only when asked", async () => {
  const captain = await browser.window(season.app.url, season.demoCookie);
  const at = (path: string) => captain.until(path, (path) => location.pathname === path, path);
  try {
    // Nothing chosen yet.
    await captain.open("/");
    await at("/teams");
    await heading(captain, "Your teams");
    await captain.open(home);
    await captain.settle();

    await captain.open("/");
    await at(home);
    await heading(captain, "Sample Team");
    await tap(captain, "All teams", "[data-team-frame]");
    await at("/teams");
    await heading(captain, "Your teams");
    await captain.open("/preferences");
    await tap(captain, TEAM_NAME);
    await at(home);
  } finally {
    await captain.close();
  }
});

it("shows nothing kept from before signing out", async () => {
  const captain = await browser.window(season.app.url, season.supabase.signedIn());
  await captain.open(home);
  await captain.settle();
  await captain.run(() => [...document.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent?.trim() === "Sign out")?.click(), undefined);
  await captain.until("the signed-out home page", () => location.pathname === "/", undefined);
  captain.hold();
  await captain.run((to) => (window as unknown as { next: { router: { push(to: string): void } } }).next.router.push(to), `${home}/roster`);
  await new Promise((r) => setTimeout(r, 500));
  expect(await captain.run(() => document.body.innerText, undefined)).not.toContain(TEAM_NAME);
  await captain.close();
});

it("prefetches a team only for its captains, and never into a shared cache", async () => {
  mine.takePrefetched();
  await mine.open(home);
  await mine.settle();
  const asked = mine.takePrefetched();
  // Every tab with players on it, or the checks below would miss some.
  const tabs = ["/availability", "/communications", "/lineup", "/roster", "/schedule"].map((page) => home + page);
  await vi.waitFor(() => {
    asked.push(...mine.takePrefetched());
    expect(asked.map((request) => request.path)).toEqual(expect.arrayContaining(tabs));
  }, { timeout: 10_000 });
  // Ask again for exactly what the browser did, as someone else.
  const ask = async (cookie: string) => {
    const found = [];
    for (const { url, headers } of asked) found.push(await fetch(url, { headers: { ...headers, ...(cookie && { cookie }) } }).then(async (r) => ({ body: await r.text(), cache: r.headers.get("cache-control") })));
    return found.filter((r) => r.body.includes(season.playerName));
  };
  const toCaptain = await ask(season.demoCookie);
  expect(toCaptain.length).toBeGreaterThan(0);
  for (const { cache } of toCaptain) expect(cache).toMatch(/private|no-store/);
  expect(await ask(season.outsiderCookie)).toEqual([]);
  expect(await ask("")).toEqual([]);
});

it("closes the team to someone who is no longer its captain", async () => {
  await theirs.open(home);
  await theirs.settle();
  await mine.open(`${home}/roster`);
  await mine.until("the co-captain", (name) => {
    const link = [...document.querySelectorAll<HTMLElement>('#main a[href*="player="]')].find((a) => a.checkVisibility() && a.innerText.includes(name));
    link?.click();
    return !!link;
  }, CAPTAIN_NAME);
  // Another player's profile is open until theirs arrives.
  await mine.until("their profile", (name) => {
    const form = [...document.querySelectorAll("form")].find((f) => f.querySelector("[name=role]") && f.querySelector<HTMLInputElement>("[name=name]")?.value === name);
    const details = form?.closest("details");
    if (details) details.open = true;
    return !!form?.checkVisibility();
  }, CAPTAIN_NAME);
  // Needed to save, and this captain hasn't got one.
  await type(mine, "[name=ntrp]", "3.0");
  await type(mine, "[name=ratingType]", "C");
  await type(mine, "[name=role]", "player");
  await tap(mine, "Save profile");
  await says(mine, "Profile saved");

  await tab(theirs, "Roster");
  await theirs.until("the team to go away", (team) => !document.body.innerText.includes(team), TEAM_NAME);
});
