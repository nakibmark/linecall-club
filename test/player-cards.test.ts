import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GET } from "@/app/(links)/r/[token]/manifest.webmanifest/route";
import { AnswerDeck, type AnswerCard } from "@/components/answer-deck";
import { MiniMonth } from "@/components/mini-month";
import { restoreDeck } from "@/lib/answer-deck-restore";

const card = (id: string, answer: AnswerCard["answer"] = null, isMatch = true): AnswerCard => ({
  id, answer, isMatch, day: "2027-01-08", date: `Date ${id}`, shortDate: id, time: "7:30 PM", name: "vs Aces", place: "Home",
});
const render = (cards: AnswerCard[], cookie?: string) =>
  renderToStaticMarkup(createElement(AnswerDeck, { token: "t", first: "Dana", cards, start: restoreDeck(cookie, cards) }));
/** Each card's opening tag, in page order. */
const items = (html: string) => html.match(/<li data-card="[^>]*>/g) ?? [];

describe("the stack of cards", () => {
  it("stacks the matches still waiting, with only the top one usable", () => {
    const html = render([card("a"), card("b", "yes"), card("c")]);
    expect(html).toContain("Can you play, Dana?");
    expect(html).toContain("2 matches left to answer");
    expect(html).toContain("See all 2");
    expect(items(html)).toHaveLength(2);
    expect(items(html).map((li) => li.includes("inert"))).toEqual([false, true]);
    expect(html).toMatch(/Already answered[\s\S]*Date b/);
    expect(html.match(/circled on a calendar of January 2027/g)).toHaveLength(2);
  });

  it("comes back from the server spread out, with an unsent answer still chosen", () => {
    const left = JSON.stringify({ front: "c", done: ["a"], finished: false, expanded: true, at: "c", unsaved: { a: { to: "no", from: [null] } } });
    const html = render([card("a"), card("b"), card("c")], left);
    expect(html).toContain("Stack them");
    expect(items(html).some((li) => li.includes("inert"))).toBe(false);
    expect(html).toContain("2 matches left to answer");
    expect(html).toMatch(/aria-label="Answer for Date a[\s\S]*?aria-pressed="false"[\s\S]*?aria-pressed="false"[\s\S]*?aria-pressed="true"/);
  });

  it("shades the other days in the stack on each calendar, but not days answered before", () => {
    const on = (id: string, day: string, answer: AnswerCard["answer"] = null) => ({ ...card(id, answer), day });
    const html = render([on("a", "2027-01-08"), on("b", "2027-01-15"), on("c", "2027-01-22", "yes"), on("d", "2027-02-15")]);
    const shaded = html.split(/<li data-card=/).slice(1).map((li) => [...li.matchAll(/<button type="button" aria-label="([^"]*)"/g)].map((b) => b[1]));
    expect(shaded).toEqual([["Date b, vs Aces"], ["Date a, vs Aces"], []]);
  });

  it("says who to check with instead of all set when a place in the lineup was given up", () => {
    const html = render([{ ...card("a", "yes"), spot: { state: "gave-up", line: "D2" } }]);
    expect(html).toContain("Check with your captain, Dana");
    expect(html).toContain("You’re available again. Check with your captain about D2");
    expect(html).not.toContain("all set");
    expect(render([{ ...card("a", "yes"), spot: { state: "playing", line: "D2" } }])).toMatch(/You’re all set, Dana[\s\S]*You’re playing D2/);
    // Someone who can't play has nothing to follow up.
    expect(render([{ ...card("a", "no"), spot: { state: "gave-up", line: "D2" } }])).toContain("You’re all set, Dana");
  });

  it("doesn't say all set while an answer is unsaved", () => {
    const left = JSON.stringify({ front: "a", done: ["a"], finished: true, expanded: false, at: null, unsaved: { a: { to: "no", from: [null] } } });
    const html = render([card("a")], left);
    expect(html).toContain("Saving 1 answer…");
    expect(html).not.toContain("all set");
  });

  it("draws a court on each card only when there is one, with the ball where the answer is", () => {
    const withCourt = (cards: AnswerCard[]) =>
      renderToStaticMarkup(createElement(AnswerDeck, { token: "t", first: "Dana", cards, start: restoreDeck(undefined, cards), court: "clay" }));
    expect(render([card("a"), card("b")])).not.toContain("court-line");
    const waiting = withCourt([card("a"), card("b")]);
    expect(waiting.match(/court-line/g)).toHaveLength(2);
    // No answer, no ball. The court says nothing that the buttons don't.
    expect(waiting.match(/visibility:hidden/g)).toHaveLength(2);
    expect(waiting).toMatch(/<div aria-hidden="true" class="[^"]*bg-\(--court\)/);
    const place = (answer: AnswerCard["answer"]) => Number(withCourt([card("a", answer)]).match(/data-ball[^>]*translate\((-?[\d.]+)px/)?.[1]);
    expect(place("yes")).toBeGreaterThan(30);
    expect(Math.abs(place("maybe"))).toBeLessThan(12);
    expect(place("no")).toBeLessThan(-30);
  });

  it("marks a chosen Yes with a check and a chosen No with a cross, and leaves If needed plain", () => {
    const buttons = [...render([card("a")]).matchAll(/<button[^>]*aria-pressed="false"[^>]*>(.*?)<\/button>/g)].map((m) => m[1].split(/<[^>]+>/).join("").trim());
    expect(buttons).toEqual(["✓ Yes", "If needed", "✕ No"]);
    // Only the chosen one shows its mark, and screen readers get the pressed state instead.
    expect(render([card("a")]).match(/<span aria-hidden="true" class="hidden in-aria-pressed:inline/g)).toHaveLength(2);
  });

  it("fits its words to what is left", () => {
    expect(render([card("a", null, false), card("b")])).toContain("2 events left to answer");
    const one = render([card("a", null, false)]);
    expect(one).toContain("Can you make it, Dana?");
    expect(one).toContain("1 event left to answer");
    expect(one).not.toContain("See all");
    expect(render([card("a", "yes")])).toContain("You’re all set, Dana");
    expect(render([])).toContain("Nothing coming up right now");
  });
});

describe("MiniMonth", () => {
  const month = (day: string) => renderToStaticMarkup(createElement(MiniMonth, { day, label: "The day" }));
  it("lays out the month and circles the day", () => {
    const html = month("2027-01-08");
    expect(html).toContain('aria-label="The day, circled on a calendar of January 2027"');
    expect(html).toContain("grid-column-start:6"); // January 1, 2027 is a Friday
    expect(html).toContain(">31<");
    expect(html.match(/pen-circle/g)).toHaveLength(1);
    expect(html).toMatch(/>8<svg/);
  });
  it("makes other days with a card tappable, and the circled day too when it has another", () => {
    const other = (id: string, day: string) => ({ id, day, label: `Go to ${id}` });
    const html = renderToStaticMarkup(
      createElement(MiniMonth, { day: "2027-01-08", label: "The day", others: [other("late", "2027-01-08"), other("next", "2027-01-15"), other("feb", "2027-02-15")] }),
    );
    expect(html).toContain('role="group" aria-label="The day, circled');
    expect(html.match(/<button/g)).toHaveLength(2);
    expect(html).toMatch(/aria-label="Go to late"[^>]*>8<svg/);
    expect(html).toMatch(/aria-label="Go to next"[^>]*>15<\/button>/);
  });
  it("knows leap years and short months", () => {
    expect(month("2028-02-29")).toMatch(/>29<svg/);
    expect(month("2027-02-14")).not.toContain(">29<");
  });
});

describe("a player's Home Screen app", () => {
  const manifest = (token: string) => GET(new Request("http://localhost/"), { params: Promise.resolve({ token }) });
  it("starts at that player's page, not the captains' sign-in", async () => {
    const token = `${"a".repeat(22)}.${"B".repeat(22)}`;
    const res = await manifest(token);
    expect(await res.json()).toMatchObject({ id: `/r/${token}`, start_url: `/r/${token}`, display: "standalone" });
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });
  it("has the same icons as the captains' app, at the sizes they say", async () => {
    const site = JSON.parse(readFileSync("public/manifest.webmanifest", "utf8"));
    const { icons } = await (await manifest(`${"a".repeat(22)}.${"B".repeat(22)}`)).json();
    expect(icons).toEqual(site.icons);
    expect(icons.some((icon: { purpose?: string }) => icon.purpose === "maskable")).toBe(true);
    for (const { src, sizes } of icons) {
      const png = readFileSync(`public${src}`);
      expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, src).toBe(sizes);
    }
  });
  it("only accepts something shaped like a link token", async () => {
    for (const token of ["x", "../teams", `${"a".repeat(22)}?a=yes`]) expect((await manifest(token)).status).toBe(404);
  });
});
