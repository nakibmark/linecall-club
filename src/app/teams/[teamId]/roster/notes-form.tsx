"use client";
import { useEffect, useState } from "react";
import { saveNotesAction } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/forms";
import { useTypedEarly } from "@/components/saved-field";
import { useUnsavedWarning } from "@/components/unsaved";

/** Notes typed but not saved, by team and player. Only in this tab's memory: they're private, so nothing is written to the device. */
const drafts = new Map<string, string>();

export function NotesForm({ teamId, personId, name, notes }: { teamId: string; personId: string; name: string; notes: string }) {
  const key = `${teamId}:${personId}`;
  const [text, setText] = useState(() => drafts.get(key) ?? notes);
  const [seen, setSeen] = useState(notes);
  if (notes !== seen) {
    // Someone else saved these. Follow them unless there's typing to keep.
    setSeen(notes);
    if (text.trim() === seen.trim()) setText(notes);
  }
  useTypedEarly("notes", setText);
  // Saving trims the text, so spaces at the ends don't count as a change.
  const unsaved = text.trim() !== notes.trim();
  useEffect(() => {
    if (unsaved) drafts.set(key, text);
    else drafts.delete(key);
  }, [key, text, unsaved]);
  useUnsavedWarning(unsaved);

  return (
    <ActionForm action={saveNotesAction} className="group-box space-y-2 py-4">
      <input type="hidden" name="teamId" value={teamId} />
      <input type="hidden" name="personId" value={personId} />
      <label htmlFor="notes" className="block text-sm font-semibold">
        Captain&apos;s notes <span className="font-normal text-muted">(captains only)</span>
      </label>
      <textarea
        id="notes"
        name="notes"
        rows={4}
        value={text}
        onChange={(e) => setText(e.target.value)}
        className="input"
        placeholder="Strengths, preferred side, partners who work well, injuries…"
      />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton className="btn">Save notes</SubmitButton>
        {unsaved && (
          <>
            <span className="text-sm font-medium">Not saved yet</span>
            <button type="button" className="btn" onClick={() => setText(notes)}>
              Discard<span className="sr-only"> changes to notes on {name}</span>
            </button>
          </>
        )}
      </div>
    </ActionForm>
  );
}
