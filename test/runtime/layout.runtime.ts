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
  season = await serveSeason("start", { theme: "clay" });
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
    return scrollY > 0 && document.querySelector("#scout-h")?.checkVisibility();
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
    return list && player?.checkVisibility() && { beside: player.getBoundingClientRect().left - list.getBoundingClientRect().right };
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

it("pins the toolbar and tabs under one blur, and only the toolbar on a short screen", async () => {
  const short = await browser.window(season.app.url, season.demoCookie, { width: 390, height: 480 });
  const pinned = async (w: Window) => {
    await w.open(home);
    return w.until("the page to scroll", () => {
      scrollTo({ top: 300, behavior: "instant" });
      const toolbar = document.querySelector('header a[href*="add=match"]')!;
      const tabs = [...document.querySelectorAll('nav[aria-label="Team"]')].find((n) => n.checkVisibility())!;
      const blurs = [toolbar, tabs].map((el) => {
        for (let at: Element | null = el; at; at = at.parentElement) {
          const { backdropFilter, display } = getComputedStyle(at);
          if (backdropFilter !== "none" && display !== "contents") return at;
        }
      });
      const inView = (el: Element) => el.getBoundingClientRect().top >= 0;
      // Two blurs side by side each stop at their own edge, which shows as a line between them.
      return scrollY >= 300 && { toolbar: inView(toolbar), tabs: inView(tabs), blurred: !!blurs[0], together: blurs[0] === blurs[1] };
    }, undefined);
  };
  expect(await pinned(phone)).toEqual({ toolbar: true, tabs: true, blurred: true, together: true });
  expect(await pinned(short)).toEqual({ toolbar: true, tabs: false, blurred: true, together: false });
  await short.close();
});

it("leaves room for the current page in More at each tab breakpoint", async () => {
  for (const page of ["/communications", "/settings"]) {
    await phone.open(home + page);
    await phone.until("the tabs", () => [...document.querySelectorAll('nav[aria-label="Team"]')].some((n) => n.checkVisibility()), undefined);
    const wrapped = await phone.run(async () => {
      await document.fonts.ready;
      const nav = [...document.querySelectorAll<HTMLElement>('nav[aria-label="Team"]')].find((n) => n.checkVisibility())!;
      // Set the container width itself. The scrollbar and Safari's minimum window
      // size can otherwise move us to the other side of a breakpoint.
      const widths = [304, 320, 336, 372, 400, 432, 480, 512, 560, 624, 656, 736];
      return widths.filter((width) => {
        nav.style.width = width + "px";
        const tabs = [...nav.firstElementChild!.children].filter((tab) => tab.checkVisibility());
        const tops = tabs.map((tab) => tab.getBoundingClientRect().top);
        return Math.max(...tops) - Math.min(...tops) > 8;
      });
    }, undefined);
    expect(wrapped, page).toEqual([]);
  }
});

