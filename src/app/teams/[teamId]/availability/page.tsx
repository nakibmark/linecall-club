import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { format } from "date-fns";
import { MoreHorizontal, Send } from "lucide-react";
import { getDb } from "@/db";
import { delivery } from "@/db/schema";
import { getEventData, getEvents, getRoster, getTeam } from "@/lib/team-data";
import { SEND_WINDOW, askPlan, requestPlan, seasonEventIds, settingsOf } from "@/lib/availability";
import { channelsFor, optedOutOf } from "@/lib/messaging/channels";
import { teamPageTitle } from "@/lib/page-title";
import { openFromPrefetch } from "@/lib/tab-cache";
import { inTz, shortWhen, timeRange, zoneLabel } from "@/lib/time";
import { eventLine, eventName } from "@/lib/events";
import { ActionForm, SubmitButton } from "@/components/forms";
import { AnswerDot, AnswerMark, EmptyState, PageHeader, Tabs, answerLabel, cn, pct } from "@/components/kit";
import { Counts } from "@/components/ui";
import { AnswerCell } from "@/components/answer-cell";
import { AnswerUndo } from "@/components/answer-undo";
import { FilterForm } from "@/components/filter-form";
import { Menu } from "@/components/menu";
import { RequestReview, ReviewLine, SingleRequest } from "@/components/request-review";
import { ScrollableTable } from "@/components/scrollable-table";
import { askNowAction, startAutoAsksAction } from "@/app/actions";
import { captainOrRedirect } from "@/lib/auth";

// Hold the current tab until this one is ready; see "No flash of skeleton" in docs/design.md.
export const instant = false;

export function generateMetadata({ params }: PageProps<"/teams/[teamId]/availability">): Promise<Metadata> {
  return teamPageTitle(params, "Availability");
}

const COLUMNS = 6;
const ORDER = [null, "maybe", "yes", "no"] as const;

