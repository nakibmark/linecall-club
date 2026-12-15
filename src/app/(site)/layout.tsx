import Link from "next/link";
import { Suspense } from "react";
import { getCurrentUser } from "@/lib/auth";
import { outboxAllowedFor } from "@/lib/outbox-access";
import { AccountMenu } from "@/components/account-menu";
import { Logo } from "@/components/logo";

/** Pages outside a team, including account preferences and one-tap answers. */
export default async function SiteLayout({ children }: LayoutProps<"/">) {
  const user = await getCurrentUser();
  return (
    <div data-theme={user?.theme} data-color-mode={user?.colorMode} className="flex flex-1 flex-col">
      <header className="border-b border-line">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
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
        <Suspense fallback={<p className="muted">Loading…</p>}>{children}</Suspense>
      </main>
    </div>
  );
}
