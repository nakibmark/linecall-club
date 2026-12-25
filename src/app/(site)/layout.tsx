import Link from "next/link";
import { Suspense } from "react";
import type { Person } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { startPath } from "@/lib/last-team";
import { courtOf } from "@/lib/preferences";
import { outboxAllowedFor } from "@/lib/outbox-access";
import { AccountMenu } from "@/components/account-menu";
import { Logo } from "@/components/logo";

/** Pages outside a team, including account preferences and one-tap answers. */
export default function SiteLayout({ children }: LayoutProps<"/">) {
  return (
    // The header shows at once; the account's theme and menu need the session.
    <Suspense fallback={<Frame user={null} home="/" />}>
      <SignedInFrame>
        <Suspense fallback={<p className="muted">Loading…</p>}>{children}</Suspense>
      </SignedInFrame>
    </Suspense>
  );
}

async function SignedInFrame({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  return <Frame user={user} home={user ? await startPath() : "/"}>{children}</Frame>;
}

function Frame({ user, home, children }: { user: Person | null; home: string; children?: React.ReactNode }) {
  return (
    <div data-theme={user?.theme} data-color-mode={user?.colorMode} data-whimsy={!!courtOf(user) || undefined} className="flex flex-1 flex-col">
      <header className="border-b border-line">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-x-3 py-3 pr-[calc(1rem+env(safe-area-inset-right))] pl-[calc(1rem+env(safe-area-inset-left))]">
          <Logo href={home} />
          {user && (
            <div className="flex items-center gap-3 text-sm">
              {outboxAllowedFor(user.email) && (
                <Link href="/dev/outbox" className="text-muted hover:underline">
                  Outbox
                </Link>
              )}
              <AccountMenu name={user.name} />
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
