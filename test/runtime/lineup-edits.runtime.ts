import { expect, it } from "vitest";
import { browser, field, heading, holds, home, mine, says, season, shareTeam, tab, tap, theirs, theySave, type } from "./captains";
import { serveSeason } from "./season";

/** Lineups and scores that two captains change, when one has them open from before. */
shareTeam();

it("updates scores a co-captain entered, but not one being typed", async () => {
  const match = `${home}/lineup/${season.lastMatch.id}`;
  const comeBack = () => mine.run((to) => (window as unknown as { next: { router: { push(to: string): void } } }).next.router.push(to), match);
  await mine.open(match);
  const before = await field(mine, '[name="outcome:S1"]');
  const after = before === "won" ? "lost" : "won";
  await tab(mine, "Overview");
  await heading(mine, "Sample Team");
  await theySave(match, { '[name="outcome:S1"]': after, '[name="score:S1"]': "7-5 7-5" }, "Save results", "Saved");
  await comeBack();
  await mine.until("their score", () => [...document.querySelectorAll<HTMLInputElement>('[name="score:S1"]')].some((e) => e.checkVisibility() && e.value === "7-5 7-5"), undefined);
  expect(await field(mine, '[name="outcome:S1"]')).toBe(after);

  await type(mine, '[name="score:S1"]', "6-0 6-0");
  await tab(mine, "Overview");
  await heading(mine, "Sample Team");
  await theySave(match, { '[name="score:S1"]': "7-6 7-6", '[name="score:S2"]': "6-1 6-1" }, "Save results", "Saved");
  await comeBack();
  await mine.until("their other score", () => [...document.querySelectorAll<HTMLInputElement>('[name="score:S2"]')].some((e) => e.checkVisibility() && e.value === "6-1 6-1"), undefined);
  expect(await field(mine, '[name="score:S1"]')).toBe("6-0 6-0");
});

it("keeps scores typed before and after a save that failed", async () => {
  const match = `${home}/lineup/${season.lastMatch.id}`;
  await mine.open(match);
  await type(mine, '[name="score:S1"]', "not-a-score");
  await type(mine, '[name="score:S2"]', " 6-2 6-2 ");
  await tap(mine, "Save results");
  await says(mine, "S1: enter the score");
  expect(await field(mine, '[name="score:S1"]')).toBe("not-a-score");
  await type(mine, '[name="score:S1"]', " 6-4 6-4 ");

  await tab(mine, "Overview");
  await heading(mine, "Sample Team");
  await theySave(match, { '[name="score:S1"]': "7-5 6-3", '[name="score:S2"]': "6-1 6-0", '[name="score:D1"]': "6-3 6-4" }, "Save results", "Saved");
  await mine.run((to) => (window as unknown as { next: { router: { push(to: string): void } } }).next.router.push(to), match);
  await holds(mine, '[name="score:D1"]', "6-3 6-4");
  expect(await field(mine, '[name="score:S1"]')).toBe(" 6-4 6-4 ");
  expect(await field(mine, '[name="score:S2"]')).toBe(" 6-2 6-2 ");

  await tap(mine, "Save results");
  await says(mine, "Saved results");
  expect(await field(mine, '[name="score:S1"]')).toBe("6-4 6-4");
  expect(await field(mine, '[name="score:S2"]')).toBe("6-2 6-2");
});

