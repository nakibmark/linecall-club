"use client";

import { startTransition, useActionState, useState } from "react";
import { sendScheduleNoticeNowAction } from "@/app/actions";
import { cn } from "@/components/kit";

export type PendingNoticeInfo = {
  text: string;
  isError: boolean;
  /** The last edit the notice covers. */
  changedAt: number;
};

/**
 * Stays mounted on an event row after a captain clicks "Send now" so the
 * delivery summary (or error) remains visible even after revalidation clears
 * the pending `schedule_notice` row.
 */
export function PendingScheduleNotice({
  teamId,
  matchId,
  eventLabel,
  pending,
}: {
  teamId: string;
  matchId: string;
  eventLabel: string;
  pending: PendingNoticeInfo | null;
}) {
  const [state, formAction, busy] = useActionState(sendScheduleNoticeNowAction, undefined);
  const [sentFor, setSentFor] = useState<number>();
  // A newer edit is waiting, so the last result no longer describes this row.
  const result = !busy && (!pending || pending.changedAt === sentFor) ? state : undefined;
  if (!pending && !result) return null;

  return (
    <div className="mb-3 space-y-1 pl-15 text-xs @min-[55rem]:pl-19">
      {pending && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className={cn(pending.isError ? "text-no" : "text-muted")}>{pending.text}</span>
          <form
            action={formAction}
            aria-busy={busy}
            onSubmit={(e) => {
              e.preventDefault();
              if (busy) return;
              setSentFor(pending.changedAt);
              const fd = new FormData(e.currentTarget);
              startTransition(() => formAction(fd));
            }}
          >
            <input type="hidden" name="teamId" value={teamId} />
            <input type="hidden" name="matchId" value={matchId} />
            <button
              type="submit"
              disabled={busy}
              aria-label={`Send schedule update for ${eventLabel} now`}
              className="btn btn-sm"
            >
              Send now
            </button>
          </form>
        </div>
      )}
      {result && (
        <p role="status" className={cn("text-sm", result.error ? "text-no" : "text-muted")}>
          {result.error ?? result.message}
        </p>
      )}
    </div>
  );
}
