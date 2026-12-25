import { afterAll, beforeAll, expect, it } from "vitest";
import { choiceKey } from "@/lib/broadcast";
import { openBrowser, type Window } from "./browser";
import { serveSeason } from "./season";

/**
 * A player's answers are on screen before the scripts that send them, for
 * seconds on a slow connection. A tap in between has to be kept, shown, and
 * sent once the page is ready (src/components/early-taps.tsx).
 */

let season: Awaited<ReturnType<typeof serveSeason>>;
let browser: Awaited<ReturnType<typeof openBrowser>>;
let page: string;
beforeAll(async () => {
  browser = await openBrowser();
  season = await serveSeason("start");
  page = season.pages.open[1];
});
afterAll(async () => {
  await browser?.close();
  await season?.stop();
});

const FRONT = "#deck > [data-front=true]";
const ANSWERED = "[aria-labelledby=answered-h] li";
const PLAYING = "You’re playing";
const PATIENTLY = { timeout: 10_000 };

/** A player's page as it is before any of its scripts arrive, in a window of its own. */
async function openEarly(url: string, test: (player: Window) => Promise<void>) {
  const player = await browser.window(season.app.url, "", { width: 390, height: 844 });
  player.hold("script");
  try {
    await player.openInFrame(url);
    await player.until("the buttons to appear while scripts are held", () => {
      const page = frames[0].document;
      return [...page.querySelectorAll("#main button[aria-pressed]")].some((button) => {
        const { left, top, width, height } = button.getBoundingClientRect();
        return width > 0 && button.contains(page.elementFromPoint(left + width / 2, top + height / 2));
      });
    }, undefined);
    expect(player.held()).toBeGreaterThan(0);
    await test(player);
  } finally {
    player.release();
    await player.close();
  }
}

/** Taps a button on the first card or row there is with these words in it. Says which event that was for, and which buttons are filled in right after. */
const tap = (player: Window, place: string, button: string, words = "") =>
  player.run(({ place, button, words }) => {
    const box = [...frames[0].document.querySelectorAll<HTMLElement>(place)].find((el) => el.innerText.includes(words))!;
    const label = (b: Element) => b.textContent!.replace(/[✓✕]/, "").trim();
    const tapped = [...box.querySelectorAll("button")].find((b) => label(b) === button)!;
    const group = tapped.parentElement!;
    const plain = frames[0].getComputedStyle(box.ownerDocument.querySelector("#main button[aria-pressed=false]")!).backgroundColor;
    tapped.click();
    return {
      event: group.getAttribute("aria-label")!,
      filled: [...group.querySelectorAll("button")].filter((b) => frames[0].getComputedStyle(b).backgroundColor !== plain).map(label),
    };
  }, { place, button, words });

const says = (player: Window, text: string) => player.until(`the page to say "${text}"`, (text) => frames[0].document.body.innerText.includes(text), text);
const text = (player: Window) => player.run(() => frames[0].document.body.innerText, undefined);
const answersSent = (player: Window) => player.posted().filter((url) => url === "/api/answer").length;

const ready = (player: Window) =>
  player.run(() => Object.keys(frames[0].document.querySelector("#main button")!).some((key) => key.startsWith("__react")), undefined);

/** Chrome opens six connections to a server like this one, and scripts on hold take them all. Leaves some for a form. */
async function spareConnections(player: Window) {
  while (player.held() > 4) {
    player.releaseOldest();
    await new Promise((r) => setTimeout(r, 50));
  }
  expect(await ready(player)).toBe(false);
}

/** The choice that a fresh copy of a page from the server shows as made, for one event on it or for the page's only form. */
async function saved(url: string, event?: string) {
  const { body } = await season.open(url);
  const form = event ? body.split(`aria-label="${event}"`)[1].split("</div>")[0] : body;
  const chosen = form.match(/<button[^>]*aria-pressed="true"[^>]*>(.*?)<\/button>/)?.[1];
  // Its words are on their own, next to a span with the mark.
  return chosen?.split(/<[^>]*>/).find((text) => /\w/.test(text))?.replace("&#x27;", "'").trim();
}

it("sends an answer tapped before the scripts are in, once", async () => {
  await openEarly(page, async (player) => {
    const { event, filled } = await tap(player, FRONT, "Yes");
    expect(filled).toEqual(["Yes"]);
    // Nobody has it yet, so the page doesn't say so.
    expect(await text(player)).not.toContain("Saved");
    expect(answersSent(player)).toBe(0);

    player.release();
    await says(player, "✓ Saved Yes");
    expect(await saved(page, event)).toBe("Yes");
    // Its card makes way for the next one, which the tap doesn't answer too.
    await player.until("the next card", (event) => !frames[0].document.querySelector(`#deck > [data-front=true] [aria-label="${event}"]`), event);
    expect(await text(player)).toContain("2 matches left to answer");
    expect(answersSent(player)).toBe(1);
  });
});

