"use client";

import { startTransition, useActionState, useEffect, useRef } from "react";
import { useFormStatus } from "react-dom";
import type { FormState } from "@/app/actions";

export function ActionForm({
  action,
  children,
  className,
  resetOnSuccess,
  keepValues,
}: {
  action: (state: FormState, fd: FormData) => Promise<FormState>;
  children: React.ReactNode;
  className?: string;
  resetOnSuccess?: boolean;
  /** Keep field values after submit (React resets forms after an action by default). */
  keepValues?: boolean;
}) {
  const [state, formAction] = useActionState(action, undefined);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (resetOnSuccess && state?.message && !state.error) ref.current?.reset();
  }, [state, resetOnSuccess]);
  return (
    <form
      ref={ref}
      action={formAction}
      className={className}
      onSubmit={
        keepValues
          ? (e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
              startTransition(() => formAction(fd));
            }
          : undefined
      }
    >
      {children}
      <FormStatusMessage state={state} />
    </form>
  );
}

export function FormStatusMessage({ state }: { state: FormState }) {
  if (!state) return null;
  return (
    <div className="mt-2 space-y-1 text-sm" role="status">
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
