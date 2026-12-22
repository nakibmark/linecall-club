"use client";

import { startTransition, useActionState, useEffect, useEffectEvent, useId, useRef } from "react";
import { useFormStatus } from "react-dom";
import type { FormState } from "@/app/actions";

const FIELD_ERROR = "data-field-error";

/** Take the error mark off a field, once it's fixed or the form is sent again. */
function clearFieldErrors(form: HTMLFormElement) {
  for (const el of form.querySelectorAll(`[${FIELD_ERROR}]`)) {
    el.removeAttribute(FIELD_ERROR);
    el.removeAttribute("aria-invalid");
    el.removeAttribute("aria-describedby");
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
  onResult,
  noValidate,
}: {
  action: (state: FormState, fd: FormData) => Promise<FormState>;
  children: React.ReactNode;
  className?: string;
  /** For forms that add something, so the next one starts empty. */
  resetOnSuccess?: boolean;
  /** Runs once per result, for screens that keep track of what's unsaved. */
  onResult?: (state: NonNullable<FormState>) => void;
  /** Leave checking the fields to the action. */
  noValidate?: boolean;
}) {
  const [state, formAction] = useActionState(action, undefined);
  const ref = useRef<HTMLFormElement>(null);
  const messageId = useId();
  const told = useEffectEvent((s: NonNullable<FormState>) => onResult?.(s));
  useEffect(() => {
    const form = ref.current;
    if (!form || !state) return;
    if (resetOnSuccess && state.message && !state.error) form.reset();
    for (const [name, value] of Object.entries(state.values ?? {})) {
      const el = form.elements.namedItem(name);
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.value = value;
    }
    const named = state.error && state.field ? form.elements.namedItem(state.field) : null;
    const field = named instanceof RadioNodeList ? named[0] : named;
    if (field instanceof HTMLElement) {
      field.setAttribute(FIELD_ERROR, "");
      field.setAttribute("aria-invalid", "true");
      field.setAttribute("aria-describedby", messageId);
      field.focus();
    }
    told(state);
  }, [state, resetOnSuccess, messageId]);
  return (
    <form
      ref={ref}
      action={formAction}
      className={className}
      noValidate={noValidate}
      onInput={(e) => {
        if (e.target instanceof HTMLElement && e.target.hasAttribute(FIELD_ERROR)) clearFieldErrors(e.currentTarget);
      }}
      onSubmit={(e) => {
        // React empties a form after its action unless the submit is taken over here.
        e.preventDefault();
        clearFieldErrors(e.currentTarget);
        const fd = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
        startTransition(() => formAction(fd));
      }}
    >
      {children}
      <FormStatusMessage state={state} id={messageId} />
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
}) {
  const { pending, data } = useFormStatus();
  const chosen = pressed !== undefined && name && data ? data.get(name) === value : pressed;
  return (
    <button className={className} disabled={pending} name={name} value={value} aria-pressed={chosen}>
      {children}
    </button>
  );
}

/** Submits its form once on mount. Used by one-tap links so bots that prefetch links don't record answers. */
export function AutoSubmit({ formId, keepUrl }: { formId: string; keepUrl?: boolean }) {
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return;
    done.current = true;
    (document.getElementById(formId) as HTMLFormElement | null)?.requestSubmit();
    // Drop ?m=&a= so a refresh doesn't replay the tap over a later change.
    if (!keepUrl) window.history.replaceState(null, "", window.location.pathname);
  }, [formId, keepUrl]);
  return null;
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
