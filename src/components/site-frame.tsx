import Link from "next/link";
import { Suspense } from "react";
import type { Person } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { startPath } from "@/lib/last-team";
import { courtOf } from "@/lib/preferences";
import { outboxAllowedFor } from "@/lib/outbox-access";
import { AccountMenu } from "./account-menu";
import { Logo } from "./logo";

type Props = { children?: React.ReactNode; /** False keeps the header's links from loading captains' pages ahead of time. */ prefetch?: false };

/** The header around pages outside a team, in the signed-in person's theme. */
export function SiteFrame({ children, prefetch }: Props) {
  return (
    // The header shows at once; the account's theme and menu need the session.
    <Suspense fallback={<Frame user={null} home="/" prefetch={prefetch} />}>
      <SignedInFrame prefetch={prefetch}>
        <Suspense fallback={<p className="muted">Loading…</p>}>{children}</Suspense>
      </SignedInFrame>
    </Suspense>
  );
}

async function SignedInFrame({ children, prefetch }: Props) {
  const user = await getCurrentUser();
  return <Frame user={user} home={user ? await startPath() : "/"} prefetch={prefetch}>{children}</Frame>;
}

function Frame({ user, home, children, prefetch }: Props & { user: Person | null; home: string }) {
  return (
    <div data-theme={user?.theme} data-color-mode={user?.colorMode} data-whimsy={!!courtOf(user) || undefined} className="flex flex-1 flex-col">
      <header className="border-b border-line">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-x-3 py-3 pr-[calc(1rem+env(safe-area-inset-right))] pl-[calc(1rem+env(safe-area-inset-left))]">
          <Logo href={home} prefetch={prefetch} />
          {user && (
            <div className="flex items-center gap-3 text-sm">
              {outboxAllowedFor(user.email) && (
                <Link href="/dev/outbox" prefetch={prefetch} className="text-muted hover:underline">
                  Outbox
                </Link>
              )}
              <AccountMenu name={user.name} prefetch={prefetch} />
            </div>
          )}
        </div>
      </header>
      <main id="main" className="mx-auto w-full max-w-5xl flex-1 py-6 pr-[calc(1rem+env(safe-area-inset-right))] pl-[calc(1rem+env(safe-area-inset-left))]">
        {children}
      </main>
    </div>
  );
}
