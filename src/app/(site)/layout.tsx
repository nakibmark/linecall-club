import Link from "next/link";
import { Suspense } from "react";
import { getCurrentUser } from "@/lib/auth";
import { outboxAllowedFor } from "@/lib/outbox-access";
import { logoutAction } from "@/app/actions";
import { Logo } from "@/components/logo";

async function Header() {
  const user = await getCurrentUser();
  return (
    <div className="flex items-center gap-3 text-sm">
      {user && outboxAllowedFor(user.email) && (
        <Link href="/dev/outbox" className="text-muted hover:underline">
          Outbox
        </Link>
      )}
      {user ? (
        <form action={logoutAction} className="flex items-center gap-3">
          <span className="hidden text-muted sm:inline">{user.name}</span>
          <button className="text-muted hover:underline">Sign out</button>
        </form>
      ) : null}
    </div>
  );
}

/** Pages outside a team: sign-in, team list, one-tap answer pages, Outbox. */
export default function SiteLayout({ children }: LayoutProps<"/">) {
  return (
    <>
      <header className="border-b border-line">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
          <Logo />
          <Suspense>
            <Header />
          </Suspense>
        </div>
      </header>
      <main id="main" className="mx-auto w-full max-w-5xl flex-1 px-4 py-6">
        <Suspense fallback={<p className="muted">Loading…</p>}>{children}</Suspense>
      </main>
    </>
  );
}
