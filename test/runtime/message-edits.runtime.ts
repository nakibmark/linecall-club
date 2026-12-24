import { describe, expect, it, vi } from "vitest";
import type { Window } from "./browser";
import { field, heading, holds, home, mine, says, shareTeam, tab, tap, theirs, theySave, type } from "./captains";

/** Messages that two captains write together, when one has them open from before. */
shareTeam();

describe("a message two captains are writing", () => {
  const EMAIL = "#compose [name=channels][value=email]";
  const TEXTS = "#compose [name=channels][value=sms]";
  const goTo = (w: Window, to: string) =>
    w.run((to) => (window as unknown as { next: { router: { push(to: string): void } } }).next.router.push(to), to);
  const ticked = (w: Window, box: string) =>
    w.until(`the box ${box}`, (box) => {
      const el = [...document.querySelectorAll<HTMLInputElement>(box)].find((e) => e.checkVisibility());
      return el && { on: el.checked };
    }, box).then((el) => el?.on);
  const tick = async (w: Window, box: string, on: boolean) => {
    if ((await ticked(w, box)) !== on) await w.run((box) => [...document.querySelectorAll<HTMLElement>(box)].find((e) => e.checkVisibility())?.click(), box);
  };
  const composer = (w: Window) =>
    w.run(() => {
      const shown = [...document.querySelectorAll<HTMLElement>("#compose")].find((e) => e.checkVisibility());
      // Firefox leaves the choices of a drop-down out of innerText.
      return [shown?.innerText, ...[...(shown?.querySelectorAll("option") ?? [])].map((o) => o.text)].join("\n");
    }, undefined);
  const composerSays = (w: Window, words: string) =>
    w.until(`the composer to say “${words}”`, (words) =>
      [...document.querySelectorAll<HTMLElement>("#compose")].some((e) => e.checkVisibility() && e.innerText.includes(words)), words);
  /** Presses the review's own button, which goes on to say when or to how many. */
  const confirm = (w: Window, starts: string) =>
    w.until(`the button “${starts}…”`, (starts) => {
      const button = [...document.querySelectorAll<HTMLElement>("#compose button")].find((e) => e.checkVisibility() && e.innerText.trim().startsWith(starts));
      button?.click();
      return !!button;
    }, starts);
  const leave = async (w: Window) => {
    await tab(w, "Overview");
    await heading(w, "Sample Team");
  };
  /** The co-captain starts a draft. Returns the page that edits it. */
  async function theyStart(kind: string, values: Record<string, string>) {
    await theySave(`${home}/communications?new=${kind}`, values, "Save draft", "Draft saved");
    return String(await theirs.until("the draft", (title) =>
      [...document.querySelectorAll<HTMLElement>("#main li")].find((li) => li.checkVisibility() && li.innerText.includes(title))
        ?.querySelector('a[href*="edit="]')?.getAttribute("href")?.split("#")[0], values["#b-title"]));
  }
  const theyEdit = (draft: string, values: Record<string, string>) => theySave(draft, values, "Save draft", "Draft saved");
  const CONFLICT = "Someone else changed this message while you were editing it";
  const REFUSED = "Nothing was saved or sent because the message changed first";

  it("follows their changes, and won't save over them", async () => {
    const draft = await theyStart("survey", {
      "#b-title": "Practice night v1", "#b-body": "Line 1\nLine 2", "#b-options": "Tuesday\nWednesday", "#b-when": "2027-06-15T18:00",
    });
    await mine.open(draft);
    expect(await field(mine, "#b-body")).toBe("Line 1\nLine 2");
    const texts = await ticked(mine, TEXTS);
    await leave(mine);

    await theirs.open(draft);
    await tick(theirs, TEXTS, !texts);
    for (const [selector, value] of Object.entries({
      "#b-title": "Practice night v2", "#b-body": "Line 3\nLine 4", "#b-options": "Thursday\nFriday", "#b-when": "2027-06-16T19:00",
    })) await type(theirs, selector, value);
    await tap(theirs, "Save draft");
    await says(theirs, "Draft saved");

    await goTo(mine, draft);
    await holds(mine, "#b-title", "Practice night v2");
    expect(await field(mine, "#b-body")).toBe("Line 3\nLine 4");
    expect(await field(mine, "#b-options")).toBe("Thursday\nFriday");
    expect(await field(mine, "#b-when")).toBe("2027-06-16T19:00");
    expect(await ticked(mine, TEXTS)).toBe(!texts);

    // With an edit of their own waiting, the rest still follows.
    await type(mine, "#b-body", "Not saved yet");
    await leave(mine);
    await theyEdit(draft, { "#b-title": "Practice night v3", "#b-body": "Line 5", "#b-options": "Saturday\nSunday" });
    await goTo(mine, draft);
    await holds(mine, "#b-title", "Practice night v3");
    expect(await field(mine, "#b-options")).toBe("Saturday\nSunday");
    expect(await field(mine, "#b-body")).toBe("Not saved yet");

    // Nothing to save or send with until they've chosen.
    await composerSays(mine, CONFLICT);
    expect(await composer(mine)).not.toMatch(/Save draft|Review/);
    await theirs.open(draft);
    expect(await field(theirs, "#b-body")).toBe("Line 5");
    await tap(mine, "Keep my edits");
    await tap(mine, "Save draft");
    await says(mine, "Draft saved");
    await theirs.open(draft);
    expect(await field(theirs, "#b-title")).toBe("Practice night v3");
    expect(await field(theirs, "#b-body")).toBe("Not saved yet");
  });

  it("refuses to save or send over a change made while it was open, and offers theirs", async () => {
    const draft = await theyStart("announcement", { "#b-title": "Parking v1", "#b-body": "Use the back lot" });
    await mine.open(draft);
    await type(mine, "#b-body", "Not saved yet");
    await theyEdit(draft, { "#b-title": "Parking v2", "#b-body": "Use the front lot" });
    await tap(mine, "Save draft");
    await says(mine, REFUSED);
    await composerSays(mine, CONFLICT);
    expect(await field(mine, "#b-body")).toBe("Not saved yet");
    await tap(mine, "Use their version");
    await holds(mine, "#b-body", "Use the front lot");
    expect(await composer(mine)).not.toContain(REFUSED);

    // With no edits there's nothing to choose, but it still isn't sent before they've seen it.
    await tap(mine, "Review", "#compose");
    await composerSays(mine, "Goes to");
    await theyEdit(draft, { "#b-body": "Use the side lot" });
    await confirm(mine, "Send now to");
    await says(mine, REFUSED);
    await holds(mine, "#b-body", "Use the side lot");
    expect(await composer(mine)).not.toContain(CONFLICT);
    await tap(mine, "Review", "#compose");
    await composerSays(mine, "Use the side lot");
    await confirm(mine, "Send now to");
    await says(mine, "Message deliveries");
  });

  it("keeps what was typed when the message has already gone out", async () => {
    const draft = await theyStart("announcement", { "#b-title": "Rain plan", "#b-body": "We play indoors" });
    await mine.open(draft);
    await type(mine, "#b-body", "Not saved yet");
    await theirs.open(`${draft}&review=1`);
    await composerSays(theirs, "Goes to");
    await confirm(theirs, "Send now to");
    await says(theirs, "Message deliveries");
    await tap(mine, "Save draft");
    await says(mine, "This message changed or was already sent");
    expect(await field(mine, "#b-body")).toBe("Not saved yet");
  });

  it("saves changes made to what they saved, more than once", async () => {
    const draft = await theyStart("newsletter", { "#b-title": "Weekly v1", "#b-body": "Hello" });
    const schedule = "#compose [name=includeSchedule]";
    await mine.open(draft);
    expect(await ticked(mine, schedule)).toBe(true);
    await leave(mine);
    await theirs.open(draft);
    await tick(theirs, schedule, false);
    await type(theirs, "#b-title", "Weekly v2");
    await tap(theirs, "Save draft");
    await says(theirs, "Draft saved");

    await goTo(mine, draft);
    await holds(mine, "#b-title", "Weekly v2");
    expect(await ticked(mine, schedule)).toBe(false);
    for (const title of ["Weekly v3", "Weekly v4"]) {
      await type(mine, "#b-title", title);
      await leave(mine);
      await goTo(mine, draft);
      await holds(mine, "#b-title", title);
      await tap(mine, "Save draft");
      await says(mine, "Draft saved");
      await goTo(mine, draft);
      await holds(mine, "#b-title", title);
    }
    expect(await ticked(mine, schedule)).toBe(false);
  });

  it("reviews and sends what they saved last", async () => {
    const draft = await theyStart("announcement", { "#b-title": "Court change v1", "#b-body": "Play on court 2" });
    const review = `${draft}&review=1`;
    await mine.open(review);
    await composerSays(mine, "Goes to");
    expect(await composer(mine)).toContain("Play on court 2");
    await leave(mine);
    await theyEdit(draft, { "#b-title": "Court change v2", "#b-body": "Play on court 7" });

    // The old review shows at first. Once the change arrives, so does a new one.
    mine.hold();
    await goTo(mine, review);
    await composerSays(mine, "Court change v1");
    await vi.waitFor(() => expect(mine.held()).toBeGreaterThan(0));
    await mine.release();
    await composerSays(mine, "Court change v2");
    expect(await composer(mine)).toContain("Play on court 7");
    expect(await composer(mine)).not.toContain("v1");
    await confirm(mine, "Send now to");
    await says(mine, "Message deliveries");
    expect(await mine.text()).toMatch(/sent · Court change v2/i);
  });

  it("still opens the review after leaving while it was loading", async () => {
    const draft = await theyStart("announcement", { "#b-title": "Bring water", "#b-body": "It will be hot" });
    await mine.open(draft);
    await mine.settle();
    await mine.run(() => {
      [...document.querySelectorAll<HTMLElement>("#compose [data-review]")].find((e) => e.checkVisibility())?.click();
      document.querySelector<HTMLElement>('nav[aria-label="Team"] a')?.click();
    }, undefined);
    await heading(mine, "Sample Team");
    await goTo(mine, `${draft}&review=1`);
    await composerSays(mine, "Goes to");
    expect(await composer(mine)).toContain("It will be hot");
    await tap(mine, "Edit", "#compose");
    await type(mine, "#b-body", "It will be cold");
    await tap(mine, "Save draft");
    await says(mine, "Draft saved");
  });

  it("reviews and sends a change that arrives while the review is loading", async () => {
    const draft = await theyStart("announcement", { "#b-title": "Bring balls v1", "#b-body": "One can each" });
    await mine.open(draft);
    await mine.settle();
    await leave(mine);
    await theyEdit(draft, { "#b-title": "Bring balls v2", "#b-body": "Two cans each" });

    // The old draft shows, its review is asked for, and only then does the change arrive.
    mine.hold("open");
    await goTo(mine, draft);
    await holds(mine, "#b-title", "Bring balls v1");
    await vi.waitFor(() => expect(mine.held()).toBe(1));
    mine.hold("action");
    await tap(mine, "Review", "#compose");
    await vi.waitFor(() => expect(mine.held()).toBe(2));
    await mine.releaseOldest();
    await says(mine, "Bring balls v2");
    await mine.release();

    // A review of the old draft isn't shown for the new one.
    await holds(mine, "#b-body", "Two cans each");
    await tap(mine, "Review", "#compose");
    await composerSays(mine, "Two cans each");
    await confirm(mine, "Send now to");
    await says(mine, "Message deliveries");
    expect(await mine.text()).toMatch(/sent · Bring balls v2/i);
  });

  it("goes back to the editing they left, not to a review", async () => {
    const draft = await theyStart("announcement", { "#b-title": "Practice moved v1", "#b-body": "Court 1" });
    const review = `${draft}&review=1`;
    await mine.open(review);
    await composerSays(mine, "Goes to");
    await tap(mine, "Edit", "#compose");
    await type(mine, "#b-body", "Not saved yet");
    await leave(mine);
    await theyEdit(draft, { "#b-title": "Practice moved v2", "#b-body": "Court 8" });

    await goTo(mine, review);
    await holds(mine, "#b-title", "Practice moved v2");
    await mine.settle();
    expect(await field(mine, "#b-body")).toBe("Not saved yet");
    await composerSays(mine, CONFLICT);
  });

  it("follows the event they chose, and never swaps a cancelled one for the next", async () => {
    await theirs.open(`${home}/communications?new=rsvp`);
    const events = await theirs.until("the events", () => [...document.querySelectorAll<HTMLOptionElement>("#b-event option")].map((o) => o.value), undefined);
    const [first, last] = [events[0], events.at(-1)!];
    expect(first).not.toBe(last);
    const draft = await theyStart("rsvp", { "#b-title": "Can you make it", "#b-event": first });
    await mine.open(draft);
    expect(await field(mine, "#b-event")).toBe(first);
    await leave(mine);
    await theyEdit(draft, { "#b-event": last });
    await goTo(mine, draft);
    await holds(mine, "#b-event", last);
    await leave(mine);

    await theySave(`${home}/schedule?edit=${last}`, { "[name=status]": "cancelled" }, "Save changes", "Saved");
    await goTo(mine, draft);
    await holds(mine, "#b-event", "");
    expect(await composer(mine)).toContain("Choose another event");

    // The same for one picked here but not saved.
    const picked = events.at(-2)!;
    await type(mine, "#b-event", picked);
    await leave(mine);
    await theySave(`${home}/schedule?edit=${picked}`, { "[name=status]": "cancelled" }, "Save changes", "Saved");
    await goTo(mine, draft);
    await holds(mine, "#b-event", "");
  });

  it("starts a new one with the default channels they saved, unless changed here", async () => {
    const defaults = async (email: boolean, texts: boolean) => {
      await theirs.open(`${home}/communications`);
      await tick(theirs, "aside [name=channels][value=email]", email);
      await tick(theirs, "aside [name=channels][value=sms]", texts);
      await tap(theirs, "Save default channels");
      await says(theirs, "Default channels saved");
    };
    const write = `${home}/communications?new=announcement`;
    await defaults(true, true);
    await mine.open(write);
    expect(await ticked(mine, TEXTS)).toBe(true);
    await leave(mine);
    await defaults(true, false);
    await goTo(mine, write);
    await mine.until("Text to be off", (box) => [...document.querySelectorAll<HTMLInputElement>(box)].some((e) => e.checkVisibility() && !e.checked), TEXTS);
    expect(await ticked(mine, EMAIL)).toBe(true);

    await tick(mine, EMAIL, false);
    await leave(mine);
    await defaults(true, true);
    await goTo(mine, write);
    await mine.until("Text to be on", (box) => [...document.querySelectorAll<HTMLInputElement>(box)].some((e) => e.checkVisibility() && e.checked), TEXTS);
    expect(await ticked(mine, EMAIL)).toBe(false);
  });
});
