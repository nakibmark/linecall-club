import { io } from "next/cache";
import Link from "next/link";
import { Suspense } from "react";
import { and, asc, eq, gt, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { match, membership, team } from "@/db/schema";
import { userOrRedirect } from "@/lib/auth";
import { passkeyConfig } from "@/lib/auth-config";
import { PasskeySettings } from "@/components/passkeys";
import { ActionForm, SubmitButton } from "@/components/forms";
import { saveMyNameAction } from "@/app/actions";
import { hasPlaceholderName } from "@/lib/people";
import { shortWhen } from "@/lib/time";
import { Bone } from "@/components/skeleton";

export const metadata = { title: "Your teams · Line Call Club" };

/** The list of teams: after signing in, or when a captain asks for it. */
export default function Teams() {
  return (
    <Suspense fallback={<TeamsSkeleton />}>
      <TeamsContent />
    </Suspense>
  );
}

function TeamsSkeleton() {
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

async function TeamsContent() {
  await io();
  const user = await userOrRedirect();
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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="h1">Your teams</h1>
        <Link href="/teams/new" className="btn-primary">
          New team
        </Link>
      </div>
      {hasPlaceholderName(user) && (
        <ActionForm action={saveMyNameAction} className="card space-y-3">
          <div>
            <label className="label" htmlFor="my-name">What should players call you?</label>
            <p className="muted">Shown in team messages and lineups (change anytime in Preferences)</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <input id="my-name" name="name" className="input max-w-xs" autoComplete="name" required maxLength={80} placeholder="First and last name" />
            <SubmitButton>Save name</SubmitButton>
          </div>
        </ActionForm>
      )}
      {teams.length === 0 && (
        <div className="card">
          <p>No teams yet</p>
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
