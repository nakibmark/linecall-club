"use client";

/**
 * Shown when a page or a save fails, instead of Next's bare default. The team
 * and site folders re-export it so their navigation stays on screen.
 */
export default function ErrorPage({ retry }: { retry: () => void }) {
  return (
    <div className="mx-auto w-full max-w-md space-y-4 px-4 py-10" role="alert">
      <div className="space-y-1">
        <h1 className="font-display text-2xl font-medium tracking-[-0.015em]">That didn&apos;t work.</h1>
        <p className="muted">Your last change may not have been saved. Check your connection and try again.</p>
      </div>
      <button type="button" className="btn-primary" onClick={() => retry()}>
        Try again
      </button>
    </div>
  );
}
