"use client";

import { type ComponentProps, useLayoutEffect, useRef } from "react";

/**
 * Fields that start from a saved value and follow it until someone edits them.
 * React applies `defaultValue` only once, and a tab can open on a prefetched
 * page with newer data a moment behind it (see src/lib/tab-cache.ts): a plain
 * field would keep the older value, and saving would undo a co-captain's change.
 */
function useSaved<T extends HTMLInputElement | HTMLSelectElement, K extends keyof T>(holds: K, saved: T[K]) {
  const field = useRef<T>(null);
  const last = useRef(saved);
  useLayoutEffect(() => {
    if (field.current && field.current[holds] === last.current) field.current[holds] = saved;
    last.current = saved;
  }, [holds, saved]);
  return field;
}

export function SavedInput({ saved, ...props }: Omit<ComponentProps<"input">, "ref" | "value" | "defaultValue"> & { saved: string }) {
  return <input {...props} ref={useSaved<HTMLInputElement, "value">("value", saved)} defaultValue={saved} />;
}

export function SavedSelect({ saved, ...props }: Omit<ComponentProps<"select">, "ref" | "value" | "defaultValue"> & { saved: string }) {
  return <select {...props} ref={useSaved<HTMLSelectElement, "value">("value", saved)} defaultValue={saved} />;
}

export function SavedCheckbox({ saved, ...props }: Omit<ComponentProps<"input">, "ref" | "type" | "checked" | "defaultChecked"> & { saved: boolean }) {
  return <input {...props} type="checkbox" ref={useSaved<HTMLInputElement, "checked">("checked", saved)} defaultChecked={saved} />;
}
