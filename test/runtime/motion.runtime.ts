import { afterAll, beforeAll, expect, it } from "vitest";
import { openBrowser, type Window } from "./browser";
import { serveSeason } from "./season";

/**
 * Every browser can keep an animation going while the page is busy, but only if
 * it's of nothing but transforms and opacity, and Safari only without `linear()`
 * easing. Anything else stops whenever a page loads or React is at work. These
 * look at how things are moved, because a frame rate says more about the
 * machine that a test runs on.
 */

let season: Awaited<ReturnType<typeof serveSeason>>;
let browser: Awaited<ReturnType<typeof openBrowser>>;
let captain: Window;

beforeAll(async () => {
  browser = await openBrowser();
  season = await serveSeason("start", { theme: "clay" });
  captain = await browser.window(season.app.url, season.demoCookie);
});
afterAll(async () => {
  await browser?.close();
  await season?.stop();
});

/** Control the app's motion preference for this document alone, including on Safari. */
async function openPage(url: string, reduce = false) {
  await captain.open(url);
  await captain.run((reduce) => {
    const match = window.matchMedia.bind(window);
    window.matchMedia = (query) => match(query === "(prefers-reduced-motion: reduce)" ? (reduce ? "all" : "not all") : query);
  }, reduce);
  await captain.settle();
}

type Move = { of: string; changes: string[]; linear: boolean };

/** Runs `act` in the page, and lists what was moved during the next `ms`, and how. */
const watch = (w: Window, act: string, ms: number) =>
  w.run(async ({ act, ms }) => {
    const seen = new Map<Animation, Move>();
    const own = new Set(["offset", "computedOffset", "easing", "composite"]);
    const look = () => {
      for (const a of document.getAnimations()) {
        const effect = a.effect as KeyframeEffect;
        const el = effect?.target as HTMLElement | null;
        if (!el || seen.has(a) || a.playState !== "running") continue;
        const frames = effect.getKeyframes();
        const names = [...new Set(frames.flatMap((f) => Object.keys(f)))].filter((name) => !own.has(name));
        seen.set(a, {
          of: el.closest("[data-ball], [data-shadow], [data-title], [data-card]")?.getAttributeNames().find((n) => n.startsWith("data-")) ?? el.tagName,
          // One that holds a single value isn't moving anything.
          changes: names.filter((name) => new Set(frames.map((f) => f[name])).size > 1),
          linear: [effect.getTiming().easing, ...frames.map((f) => f.easing)].some((e) => String(e).startsWith("linear(")),
        });
      }
    };
    (0, eval)(act);
    const until = performance.now() + ms;
    while (performance.now() < until) {
      look();
      await new Promise((r) => requestAnimationFrame(r));
    }
    return [...seen.values()];
  }, { act, ms });

/** What browsers can change without the page, and what may stop for a moment without anyone seeing it: a button changing color, and the pen that circles a date once its card stands still. */
const FINE = /^(transform|translate|rotate|scale|opacity|\w*[cC]olor|strokeDashoffset)$/;

function expectSmooth(moves: Move[], ...things: string[]) {
  for (const thing of things) expect(moves.filter((m) => m.of === thing && m.changes.length), thing).not.toEqual([]);
  expect(moves.filter((m) => m.linear || m.changes.some((c) => !FINE.test(c)))).toEqual([]);
}

const click = (what: string) => `document.querySelector(${JSON.stringify(what)}).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))`;
const pick = (name: string) => `[...document.querySelectorAll('nav[aria-label="Team"] a')].find((a) => a.checkVisibility() && a.innerText.trim() === "${name}").click()`;

/** Where the ball in the sidebar is, compared with the page it should be at. */
const offTitle = (w: Window) =>
  w.run(() => {
    const nav = [...document.querySelectorAll('nav[aria-label="Team"]')].find((n) => n.checkVisibility() && n.querySelector("[data-ball]"))!;
    const middle = (el: Element) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; };
    return middle(nav.querySelector("[data-ball]")!) - middle(nav.querySelector("[aria-current=page]")!);
  }, undefined);

it("rolls the ball in the sidebar to the page that was picked, and moves the titles aside", async () => {
  await openPage(season.pages.team[0]);
  expect(await offTitle(captain)).toBeCloseTo(0, 0);
  expectSmooth(await watch(captain, pick("Settings"), 1300), "data-ball", "data-title");
  await expect.poll(() => offTitle(captain)).toBeCloseTo(0, 0);
});