it("sends only the last of several answers tapped for an event", async () => {
  await openEarly(page, async (player) => {
    for (const answer of ["Yes", "No"]) expect((await tap(player, FRONT, answer)).filled).toEqual([answer]);
    const { event, filled } = await tap(player, FRONT, "If needed");
    expect(filled).toEqual(["If needed"]);
    player.release();
    await says(player, "✓ Saved If needed");
    expect(await saved(page, event)).toBe("If needed");
    expect(answersSent(player)).toBe(1);
  });
});

it("still asks before a No gives up a place in the lineup, and saves what else was tapped", async () => {
  await openEarly(page, async (player) => {
    const spot = await tap(player, ANSWERED, "No", PLAYING);
    expect(spot.filled).toEqual(["No"]);
    const other = await tap(player, FRONT, "Yes");
    player.release();
    await says(player, "and tell your captain?");
    await expect.poll(() => saved(page, other.event), PATIENTLY).toBe("Yes");
    expect(await saved(page, spot.event)).toBe("Yes");
    expect(answersSent(player)).toBe(1);

    // Keeping the place leaves the answer as it was, on screen too.
    const line = (await text(player)).match(/Give up (\w+) and tell/)![1];
    await tap(player, ANSWERED, `Keep ${line}`);
    await player.until("the old answer to be back", (event) =>
      frames[0].document.querySelector(`[aria-label="${event}"] [aria-pressed=true]`)?.textContent?.trim() === "Yes", spot.event);
    expect(answersSent(player)).toBe(1);

    await tap(player, ANSWERED, "No", PLAYING);
    await says(player, "and tell your captain?");
    await tap(player, ANSWERED, `Give up ${line}`);
    await expect.poll(() => saved(page, spot.event), PATIENTLY).toBe("No");
    expect(answersSent(player)).toBe(2);
  });
});

it("goes by the tap when it's for the event in the link that opened the page", async () => {
  const link = `${page}?m=${season.laterMatch.id}&a=`;
  await openEarly(link + "maybe", async (player) => {
    const { event } = await tap(player, FRONT, "If needed");
    player.release();
    await says(player, "✓ Saved If needed");
    expect(await saved(page, event)).toBe("If needed");
    expect(answersSent(player)).toBe(1);
  });
  await openEarly(link + "yes", async (player) => {
    const { event } = await tap(player, FRONT, "No");
    player.release();
    await says(player, "✓ Saved No");
    expect(await saved(page, event)).toBe("No");
    expect(await player.run(() => frames[0].location.search, undefined)).toBe("");
  });
});

// The browser posts these itself until React takes over.
it.each([["survey", "Wednesday"], ["announcement", "Got it"]] as const)("saves a tap on the %s's form before the scripts are in", async (kind, choice) => {
  const link = season.links[kind];
  await openEarly(link, async (player) => {
    await spareConnections(player);
    await tap(player, "#main", choice);
    await expect.poll(() => saved(link), PATIENTLY).toBe(choice);
    expect(player.posted()).toEqual([link]);
  });
});

it("doesn't send a survey button's choice after an early tap on another one", async () => {
  const { survey } = season.links;
  await openEarly(`${survey}?a=${choiceKey("Wednesday")}`, async (player) => {
    await spareConnections(player);
    await tap(player, "#main", "Tuesday");
    await expect.poll(() => saved(survey), PATIENTLY).toBe("Tuesday");
    player.release();
    await expect.poll(() => ready(player), PATIENTLY).toBe(true);
    await player.settle();
    expect(player.posted()).toEqual([survey]);
    expect(await saved(survey)).toBe("Tuesday");
  });
});

it("doesn't send a lineup link's answer after an early tap on the other one", async () => {
  const { lineup } = season.links;
  await openEarly(`${lineup}?a=yes`, async (player) => {
    await spareConnections(player);
    await tap(player, "#main", "Can't make it");
    await says(player, "you're out of");
    player.release();
    await expect.poll(() => ready(player), PATIENTLY).toBe(true);
    await player.settle();
    expect(player.posted()).toEqual([lineup]);
    expect(await saved(lineup)).toBe("Can't make it");
  });
  // The scripts can also get here before the reply to that tap, on the page it was made on.
  await openEarly(`${lineup}?a=yes`, async (player) => {
    await player.run(() => frames[0].addEventListener("submit", (e) => e.preventDefault()), undefined);
    await tap(player, "#main", "Can't make it");
    player.release();
    await expect.poll(() => ready(player), PATIENTLY).toBe(true);
    await player.settle();
    expect(player.posted()).toEqual([]);
  });
});
