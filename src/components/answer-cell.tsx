"use client";
import { useRef, useTransition } from "react";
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
 * A native select, so it works with keyboard and screen readers; it saves on change.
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
  const ref = useRef<HTMLFormElement>(null);
  const [pending, start] = useTransition();
  return (
    <form ref={ref} action={(fd) => start(() => captainSetAnswerAction(fd))}>
      <input type="hidden" name="teamId" value={teamId} />
      <input type="hidden" name="matchId" value={matchId} />
      <input type="hidden" name="personId" value={personId} />
      <select
        name="response"
        aria-label={label}
        defaultValue={answer ?? ""}
        disabled={pending}
        onChange={() => ref.current?.requestSubmit()}
        className={cn("w-[7rem] cursor-pointer appearance-none rounded-md border border-transparent bg-transparent px-1.5 py-1 text-xs hover:border-line hover:bg-subtle focus:border-line", TONE[answer ?? "none"], pending && "opacity-60")}
      >
        {!answer && <option value="">{asked ? "○ No answer" : "– Not asked"}</option>}
        <option value="yes">● Yes</option>
        <option value="maybe">◐ Maybe</option>
        <option value="no">✕ No</option>
      </select>
    </form>
  );
}
