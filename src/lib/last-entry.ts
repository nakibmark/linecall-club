import type { Response } from "@/db/schema";

/** The answer a captain just entered for someone, so a slip can be taken back while they're looking at it. */
export type Entry = {
  eventId: string;
  label: string;
  from: Response | null;
  to: Response;
  /** The lineup spot this No gave up. Captains get a message about it in a few minutes. */
  dropoutLine: string | null;
};

// In memory only: every cell of a grid reports here, and one bar offers the Undo.
let last: Entry | null = null;
const listeners = new Set<() => void>();

export function noteEntry(entry: Entry | null) {
  last = entry;
  for (const l of listeners) l();
}

export const lastEntry = () => last;

export function onEntry(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
