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
  browser = await openBrowser();
  season = await serveSeason("start");
});
afterAll(async () => {
  await browser?.close();
  await season?.stop();
});

it("shows a player's page while its scripts are still loading", async () => {
  const player = await browser.window(season.app.url, "", { width: 390, height: 844 });
  // A full-window frame lets us inspect the page before the load event,
  // even on drivers that wait for navigation to finish before taking commands.
  player.hold("script");
  try {
    await player.run((url) => {
      const frame = document.createElement("iframe");
      frame.style.cssText = "position:fixed; inset:0; width:100%; height:100%; border:0";
      frame.src = url;
      document.body.append(frame);
    }, season.pages.open[1]);
    await player.until("the player's question to appear while scripts are held", () => {
      const frame = document.querySelector("iframe");
      const doc = frame?.contentDocument;
      const question = doc?.querySelector("#main #ask-h");
      if (!frame?.contentWindow || !doc || !question) return false;
      const { left, top, width, height } = question.getBoundingClientRect();
      if (!question.contains(doc.elementFromPoint(left + width / 2, top + height / 2))) return false;
      // A layout query alone can succeed before the browser draws anything.
      // Wait through a paint in the player's document, still within until's timeout.
      const view = frame.contentWindow;
      if (!frame.dataset.paint) {
        frame.dataset.paint = "waiting";
        view.requestAnimationFrame(() => view.requestAnimationFrame(() => { frame.dataset.paint = "done"; }));
      }
      return frame.dataset.paint === "done";
    }, undefined);
    expect(player.held()).toBeGreaterThan(0);
  } finally {
    player.release();
    await player.close();
  }
});

it("turns off a wait that React still has", async () => {
  const { body } = await season.open(season.pages.open[1]);
  // If the first of these is gone, so is the reason for the second.
  expect(body).toContain("$RT+300");
  expect(body.indexOf('Object.defineProperty(window,"$RT"')).toBeGreaterThan(-1);
  expect(body.indexOf('Object.defineProperty(window,"$RT"')).toBeLessThan(body.indexOf("$RT=performance.now()"));
});
