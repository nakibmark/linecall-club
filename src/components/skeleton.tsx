import { Logo } from "./logo";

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

/** Outline of the team frame (sidebar on desktop, header on phones) around a loading body. */
export function TeamFrameSkeleton() {
  return (
    <div className="flex min-h-screen" role="status" aria-label="Loading">
      <div className="hidden h-screen w-[calc(15rem+env(safe-area-inset-left))] shrink-0 flex-col gap-6 border-r border-line py-6 pr-4 pl-[calc(1rem+env(safe-area-inset-left))] lg:flex">
        <div className="px-2.5">
          <Logo />
        </div>
        <div className="space-y-5 px-2.5">
          <Bone className="h-9 w-full" />
          {Array.from({ length: 7 }, (_, i) => (
            <Bone key={i} className="h-4 w-32" />
          ))}
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="team-gutter pt-3 lg:hidden short:hidden">
          <Logo />
        </div>
        <div className="team-gutter flex h-13 items-center justify-between lg:h-auto lg:justify-end lg:pt-6">
          <Bone className="h-8 w-40 lg:hidden" />
          <Bone className="h-9 w-28" />
        </div>
        <div className="team-gutter border-b border-line pb-3 lg:hidden">
          <Bone className="h-7 w-full max-w-md" />
        </div>
        <div className="team-gutter w-full max-w-[1240px] py-6 lg:py-8">
          <TeamBodySkeleton />
        </div>
      </div>
    </div>
  );
}
