import { afterAll, beforeAll, expect, it } from "vitest";
import { openBrowser } from "./browser";
import { serveSeason } from "./season";

/**
 * A page opened from nothing shows as soon as it's here. Two things held it
 * back, and src/app/layout.tsx deals with both: Safari waited for the last
 * script, and React for 300ms after the outline.
 */

let season: Awaited<ReturnType<typeof serveSeason>>;
let browser: Awaited<ReturnType<typeof openBrowser>>;
beforeAll(async () => {
  [season, browser] = await Promise.all([serveSeason("start"), openBrowser()]);
});
afterAll(async () => {
  await browser?.close();
  await season?.stop();
});

it("shows a player's page while its scripts are still loading", async () => {
  const player = await browser.window(season.app.url, "", { width: 390, height: 844 });
  player.hold("script");
  const opened = player.open(season.pages.open[1]);
  await new Promise((r) => setTimeout(r, 1500));
  expect(player.held()).toBeGreaterThan(0);
  player.release();
  await opened;
  const { shown, scripts } = await player.run(async () => {
    const shown = await new Promise<number>((resolve) => {
      new PerformanceObserver((list) => {
        // The largest thing on the page is the page, not its outline.
        const entry = list.getEntries().find((e) => (e as PerformanceEntry & { element?: Element }).element?.closest("#main"));
        if (entry) resolve(entry.startTime);
      }).observe({ type: "largest-contentful-paint", buffered: true });
    });
    const entries = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
    return { shown, scripts: Math.min(...entries.filter((e) => e.name.endsWith(".js")).map((e) => e.responseEnd)) };
  }, undefined);
  expect(shown).toBeLessThan(scripts);
  await player.close();
});

it("turns off a wait that React still has", async () => {
  const { body } = await season.open(season.pages.open[1]);
  // If the first of these is gone, so is the reason for the second.
  expect(body).toContain("$RT+300");
  expect(body.indexOf('Object.defineProperty(window,"$RT"')).toBeGreaterThan(-1);
  expect(body.indexOf('Object.defineProperty(window,"$RT"')).toBeLessThan(body.indexOf("$RT=performance.now()"));
});
