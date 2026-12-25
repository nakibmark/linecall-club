import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { and, asc, eq } from "drizzle-orm";
import { ChevronsUpDown, Inbox, Plus } from "lucide-react";
import { getDb } from "@/db";
import { membership, team } from "@/db/schema";
import { captainOrRedirect } from "@/lib/auth";
import { courtOf } from "@/lib/preferences";
import { outboxAllowedFor } from "@/lib/outbox-access";
import { getTeam, getTeamStats } from "@/lib/team-data";
import { demoPlayerViewAction } from "@/app/actions";
import { AccountMenu } from "@/components/account-menu";
import { ScorePlates } from "@/components/court";
import { RememberTeam } from "@/components/last-team";
import { Logo } from "@/components/logo";
import { Menu } from "@/components/menu";
import { TeamFrameSkeleton } from "@/components/skeleton";
import { TeamHeader } from "@/components/team-header";
import { TeamNav } from "@/components/team-nav";

/** The frame needs the signed-in captain and the team, so a cold open shows its outline first. */
export default function TeamLayout(props: LayoutProps<"/teams/[teamId]">) {
  return (
    <Suspense fallback={<TeamFrameSkeleton />}>
      <TeamFrame {...props} />
    </Suspense>
  );
}

async function TeamFrame({ children, params }: LayoutProps<"/teams/[teamId]">) {
  const { teamId } = await params;
  const user = await captainOrRedirect(teamId);
  const db = await getDb();
  const [t, myTeams] = await Promise.all([
    getTeam(teamId),
    db
      .select({ team: { id: team.id, name: team.name, league: team.league, flight: team.flight }, role: membership.role })
      .from(membership)
      .innerJoin(team, eq(team.id, membership.teamId))
      .where(and(eq(membership.personId, user.id), eq(membership.active, true)))
      .orderBy(asc(team.name)),
  ]);
  if (!t) notFound();
  const subtitle = `USTA ${t.level.toFixed(1)} ${t.gender === "men" ? "Men" : "Women"}`;
  const court = courtOf(user);
  const role = myTeams.find((x) => x.team.id === t.id)?.role ?? "captain";

  const switcher = (
    <Menu
      className="relative min-w-0 lg:w-full"
      triggerClassName="flex min-w-0 cursor-pointer list-none items-center gap-2 rounded-lg px-2 py-1 hover:bg-subtle lg:px-2.5 lg:py-2 pointer-coarse:min-h-11"
      trigger={
        <>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold">{t.name}</span>
            <span className="block truncate text-xs text-muted short:hidden">{subtitle}</span>
          </span>
          <ChevronsUpDown aria-hidden className="h-4 w-4 shrink-0 text-muted" />
          <span className="sr-only">Switch team</span>
        </>
      }
      panelClassName="absolute left-0 z-30 mt-1 w-64 max-w-[calc(100vw-1.5rem)] lg:w-full rounded-xl border border-line bg-card p-1 shadow-lg"
    >
      {myTeams.map(({ team: x }) => (
        <Link key={x.id} href={`/teams/${x.id}`} className="block rounded-lg px-3 py-2 text-sm hover:bg-subtle pointer-coarse:py-3" aria-current={x.id === t.id ? "true" : undefined}>
          <span className="font-medium">{x.name}</span>
          <span className="block text-xs text-muted">{[x.league, x.flight].filter(Boolean).join(" · ")}</span>
        </Link>
      ))}
      <Link href="/teams/new" className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium hover:bg-subtle">
        <Plus aria-hidden className="h-4 w-4" /> New team
      </Link>
    </Menu>
  );

  return (
    <div data-theme={user.theme} data-color-mode={user.colorMode} data-whimsy={!!court || undefined} data-team-frame className="flex min-h-screen">
      <RememberTeam teamId={t.id} />
      <aside className="sticky top-0 hidden h-screen w-[calc(15rem+env(safe-area-inset-left))] shrink-0 flex-col gap-4 overflow-y-auto border-r border-line bg-(--sidebar) py-6 pr-4 pl-[calc(1rem+env(safe-area-inset-left))] lg:flex">
        <div className="px-2.5">
          <Logo href={`/teams/${t.id}`} />
        </div>
        {switcher}
        <TeamNav teamId={t.id} variant="sidebar" ball={!!court} />
        <Suspense>
          <SeasonRecord teamId={t.id} plates={!!court} />
        </Suspense>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {t.demo && (
          <div className="team-gutter flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-subtle py-2 text-sm">
            <span className="min-w-[min(12rem,100%)] flex-1">
              <span className="font-medium">Demo team</span>{" "}
              <span className="text-muted">· fake players, nothing gets sent</span>
            </span>
            <form action={demoPlayerViewAction} className="shrink-0">
              <input type="hidden" name="teamId" value={t.id} />
              <button className="font-medium underline underline-offset-4 hover:no-underline">See it as a player</button>
            </form>
          </div>
        )}
        <div className="@container/team relative flex flex-1 flex-col">
          {/* Above lg the sidebar has the wordmark. Below it, the wordmark scrolls away and
              only the toolbar and tabs stay: 6rem in all, or just the toolbar on a short
              screen. globals.css keeps the same room clear when something scrolls into view. */}
          <div className="team-gutter pt-3 lg:hidden short:hidden">
            <Logo href={`/teams/${t.id}`} />
          </div>
          {/* The toolbar and tabs share one blur. Blurred one by one, each stops at its own edge,
              which shows as a line between them. On a short screen only the toolbar is pinned. */}
          <TeamHeader teamId={t.id} className="sticky top-0 z-20 bg-background/95 backdrop-blur max-lg:short:contents lg:static lg:bg-transparent lg:backdrop-blur-none">
            <div className="flex h-13 items-center gap-2 pr-[calc(0.5rem+env(safe-area-inset-right))] pl-[calc(0.5rem+env(safe-area-inset-left))] sm:gap-3 sm:pr-[calc(1rem+env(safe-area-inset-right))] sm:pl-[calc(1rem+env(safe-area-inset-left))] max-lg:short:sticky max-lg:short:top-0 max-lg:short:z-20 max-lg:short:bg-background/95 max-lg:short:backdrop-blur lg:h-auto lg:pt-6 lg:pr-[calc(1rem+env(safe-area-inset-right))] lg:pl-4 lg:@3xl/team:pr-[calc(4rem+env(safe-area-inset-right))] lg:@3xl/team:pl-16">
              <div className="min-w-0 flex-1 lg:hidden">
                <div className="flex">{switcher}</div>
              </div>
              <div className="hidden min-w-0 flex-1 truncate text-sm text-muted lg:block @max-[22rem]/team:invisible">
                {[t.league, t.flight].filter(Boolean).join(" · ") || subtitle}
              </div>
              <Link href={`/teams/${t.id}/schedule?add=match#add-event`} className="btn shrink-0 px-3 sm:px-4">
                <Plus aria-hidden className="h-4 w-4" />
                <span className="sm:hidden">
                  Add<span className="sr-only"> event</span>
                </span>
                <span className="hidden sm:inline">New event</span>
              </Link>
              {outboxAllowedFor(user.email) && (
                <Link href="/dev/outbox" className="btn hidden px-2.5 sm:inline-flex" title="Outbox: messages that would have been sent">
                  <Inbox aria-hidden className="h-4 w-4" />
                  <span className="sr-only">Outbox</span>
                </Link>
              )}
              <AccountMenu name={user.name} role={role} outbox={outboxAllowedFor(user.email)} />
            </div>
            <div className="border-b border-line pr-[env(safe-area-inset-right)] pb-1.5 pl-[env(safe-area-inset-left)] lg:hidden print:hidden">
              <TeamNav teamId={t.id} variant="bar" />
            </div>
          </TeamHeader>
          <main id="main" className="team-gutter w-full max-w-[1240px] flex-1 space-y-10 py-6 lg:py-8">
            {children}
          </main>
        </div>
      </div>
    </div>
  );
}

async function SeasonRecord({ teamId, plates }: { teamId: string; plates: boolean }) {
  const { record, perMatch } = await getTeamStats(teamId);
  const played = record.w + record.l;
  const total = perMatch.length;
  return (
    <div className="mt-auto px-2.5 text-sm">
      <div className="text-muted">Season</div>
      {played ? (
        <>
          {plates ? (
            <ScorePlates won={record.w} lost={record.l} />
          ) : (
            <div className="mt-0.5 text-2xl font-semibold tracking-tight">
              {record.w}–{record.l}
            </div>
          )}
          <div className={`text-xs text-muted ${plates ? "mt-3" : ""}`}>
            Lines {record.linesWon}–{record.linesLost} · {played} of {total} played
          </div>
        </>
      ) : (
        <div className="mt-0.5">No results yet</div>
      )}
    </div>
  );
}
