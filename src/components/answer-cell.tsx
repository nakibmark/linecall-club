"use client";
import { useOptimistic, useState, useTransition } from "react";
import type { Response } from "@/db/schema";
import { captainSetAnswerAction } from "@/app/actions";
import { noteEntry } from "@/lib/last-entry";
import { AnswerMark, answerLabel, cn } from "./kit";

const TONE: Record<Response | "none", string> = {
  yes: "text-foreground font-semibold",
  maybe: "text-foreground",
  no: "text-muted",
  none: "text-muted",
};

/**
 * Captain records an answer for a player (told in person, by phone...).
 * Uses a real native select stretched over a quiet AnswerMark display so
 * keyboard navigation, mobile pickers, and screen readers work natively
 * without noisy Unicode glyphs in every cell. A slip is taken back with
 * AnswerUndo, which can also go back to no answer.
 */
export function AnswerCell({
  teamId,
  matchId,
  personId,
  answer,
  asked,
  label,
}: {
  teamId: string;
  matchId: string;
  personId: string;
  answer: Response | null;
  asked: boolean;
  /** Who and when, e.g. "Pat Lee, Sat 1/9 6:00pm". */
  label: string;
}) {
  const [shown, setShown] = useOptimistic(answer);
  const [pending, start] = useTransition();
  const [failed, setFailed] = useState(false);

  function save(response: Response) {
    setFailed(false);
    start(async () => {
      setShown(response);
      const fd = new FormData();
      for (const [k, v] of Object.entries({ teamId, matchId, personId, response })) fd.set(k, v);
      try {
        const r = await captainSetAnswerAction(fd);
        if (r?.eventId) noteEntry({ eventId: r.eventId, label, from: answer, to: response, dropoutLine: r.dropoutLine });
      } catch {
        // Offline or signed out: keep the grid on screen instead of the error page.
        setFailed(true);
      }
    });
  }

  return (
    <>
      <div
        className={cn(
          "relative inline-flex min-h-8 w-24 items-center rounded-md border border-transparent px-2 py-1 hover:border-line hover:bg-subtle has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent pointer-coarse:min-h-11 min-[22.5rem]:pointer-coarse:w-28",
          pending && "opacity-60",
        )}
      >
        <span aria-hidden className={cn("pointer-events-none inline-flex items-center gap-1.5 text-xs whitespace-nowrap", TONE[shown ?? "none"])}>
          <AnswerMark answer={shown} asked={asked} size={9} />
          {shown ? answerLabel(shown) : null}
        </span>
        <select
          aria-label={label}
          aria-busy={pending}
          value={shown ?? ""}
          onChange={(e) => save(e.target.value as Response)}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0 pointer-coarse:text-base"
        >
          {!shown && <option value="">{asked ? "No answer" : "Not asked"}</option>}
          <option value="yes">{answerLabel("yes")}</option>
          <option value="maybe">{answerLabel("maybe")}</option>
          <option value="no">{answerLabel("no")}</option>
        </select>
      </div>
      {failed && (
        <span role="alert" className="block px-1.5 text-xs text-no">
          Not saved, try again
        </span>
      )}
    </>
  );
}
