import { afterAll, beforeAll, expect, it } from "vitest";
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
