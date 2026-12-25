import { io } from "next/cache";
import { Suspense } from "react";
import { getCurrentUser } from "@/lib/auth";
import { emailPattern, passkeyConfig } from "@/lib/auth-config";
import { startPath } from "@/lib/last-team";
import { PasskeySignIn } from "@/components/passkeys";
import { ActionForm, SubmitButton } from "@/components/forms";
import { ResumePlayerPage } from "@/components/last-player-page";
import { OpenStartPath } from "@/components/last-team";
import { loginAction, startDemoAction } from "@/app/actions";

/** Where the app starts: sign-in, or straight on to the captain's last team. */
export default function Home({ searchParams }: PageProps<"/">) {
  return (
    <>
      <ResumePlayerPage />
      <Suspense fallback={<p className="muted" role="status">Loading…</p>}>
        <HomeContent searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function HomeContent({ searchParams }: Pick<PageProps<"/">, "searchParams">) {
  await io();
  if (await getCurrentUser()) return <OpenStartPath href={await startPath()} />;
  const sp = await searchParams;
  return <SignIn expired={sp.expired === "1"} />;
}

function SignIn({ expired }: { expired: boolean }) {
  const passkeys = passkeyConfig();
  const local = process.env.NODE_ENV === "development" && process.env.LINECALL_LOCAL === "1";
  return (
    <div className="mx-auto grid max-w-3xl gap-8 py-6 sm:grid-cols-2">
      <div className="space-y-3">
        <h1 className="font-display text-3xl font-medium tracking-[-0.015em]">Who can play Saturday?</h1>
        <p className="text-muted">
          Line Call Club handles the weekly availability chase for you. Players reply with one tap or a Y/N text
          (no app, no password), reminders only nudge people who haven&apos;t answered, and you build the lineup from a live grid.
        </p>
        <ul className="space-y-1 text-sm">
          <li>✓ USTA lines: S1, S2, D1, D2, D3</li>
          <li>✓ NTRP eligibility and default-order checks</li>
          <li>✓ Ready-to-copy score sheet lineup</li>
        </ul>
      </div>
      <div className="card">
        {local && (
          <ActionForm action={startDemoAction} className="group-box mb-6 space-y-2 py-4">
            <h2 className="h2">Try a season in progress</h2>
            <p className="muted">Spin up a separate sample team with results, replies, and a draft lineup</p>
            <input type="hidden" name="code" value="local-season" />
            <SubmitButton>Start fresh as captain</SubmitButton>
          </ActionForm>
        )}
        <h2 className="h2 mb-1">Captains, sign in</h2>
        {passkeys && <PasskeySignIn config={passkeys} />}
        <p className="muted mb-4">{local ? "Sign in with this account to keep working with Riverbend Aces (the link shows up right here)" : "We'll email a sign-in link to the address you were invited with"}</p>
        {expired && <p className="mb-3 text-sm text-no">That link expired or was already used, so request a fresh one below</p>}
        <ActionForm action={loginAction} className="space-y-3">
          <div>
            <label className="label" htmlFor="email">
              Email
            </label>
            {/* WebKit forces autocorrection off for type="email", interfering with iOS text replacements. */}
            <input
              id="email"
              defaultValue={local ? "captain@example.com" : undefined}
              name="email"
              type="text"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              autoCorrect="on"
              pattern={emailPattern.source}
              title="Enter a valid email address."
              required
              className="input"
            />
          </div>
          <SubmitButton className={passkeys ? "btn min-h-11 w-full" : "btn-primary"}>{local ? "Get local sign-in link" : "Email me a link"}</SubmitButton>
        </ActionForm>
      </div>
    </div>
  );
}
