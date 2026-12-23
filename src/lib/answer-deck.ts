import type { Response } from "@/db/schema";
import type { PlayerSpot } from "./player-spot";

/**
 * The state behind the stack of match cards on a player's page. Players leave
 * the page to check a calendar and come back minutes or days later, often to a
 * page the phone has thrown away and loads again. So everything they can see
 * or have tapped is in a cookie the server reads back (answer-deck-restore.ts),
 * and nothing here expires while the page is open.
 *
 * Runs in the browser: keep Zod and the database out of it.
 */

/** Set on the player's own page path, so each link keeps its own stack. */
export const DECK_COOKIE = "deck";

/**
 * An answer tapped here that the server hasn't confirmed, and the answers it
 * may replace. `givingUp` means the player knows this No costs them their
 * place in the lineup.
 */
export type Unsaved = { to: Response; from: (Response | null)[]; givingUp?: string };

export type DeckState = {
  /** The card on top. Null means the first one still waiting. */
  front: string | null;
  /** Cards answered in this stack, oldest first. They sit at the back. */
  done: string[];
  /** Nothing was left to answer, so events added later start a new stack. */
  finished: boolean;
  expanded: boolean;
  /** With the cards spread out, the one the player had scrolled to. */
  at: string | null;
  unsaved: Record<string, Unsaved>;
};

/** The stack from front to back: the top card, those still waiting by date, then the answered ones. */
export function deckOrder(ids: string[], answered: (id: string) => boolean, { front, done }: Pick<DeckState, "front" | "done">) {
  return [...new Set([...(front ? [front] : []), ...ids.filter((id) => !answered(id)), ...done])];
}

/** `spot` is the player's own place in the published lineup, when they have or gave up one. */
export type SaveResult = { ok: true; spot?: PlayerSpot } | { ok: false; error: string; spot?: PlayerSpot };

/** The place in the lineup in a reply from our own endpoint, or nothing if it isn't one we know. */
function readSpot(spot: unknown): PlayerSpot | undefined {
  if (typeof spot !== "object" || spot === null || !("state" in spot)) return undefined;
  if (spot.state === "replaced") return { state: "replaced" };
  const line = "line" in spot && typeof spot.line === "string" ? spot.line : undefined;
  return line && (spot.state === "playing" || spot.state === "gave-up") ? { state: spot.state, line } : undefined;
}

/** Rejects when it's worth trying again (offline, timed out, server trouble). */
export async function postAnswer(token: string, matchId: string, response: Response, givingUp?: string): Promise<SaveResult> {
  const res = await fetch("/api/answer", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    // The lineup may have come out after this page loaded, so a No the player
    // wasn't warned about is checked with them before it gives up a place.
    body: JSON.stringify({ token, matchId, response, ...(response === "no" && { askBeforeDropout: true, giveUpLine: givingUp }) }),
    // Finish sending even if the player switches apps or closes the page now.
    keepalive: true,
    signal: AbortSignal.timeout(20_000),
  });
  // A redirect to a sign-in page or a truncated reply is not a confirmed save.
  const reply: unknown = res.ok || res.status === 400 || res.status === 409 ? await res.json().catch(() => null) : null;
  if (!reply || typeof reply !== "object") throw new Error(`Answer not saved (${res.status})`);
  const error = "error" in reply ? reply.error : undefined;
  const spot = readSpot("spot" in reply ? reply.spot : null);
  if (res.ok && "ok" in reply && reply.ok === true) return { ok: true, ...(spot && { spot }) };
  if (typeof error === "string") return { ok: false, error, ...(spot && { spot }) };
  throw new Error(`Answer not saved (${res.status})`);
}

export type QueueState = {
  /** Tapped, not confirmed by the server yet. */
  unsaved: Record<string, Unsaved>;
  /** Confirmed since the page loaded. */
  saved: Record<string, Response>;
  /** Unsaved answers that failed at least once and are being retried. */
  failing: string[];
  /** The last answer the server turned down, and why. */
  refused: { id: string; error: string } | null;
  /** The player's place in each lineup, as of the last save. Newer than what the page loaded with. */
  spots?: Record<string, PlayerSpot | null>;
  /** A No that would give up this line, waiting for the player to say they mean it. */
  asking?: { id: string; line: string };
};

/**
 * Sends answers one at a time per match, so the last tap always wins, and
 * keeps trying until the server accepts or refuses each one.
 */
export class AnswerQueue {
  private state: QueueState;
  private listeners = new Set<() => void>();
  private sending = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private failures = 0;

  constructor(
    private send: (id: string, to: Response, givingUp?: string) => Promise<SaveResult>,
    unsaved: Record<string, Unsaved> = {},
  ) {
    this.state = { unsaved, saved: {}, failing: [], refused: null };
  }

  get = () => this.state;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private set(next: Partial<QueueState>) {
    this.state = { ...this.state, ...next };
    for (const l of this.listeners) l();
  }

  /** `shown` is the answer on screen before this tap. */
  put(id: string, to: Response, shown: Response | null, givingUp?: string) {
    if (this.state.asking) this.set({ asking: undefined });
    const waiting = this.state.unsaved[id];
    if (!waiting && shown === to) return;
    // A superseded answer may still have reached the server, so it's one we may replace.
    const from = waiting ? [...new Set([...waiting.from, waiting.to])] : [shown];
    this.set({ unsaved: { ...this.state.unsaved, [id]: { to, from, ...(givingUp && { givingUp }) } }, refused: this.state.refused?.id === id ? null : this.state.refused });
    void this.flush(id);
  }

  /** Hold a No until the player agrees to give up their place. Nothing is sent. */
  ask(id: string, line: string) {
    this.set({ asking: { id, line } });
  }

  keep = () => this.set({ asking: undefined });

  /** Try everything unsaved now: on load, when the app comes back, when the phone is online again. */
  retry = () => {
    clearTimeout(this.timer);
    this.timer = undefined;
    for (const id of Object.keys(this.state.unsaved)) void this.flush(id);
  };

  stop() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private async flush(id: string) {
    if (this.sending.has(id)) return;
    this.sending.add(id);
    try {
      for (let item = this.state.unsaved[id]; item; item = this.state.unsaved[id]) {
        const result = await (item.givingUp ? this.send(id, item.to, item.givingUp) : this.send(id, item.to));
        this.failures = 0;
        const changed = this.state.unsaved[id] !== item;
        const failing = this.state.failing.filter((f) => f !== id);
        const unsaved = { ...this.state.unsaved };
        if (!changed) delete unsaved[id];
        if (result.ok) {
          const spots = result.spot || this.state.spots ? { spots: { ...this.state.spots, [id]: result.spot ?? null } } : {};
          this.set({ unsaved, failing, saved: { ...this.state.saved, [id]: item.to }, ...spots });
        } else if (result.spot?.state === "playing") {
          if (changed) this.set({ unsaved, failing });
          else this.set({ unsaved, failing, spots: { ...this.state.spots, [id]: result.spot }, asking: { id, line: result.spot.line } });
        } else this.set({ unsaved, failing, refused: changed ? this.state.refused : { id, error: result.error } });
      }
    } catch {
      this.set({ failing: [...new Set([...this.state.failing, id])] });
      this.timer ??= setTimeout(this.retry, Math.min(60_000, 3_000 * 2 ** this.failures++));
    } finally {
      this.sending.delete(id);
    }
  }
}
