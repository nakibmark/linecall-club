import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { openBrowser, type Window } from "./browser";
import { CAPTAIN_NAME, serveSeason, TEAM_NAME } from "./season";

/**
 * Team tabs open from what the nav prefetched (src/lib/tab-cache.ts). These
 * hold back the server's answer to a tap, to see what's on screen without it,
 * then let it through. Two captains share the team: `mine` and `theirs`.
 */

let season: Awaited<ReturnType<typeof serveSeason>>;
let browser: Awaited<ReturnType<typeof openBrowser>>;
let mine: Window;
let theirs: Window;
let home: string;

beforeAll(async () => {
  [season, browser] = await Promise.all([serveSeason("start"), openBrowser()]);
  home = season.pages.team[0];
  mine = await browser.window(season.app.url, season.demoCookie);
  theirs = await browser.window(season.app.url, season.supabase.signedIn());
});
afterAll(async () => {
  await browser?.close();
  await season?.stop();
});
afterEach(async () => {
  await mine.release();
  await theirs.release();
  expect(season.app.log()).toBe("");
});

const heading = (w: Window, starts: string) =>
  w.until(`the heading “${starts}”`, (starts) => [...document.querySelectorAll<HTMLElement>("#main h1")].some((h) => h.checkVisibility() && h.innerText.startsWith(starts)), starts);
const says = (w: Window, words: string) =>
  w.until(`“${words}”`, (words) => [...document.querySelectorAll<HTMLElement>("#main > *")].some((e) => e.checkVisibility() && e.innerText.includes(words)), words);

/** Taps what a person would: a visible link or button with these words, opening More first if a tab is in there. */
const tap = (w: Window, words: string, within = "#main") =>
  w.until(`something to tap called “${words}”`, ({ words, within }) => {
    const all = [...document.querySelectorAll<HTMLElement>(within)].filter((e) => e.checkVisibility());
    const target = all.flatMap((e) => [...e.querySelectorAll<HTMLElement>("a, button, summary")]).find((e) => e.checkVisibility() && (e.innerText.trim().split("\n")[0] === words || e.getAttribute("aria-label")?.startsWith(words)));
    if (!target) all.forEach((e) => e.querySelector<HTMLElement>("details:not([open]) > summary")?.click());
    target?.click();
    return !!target;
  }, { words, within });
const tab = (w: Window, name: string) => tap(w, name, 'nav[aria-label="Team"]');

/** The value of a visible field, by CSS selector. */
const field = (w: Window, selector: string) =>
  w.until(`the field ${selector}`, (selector) => {
    const el = [...document.querySelectorAll<HTMLInputElement>(selector)].find((e) => e.checkVisibility());
    return el && { value: el.value };
  }, selector).then((f) => f && f.value);
const type = (w: Window, selector: string, value: string) =>
  w.until(`the field ${selector}`, ({ selector, value }) => {
    const el = [...document.querySelectorAll<HTMLInputElement>(selector)].find((e) => e.checkVisibility());
    // Until React has taken over the page, it wouldn't notice.
    if (!el || !Object.keys(el).some((k) => k.startsWith("__reactProps"))) return false;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")?.set?.call(el, value);
    for (const event of ["input", "change"]) el.dispatchEvent(new Event(event, { bubbles: true }));
    return true;
  }, { selector, value });
/** A co-captain saves one form, on a page of its own. */
async function theySave(page: string, values: Record<string, string>, button: string, done: string) {
  await theirs.open(page);
  for (const [selector, value] of Object.entries(values)) await type(theirs, selector, value);
  await tap(theirs, button);
  await says(theirs, done);
}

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
    expect(captain.held()).toBeGreaterThan(0);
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
  expect(mine.held()).toBeGreaterThan(0);
});

it("updates scores a co-captain entered, but not one being typed", async () => {
  const match = `${home}/lineup/${season.lastMatch.id}`;
  const comeBack = () => mine.run((to) => (window as unknown as { next: { router: { push(to: string): void } } }).next.router.push(to), match);
  await mine.open(match);
  const before = await field(mine, '[name="outcome:S1"]');
  const after = before === "won" ? "lost" : "won";
  await tab(mine, "Overview");
  await heading(mine, "Sample Team");
  await theySave(match, { '[name="outcome:S1"]': after, '[name="score:S1"]': "7-5 7-5" }, "Save results", "Saved");
  await comeBack();
  await mine.until("their score", () => [...document.querySelectorAll<HTMLInputElement>('[name="score:S1"]')].some((e) => e.checkVisibility() && e.value === "7-5 7-5"), undefined);
  expect(await field(mine, '[name="outcome:S1"]')).toBe(after);

  await type(mine, '[name="score:S1"]', "6-0 6-0");
  await tab(mine, "Overview");
  await heading(mine, "Sample Team");
  await theySave(match, { '[name="score:S1"]': "7-6 7-6", '[name="score:S2"]': "6-1 6-1" }, "Save results", "Saved");
  await comeBack();
  await mine.until("their other score", () => [...document.querySelectorAll<HTMLInputElement>('[name="score:S2"]')].some((e) => e.checkVisibility() && e.value === "6-1 6-1"), undefined);
  expect(await field(mine, '[name="score:S1"]')).toBe("6-0 6-0");
});

it("shows notes a co-captain saved instead of calling the old ones unsaved", async () => {
  await mine.open(`${home}/roster`);
  const player = await mine.until("a player", () => document.querySelector<HTMLAnchorElement>('#main a[href*="player="]')?.getAttribute("href"), undefined);
  const openPlayer = () => mine.until("the player", (to) => {
    const link = [...document.querySelectorAll<HTMLElement>("#main a")].find((a) => a.checkVisibility() && a.getAttribute("href") === to);
    link?.click();
    return !!link;
  }, player);
  await openPlayer();
  expect(await field(mine, "#notes")).toBe("");
  await tab(mine, "Overview");
  await heading(mine, "Sample Team");
  await theySave(String(player), { "#notes": "Plays the ad side" }, "Save notes", "Notes saved");
  await tab(mine, "Roster");
  await heading(mine, "Roster");
  await openPlayer();
  await mine.until("their notes", () => [...document.querySelectorAll<HTMLTextAreaElement>("#notes")].some((e) => e.checkVisibility() && e.value === "Plays the ad side"), undefined);
  expect(await mine.text()).not.toContain("Not saved yet");
});

it("swaps in a co-captain's change, and keeps lineup edits made on top of it", async () => {
  // Without the published match, the next lineup is one that can just be saved.
  await theirs.open(`${home}/schedule`);
  await tap(theirs, "Edit");
  await type(theirs, "[name=status]", "cancelled");
  await tap(theirs, "Save changes");
  await says(theirs, "Saved");

  await mine.open(home);
  await mine.settle();
  await theirs.open(`${home}/lineup`);
  await tap(theirs, "Suggest lineup");
  await tap(theirs, "Fair rotation");
  await tap(theirs, "Save draft");
  await says(theirs, "Lineup saved");

  // The match's own page is new to this window, so it has what they saved.
  await tap(mine, "Build lineup");
  await says(mine, "Draft saved");
  await tap(mine, "Remove");
  await says(mine, "Unsaved changes");
  const edited = (await mine.text()).match(/\d of 8 spots filled · Unsaved changes/)?.[0];
  expect(edited).toBeDefined();
  await tab(mine, "Overview");
  await heading(mine, "Sample Team");

  // The tab was prefetched before they saved.
  mine.hold();
  await tab(mine, "Lineups");
  await says(mine, "0 of 8 spots filled");
  await mine.release();
  await says(mine, String(edited));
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
