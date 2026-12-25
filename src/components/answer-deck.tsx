"use client";

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Response } from "@/db/schema";
import { AnswerQueue, DECK_COOKIE, deckOrder, postAnswer, type DeckState } from "@/lib/answer-deck";
import type { Court } from "@/lib/courts";
import { needsCaptain, spotNote, type PlayerSpot } from "@/lib/player-spot";
import { CHOICE, Tick } from "./choice";
import { CourtStrip } from "./court";
import { CallBall } from "./court-ball";
import { HoldEarlyTaps, takeEarlyTaps, tapAgain, type EarlyTap } from "./early-taps";
import { cn } from "./kit";
import { MiniMonth } from "./mini-month";

export type AnswerCard = {
  id: string;
  isMatch: boolean;
  /** YYYY-MM-DD, "Saturday, January 9", "Sat, Jan 9" and "6:00 PM" in the team's time zone. */
  day: string;
  date: string;
  shortDate: string;
  time: string;
  name: string;
  place: string;
  answer: Response | null;
  /** The player's own place in this match's published lineup, if they have or gave up one. */
  spot?: PlayerSpot | null;
};

/** Each answer's words, and the mark it gets once it's chosen. "If needed" is long enough without one. */
const CHOICES = [
  ["yes", "Yes", "✓"],
  ["maybe", "If needed", null],
  ["no", "No", "✕"],
] as const satisfies readonly (readonly [Response, string, string | null])[];
const LABEL = Object.fromEntries(CHOICES.map(([value, label]) => [value, label])) as Record<Response, string>;

/** How long an answered card stays put. Short, to keep up with someone answering several in a row. */
const HOLD_MS = 350;
/** With a court, long enough to see where the ball lands. Tapping the answer again goes on right away. */
const HOLD_BALL_MS = 1000;
/**
 * An answer tapped in an email shows up here for the first time, on a page the
 * player is still taking in. Its card stays this long after the answer is saved.
 */
const HOLD_LINK_MS = 2000;
/** The next card ignores taps this long as it comes up, so a double tap can't answer it too. */
const LAND_MS = 240;
const EASE = "cubic-bezier(0.3, 0.7, 0.2, 1)";

/** Going to the back: up and out, then down behind the others. */
const TO_BACK_MS = 480;
const OUT = 0.45;
/** Spreading the cards out, and stacking them again. */
const GLIDE_MS = 380;

/** Cards further back than this are exactly behind the last visible edge, so they aren't drawn. */
const VISIBLE_BEHIND = 2;
const stacked = (depth: number) => {
  const d = Math.min(depth, VISIBLE_BEHIND);
  return `translateY(${d * 14}px) scale(${1 - d * 0.05})`;
};

/**
 * Spread out, the cards break out of the page's column on a wide window: as many
 * 21rem cards across as fit with 2.5rem on each side, up to four, so the mouse
 * never has far to go. Fewer cards than that stay in the middle.
 */
const SPREAD =
  "gap-4 md:mx-[calc(50%-min(50vw-2.5rem,43.5rem))] md:grid-cols-[repeat(auto-fit,21rem)] md:justify-center";

/** Three across where they fit, wrapping when the text is larger. */
const ANSWERS = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,4.6rem),1fr))] gap-2";

const cardsIn = (list: HTMLUListElement | null) => [...(list?.children ?? [])] as HTMLElement[];

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function mostlyBelowTop(el: HTMLElement) {
  const { top, bottom } = el.getBoundingClientRect();
  return top + bottom > 0;
}

