import { afterAll, beforeAll, expect, it } from "vitest";
import { choiceKey } from "@/lib/broadcast";
import { openBrowser, type Window } from "./browser";
import { serveSeason } from "./season";

/**
 * A survey email has a button per choice. Mail scanners open those links, so
 * only a browser that opens one may record it, and the player has to see what
 * was recorded and be able to change it.
 */

let season: Awaited<ReturnType<typeof serveSeason>>;
let browser: Awaited<ReturnType<typeof openBrowser>>;
let player: Window;
let survey: string;
beforeAll(async () => {
  browser = await openBrowser();
  season = await serveSeason("start");
  survey = season.links.survey;
  player = await browser.window(season.app.url, "", { width: 390, height: 844 });
});
afterAll(async () => {
  await browser?.close();
  await season?.stop();
});

const buttonFor = (choice: string) => `${survey}?a=${choiceKey(choice)}`;
const SAVED = "Saved, and you can tap another choice to change it";
const says = (text: string) => player.until(`the page to say "${text}"`, (text) => document.body.innerText.includes(text), text);
const shown = () => player.run(() => ({
  chosen: [...document.querySelectorAll("#main button[aria-pressed=true]")].map((b) => b.textContent!.replace("✓", "")),
  text: document.body.innerText,
  search: location.search,
}), undefined);
const tap = (choice: string) => player.run((choice) => [...document.querySelectorAll<HTMLButtonElement>("#main button")].find((b) => b.value === choice)!.click(), choice);
/** The choices a fresh copy of the page from the server shows as made. */
const recorded = async () => [...(await season.open(survey)).body.matchAll(/<button[^>]*value="([^"]*)"[^>]*aria-pressed="true"/g)].map((m) => m[1]);

it("records nothing when something only fetches the link", async () => {
  for (const headers of [{}, { rsc: "1" }, { purpose: "prefetch" }] as Record<string, string>[]) {
    expect((await season.open(buttonFor("Tuesday"), "", headers)).status).toBe(200);
  }
  expect(await recorded()).toEqual([]);
});

it("records the choice once a browser opens it, and shows it", async () => {
  await player.open(buttonFor("Tuesday"));
  await says(SAVED);
  expect(await shown()).toMatchObject({ chosen: ["Tuesday"], search: "" });
  expect(await recorded()).toEqual(["Tuesday"]);
  // The answer, and no separate note that the page was opened.
  expect(player.posted()).toHaveLength(1);
});

it("lets the player change it, and doesn't go back to the email's choice on reload", async () => {
  player.hold("action");
  try {
    await tap("Wednesday");
    // Shown before the server has it, and doesn't claim the new choice is saved yet.
    await says("Saving…");
    expect(await shown()).toMatchObject({ chosen: ["Wednesday"], text: expect.not.stringContaining(SAVED) });
  } finally {
    player.release();
  }
  await expect.poll(recorded, { timeout: 10_000 }).toEqual(["Wednesday"]);
  await says(SAVED);

  const sent = player.posted().length;
  await player.run(() => location.reload(), undefined);
  await player.settle();
  expect(await shown()).toMatchObject({ chosen: ["Wednesday"], text: expect.stringContaining(SAVED) });
  expect(player.posted()).toHaveLength(sent);
  expect(await recorded()).toEqual(["Wednesday"]);

  // Another button from the same email counts as a new answer.
  await player.open(buttonFor("Tuesday"));
  await expect.poll(recorded, { timeout: 10_000 }).toEqual(["Tuesday"]);
});

it("saves nothing for a choice the survey doesn't have, and offers the ones it does", async () => {
  await player.open(buttonFor("Thursday"));
  await says("The choice you tapped isn’t in this survey anymore");
  await player.settle();
  expect(await shown()).toMatchObject({ chosen: ["Tuesday"], search: "" });
  expect(await recorded()).toEqual(["Tuesday"]);

  await tap("Wednesday");
  await expect.poll(recorded, { timeout: 10_000 }).toEqual(["Wednesday"]);
  await says(SAVED);
  expect((await shown()).text).not.toContain("anymore");

  // Reloading after picking a valid choice doesn't bring the old notice back.
  await player.run(() => location.reload(), undefined);
  await player.settle();
  expect(await shown()).toMatchObject({ chosen: ["Wednesday"], search: "", text: expect.not.stringContaining("anymore") });
  expect(season.app.log()).toBe("");
});
