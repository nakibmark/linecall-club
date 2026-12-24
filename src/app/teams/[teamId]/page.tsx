import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { differenceInCalendarDays, format } from "date-fns";
import { CircleCheck } from "lucide-react";
import { getDb } from "@/db";
import { getEventData, getEvents, getRoster, getTeam, getTeamStats } from "@/lib/team-data";
import { teamPageTitle } from "@/lib/page-title";
import { openFromPrefetch } from "@/lib/tab-cache";
import { inTz } from "@/lib/time";
import { eventName, formatPrice } from "@/lib/events";
import { getFormat } from "@/lib/usta";
import { evaluateRatingForStage } from "@/lib/championship-rules";
import { resolveChampionshipRules } from "@/lib/eligibility";
import { pendingBroadcasts } from "@/lib/broadcast";
import { captainActions, countAnswers } from "@/lib/dashboard";
import { settingsOf } from "@/lib/availability";
import { optedOutOf } from "@/lib/messaging/channels";
import { AnswerMark, CONFIRMATION, ConfirmationIcon, EmptyState } from "@/components/kit";
import { CourtScene } from "@/components/court";
import { HeroBall } from "@/components/court-ball";
import { captainOrRedirect } from "@/lib/auth";
import { courtOf } from "@/lib/preferences";

// Hold the current tab until this one is ready; see "No flash of skeleton" in docs/design.md.
export const instant = false;

export function generateMetadata({ params }: PageProps<"/teams/[teamId]">): Promise<Metadata> {
  return teamPageTitle(params, "Overview");
}

