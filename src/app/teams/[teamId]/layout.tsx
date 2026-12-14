import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { and, asc, eq } from "drizzle-orm";
import { ChevronsUpDown, Inbox, LogOut, Plus } from "lucide-react";
import { getDb } from "@/db";
import { membership, team } from "@/db/schema";
import { captainOrRedirect } from "@/lib/auth";
import { outboxAllowedFor } from "@/lib/outbox-access";
import { getTeam } from "@/lib/team-data";
import { teamStats } from "@/lib/stats";
import { getFormat } from "@/lib/usta";
import { demoPlayerViewAction, logoutAction } from "@/app/actions";
import { Avatar } from "@/components/kit";
import { Logo } from "@/components/logo";
import { TeamNav } from "@/components/team-nav";

export default async function TeamLayout({ children, params }: LayoutProps<"/teams/[teamId]">) {
  const { teamId } = await params;
  const user = await captainOrRedirect(teamId);
  const t = await getTeam(teamId);
  if (!t) notFound();
  const db = await getDb();
  const myTeams = await db
    .select({ team, role: membership.role })
    .from(membership)
    .innerJoin(team, eq(team.id, membership.teamId))
    .where(and(eq(membership.personId, user.id), eq(membership.active, true)))
    .orderBy(asc(team.name));
  const subtitle = `USTA ${t.level.toFixed(1)} ${t.gender === "men" ? "Men" : "Women"}`;
  const role = myTeams.find((x) => x.team.id === t.id)?.role ?? "captain";

  const switcher = (
    <details className="group relative">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-subtle">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">{t.name}</span>
          <span className="block truncate text-xs text-muted">{subtitle}</span>
        </span>
        <ChevronsUpDown aria-hidden className="h-4 w-4 text-muted" />
        <span className="sr-only">Switch team</span>
      </summary>
      <div className="absolute inset-x-0 z-30 mt-1 min-w-56 rounded-xl border border-line bg-card p-1 shadow-lg">
        {myTeams.map(({ team: x }) => (
          <Link key={x.id} href={`/teams/${x.id}`} className="block rounded-lg px-3 py-2 text-sm hover:bg-subtle" aria-current={x.id === t.id ? "true" : undefined}>
            <span className="font-medium">{x.name}</span>
            <span className="block text-xs text-muted">{[x.league, x.flight].filter(Boolean).join(" · ")}</span>
          </Link>
        ))}
        <Link href="/teams/new" className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium hover:bg-subtle">
          <Plus aria-hidden className="h-4 w-4" /> New team
        </Link>
      </div>
    </details>
  );

  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col gap-4 overflow-y-auto border-r border-line px-4 py-6 lg:flex">
        <div className="px-2.5">
          <Logo href="/" />
        </div>
        {switcher}
        <TeamNav teamId={t.id} variant="sidebar" />
        <Suspense>
          <SeasonRecord teamId={t.id} formatKey={t.formatKey} />
        </Suspense>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {t.demo && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-subtle px-4 py-2 text-sm sm:px-6 lg:px-16">
            <span className="min-w-0 flex-1">
              <span className="font-medium">Demo team.</span>{" "}
              <span className="text-muted">The players are made up and nothing is sent to anyone.</span>
            </span>
            <form action={demoPlayerViewAction}>
              <input type="hidden" name="teamId" value={t.id} />
              <button className="font-medium underline underline-offset-4 hover:no-underline">See it as a player</button>
            </form>
          </div>
        )}
        <header className="sticky top-0 z-20 bg-background/95 backdrop-blur lg:static lg:bg-transparent">
          <div className="flex items-center gap-3 px-4 py-3 sm:px-6 lg:px-16 lg:pt-6 lg:pb-0">
            <div className="lg:hidden">
              <Logo href="/" />
            </div>
            <div className="min-w-0 flex-1 truncate text-sm text-muted">
              <span className="hidden sm:inline">{[t.league, t.flight].filter(Boolean).join(" · ") || subtitle}</span>
            </div>
            <Link href={`/teams/${t.id}/schedule?add=match#add-event`} className="btn">
              <Plus aria-hidden className="h-4 w-4" />
              New event
            </Link>
            {outboxAllowedFor(user.email) && (
              <Link href="/dev/outbox" className="btn px-2.5" title="Outbox: messages that would have been sent">
                <Inbox aria-hidden className="h-4 w-4" />
                <span className="sr-only">Outbox</span>
              </Link>
            )}
            <details className="relative">
              <summary className="flex cursor-pointer list-none items-center gap-2 rounded-full px-1 py-1 hover:bg-subtle" title={`${user.name}, ${role}`}>
                <Avatar name={user.name} />
                <span className="sr-only">{user.name}, {role}. Account menu</span>
              </summary>
              <div className="absolute right-0 z-30 mt-1 w-48 rounded-xl border border-line bg-card p-1 shadow-lg">
                <Link href="/" className="block rounded-lg px-3 py-2 text-sm hover:bg-subtle">All teams</Link>
                <form action={logoutAction}>
                  <button className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-subtle">
                    <LogOut aria-hidden className="h-4 w-4" /> Sign out
                  </button>
                </form>
              </div>
            </details>
          </div>
          <div className="border-b border-line lg:hidden">
            <div className="px-3 pb-1">{switcher}</div>
            <TeamNav teamId={t.id} variant="bar" />
          </div>
        </header>
        <main id="main" className="w-full max-w-[1240px] flex-1 space-y-10 px-4 py-6 sm:px-6 lg:px-16 lg:py-8">
          {children}
        </main>
      </div>
    </div>
  );
}

async function SeasonRecord({ teamId, formatKey }: { teamId: string; formatKey: string }) {
  const db = await getDb();
  const { record, perMatch } = await teamStats(db, teamId, getFormat(formatKey));
  const played = record.w + record.l;
  const total = perMatch.length;
  return (
    <div className="mt-auto px-2.5 text-sm">
      <div className="text-muted">Season</div>
      {played ? (
        <>
          <div className="mt-0.5 text-2xl font-semibold tracking-tight">
            {record.w}–{record.l}
          </div>
          <div className="text-xs text-muted">
            Lines {record.linesWon}–{record.linesLost} · {played} of {total} played
          </div>
        </>
      ) : (
        <div className="mt-0.5">No results yet</div>
      )}
    </div>
  );
}
