import type { Response } from "@/db/schema";
import { AnswerMark } from "./kit";

const LABEL: Record<Response | "none", string> = { yes: "Yes", maybe: "If needed", no: "No", none: "No answer" };

/** Answer as shape + word (short: shape only, word for screen readers). */
export function AnswerPill({ answer, short }: { answer: Response | null; short?: boolean }) {
  const k = answer ?? "none";
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${k === "none" ? "text-muted" : "text-foreground"}`}>
      <AnswerMark answer={answer} />
      {short ? <span className="sr-only">{LABEL[k]}</span> : LABEL[k]}
    </span>
  );
}

export function answerStyle(answer: Response | null) {
  return answer ? "text-foreground" : "text-muted";
}

export function Counts({ c }: { c: { yes: number; maybe: number; no: number; none: number } }) {
  const items: [Response | null, number, string][] = [
    ["yes", c.yes, "yes"],
    ["maybe", c.maybe, "if needed"],
    ["no", c.no, "no"],
    [null, c.none, "no answer"],
  ];
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs font-medium">
      {items.map(([a, n, l]) => (
        <span key={l} className={`inline-flex items-center gap-1.5 ${a ? "" : "text-muted"}`}>
          <AnswerMark answer={a} />
          {n} {l}
        </span>
      ))}
    </div>
  );
}
