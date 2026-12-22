"use client";
import { useOptimistic, useState, useTransition } from "react";
import type { Response } from "@/db/schema";
import { captainSetAnswerAction } from "@/app/actions";
import { AnswerMark, cn } from "./kit";

const TONE: Record<Response | "none", string> = {
  yes: "text-foreground font-semibold",
  maybe: "text-foreground",
  no: "text-muted",
  none: "text-muted",
};

const WORD: Record<Response, string> = {
  yes: "Yes",
  maybe: "Maybe",
  no: "No",
};

/**
 * Captain records an answer for a player (told in person, by phone...).
 * Uses a real native select stretched over a quiet AnswerMark display so
 * keyboard navigation, mobile pickers, and screen readers work natively
 * without noisy Unicode glyphs in every cell.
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
        await captainSetAnswerAction(fd);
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
          "relative inline-flex min-h-8 w-20 items-center rounded-md border border-transparent px-2 py-1 hover:border-line hover:bg-subtle has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent pointer-coarse:min-h-10 pointer-coarse:w-24",
          pending && "opacity-60",
        )}
      >
        <span aria-hidden className={cn("pointer-events-none inline-flex items-center gap-1.5 text-xs whitespace-nowrap", TONE[shown ?? "none"])}>
          <AnswerMark answer={shown} asked={asked} size={9} />
          {shown ? WORD[shown] : null}
        </span>
        <select
          aria-label={label}
          aria-busy={pending}
          value={shown ?? ""}
          onChange={(e) => save(e.target.value as Response)}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0 pointer-coarse:text-base"
        >
          {!shown && <option value="">{asked ? "No answer" : "Not asked"}</option>}
          <option value="yes">Yes</option>
          <option value="maybe">Maybe</option>
          <option value="no">No</option>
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
