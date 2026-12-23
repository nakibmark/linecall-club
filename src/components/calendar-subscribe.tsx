"use client";

import { useActionState, useId, useRef, useState } from "react";
import { CalendarPlus, Copy, X } from "lucide-react";
import { calendarAction } from "@/app/calendar-actions";
import type { CalendarScope } from "@/db/schema";
import type { SubscriptionInfo } from "@/lib/calendar/subscriptions";

const options: Record<CalendarScope, [string, string]> = {
  team: ["Team schedule", "Every match, practice, clinic, and social event"],
  matches: ["Matches only", "Home and away matches for this team"],
  other: ["Practices & other events", "Practices, clinics, and social events"],
  "all-teams": ["All teams I captain", "Every event across the teams you captain or co-captain"],
  personal: ["My schedule", "Everything you said yes or if needed to, with matches marked as playing or alternate once the lineup is out"],
  "player-team": ["Team schedule", "Every team event, even when you aren’t playing"],
};

function CalendarLink({ url }: { url: string }) {
  const [status, setStatus] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setStatus("Link copied");
    } catch {
      setStatus("Select and copy the link above");
    }
  }
  return (
    <div className="space-y-3">
      <p className="text-sm font-medium">Copy this private link now, since it’s only shown once</p>
      <input aria-label="Private calendar URL" className="input min-h-11 text-base" value={url} readOnly onFocus={e => e.target.select()} />
      <div className="flex flex-wrap items-center gap-2">
        <a className="btn-primary min-h-11" href={url.replace(/^https?:/, "webcal:")} referrerPolicy="no-referrer">Apple Calendar</a>
        <button className="btn min-h-11" type="button" onClick={copy}><Copy className="size-4" aria-hidden />Copy link</button>
        <span role="status" className="text-sm">{status}</span>
      </div>
      <p className="muted">Paste it into Google Calendar (Other calendars → From URL on desktop) or Outlook (Add calendar → Subscribe from web)</p>
    </div>
  );
}

type Props = { initial: SubscriptionInfo[] } & ({ teamId: string } | { invitation: string });

export function CalendarSubscribe(props: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const selectId = useId();
  const player = "invitation" in props;
  const choices: CalendarScope[] = player ? ["personal", "player-team"] : ["team", "matches", "other", "all-teams"];
  const [scope, setScope] = useState(choices[0]);
  const [state, action, pending] = useActionState(calendarAction, undefined);
  const active = (state?.links ?? props.initial).find(link => link.scope === scope);
  const [label, description] = options[scope];

  return (
    <div>
      <button type="button" className="btn min-h-11" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
        <CalendarPlus aria-hidden className="size-4" />
        Subscribe to calendar
      </button>
      <dialog
        ref={dialog}
        aria-labelledby={titleId}
        closedby="closerequest"
        className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md flex-col overflow-hidden rounded-2xl bg-card text-foreground shadow-xl open:flex backdrop:bg-black/40"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 pt-3 pr-3 pl-5 sm:pt-4 sm:pr-4 sm:pl-6">
          <h2 id={titleId} className="text-xl font-semibold tracking-tight">Subscribe to calendar</h2>
          <button
            type="button"
            aria-label="Close calendar settings"
            className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-full hover:bg-subtle"
            onClick={() => dialog.current?.close()}
          >
            <X aria-hidden className="size-5" />
          </button>
        </div>
        <div className="space-y-5 overflow-y-auto overscroll-contain px-5 pt-3 pb-5 sm:px-6 sm:pb-6">
          <div>
            <label className="label" htmlFor={selectId}>What should appear on your calendar?</label>
            <select id={selectId} className="input min-h-11 text-base" value={scope} disabled={pending}
              onChange={e => setScope(choices.find(value => value === e.target.value) ?? choices[0])}>
              {choices.map(value => <option key={value} value={value}>{options[value][0]}</option>)}
            </select>
            <p className="muted mt-2">{description}</p>
          </div>
          {state?.error && <p className="text-sm text-no" role="alert">{state.error}</p>}
          {state?.message && <p className="text-sm" role="status">{state.message}</p>}
          {active && state?.scope === scope && state.url && <CalendarLink key={state.url} url={state.url} />}
          <form action={action} className="space-y-3">
            {player ? <input type="hidden" name="invitation" value={props.invitation} /> : <input type="hidden" name="teamId" value={props.teamId} />}
            {active ? (
              <>
                <input type="hidden" name="id" value={active.id} />
                <p className="muted">Active until {active.expiresAt.toISOString().slice(0, 10)} (revoke it first if you want a new one)</p>
                <button type="submit" name="intent" value="revoke" disabled={pending} className="btn min-h-11"
                  onClick={e => { if (!window.confirm(`Stop updates for every device using this ${label} link?`)) e.preventDefault(); }}>
                  Revoke link
                </button>
              </>
            ) : (
              <>
                <input type="hidden" name="scope" value={scope} />
                <p className="muted">Anyone with the link can view this calendar; it expires after a year and can be revoked anytime</p>
                <button type="submit" name="intent" value="create" disabled={pending} className="btn-primary min-h-11 w-full">Create private link</button>
              </>
            )}
          </form>
          <p className="muted border-t border-line pt-3">Calendars refresh automatically, though updates can take up to a day to appear</p>
        </div>
      </dialog>
    </div>
  );
}
