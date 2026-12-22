"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "./kit";

/**
 * Horizontally scrollable table wrapper that signals hidden columns:
 * - Sets `data-scrolled-left` once scrolled past the start so `.sticky-col`
 *   cells fade in a hairline and soft shadow along their right edge.
 * - Shows a subtle right-edge fade while more columns remain off-screen.
 */
export function ScrollableTable({ children, className }: { children: React.ReactNode; className?: string }) {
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

  return (
    <div className={cn("relative", className)} data-scrolled-left={edges.left ? "true" : undefined}>
      <div ref={ref} className="overflow-x-auto">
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
