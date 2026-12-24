import { afterAll, beforeAll, expect, it } from "vitest";
import { openBrowser, type Window } from "./browser";
import { serveSeason } from "./season";

/** Things only a real browser can get wrong, and browsers get wrong differently. */

let season: Awaited<ReturnType<typeof serveSeason>>;
let browser: Awaited<ReturnType<typeof openBrowser>>;
let phone: Window;
let desktop: Window;
let home: string;

beforeAll(async () => {
  browser = await openBrowser();
  season = await serveSeason("start");
  home = season.pages.team[0];
  phone = await browser.window(season.app.url, season.demoCookie, { width: 390, height: 844 });
  desktop = await browser.window(season.app.url, season.demoCookie, { width: 1280, height: 900 });
});
afterAll(async () => {
  await browser?.close();
  await season?.stop();
});

it("starts a dialog on its title, not its close button", async () => {
  await phone.open(`${home}/lineup/${season.laterMatch.id}`);
  const title = await phone.until("the list of players", () => {
    if (!document.querySelector("dialog[open]")) document.querySelector<HTMLElement>("[data-court] button")?.click();
    return document.querySelector<HTMLElement>("dialog[open] h2")?.innerText;
  }, undefined);
  expect(await phone.run(() => (document.activeElement as HTMLElement).innerText, undefined)).toBe(title);
});

it("keeps the courts above the notes when a tall phone scrolls to the end", async () => {
  await phone.open(`${home}/lineup/${season.laterMatch.id}`);
  await phone.until("the end of the page", () => {
    scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
    return scrollY > 0 && !!document.querySelector("#scout-h");
  }, undefined);
  const gap = await phone.run(async () => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const box = (heading: string) => document.querySelector(heading)!.closest("section")!.getBoundingClientRect();
    return box("#scout-h").top - box("#courts-h").bottom;
  }, undefined);
  expect(gap).toBeGreaterThan(0);
});

it("puts the player beside the roster in a 1280px window", async () => {
  await desktop.open(`${home}/roster`);
  const gap = await desktop.until("the open player", () => {
    const list = document.querySelector("#roster-h")?.closest("section");
    const player = document.querySelector("#player-detail");
    return list && player && { beside: player.getBoundingClientRect().left - list.getBoundingClientRect().right };
  }, undefined);
  expect(gap && gap.beside).toBeGreaterThan(0);
});

it("keeps the tabs on one line on phones, whatever the current page is called", async () => {
  for (const width of [360, 375, 393]) {
    const w = await browser.window(season.app.url, season.demoCookie, { width, height: 800 });
    for (const page of ["", "/lineup", "/communications", "/settings"]) {
      await w.open(home + page);
      const tops = await w.until("the tabs", () => {
        const nav = [...document.querySelectorAll('nav[aria-label="Team"]')].find((n) => n.checkVisibility());
        return nav && [...nav.firstElementChild!.children].filter((tab) => tab.checkVisibility()).map((tab) => Math.round(tab.getBoundingClientRect().top / 8));
      }, undefined);
      expect(new Set(tops).size, `${page || "Overview"} at ${width}`).toBe(1);
    }
    await w.close();
  }
});
