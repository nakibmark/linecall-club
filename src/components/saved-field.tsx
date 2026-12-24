"use client";

import { type ComponentProps, useLayoutEffect, useRef } from "react";

/**
 * Fields that start from a saved value and follow it until someone edits them.
 * React applies `defaultValue` only once, and a tab can open on a prefetched
 * page with newer data a moment behind it (see src/lib/tab-cache.ts): a plain
 * field would keep the older value, and saving would undo a co-captain's change.
 */
function useSaved<T extends HTMLInputElement | HTMLSelectElement>(saved: string) {
  const field = useRef<T>(null);
  const last = useRef(saved);
  useLayoutEffect(() => {
    if (field.current?.value === last.current) field.current.value = saved;
    last.current = saved;
  }, [saved]);
  return field;
}

export function SavedInput({ saved, ...props }: Omit<ComponentProps<"input">, "ref" | "value" | "defaultValue"> & { saved: string }) {
  return <input {...props} ref={useSaved<HTMLInputElement>(saved)} defaultValue={saved} />;
}

export function SavedSelect({ saved, ...props }: Omit<ComponentProps<"select">, "ref" | "value" | "defaultValue"> & { saved: string }) {
  return <select {...props} ref={useSaved<HTMLSelectElement>(saved)} defaultValue={saved} />;
}