it("puts the ball beside the new title without rolling when motion is reduced", async () => {
  await openPage(season.pages.team[0] + "/roster", true);
  const moves = await watch(captain, pick("Settings"), 1300);
  await captain.until("Settings to open", () => location.pathname.endsWith("/settings"), undefined);
  expect(moves.filter((m) => m.of === "data-ball" || m.of === "data-title")).toEqual([]);
  expect(await offTitle(captain)).toBeCloseTo(0, 0);
});

it("carries on from where the ball is when another page is picked before it gets there", async () => {
  await openPage(season.pages.team[0]);
  const tops = await captain.run(async ({ there, back }) => {
    const ball = () => [...document.querySelectorAll('nav[aria-label="Team"] [data-ball]')].find((b) => b.checkVisibility())!.getBoundingClientRect().top;
    const tops: number[] = [ball()];
    (0, eval)(there);
    const start = performance.now();
    for (let turned = false; performance.now() < start + 2000; ) {
      await new Promise((r) => requestAnimationFrame(r));
      tops.push(ball());
      if (!turned && tops.at(-1)! - tops[0] > 80) {
        turned = true;
        (0, eval)(back);
      }
    }
    return tops;
  }, { there: pick("Settings"), back: pick("Overview") });
  const highest = tops.indexOf(Math.max(...tops));
  expect(Math.max(...tops) - tops[0]).toBeGreaterThan(80);
  expect(tops.at(-1)).toBeCloseTo(tops[0], 0);
  // It turns around once, instead of jumping back to where it came from and going down again.
  tops.slice(1, highest + 1).forEach((top, i) => expect(top).toBeGreaterThanOrEqual(tops[i] - 0.5));
  tops.slice(highest + 1).forEach((top, i) => expect(top).toBeLessThanOrEqual(tops[highest + i] + 0.5));
});

it("knocks the ball on Overview somewhere else, leaving its marks on clay as it lands", async () => {
  // Enter from another tab so the preference is in place before the first throw.
  await openPage(season.pages.team[0] + "/roster");
  await captain.run((overview) => (0, eval)(overview), pick("Overview"));
  const flying = () => captain.run(() => document.querySelector("[data-court-hero] [data-ball]")!.getAnimations().length, undefined);
  await captain.until("the ball to have come in", () => !!document.querySelector("[data-court-hero] [data-marks] i") && !document.querySelector("[data-court-hero] [data-ball]")!.getAnimations().length, undefined);
  const spot = () => captain.run(() => document.querySelector("[data-court-hero] [data-ball]")!.getBoundingClientRect().toJSON() as DOMRect, undefined);
  const before = await spot();
  expectSmooth(await watch(captain, click("[data-court-hero] [data-ball] svg"), 400), "data-ball", "data-shadow");
  expect(await captain.run(() => [...document.querySelectorAll("[data-court-hero] [data-marks] i")].map((m) => Number(getComputedStyle(m).opacity) > 0), undefined)).toContain(false);
  await expect.poll(flying, { timeout: 5000 }).toBe(0);
  const after = await spot();
  expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeGreaterThan(40);
  expect(await captain.run(() => [...document.querySelectorAll("[data-court-hero] [data-marks] i")].map((m) => Number(getComputedStyle(m).opacity) > 0), undefined)).not.toContain(false);
});

it("throws in an answer, sends its card to the back, and spreads the cards out and back", async () => {
  await openPage(season.pages.open[1]);
  // Safari 16.4–17.3: a missing visibility API must never interrupt an answer.
  expect(await captain.run(() => Reflect.deleteProperty(Element.prototype, "checkVisibility"), undefined)).toBe(true);
  const front = () => captain.run(() => document.querySelector<HTMLElement>("#deck > [data-front=true]")!.dataset.card, undefined);
  const first = await front();
  expectSmooth(await watch(captain, click("#deck > [data-front=true] [data-answers] button"), 2200), "data-ball", "data-shadow", "data-card");
  expect(await front()).not.toBe(first);
  const toggle = click('button[aria-controls="deck"]');
  expectSmooth(await watch(captain, toggle, 600), "data-card");
  expectSmooth(await watch(captain, toggle, 600), "data-card");
});
