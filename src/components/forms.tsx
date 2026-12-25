"use client";

import { createContext, startTransition, useActionState, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import type { FormState } from "@/app/actions";
import { InlineScript } from "./inline-script";

const FIELD_ERROR = "data-field-error";

/**
 * Call after a script changes a field. Safari goes on calling a date field
 * invalid once a script has emptied it, and won't send its form or say why.
 * Setting an empty message makes it look again.
 */
export const recheck = (el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement) => el.setCustomValidity("");

/** Where an ActionForm's last save stands, for the fields in saved-field.tsx. */
export const SaveStatus = createContext<"saving" | "saved" | undefined>(undefined);

/** Take the error mark off a field, once it's fixed or the form is sent again. */
function clearFieldErrors(form: HTMLFormElement) {
  for (const el of form.querySelectorAll(`[${FIELD_ERROR}]`)) {
    const hint = el.getAttribute(FIELD_ERROR);
    el.removeAttribute(FIELD_ERROR);
    el.removeAttribute("aria-invalid");
    if (hint) el.setAttribute("aria-describedby", hint);
    else el.removeAttribute("aria-describedby");
  }
}

/**
 * A form for a server action. What people typed stays through every error,
 * and the field an error is about (`field` in the result) gets the focus and
 * the message. Only `resetOnSuccess` empties it, once everything was saved;
 * an action that saved part of the input puts back the rest with `values`.
 */
export function ActionForm({
  action,
  children,
  className,
  resetOnSuccess,
  lockWhilePending = resetOnSuccess,
  onResult,
  noValidate,
}: {
  action: (state: FormState, fd: FormData) => Promise<FormState>;
  children: React.ReactNode;
  className?: string;
  /** For forms that add something, so the next one starts empty. */
  resetOnSuccess?: boolean;
  /** Don't let a pending redirect or reset discard newer edits. */
  lockWhilePending?: boolean;
  /** Runs once per result, for screens that keep track of what's unsaved. */
  onResult?: (state: NonNullable<FormState>) => void;
  /** Leave checking the fields to the action. */
  noValidate?: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, undefined);
  const ref = useRef<HTMLFormElement>(null);
  const [dismissed, setDismissed] = useState<FormState>();
  const messageId = useId();
  const told = useEffectEvent((s: NonNullable<FormState>) => onResult?.(s));
  // Effects run again when someone comes back to a page React kept, and the result is still the old one.
  const handled = useRef<FormState>(undefined);
  useEffect(() => {
    const form = ref.current;
    if (!form || !state || handled.current === state) return;
    handled.current = state;
    if (resetOnSuccess && state.message && !state.error) form.reset();
    for (const [name, value] of Object.entries(state.values ?? {})) {
      const el = form.elements.namedItem(name);
      if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) continue;
      el.value = value;
      recheck(el);
    }
    const named = state.error && state.field ? form.elements.namedItem(state.field) : null;
    const field = named instanceof RadioNodeList ? named[0] : named;
    if (field instanceof HTMLElement) {
      const hint = field.getAttribute("aria-describedby") ?? "";
      field.setAttribute(FIELD_ERROR, hint);
      field.setAttribute("aria-invalid", "true");
      field.setAttribute("aria-describedby", [hint, messageId].filter(Boolean).join(" "));
      field.focus();
    }
    told(state);
  }, [state, resetOnSuccess, messageId]);
  return (
    <form
      ref={ref}
      action={formAction}
      aria-busy={pending}
      inert={lockWhilePending && pending}
      className={className}
      noValidate={noValidate}
      onInput={(e) => {
        const corrected = e.target instanceof HTMLElement && e.target.hasAttribute(FIELD_ERROR);
        if (corrected) clearFieldErrors(e.currentTarget);
        if (corrected || !state?.error) setDismissed(state);
      }}
      onSubmit={(e) => {
        // React empties a form after its action unless the submit is taken over here.
        e.preventDefault();
        if (pending) return;
        clearFieldErrors(e.currentTarget);
        const fd = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
        startTransition(() => formAction(fd));
      }}
    >
      <SaveStatus value={pending ? "saving" : state?.message && !state.error ? "saved" : undefined}>{children}</SaveStatus>
      <FormStatusMessage state={dismissed === state || pending ? undefined : state} id={messageId} />
    </form>
  );
}

export function FormStatusMessage({ state, id }: { state: FormState; id?: string }) {
  if (!state) return null;
  return (
    <div id={id} className="mt-2 space-y-1 text-sm" role="status">
      {state.message && <p>{state.message}</p>}
      {state.error && <p className="text-no">{state.error}</p>}
      {state.devLink && (
        <p className="rounded-lg bg-maybe-soft p-2">
          Email isn&apos;t set up, so here&apos;s your link:{" "}
          <a className="font-medium underline" href={state.devLink}>
            sign in
          </a>
        </p>
      )}
    </div>
  );
}

export function SubmitButton({
  children,
  className = "btn-primary",
  name,
  value,
  pressed,
  review,
}: {
  children: React.ReactNode;
  className?: string;
  name?: string;
  value?: string;
  /**
   * For choices: whether this is the saved one. While the form saves, the choice
   * just tapped shows as pressed, so style it with `aria-pressed:` (and its
   * contents with `in-aria-pressed:`) and it responds without waiting.
   */
  pressed?: boolean;
  review?: boolean;
}) {
  const { pending, data } = useFormStatus();
  const chosen = pressed !== undefined && name && data ? data.get(name) === value : pressed;
  return (
    <button className={className} data-review={review || undefined} disabled={pending} name={name} value={value} aria-pressed={chosen}>
      {children}
    </button>
  );
}

// `link` is the form this script is in, with the link's own answer.
const LINK_GIVES_WAY = `(function () {
  var link = document.currentScript.closest("form");
  addEventListener("submit", function (e) {
    if (e.target !== link && location.search) history.replaceState(null, "", location.pathname);
  }, true);
})()`;

/**
 * Submits its form once on mount. Used by one-tap links so bots that prefetch links don't record answers.
 *
 * Before then, the browser posts the page's other forms itself, to the address
 * the link opened. A tap on one of those is newer than the link, so the link's
 * answer comes out of the address, and isn't sent after it.
 */
export function AutoSubmit({ formId, keepUrl }: { formId: string; keepUrl?: boolean }) {
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return;
    done.current = true;
    if (!keepUrl && !window.location.search) return;
    (document.getElementById(formId) as HTMLFormElement | null)?.requestSubmit();
    // Drop ?m=&a= so a refresh doesn't replay the tap over a later change.
    if (!keepUrl) window.history.replaceState(null, "", window.location.pathname);
  }, [formId, keepUrl]);
  return keepUrl ? null : <InlineScript html={LINK_GIVES_WAY} />;
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  return (
    <button
      type="button"
      className="btn"
      onClick={(e) => {
        navigator.clipboard.writeText(text);
        const b = e.currentTarget;
        b.textContent = "Copied";
        setTimeout(() => (b.textContent = label), 1500);
      }}
    >
      {label}
    </button>
  );
}
