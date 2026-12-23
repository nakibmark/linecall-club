import Link from "next/link";
import { Suspense } from "react";
import type { Person } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { courtOf } from "@/lib/preferences";
import { outboxAllowedFor } from "@/lib/outbox-access";
import { AccountMenu } from "@/components/account-menu";
import { Logo } from "@/components/logo";

/** Pages outside a team, including account preferences and one-tap answers. */
export default function SiteLayout({ children }: LayoutProps<"/">) {
  return (
    // The header shows at once; the account's theme and menu need the session.
    <Suspense fallback={<Frame user={null} />}>
      <SignedInFrame>
        <Suspense fallback={<p className="muted">Loading…</p>}>{children}</Suspense>
      </SignedInFrame>
    </Suspense>
  );
}

async function SignedInFrame({ children }: { children: React.ReactNode }) {
  return <Frame user={await getCurrentUser()}>{children}</Frame>;
}

function Frame({ user, children }: { user: Person | null; children?: React.ReactNode }) {
  return (
    <div data-theme={user?.theme} data-color-mode={user?.colorMode} data-whimsy={!!courtOf(user) || undefined} className="flex flex-1 flex-col">
      <header className="border-b border-line">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-x-3 px-4 py-3">
          <Logo />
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
      <main id="main" className="mx-auto w-full max-w-5xl flex-1 px-4 py-6">
        {children}
      </main>
    </div>
  );
}
