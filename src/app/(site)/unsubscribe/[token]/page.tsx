import type { Metadata } from "next";
import { io } from "next/cache";
import { Suspense } from "react";
import { getDb } from "@/db";
import { Bone } from "@/components/skeleton";
import { emailPreference } from "@/lib/messaging/email-opt-out";

export const metadata: Metadata = { title: "Email from Line Call Club", robots: { index: false }, referrer: "no-referrer" };

/** "p•••@example.com": enough to tell which address, in case the email was forwarded. */
const masked = (address: string) => address.replace(/^(.)[^@]*/, "$1•••");

/** The link at the end of every team email. Opening it changes nothing, because mail scanners open links too. */
export default function UnsubscribePage({ params }: PageProps<"/unsubscribe/[token]">) {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-md space-y-4 pt-2" role="status" aria-label="Loading">
          <Bone className="h-9 w-72" />
          <Bone className="h-16 w-full" />
          <Bone className="h-10 w-40" />
        </div>
      }
    >
      <Preference params={params} />
    </Suspense>
  );
}

async function Preference({ params }: Pick<PageProps<"/unsubscribe/[token]">, "params">) {
  await io();
  const { token } = await params;
  const pref = await emailPreference(await getDb(), token);
  if (!pref) {
    return (
      <div className="mx-auto max-w-md space-y-1 pt-6">
        <h1 className="text-xl font-semibold">This link doesn&apos;t work</h1>
        <p className="muted">Open the link at the end of a more recent email, or ask your captain for help</p>
      </div>
    );
  }
  return (
    <form method="post" action={`/api/unsubscribe/${token}`} className="mx-auto max-w-md space-y-4 pt-2">
      <h1 className="font-display text-3xl font-medium tracking-[-0.015em]">{pref.stopped ? "Email is off" : "Stop all email?"}</h1>
      {pref.stopped ? (
        <p>
          Line Call Club won&apos;t email {masked(pref.address)}. Your captain can see that, but let them know how to reach you about matches.
        </p>
      ) : (
        <p>
          {masked(pref.address)} won&apos;t get anything more from any of your teams, including match requests, lineups and cancellations. Your captain
          will have to contact you another way.
        </p>
      )}
      <button name="choice" value={pref.stopped ? "start" : "stop"} className={pref.stopped ? "btn" : "btn-primary"}>
        {pref.stopped ? "Turn email back on" : "Stop all email"}
      </button>
    </form>
  );
}
