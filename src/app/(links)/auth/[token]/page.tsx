import { io } from "next/cache";
import { Suspense } from "react";
import { peekLoginToken } from "@/lib/auth";
import { confirmLoginAction } from "@/app/actions";
import Link from "next/link";
import { Bone } from "@/components/skeleton";

// Sign-in is confirmed with a button press (POST) so email link scanners
// that open links can't use up the token.
export default function AuthPage({ params }: PageProps<"/auth/[token]">) {
  return (
    <Suspense
      fallback={
        <div className="card mx-auto max-w-md space-y-3" role="status" aria-label="Loading">
          <Bone className="h-5 w-64" />
          <Bone className="h-9 w-24" />
        </div>
      }
    >
      <ConfirmSignIn params={params} />
    </Suspense>
  );
}

async function ConfirmSignIn({ params }: Pick<PageProps<"/auth/[token]">, "params">) {
  await io();
  const { token } = await params;
  const row = await peekLoginToken(token);
  if (!row) {
    return (
      <div className="card mx-auto max-w-md">
        <p>This sign-in link has expired or was already used</p>
        <Link href="/" prefetch={false} className="btn mt-3">
          Get a new link
        </Link>
      </div>
    );
  }
  return (
    <form action={confirmLoginAction} className="card mx-auto max-w-md space-y-3">
      <input type="hidden" name="token" value={token} />
      <p>
        Sign in as <b>{row.email}</b>?
      </p>
      <button className="btn-primary">Sign in</button>
    </form>
  );
}
