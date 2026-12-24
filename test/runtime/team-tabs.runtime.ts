import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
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
  // One after the other, so whichever started is stopped if the other can't.
  browser = await openBrowser();
  season = await serveSeason("start");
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
    // Only a script that empties a date field confuses Safari (see `recheck` in forms.tsx), not a person.
    el.setCustomValidity("");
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

it("keeps a demoted player demoted when another captain saves a status note", async () => {
  const editFirst = async (w: Window) => {
    await w.open(`${home}/roster`);
    await heading(w, "Roster");
    await tap(w, "Edit profile info");
  };
  const waitForDemotion = (w: Window) =>
    w.until("the player role in the profile", () => document.querySelector("#player-detail")?.textContent?.includes("player · prefers"), undefined);

  await editFirst(theirs);
  await type(theirs, "#f-role", "co-captain");
  await tap(theirs, "Save profile");
  await says(theirs, "Profile saved");

  await mine.open(home);
  await mine.settle();
  await type(theirs, "#f-role", "player");
  await tap(theirs, "Save profile");
  await waitForDemotion(theirs);

  await tab(mine, "Roster");
  await heading(mine, "Roster");
  await waitForDemotion(mine);
  await mine.settle();
  await tap(mine, "Edit profile info");
  await type(mine, "#f-status", "Back Tuesday");
  await tap(mine, "Save profile");
  await says(mine, "Profile saved");

  await editFirst(theirs);
  expect(await field(theirs, "#f-status")).toBe("Back Tuesday");
  expect(await field(theirs, "#f-role")).toBe("player");
});

it("shows the first rating a co-captain gave a player, not the lowest on the list", async () => {
  await mine.open(`${home}/roster`);
  const unrated = await mine.until("the co-captain", (name) =>
    [...document.querySelectorAll<HTMLElement>('#main a[href*="player="]')].find((a) => a.innerText.includes(name))?.getAttribute("href"), CAPTAIN_NAME);
  const profile = String(unrated).split("#")[0];
  await mine.open(profile);
  await tap(mine, "Edit profile info");
  expect(await field(mine, "#f-ntrp")).toBe("");
  await tab(mine, "Overview");
  await heading(mine, "Sample Team");

  await theirs.open(profile);
  await tap(theirs, "Edit profile info");
  await type(theirs, "#f-ntrp", "3.5");
  await tap(theirs, "Save profile");
  await says(theirs, "Profile saved");

  await mine.run((to) => (window as unknown as { next: { router: { push(to: string): void } } }).next.router.push(to), profile);
  await heading(mine, "Roster");
  await mine.settle();
  expect(await field(mine, "#f-ntrp")).toBe("3.5");
});

/** Waits for a visible field to hold this, for changes that arrive after the page opens. */
const holds = (w: Window, selector: string, value: string) =>
  w.until(`${selector} to hold “${value}”`, ({ selector, value }) =>
    [...document.querySelectorAll<HTMLInputElement>(selector)].some((e) => e.checkVisibility() && e.value === value), { selector, value });
async function editProfile(w: Window) {
  await w.open(`${home}/roster`);
  await heading(w, "Roster");
  await tap(w, "Edit profile info");
}
/** Fills in the open profile and taps Save, but keeps the request from leaving until `release`. */
async function saveProfileHeld(w: Window, values: Record<string, string>) {
  for (const [selector, value] of Object.entries(values)) await type(w, selector, value);
  w.hold("action");
  await tap(w, "Save profile");
  await vi.waitFor(() => expect(w.held()).toBe(1));
}

it("follows a co-captain's change to a phone and UTR that were stored differently than typed", async () => {
  await editProfile(mine);
  await type(mine, "#f-phone", "860-555-0199");
  await type(mine, "#f-utr", "6.80");
  await type(mine, "#f-email", "  BETH@EXAMPLE.COM  ");
  await tap(mine, "Save profile");
  await says(mine, "Profile saved");
  expect(await field(mine, "#f-phone")).toBe("+18605550199");
  expect(await field(mine, "#f-utr")).toBe("6.8");
  expect(await field(mine, "#f-email")).toBe("beth@example.com");

  // Stored as what's already there, so nothing new comes back from the server.
  await saveProfileHeld(mine, { "#f-utr": "6.80" });
  await mine.release();
  await says(mine, "Profile saved");
  expect(await field(mine, "#f-utr")).toBe("6.8");

  await mine.settle();
  await tab(mine, "Overview");
  await heading(mine, "Sample Team");
  await editProfile(theirs);
  await type(theirs, "#f-phone", "+18605550188");
  await type(theirs, "#f-utr", "7.2");
  await tap(theirs, "Save profile");
  await says(theirs, "Profile saved");

  await tab(mine, "Roster");
  await heading(mine, "Roster");
  await holds(mine, "#f-phone", "+18605550188");
  await holds(mine, "#f-utr", "7.2");
  await type(mine, "#f-status", "Wrist sore");
  await tap(mine, "Save profile");
  await says(mine, "Profile saved");

  await editProfile(theirs);
  expect(await field(theirs, "#f-status")).toBe("Wrist sore");
  expect(await field(theirs, "#f-phone")).toBe("+18605550188");
  expect(await field(theirs, "#f-utr")).toBe("7.2");
});

