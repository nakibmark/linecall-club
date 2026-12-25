"use client";
import { useEffect, useEffectEvent, useState, useSyncExternalStore, useTransition } from "react";
import { X } from "lucide-react";
import { undoAnswerAction } from "@/app/actions";
import { lastEntry, noteEntry, onEntry, type Entry } from "@/lib/last-entry";
import { answerLabel } from "./kit";
import { isUndoKey } from "./undo-key";

/**
 * Says what was just entered in an AnswerCell and offers to take it back. It
 * stays until the next entry or until it's closed: nobody has to be quick.
 */
export function AnswerUndo({ teamId }: { teamId: string }) {
  const entry = useSyncExternalStore(onEntry, lastEntry, () => null);
  const [result, setResult] = useState<{ entry: Entry; text: string } | null>(null);
  const [pending, start] = useTransition();
  useEffect(() => () => noteEntry(null), []);

  function undo() {
    if (!entry || pending) return;
    start(async () => {
      let text: string;
      try {
        const r = await undoAnswerAction(teamId, entry.eventId);
        if (!r.ok) text = r.error;
        else {
          text = `${entry.label}: back to ${answerLabel(r.restored).toLowerCase()}`;
          if (r.spotBack) text += ` and back in ${r.spotBack}. A message about it can’t be recalled, so let your co-captains know`;
        }
      } catch {
        // Offline or signed out: leave Undo there to try again.
        return setResult({ entry, text: "Couldn’t undo that, try again" });
      }
      setResult({ entry, text });
      noteEntry(null);
    });
  }

  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (!entry || !isUndoKey(e)) return;
    e.preventDefault();
    undo();
  });
  useEffect(() => {
    const listen = (e: KeyboardEvent) => onKey(e);
    document.addEventListener("keydown", listen);
    return () => document.removeEventListener("keydown", listen);
  }, []);

  const retry = result && entry === result.entry;
  const shown = entry && !retry ? `${entry.label}: ${answerLabel(entry.to)}` : result?.text;
  return (
    <div role="status" className="pointer-events-none fixed inset-x-0 bottom-0 z-30 flex justify-center pr-[calc(0.75rem+env(safe-area-inset-right))] pb-[max(0.75rem,env(safe-area-inset-bottom))] pl-[calc(0.75rem+env(safe-area-inset-left))]">
      {shown && (
        <div className="pointer-events-auto flex max-w-xl items-center gap-3 rounded-2xl border border-line bg-card py-1.5 pr-1.5 pl-4 text-sm shadow-lg">
          <span className="min-w-0 py-1">
            {shown}
            {entry?.dropoutLine && !retry && (
              <span className="block text-muted">
                This gave up {entry.dropoutLine}, and captains are told about it. Undo puts both back, but can’t recall a message
              </span>
            )}
          </span>
          {entry && (
            <button type="button" className="btn btn-sm shrink-0" onClick={undo} disabled={pending}>
              {pending ? "Undoing…" : "Undo"}
            </button>
          )}
          <button
            type="button"
            aria-label="Close"
            className="grid size-9 shrink-0 place-items-center rounded-full text-muted hover:bg-subtle pointer-coarse:size-11"
            onClick={() => {
              setResult(null);
              noteEntry(null);
            }}
          >
            <X aria-hidden className="h-4 w-4" />
          </button>
        </div>
      )}
    </div>
  );
}