export default async function AvailabilityPage({ params, searchParams }: PageProps<"/teams/[teamId]/availability">) {
  "use cache: private";
  openFromPrefetch();
  const { teamId } = await params;
  // Each page checks access itself: with Partial Prerendering the layout and
  // the page render in parallel, so the layout's check alone doesn't stop the
  // page's data from streaming.
  await captainOrRedirect(teamId);
  const sp = await searchParams;
  const now = new Date();
  const [t, members, events] = await Promise.all([getTeam(teamId), getRoster(teamId), getEvents(teamId)]);
  if (!t) notFound();
  const tz = t.timezone;
  const roster = members.filter((m) => m.membership.active);
  const upcoming = events.filter((e) => e.startsAt > now && e.status === "scheduled");
  const past = events.filter((e) => e.startsAt <= now && e.status !== "cancelled").slice(-COLUMNS);

  if (!roster.length || !upcoming.length) {
    return (
      <div className="space-y-6">
        <PageHeader title="Availability" />
        <EmptyState
          title={!roster.length ? "Add your roster first" : "Nothing on the schedule"}
          action={<Link className="btn-primary" href={!roster.length ? `/teams/${teamId}/roster?add=1` : `/teams/${teamId}/schedule?add=match#add-event`}>{!roster.length ? "Add players" : "Add an event"}</Link>}
        >
          Availability requests and replies show up here once you have players and upcoming events
        </EmptyState>
      </div>
    );
  }

  const selected = upcoming.find((e) => e.id === sp.event) ?? upcoming[0];
  const view = sp.view === "players" || sp.view === "past" ? sp.view : "matrix";
  // Phones start with the one event; the big table is a tap away and has its own address.
  const compare = typeof sp.view === "string";
  // The grid moves along with the selected event, so its column is always there.
  const from = Math.max(0, Math.min(upcoming.indexOf(selected) - 2, upcoming.length - COLUMNS));
  const matrixEvents = upcoming.slice(from, from + COLUMNS);
  const next = upcoming.slice(0, COLUMNS);
  // "auto" is the review before turning on automatic requests.
  const range = sp.ask === "window" || sp.ask === "season" || sp.ask === "auto" ? sp.ask : null;
  const db = await getDb();
  const [data, log, plan, bulk] = await Promise.all([
    getEventData([...new Set([...matrixEvents, ...next, ...past].map((e) => e.id))]),
    // Messages that asked about the selected event (asks, reminders, RSVP pushes).
    db
      .select({ personId: delivery.personId, createdAt: delivery.createdAt })
      .from(delivery)
      .where(and(eq(delivery.teamId, teamId), inArray(delivery.kind, ["ask", "reminder", "broadcast"]), inArray(delivery.status, ["outbox", "sent"]), sql`${delivery.context} -> 'matchIds' @> ${JSON.stringify([selected.id])}::jsonb`))
      .orderBy(desc(delivery.createdAt)),
    requestPlan(db, teamId, selected.id, now),
    range && askPlan(db, teamId, { matchIds: range === "season" ? await seasonEventIds(db, teamId) : undefined, now }),
  ]);

  // The grid looks up every player for every event, so index the rows once.
  const key = (r: { matchId: string; personId: string }) => `${r.matchId}:${r.personId}`;
  const answersBy = new Map(data.answers.map((a) => [key(a), a]));
  const asksBy = new Map(data.asks.map((a) => [key(a), a]));
  const answerRow = (matchId: string, personId: string) => answersBy.get(key({ matchId, personId }));
  const askRow = (matchId: string, personId: string) => asksBy.get(key({ matchId, personId }));
  const base = `/teams/${teamId}/availability`;
  const qs = (o: Record<string, string | undefined>) => {
    const u = new URLSearchParams();
    const merged = { event: selected.id, view: compare ? view : undefined, ...o };
    for (const [k, v] of Object.entries(merged)) if (v) u.set(k, v);
    return `${base}?${u}`;
  };

  const people = roster
    .map((r) => ({ ...r, a: answerRow(selected.id, r.person.id), asked: !!askRow(selected.id, r.person.id) }))
    .sort((x, y) => x.person.name.localeCompare(y.person.name));
  const groups = ORDER.map((answer) => ({ answer, people: people.filter((p) => (p.a?.response ?? null) === answer) })).filter((g) => g.people.length);
  // Side by side on a wide screen: who still needs asking, and who has settled it.
  const columns = [groups.filter((g) => !g.answer || g.answer === "maybe"), groups.filter((g) => g.answer === "yes" || g.answer === "no")].filter((c) => c.length);
  const counts = { yes: 0, maybe: 0, no: 0, none: 0 };
  for (const p of people) counts[p.a?.response ?? "none"]++;
  const lastContact = (personId: string) => log.find((l) => l.personId === personId); // newest first
  const start = inTz(selected.startsAt, tz);
  const window = `the next ${settingsOf(t).askDaysAhead} days`;
  const hour = (h: number) => format(new Date(2000, 0, 1, h), "h a");

  return (
    <div className="space-y-10">
      <PageHeader
        title="Availability"
        inline
        actions={
          <Menu
            className="relative"
            triggerClassName="btn list-none"
            trigger={
              <>
                <MoreHorizontal aria-hidden className="h-4 w-4" /> More
              </>
            }
            panelClassName="absolute right-0 z-30 mt-1 w-64 max-w-[calc(100vw-2rem)] rounded-xl border border-line bg-card p-1 text-sm shadow-lg"
          >
            <p className="px-3 pt-2 pb-1 text-xs text-muted">Ask about every event in</p>
            <Link href={qs({ ask: "window" })} className="block rounded-lg px-3 py-2 font-medium hover:bg-subtle pointer-coarse:py-3">
              Next {settingsOf(t).askDaysAhead} days
            </Link>
            <Link href={qs({ ask: "season" })} className="block rounded-lg px-3 py-2 font-medium hover:bg-subtle pointer-coarse:py-3">
              Rest of season
            </Link>
          </Menu>
        }
      />

      {!t.autoAsksSince && range !== "auto" && (
        <div className="-mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <p className="text-muted">Automatic requests are off, so players only hear from you when you send something</p>
          <Link href={qs({ ask: "auto" })} className="btn btn-sm">
            Review and turn on
          </Link>
        </div>
      )}

      {bulk && range === "auto" && (
        <section aria-labelledby="ask-auto">
          <div className="group-box space-y-4 py-4 text-sm">
            <h2 id="ask-auto" className="h2">
              {t.autoAsksSince ? "Automatic requests are on" : "Turn on automatic requests?"}
            </h2>
            <ActionForm action={startAutoAsksAction} className="space-y-4">
              <input type="hidden" name="teamId" value={teamId} />
              <input type="hidden" name="review" value={bulk.review ?? ""} />
              <dl className="space-y-3">
                {!t.autoAsksSince && (
                  <ReviewLine
                    title={bulk.ask.length ? `Right now, one message each to ${bulk.ask.length} player${bulk.ask.length === 1 ? "" : "s"}` : "Right now, nothing goes out"}
                    names={bulk.ask.map((p) => `${p.name} (${p.events} event${p.events === 1 ? "" : "s"})`)}
                  >
                    {bulk.ask.length ? undefined : bulk.events ? `There’s nobody left to ask about ${window}` : `There are no events in ${window}`}
                  </ReviewLine>
                )}
                {!t.autoAsksSince && bulk.unreachable.length > 0 && <ReviewLine title="No way to reach" names={bulk.unreachable} />}
                <ReviewLine title={t.autoAsksSince ? "What goes out" : "After that"}>
                  Players are asked about each event {settingsOf(t).askDaysAhead} days ahead, between {hour(SEND_WINDOW.startHour)} and {hour(SEND_WINDOW.endHour)}{" "}
                  {zoneLabel(now, tz)}. Anyone who hasn’t answered gets up to two reminders, including players you’ve already asked. Change the timing or turn this
                  off in{" "}
                  <Link href={`/teams/${teamId}/settings#automatic`} className="underline underline-offset-4">
                    Settings
                  </Link>
                  .
                </ReviewLine>
              </dl>
              <div className="flex flex-wrap gap-2">
                {!t.autoAsksSince && (
                  <SubmitButton>
                    {bulk.ask.length > 0 && <Send aria-hidden className="h-4 w-4" />}
                    {bulk.ask.length ? `Send to ${bulk.ask.length} player${bulk.ask.length === 1 ? "" : "s"} and turn on` : "Turn on"}
                  </SubmitButton>
                )}
                <Link href={qs({})} className="btn">
                  {t.autoAsksSince ? "Close" : "Cancel"}
                </Link>
              </div>
            </ActionForm>
          </div>
        </section>
      )}

      {bulk && range !== "auto" && (
        <section aria-labelledby="ask-many" key={range}>
          <div className="group-box space-y-4 py-4 text-sm">
            <h2 id="ask-many" className="h2">
              {range === "season" ? "Ask about the rest of the season" : `Ask about ${window}`}
            </h2>
            <ActionForm action={askNowAction} className="space-y-4">
              <input type="hidden" name="teamId" value={teamId} />
              <input type="hidden" name="scope" value={range ?? ""} />
              <input type="hidden" name="review" value={bulk.review} />
              {!bulk.events ? (
                <p className="text-muted">{range === "season" ? "No events left this season" : `No events in ${window}`}</p>
              ) : !bulk.ask.length && !bulk.unreachable.length ? (
                <p className="text-muted">Everyone has been asked or has answered for {bulk.events === 1 ? "the one event" : `all ${bulk.events} events`}</p>
              ) : (
                <dl className="space-y-3">
                  {bulk.ask.length > 0 && (
                    <ReviewLine
                      title={`One message each to ${bulk.ask.length} player${bulk.ask.length === 1 ? "" : "s"}, covering the events they haven’t been asked about`}
                      names={bulk.ask.map((p) => `${p.name} (${p.events})`)}
                    />
                  )}
                  {bulk.unreachable.length > 0 && <ReviewLine title="No way to reach" names={bulk.unreachable} />}
                </dl>
              )}
              <div className="flex flex-wrap gap-2">
                {bulk.ask.length > 0 && (
                  <SubmitButton>
                    <Send aria-hidden className="h-4 w-4" /> Send to {bulk.ask.length} player{bulk.ask.length === 1 ? "" : "s"}
                  </SubmitButton>
                )}
                <Link href={qs({})} className="btn">
                  {bulk.ask.length ? "Cancel" : "Close"}
                </Link>
              </div>
            </ActionForm>
          </div>
        </section>
      )}

      <section aria-labelledby="event-h" className="space-y-5">
        <FilterForm
          action={base}
          keep={{ view: compare ? view : undefined }}
          selects={[{ name: "event", label: "Event", value: selected.id, options: upcoming.map((e) => ({ value: e.id, label: `${shortWhen(e.startsAt, tz)} ${eventName(e)}` })) }]}
          className="max-w-sm *:w-full"
        />
        <div className="space-y-1.5">
          <h2 id="event-h" className="font-display text-2xl leading-tight font-medium">
            {format(start, "EEEE, MMMM d")}
          </h2>
          <p className="text-sm">
            {eventLine(selected)}
            <span className="block text-muted">{[timeRange(selected.startsAt, selected.endsAt, tz), selected.venue].filter(Boolean).join(" · ")}</span>
          </p>
          <Counts c={counts} />
        </div>
        {plan && <RequestReview key={selected.id} teamId={teamId} matchId={selected.id} startsAt={selected.startsAt.toISOString()} eventLabel={`${shortWhen(selected.startsAt, tz)} ${eventName(selected)}`} plan={plan} />}
        <div className={cn("gap-x-12", columns.length > 1 ? "lg:grid lg:grid-cols-2" : "lg:max-w-xl")}>
          {columns.map((column) => (
          <div key={column[0].answer ?? "none"}>
          {column.map((g) => (
            <div key={g.answer ?? "none"} className="pb-5">
              <h3 className="flex items-center gap-1.5 border-b border-line pb-2 text-xs font-medium text-muted">
                <AnswerMark answer={g.answer} />
                {answerLabel(g.answer)}
              </h3>
              <ul className="divide-y divide-line">
                {g.people.map(({ person: p, a, asked }) => {
                  const lc = lastContact(p.id);
                  const open = !a || a.response === "maybe";
                  return (
                    <li key={p.id} className="flex break-inside-avoid flex-wrap items-center justify-end gap-x-3 py-2 text-sm">
                      <div className="min-w-[min(4.5rem,100%)] flex-1">
                        <div className="font-medium">{p.name}</div>
                        {(a?.note || open) && (
                          <div className="text-xs text-muted">
                            {[a?.note && `“${a.note}”`, open && (lc ? `Asked ${format(inTz(lc.createdAt, tz), "MMM d")}` : asked ? "Asked" : !a && "Not asked yet")].filter(Boolean).join(" · ")}
                          </div>
                        )}
                      </div>
                      {open &&
                        (channelsFor(p).length ? (
                          <SingleRequest
                            teamId={teamId}
                            matchId={selected.id}
                            startsAt={selected.startsAt.toISOString()}
                            eventLabel={`${shortWhen(selected.startsAt, tz)} ${eventName(selected)}`}
                            person={{ id: p.id, name: p.name }}
                            label={a ? "Follow up" : asked ? "Remind" : "Ask"}
                          />
                        ) : (
                          <Link href={`/teams/${teamId}/roster?player=${p.id}&tab=contact`} className="text-xs whitespace-nowrap text-no underline underline-offset-4">
                            {optedOutOf(p) ? "Opted out, contact them" : "Add email"}
                            <span className="sr-only"> for {p.name}</span>
                          </Link>
                        ))}
                      <AnswerCell teamId={teamId} matchId={selected.id} personId={p.id} answer={a?.response ?? null} asked={asked} label={`${p.name}, ${shortWhen(selected.startsAt, tz)}`} />
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
          </div>
          ))}
        </div>
      </section>

      {!compare && (
        <Link href={qs({ view: "matrix" })} scroll={false} className="btn md:hidden">
          Compare events
        </Link>
      )}

      <section aria-labelledby="matrix" className={cn(!compare && "max-md:hidden")}>
        <a href="#after-table" className="skip-link">
          Skip the table
        </a>
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3">
          <h2 id="matrix" className="h2">Everyone</h2>
          <Tabs
            label="Availability views"
            items={[
              { href: qs({ view: "matrix" }), label: "By event", active: view === "matrix" },
              { href: qs({ view: "players" }), label: "By player", active: view === "players" },
              { href: qs({ view: "past" }), label: "Past attendance", active: view === "past" },
            ]}
          />
        </div>
        <ScrollableTable key={view} reveal={view === "matrix" ? selected.id : undefined}>
          {view === "matrix" && (
            <table className="w-full text-sm">
              <thead className="table-head">
                <tr>
                  <th scope="col" className="sticky-col py-2.5 pr-4">Player</th>
                  {matrixEvents.map((e) => (
                    <th key={e.id} scope="col" data-col={e.id} className={cn("px-2 py-2.5 font-normal whitespace-nowrap", e.id === selected.id && "rounded-t-lg bg-subtle")}>
                      <Link href={qs({ event: e.id })} scroll={false} aria-current={e.id === selected.id ? "true" : undefined} className="block hover:underline">
                        <span className="block font-semibold text-foreground">{format(inTz(e.startsAt, tz), "EEE, MMM d")}</span>
                        <span className="block text-muted">{eventName(e)}</span>
                      </Link>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {roster.map(({ person: p }) => (
                  <tr key={p.id}>
                    <th scope="row" className="sticky-col max-w-40 py-2 pr-4 text-left font-normal sm:max-w-none sm:whitespace-nowrap">
                      {p.name}
                    </th>
                    {matrixEvents.map((e) => {
                      const a = answerRow(e.id, p.id);
                      return (
                        <td key={e.id} className={cn("px-1 py-1", e.id === selected.id && "bg-subtle")}>
                          <AnswerCell
                            teamId={teamId}
                            matchId={e.id}
                            personId={p.id}
                            answer={a?.response ?? null}
                            asked={!!askRow(e.id, p.id)}
                            label={`${p.name}, ${shortWhen(e.startsAt, tz)}`}
                          />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {view === "players" && (
            <table className="w-full text-sm">
              <caption className="pb-2 text-left text-xs text-muted">{next.length === 1 ? "The next event" : `The next ${next.length} events`}</caption>
              <thead className="table-head">
                <tr>
                  <th scope="col" className="sticky-col py-2.5 pr-4">Player</th>
                  {(["yes", "maybe", "no", null] as const).map((a) => (
                    <th key={a ?? "none"} scope="col" className="px-3 py-2.5 whitespace-nowrap">
                      {answerLabel(a)}
                    </th>
                  ))}
                  <th scope="col" className="px-3 py-2.5">Answered</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {roster.map(({ person: p }) => {
                  const c = { yes: 0, maybe: 0, no: 0, none: 0 };
                  for (const e of next) c[answerRow(e.id, p.id)?.response ?? "none"]++;
                  return (
                    <tr key={p.id}>
                      <th scope="row" className="sticky-col max-w-40 py-2 pr-4 text-left font-normal sm:max-w-none sm:whitespace-nowrap">{p.name}</th>
                      <td className="px-3 py-2">{c.yes}</td>
                      <td className="px-3 py-2">{c.maybe}</td>
                      <td className="px-3 py-2">{c.no}</td>
                      <td className="px-3 py-2 text-muted">{c.none}</td>
                      <td className="px-3 py-2">{pct((next.length - c.none) / next.length)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {view === "past" &&
            (past.length ? (
              <table className="w-full text-sm">
                <thead className="table-head">
                  <tr>
                    <th scope="col" className="sticky-col py-2.5 pr-4">Player</th>
                    {past.map((e) => (
                      <th key={e.id} scope="col" className="px-3 py-2.5 text-center whitespace-nowrap">
                        <div className="font-semibold text-foreground">{format(inTz(e.startsAt, tz), "MMM d")}</div>
                        <div className="font-normal">{eventName(e)}</div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {roster.map(({ person: p }) => (
                    <tr key={p.id}>
                      <th scope="row" className="sticky-col max-w-40 py-2 pr-4 text-left font-normal sm:max-w-none sm:whitespace-nowrap">{p.name}</th>
                      {past.map((e) => (
                        <td key={e.id} className="px-3 py-2 text-center">
                          <AnswerDot answer={answerRow(e.id, p.id)?.response ?? null} asked={!!askRow(e.id, p.id)} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="pb-4 text-sm text-muted">No past events yet</p>
            ))}
        </ScrollableTable>
        <p id="after-table" tabIndex={-1} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line pt-3 text-xs text-muted">
          {(["yes", "maybe", "no", null] as const).map((k) => (
            <span key={k ?? "none"} className="inline-flex items-center gap-1.5">
              <AnswerMark answer={k} /> {answerLabel(k)}
            </span>
          ))}
          {view === "matrix" && <span>Pick any cell to change an answer</span>}
        </p>
      </section>
      <AnswerUndo teamId={teamId} />
    </div>
  );
}
