"use client";

import { useActionState, useEffect, useState } from "react";
import { surveyAnswerAction } from "@/app/actions";
import { CHOICE, Tick } from "./choice";
import { AutoSubmit, SubmitButton } from "./forms";

/**
 * A survey's choices, with the player's own filled in. A choice tapped in the
 * email (`tapped`) shows at once and is sent from the browser, because opening
 * a link must not record anything (ADR 0006).
 */
export function SurveyChoices({ token, choices, saved, tapped, missed }: {
  token: string;
  choices: string[];
  saved: string | null;
  tapped?: string;
  /** The email's choice isn't one of these, so there's nothing to send. */
  missed: boolean;
}) {
  // What the email said counts until they tap a choice here.
  const [link, setLink] = useState<{ tap?: string; missed?: boolean }>({ tap: tapped, missed });
  const [state, formAction, pending] = useActionState(surveyAnswerAction, undefined);
  useEffect(() => {
    // Drop a dead ?a= so reloading later doesn't bring the "choice is gone" notice back.
    if (missed && window.location.search) window.history.replaceState(null, "", window.location.pathname);
  }, [missed]);
  const chosen = pending || !state?.error ? (link.tap ?? saved) : saved;
  const saving = pending || (!state?.error && !!link.tap && link.tap !== saved);
  return (
    <>
      {tapped !== undefined && (
        <form id="onetap" action={formAction} className="hidden">
          <input type="hidden" name="token" value={token} />
          <input type="hidden" name="answer" value={tapped} />
          <AutoSubmit formId="onetap" />
        </form>
      )}
      {link.missed && <p role="status">The choice you tapped isn’t in this survey anymore, so pick one of these instead</p>}
      <form action={formAction} onSubmit={() => setLink({})} className="grid gap-2">
        <input type="hidden" name="token" value={token} />
        {choices.map((o) => (
          <SubmitButton
            key={o}
            name="answer"
            value={o}
            pressed={chosen === o}
            className={`flex min-h-14 min-w-0 items-center justify-between gap-3 rounded-2xl px-5 py-3 text-left wrap-anywhere ${CHOICE}`}
          >
            {o}
            <Tick />
          </SubmitButton>
        ))}
        {!pending && state?.error ? (
          <p role="alert" className="text-sm text-no">{state.error}</p>
        ) : (saving || chosen) && (
          <p role="status" className="text-sm text-muted">
            {saving ? "Saving…" : "Saved, and you can tap another choice to change it"}
          </p>
        )}
      </form>
    </>
  );
}
