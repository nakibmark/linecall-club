"use client";
import Link from "next/link";
import { useRef, useState } from "react";
import { Send } from "lucide-react";
import { remindAction } from "@/app/actions";
import { ActionForm, SubmitButton } from "./forms";

type Named = { id: string; name: string };
export type RequestPlan = {
  first: Named[];
  again: Named[];
  ifNeeded: Named[];
  justAsked: string[];
  unreachable: Named[];
};

const players = (n: number) => `${n} player${n === 1 ? "" : "s"}`;

/** One line of a review: how many, what for, and who. */
export function ReviewLine({ title, names, children }: { title: string; names?: string[]; children?: React.ReactNode }) {
  return (
    <div>
      <dt className="font-medium">{title}</dt>
      <dd className="text-muted">{children ?? names?.join(", ")}</dd>
    </div>
  );
}

/**
 * The one action for the selected event: look over who would hear from you,
 * then send. A first request and a reminder read differently, and asking
 * people who said "If needed" again is up to the captain.
 */
export function RequestReview({ teamId, matchId, eventLabel, plan }: { teamId: string; matchId: string; eventLabel: string; plan: RequestPlan }) {
  const [open, setOpen] = useState(false);
  const [includeIfNeeded, setIncludeIfNeeded] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const waiting = plan.first.length + plan.again.length;
  const count = waiting + (includeIfNeeded || !waiting ? plan.ifNeeded.length : 0);
  const onlyIfNeeded = !waiting && plan.ifNeeded.length > 0;
  const word = plan.first.length ? "request" : onlyIfNeeded ? "follow-up" : "reminder";

  function close() {
    setOpen(false);
    requestAnimationFrame(() => opener.current?.focus());
  }

  return (
    <ActionForm action={remindAction} onResult={(r) => !r.error && setOpen(false)}>
      <input type="hidden" name="teamId" value={teamId} />
      <input type="hidden" name="matchId" value={matchId} />
      {(includeIfNeeded || onlyIfNeeded) && <input type="hidden" name="includeMaybe" value="1" />}
      {!count ? (
        <p className="muted">
          {plan.justAsked.length
            ? "Everyone who hasn’t answered was messaged in the last few minutes"
            : plan.unreachable.length
              ? `No way to reach ${plan.unreachable.map((p) => p.name).join(", ")}`
              : "Everyone has answered"}
        </p>
      ) : !open ? (
        <button ref={opener} type="button" className="btn-primary" aria-expanded={false} onClick={() => setOpen(true)}>
          Review {word} for {players(count)}
        </button>
      ) : (
        <div
          role="group"
          aria-labelledby="request-h"
          className="group-box space-y-4 py-4 text-sm"
          onKeyDown={(e) => {
            if (e.key === "Escape") close();
          }}
        >
          <h3 id="request-h" className="h2">
            Ask about {eventLabel}
          </h3>
          <dl className="space-y-3">
            {plan.first.length > 0 && <ReviewLine title={`First request to ${players(plan.first.length)}`} names={plan.first.map((p) => p.name)} />}
            {plan.again.length > 0 && <ReviewLine title={`Reminder to ${players(plan.again.length)}`} names={plan.again.map((p) => p.name)} />}
            {onlyIfNeeded && <ReviewLine title={`Follow-up to ${players(plan.ifNeeded.length)} who said If needed`} names={plan.ifNeeded.map((p) => p.name)} />}
            {plan.justAsked.length > 0 && <ReviewLine title="Skipping, messaged in the last few minutes" names={plan.justAsked} />}
            {plan.unreachable.length > 0 && (
              <ReviewLine title="No way to reach">
                {plan.unreachable.map((p, i) => (
                  <span key={p.id}>
                    {i > 0 && ", "}
                    <Link href={`/teams/${teamId}/roster?player=${p.id}&tab=contact`} className="underline underline-offset-4">
                      {p.name}
                    </Link>
                  </span>
                ))}
              </ReviewLine>
            )}
          </dl>
          {waiting > 0 && plan.ifNeeded.length > 0 && (
            <label className="flex items-start gap-2.5">
              <input type="checkbox" className="mt-0.5 size-4 accent-foreground" checked={includeIfNeeded} onChange={(e) => setIncludeIfNeeded(e.target.checked)} />
              <span>
                Also ask {plan.ifNeeded.length === 1 ? "the player" : `the ${plan.ifNeeded.length} players`} who said If needed
                <span className="block text-muted">{plan.ifNeeded.map((p) => p.name).join(", ")}</span>
              </span>
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            <SubmitButton>
              <Send aria-hidden className="h-4 w-4" /> Send to {players(count)}
            </SubmitButton>
            <button type="button" className="btn" onClick={close}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </ActionForm>
  );
}
