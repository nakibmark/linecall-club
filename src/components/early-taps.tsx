"use client";

import type { Response } from "@/db/schema";
import { InlineScript } from "./inline-script";

/*
 * A player's answers are on screen before the scripts that send them, for
 * seconds on a slow connection. This keeps what they tap, shows it as chosen,
 * and lets the deck tap it again once its buttons work, so the answer goes the
 * same way as any other. A tap that's still being kept when the player leaves
 * the page is lost.
 */

/** An event, and the answer tapped for it. */
export type EarlyTap = [id: string, to: Response];

declare global {
  interface Window {
    takeEarlyTaps?: () => EarlyTap[];
  }
}

// React doesn't see a click that's kept here, or it could count twice while the page is getting ready.
const HOLD = `(function () {
  var taps = [];
  function hold(e) {
    var button = e.target.closest && e.target.closest("[data-answers] button");
    if (!button) return;
    e.stopImmediatePropagation();
    var group = button.closest("[data-answers]");
    taps.push([group.dataset.answers, button.value]);
    group.querySelectorAll("button").forEach(function (b) { b.setAttribute("aria-pressed", b === button); });
  }
  addEventListener("click", hold, true);
  window.takeEarlyTaps = function () {
    removeEventListener("click", hold, true);
    return taps.splice(0);
  };
})()`;

/** Goes before the answers. Each group of them has its event's id in `data-answers`, and each button its answer in `value`. */
export function HoldEarlyTaps() {
  return <InlineScript html={HOLD} />;
}

/** What was tapped so far, oldest first. From now on, taps go to React. */
export const takeEarlyTaps = () => window.takeEarlyTaps?.() ?? [];

export const tapAgain = ([id, to]: EarlyTap) => document.querySelector<HTMLButtonElement>(`[data-answers="${CSS.escape(id)}"] button[value="${to}"]`)?.click();
