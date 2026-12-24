"use client";
import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CalendarClock, Mail, MessageSquare, Send } from "lucide-react";
import type { BroadcastKind } from "@/db/schema";
import { saveBroadcastAction, type BroadcastReview } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/forms";
import { cn } from "@/components/kit";
import { ReviewLine } from "@/components/request-review";
import { SavedCheckbox, SavedInput, SavedTextarea, showsSaved } from "@/components/saved-field";

export type Draft = {
  id: string;
  scheduled: boolean;
  updatedAt: string;
  title: string;
  body: string;
  options: string;
  matchId: string | null;
  includeSchedule: boolean;
  /** Value for the datetime-local field, in the team's time zone. */
  scheduledFor: string;
};

const players = (n: number) => `${n} player${n === 1 ? "" : "s"}`;

/**
 * Write a message, look over who gets it and when, then send. Return in any
 * field only opens the review: the review's own button is the one way out.
 *
 * Next.js keeps this on the page, hidden, when the captain goes elsewhere, and
 * a co-captain can save the same draft meanwhile. Untouched fields and the
 * review follow what's saved now. If the captain has edits that aren't saved,
 * the form asks which to go with.
 */
export function Composer({
  teamId,
  kind,
  draft,
  events,
  channels,
  reach,
  zone,
  closeHref,
  startInReview,
}: {
  teamId: string;
  kind: BroadcastKind;
  draft: Draft | null;
  events: { id: string; label: string }[];
  channels: ("sms" | "email")[];
  reach: { sms: number; email: number };
  /** "ET": the team's time zone. */
  zone: string;
  closeHref: string;
  startInReview: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const has = (id?: string | null) => events.some((e) => e.id === id);
  const missingEvent = !!draft && !has(draft.matchId);
  const savedEvent = missingEvent ? "" : draft?.matchId ?? events[0]?.id ?? "";
  // Unlike the other fields, React sets this one: the browser would replace an event that's gone with the next one.
  const [pickedEvent, setPickedEvent] = useState<string>();
  const event = pickedEvent === undefined ? savedEvent : has(pickedEvent) ? pickedEvent : "";

  // What's saved now. A review of anything older is dropped.
  const saved = JSON.stringify([draft, channels, savedEvent]);
  const [result, setResult] = useState<{ of: string; review: BroadcastReview } | null>(null);
  const review = result?.of === saved ? result.review : undefined;
  // What was saved when the form went to the server, until it answers.
  const [submitted, setSubmitted] = useState<string>();

  // The version the captain's edits were made to. The server refuses to save them over a newer one.
  const latest = draft?.updatedAt;
  const [version, setVersion] = useState(latest);
  const conflict = version !== latest && !submitted;
  useLayoutEffect(() => {
    const form = root.current?.querySelector("form");
    if (form && showsSaved(form)) setVersion(latest);
    // Fields wait for the answer to a form on its way (see saved-field.tsx), so look again after it.
  }, [latest, submitted]);
  const [startOver, setStartOver] = useState(0);
  function takeTheirs() {
    setStartOver((n) => n + 1);
    setPickedEvent(undefined);
    setVersion(latest);
  }

  // "Review and send" opens the review by itself, until the captain starts editing.
  const [opensReview, setOpensReview] = useState(startInReview);
  const [asked, setAsked] = useState(startInReview);
  if (asked !== startInReview) {
    setAsked(startInReview);
    setOpensReview(startInReview);
    setResult(null);
  }
  useEffect(() => {
    if (!opensReview || submitted || conflict || review) return;
    root.current?.querySelector<HTMLButtonElement>("[data-review]")?.click();
  }, [opensReview, submitted, conflict, review]);
  useEffect(() => {
    if (review) heading.current?.focus();
  }, [review]);

  function edit(field = "title") {
    setOpensReview(false);
    setResult(null);
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`[name="${CSS.escape(field)}"]`)?.focus());
  }

  return (
    <div ref={root} onInput={() => setOpensReview(false)} onSubmitCapture={() => setSubmitted((of) => of ?? saved)}>
      <ActionForm
        key={startOver}
        action={saveBroadcastAction}
        lockWhilePending
        // The action names what is missing. Safari can also refuse a date field that was cleared, without saying why.
        noValidate
        onResult={(r) => {
          setSubmitted(undefined);
          setResult(r.review ? { of: submitted ?? saved, review: r.review } : null);
          if (r.error) setOpensReview(false);
          if (r.error && result) edit(r.field);
        }}
      >
        <input type="hidden" name="teamId" value={teamId} />
        <input type="hidden" name="kind" value={kind} />
        {draft && <input type="hidden" name="broadcastId" value={draft.id} />}
        {draft && <input type="hidden" name="updatedAt" value={version} />}
        <div className={cn(review ? "hidden" : "grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]")}>
          <div className="space-y-3">
            {kind === "rsvp" && (
              <div>
                <label className="label" htmlFor="b-event">Event</label>
                <select id="b-event" name="matchId" value={event} data-saved={savedEvent} onChange={(e) => setPickedEvent(e.target.value === savedEvent ? undefined : e.target.value)} className="input" required>
                  {(!event || missingEvent) && (
                    <option value="" disabled>{events.length ? "Choose another event" : "No upcoming events"}</option>
                  )}
                  {events.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.label}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-muted">Skips players who already answered</p>
              </div>
            )}
            <div>
              <label className="label" htmlFor="b-title">{kind === "survey" ? "Question" : "Title"}</label>
              <SavedInput
                id="b-title"
                name="title"
                saved={draft?.title ?? (kind === "rsvp" ? "RSVP" : "")}
                className="input"
                required
                placeholder={kind === "survey" ? "Which night works for practice?" : kind === "newsletter" ? "Weekly team newsletter" : "Court change for Saturday"}
              />
            </div>
            {kind !== "rsvp" && (
              <div>
                <label className="label" htmlFor="b-body">{kind === "survey" ? "Details (optional)" : "Message"}</label>
                <SavedTextarea id="b-body" name="body" rows={kind === "newsletter" ? 8 : 4} saved={draft?.body ?? ""} className="input" />
              </div>
            )}
            {kind === "survey" && (
              <div>
                <label className="label" htmlFor="b-options">Choices (one per line, up to eight)</label>
                <SavedTextarea id="b-options" name="options" rows={4} saved={draft?.options ?? ""} className="input" placeholder={"Tuesday 7pm\nWednesday 7pm\nThursday 7pm"} />
              </div>
            )}
            {kind === "newsletter" && (
              <label className="flex items-center gap-2 text-sm pointer-coarse:min-h-11">
                <SavedCheckbox name="includeSchedule" saved={draft?.includeSchedule ?? true} /> Add the next three weeks of the schedule at the bottom
              </label>
            )}
          </div>
          <div className="space-y-4">
            <fieldset>
              <legend className="label">Send by</legend>
              <div className="space-y-1.5 text-sm">
                <label className="flex items-center gap-2 pointer-coarse:min-h-11">
                  <SavedCheckbox name="channels" value="email" saved={channels.includes("email")} /> <Mail aria-hidden className="h-4 w-4" /> Email (reaches {players(reach.email)})
                </label>
                <label className="flex items-center gap-2 pointer-coarse:min-h-11">
                  <SavedCheckbox name="channels" value="sms" saved={channels.includes("sms")} /> <MessageSquare aria-hidden className="h-4 w-4" /> Text (reaches {players(reach.sms)})
                </label>
              </div>
            </fieldset>
            <div>
              <label className="label" htmlFor="b-when">Send later ({zone})</label>
              <SavedInput id="b-when" type="datetime-local" name="scheduledFor" saved={draft?.scheduledFor ?? ""} className="input" />
            </div>
            {conflict ? (
              <div className="space-y-2">
                <p role="status" className="text-sm">Someone else changed this message while you were editing it</p>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn" onClick={() => setVersion(latest)}>Keep my edits</button>
                  <button type="button" className="btn" onClick={takeTheirs}>Use their version</button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {/* First in the form on purpose: Return in a field presses it. */}
                {!review && (
                  <SubmitButton name="intent" value="review" review>Review</SubmitButton>
                )}
                <SubmitButton className="btn" name="intent" value="draft">
                  {draft?.scheduled ? "Unschedule and save as draft" : "Save draft"}
                </SubmitButton>
              </div>
            )}
          </div>
        </div>
        {review && (
          <div className="space-y-4 text-sm">
            <input type="hidden" name="reviewed" value={review.key} />
            <input type="hidden" name="submissionId" value={review.submissionId} />
            {review.changed && <p role="alert">The message or recipient list changed. Check the updated review before continuing</p>}
            <h3 ref={heading} tabIndex={-1} className="h2 outline-none">
              {review.recipients.length ? `Goes to ${players(review.recipients.length)}` : "Nobody would get this"}
            </h3>
            <dl className="space-y-3">
              {review.event ? (
                <ReviewLine title="Ask about">{review.event}</ReviewLine>
              ) : (
                <ReviewLine title={review.title}>
                  <span className="whitespace-pre-line">{review.body}</span>
                  {review.options.length > 0 && <ul className="list-inside list-disc">{review.options.map((o) => <li key={o}>{o}</li>)}</ul>}
                  {review.includeSchedule && <span className="mt-1 block">Includes the next three weeks of the schedule by email</span>}
                </ReviewLine>
              )}
              {[...Map.groupBy(review.recipients, (r) => (r.channels.length > 1 ? "email and text" : r.channels[0] === "email" ? "email" : "text"))].map(([by, people]) => (
                <ReviewLine key={by} title={`${people.length} by ${by}`} names={people.map((r) => r.name)} />
              ))}
              {review.excluded.length > 0 && <ReviewLine title="Left out" names={review.excluded.map((r) => `${r.name} (${r.reason})`)} />}
              {review.answered.length > 0 && <ReviewLine title="Already answered" names={review.answered} />}
              <ReviewLine title="When">
                {review.when ? `${review.when[0].toUpperCase()}${review.when.slice(1)}, to everyone on the team by then${kind === "rsvp" ? " who hasn’t answered" : ""}` : "Right away"}
              </ReviewLine>
            </dl>
            <div className="flex flex-wrap gap-2">
              {review.recipients.length > 0 && (
                <SubmitButton className="btn-primary whitespace-normal" name="intent" value={review.intent}>
                  {review.when ? <CalendarClock aria-hidden className="h-4 w-4 shrink-0" /> : <Send aria-hidden className="h-4 w-4 shrink-0" />}
                  {review.when ? `Schedule for ${review.when}` : `Send now to ${players(review.recipients.length)}`}
                </SubmitButton>
              )}
              <button type="button" className="btn" onClick={() => edit()}>
                Edit
              </button>
            </div>
          </div>
        )}
      </ActionForm>
      {!review && (
        <Link href={closeHref} className="btn mt-3">
          Cancel
        </Link>
      )}
    </div>
  );
}
