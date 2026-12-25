import { beforeAll, describe, expect, it } from "vitest";
import type { Window } from "./browser";
import { field, heading, home, mine, says, season, shareTeam, tab, tap, theirs, theySave, type } from "./captains";

/** Events that two captains change, when one has them open from before. */
shareTeam();

describe("editing an event two captains have open", () => {
  let edit: string;
  beforeAll(() => {
    edit = `${home}/schedule?edit=${season.laterMatch.id}`;
  });
  const theyChange = (values: Record<string, string>) => theySave(edit, values, "Save changes", "Saved");
  const leave = async () => {
    await tab(mine, "Overview");
    await heading(mine, "Sample Team");
  };
  const comeBack = async () => {
    await mine.run((to) => (window as unknown as { next: { router: { push(to: string): void } } }).next.router.push(to), edit);
    await heading(mine, "Schedule");
    await mine.settle();
  };
  const values = async (w: Window, ...names: string[]) => {
    const found: Record<string, string | undefined> = {};
    for (const name of names) found[name] = await field(w, `[name=${name}]`);
    return found;
  };
  /** What a captain opening it now would see. */
  const stored = async (...names: string[]) => {
    await theirs.open(edit);
    return values(theirs, ...names);
  };
  const pickType = (w: Window, kind: string) =>
    w.until(`the type ${kind}`, (kind) => {
      const el = [...document.querySelectorAll<HTMLElement>(`[name=kind][value=${kind}]`)].find((e) => e.closest("form")?.checkVisibility());
      if (!el || !Object.keys(el).some((k) => k.startsWith("__reactProps"))) return false;
      el.click();
      return true;
    }, kind);
  const CONFLICT = "Someone else changed this event while you were editing it";

  it("shows the fields for a type picked before the page was ready", async () => {
    await mine.open(edit);
    // Still a match, so another type has other fields.
    await field(mine, "[name=opponent]");
    const after = await mine.run(async (url) => {
      const frame = document.createElement("iframe");
      // In view, because Safari won't draw a frame that isn't, and React waits for that.
      frame.style.cssText = "position: fixed; inset: 0; z-index: 99; width: 100%; height: 100%; background: Canvas";
      frame.src = url;
      document.body.append(frame);
      const find = (field: string) => [...(frame.contentDocument?.querySelectorAll<HTMLInputElement>(field) ?? [])].find((el) => el.closest("form")?.checkVisibility());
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
      const ready = (el?: Element) => !!el && Object.keys(el).some((key) => key.startsWith("__react"));
      await until(() => find("[name=kind][value=social]"));
      const early = !ready(find("[name=kind][value=social]"));
      find("[name=kind][value=social]")!.click();
      await until(() => ready(find("[name=kind][value=social]")));
      await new Promise((r) => setTimeout(r, 500));
      const result = {
        early,
        type: find("[name=kind]:checked")?.value,
        title: find("[name=title]")?.checkVisibility(),
        opponent: find("[name=opponent]")?.checkVisibility(),
      };
      frame.remove();
      return result;
    }, edit);
    expect(after).toEqual({ early: true, type: "social", title: true, opponent: false });
  });

  it("shows their change on coming back, and saves on top of it", async () => {
    await mine.open(edit);
    const { startsAt } = await values(mine, "startsAt");
    const moved = { startsAt: `${String(startsAt).slice(0, 11)}09:00`, endsAt: `${String(startsAt).slice(0, 11)}12:15`, venue: "Eastside Indoor", opponent: "New Rivals", homeAway: "away", stage: "district", price: "18.5" };
    await leave();
    await theyChange(Object.fromEntries(Object.entries(moved).map(([name, value]) => [`[name=${name}]`, value])));
    await comeBack();
    expect(await values(mine, ...Object.keys(moved))).toEqual(moved);
    expect(await mine.text()).not.toContain(CONFLICT);
    await type(mine, "[name=notes]", "Bring water");
    await tap(mine, "Save changes");
    await says(mine, "Saved");
    expect(await stored(...Object.keys(moved), "notes")).toEqual({ ...moved, notes: "Bring water" });
  });

  it("follows a new type, and the end they chose for it", async () => {
    await mine.open(edit);
    const { startsAt } = await values(mine, "startsAt");
    const at = (time: string) => String(startsAt).slice(0, 11) + time;
    await leave();
    await theirs.open(edit);
    await pickType(theirs, "practice");
    for (const [name, value] of Object.entries({ startsAt: at("10:00"), endsAt: at("11:30"), title: "Serve practice" })) await type(theirs, `[name=${name}]`, value);
    await tap(theirs, "Save changes");
    await says(theirs, "Saved");
    await comeBack();
    expect(await values(mine, "title", "endsAt")).toEqual({ title: "Serve practice", endsAt: at("11:30") });
    // The usual length for a practice moves with the start. Their own choice of end doesn't.
    await type(mine, "[name=startsAt]", at("13:00"));
    expect(await field(mine, "[name=endsAt]")).toBe(at("14:30"));
    await type(mine, "[name=endsAt]", at("17:00"));
    await type(mine, "[name=startsAt]", at("14:00"));
    expect(await field(mine, "[name=endsAt]")).toBe(at("17:00"));
    // Trying another type doesn't lose what was typed for this one.
    await type(mine, "[name=title]", "Return practice");
    await pickType(mine, "match");
    await field(mine, "[name=opponent]");
    await pickType(mine, "practice");
    expect(await field(mine, "[name=title]")).toBe("Return practice");
  });

  it("keeps edits that aren't saved, and lets the captain save them on top of theirs", async () => {
    await mine.open(edit);
    await type(mine, "[name=notes]", "Courts 3 and 4");
    await leave();
    await theyChange({ "[name=venue]": "Riverfront" });
    await comeBack();
    await says(mine, CONFLICT);
    expect(await values(mine, "notes", "venue")).toEqual({ notes: "Courts 3 and 4", venue: "Riverfront" });
    await tap(mine, "Keep my edits");
    await tap(mine, "Save changes");
    await says(mine, "Saved");
    expect(await stored("notes", "venue")).toEqual({ notes: "Courts 3 and 4", venue: "Riverfront" });
  });

  it("won't save over a change made while the form was open, and offers theirs instead", async () => {
    await mine.open(edit);
    await type(mine, "[name=venue]", "My club");
    await theyChange({ "[name=venue]": "Their club" });
    await tap(mine, "Save changes");
    await says(mine, "Nothing was saved because the event changed first");
    await says(mine, CONFLICT);
    expect(await field(mine, "[name=venue]")).toBe("My club");
    expect(await stored("venue")).toEqual({ venue: "Their club" });
    await tap(mine, "Use their version");
    expect(await field(mine, "[name=venue]")).toBe("Their club");
    expect(await mine.text()).not.toContain("Nothing was saved");
    await type(mine, "[name=notes]", "Gate code 12");
    await tap(mine, "Save changes");
    await says(mine, "Saved");
    expect(await stored("venue", "notes")).toEqual({ venue: "Their club", notes: "Gate code 12" });
  });

  it("still saves after following an end time their co-captain took out", async () => {
    await theyChange({ "[name=endsAt]": "2031-05-10T21:00" });
    await mine.open(edit);
    expect(await field(mine, "[name=endsAt]")).toBe("2031-05-10T21:00");
    await leave();
    await theyChange({ "[name=endsAt]": "" });
    await comeBack();
    expect(await field(mine, "[name=endsAt]")).toBe("");
    await type(mine, "[name=notes]", "Until dark");
    await tap(mine, "Save changes");
    await says(mine, "Saved");
    expect(await stored("endsAt", "notes")).toEqual({ endsAt: "", notes: "Until dark" });
  });

  it("notices what was typed before the page was ready, and a half-typed date", async () => {
    const half = "[name=endsAt]";
    const edits = [
      // No events, like typing before React has taken over.
      () => mine.run(() => { document.querySelector<HTMLInputElement>("[name=priceNote]")!.value = "Typed early"; }, undefined),
      async () => {
        await type(mine, half, "");
        await tap(mine, "Save changes");
        await says(mine, "Saved");
        await mine.run((half) => document.querySelector<HTMLElement>(half)?.focus(), half);
        // Firefox waits for the second digit of a month before it counts one.
        await mine.press("12");
        expect(await mine.run((half) => document.querySelector<HTMLInputElement>(half)?.validity.badInput, half)).toBe(true);
      },
    ];
    for (const [i, makeEdit] of edits.entries()) {
      await mine.open(edit);
      await field(mine, half);
      await mine.settle();
      await makeEdit();
      await leave();
      const { startsAt } = await stored("startsAt");
      await theyChange({ "[name=venue]": `Club ${i}`, [half]: `${String(startsAt).slice(0, 11)}23:00` });
      await comeBack();
      await says(mine, CONFLICT);
    }
    expect(await field(mine, half)).toBe("");
    expect(await mine.run((half) => [...document.querySelectorAll<HTMLInputElement>(half)].find((e) => e.checkVisibility())?.validity.badInput, half)).toBe(true);
  });

  it("tidies up what was saved without calling it someone else's change", async () => {
    await mine.open(edit);
    await type(mine, "[name=venue]", "  Tidy club ");
    await type(mine, "[name=price]", "$15.00");
    await tap(mine, "Save changes");
    await says(mine, "Saved");
    await mine.settle();
    expect(await values(mine, "venue", "price")).toEqual({ venue: "Tidy club", price: "15" });
    expect(await mine.text()).not.toContain(CONFLICT);
    // Coming back isn't another result: it leaves new typing alone.
    await type(mine, "[name=notes]", "Not saved yet");
    await leave();
    await comeBack();
    expect(await field(mine, "[name=notes]")).toBe("Not saved yet");
    await tap(mine, "Save changes");
    await says(mine, "Saved");
    expect(await stored("notes")).toEqual({ notes: "Not saved yet" });
  });

  it("adds an event, keeps it open when it moves out of the filter, and deletes it", async () => {
    const add = `${home}/schedule?add=practice`;
    await mine.open(add);
    const day = "2031-05-10T";
    await type(mine, "[name=startsAt]", `${day}18:00`);
    expect(await field(mine, "[name=endsAt]")).toBe(`${day}19:30`);
    await type(mine, "[name=title]", "One-off practice");
    await tap(mine, "Add event");
    await says(mine, "Added the practice");
    expect(await values(mine, "title", "startsAt", "endsAt")).toEqual({ title: "", startsAt: "", endsAt: "" });
    // The next one isn't emptied by coming back to the result of the last.
    await type(mine, "[name=title]", "Another practice");
    await leave();
    await mine.run((to) => (window as unknown as { next: { router: { push(to: string): void } } }).next.router.push(to), add);
    await heading(mine, "Schedule");
    await mine.settle();
    expect(await field(mine, "[name=title]")).toBe("Another practice");

    await mine.open(`${home}/schedule`);
    const to = await mine.until("the new practice", () =>
      [...document.querySelectorAll<HTMLElement>("#main li")].find((li) => li.innerText.includes("One-off practice"))?.querySelector<HTMLAnchorElement>('a[href*="edit="]')?.getAttribute("href"), undefined);
    await mine.open(String(to));
    await type(mine, "[name=startsAt]", "2020-05-10T18:00");
    await tap(mine, "Save changes");
    await says(mine, "Saved");
    await mine.settle();
    expect(await field(mine, "[name=startsAt]")).toBe("2020-05-10T18:00");
    await tap(mine, "Delete event");
    await mine.until("the practice to go", () => !document.querySelector("#main")?.textContent?.includes("One-off practice"), undefined);
  });

  it("shows a pending schedule update on the row, clears it when Send now is pressed, and keeps the delivery summary visible", async () => {
    await mine.open(edit);
    await type(mine, "[name=venue]", "Pending Notice Club");
    await tap(mine, "Save changes");
    await says(mine, "will hear about it around");
    await says(mine, "Schedule update goes out around");
    await tap(mine, "Send now");
    await mine.until("the pending notice to clear", () => !document.querySelector("#main")?.textContent?.includes("Schedule update goes out around"), undefined);
    // Delivery outcome remains visible after revalidation clears the pending row.
    await says(mine, "Simulated for");
    // A newer edit waiting on the same row replaces that result.
    await type(mine, "[name=venue]", "Second Notice Club");
    await tap(mine, "Save changes");
    await says(mine, "Schedule update goes out around");
    await mine.settle();
    expect(await mine.text()).not.toContain("Simulated for");
  });
});
