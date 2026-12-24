import { afterAll, beforeAll, expect, it } from "vitest";
import { serveSeason } from "./season";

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
  expect(app.banner).not.toMatch(/warn|error|deprecat|⚠|⨯/i);
  for (const page of [...pages.team, ...pages.account, oldMatchLink.from]) await open(page, supabase.signedIn());
  for (const page of pages.open) await open(page);

  // The checks run in the background: wait until the log has been quiet for a while.
  let last = "";
  while (last !== app.log()) {
    last = app.log();
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  const requests = /^ (GET \S+ (200|307) in .*)$/;
  const progress = /^ ?[○✓] Compil(ing|ed) .*$/;
  const rest = last.split("\n").filter((line) => line.trim() && !requests.test(line) && !progress.test(line));
  expect(rest.join("\n")).toBe("");
});
