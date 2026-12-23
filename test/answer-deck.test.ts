import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Response as Answer } from "@/db/schema";
import { AnswerQueue, deckOrder, postAnswer, type DeckState, type SaveResult } from "@/lib/answer-deck";
import { restoreDeck } from "@/lib/answer-deck-restore";
import { needsCaptain, spotNote } from "@/lib/player-spot";

// The stack on a player's page has to survive anything a phone does while the
// player checks a calendar: these are the rules for putting it back.

const cards = (answers: Record<string, Answer | null>) => Object.entries(answers).map(([id, answer]) => ({ id, answer }));
const cookie = (s: Partial<DeckState>) => JSON.stringify({ front: null, done: [], finished: false, expanded: false, at: null, unsaved: {}, ...s });

describe("deckOrder", () => {
  const order = (answered: string[], s: Partial<DeckState>) => deckOrder(["a", "b", "c", "d"], (id) => answered.includes(id), { front: null, done: [], ...s });
  it("puts the next one waiting on top and answered cards at the back", () => {
    expect(order([], {})).toEqual(["a", "b", "c", "d"]);
    expect(order(["a"], { done: ["a"] })).toEqual(["b", "c", "d", "a"]);
    expect(order(["b", "a"], { done: ["b", "a"] })).toEqual(["c", "d", "b", "a"]);
  });
  it("keeps the top card on top, answered or not, and leaves out events answered before", () => {
    expect(order(["a"], { front: "a", done: ["a"] })).toEqual(["a", "b", "c", "d"]);
    expect(order(["a"], { front: "c" })).toEqual(["c", "b", "d"]);
  });
});

describe("restoreDeck", () => {
  it("starts with the first event waiting, or the one a link points at", () => {
    expect(restoreDeck(undefined, cards({ a: "yes", b: null, c: null }))).toEqual({ front: "b", done: [], finished: false, expanded: false, at: null, unsaved: {} });
    expect(restoreDeck(undefined, cards({ a: "yes", b: null }), "a").front).toBe("a");
    expect(restoreDeck(undefined, cards({ a: "yes", b: null }), "gone").front).toBe("b");
    expect(restoreDeck(undefined, cards({ a: "yes" })).front).toBe("a");
    expect(restoreDeck(undefined, []).front).toBeNull();
  });

  it("puts back the top card, the answered ones, and spread-out cards", () => {
    const left = cookie({ front: "c", done: ["a"], expanded: true, at: "d" });
    expect(restoreDeck(left, cards({ a: "no", b: null, c: null, d: null }))).toMatchObject({ front: "c", done: ["a"], expanded: true, at: "d" });
    // An event added meanwhile joins the stack without taking the top.
    expect(restoreDeck(left, cards({ new: null, a: "no", b: null, c: null, d: null })).front).toBe("c");
    // A link to one event brings it to the top, stacked.
    expect(restoreDeck(left, cards({ a: "no", b: null, c: null, d: null }), "b")).toMatchObject({ front: "b", expanded: false });
  });

  it("keeps a finished stack, and starts a new one when more events come in", () => {
    const left = cookie({ front: "b", done: ["a", "b"], finished: true });
    expect(restoreDeck(left, cards({ a: "yes", b: "no" }))).toMatchObject({ front: "b", done: ["a", "b"] });
    expect(restoreDeck(left, cards({ a: "yes", b: "no", c: null }))).toMatchObject({ front: "c", done: [], finished: false });
  });

  it("moves on when the top event is over", () => {
    expect(restoreDeck(cookie({ front: "a" }), cards({ b: null, c: null })).front).toBe("b");
  });

  it("keeps an unsaved answer unless something newer replaced it", () => {
    const left = cookie({ front: "b", done: ["a"], unsaved: { a: { to: "no", from: [null, "yes"] } } });
    const unsaved = (a: Answer | null) => restoreDeck(left, cards({ a, b: null })).unsaved;
    expect(unsaved(null)).toEqual({ a: { to: "no", from: [null, "yes"] } });
    expect(unsaved("yes")).toHaveProperty("a"); // the tap before it got through
    expect(unsaved("no")).toEqual({}); // it got through after all
    expect(unsaved("maybe")).toEqual({}); // changed since, by text or by the captain
    expect(restoreDeck(left, cards({ b: null })).unsaved).toEqual({});
  });

  it("ignores a cookie it can't read", () => {
    for (const bad of ["{", "null", '{"front":1}', cookie({ unsaved: { a: { to: "sure" as Answer, from: [null] } } })]) {
      expect(restoreDeck(bad, cards({ a: null })).front).toBe("a");
      expect(restoreDeck(bad, cards({ a: null })).unsaved).toEqual({});
    }
  });
});