it("keeps what was typed while a save was on its way", async () => {
  await editProfile(mine);
  const status = await field(mine, "#f-status");
  await saveProfileHeld(mine, { "#f-phone": "860-555-0191", "#f-utr": "6.40", "#f-status": "Back Friday" });
  await type(mine, "#f-phone", "860-555-0177");
  // Putting back what was there before the save is an edit too.
  await type(mine, "#f-status", String(status));
  await mine.release();
  await says(mine, "Profile saved");
  expect(await field(mine, "#f-utr")).toBe("6.4");
  expect(await field(mine, "#f-phone")).toBe("860-555-0177");
  expect(await field(mine, "#f-status")).toBe(status);

  await mine.settle();
  await tab(mine, "Overview");
  await heading(mine, "Sample Team");
  await editProfile(theirs);
  await type(theirs, "#f-phone", "+18605550166");
  await type(theirs, "#f-utr", "7.5");
  await type(theirs, "#f-status", "Back Monday");
  await tap(theirs, "Save profile");
  await says(theirs, "Profile saved");

  await tab(mine, "Roster");
  await heading(mine, "Roster");
  await holds(mine, "#f-utr", "7.5");
  expect(await field(mine, "#f-phone")).toBe("860-555-0177");
  expect(await field(mine, "#f-status")).toBe(status);
});

it("shows what was stored after leaving the tab while a save was on its way", async () => {
  await editProfile(mine);
  await mine.settle();
  await saveProfileHeld(mine, { "#f-phone": "860-555-0144", "#f-utr": "5.50" });
  await tab(mine, "Overview");
  await mine.release();
  await heading(mine, "Sample Team");
  await mine.settle();
  await tab(mine, "Roster");
  await heading(mine, "Roster");
  await holds(mine, "#f-phone", "+18605550144");
  await holds(mine, "#f-utr", "5.5");
  await mine.settle();
  expect(await field(mine, "#f-phone")).toBe("+18605550144");
  expect(await field(mine, "#f-utr")).toBe("5.5");
});

it("keeps scores typed before and after a save that failed", async () => {
  const match = `${home}/lineup/${season.lastMatch.id}`;
  await mine.open(match);
  await type(mine, '[name="score:S1"]', "not-a-score");
  await type(mine, '[name="score:S2"]', " 6-2 6-2 ");
  await tap(mine, "Save results");
  await says(mine, "S1: enter the score");
  expect(await field(mine, '[name="score:S1"]')).toBe("not-a-score");
  await type(mine, '[name="score:S1"]', " 6-4 6-4 ");

  await tab(mine, "Overview");
  await heading(mine, "Sample Team");
  await theySave(match, { '[name="score:S1"]': "7-5 6-3", '[name="score:S2"]': "6-1 6-0", '[name="score:D1"]': "6-3 6-4" }, "Save results", "Saved");
  await mine.run((to) => (window as unknown as { next: { router: { push(to: string): void } } }).next.router.push(to), match);
  await holds(mine, '[name="score:D1"]', "6-3 6-4");
  expect(await field(mine, '[name="score:S1"]')).toBe(" 6-4 6-4 ");
  expect(await field(mine, '[name="score:S2"]')).toBe(" 6-2 6-2 ");

  await tap(mine, "Save results");
  await says(mine, "Saved results");
  expect(await field(mine, '[name="score:S1"]')).toBe("6-4 6-4");
  expect(await field(mine, '[name="score:S2"]')).toBe("6-2 6-2");
});

