import { afterAll, beforeAll, expect, it } from "vitest";
import { openBrowser } from "./browser";
import { serveSeason } from "./season";

/**
 * Next.js times the disk as the dev server starts, and says so when it is slow.
 * On a busy CI machine that is about the machine, not about any page.
 */
const SLOW_DISK = /^ ?⚠ Slow filesystem detected\. .*\n(See more: .*\n)?/gm;

/**
 * Only the dev server checks that a page shows something at once when someone
 * navigates to it, instead of leaving them on the old page until its data
 * arrives. It reports what it finds in its log, after answering the request.
 */
let season: Awaited<ReturnType<typeof serveSeason>>;
beforeAll(async () => {
  season = await serveSeason("dev");
});
afterAll(() => season?.stop());

it("has nothing to say about any page", async () => {
  const { app, pages, supabase, oldMatchLink, open } = season;
  expect(app.banner.replace(SLOW_DISK, "")).not.toMatch(/warn|error|deprecat|⚠|⨯/i);
  for (const page of [...pages.team, `/teams/${season.lastMatch.teamId}/schedule?when=past&edit=${season.lastMatch.id}`, ...pages.account, oldMatchLink.from]) {
    await open(page, supabase.signedIn());
  }
  for (const page of pages.open) await open(page);

  // The checks run in the background: wait until the log has been quiet for a while.
  let last = "";
  while (last !== app.log()) {
    last = app.log();
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  const requests = /^ (GET \S+ (200|307) in .*)$/;
  const progress = /^ ?[○✓] Compil(ing|ed) .*$/;
  const rest = last.replace(SLOW_DISK, "").split("\n").filter((line) => line.trim() && !requests.test(line) && !progress.test(line));
  expect(rest.join("\n")).toBe("");
});

it("has nothing to say about an answer tapped before React takes over", async () => {
  const { app, pages } = season;
  const before = app.log().length;
  const browser = await openBrowser();
  const player = await browser.window(app.url, "", { width: 390, height: 844 });
  try {
    player.hold("script");
    await player.openInFrame(pages.open[1]);
    await player.until("the answers to appear while scripts are held", () => !!frames[0].document.querySelector("#deck > [data-front=true] [data-answers] button"), undefined);
    expect(player.held()).toBeGreaterThan(0);
    await player.run(() => {
      const page = frames[0] as typeof globalThis & Window & { said: string[] };
      page.said = [];
      for (const level of ["error", "warn"] as const) page.console[level] = (...args) => void page.said.push(args.map(String).join(" "));
      page.document.querySelector<HTMLButtonElement>("#deck > [data-front=true] [data-answers] button")!.click();
    }, undefined);
    player.release();
    await player.until("the answer to be saved", () => frames[0].document.body.innerText.includes("✓ Saved Yes"), undefined);
    expect(await player.run(() => (frames[0] as unknown as { said: string[] }).said, undefined)).toEqual([]);
    expect(app.log().slice(before)).not.toMatch(/warn|error|hydrat|⚠|⨯/i);
  } finally {
    await player.close();
    await browser.close();
  }
});