describe("AnswerQueue", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const settle = () => vi.advanceTimersByTimeAsync(0);

  it("sends an answer once and reports it saved", async () => {
    const send = vi.fn(async (): Promise<SaveResult> => ({ ok: true }));
    const q = new AnswerQueue(send);
    q.put("a", "yes", null);
    expect(q.get().unsaved).toEqual({ a: { to: "yes", from: [null] } });
    await settle();
    expect(q.get()).toEqual({ unsaved: {}, saved: { a: "yes" }, failing: [], refused: null });
    q.put("a", "yes", "yes");
    await settle();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("sends a changed mind after the first answer, never out of order", async () => {
    const sent: Answer[] = [];
    const finish: (() => void)[] = [];
    const q = new AnswerQueue((_, to) => new Promise((done) => (sent.push(to), finish.push(() => done({ ok: true })))));
    q.put("a", "yes", null);
    q.put("a", "maybe", "yes");
    q.put("a", "no", "maybe");
    expect(sent).toEqual(["yes"]);
    expect(q.get().unsaved.a).toEqual({ to: "no", from: [null, "yes", "maybe"] });
    finish[0]();
    await settle();
    expect(sent).toEqual(["yes", "no"]);
    finish[1]();
    await settle();
    expect(q.get()).toMatchObject({ unsaved: {}, saved: { a: "no" } });
  });

  it("keeps an answer it couldn't send, and tries again by itself and on return", async () => {
    let online = false;
    const send = vi.fn(async (): Promise<SaveResult> => {
      if (!online) throw new TypeError("Load failed");
      return { ok: true };
    });
    const q = new AnswerQueue(send);
    q.put("a", "yes", null);
    await settle();
    expect(q.get()).toMatchObject({ unsaved: { a: { to: "yes" } }, failing: ["a"] });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(send).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(24 * 3600_000);
    expect(q.get().unsaved).toHaveProperty("a");
    online = true;
    q.retry();
    await settle();
    expect(q.get()).toMatchObject({ unsaved: {}, saved: { a: "yes" }, failing: [] });
  });

  it("picks up answers left over from before the page loaded again", async () => {
    const send = vi.fn(async (): Promise<SaveResult> => ({ ok: true }));
    const q = new AnswerQueue(send, { a: { to: "no", from: [null] } });
    expect(send).not.toHaveBeenCalled();
    q.retry();
    await settle();
    expect(send).toHaveBeenCalledWith("a", "no");
    expect(q.get().saved).toEqual({ a: "no" });
  });

  it("goes back to the saved answer when the server refuses, and says why", async () => {
    const q = new AnswerQueue(async () => ({ ok: false, error: "This event was cancelled." }));
    q.put("a", "yes", null);
    await settle();
    expect(q.get()).toEqual({ unsaved: {}, saved: {}, failing: [], refused: { id: "a", error: "This event was cancelled." } });
  });
});

describe("giving up a place in the lineup", () => {
  const playing = { state: "playing", line: "D2" } as const;
  const gaveUp = { state: "gave-up", line: "D2" } as const;

  it("asks first when the server says a No costs a place, then sends it once agreed", async () => {
    const send = vi.fn(async (_: string, __: Answer, givingUp?: string): Promise<SaveResult> => (givingUp ? { ok: true, spot: gaveUp } : { ok: false, error: "You’re playing D2", spot: playing }));
    const q = new AnswerQueue(send);
    q.put("a", "no", "yes");
    await vi.waitFor(() => expect(q.get().asking).toEqual({ id: "a", line: "D2" }));
    // Not an error, not saved, and the saved answer still shows.
    expect(q.get()).toMatchObject({ unsaved: {}, saved: {}, refused: null, spots: { a: playing } });
    q.put("a", "no", "yes", "D2");
    expect(q.get().asking).toBeUndefined();
    expect(q.get().unsaved.a).toEqual({ to: "no", from: ["yes"], givingUp: "D2" });
    await vi.waitFor(() => expect(q.get()).toMatchObject({ unsaved: {}, saved: { a: "no" }, spots: { a: gaveUp } }));
    expect(send.mock.calls).toEqual([["a", "no"], ["a", "no", "D2"]]);
  });

  it("keeps the place when the player backs out", () => {
    const send = vi.fn();
    const q = new AnswerQueue(send);
    q.ask("a", "D2");
    q.keep();
    expect(q.get().asking).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
  });

  it("remembers that the player agreed when the page loads again before it saved", () => {
    const left = cookie({ front: "a", unsaved: { a: { to: "no", from: ["yes"], givingUp: "D2" } } });
    expect(restoreDeck(left, cards({ a: "yes" })).unsaved).toEqual({ a: { to: "no", from: ["yes"], givingUp: "D2" } });
  });

  it("says what the player needs to know, and never that they're back in", () => {
    expect(spotNote(null, "yes")).toBeNull();
    expect(spotNote(playing, "yes")).toBe("You’re playing D2");
    expect(spotNote(gaveUp, "no")).toBe("You gave up D2");
    expect(spotNote(gaveUp, "yes")).toBe("You’re available again. Check with your captain about D2");
    expect(spotNote({ state: "replaced" }, "yes")).toMatch(/^You’re available again\. The lineup has changed/);
    expect(needsCaptain(playing, "yes")).toBe(false);
    expect(needsCaptain(gaveUp, "no")).toBe(false);
    expect(needsCaptain(gaveUp, "maybe")).toBe(true);
  });
});

describe("postAnswer", () => {
  afterEach(() => void vi.unstubAllGlobals());
  const reply = (status: number, body: unknown) => vi.stubGlobal("fetch", vi.fn(async () => Response.json(body, { status })));

  it("outlives the page and tells a refusal from a failure", async () => {
    reply(200, { ok: true });
    await expect(postAnswer("t", "m", "yes")).resolves.toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledWith("/api/answer", expect.objectContaining({ method: "POST", keepalive: true, body: '{"token":"t","matchId":"m","response":"yes"}' }));
    reply(409, { error: "This event was cancelled." });
    await expect(postAnswer("t", "m", "yes")).resolves.toEqual({ ok: false, error: "This event was cancelled." });
    reply(200, { ok: true, spot: { state: "gave-up", line: "D2" } });
    await expect(postAnswer("t", "m", "no", "D2")).resolves.toEqual({ ok: true, spot: { state: "gave-up", line: "D2" } });
    expect(fetch).toHaveBeenCalledWith("/api/answer", expect.objectContaining({ body: '{"token":"t","matchId":"m","response":"no","askBeforeDropout":true,"giveUpLine":"D2"}' }));
    reply(409, { error: "You’re playing D2.", spot: { state: "playing", line: "D2" } });
    await expect(postAnswer("t", "m", "no")).resolves.toMatchObject({ ok: false, spot: { state: "playing", line: "D2" } });
    expect(fetch).toHaveBeenCalledWith("/api/answer", expect.objectContaining({ body: '{"token":"t","matchId":"m","response":"no","askBeforeDropout":true}' }));
    for (const [status, body] of [[500, {}], [429, { error: "slow down" }], [409, {}]] as const) {
      reply(status, body);
      await expect(postAnswer("t", "m", "yes")).rejects.toThrow();
    }
  });
});
