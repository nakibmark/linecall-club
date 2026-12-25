"use client";
import { useEffect, useId, useRef } from "react";
import { X } from "lucide-react";
import { cn } from "./kit";

/**
 * A modal: a sheet from the bottom on phones, a centred panel elsewhere.
 * Escape and the close button leave it. `onClose` runs for both; the caller
 * decides where focus goes when the control that opened it is gone.
 */
export function Sheet({ open, onClose, title, sub, children, footer, tall }: {
  open: boolean;
  onClose: () => void;
  title: string;
  sub?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  /** Keeps its height while what is inside changes, e.g. a list being searched. */
  tall?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  useEffect(() => {
    const el = dialog.current;
    if (open && !el?.open) {
      el?.showModal();
      // Firefox would start on the close button.
      heading.current?.focus();
    }
    if (!open && el?.open) el.close();
  }, [open]);
  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      closedby="closerequest"
      onClose={() => open && onClose()}
      className={cn("m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg flex-col overflow-y-auto overscroll-contain rounded-2xl bg-card text-foreground shadow-xl open:flex backdrop:bg-black/40 max-sm:mb-0 max-sm:w-full max-sm:max-w-none max-sm:rounded-b-none max-sm:pr-[env(safe-area-inset-right)] max-sm:pl-[env(safe-area-inset-left)]", tall && "h-[calc(100dvh-2rem)] sm:h-160")}
    >
      {open && (
        <>
          <div className="flex shrink-0 items-start justify-between gap-3 pt-3 pr-3 pb-2 pl-5">
            <div className="min-w-0 pt-2">
              <h2 ref={heading} id={titleId} tabIndex={-1} className="text-lg leading-tight font-semibold tracking-tight outline-none">
                {title}
              </h2>
              {sub && <p className="mt-1 text-sm text-muted">{sub}</p>}
            </div>
            <button type="button" aria-label="Close" className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-full hover:bg-subtle" onClick={onClose}>
              <X aria-hidden className="size-5" />
            </button>
          </div>
          <div className={cn("min-h-[min(10rem,40dvh)] flex-auto overflow-y-auto overscroll-contain px-5 pt-1", footer ? "pb-5" : "pb-[max(1.25rem,env(safe-area-inset-bottom))]")}>{children}</div>
          {footer && <div className="shrink-0 border-t border-line px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">{footer}</div>}
        </>
      )}
    </dialog>
  );
}