function remember(state: DeckState) {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${DECK_COOKIE}=${encodeURIComponent(JSON.stringify(state))}; Path=${window.location.pathname}; Max-Age=34560000; SameSite=Lax${secure}`;
}

/**
 * The events a player still has to answer, as a stack of cards. Answering
 * slides the card to the back and brings up the next one. Tapping the stack
 * spreads the cards out, and tapping a shaded day on a card's calendar goes to
 * that day's card. The page never reloads or refreshes itself, and
 * `start` puts it back as it was if the phone does (see lib/answer-deck.ts).
 */
export function AnswerDeck({
  token,
  first,
  cards,
  start,
  tap,
  missed,
  court,
  children,
}: {
  token: string;
  first: string;
  /** Every upcoming event, by date. */
  cards: AnswerCard[];
  start: DeckState;
  /** The answer in the message link that opened this page. */
  tap?: { id: string; to: Response };
  /** That link was for an event that can't be answered anymore. */
  missed?: boolean;
  /** Draw each card with a court, and the answer as a line call. */
  court?: Court | null;
  /** Shown between the stack and the events answered before. */
  children?: React.ReactNode;
}) {
  const [queue] = useState(() => new AnswerQueue((id, to, givingUp) => postAnswer(token, id, to, givingUp), start.unsaved));
  const { unsaved, saved, failing, refused, spots, asking } = useSyncExternalStore(queue.subscribe, queue.get, queue.get);

  const answerOf = (c: AnswerCard) => unsaved[c.id]?.to ?? saved[c.id] ?? c.answer;
  const spotOf = (c: AnswerCard) => (spots && c.id in spots ? spots[c.id] : saved[c.id] ? null : c.spot);
  const noteOf = (c: AnswerCard) => spotNote(spotOf(c), answerOf(c));
  const askCaptain = (c: AnswerCard | undefined) => !!c && needsCaptain(spotOf(c), answerOf(c));
  const byId = new Map(cards.map((c) => [c.id, c]));
  const answered = (id: string) => !!answerOf(byId.get(id)!);
  // An answer that was turned down (say, the match was cancelled) doesn't hold up the stack.
  const settled = (id: string) => answered(id) || refused?.id === id;
  const waiting = cards.map((c) => c.id).filter((id) => !settled(id));
  const othersWait = (id: string) => waiting.some((w) => w !== id);

  /** A No that costs this player their place is checked with them before it counts. */
  const costs = (id: string, to: Response) => {
    const c = byId.get(id)!;
    const spot = spotOf(c);
    return to === "no" && answerOf(c) !== "no" && spot?.state === "playing" ? spot.line : null;
  };
  // The same goes for a No tapped in an old email.
  const [tapLine] = useState(() => (tap ? costs(tap.id, tap.to) : null));
  const counted = tapLine ? undefined : tap;

  const [front, setFront] = useState(start.front);
  const [done, setDone] = useState(counted ? [...start.done.filter((id) => id !== counted.id), counted.id] : start.done);
  const [spread, setSpread] = useState(start.expanded);
  const [last, setLast] = useState(counted?.id);
  const [leaving, setLeaving] = useState(counted && othersWait(counted.id) ? { id: counted.id, hold: HOLD_LINK_MS, untilSaved: true } : null);
  const [landing, setLanding] = useState(false);

  const order = deckOrder(cards.map((c) => c.id), settled, { front, done }).filter((id) => byId.has(id));
  // An older row keeps its question in place. Only bring forward cards already in the stack.
  if (asking && !spread && order.includes(asking.id)) order.unshift(...order.splice(order.indexOf(asking.id), 1));
  const expanded = spread && order.length > 1;
  const inDeck = cards.filter((c) => order.includes(c.id));
  const rest = cards.filter((c) => !order.includes(c.id));
  const top = byId.get(order[0]);

  const list = useRef<HTMLUListElement>(null);
  /** Where the cards were before a change, so they can glide from there. */
  const before = useRef<{ rects: Map<string, DOMRect>; toBack?: string; focus?: boolean } | null>(null);

  /** What was tapped before the page was ready, until its turn comes or the player answers again. */
  const early = useRef<EarlyTap[]>([]);

  function answer(id: string, to: Response, givingUp?: string) {
    early.current = early.current.filter(([tapped]) => tapped !== id);
    const line = givingUp ? null : costs(id, to);
    if (line) {
      setLeaving(null);
      queue.ask(id, line);
      return;
    }
    const again = leaving?.id === id && answerOf(byId.get(id)!) === to;
    const hold = !court || reducedMotion() ? HOLD_MS : again ? 0 : HOLD_BALL_MS;
    queue.put(id, to, answerOf(byId.get(id)!), givingUp);
    setLast(id);
    if (!order.includes(id)) return;
    setDone((d) => [...d.filter((x) => x !== id), id]);
    if (expanded) return;
    setFront(id);
    // With nothing left to bring up, the card stays with its answer showing.
    // So does one that says to check with the captain, until they tap Next.
    setLeaving(othersWait(id) && !needsCaptain(spotOf(byId.get(id)!), to) ? { id, hold, untilSaved: false } : null);
  }

  /** Leave an answered card as it is and go on to one that's waiting. */
  function skip(id: string) {
    setDone((d) => [...d.filter((x) => x !== id), id]);
    setLeaving({ id, hold: 0, untilSaved: false });
  }

  /** Go from one card to another, picked on the calendar. */
  function show(from: string, to: string) {
    if (expanded) {
      const card = cardsIn(list.current).find((el) => el.dataset.card === to);
      card?.focus({ preventScroll: true });
      const box = card?.getBoundingClientRect();
      if (box && (box.top < 0 || box.bottom > window.innerHeight)) card?.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth" });
      // Draw its circle again: with several cards in view, that says which one it is.
      card?.getAnimations({ subtree: true }).forEach((a) => a.play());
      return;
    }
    if (landing) return;
    if (answered(from)) setDone((d) => [...d.filter((x) => x !== from), from]);
    before.current = { rects: new Map(), toBack: from, focus: true };
    setLeaving(null);
    setFront(to);
    setLanding(true);
  }

  function toggle() {
    before.current = { rects: new Map(cardsIn(list.current).map((el) => [el.dataset.card!, el.getBoundingClientRect()])) };
    setLeaving(null);
    if (expanded && front && answered(front) && waiting.length) setFront(null);
    setSpread(!expanded);
  }

  // An answered card waits a moment, then goes to the back. Only time on
  // screen counts, so it can't leave while the player is in another app.
  const saving = !!leaving?.untilSaved && !!unsaved[leaving.id] && !failing.includes(leaving.id);
  useEffect(() => {
    if (!leaving || saving || asking) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const leave = () => {
      const card = cardsIn(list.current).find((el) => el.dataset.card === leaving.id);
      before.current = { rects: new Map(), toBack: leaving.id, focus: card?.contains(document.activeElement) };
      setLeaving(null);
      setFront(null);
      setLanding(true);
    };
    const wait = () => {
      clearTimeout(t);
      if (document.visibilityState === "visible") t = setTimeout(leave, leaving.hold);
    };
    wait();
    document.addEventListener("visibilitychange", wait);
    return () => {
      clearTimeout(t);
      document.removeEventListener("visibilitychange", wait);
    };
  }, [leaving, saving, asking]);
  useEffect(() => {
    if (!landing) return;
    const t = setTimeout(() => setLanding(false), LAND_MS);
    return () => clearTimeout(t);
  }, [landing]);

  useLayoutEffect(() => {
    const from = before.current;
    before.current = null;
    if (!from || !list.current) return;
    const items = cardsIn(list.current);
    if (from.focus) items.find((el) => !el.inert)?.focus({ preventScroll: true });
    if (!from.toBack && !expanded) {
      const { top } = list.current.getBoundingClientRect();
      if (top < 0) window.scrollBy(0, top - 160);
    }
    if (reducedMotion()) return;
    for (const el of items) {
      if (el.dataset.card === from.toBack) {
        el.animate(
          [
            { transform: "none", easing: "cubic-bezier(0.3, 0, 0.5, 1)" },
            { transform: "translateY(-42%) scale(0.92)", offset: OUT, easing: "cubic-bezier(0.4, 0, 0.2, 1)" },
            { transform: el.style.transform },
          ],
          TO_BACK_MS,
        );
        // On their own, because browsers only run movement without the page if nothing else is in it.
        el.animate({ zIndex: [50, 50] }, TO_BACK_MS * OUT);
        el.animate({ visibility: ["visible", "visible"] }, TO_BACK_MS);
      } else if (!from.toBack) {
        const was = from.rects.get(el.dataset.card!);
        if (!was) continue;
        // Cards scale from the middle of their bottom edge, so line that up.
        const now = el.getBoundingClientRect();
        const dx = was.left + was.width / 2 - (now.left + now.width / 2);
        el.animate(
          [
            { translate: `${dx}px ${was.bottom - now.bottom}px`, scale: was.width / now.width },
            { translate: "0 0", scale: 1 },
          ],
          { duration: GLIDE_MS, easing: EASE },
        );
        el.animate({ visibility: ["visible", "visible"] }, GLIDE_MS);
      }
    }
  }, [front, expanded]);

  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    // Drop ?m=&a= so loading the page again doesn't repeat the answer over a
    // later change, or bring that card back to the top.
    if (window.location.search) window.history.replaceState(null, "", window.location.pathname);
    if (counted) queue.put(counted.id, counted.to, start.unsaved[counted.id]?.to ?? cards.find((c) => c.id === counted.id)?.answer ?? null);
    // Anything tapped on the page is newer than the link that opened it, and only
    // the last tap for an event counts. One already being sent needs nothing more.
    const taps = new Map<string, Response>(tap && tapLine ? [[tap.id, tap.to]] : []);
    for (const [id, to] of takeEarlyTaps()) taps.set(id, to);
    // A No to check with the player goes last, because any other answer takes its question away.
    const asks = ([id, to]: EarlyTap) => Number(!!costs(id, to));
    early.current = [...taps].filter(([id, to]) => byId.has(id) && queue.get().unsaved[id]?.to !== to).sort((a, b) => asks(a) - asks(b));
    // A browser puts back the scroll position of a tab it reloads. A Home
    // Screen app that starts again opens at the top.
    const items = cardsIn(list.current);
    const at = items.find((el) => el.dataset.card === start.at);
    if (at && at !== items[0] && window.scrollY === 0) at.scrollIntoView();
  });

  // The buttons work now, so tap them again, stopping whenever there's a question to answer first.
  useEffect(() => {
    while (early.current.length && !queue.get().asking) tapAgain(early.current.shift()!);
  });

  // Never fetch or reset anything on return; only finish sending answers.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") queue.retry();
    };
    queue.retry();
    window.addEventListener("online", queue.retry);
    window.addEventListener("pageshow", queue.retry);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      queue.stop();
      window.removeEventListener("online", queue.retry);
      window.removeEventListener("pageshow", queue.retry);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [queue]);

  // Write down how the stack looks after every change or scroll, and once more as
  // the player leaves (the last moment a phone promises us before it may drop the page).
  useEffect(() => {
    const note = () =>
      remember({
        front: (leaving ? waiting.find((id) => id !== leaving.id) : top?.id) ?? null,
        done,
        finished: !waiting.length,
        expanded,
        at: expanded ? (cardsIn(list.current).find(mostlyBelowTop)?.dataset.card ?? null) : null,
        unsaved,
      });
    note();
    document.addEventListener("scrollend", note);
    document.addEventListener("visibilitychange", note);
    return () => {
      document.removeEventListener("scrollend", note);
      document.removeEventListener("visibilitychange", note);
    };
  });

  const question = (expanded ? inDeck : top ? [top] : []).every((c) => c.isMatch) ? "Can you play" : "Can you make it";
  const count = waiting.length;
  const noun = cards.every((c) => c.isMatch || !waiting.includes(c.id)) ? "match" : "event";
  const said = (id: string | undefined) => {
    const c = id ? byId.get(id) : undefined;
    const a = c && answerOf(c);
    return a ? { answer: LABEL[a], date: c.shortDate } : null;
  };
  const lastSaid = said(last);
  const failed = said(failing[0]);
  const sending = Object.keys(unsaved).length;
  const answers = (n: number) => (n === 1 ? "1 answer" : `${n} answers`);
  // Finished means the server has every answer, and nobody is left wondering whether they're playing.
  const [heading, detail] = asking
    ? [`You’re playing ${asking.line}, ${first}`, "Your answer hasn’t changed"]
    : count
    ? [`${question}, ${first}?`, count === 1 ? `1 ${noun} left to answer` : `${count} ${noun}${noun === "match" ? "es" : "s"} left to answer`]
    : refused
      ? [`One answer didn’t save, ${first}`, sending ? "We’re still saving the others" : "Your other answers are saved"]
      : failing.length
        ? [`${answers(failing.length)} ${failing.length === 1 ? "hasn’t" : "haven’t"} saved yet`, "We’ll keep trying"]
        : sending
          ? [`Saving ${answers(sending)}…`, null]
          : cards.some(askCaptain)
            ? [`Check with your captain, ${first}`, "Your answers are saved, but you’re not back in the lineup"]
            : [`You’re all set, ${first}`, null];

  /** What became of an answer changed on this page, for beside the answer itself. */
  const outcome = (id: string) =>
    failing.includes(id) ? "Not saved yet" : unsaved[id] ? "Saving…" : refused?.id === id ? "Not saved" : saved[id] ? "✓ Saved" : null;

  /** The answers to one event, or the question a costly No has to answer first. */
  const choices = (c: AnswerCard, size: string, tick: boolean, still = false) =>
    asking?.id === c.id ? (
      <GiveUp
        line={asking.line}
        size={size}
        onGiveUp={() => answer(c.id, "no", asking.line)}
        onKeep={queue.keep}
      />
    ) : (
      <div data-answers={c.id} role="group" aria-label={`Answer for ${c.date}, ${c.name}`} inert={still} className={ANSWERS}>
        {CHOICES.map(([value, label, mark]) => (
          // An early tap changes aria-pressed before React gets here.
          <button key={value} type="button" value={value} aria-pressed={answerOf(c) === value} suppressHydrationWarning onClick={() => answer(c.id, value)} className={cn(size, CHOICE)}>
            {tick && mark && <Tick mark={mark} />} {label}
          </button>
        ))}
      </div>
    );

  if (!top) {
    return (
      <>
        <p className="text-xl font-semibold">Nothing coming up right now</p>
        {children}
      </>
    );
  }

  return (
    <>
      <HoldEarlyTaps />
      <section aria-labelledby="ask-h" className="space-y-4 [@media(max-height:500px)]:space-y-2">
        <div className="space-y-1.5">
          <h1 id="ask-h" className="font-display text-[2rem] leading-tight font-medium tracking-[-0.015em]">
            {heading}
          </h1>
          <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
            <div className="min-w-[min(8rem,100%)] flex-1">
              {detail && <p className="text-muted">{detail}</p>}
              <div role="status">
                {failed && count > 0 ? (
                  <p>
                    {failing.length > 1 ? (
                      `${failing.length} answers haven’t`
                    ) : (
                      <>
                        <b className="font-semibold">{failed.answer}</b> for {failed.date} hasn’t
                      </>
                    )}{" "}
                    saved yet. We’ll keep trying
                  </p>
                ) : lastSaid && !refused && !failed && !asking ? (
                  <p>
                    {last && unsaved[last] ? "Saving" : "✓ Saved"} <b className="font-semibold">{lastSaid.answer}</b> for {lastSaid.date}
                    {last && !unsaved[last] && askCaptain(byId.get(last)) && <span className="block">{noteOf(byId.get(last)!)}</span>}
                  </p>
                ) : missed ? (
                  <p>That event was cancelled or already started, so your answer wasn’t recorded</p>
                ) : null}
              </div>
              {refused && (
                <p role="alert" className="text-no">
                  Couldn’t save your answer for {byId.get(refused.id)?.shortDate}: {refused.error}
                </p>
              )}
            </div>
            <div className="flex max-w-full flex-wrap gap-2">
              {!expanded && !leaving && !asking && answered(top.id) && waiting.length > 0 && (
                <button type="button" className="btn min-h-11" onClick={() => skip(top.id)}>
                  Next
                </button>
              )}
              {order.length > 1 && (
                <button type="button" className="btn min-h-11" aria-expanded={expanded} aria-controls="deck" onClick={toggle}>
                  {expanded ? "Stack them" : `See all ${order.length}`}
                </button>
              )}
            </div>
          </div>
        </div>

        <ul
          id="deck"
          ref={list}
          onClick={(e) => {
            if (expanded || landing || order.length < 2) return;
            // Anywhere on the stack opens it, except a day on the calendar and on and between the answers.
            if (!(e.target instanceof Element && e.target.closest("button, [data-answers]"))) toggle();
          }}
          style={{ paddingBottom: expanded ? 0 : Math.min(order.length - 1, VISIBLE_BEHIND) * 14 }}
          className={cn("relative isolate grid", expanded ? SPREAD : order.length > 1 && "cursor-pointer")}
        >
          {inDeck.map((c, i) => {
            const depth = order.indexOf(c.id);
            const isFront = depth === 0;
            return (
              <li
                key={c.id}
                data-card={c.id}
                data-front={isFront || expanded}
                tabIndex={-1}
                inert={!expanded && !isFront}
                aria-labelledby={`date-${c.id}`}
                style={{
                  transform: expanded ? "none" : stacked(depth),
                  zIndex: order.length - depth,
                  visibility: expanded || depth <= VISIBLE_BEHIND ? undefined : "hidden",
                  transitionTimingFunction: EASE,
                }}
                className={cn(
                  "flex origin-bottom scroll-mt-4 flex-col rounded-2xl border border-line bg-card p-5 transition-transform duration-300 outline-none motion-reduce:transition-none",
                  !expanded && "[grid-area:1/1]",
                  (expanded || depth <= VISIBLE_BEHIND) && "shadow-[0_1px_2px_rgb(0_0_0/0.04),0_10px_24px_-14px_rgb(0_0_0/0.25)]",
                )}
              >
                {court && (
                  <CourtStrip court={court} className="-mx-5 -mt-5 mb-4 h-34 max-h-[136px] shrink-0 rounded-t-[15px] short:mb-3 short:h-14 [@media(max-height:500px)]:hidden">
                    <CallBall key={court} court={court} answer={answerOf(c)} arriving={c.id === counted?.id} />
                  </CourtStrip>
                )}
                {/* Where the answers come right after this, it keeps its height from card to card. */}
                <div className="answers-first:mb-2 answers-first:min-h-25 [@media(max-height:500px)]:min-h-0">
                  <div className="flex items-baseline justify-between gap-3">
                    <h2 id={`date-${c.id}`} className="font-display text-[1.4rem] leading-snug font-medium tracking-[-0.01em]">
                      {c.date}
                    </h2>
                    {expanded && <Outcome text={outcome(c.id)} />}
                  </div>
                  <p className="font-medium">
                    {c.time} · {c.name}
                  </p>
                  {c.place && <p className="text-sm text-muted">{c.place}</p>}
                  {noteOf(c) && <p className="mt-1 text-sm font-medium">{noteOf(c)}</p>}
                </div>
                <MiniMonth
                  day={c.day}
                  label={c.date}
                  // From this one on, so events on the same day take turns.
                  others={[...inDeck.slice(i + 1), ...inDeck.slice(0, i)].map((o) => ({ id: o.id, day: o.day, label: `${o.date}, ${o.name}` }))}
                  onPick={(id) => show(c.id, id)}
                  className="mt-3 mb-1 answers-first:order-last answers-first:mb-0"
                />
                <div className="mt-auto pt-1 answers-first:mt-0">{choices(c, "min-h-14 rounded-2xl px-1 text-[0.95rem] max-[22rem]:text-sm", true, isFront && landing && !expanded)}</div>
              </li>
            );
          })}
        </ul>
        {expanded && (
          <button type="button" className="btn min-h-11 w-full" onClick={toggle}>
            Stack them
          </button>
        )}
      </section>
      {children}
      {rest.length > 0 && (
        <section aria-labelledby="answered-h">
          <h2 id="answered-h" className="mb-1 font-semibold">Already answered</h2>
          <ul className="divide-y divide-line border-y border-line">
            {rest.map((c) => (
              <li key={c.id} className="space-y-2 py-3">
                <div>
                  <div className="flex items-baseline justify-between gap-3">
                    <span>
                      {c.date}, {c.time}
                    </span>
                    <Outcome text={outcome(c.id)} />
                  </div>
                  <div className="text-sm text-muted">{[c.name, c.place].filter(Boolean).join(" · ")}</div>
                  {noteOf(c) && <div className="text-sm font-medium">{noteOf(c)}</div>}
                </div>
                {choices(c, "min-h-11 rounded-full px-2 text-sm", false)}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function Outcome({ text }: { text: string | null }) {
  return text && <span className={cn("shrink-0 text-sm", text.startsWith("Not") ? "font-medium" : "text-muted")}>{text}</span>;
}

/** In place of the answers when No would give up the player's spot. Says what happens before it does. */
function GiveUp({ line, size, onGiveUp, onKeep }: { line: string; size: string; onGiveUp: () => void; onKeep: () => void }) {
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const card = keep.current?.closest("li");
    keep.current?.focus();
    keep.current?.closest("[data-answers]")?.scrollIntoView({ block: "nearest" });
    return () => {
      // The answers come back in its place, so the keyboard goes back to them.
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) card?.querySelector<HTMLElement>("[data-answers] [aria-pressed=true]")?.focus({ preventScroll: true });
      });
    };
  }, []);
  return (
    <div
      data-answers
      role="group"
      aria-labelledby="give-up"
      onKeyDown={(e) => {
        if (e.key === "Escape") onKeep();
      }}
      className="space-y-2"
    >
      <p id="give-up" className="font-medium">
        Give up {line} and tell your captain?
      </p>
      <div className={cn(ANSWERS, "grid-cols-[repeat(auto-fit,minmax(min(100%,7rem),1fr))]")}>
        <button ref={keep} type="button" onClick={onKeep} className={cn(size, CHOICE)}>
          Keep {line}
        </button>
        <button type="button" onClick={onGiveUp} className={cn(size, CHOICE)}>
          Give up {line}
        </button>
      </div>
    </div>
  );
}
