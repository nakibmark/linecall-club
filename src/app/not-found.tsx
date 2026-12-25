import Link from "next/link";

export const metadata = { title: "Page not found · Line Call Club" };

/** Also what a captain sees for a team they don't run, so it doesn't say whether the team exists. */
export default function NotFound() {
  return (
    <main id="main" className="mx-auto w-full max-w-md space-y-4 px-4 py-10">
      <div className="space-y-1">
        <h1 className="font-display text-2xl font-medium tracking-[-0.015em]">We can&apos;t find that page</h1>
        <p className="muted">The link might be old, or you could be signed in with a different account</p>
      </div>
      <Link href="/teams" prefetch={false} className="btn-primary">
        Go to your teams
      </Link>
    </main>
  );
}
