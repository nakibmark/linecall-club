/** Grey placeholder block for loading states. Sized by the caller. */
export function Bone({ className = "" }: { className?: string }) {
  return <div aria-hidden className={`animate-pulse rounded-md bg-line ${className}`} />;
}

/** Body of a team tab while its data streams in: a card, two match cards and grid rows. */
export function TeamBodySkeleton() {
  return (
    <div className="space-y-6">
      <div className="card space-y-2">
        <Bone className="h-5 w-40" />
        <Bone className="h-4 w-full max-w-md" />
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {[0, 1].map((i) => (
          <div key={i} className="card space-y-2">
            <Bone className="h-5 w-48" />
            <Bone className="h-4 w-32" />
            <Bone className="h-6 w-full" />
          </div>
        ))}
      </div>
      <div className="space-y-2 rounded-xl border border-line bg-card p-3">
        {Array.from({ length: 8 }, (_, i) => (
          <Bone key={i} className="h-7 w-full" />
        ))}
      </div>
    </div>
  );
}
