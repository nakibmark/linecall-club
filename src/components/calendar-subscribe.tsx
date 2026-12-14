"use client";

import { useActionState, useId, useState } from "react";
import { CalendarPlus, ChevronDown, Copy } from "lucide-react";
import { calendarAction } from "@/app/calendar-actions";
import type { CalendarScope } from "@/db/schema";
import type { SubscriptionInfo } from "@/lib/calendar/subscriptions";

const options: Record<CalendarScope, [string, string]> = {
  team: ["Team schedule", "Every match, practice, clinic and social event for this team."],
  matches: ["Matches only", "All home and away matches for this team."],
  other: ["Practices & other events", "Practices, clinics and social events for this team."],
  "all-teams": ["All teams I captain", "Every event for teams you currently captain or co-captain."],
  personal: ["My schedule", "Matches you’re listed for and other events you’ve said yes to. Declined matches drop off."],
  "player-team": ["Team schedule", "Every team event, even when you’re not playing."],
};

function CalendarLink({ url }: { url: string }) {
  const [status, setStatus] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setStatus("Link copied.");
    } catch {
      setStatus("Select and copy the link above.");
    }
  }
  return (
    <div className="space-y-3">
      <p className="text-sm font-medium">Save this private link now. It’s shown only once.</p>
      <input aria-label="Private calendar URL" className="input" value={url} readOnly onFocus={e => e.target.select()} />
      <div className="flex flex-wrap items-center gap-2">
        <a className="btn-primary min-h-11" href={url.replace(/^https?:/, "webcal:")} referrerPolicy="no-referrer">Apple Calendar</a>
        <button className="btn min-h-11" type="button" onClick={copy}><Copy className="size-4" aria-hidden />Copy link</button>
        <span role="status" className="text-sm">{status}</span>
      </div>
      <p className="muted">In Google Calendar on a computer, choose Other calendars → From URL. In Outlook, choose Add calendar → Subscribe from web. Paste the link there.</p>
    </div>
  );
}

type Props = { initial: SubscriptionInfo[] } & ({ teamId: string } | { invitation: string });

export function CalendarSubscribe(props: Props) {
  const selectId = useId();
  const player = "invitation" in props;
  const choices: CalendarScope[] = player ? ["personal", "player-team"] : ["team", "matches", "other", "all-teams"];
  const [scope, setScope] = useState(choices[0]);
  const [state, action, pending] = useActionState(calendarAction, undefined);
  const active = (state?.links ?? props.initial).find(link => link.scope === scope);
  const [label, description] = options[scope];

  return (
    <details className="group min-w-0">
      <summary className="btn min-h-11 w-fit list-none [&::-webkit-details-marker]:hidden">
        <CalendarPlus aria-hidden className="size-4" />
        Subscribe to calendar
        <ChevronDown aria-hidden className="size-4 group-open:rotate-180" />
      </summary>
      <div className="group-box mt-3 max-w-lg space-y-4 py-5">
        <div>
          <label className="label" htmlFor={selectId}>What should appear on your calendar?</label>
          <select id={selectId} className="input min-h-11" value={scope} disabled={pending}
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
              <p className="muted">Link active until {active.expiresAt.toISOString().slice(0, 10)}. To replace it, revoke it first.</p>
              <button type="submit" name="intent" value="revoke" disabled={pending} className="btn min-h-11"
                onClick={e => { if (!window.confirm(`Stop updates for every device using this ${label} link?`)) e.preventDefault(); }}>
                Revoke link
              </button>
            </>
          ) : (
            <>
              <input type="hidden" name="scope" value={scope} />
              <p className="muted">Anyone with the link can read this calendar for one year. You can revoke it at any time.</p>
              <button type="submit" name="intent" value="create" disabled={pending} className="btn-primary min-h-11">Create private link</button>
            </>
          )}
        </form>
        <p className="muted border-t border-line pt-3">Your calendar app refreshes automatically. Changes can take a day or more to appear.</p>
      </div>
    </details>
  );
}