it("keeps both removals when editing the same lineup through the tab and Overview", async () => {
  await mine.open(`${home}/lineup`);
  await heading(mine, "Lineup vs");
  await mine.settle();
  await tap(mine, "Edit lineup");
  await tap(mine, "Remove");
  await says(mine, "7 of 8 spots filled · Unsaved changes");

  await tab(mine, "Overview");
  await heading(mine, "Sample Team");
  await tap(mine, "Open lineup");
  await says(mine, "7 of 8 spots filled · Unsaved changes");
  await tap(mine, "Remove");
  await says(mine, "6 of 8 spots filled · Unsaved changes");

  await tab(mine, "Lineups");
  await mine.settle();
  await heading(mine, "Lineup vs");
  expect(await mine.text()).toContain("6 of 8 spots filled · Unsaved changes");

  // Undo goes back through both, and the other page follows.
  await tap(mine, "Undo");
  await says(mine, "7 of 8 spots filled · Unsaved changes");
  await tap(mine, "Undo");
  await says(mine, "8 of 8 spots filled · Version");
  await tap(mine, "Stop editing");
  await tab(mine, "Overview");
  await heading(mine, "Sample Team");
  await tap(mine, "Open lineup");
  await heading(mine, "Lineup vs");
  await mine.settle();
  expect(await mine.text()).toContain("8 of 8 spots filled · Version");
  expect(await mine.text()).toContain("Edit lineup");
});

it("keeps an unsaved score out of a different match when the last match changes", async () => {
  const ended = await serveSeason("start", { ended: true });
  const team = ended.pages.team[0];
  const score = '[name="score:S1"]';
  const captain = await browser.window(ended.app.url, ended.demoCookie);
  const other = await browser.window(ended.app.url, ended.supabase.signedIn());
  try {
    await captain.open(`${team}/lineup`);
    await heading(captain, "Lineup vs Sample Team C");
    await type(captain, score, "6-0 6-0");
    await tab(captain, "Overview");
    await captain.until("Overview", (url) => location.pathname === url, team);
    await captain.settle();

    await other.open(`${team}/schedule?when=past`);
    await tap(other, "Edit");
    await type(other, "[name=status]", "cancelled");
    await tap(other, "Save changes");
    await says(other, "Saved");

    await tab(captain, "Lineups");
    await heading(captain, "Lineup vs Sample Team B");
    await captain.settle();
    const previous = `${team}/lineup/${ended.previousMatch.id}`;
    await other.open(previous);
    await heading(other, "Lineup vs Sample Team B");
    const original = await field(other, score);
    expect(original).not.toBe("6-0 6-0");

    await type(captain, '[name="score:S2"]', "7-5 7-5");
    await tap(captain, "Save results");
    await says(captain, "Saved results");
    await other.open(previous);
    await other.settle();
    expect(await field(other, '[name="score:S2"]')).toBe("7-5 7-5");
    expect(await field(other, score)).toBe(original);
  } finally {
    await captain.close();
    await other.close();
    await ended.stop();
  }
});

it("puts a sub in from a captain's email, for the captain to review", async () => {
  const { name, line, link } = season.sub;
  const lineup = link.split("?")[0];
  const removes = (w: typeof mine, player: string) => w.run((label) => [...document.querySelectorAll("#main button")].some((b) => b.checkVisibility() && b.getAttribute("aria-label")?.startsWith(label)), `Remove ${player} from ${line}`);

  // While the spot is taken, an old email's button only says so.
  await mine.open(link);
  await says(mine, `${line} isn’t open anymore, so ${name} wasn’t added`);
  await mine.settle();
  expect(await mine.text()).toContain("8 of 8 spots filled · Version");

  const player = await browser.window(season.app.url, "");
  try {
    await player.open(season.links.lineup);
    await player.settle();
    await tap(player, "Can't make it");
    await says(player, `out of ${line}`);
  } finally {
    await player.close();
  }

  await mine.open(link);
  await says(mine, "8 of 8 spots filled · Unsaved changes");
  expect(await removes(mine, name)).toBe(true);
  // Nothing is saved by opening it.
  await theirs.open(lineup);
  await says(theirs, "7 of 8 spots filled · Version");
  await theirs.settle();
  expect(await theirs.text()).not.toContain("Unsaved changes");

  // The match's other pages have it, and undoing it lasts.
  await tab(mine, "Lineups");
  await says(mine, "Unsaved changes");
  // Back to the saved lineup, where the player who dropped out still holds the spot.
  await tap(mine, "Undo");
  await says(mine, "8 of 8 spots filled · Version");
  expect(await removes(mine, name)).toBe(false);
  await tap(mine, "Stop editing");
  await tab(mine, "Overview");
  await heading(mine, "Sample Team");
  await tap(mine, "Open lineup");
  await heading(mine, "Lineup vs");
  await mine.settle();
  expect(await mine.text()).not.toContain("Unsaved changes");
});

