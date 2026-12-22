import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GET } from "@/app/(site)/r/[token]/manifest.webmanifest/route";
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
    expect(html).toContain("2 matches need your answer.");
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
    expect(html).toContain("2 matches need your answer.");
    expect(html).toMatch(/aria-label="Answer for Date a[\s\S]*?aria-pressed="false"[\s\S]*?aria-pressed="false"[\s\S]*?aria-pressed="true"/);
  });

  it("fits its words to what is left", () => {
    expect(render([card("a", null, false), card("b")])).toContain("2 events need your answer.");
    const one = render([card("a", null, false)]);
    expect(one).toContain("Can you make it, Dana?");
    expect(one).toContain("1 event needs your answer.");
    expect(one).not.toContain("See all");
    expect(render([card("a", "yes")])).toContain("You’re all set, Dana.");
    expect(render([])).toContain("Nothing coming up right now.");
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
  it("only accepts something shaped like a link token", async () => {
    for (const token of ["x", "../teams", `${"a".repeat(22)}?a=yes`]) expect((await manifest(token)).status).toBe(404);
  });
});
