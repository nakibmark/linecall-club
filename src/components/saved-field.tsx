"use client";

import { type ComponentProps, useContext, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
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

const typedEarly = new WeakMap<Element, string>();
const never = () => () => {};

/**
 * Someone can type into a page before React has taken it over, on a slow phone
 * above all. React leaves that alone in an input, but puts the server's text
 * back in a textarea. This hands over what they typed, once, to `restore`.
 */
export function useTypedEarly(id: string, restore: (typed: string) => void) {
  const takingOver = useSyncExternalStore(never, () => false, () => true);
  const [typed] = useState(() => {
    if (!takingOver || typeof document === "undefined") return undefined;
    const el = document.getElementById(id);
    if (!(el instanceof HTMLTextAreaElement)) return undefined;
    // React may start over, and by then it has already put the server's text back.
    if (el.value !== el.defaultValue) typedEarly.set(el, el.value);
    return typedEarly.get(el);
  });
  const done = useRef(false);
  const handOver = useEffectEvent(restore);
  useLayoutEffect(() => {
    if (typed === undefined || done.current) return;
    done.current = true;
    handOver(typed);
  }, [typed]);
}

export function SavedTextarea({ id, saved, ...props }: Omit<ComponentProps<"textarea">, "ref" | "value" | "defaultValue"> & { id: string; saved: string }) {
  // Forms post line breaks as CRLF, but a textarea's value has only LF.
  const text = saved.replace(/\r\n?/g, "\n");
  const field = useSaved<HTMLTextAreaElement, "value">("value", text);
  useTypedEarly(id, (typed) => field.current?.setRangeText(typed, 0, field.current.value.length, "end"));
  return <textarea {...props} id={id} ref={field} defaultValue={text} />;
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
