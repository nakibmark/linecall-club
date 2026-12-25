import { Suspense } from "react";
import Link from "next/link";
import { confirmSupabaseLoginAction } from "@/app/actions";
import { Bone } from "@/components/skeleton";

// Supabase Auth magic links land here (the email template points at
// /auth/confirm?token_hash=...&type=email). Sign-in is confirmed with a button
// press (POST) so email link scanners that open links can't use up the token.
export default function ConfirmPage({ searchParams }: PageProps<"/auth/confirm">) {
  return (
    <Suspense
      fallback={
        <div className="card mx-auto max-w-md space-y-3" role="status" aria-label="Loading">
          <Bone className="h-5 w-64" />
          <Bone className="h-9 w-24" />
        </div>
      }
    >
      <Confirm searchParams={searchParams} />
    </Suspense>
  );
}

async function Confirm({ searchParams }: Pick<PageProps<"/auth/confirm">, "searchParams">) {
  const sp = await searchParams;
  const tokenHash = typeof sp.token_hash === "string" ? sp.token_hash : "";
  const type = typeof sp.type === "string" ? sp.type : "";
  if (!tokenHash || type !== "email") {
    return (
      <div className="card mx-auto max-w-md">
        <p>This sign-in link looks cut off, so try copying the full URL from your email or request a new one</p>
        <Link href="/" prefetch={false} className="btn mt-3">
          Get a new link
        </Link>
      </div>
    );
  }
  return (
    <form action={confirmSupabaseLoginAction} className="card mx-auto max-w-md space-y-3">
      <input type="hidden" name="token_hash" value={tokenHash} />
      <p>Finish signing in to Line Call Club on this device?</p>
      <button className="btn-primary">Sign in</button>
    </form>
  );
}
