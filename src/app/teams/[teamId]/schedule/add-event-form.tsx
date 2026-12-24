"use client";

import { useState } from "react";
import { createEventAction } from "@/app/actions";
import { EventFields, type EventDefaults } from "@/components/event-fields";
import { ActionForm, SubmitButton } from "@/components/forms";

export function AddEventForm({ teamId, timezone, defaults, onAdded }: {
  teamId: string;
  timezone: string;
  defaults: EventDefaults;
  onAdded?: (message: string) => void;
}) {
  const [entry, setEntry] = useState(0);
  return (
    <ActionForm
      action={createEventAction}
      className="@container space-y-4"
      resetOnSuccess
      onResult={({ error, message }) => {
        if (message && !error) {
          // Reset the type and any custom end along with the native form fields.
          setEntry((n) => n + 1);
          onAdded?.(message);
        }
      }}
    >
      <input type="hidden" name="teamId" value={teamId} />
      <EventFields key={entry} timezone={timezone} idPrefix={onAdded ? "calendar" : "new"} d={defaults} />
      <SubmitButton>Add event</SubmitButton>
    </ActionForm>
  );
}