it("keeps both removals when editing the same lineup through the tab and Overview", async () => {
  await mine.open(`${home}/lineup`);
  await heading(mine, "Lineup vs");
  await mine.settle();
  await tap(mine, "Edit lineup");
  await tap(mine, "Remove");
  await says(mine, "7 of 8 spots filled · Unsaved changes");

  await tab(mine, "Overview");
  await heading(mine, "Sample Team");
  await tap(mine, "Open lineup");
  await says(mine, "7 of 8 spots filled · Unsaved changes");
  await tap(mine, "Remove");
  await says(mine, "6 of 8 spots filled · Unsaved changes");

  await tab(mine, "Lineups");
  await mine.settle();
  await heading(mine, "Lineup vs");
  expect(await mine.text()).toContain("6 of 8 spots filled · Unsaved changes");

  // Undo goes back through both, and the other page follows.
  await tap(mine, "Undo");
  await says(mine, "7 of 8 spots filled · Unsaved changes");
  await tap(mine, "Undo");
  await says(mine, "8 of 8 spots filled · Version");
  await tap(mine, "Stop editing");
  await tab(mine, "Overview");
  await heading(mine, "Sample Team");
  await tap(mine, "Open lineup");
  await heading(mine, "Lineup vs");
  await mine.settle();
  expect(await mine.text()).toContain("8 of 8 spots filled · Version");
  expect(await mine.text()).toContain("Edit lineup");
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

describe("editing an event two captains have open", () => {
  let edit: string;
  beforeAll(() => {
    edit = `${home}/schedule?edit=${season.laterMatch.id}`;
  });
  const theyChange = (values: Record<string, string>) => theySave(edit, values, "Save changes", "Saved");
  const leave = async () => {
    await tab(mine, "Overview");
    await heading(mine, "Sample Team");
  };
  const comeBack = async () => {
    await mine.run((to) => (window as unknown as { next: { router: { push(to: string): void } } }).next.router.push(to), edit);
    await heading(mine, "Schedule");
    await mine.settle();
  };
  const values = async (w: Window, ...names: string[]) => {
    const found: Record<string, string | undefined> = {};
    for (const name of names) found[name] = await field(w, `[name=${name}]`);
    return found;
  };
  /** What a captain opening it now would see. */
  const stored = async (...names: string[]) => {
    await theirs.open(edit);
    return values(theirs, ...names);
  };
  const pickType = (w: Window, kind: string) =>
    w.until(`the type ${kind}`, (kind) => {
      const el = [...document.querySelectorAll<HTMLElement>(`[name=kind][value=${kind}]`)].find((e) => e.closest("form")?.checkVisibility());
      if (!el || !Object.keys(el).some((k) => k.startsWith("__reactProps"))) return false;
      el.click();
      return true;
    }, kind);
  const CONFLICT = "Someone else changed this event while you were editing it";

  it("shows their change on coming back, and saves on top of it", async () => {
    await mine.open(edit);
    const { startsAt } = await values(mine, "startsAt");
    const moved = { startsAt: `${String(startsAt).slice(0, 11)}09:00`, endsAt: `${String(startsAt).slice(0, 11)}12:15`, venue: "Eastside Indoor", opponent: "New Rivals", homeAway: "away", stage: "district", price: "18.5" };
    await leave();
    await theyChange(Object.fromEntries(Object.entries(moved).map(([name, value]) => [`[name=${name}]`, value])));
    await comeBack();
    expect(await values(mine, ...Object.keys(moved))).toEqual(moved);
    expect(await mine.text()).not.toContain(CONFLICT);
    await type(mine, "[name=notes]", "Bring water");
    await tap(mine, "Save changes");
    await says(mine, "Saved");
    expect(await stored(...Object.keys(moved), "notes")).toEqual({ ...moved, notes: "Bring water" });
  });

  it("follows a new type, and the end they chose for it", async () => {
    await mine.open(edit);
    const { startsAt } = await values(mine, "startsAt");
    const at = (time: string) => String(startsAt).slice(0, 11) + time;
    await leave();
    await theirs.open(edit);
    await pickType(theirs, "practice");
    for (const [name, value] of Object.entries({ startsAt: at("10:00"), endsAt: at("11:30"), title: "Serve practice" })) await type(theirs, `[name=${name}]`, value);
    await tap(theirs, "Save changes");
    await says(theirs, "Saved");
    await comeBack();
    expect(await values(mine, "title", "endsAt")).toEqual({ title: "Serve practice", endsAt: at("11:30") });
    // The usual length for a practice moves with the start. Their own choice of end doesn't.
    await type(mine, "[name=startsAt]", at("13:00"));
    expect(await field(mine, "[name=endsAt]")).toBe(at("14:30"));
    await type(mine, "[name=endsAt]", at("17:00"));
    await type(mine, "[name=startsAt]", at("14:00"));
    expect(await field(mine, "[name=endsAt]")).toBe(at("17:00"));
    // Trying another type doesn't lose what was typed for this one.
    await type(mine, "[name=title]", "Return practice");
    await pickType(mine, "match");
    await field(mine, "[name=opponent]");
    await pickType(mine, "practice");
    expect(await field(mine, "[name=title]")).toBe("Return practice");
  });

  it("keeps edits that aren't saved, and lets the captain save them on top of theirs", async () => {
    await mine.open(edit);
    await type(mine, "[name=notes]", "Courts 3 and 4");
    await leave();
    await theyChange({ "[name=venue]": "Riverfront" });
    await comeBack();
    await says(mine, CONFLICT);
    expect(await values(mine, "notes", "venue")).toEqual({ notes: "Courts 3 and 4", venue: "Riverfront" });
    await tap(mine, "Keep my edits");
    await tap(mine, "Save changes");
    await says(mine, "Saved");
    expect(await stored("notes", "venue")).toEqual({ notes: "Courts 3 and 4", venue: "Riverfront" });
  });

  it("won't save over a change made while the form was open, and offers theirs instead", async () => {
    await mine.open(edit);
    await type(mine, "[name=venue]", "My club");
    await theyChange({ "[name=venue]": "Their club" });
    await tap(mine, "Save changes");
    await says(mine, "Nothing was saved because the event changed first");
    await says(mine, CONFLICT);
    expect(await field(mine, "[name=venue]")).toBe("My club");
    expect(await stored("venue")).toEqual({ venue: "Their club" });
    await tap(mine, "Use their version");
    expect(await field(mine, "[name=venue]")).toBe("Their club");
    expect(await mine.text()).not.toContain("Nothing was saved");
    await type(mine, "[name=notes]", "Gate code 12");
    await tap(mine, "Save changes");
    await says(mine, "Saved");
    expect(await stored("venue", "notes")).toEqual({ venue: "Their club", notes: "Gate code 12" });
  });

  it("still saves after following an end time their co-captain took out", async () => {
    await theyChange({ "[name=endsAt]": "2031-05-10T21:00" });
    await mine.open(edit);
    expect(await field(mine, "[name=endsAt]")).toBe("2031-05-10T21:00");
    await leave();
    await theyChange({ "[name=endsAt]": "" });
    await comeBack();
    expect(await field(mine, "[name=endsAt]")).toBe("");
    await type(mine, "[name=notes]", "Until dark");
    await tap(mine, "Save changes");
    await says(mine, "Saved");
    expect(await stored("endsAt", "notes")).toEqual({ endsAt: "", notes: "Until dark" });
  });

  it("notices what was typed before the page was ready, and a half-typed date", async () => {
    const half = "[name=endsAt]";
    const edits = [
      // No events, like typing before React has taken over.
      () => mine.run(() => { document.querySelector<HTMLInputElement>("[name=priceNote]")!.value = "Typed early"; }, undefined),
      async () => {
        await type(mine, half, "");
        await tap(mine, "Save changes");
        await says(mine, "Saved");
        await mine.run((half) => document.querySelector<HTMLElement>(half)?.focus(), half);
        // Firefox waits for the second digit of a month before it counts one.
        await mine.press("12");
        expect(await mine.run((half) => document.querySelector<HTMLInputElement>(half)?.validity.badInput, half)).toBe(true);
      },
    ];
    for (const [i, makeEdit] of edits.entries()) {
      await mine.open(edit);
      await field(mine, half);
      await mine.settle();
      await makeEdit();
      await leave();
      const { startsAt } = await stored("startsAt");
      await theyChange({ "[name=venue]": `Club ${i}`, [half]: `${String(startsAt).slice(0, 11)}23:00` });
      await comeBack();
      await says(mine, CONFLICT);
    }
    expect(await field(mine, half)).toBe("");
    expect(await mine.run((half) => [...document.querySelectorAll<HTMLInputElement>(half)].find((e) => e.checkVisibility())?.validity.badInput, half)).toBe(true);
  });

  it("tidies up what was saved without calling it someone else's change", async () => {
    await mine.open(edit);
    await type(mine, "[name=venue]", "  Tidy club ");
    await type(mine, "[name=price]", "$15.00");
    await tap(mine, "Save changes");
    await says(mine, "Saved");
    await mine.settle();
    expect(await values(mine, "venue", "price")).toEqual({ venue: "Tidy club", price: "15" });
    expect(await mine.text()).not.toContain(CONFLICT);
    // Coming back isn't another result: it leaves new typing alone.
    await type(mine, "[name=notes]", "Not saved yet");
    await leave();
    await comeBack();
    expect(await field(mine, "[name=notes]")).toBe("Not saved yet");
    await tap(mine, "Save changes");
    await says(mine, "Saved");
    expect(await stored("notes")).toEqual({ notes: "Not saved yet" });
  });

  it("adds an event, keeps it open when it moves out of the filter, and deletes it", async () => {
    const add = `${home}/schedule?add=practice`;
    await mine.open(add);
    const day = "2031-05-10T";
    await type(mine, "[name=startsAt]", `${day}18:00`);
    expect(await field(mine, "[name=endsAt]")).toBe(`${day}19:30`);
    await type(mine, "[name=title]", "One-off practice");
    await tap(mine, "Add event");
    await says(mine, "Added the practice");
    expect(await values(mine, "title", "startsAt", "endsAt")).toEqual({ title: "", startsAt: "", endsAt: "" });
    // The next one isn't emptied by coming back to the result of the last.
    await type(mine, "[name=title]", "Another practice");
    await leave();
    await mine.run((to) => (window as unknown as { next: { router: { push(to: string): void } } }).next.router.push(to), add);
    await heading(mine, "Schedule");
    await mine.settle();
    expect(await field(mine, "[name=title]")).toBe("Another practice");

    await mine.open(`${home}/schedule`);
    const to = await mine.until("the new practice", () =>
      [...document.querySelectorAll<HTMLElement>("#main li")].find((li) => li.innerText.includes("One-off practice"))?.querySelector<HTMLAnchorElement>('a[href*="edit="]')?.getAttribute("href"), undefined);
    await mine.open(String(to));
    await type(mine, "[name=startsAt]", "2020-05-10T18:00");
    await tap(mine, "Save changes");
    await says(mine, "Saved");
    await mine.settle();
    expect(await field(mine, "[name=startsAt]")).toBe("2020-05-10T18:00");
    await tap(mine, "Delete event");
    await mine.until("the practice to go", () => !document.querySelector("#main")?.textContent?.includes("One-off practice"), undefined);
  });
});

describe("a message two captains are writing", () => {
  const EMAIL = "#compose [name=channels][value=email]";
  const TEXTS = "#compose [name=channels][value=sms]";
  const goTo = (w: Window, to: string) =>
    w.run((to) => (window as unknown as { next: { router: { push(to: string): void } } }).next.router.push(to), to);
  const ticked = (w: Window, box: string) =>
    w.until(`the box ${box}`, (box) => {
      const el = [...document.querySelectorAll<HTMLInputElement>(box)].find((e) => e.checkVisibility());
      return el && { on: el.checked };
    }, box).then((el) => el?.on);
  const tick = async (w: Window, box: string, on: boolean) => {
    if ((await ticked(w, box)) !== on) await w.run((box) => [...document.querySelectorAll<HTMLElement>(box)].find((e) => e.checkVisibility())?.click(), box);
  };
  const composer = (w: Window) =>
    w.run(() => {
      const shown = [...document.querySelectorAll<HTMLElement>("#compose")].find((e) => e.checkVisibility());
      // Firefox leaves the choices of a drop-down out of innerText.
      return [shown?.innerText, ...[...(shown?.querySelectorAll("option") ?? [])].map((o) => o.text)].join("\n");
    }, undefined);
  const composerSays = (w: Window, words: string) =>
    w.until(`the composer to say “${words}”`, (words) =>
      [...document.querySelectorAll<HTMLElement>("#compose")].some((e) => e.checkVisibility() && e.innerText.includes(words)), words);
  /** Presses the review's own button, which goes on to say when or to how many. */
  const confirm = (w: Window, starts: string) =>
    w.until(`the button “${starts}…”`, (starts) => {
      const button = [...document.querySelectorAll<HTMLElement>("#compose button")].find((e) => e.checkVisibility() && e.innerText.trim().startsWith(starts));
      button?.click();
      return !!button;
    }, starts);
  const leave = async (w: Window) => {
    await tab(w, "Overview");
    await heading(w, "Sample Team");
  };
  /** The co-captain starts a draft. Returns the page that edits it. */
  async function theyStart(kind: string, values: Record<string, string>) {
    await theySave(`${home}/communications?new=${kind}`, values, "Save draft", "Draft saved");
    return String(await theirs.until("the draft", (title) =>
      [...document.querySelectorAll<HTMLElement>("#main li")].find((li) => li.checkVisibility() && li.innerText.includes(title))
        ?.querySelector('a[href*="edit="]')?.getAttribute("href")?.split("#")[0], values["#b-title"]));
  }
  const theyEdit = (draft: string, values: Record<string, string>) => theySave(draft, values, "Save draft", "Draft saved");
  const CONFLICT = "Someone else changed this message while you were editing it";
  const REFUSED = "Nothing was saved or sent because the message changed first";

  it("follows their changes, and won't save over them", async () => {
    const draft = await theyStart("survey", {
      "#b-title": "Practice night v1", "#b-body": "Line 1\nLine 2", "#b-options": "Tuesday\nWednesday", "#b-when": "2027-06-15T18:00",
    });
    await mine.open(draft);
    expect(await field(mine, "#b-body")).toBe("Line 1\nLine 2");
    const texts = await ticked(mine, TEXTS);
    await leave(mine);

    await theirs.open(draft);
    await tick(theirs, TEXTS, !texts);
    for (const [selector, value] of Object.entries({
      "#b-title": "Practice night v2", "#b-body": "Line 3\nLine 4", "#b-options": "Thursday\nFriday", "#b-when": "2027-06-16T19:00",
    })) await type(theirs, selector, value);
    await tap(theirs, "Save draft");
    await says(theirs, "Draft saved");

    await goTo(mine, draft);
    await holds(mine, "#b-title", "Practice night v2");
    expect(await field(mine, "#b-body")).toBe("Line 3\nLine 4");
    expect(await field(mine, "#b-options")).toBe("Thursday\nFriday");
    expect(await field(mine, "#b-when")).toBe("2027-06-16T19:00");
    expect(await ticked(mine, TEXTS)).toBe(!texts);

    // With an edit of their own waiting, the rest still follows.
    await type(mine, "#b-body", "Not saved yet");
    await leave(mine);
    await theyEdit(draft, { "#b-title": "Practice night v3", "#b-body": "Line 5", "#b-options": "Saturday\nSunday" });
    await goTo(mine, draft);
    await holds(mine, "#b-title", "Practice night v3");
    expect(await field(mine, "#b-options")).toBe("Saturday\nSunday");
    expect(await field(mine, "#b-body")).toBe("Not saved yet");

    // Nothing to save or send with until they've chosen.
    await composerSays(mine, CONFLICT);
    expect(await composer(mine)).not.toMatch(/Save draft|Review/);
    await theirs.open(draft);
    expect(await field(theirs, "#b-body")).toBe("Line 5");
    await tap(mine, "Keep my edits");
    await tap(mine, "Save draft");
    await says(mine, "Draft saved");
    await theirs.open(draft);
    expect(await field(theirs, "#b-title")).toBe("Practice night v3");
    expect(await field(theirs, "#b-body")).toBe("Not saved yet");
  });

  it("refuses to save or send over a change made while it was open, and offers theirs", async () => {
    const draft = await theyStart("announcement", { "#b-title": "Parking v1", "#b-body": "Use the back lot" });
    await mine.open(draft);
    await type(mine, "#b-body", "Not saved yet");
    await theyEdit(draft, { "#b-title": "Parking v2", "#b-body": "Use the front lot" });
    await tap(mine, "Save draft");
    await says(mine, REFUSED);
    await composerSays(mine, CONFLICT);
    expect(await field(mine, "#b-body")).toBe("Not saved yet");
    await tap(mine, "Use their version");
    await holds(mine, "#b-body", "Use the front lot");
    expect(await composer(mine)).not.toContain(REFUSED);

    // With no edits there's nothing to choose, but it still isn't sent before they've seen it.
    await tap(mine, "Review", "#compose");
    await composerSays(mine, "Goes to");
    await theyEdit(draft, { "#b-body": "Use the side lot" });
    await confirm(mine, "Send now to");
    await says(mine, REFUSED);
    await holds(mine, "#b-body", "Use the side lot");
    expect(await composer(mine)).not.toContain(CONFLICT);
    await tap(mine, "Review", "#compose");
    await composerSays(mine, "Use the side lot");
    await confirm(mine, "Send now to");
    await says(mine, "Message deliveries");
  });

  it("keeps what was typed when the message has already gone out", async () => {
    const draft = await theyStart("announcement", { "#b-title": "Rain plan", "#b-body": "We play indoors" });
    await mine.open(draft);
    await type(mine, "#b-body", "Not saved yet");
    await theirs.open(`${draft}&review=1`);
    await composerSays(theirs, "Goes to");
    await confirm(theirs, "Send now to");
    await says(theirs, "Message deliveries");
    await tap(mine, "Save draft");
    await says(mine, "This message changed or was already sent");
    expect(await field(mine, "#b-body")).toBe("Not saved yet");
  });

  it("saves changes made to what they saved, more than once", async () => {
    const draft = await theyStart("newsletter", { "#b-title": "Weekly v1", "#b-body": "Hello" });
    const schedule = "#compose [name=includeSchedule]";
    await mine.open(draft);
    expect(await ticked(mine, schedule)).toBe(true);
    await leave(mine);
    await theirs.open(draft);
    await tick(theirs, schedule, false);
    await type(theirs, "#b-title", "Weekly v2");
    await tap(theirs, "Save draft");
    await says(theirs, "Draft saved");

    await goTo(mine, draft);
    await holds(mine, "#b-title", "Weekly v2");
    expect(await ticked(mine, schedule)).toBe(false);
    for (const title of ["Weekly v3", "Weekly v4"]) {
      await type(mine, "#b-title", title);
      await leave(mine);
      await goTo(mine, draft);
      await holds(mine, "#b-title", title);
      await tap(mine, "Save draft");
      await says(mine, "Draft saved");
      await goTo(mine, draft);
      await holds(mine, "#b-title", title);
    }
    expect(await ticked(mine, schedule)).toBe(false);
  });

  it("reviews and sends what they saved last", async () => {
    const draft = await theyStart("announcement", { "#b-title": "Court change v1", "#b-body": "Play on court 2" });
    const review = `${draft}&review=1`;
    await mine.open(review);
    await composerSays(mine, "Goes to");
    expect(await composer(mine)).toContain("Play on court 2");
    await leave(mine);
    await theyEdit(draft, { "#b-title": "Court change v2", "#b-body": "Play on court 7" });

    // The old review shows at first. Once the change arrives, so does a new one.
    mine.hold();
    await goTo(mine, review);
    await composerSays(mine, "Court change v1");
    await vi.waitFor(() => expect(mine.held()).toBeGreaterThan(0));
    await mine.release();
    await composerSays(mine, "Court change v2");
    expect(await composer(mine)).toContain("Play on court 7");
    expect(await composer(mine)).not.toContain("v1");
    await confirm(mine, "Send now to");
    await says(mine, "Message deliveries");
    expect(await mine.text()).toMatch(/sent · Court change v2/i);
  });

  it("still opens the review after leaving while it was loading", async () => {
    const draft = await theyStart("announcement", { "#b-title": "Bring water", "#b-body": "It will be hot" });
    await mine.open(draft);
    await mine.settle();
    await mine.run(() => {
      [...document.querySelectorAll<HTMLElement>("#compose [data-review]")].find((e) => e.checkVisibility())?.click();
      document.querySelector<HTMLElement>('nav[aria-label="Team"] a')?.click();
    }, undefined);
    await heading(mine, "Sample Team");
    await goTo(mine, `${draft}&review=1`);
    await composerSays(mine, "Goes to");
    expect(await composer(mine)).toContain("It will be hot");
    await tap(mine, "Edit", "#compose");
    await type(mine, "#b-body", "It will be cold");
    await tap(mine, "Save draft");
    await says(mine, "Draft saved");
  });

  it("reviews and sends a change that arrives while the review is loading", async () => {
    const draft = await theyStart("announcement", { "#b-title": "Bring balls v1", "#b-body": "One can each" });
    await mine.open(draft);
    await mine.settle();
    await leave(mine);
    await theyEdit(draft, { "#b-title": "Bring balls v2", "#b-body": "Two cans each" });

    // The old draft shows, its review is asked for, and only then does the change arrive.
    mine.hold("open");
    await goTo(mine, draft);
    await holds(mine, "#b-title", "Bring balls v1");
    await vi.waitFor(() => expect(mine.held()).toBe(1));
    mine.hold("action");
    await tap(mine, "Review", "#compose");
    await vi.waitFor(() => expect(mine.held()).toBe(2));
    await mine.releaseOldest();
    await says(mine, "Bring balls v2");
    await mine.release();

    // A review of the old draft isn't shown for the new one.
    await holds(mine, "#b-body", "Two cans each");
    await tap(mine, "Review", "#compose");
    await composerSays(mine, "Two cans each");
    await confirm(mine, "Send now to");
    await says(mine, "Message deliveries");
    expect(await mine.text()).toMatch(/sent · Bring balls v2/i);
  });

  it("goes back to the editing they left, not to a review", async () => {
    const draft = await theyStart("announcement", { "#b-title": "Practice moved v1", "#b-body": "Court 1" });
    const review = `${draft}&review=1`;
    await mine.open(review);
    await composerSays(mine, "Goes to");
    await tap(mine, "Edit", "#compose");
    await type(mine, "#b-body", "Not saved yet");
    await leave(mine);
    await theyEdit(draft, { "#b-title": "Practice moved v2", "#b-body": "Court 8" });

    await goTo(mine, review);
    await holds(mine, "#b-title", "Practice moved v2");
    await mine.settle();
    expect(await field(mine, "#b-body")).toBe("Not saved yet");
    await composerSays(mine, CONFLICT);
  });

  it("follows the event they chose, and never swaps a cancelled one for the next", async () => {
    await theirs.open(`${home}/communications?new=rsvp`);
    const events = await theirs.until("the events", () => [...document.querySelectorAll<HTMLOptionElement>("#b-event option")].map((o) => o.value), undefined);
    const [first, last] = [events[0], events.at(-1)!];
    expect(first).not.toBe(last);
    const draft = await theyStart("rsvp", { "#b-title": "Can you make it", "#b-event": first });
    await mine.open(draft);
    expect(await field(mine, "#b-event")).toBe(first);
    await leave(mine);
    await theyEdit(draft, { "#b-event": last });
    await goTo(mine, draft);
    await holds(mine, "#b-event", last);
    await leave(mine);

    await theySave(`${home}/schedule?edit=${last}`, { "[name=status]": "cancelled" }, "Save changes", "Saved");
    await goTo(mine, draft);
    await holds(mine, "#b-event", "");
    expect(await composer(mine)).toContain("Choose another event");

    // The same for one picked here but not saved.
    const picked = events.at(-2)!;
    await type(mine, "#b-event", picked);
    await leave(mine);
    await theySave(`${home}/schedule?edit=${picked}`, { "[name=status]": "cancelled" }, "Save changes", "Saved");
    await goTo(mine, draft);
    await holds(mine, "#b-event", "");
  });

  it("starts a new one with the default channels they saved, unless changed here", async () => {
    const defaults = async (email: boolean, texts: boolean) => {
      await theirs.open(`${home}/communications`);
      await tick(theirs, "aside [name=channels][value=email]", email);
      await tick(theirs, "aside [name=channels][value=sms]", texts);
      await tap(theirs, "Save default channels");
      await says(theirs, "Default channels saved");
    };
    const write = `${home}/communications?new=announcement`;
    await defaults(true, true);
    await mine.open(write);
    expect(await ticked(mine, TEXTS)).toBe(true);
    await leave(mine);
    await defaults(true, false);
    await goTo(mine, write);
    await mine.until("Text to be off", (box) => [...document.querySelectorAll<HTMLInputElement>(box)].some((e) => e.checkVisibility() && !e.checked), TEXTS);
    expect(await ticked(mine, EMAIL)).toBe(true);

    await tick(mine, EMAIL, false);
    await leave(mine);
    await defaults(true, true);
    await goTo(mine, write);
    await mine.until("Text to be on", (box) => [...document.querySelectorAll<HTMLInputElement>(box)].some((e) => e.checkVisibility() && e.checked), TEXTS);
    expect(await ticked(mine, EMAIL)).toBe(false);
  });
});

it("keeps an unsaved score out of a different match when the last match changes", async () => {
  const ended = await serveSeason("start", { ended: true });
  const team = ended.pages.team[0];
  const score = '[name="score:S1"]';
  const captain = await browser.window(ended.app.url, ended.demoCookie);
  const other = await browser.window(ended.app.url, ended.supabase.signedIn());
  try {
    await captain.open(`${team}/lineup`);
    await heading(captain, "Lineup vs Sample Team C");
    await type(captain, score, "6-0 6-0");
    await tab(captain, "Overview");
    await captain.until("Overview", (url) => location.pathname === url, team);
    await captain.settle();

    await other.open(`${team}/schedule?when=past`);
    await tap(other, "Edit");
    await type(other, "[name=status]", "cancelled");
    await tap(other, "Save changes");
    await says(other, "Saved");

    await tab(captain, "Lineups");
    await heading(captain, "Lineup vs Sample Team B");
    await captain.settle();
    const previous = `${team}/lineup/${ended.previousMatch.id}`;
    await other.open(previous);
    await heading(other, "Lineup vs Sample Team B");
    const original = await field(other, score);
    expect(original).not.toBe("6-0 6-0");

    await type(captain, '[name="score:S2"]', "7-5 7-5");
    await tap(captain, "Save results");
    await says(captain, "Saved results");
    await other.open(previous);
    await other.settle();
    expect(await field(other, '[name="score:S2"]')).toBe("7-5 7-5");
    expect(await field(other, score)).toBe(original);
  } finally {
    await captain.close();
    await other.close();
    await ended.stop();
  }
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
