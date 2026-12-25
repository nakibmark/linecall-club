"use client";

import { useContext, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { Match } from "@/db/schema";
import { updateMatchAction } from "@/app/actions";
import { EventFields, savedEventFields, type EventDefaults } from "@/components/event-fields";
import { ActionForm, SaveStatus, SubmitButton } from "@/components/forms";
import { SavedSelect } from "@/components/saved-field";

/**
 * Newer details can arrive while an event is being edited, from a co-captain or
 * after opening on a prefetched page. Fields nobody touched follow them. If any
 * were edited, the form keeps the version it started from, which the server
 * refuses to save over the newer one, and asks which to go with.
 */
export function EventEditForm({ teamId, matchId, timezone, version, status, defaults }: {
  teamId: string;
  matchId: string;
  timezone: string;
  /** `eventVersion` of the event that `status` and `defaults` are from. */
  version: string;
  status: Match["status"];
  defaults: EventDefaults;
}) {
  const [startOver, setStartOver] = useState(0);
  return (
    <ActionForm key={startOver} action={updateMatchAction} lockWhilePending className="@container space-y-3">
      <input type="hidden" name="teamId" value={teamId} />
      <input type="hidden" name="matchId" value={matchId} />
      <EventFields idPrefix={matchId} timezone={timezone} d={defaults} />
      <div className="max-w-xs">
        <label className="label" htmlFor={`${matchId}-status`}>Status</label>
        <SavedSelect id={`${matchId}-status`} name="status" saved={status} className="input">
          <option value="scheduled">Scheduled</option>
          <option value="played">Played</option>
          <option value="cancelled">Cancelled</option>
        </SavedSelect>
      </div>
      <p className="muted">Quick edits to time or location combine into one message, while cancellations and changes within a day go out right away</p>
      <SaveOrChoose version={version} saved={{ ...savedEventFields(defaults, timezone), status }} onUseTheirs={() => setStartOver((n) => n + 1)} />
    </ActionForm>
  );
}

/** Goes after the fields, so that its effect runs once they have followed a new version. */
function SaveOrChoose({ version, saved, onUseTheirs }: { version: string; saved: Record<string, string>; onUseTheirs: () => void }) {
  const [base, setBase] = useState(version);
  const save = useContext(SaveStatus);
  const input = useRef<HTMLInputElement>(null);

  // This reads the fields rather than listening for input, which misses typing from before the page was ready.
  const followIfUnedited = useEffectEvent(() => {
    const fields = input.current?.form?.elements;
    const unedited = fields && Object.entries(saved).every(([name, value]) => {
      const field = fields.namedItem(name);
      if (field instanceof HTMLInputElement && field.validity.badInput) return false;
      return !(field instanceof HTMLInputElement || field instanceof HTMLSelectElement || field instanceof RadioNodeList) || field.value === value;
    });
    if (unedited) setBase(version);
  });
  useLayoutEffect(() => {
    if (save !== "saving") followIfUnedited();
  }, [version, save]);

  return (
    <>
      <input ref={input} type="hidden" name="eventVersion" value={base} />
      {base === version || save === "saving" ? (
        <SubmitButton>Save changes</SubmitButton>
      ) : (
        <div className="space-y-2">
          <p role="status" className="text-sm">Someone else changed this event while you were editing it</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn" onClick={() => setBase(version)}>Keep my edits</button>
            <button type="button" className="btn" onClick={onUseTheirs}>Use their version</button>
          </div>
        </div>
      )}
    </>
  );
}
