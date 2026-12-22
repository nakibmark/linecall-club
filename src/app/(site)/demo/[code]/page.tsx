import { io } from "next/cache";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { startDemoAction } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/forms";
import { Bone } from "@/components/skeleton";
import { demoCodeMatches } from "@/lib/demo";

export const metadata = { title: "Try Line Call Club", robots: { index: false } };

/**
 * The shared demo link. Opening it does nothing; the button (a POST) creates
 * the visitor's own sandbox team, so link previews don't create teams.
 */
export default function DemoPage({ params }: PageProps<"/demo/[code]">) {
  return (
    <Suspense
      fallback={
        <div className="card mx-auto max-w-lg space-y-3" role="status" aria-label="Loading">
          <Bone className="h-7 w-64" />
          <Bone className="h-4 w-full" />
          <Bone className="h-10 w-40" />
        </div>
      }
    >
      <Demo params={params} />
    </Suspense>
  );
}

async function Demo({ params }: Pick<PageProps<"/demo/[code]">, "params">) {
  await io();
  const { code } = await params;
  if (!demoCodeMatches(code)) notFound();
  return (
    <div className="mx-auto max-w-lg space-y-6 py-6">
      <div className="space-y-2">
        <h1 className="font-display text-3xl font-medium tracking-[-0.015em]">Try Line Call Club</h1>
        <p className="text-muted">
          You&apos;ll get your own mid-season copy of the Ace Angels (USTA 3.0 women) with you as captain, so you can
          build lineups, collect availability, or send an announcement. All the players are fake and nothing leaves the app.
        </p>
      </div>
      <ActionForm action={startDemoAction} className="card space-y-3">
        <input type="hidden" name="code" value={code} />
        <p className="text-sm text-muted">
          Use <span className="font-medium text-foreground">See it as a player</span> at the top of any page to try the
          player view (your demo sticks around for a week on this browser)
        </p>
        <SubmitButton>Start the demo</SubmitButton>
      </ActionForm>
      <p className="text-sm text-muted">
        Feedback welcome on what&apos;s confusing, what&apos;s missing, or what you&apos;d want on your phone
      </p>
    </div>
  );
}
