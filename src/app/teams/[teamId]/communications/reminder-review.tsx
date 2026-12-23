"use client";

import { useState } from "react";
import { pingAction } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/forms";
import { Sheet } from "@/components/sheet";

/** Freeze the list while it is open. The server still excludes later replies and repeated submissions. */
type Recipient = { id: string; name: string; pings: number };

export function ReminderReview({ teamId, broadcastId, people }: { teamId: string; broadcastId: string; people: Recipient[] }) {
  const [review, setReview] = useState<Recipient[] | null>(null);
  if (!people.length && !review) return null;
  return (
    <ActionForm action={pingAction} onResult={() => setReview(null)}>
      <button type="button" aria-haspopup="dialog" className="btn btn-sm" onClick={() => setReview(people)}>
        {people.length === 1 ? <>Remind<span className="sr-only"> {people[0].name}</span></> : `Review reminders (${people.length})`}
      </button>
      {review && (
        <Sheet open title="Send a reminder?" onClose={() => setReview(null)}>
          <input type="hidden" name="teamId" value={teamId} />
          <input type="hidden" name="broadcastId" value={broadcastId} />
          {review.map((r) => <input key={r.id} type="hidden" name="reminder" value={`${r.id}:${r.pings}`} />)}
          <p className="mb-4 text-sm">{review.map((r) => r.name).join(", ")}</p>
          <SubmitButton>Send to {review.length} {review.length === 1 ? "player" : "players"}</SubmitButton>
        </Sheet>
      )}
    </ActionForm>
  );
}
