import { io } from "next/cache";
import Link from "next/link";
import { notFound } from "next/navigation";
import { differenceInCalendarDays, format } from "date-fns";
import { CircleCheck } from "lucide-react";
import { getDb } from "@/db";
import { getEventData, getEvents, getRoster, getTeam } from "@/lib/team-data";
import { inTz } from "@/lib/time";
import { eventName, formatPrice } from "@/lib/events";
import { getFormat } from "@/lib/usta";
import { evaluateRatingForStage } from "@/lib/championship-rules";
import { resolveChampionshipRules } from "@/lib/eligibility";
import { teamBroadcasts } from "@/lib/broadcast";
import { teamStats } from "@/lib/stats";
import { captainActions, countAnswers } from "@/lib/dashboard";
import { AnswerMark, CONFIRMATION, ConfirmationIcon, EmptyState } from "@/components/kit";
import { captainOrRedirect } from "@/lib/auth";

export default async function Overview({ params }: PageProps<"/teams/[teamId]">) {
  await io();
  const { teamId } = await params;
  // Each page checks access itself: with Partial Prerendering the layout and
  // the page render in parallel, so the layout's check alone doesn't stop the
  // page's data from streaming.
  await captainOrRedirect(teamId);
  const db = await getDb();
  const now = new Date();
  const [t, members, events] = await Promise.all([getTeam(teamId), getRoster(teamId), getEvents(teamId)]);
  if (!t) notFound();
  const tz = t.timezone;
  const fmt = getFormat(t.formatKey);
  const rules = resolveChampionshipRules(t);
  const roster = members.filter((m) => m.membership.active);
  const upcoming = events.filter((e) => e.startsAt > now && e.status === "scheduled");
  const nextMatch = upcoming.find((e) => e.kind === "match");
  const shown = upcoming.slice(0, 4);
  const data = await getEventData([...new Set([...shown, ...(nextMatch ? [nextMatch] : [])].map((e) => e.id))]);
  const [stats, broadcasts] = await Promise.all([teamStats(db, teamId, fmt), teamBroadcasts(db, teamId)]);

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
    results: stats.perMatch,
    pendingBroadcasts: broadcasts
      .filter((b) => b.broadcast.status === "sent" && (b.broadcast.kind === "survey" || b.broadcast.kind === "rsvp"))
      .map((b) => ({ title: b.broadcast.title, pending: b.recipients.filter((r) => r.state === "pending").length }))
      .filter((b) => b.pending > 0),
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

  if (!roster.length || !events.length) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="h1">Welcome to {t.name}</h1>
          <p className="text-muted">Three steps and your team is ready to go.</p>
        </div>
        <ol className="grid gap-4 md:grid-cols-3">
          {[
            { done: roster.length > 0, title: "Add your roster", text: "Paste names, phones, emails and NTRP from TeamReach or a spreadsheet.", href: `/teams/${teamId}/roster?add=1`, cta: "Add players" },
            { done: events.length > 0, title: "Add your schedule", text: "Paste the TennisLink schedule or add matches and practices one by one.", href: `/teams/${teamId}/schedule?add=match#add-event`, cta: "Add events" },
            { done: false, title: "Ask who can play", text: "Players answer with one tap or a Y/N text. No app, no password.", href: `/teams/${teamId}/availability`, cta: "Collect availability" },
          ].map((s, i) => (
            <li key={s.title} className="card space-y-2">
              <div className="flex items-center gap-2 text-sm font-semibold">
                {s.done ? <CircleCheck aria-hidden className="h-5 w-5" /> : <span className="flex h-5 w-5 items-center justify-center rounded-full border border-current text-xs">{i + 1}</span>}
                {s.title}
              </div>
              <p className="muted">{s.text}</p>
              <Link href={s.href} className={s.done ? "btn" : "btn-primary"}>{s.cta}</Link>
            </li>
          ))}
        </ol>
      </div>
    );
  }

  const comingUp = upcoming.filter((e) => e.id !== nextMatch?.id).slice(0, 3);
  const played = stats.record.w + stats.record.l;
  const when = (d: Date) => format(inTz(d, tz), "EEE, MMM d");

  return (
    <div className="space-y-12">
      {nextMatch ? (
        <header>
          <p className="text-muted">
            Next match · {format(inTz(nextMatch.startsAt, tz), "EEEE, MMMM d")}
            {daysTo != null && ` · ${daysTo === 0 ? "today" : daysTo === 1 ? "tomorrow" : `in ${daysTo} days`}`}
          </p>
          <h1 className="h1 mt-1">
            {nextMatch.opponent}, {format(inTz(nextMatch.startsAt, tz), "h:mm a")}
          </h1>
          <p className="mt-1 text-lg text-muted">
            {[nextMatch.homeAway === "home" ? "Home" : "Away", nextMatch.venue, played ? `Season ${stats.record.w}–${stats.record.l}` : null].filter(Boolean).join(" · ")}
          </p>
          <div className="mt-6 flex flex-wrap gap-2">
            <Link href={`/teams/${teamId}/lineup/${nextMatch.id}`} className="btn-primary">
              {nmLineup?.publishedAt ? "Open lineup" : nmSlots.length ? "Finish lineup" : "Build lineup"}
            </Link>
            <Link href={`/teams/${teamId}/communications?new=announcement`} className="btn">
              Message team
            </Link>
          </div>
        </header>
      ) : (
        <header>
          <h1 className="h1">{t.name}</h1>
          <EmptyState title="No upcoming matches" action={<Link href={`/teams/${teamId}/schedule?add=match#add-event`} className="btn-primary">Add a match</Link>}>
            Add your league schedule to start collecting availability and building lineups.
          </EmptyState>
        </header>
      )}

      <div className="grid gap-12 xl:grid-cols-2 xl:gap-14">
        <div className="space-y-10">
          <section aria-labelledby="needs">
            <h2 id="needs" className="h2 mb-2">Needs you</h2>
            {actions.length ? (
              <ul className="group-box divide-y divide-line">
                {actions.map((a) => (
                  <li key={a.text} className="flex items-center justify-between gap-4 py-3">
                    <span className={`min-w-0 text-[0.95rem] ${a.tone === "red" ? "text-no" : ""}`}>{a.text}</span>
                    <Link href={a.href} className="btn btn-sm shrink-0 bg-card">
                      {a.cta}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">Nothing needs you right now.</p>
            )}
          </section>

          {nextMatch && nm && (
            <section aria-labelledby="who">
              <div className="mb-3 flex items-baseline justify-between gap-2">
                <h2 id="who" className="h2">Who can play</h2>
                <Link href={`/teams/${teamId}/availability`} className="text-sm text-muted underline-offset-4 hover:text-foreground hover:underline">
                  All answers
                </Link>
              </div>
              <dl className="flex flex-wrap gap-x-8 gap-y-3">
                {(
                  [
                    ["yes", nm.yes, "yes"],
                    ["maybe", nm.maybe, "maybe"],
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
              <div className="mb-1 flex items-baseline justify-between gap-2">
                <h2 id="lineup" className="h2">
                  Lineup{nmLineup?.publishedAt ? "" : nmSlots.length ? ", draft" : ""}
                </h2>
                <Link href={`/teams/${teamId}/lineup/${nextMatch.id}`} className="text-sm text-muted underline-offset-4 hover:text-foreground hover:underline">
                  Open builder
                </Link>
              </div>
              <ul className="divide-y divide-line">
                {fmt.lines.map((line) => {
                  const ss = nmSlots.filter((s) => s.line === line.key).sort((a, b) => a.position - b.position);
                  return (
                    <li key={line.key} className="flex items-center gap-4 py-3">
                      <span className="w-8 shrink-0 font-semibold text-muted">{line.key}</span>
                      <span className={`min-w-0 flex-1 truncate ${ss.length ? "" : "text-muted"}`}>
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
            <div className="mb-1 flex items-baseline justify-between gap-2">
              <h2 id="coming" className="h2">Coming up</h2>
              <Link href={`/teams/${teamId}/schedule`} className="text-sm text-muted underline-offset-4 hover:text-foreground hover:underline">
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
                        <span className="block truncate text-sm text-muted">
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
              <p className="muted py-3">Nothing else on the schedule.</p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
