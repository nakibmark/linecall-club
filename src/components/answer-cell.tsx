"use client";
import { useOptimistic, useState, useTransition } from "react";
import type { Response } from "@/db/schema";
import { captainSetAnswerAction } from "@/app/actions";
import { cn } from "./kit";

const TONE: Record<Response | "none", string> = {
  yes: "text-foreground font-semibold",
  maybe: "text-foreground",
  no: "text-foreground",
  none: "text-muted",
};

/**
 * Captain records an answer for a player (told in person, by phone...).
 * A native select, so it works with keyboard and screen readers. It shows the
 * new answer straight away and saves in the background; if the save fails, it
 * goes back to the saved answer.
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
      <select
        aria-label={label}
        aria-busy={pending}
        value={shown ?? ""}
        onChange={(e) => save(e.target.value as Response)}
        className={cn(
          "w-[7rem] cursor-pointer appearance-none rounded-md border border-transparent bg-transparent px-1.5 py-1 text-xs hover:border-line hover:bg-subtle focus:border-line pointer-coarse:w-[8.5rem] pointer-coarse:text-base",
          TONE[shown ?? "none"],
        )}
      >
        {!shown && <option value="">{asked ? "○ No answer" : "– Not asked"}</option>}
        <option value="yes">● Yes</option>
        <option value="maybe">◐ Maybe</option>
        <option value="no">✕ No</option>
      </select>
      {failed && (
        <span role="alert" className="block px-1.5 text-xs text-no">
          Not saved. Try again.
        </span>
      )}
    </>
  );
}
