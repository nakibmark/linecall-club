import { expect, it, vi } from "vitest";
import type { Window } from "./browser";
import { field, heading, holds, home, mine, says, shareTeam, tab, tap, theirs, theySave, type } from "./captains";
import { CAPTAIN_NAME } from "./season";

/** Profiles and notes that two captains change, when one has them open from before. */
shareTeam();

it("shows notes a co-captain saved instead of calling the old ones unsaved", async () => {
  await mine.open(`${home}/roster`);
  const player = await mine.until("a player", () => document.querySelector<HTMLAnchorElement>('#main a[href*="player="]')?.getAttribute("href"), undefined);
  const openPlayer = () => mine.until("the player", (to) => {
    const link = [...document.querySelectorAll<HTMLElement>("#main a")].find((a) => a.checkVisibility() && a.getAttribute("href") === to);
    link?.click();
    return !!link;
  }, player);
  await openPlayer();
  expect(await field(mine, "#notes")).toBe("");
  await tab(mine, "Overview");
  await heading(mine, "Sample Team");
  await theySave(String(player), { "#notes": "Plays the ad side" }, "Save notes", "Notes saved");
  await tab(mine, "Roster");
  await heading(mine, "Roster");
  await openPlayer();
  await mine.until("their notes", () => [...document.querySelectorAll<HTMLTextAreaElement>("#notes")].some((e) => e.checkVisibility() && e.value === "Plays the ad side"), undefined);
  expect(await mine.text()).not.toContain("Not saved yet");
});

it("keeps a demoted player demoted when another captain saves a status note", async () => {
  const editFirst = async (w: Window) => {
    await w.open(`${home}/roster`);
    await heading(w, "Roster");
    await tap(w, "Edit profile info");
  };
  const waitForDemotion = (w: Window) =>
    w.until("the player role in the profile", () => document.querySelector("#player-detail")?.textContent?.includes("player · prefers"), undefined);

  await editFirst(theirs);
  await type(theirs, "#f-role", "co-captain");
  await tap(theirs, "Save profile");
  await says(theirs, "Profile saved");

  await mine.open(home);
  await mine.settle();
  await type(theirs, "#f-role", "player");
  await tap(theirs, "Save profile");
  await waitForDemotion(theirs);

  await tab(mine, "Roster");
  await heading(mine, "Roster");
  await waitForDemotion(mine);
  await mine.settle();
  await tap(mine, "Edit profile info");
  await type(mine, "#f-status", "Back Tuesday");
  await tap(mine, "Save profile");
  await says(mine, "Profile saved");

  await editFirst(theirs);
  expect(await field(theirs, "#f-status")).toBe("Back Tuesday");
  expect(await field(theirs, "#f-role")).toBe("player");
});

it("shows the first rating a co-captain gave a player, not the lowest on the list", async () => {
  await mine.open(`${home}/roster`);
  const unrated = await mine.until("the co-captain", (name) =>
    [...document.querySelectorAll<HTMLElement>('#main a[href*="player="]')].find((a) => a.innerText.includes(name))?.getAttribute("href"), CAPTAIN_NAME);
  const profile = String(unrated).split("#")[0];
  await mine.open(profile);
  await tap(mine, "Edit profile info");
  expect(await field(mine, "#f-ntrp")).toBe("");
  await tab(mine, "Overview");
  await heading(mine, "Sample Team");

  await theirs.open(profile);
  await tap(theirs, "Edit profile info");
  await type(theirs, "#f-ntrp", "3.5");
  await tap(theirs, "Save profile");
  await says(theirs, "Profile saved");

  await mine.run((to) => (window as unknown as { next: { router: { push(to: string): void } } }).next.router.push(to), profile);
  await heading(mine, "Roster");
  await mine.settle();
  expect(await field(mine, "#f-ntrp")).toBe("3.5");
});

