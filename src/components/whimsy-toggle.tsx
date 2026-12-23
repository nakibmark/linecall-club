"use client";

import { startTransition, useOptimistic, useState } from "react";
import { saveWhimsyAction } from "@/app/actions";

/** Turns off a theme's court and ball and leaves its color. Saves right away, like the choices above it. */
export function WhimsyToggle({ disabled }: { disabled: boolean }) {
  const [checked, setChecked] = useOptimistic(disabled);
  const [error, setError] = useState<string>();

  function change(next: boolean) {
    setError(undefined);
    startTransition(async () => {
      setChecked(next);
      const result = await saveWhimsyAction(next).catch(() => ({ error: "Couldn’t save that. Check your connection and try again" }));
      startTransition(() => setError(result?.error));
    });
  }

  return (
    <div className="mt-4">
      <label className="flex w-fit cursor-pointer items-start gap-2.5 text-sm pointer-coarse:min-h-11">
        <input type="checkbox" aria-describedby="whimsy-hint" className="mt-0.5 size-4 shrink-0 accent-foreground" checked={checked} onChange={(e) => change(e.target.checked)} />
        <span>
          <span className="block font-semibold">Disable whimsy</span>
          <span id="whimsy-hint" className="block text-muted">
            Keep the color without the court and the bouncing ball
          </span>
        </span>
      </label>
      <p role="status" className="mt-2 text-sm text-no empty:hidden">
        {error}
      </p>
    </div>
  );
}
