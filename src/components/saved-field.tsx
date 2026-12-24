"use client";

import { type ComponentProps, useContext, useLayoutEffect, useRef } from "react";
import { recheck, SaveStatus } from "./forms";

/**
 * Fields that start from a saved value and follow it until someone edits them.
 * React applies `defaultValue` only once, and a tab can open on a prefetched
 * page with newer data a moment behind it (see src/lib/tab-cache.ts): a plain
 * field would keep the older value, and saving would undo a co-captain's change.
 *
 * The server may store something other than what was typed ("860-555-0199" as
 * "+18605550199"), so after a save the field is unedited if it still holds what
 * it sent. React shows the result of an action and the page it revalidated
 * together, so `saved` is already the stored value by then.
 */
function useSaved<T extends HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, K extends keyof T>(holds: K, saved: T[K]) {
  const field = useRef<T>(null);
  const last = useRef(saved);
  const sent = useRef<T[K]>(undefined);
  const save = useContext(SaveStatus);
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    if (save === "saving") {
      // Newer data waits for the result, which says what counts as an edit.
      sent.current ??= el[holds];
      return;
    }
    const unedited = save === "saved" ? (sent.current ?? last.current) : last.current;
    // A half-typed date reads as empty, so `badInput` is the only sign of it.
    if (el[holds] === unedited && !el.validity.badInput) {
      el[holds] = saved;
      recheck(el);
    }
    last.current = saved;
    sent.current = undefined;
  }, [holds, saved, save]);
  return field;
}

export function SavedInput({ saved, ...props }: Omit<ComponentProps<"input">, "ref" | "value" | "defaultValue"> & { saved: string }) {
  return <input {...props} ref={useSaved<HTMLInputElement, "value">("value", saved)} defaultValue={saved} />;
}

export function SavedSelect({ saved, ...props }: Omit<ComponentProps<"select">, "ref" | "value" | "defaultValue"> & { saved: string }) {
  return <select {...props} ref={useSaved<HTMLSelectElement, "value">("value", saved)} defaultValue={saved} data-saved={saved} />;
}

export function SavedCheckbox({ saved, ...props }: Omit<ComponentProps<"input">, "ref" | "type" | "checked" | "defaultChecked"> & { saved: boolean }) {
  return <input {...props} type="checkbox" ref={useSaved<HTMLInputElement, "checked">("checked", saved)} defaultChecked={saved} />;
}

export function SavedTextarea({ saved, ...props }: Omit<ComponentProps<"textarea">, "ref" | "value" | "defaultValue"> & { saved: string }) {
  // Forms post line breaks as CRLF, but a textarea's value has only LF.
  const text = saved.replace(/\r\n?/g, "\n");
  return <textarea {...props} ref={useSaved<HTMLTextAreaElement, "value">("value", text)} defaultValue={text} />;
}

/**
 * Whether every field shows its saved value, so nothing typed would be lost.
 * React keeps `defaultValue` and `defaultChecked` on the page current. Selects
 * have no such property, so they carry the saved value in `data-saved`.
 */
export function showsSaved(form: HTMLFormElement) {
  return [...form.elements].every((el) => {
    if (el instanceof HTMLSelectElement) return el.value === el.dataset.saved;
    if (el instanceof HTMLTextAreaElement) return el.value === el.defaultValue;
    if (el instanceof HTMLInputElement) return el.type === "checkbox" ? el.checked === el.defaultChecked : el.value === el.defaultValue && !el.validity.badInput;
    return true;
  });
}
