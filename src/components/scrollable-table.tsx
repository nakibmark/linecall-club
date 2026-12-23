"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "./kit";

/**
 * Horizontally scrollable table wrapper that signals hidden columns:
 * - Sets `data-scrolled-left` once scrolled past the start so `.sticky-col`
 *   cells fade in a hairline and soft shadow along their right edge.
 * - Shows a subtle right-edge fade while more columns remain off-screen.
 */
export function ScrollableTable({
  children,
  className,
  reveal,
}: {
  children: React.ReactNode;
  className?: string;
  /** Scroll sideways to the column whose heading has this `data-col`. */
  reveal?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const update = () => {
      const left = el.scrollLeft > 2;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
      setEdges((cur) => (cur.left === left && cur.right === right ? cur : { left, right }));
    };

    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);

    return () => {
      el.removeEventListener("scroll", update);
      ro.disconnect();
    };
  }, []);

  useEffect(() => {
    const el = ref.current;
    const col = reveal && el?.querySelector<HTMLElement>(`[data-col="${CSS.escape(reveal)}"]`);
    if (!el || !col) return;
    // Clear of the frozen first column.
    const frozen = el.querySelector<HTMLElement>(".sticky-col")?.offsetWidth ?? 0;
    const left = col.offsetLeft - frozen;
    const right = col.offsetLeft + col.offsetWidth - el.clientWidth;
    if (el.scrollLeft > left || el.scrollLeft < right) el.scrollLeft = Math.min(left, Math.max(right, left - 24));
  }, [reveal]);

  return (
    <div className={cn("relative", className)} data-scrolled-left={edges.left ? "true" : undefined}>
      <div
        ref={ref}
        className="overflow-x-auto"
        onFocus={(e) => {
          // Tabbing backwards stops at a cell under the frozen column, so bring it out.
          const frozen = e.currentTarget.querySelector(".sticky-col");
          if (!frozen || e.target.closest(".sticky-col")) return;
          const under = frozen.getBoundingClientRect().right + 4 - e.target.getBoundingClientRect().left;
          if (under > 0) e.currentTarget.scrollLeft -= under;
        }}
      >
        {children}
      </div>
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-y-0 right-0 z-10 w-6 bg-linear-to-l from-background to-transparent transition-opacity duration-150",
          edges.right ? "opacity-100" : "opacity-0",
        )}
      />
    </div>
  );
}
