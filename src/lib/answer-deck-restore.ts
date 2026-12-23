import "server-only";
import { z } from "zod";
import { RESPONSES, type Response } from "@/db/schema";
import type { DeckState } from "./answer-deck";

const response = z.enum(RESPONSES);
const savedDeck = z.object({
  front: z.string().nullable(),
  done: z.array(z.string()),
  finished: z.boolean(),
  expanded: z.boolean(),
  at: z.string().nullable(),
  unsaved: z.record(z.string(), z.object({ to: response, from: z.array(response.nullable()), givingUp: z.string().min(1).max(64).optional().catch(undefined) })),
});

function parse(cookie: string | undefined): DeckState | null {
  if (!cookie) return null;
  try {
    return savedDeck.safeParse(JSON.parse(cookie)).data ?? null;
  } catch {
    return null;
  }
}

/**
 * Put a player's stack back the way they left it. `cards` are the upcoming
 * events by date with the saved answers; `focus` is the event a message link
 * points at, which goes on top.
 */
export function restoreDeck(cookie: string | undefined, cards: { id: string; answer: Response | null }[], focus?: string | null): DeckState {
  const saved = parse(cookie);
  const answers = new Map(cards.map((c) => [c.id, c.answer]));
  const known = (id: string | null | undefined): id is string => !!id && answers.has(id);

  // Send an unconfirmed tap again only over the answers it was meant to
  // replace: a newer one (by text, or from the captain) stays.
  const unsaved = Object.fromEntries(
    Object.entries(saved?.unsaved ?? {}).filter(([id, u]) => known(id) && u.to !== answers.get(id) && u.from.includes(answers.get(id) ?? null)),
  );
  const answered = (id: string) => !!(unsaved[id] ?? answers.get(id));
  const waiting = cards.filter((c) => !answered(c.id));

  const resumed = !!saved && !(saved.finished && waiting.length);
  const done = resumed ? saved.done.filter((id) => known(id) && answered(id)) : [];
  const front = known(focus) ? focus : resumed && known(saved.front) ? saved.front : (waiting[0]?.id ?? done.at(-1) ?? cards[0]?.id ?? null);
  return {
    front,
    done,
    finished: !waiting.length,
    expanded: resumed && saved.expanded && !known(focus),
    at: resumed && known(saved.at) ? saved.at : null,
    unsaved,
  };
}
