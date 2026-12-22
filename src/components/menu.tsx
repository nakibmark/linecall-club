"use client";

import { useEffect, useRef } from "react";

/**
 * A `<details>` pop-up that behaves like a menu: it closes on Escape, on a tap
 * outside, when focus leaves, and after picking a link or a plain button.
 */
export function Menu({
  trigger,
  triggerClassName,
  title,
  className = "relative",
  panelClassName,
  children,
}: {
  trigger: React.ReactNode;
  triggerClassName?: string;
  title?: string;
  className?: string;
  panelClassName?: string;
  children: React.ReactNode;
}) {
  const menu = useRef<HTMLDetailsElement>(null);

  function close() {
    if (menu.current) menu.current.open = false;
  }

  useEffect(() => {
    function dismiss(event: PointerEvent) {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) close();
    }
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, []);

  return (
    <details
      ref={menu}
      className={className}
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) close();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          close();
          menu.current?.querySelector("summary")?.focus();
        }
      }}
    >
      <summary className={triggerClassName} title={title}>
        {trigger}
      </summary>
      <div
        className={panelClassName}
        onClick={(e) => {
          // Opening a link in a new tab keeps the menu where it is.
          if (e.metaKey || e.ctrlKey || e.shiftKey) return;
          if (e.target instanceof Element && e.target.closest('a, button[type="button"]')) close();
        }}
      >
        {children}
      </div>
    </details>
  );
}
