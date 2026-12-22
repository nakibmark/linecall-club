import { io } from "next/cache";
import Link from "next/link";
import { Suspense } from "react";
import { and, asc, eq, gt, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { match, membership, team } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { emailPattern, passkeyConfig } from "@/lib/auth-config";
import { PasskeySettings, PasskeySignIn } from "@/components/passkeys";
import { ActionForm, SubmitButton } from "@/components/forms";
import { ResumePlayerPage } from "@/components/last-player-page";
import { loginAction, saveMyNameAction, startDemoAction } from "@/app/actions";
import { hasPlaceholderName } from "@/lib/people";
import { shortWhen } from "@/lib/time";
import { Bone } from "@/components/skeleton";

export default function Home({ searchParams }: PageProps<"/">) {
  return (
    <>
      <ResumePlayerPage />
      <Suspense fallback={<HomeSkeleton />}>
        <HomeContent searchParams={searchParams} />
      </Suspense>
    </>
  );
}

function HomeSkeleton() {
  return (
    <div className="space-y-6" role="status" aria-label="Loading">
      <Bone className="h-8 w-48" />
      <div className="grid gap-3 sm:grid-cols-2">
        {[0, 1].map((i) => (
          <div key={i} className="card space-y-2">
            <Bone className="h-5 w-40" />
            <Bone className="h-4 w-28" />
            <Bone className="mt-3 h-4 w-56" />
          </div>
        ))}
      </div>
    </div>
  );
}

async function HomeContent({ searchParams }: Pick<PageProps<"/">, "searchParams">) {
  await io();
  const user = await getCurrentUser();
  const sp = await searchParams;
  if (!user) return <SignIn expired={sp.expired === "1"} />;
  const passkeys = passkeyConfig();

  const db = await getDb();
  const teams = await db
    .select({ team, role: membership.role })
    .from(membership)
    .innerJoin(team, eq(team.id, membership.teamId))
    .where(and(eq(membership.personId, user.id), eq(membership.active, true)))
    .orderBy(asc(team.name));
  const ids = teams.map((t) => t.team.id);
  const nextUp = ids.length
    ? await db
        .selectDistinctOn([match.teamId], { teamId: match.teamId, startsAt: match.startsAt, opponent: match.opponent })
        .from(match)
        .where(and(inArray(match.teamId, ids), gt(match.startsAt, new Date()), eq(match.status, "scheduled")))
        .orderBy(match.teamId, asc(match.startsAt))
    : [];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="h1">Your teams</h1>
        <Link href="/teams/new" className="btn-primary">
          New team
        </Link>
      </div>
      {hasPlaceholderName(user) && (
        <ActionForm action={saveMyNameAction} className="card space-y-3">
          <div>
            <label className="label" htmlFor="my-name">What should players call you?</label>
            <p className="muted">Your name appears in messages to your team and in the lineup. You can change it later in Preferences.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <input id="my-name" name="name" className="input max-w-xs" autoComplete="name" required maxLength={80} placeholder="First and last name" />
            <SubmitButton>Save name</SubmitButton>
          </div>
        </ActionForm>
      )}
      {teams.length === 0 && (
        <div className="card">
          <p>You&apos;re not on any teams yet. Create one to get started.</p>
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        {teams.map(({ team: t, role }) => {
          const next = nextUp.find((m) => m.teamId === t.id);
          return (
            <Link key={t.id} href={`/teams/${t.id}`} className="card block hover:border-accent">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-semibold">{t.name}</div>
                  <div className="muted">
                    {[t.league, t.flight].filter(Boolean).join(" · ") ||
                      `${t.level.toFixed(1)} ${t.gender === "men" ? "Men" : "Women"}`}
                  </div>
                </div>
                {role !== "player" && (
                  <span className="rounded-md bg-accent-soft px-2 py-0.5 text-xs font-medium text-accent">{role}</span>
                )}
              </div>
              <div className="mt-3 text-sm">
                {next ? (
                  <>
                    Next: {shortWhen(next.startsAt, t.timezone)} vs {next.opponent}
                  </>
                ) : (
                  <span className="text-muted">No upcoming matches</span>
                )}
              </div>
            </Link>
          );
        })}
      </div>
      {passkeys && user.authUserId && !user.demo && <PasskeySettings config={passkeys} userId={user.authUserId} />}
    </div>
  );
}

function SignIn({ expired }: { expired: boolean }) {
  const passkeys = passkeyConfig();
  const local = process.env.NODE_ENV === "development" && process.env.LINECALL_LOCAL === "1";
  return (
    <div className="mx-auto grid max-w-3xl gap-8 py-6 sm:grid-cols-2">
      <div className="space-y-3">
        <h1 className="font-display text-3xl font-medium tracking-[-0.015em]">Who can play Saturday?</h1>
        <p className="text-muted">
          Line Call Club asks your team for you. Players answer with one tap or a Y/N text, with no app and no password.
          Reminders go only to the people who haven&apos;t answered, and you build the lineup from a live grid.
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
            <p className="muted">Start with results, availability replies and a lineup. Each run creates a separate team.</p>
            <input type="hidden" name="code" value="local-season" />
            <SubmitButton>Start fresh as captain</SubmitButton>
          </ActionForm>
        )}
        <h2 className="h2 mb-1">Captains, sign in</h2>
        {passkeys && <PasskeySignIn config={passkeys} />}
        <p className="muted mb-4">{local ? "Use this account to keep working with Riverbend Aces. Your link will appear here." : "Enter the email address you were invited with. We'll send you a sign-in link."}</p>
        {expired && <p className="mb-3 text-sm text-no">That link has expired or was already used. Request a new one.</p>}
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