export default async function Overview({ params }: PageProps<"/teams/[teamId]">) {
  "use cache: private";
  openFromPrefetch();
  const { teamId } = await params;
  // Each page checks access itself: with Partial Prerendering the layout and
  // the page render in parallel, so the layout's check alone doesn't stop the
  // page's data from streaming.
  const captain = await captainOrRedirect(teamId);
  const db = await getDb();
  const now = new Date();
  const [t, members, events, stats, waiting] = await Promise.all([
    getTeam(teamId), getRoster(teamId), getEvents(teamId), getTeamStats(teamId), pendingBroadcasts(db, teamId),
  ]);
  if (!t) notFound();
  const tz = t.timezone;
  const fmt = getFormat(t.formatKey);
  const rules = resolveChampionshipRules(t);
  const roster = members.filter((m) => m.membership.active);
  const upcoming = events.filter((e) => e.startsAt > now && e.status === "scheduled");
  const nextMatch = upcoming.find((e) => e.kind === "match");
  const shown = upcoming.slice(0, 4);
  const data = await getEventData([...new Set([...shown, ...(nextMatch ? [nextMatch] : [])].map((e) => e.id))]);

  const rosterIds = roster.map((r) => r.person.id);
  const countsFor = (eventId: string) => countAnswers(rosterIds, data.answers.filter((a) => a.matchId === eventId));

  const nm = nextMatch ? countsFor(nextMatch.id) : null;
  const nmLineup = nextMatch ? data.lineups.find((l) => l.matchId === nextMatch.id) : undefined;
  const nmSlots = nmLineup ? data.slots.filter((s) => s.lineupId === nmLineup.id) : [];
  // Icons show whether each player has confirmed the published lineup.
  const published = !!nmLineup?.publishedAt;
  const nameOf = (id: string) => roster.find((r) => r.person.id === id)?.person.name ?? members.find((r) => r.person.id === id)?.person.name ?? "?";
  const daysTo = nextMatch ? differenceInCalendarDays(inTz(nextMatch.startsAt, tz), inTz(now, tz)) : null;

  const actions = captainActions({
    teamId,
    tz,
    now,
    format: fmt,
    nextMatch,
    nextMatchCounts: nm ?? undefined,
    nextMatchPublished: !!nmLineup?.publishedAt,
    nextMatchSlots: nmSlots,
    nameOf,
    answerOf: (id) => data.answers.find((a) => a.matchId === nextMatch?.id && a.personId === id)?.response ?? null,
    results: stats.perMatch,
    pendingBroadcasts: waiting,
    nextMatchNotAsked:
      !t.autoAsksSince && !!nextMatch && !!nm?.none && daysTo! <= settingsOf(t).askDaysAhead && !data.asks.some((a) => a.matchId === nextMatch.id),
    optedOut: roster.filter((r) => optedOutOf(r.person)).map((r) => r.person.name),
    ineligiblePlayers: roster.filter(
      (r) =>
        !evaluateRatingForStage({
          ntrp: r.person.ntrp,
          ratingType: r.person.ratingType,
          eligibilityStatus: r.membership.eligibilityStatus,
          teamLevel: t.level,
          stage: "local",
          rules,
        }).eligible || !r.membership.onTennisLink,
    ).length,
  });

  // Creating a team puts its captain on the roster, so the roster only counts once there's someone else.
  const teammates = roster.filter((r) => r.person.id !== captain.id).length;
  if (!teammates || !events.length) {
    const steps = [
      {
        done: teammates > 0,
        title: "Add your roster",
        text: teammates ? `${roster.length} players on the team` : roster.length ? "Just you so far. Paste names, phones, emails, and NTRP from TeamReach or a spreadsheet" : "Paste names, phones, emails, and NTRP from TeamReach or a spreadsheet",
        href: `/teams/${teamId}/roster?add=1#add-players`,
        cta: teammates ? "Add more" : "Add players",
      },
      {
        done: events.length > 0,
        title: "Add your schedule",
        text: events.length ? `${events.length} event${events.length === 1 ? "" : "s"} on the schedule` : "Paste from TennisLink, or add matches and practices one by one",
        href: `/teams/${teamId}/schedule?add=match#add-event`,
        cta: events.length ? "Add more" : "Add events",
      },
      { done: false, title: "Ask who can play", text: "Opens once you have teammates and an event. Nothing goes to players until you’ve looked it over, and they answer with one tap", href: null, cta: null },
    ];
    const next = steps.find((x) => !x.done);
    return (
      <div className="space-y-6">
        <div>
          <h1 className="h1">Welcome to {t.name}</h1>
          <p className="mt-1 text-muted">Add your players and your schedule, in whichever order suits you</p>
        </div>
        <ol className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {steps.map((x, i) => (
            <li key={x.title} className="card space-y-2">
              <div className="flex items-center gap-2 text-sm font-semibold">
                {x.done ? <CircleCheck aria-hidden className="h-5 w-5" /> : <span aria-hidden className="flex h-5 w-5 items-center justify-center rounded-full border border-current text-xs">{i + 1}</span>}
                {x.title}
                {x.done && <span className="sr-only">(done)</span>}
              </div>
              <p className="muted">{x.text}</p>
              {x.href && (
                <Link href={x.href} className={x === next ? "btn-primary" : "btn"}>
                  {x.cta}
                </Link>
              )}
            </li>
          ))}
        </ol>
      </div>
    );
  }

  const comingUp = upcoming.filter((e) => e.id !== nextMatch?.id).slice(0, 3);
  const court = courtOf(captain);
  const played = stats.record.w + stats.record.l;
  const when = (d: Date) => format(inTz(d, tz), "EEE, MMM d");

  return (
    <div className="space-y-12">
      {nextMatch ? (
        // The court goes from edge to edge and up behind the toolbar, and leaves room for its lines beside or below the text.
        <header
          data-court-hero={court ? "" : undefined}
          className={court ? "on-court relative -mx-4 px-4 pt-6 pb-[128px] sm:-mx-6 sm:px-6 md:pt-10 @3xl/team:pr-[min(420px,50%)] @3xl/team:pb-12 lg:-mx-16 lg:pt-24 lg:@3xl/team:pl-16" : undefined}
        >
          {court && (
            <CourtScene court={court}>
              <HeroBall court={court} />
            </CourtScene>
          )}
          <p className="relative text-muted">
            Next match · {format(inTz(nextMatch.startsAt, tz), "EEEE, MMMM d")}
            {daysTo != null && ` · ${daysTo === 0 ? "today" : daysTo === 1 ? "tomorrow" : `in ${daysTo} days`}`}
          </p>
          <h1 className="h1 relative mt-1">
            {nextMatch.opponent}, <span className="whitespace-nowrap">{format(inTz(nextMatch.startsAt, tz), "h:mm a")}</span>
          </h1>
          <p className="relative mt-1 text-lg text-muted">
            {[nextMatch.homeAway === "home" ? "Home" : "Away", nextMatch.venue, played ? `Season ${stats.record.w}–${stats.record.l}` : null].filter(Boolean).join(" · ")}
          </p>
          <div className="relative mt-6 flex flex-wrap gap-2">
            <Link href={`/teams/${teamId}/lineup/${nextMatch.id}`} className="btn-primary">
              {nmLineup?.publishedAt ? "Open lineup" : nmSlots.length ? "Finish lineup" : "Build lineup"}
            </Link>
            <Link href={`/teams/${teamId}/communications?new=announcement#compose`} className="btn">
              Message team
            </Link>
          </div>
        </header>
      ) : (
        <header>
          <h1 className="h1">{t.name}</h1>
          <EmptyState title="No upcoming matches" action={<Link href={`/teams/${teamId}/schedule?add=match#add-event`} className="btn-primary">Add a match</Link>}>
            Add your league schedule to start collecting availability and building lineups
          </EmptyState>
        </header>
      )}

      <div className="grid max-w-[1112px] grid-cols-1 gap-12 xl:grid-cols-2 xl:gap-14">
        <div className="space-y-10">
          <section aria-labelledby="needs">
            <h2 id="needs" className="h2 mb-2">Needs you</h2>
            {actions.length ? (
              <ul className="group-box divide-y divide-line">
                {actions.map((a) => (
                  <li key={a.text} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
                    <span className={`min-w-[min(8rem,100%)] flex-1 text-[0.95rem] ${a.tone === "red" ? "text-no" : ""}`}>{a.text}</span>
                    <Link href={a.href} className="btn btn-sm shrink-0 bg-card">
                      {a.cta}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">Nothing needs you right now</p>
            )}
          </section>

          {nextMatch && nm && (
            <section aria-labelledby="who">
              <div className="mb-3 flex items-center justify-between gap-2">
                <h2 id="who" className="h2">Who can play</h2>
                <Link href={`/teams/${teamId}/availability?event=${nextMatch.id}`} className="btn btn-sm">
                  All answers
                </Link>
              </div>
              <dl className="flex flex-wrap gap-x-8 gap-y-3">
                {(
                  [
                    ["yes", nm.yes, "yes"],
                    ["maybe", nm.maybe, "if needed"],
                    ["no", nm.no, "no"],
                    [null, nm.none, "no answer"],
                  ] as const
                ).map(([k, n, l]) => (
                  <div key={l} className="flex flex-col-reverse">
                    <dt className="text-sm text-muted">{l}</dt>
                    <dd className="flex items-center gap-2 text-3xl font-semibold tracking-tight">
                      <AnswerMark answer={k} size={11} />
                      {n}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
        </div>

        <div className="space-y-10">
          {nextMatch && (
            <section aria-labelledby="lineup">
              <div className="mb-1 flex items-center justify-between gap-2">
                <h2 id="lineup" className="h2">
                  Lineup{nmLineup?.publishedAt ? "" : nmSlots.length ? ", draft" : ""}
                </h2>
                <Link href={`/teams/${teamId}/lineup/${nextMatch.id}`} className="btn btn-sm">
                  Open builder
                </Link>
              </div>
              <ul className="divide-y divide-line">
                {fmt.lines.map((line) => {
                  const ss = nmSlots.filter((s) => s.line === line.key).sort((a, b) => a.position - b.position);
                  return (
                    <li key={line.key} className="flex items-center gap-4 py-3">
                      <span className="w-8 shrink-0 font-semibold text-muted">{line.key}</span>
                      <span className={`min-w-0 flex-1 ${ss.length ? "" : "text-muted"}`}>
                        {ss.length
                          ? ss.map((s, i) => (
                              <span key={s.id}>
                                {i > 0 && ", "}
                                {nameOf(s.personId)}
                                {published && (
                                  <span title={CONFIRMATION[s.confirmation].label} className="ml-1 inline-block align-[-0.125em]">
                                    <ConfirmationIcon state={s.confirmation} />
                                    <span className="sr-only">({CONFIRMATION[s.confirmation].label.toLowerCase()})</span>
                                  </span>
                                )}
                              </span>
                            ))
                          : "Open"}
                      </span>
                    </li>
                  );
                })}
              </ul>
              {published && nmSlots.length > 0 && (
                <p aria-hidden className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
                  {(["confirmed", "pending", "declined"] as const)
                    .filter((c) => nmSlots.some((s) => s.confirmation === c))
                    .map((c) => (
                      <span key={c} className={`inline-flex items-center gap-1 ${c === "declined" ? "text-no" : ""}`}>
                        <ConfirmationIcon state={c} /> {CONFIRMATION[c].label}
                      </span>
                    ))}
                </p>
              )}
            </section>
          )}

          <section aria-labelledby="coming">
            <div className="mb-1 flex items-center justify-between gap-2">
              <h2 id="coming" className="h2">Coming up</h2>
              <Link href={`/teams/${teamId}/schedule`} className="btn btn-sm">
                Schedule
              </Link>
            </div>
            {comingUp.length ? (
              <ul className="divide-y divide-line">
                {comingUp.map((e) => {
                  const c = countsFor(e.id);
                  const anyAsked = data.asks.some((a) => a.matchId === e.id);
                  return (
                    <li key={e.id} className="flex items-center justify-between gap-4 py-3">
                      <span className="min-w-0">
                        <span className="block">{when(e.startsAt)}</span>
                        <span className="block text-sm text-muted">
                          {[eventName(e), e.kind === "match" ? (e.homeAway === "home" ? "home" : "away") : e.venue, formatPrice(e.priceCents)].filter(Boolean).join(", ")}
                        </span>
                      </span>
                      <span className={`shrink-0 text-sm ${anyAsked || c.yes ? "" : "text-muted"}`}>
                        {anyAsked || c.yes ? `${c.yes} yes${e.capacity ? ` of ${e.capacity}` : ""}` : "Not asked"}
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="muted py-3">Nothing else on the schedule</p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
