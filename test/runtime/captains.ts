import { afterAll, afterEach, beforeAll, expect } from "vitest";
import { openBrowser, type Window } from "./browser";
import { serveSeason } from "./season";

/**
 * Two captains who share a team, each in a window of their own: `mine` and
 * `theirs`. Every file that calls shareTeam() gets its own team, server and
 * browser, so the files can run side by side.
 */
export let season: Awaited<ReturnType<typeof serveSeason>>;
export let browser: Awaited<ReturnType<typeof openBrowser>>;
export let mine: Window;
export let theirs: Window;
export let home: string;

export function shareTeam() {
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
}

export const heading = (w: Window, starts: string) =>
  w.until(`the heading “${starts}”`, (starts) => [...document.querySelectorAll<HTMLElement>("#main h1")].some((h) => h.checkVisibility() && h.innerText.startsWith(starts)), starts);
export const says = (w: Window, words: string) =>
  w.until(`“${words}”`, (words) => [...document.querySelectorAll<HTMLElement>("#main > *")].some((e) => e.checkVisibility() && e.innerText.includes(words)), words);

/** Taps what a person would: a visible link or button with these words, opening More first if a tab is in there. */
export const tap = (w: Window, words: string, within = "#main") =>
  w.until(`something to tap called “${words}”`, ({ words, within }) => {
    const all = [...document.querySelectorAll<HTMLElement>(within)].filter((e) => e.checkVisibility());
    const target = all.flatMap((e) => [...e.querySelectorAll<HTMLElement>("a, button, summary")]).find((e) => e.checkVisibility() && (e.innerText.trim().split("\n")[0] === words || e.getAttribute("aria-label")?.startsWith(words)));
    if (!target) all.forEach((e) => e.querySelector<HTMLElement>("details:not([open]) > summary")?.click());
    target?.click();
    return !!target;
  }, { words, within });
export const tab = (w: Window, name: string) => tap(w, name, 'nav[aria-label="Team"]');

/** The value of a visible field, by CSS selector. */
export const field = (w: Window, selector: string) =>
  w.until(`the field ${selector}`, (selector) => {
    const el = [...document.querySelectorAll<HTMLInputElement>(selector)].find((e) => e.checkVisibility());
    return el && { value: el.value };
  }, selector).then((f) => f && f.value);
export const type = (w: Window, selector: string, value: string) =>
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
export async function theySave(page: string, values: Record<string, string>, button: string, done: string) {
  await theirs.open(page);
  for (const [selector, value] of Object.entries(values)) await type(theirs, selector, value);
  await tap(theirs, button);
  await says(theirs, done);
}
/** Waits for a visible field to hold this, for changes that arrive after the page opens. */
export const holds = (w: Window, selector: string, value: string) =>
  w.until(`${selector} to hold “${value}”`, ({ selector, value }) =>
    [...document.querySelectorAll<HTMLInputElement>(selector)].some((e) => e.checkVisibility() && e.value === value), { selector, value });