async function editProfile(w: Window) {
  await w.open(`${home}/roster`);
  await heading(w, "Roster");
  await tap(w, "Edit profile info");
}
/** Fills in the open profile and taps Save, but keeps the request from leaving until `release`. */
async function saveProfileHeld(w: Window, values: Record<string, string>) {
  for (const [selector, value] of Object.entries(values)) await type(w, selector, value);
  w.hold("action");
  await tap(w, "Save profile");
  await vi.waitFor(() => expect(w.held()).toBe(1));
}

it("follows a co-captain's change to a phone and UTR that were stored differently than typed", async () => {
  await editProfile(mine);
  await type(mine, "#f-phone", "860-555-0199");
  await type(mine, "#f-utr", "6.80");
  await type(mine, "#f-email", "  BETH@EXAMPLE.COM  ");
  await tap(mine, "Save profile");
  await says(mine, "Profile saved");
  expect(await field(mine, "#f-phone")).toBe("+18605550199");
  expect(await field(mine, "#f-utr")).toBe("6.8");
  expect(await field(mine, "#f-email")).toBe("beth@example.com");

  // Stored as what's already there, so nothing new comes back from the server.
  await saveProfileHeld(mine, { "#f-utr": "6.80" });
  await mine.release();
  await says(mine, "Profile saved");
  expect(await field(mine, "#f-utr")).toBe("6.8");

  await mine.settle();
  await tab(mine, "Overview");
  await heading(mine, "Sample Team");
  await editProfile(theirs);
  await type(theirs, "#f-phone", "+18605550188");
  await type(theirs, "#f-utr", "7.2");
  await tap(theirs, "Save profile");
  await says(theirs, "Profile saved");

  await tab(mine, "Roster");
  await heading(mine, "Roster");
  await holds(mine, "#f-phone", "+18605550188");
  await holds(mine, "#f-utr", "7.2");
  await type(mine, "#f-status", "Wrist sore");
  await tap(mine, "Save profile");
  await says(mine, "Profile saved");

  await editProfile(theirs);
  expect(await field(theirs, "#f-status")).toBe("Wrist sore");
  expect(await field(theirs, "#f-phone")).toBe("+18605550188");
  expect(await field(theirs, "#f-utr")).toBe("7.2");
});

it("keeps what was typed while a save was on its way", async () => {
  await editProfile(mine);
  const status = await field(mine, "#f-status");
  await saveProfileHeld(mine, { "#f-phone": "860-555-0191", "#f-utr": "6.40", "#f-status": "Back Friday" });
  await type(mine, "#f-phone", "860-555-0177");
  // Putting back what was there before the save is an edit too.
  await type(mine, "#f-status", String(status));
  await mine.release();
  await says(mine, "Profile saved");
  expect(await field(mine, "#f-utr")).toBe("6.4");
  expect(await field(mine, "#f-phone")).toBe("860-555-0177");
  expect(await field(mine, "#f-status")).toBe(status);

  await mine.settle();
  await tab(mine, "Overview");
  await heading(mine, "Sample Team");
  await editProfile(theirs);
  await type(theirs, "#f-phone", "+18605550166");
  await type(theirs, "#f-utr", "7.5");
  await type(theirs, "#f-status", "Back Monday");
  await tap(theirs, "Save profile");
  await says(theirs, "Profile saved");

  await tab(mine, "Roster");
  await heading(mine, "Roster");
  await holds(mine, "#f-utr", "7.5");
  expect(await field(mine, "#f-phone")).toBe("860-555-0177");
  expect(await field(mine, "#f-status")).toBe(status);
});

it("shows what was stored after leaving the tab while a save was on its way", async () => {
  await editProfile(mine);
  await mine.settle();
  await saveProfileHeld(mine, { "#f-phone": "860-555-0144", "#f-utr": "5.50" });
  await tab(mine, "Overview");
  await mine.release();
  await heading(mine, "Sample Team");
  await mine.settle();
  await tab(mine, "Roster");
  await heading(mine, "Roster");
  await holds(mine, "#f-phone", "+18605550144");
  await holds(mine, "#f-utr", "5.5");
  await mine.settle();
  expect(await field(mine, "#f-phone")).toBe("+18605550144");
  expect(await field(mine, "#f-utr")).toBe("5.5");
});
