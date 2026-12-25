import { useEffect, useEffectEvent, useSyncExternalStore } from "react";
import type { Slots } from "@/lib/lineup";

/** Unsaved changes to a lineup. `base` is the saved lineup they were made to. */
type Edits = { base: string; slots: Slots; undo: Slots[]; editing: boolean };

/**
 * Kept in memory while someone looks at another page, by team, match and draft.
 * The Lineups tab and a match's own page can both hold a builder for the same
 * lineup, so they share these instead of each keeping a copy that could go stale.
 */
const kept = new Map<string, Edits>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/**
 * What the captain has changed since `base` was saved, and a way to change
 * more. Null goes back to what's saved. A `suggested` lineup starts out as
 * the first change, unless there are others already.
 */
export function useLineupEdits(key: string, base: string, saved: Slots, suggested: Slots | null = null) {
  const found = useSyncExternalStore(subscribe, () => kept.get(key), () => undefined);
  // Changes to an older saved lineup don't apply to this one. A page can also
  // open on an older prefetched lineup, a moment before the one they belong to.
  const none = { slots: saved, undo: [], editing: false };
  const { slots, undo, editing }: Omit<Edits, "base"> =
    found?.base === base ? found : suggested ? { slots: suggested, undo: [saved], editing: true } : none;
  function edit(next: Partial<Omit<Edits, "base">> | null) {
    if (next) kept.set(key, { base, slots, undo, editing, ...next });
    // Remembered, so that discarding a suggestion doesn't bring it straight back.
    else if (suggested) kept.set(key, { base, ...none });
    else kept.delete(key);
    listeners.forEach((listener) => listener());
  }
  // The match's other pages have to show an untouched suggestion too.
  const keepSuggestion = useEffectEvent(() => {
    if (suggested && kept.get(key)?.base !== base) edit({});
  });
  useEffect(() => keepSuggestion(), [key, base]);
  return { slots, undo, editing, edit };
}

/**
 * Takes a sub's link out of the address once this page has used it, and leaves
 * the rest. The page is rendered again after a save, and would say that the sub
 * just published is already in the lineup. Loading it again would put back one
 * the captain took out.
 */
export function useSpentLink() {
  useEffect(() => {
    // Next.js starts following changes to the address in an effect that can run
    // after this one. Before then it would put the old address back.
    const timer = setTimeout(() => {
      const url = new URL(location.href);
      if (!url.searchParams.has("spot") && !url.searchParams.has("sub")) return;
      url.searchParams.delete("spot");
      url.searchParams.delete("sub");
      history.replaceState(null, "", url.pathname + url.search + url.hash);
    });
    return () => clearTimeout(timer);
  }, []);
}
