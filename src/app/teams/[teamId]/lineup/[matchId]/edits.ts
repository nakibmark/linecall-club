import { useSyncExternalStore } from "react";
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

/** What the captain has changed since `base` was saved, and a way to change more. Null goes back to what's saved. */
export function useLineupEdits(key: string, base: string, saved: Slots) {
  const found = useSyncExternalStore(subscribe, () => kept.get(key), () => undefined);
  // Changes to an older saved lineup don't apply to this one. A page can also
  // open on an older prefetched lineup, a moment before the one they belong to.
  const { slots, undo, editing }: Omit<Edits, "base"> = found?.base === base ? found : { slots: saved, undo: [], editing: false };
  function edit(next: Partial<Omit<Edits, "base">> | null) {
    if (next) kept.set(key, { base, slots, undo, editing, ...next });
    else kept.delete(key);
    listeners.forEach((listener) => listener());
  }
  return { slots, undo, editing, edit };
}