/** Loads the page again where it is, as the browser's own button does. */
async function reload(w: typeof mine) {
  await w.run(() => {
    document.documentElement.dataset.old = "";
    setTimeout(() => location.reload());
  }, undefined);
  await w.until("the page to load again", () => document.readyState === "complete" && !("old" in document.documentElement.dataset) && !!document.querySelector("#main h1"), undefined);
  await w.settle();
}
const search = (w: typeof mine) => w.run(() => location.search, undefined);

it("uses a sub's link once, so taking the sub out lasts through a reload", async () => {
  const { link } = season.sub;
  for (const back of ["Undo", "Discard changes"]) {
    // Only the sub comes out of the address.
    await mine.open(`${link}&draft=gone`);
    await says(mine, "Unsaved changes");
    await mine.settle();
    expect(await search(mine)).toBe("?draft=gone");
    expect(await mine.text()).toContain("8 of 8 spots filled · Unsaved changes");

    await tap(mine, back);
    await says(mine, "spots filled · Version");
    await reload(mine);
    expect(await mine.text()).toContain("7 of 8 spots filled · Version");
    expect(await mine.text()).not.toContain("Unsaved changes");
  }
});

it("publishes a sub from a captain's email without then saying they're already in", async () => {
  const { name, line, link } = season.sub;
  const problem = /already in the lineup|open anymore/;
  await mine.open(link);
  await says(mine, "8 of 8 spots filled · Unsaved changes");
  await tap(mine, "Review");
  await tap(mine, "Publish changes (v2)");
  await says(mine, "Published");
  await mine.settle();
  expect(await mine.text()).toContain(name);
  expect(await mine.text()).not.toMatch(problem);

  // Nor after looking at another page, coming back, or loading it again.
  await tab(mine, "Overview");
  await heading(mine, "Sample Team");
  await mine.run(() => history.back(), undefined);
  await heading(mine, "Lineup vs");
  await mine.settle();
  expect(await mine.text()).not.toMatch(problem);
  await reload(mine);
  expect(await mine.text()).toContain("8 of 8 spots filled · Version");
  expect(await mine.text()).not.toMatch(problem);

  // The email's button still says so, for as long as the captain is reading it.
  await mine.open(link);
  await says(mine, `${name} is already in the lineup at ${line}`);
  await mine.settle();
  expect(await search(mine)).toBe("");
  expect(await mine.text()).toContain(`${name} is already in the lineup at ${line}`);
});

it("swaps in a co-captain's change, and keeps lineup edits made on top of it", async () => {
  // Without the published match, the next lineup is one that can just be saved.
  await theirs.open(`${home}/schedule`);
  await tap(theirs, "Edit");
  await type(theirs, "[name=status]", "cancelled");
  await tap(theirs, "Save changes");
  await says(theirs, "Saved");

  await mine.open(home);
  await mine.settle();
  await theirs.open(`${home}/lineup`);
  await tap(theirs, "Suggest lineup");
  await tap(theirs, "Fair rotation");
  await tap(theirs, "Save draft");
  await says(theirs, "Lineup saved");

  // The match's own page is new to this window, so it has what they saved.
  await tap(mine, "Build lineup");
  await says(mine, "Draft saved");
  await tap(mine, "Remove");
  await says(mine, "Unsaved changes");
  const edited = (await mine.text()).match(/\d of 8 spots filled · Unsaved changes/)?.[0];
  expect(edited).toBeDefined();
  await tab(mine, "Overview");
  await heading(mine, "Sample Team");

  // The tab was prefetched before they saved.
  mine.hold();
  await tab(mine, "Lineups");
  await says(mine, "0 of 8 spots filled");
  await mine.release();
  await says(mine, String(edited));
});