it("keeps what someone types before the page is ready", async () => {
  /** Opens a page in a frame, types at the end of a box as soon as it shows, and says what's there once React has taken over. */
  const typeEarly = (url: string, box: string) =>
    desktop.run(async ({ url, box }) => {
      const frame = document.createElement("iframe");
      // In view, because Safari won't draw a frame that isn't, and React waits for that.
      frame.style.cssText = "position: fixed; inset: 0; z-index: 99; width: 100%; height: 100%; background: Canvas";
      frame.src = url;
      document.body.append(frame);
      const find = () => [...(frame.contentDocument?.querySelectorAll<HTMLTextAreaElement>(box) ?? [])].find((el) => el.checkVisibility());
      const ready = (el: Element) => Object.keys(el).some((key) => key.startsWith("__react"));
      const until = async (done: () => unknown) => {
        for (const end = performance.now() + 10_000; !done() && performance.now() < end; ) {
          // Sooner than a timer, to be there before React.
          await new Promise((r) => {
            const { port1, port2 } = new MessageChannel();
            port1.onmessage = r;
            port2.postMessage(0);
          });
        }
      };
      await until(find);
      const el = find()!;
      const early = !ready(el);
      el.value += " today";
      el.dispatchEvent(new (frame.contentWindow as unknown as typeof globalThis).Event("input", { bubbles: true }));
      await until(() => ready(el));
      await new Promise((r) => setTimeout(r, 500));
      const result = { early, text: el.value, says: el.closest("form")!.innerText };
      frame.remove();
      return result;
    }, { url, box });

  await desktop.open(`${home}/communications?new=announcement`);
  await desktop.settle();
  await desktop.run(() => {
    for (const [box, text] of [["#b-title", "Rain plan"], ["#b-body", "We play indoors"]]) {
      const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(box)!;
      el.value = text;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
    [...document.querySelectorAll<HTMLElement>("#compose button")].find((b) => b.innerText.trim() === "Save draft")!.click();
  }, undefined);
  const draft = await desktop.until("the draft", () =>
    [...document.querySelectorAll<HTMLElement>("#main li")].find((li) => li.checkVisibility() && li.innerText.includes("Rain plan"))
      ?.querySelector('a[href*="edit="]')?.getAttribute("href")?.split("#")[0], undefined);
  expect(await typeEarly(String(draft), "#b-body")).toMatchObject({ early: true, text: "We play indoors today" });
  expect(await typeEarly(`${home}/roster`, "#notes")).toMatchObject({ early: true, text: expect.stringMatching(/ today$/), says: expect.stringContaining("Not saved yet") });
});

it("extends the court and builder bar to both edges in landscape while keeping their content inside the safe area", async () => {
  const landscape = await browser.window(season.app.url, season.demoCookie, { width: 852, height: 393 });
  await landscape.open(home);
  const overview = await landscape.until("the court hero", () => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')?.content ?? "";
    const main = document.querySelector<HTMLElement>("#main");
    const hero = document.querySelector<HTMLElement>("[data-court-hero]");
    const heading = hero?.querySelector("h1");
    if (!main || !hero || !heading) return;
    // Simulate an iPhone landscape safe-area inset on both edges.
    main.style.setProperty("--pad-l", "calc(1.5rem + 59px)");
    main.style.setProperty("--pad-r", "calc(1.5rem + 59px)");
    const width = document.documentElement.clientWidth;
    const rect = hero.getBoundingClientRect();
    const h = heading.getBoundingClientRect();
    return {
      viewportFit: meta.includes("viewport-fit=cover"),
      left: Math.round(rect.left),
      right: Math.round(rect.right - width),
      headingLeft: Math.round(h.left),
      overflow: document.documentElement.scrollWidth - width,
    };
  }, undefined);
  expect(overview).toEqual({ viewportFit: true, left: 0, right: 0, headingLeft: 83, overflow: 0 });

  await landscape.open(`${home}/lineup/${season.laterMatch.id}`);
  const bar = await landscape.until("the builder bar", () => {
    const main = document.querySelector<HTMLElement>("#main");
    const el = document.querySelector<HTMLElement>("[data-builder-bar]");
    const status = el?.querySelector<HTMLElement>('[role="status"]');
    if (!main || !el || !status) return;
    main.style.setProperty("--pad-l", "calc(1.5rem + 59px)");
    main.style.setProperty("--pad-r", "calc(1.5rem + 59px)");
    const width = document.documentElement.clientWidth;
    const rect = el.getBoundingClientRect();
    const s = status.getBoundingClientRect();
    return {
      left: Math.round(rect.left),
      right: Math.round(rect.right - width),
      statusLeft: Math.round(s.left),
      overflow: document.documentElement.scrollWidth - width,
    };
  }, undefined);
  expect(bar).toEqual({ left: 0, right: 0, statusLeft: 83, overflow: 0 });
  await landscape.close();
});
