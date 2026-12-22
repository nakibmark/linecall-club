import { io } from "next/cache";
import Link from "next/link";
import { notFound } from "next/navigation";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { format } from "date-fns";
import { Send } from "lucide-react";
import { getDb } from "@/db";
import { delivery, type Response } from "@/db/schema";
import { getEventData, getEvents, getRoster, getTeam } from "@/lib/team-data";
import { settingsOf } from "@/lib/availability";
import { channelsFor } from "@/lib/messaging/channels";
import { inTz, shortWhen } from "@/lib/time";
import { eventName } from "@/lib/events";
import { ActionForm, SubmitButton } from "@/components/forms";
import { AnswerBadge, AnswerDot, AnswerMark, EmptyState, PageHeader, Tabs, pct } from "@/components/kit";
import { Counts } from "@/components/ui";
import { AnswerCell } from "@/components/answer-cell";
import { FilterForm } from "@/components/filter-form";
import { askNowAction, remindAction } from "@/app/actions";
import { captainOrRedirect } from "@/lib/auth";

// Hold the current tab until this one is ready; see "No flash of skeleton" in docs/design.md.
export const instant = false;

export default async function AvailabilityPage({ params, searchParams }: PageProps<"/teams/[teamId]/availability">) {
  await io();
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
  const s = settingsOf(t);
  const roster = members.filter((m) => m.membership.active);
  const upcoming = events.filter((e) => e.startsAt > now && e.status === "scheduled");
  const past = events.filter((e) => e.startsAt <= now && e.status !== "cancelled").slice(-6);
  const selected = upcoming.find((e) => e.id === sp.event) ?? upcoming[0];
  const view = sp.view === "players" || sp.view === "past" ? sp.view : "matrix";
  const matrixEvents = upcoming.slice(0, 6);
  const db = await getDb();
  const [data, log] = await Promise.all([
    getEventData([...new Set([...matrixEvents, ...past, ...(selected ? [selected] : [])].map((e) => e.id))]),
    // Messages that asked about the selected event (asks, reminders, RSVP pushes).
    selected
      ? db
          .select({ personId: delivery.personId, channel: delivery.channel, kind: delivery.kind, createdAt: delivery.createdAt })
          .from(delivery)
          .where(and(eq(delivery.teamId, teamId), inArray(delivery.kind, ["ask", "reminder", "broadcast"]), sql`${delivery.context} -> 'matchIds' @> ${JSON.stringify([selected.id])}::jsonb`))
          .orderBy(desc(delivery.createdAt))
      : [],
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
    const merged = { event: selected?.id, view, ...o };
    for (const [k, v] of Object.entries(merged)) if (v && !(k === "view" && v === "matrix")) u.set(k, v);
    return `${base}?${u}`;
  };

  if (!roster.length || !upcoming.length) {
    return (
      <div className="space-y-6">
        <PageHeader title="Availability & RSVPs" description="Track team attendance, collect responses, record answers you get in person, and send follow-ups." />
        <EmptyState
          title={!roster.length ? "Add your roster first" : "Nothing on the schedule"}
          action={<Link className="btn-primary" href={!roster.length ? `/teams/${teamId}/roster?add=1` : `/teams/${teamId}/schedule?add=match#add-event`}>{!roster.length ? "Add players" : "Add an event"}</Link>}
        >
          Once you have players and upcoming events, availability requests and answers show up here.
        </EmptyState>
      </div>
    );
  }

  const counts = { yes: 0, maybe: 0, no: 0, none: 0 };
  for (const r of roster) counts[answerRow(selected.id, r.person.id)?.response ?? "none"]++;
  const needAction = roster
    .map((r) => ({ ...r, a: answerRow(selected.id, r.person.id), ask: askRow(selected.id, r.person.id) }))
    .filter((r) => !r.a || r.a.response === "maybe")
    .sort((x, y) => Number(!!x.a) - Number(!!y.a) || x.person.name.localeCompare(y.person.name));
  // Players with no usable address can't be reminded; the list links to their contact details instead.
  const reachable = needAction.filter((r) => channelsFor(r.person).length > 0);

  const lastContact = (personId: string) => log.find((l) => l.personId === personId); // newest first
  const lastBroadcastAt = log[0]?.createdAt;
  const lastBroadcastCount = lastBroadcastAt ? log.filter((l) => Math.abs(l.createdAt.getTime() - lastBroadcastAt.getTime()) < 5 * 60_000).length : 0;
  const askedIds = new Set(data.asks.filter((a) => a.matchId === selected.id).map((a) => a.personId));
  const askedAnswered = roster.filter((r) => askedIds.has(r.person.id) && answerRow(selected.id, r.person.id)).length;
  const responseRate = askedIds.size ? askedAnswered / askedIds.size : null;

  return (
    <div className="space-y-12">
      <PageHeader
        title="Availability & RSVPs"
        description={`Ask the team, see who can play, and record answers you got in person. Requests cover the next ${s.askDaysAhead} days, and reminders only go to people who haven't answered.`}
        actions={
          <>
            <ActionForm action={askNowAction} className="contents">
              <input type="hidden" name="teamId" value={teamId} />
              <SubmitButton name="scope" value="">
                <Send aria-hidden className="h-4 w-4" /> Ask the team
              </SubmitButton>
            </ActionForm>
            <ActionForm action={askNowAction} className="contents">
              <input type="hidden" name="teamId" value={teamId} />
              <SubmitButton className="btn" name="scope" value="season">
                Ask whole season
              </SubmitButton>
            </ActionForm>
          </>
        }
      />

      <section aria-labelledby="need-action" className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="need-action" className="h2">
              Waiting on {needAction.length} for {format(inTz(selected.startsAt, tz), "EEE, MMM d")} {eventName(selected)}
            </h2>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
              <Counts c={counts} />
              <span>
                {lastBroadcastAt
                  ? `Last asked ${format(inTz(lastBroadcastAt, tz), "MMM d, h:mm a")} (${lastBroadcastCount} player${lastBroadcastCount === 1 ? "" : "s"}${askedIds.size ? `, ${pct(responseRate)} answered` : ""})`
                  : "Not asked yet"}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <FilterForm
              action={base}
              keep={{ view: view === "matrix" ? undefined : view }}
              selects={[{ name: "event", label: "Event", value: selected.id, options: upcoming.map((e) => ({ value: e.id, label: `${shortWhen(e.startsAt, tz)} ${eventName(e)}` })) }]}
              className="flex min-w-0 items-center gap-2"
            />
            {reachable.length > 0 && (
              <ActionForm action={remindAction}>
                <input type="hidden" name="teamId" value={teamId} />
                <input type="hidden" name="matchId" value={selected.id} />
                <input type="hidden" name="includeMaybe" value="1" />
                <SubmitButton>Remind all {reachable.length}</SubmitButton>
              </ActionForm>
            )}
          </div>
        </div>
        {needAction.length ? (
          <ul className="group-box divide-y divide-line">
            {needAction.map(({ person: p, a }) => {
              const lc = lastContact(p.id);
              const via = channelsFor(p)[0];
              return (
                <li key={p.id} className="flex flex-wrap items-center gap-x-6 gap-y-1 py-2.5 text-sm">
                  <span className="min-w-40 flex-1 text-[0.95rem]">{p.name}</span>
                  <span className="w-44">
                    <AnswerBadge answer={a?.response ?? null} />
                    {a?.note && <span className="ml-1 text-xs text-muted">“{a.note}”</span>}
                  </span>
                  <span className="w-40 text-muted">{lc ? `Asked ${format(inTz(lc.createdAt, tz), "MMM d")} by ${lc.channel === "sms" ? "text" : "email"}` : "Not contacted"}</span>
                  {via ? (
                    <ActionForm action={remindAction}>
                      <input type="hidden" name="teamId" value={teamId} />
                      <input type="hidden" name="matchId" value={selected.id} />
                      <input type="hidden" name="personId" value={p.id} />
                      <SubmitButton className="btn btn-sm bg-card">{a ? "Follow up" : `Remind by ${via === "sms" ? "text" : "email"}`}</SubmitButton>
                    </ActionForm>
                  ) : (
                    <Link href={`/teams/${teamId}/roster?player=${p.id}&tab=contact`} className="text-sm text-no underline underline-offset-4">
                      Add an email address
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="muted">Everyone has given a firm answer for this event.</p>
        )}
      </section>

      <section aria-labelledby="matrix">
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
        <div className="overflow-x-auto">
          {view === "matrix" && (
            <table className="w-full text-sm">
              <thead className="table-head">
                <tr>
                  <th scope="col" className="sticky left-0 bg-card py-2 pr-4">Player</th>
                  {matrixEvents.map((e) => (
                    <th key={e.id} scope="col" className="px-3 py-2 font-normal whitespace-nowrap">
                      <div className="font-semibold text-foreground">{format(inTz(e.startsAt, tz), "EEE, MMM d")}</div>
                      <div className="font-normal">{eventName(e)}</div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {roster.map(({ person: p }) => (
                  <tr key={p.id}>
                    <th scope="row" className="sticky left-0 bg-card py-2 pr-4 text-left font-normal whitespace-nowrap">
                      {p.name}
                    </th>
                    {matrixEvents.map((e) => {
                      const a = answerRow(e.id, p.id);
                      return (
                        <td key={e.id} className="px-1.5 py-1">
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
              <thead className="table-head">
                <tr>
                  <th scope="col" className="py-2 pr-4">Player</th>
                  <th scope="col" className="px-3 py-2">Available</th>
                  <th scope="col" className="px-3 py-2">Maybe</th>
                  <th scope="col" className="px-3 py-2">Unavailable</th>
                  <th scope="col" className="px-3 py-2">Unanswered</th>
                  <th scope="col" className="px-3 py-2">Answered</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {roster.map(({ person: p }) => {
                  const c = { yes: 0, maybe: 0, no: 0, none: 0 };
                  for (const e of matrixEvents) c[(answerRow(e.id, p.id)?.response ?? "none") as Response | "none"]++;
                  return (
                    <tr key={p.id}>
                      <th scope="row" className="py-2 pr-4 text-left font-normal">{p.name}</th>
                      <td className="px-3 py-2">{c.yes}</td>
                      <td className="px-3 py-2">{c.maybe}</td>
                      <td className="px-3 py-2">{c.no}</td>
                      <td className="px-3 py-2 text-muted">{c.none}</td>
                      <td className="px-3 py-2">{pct(matrixEvents.length ? (matrixEvents.length - c.none) / matrixEvents.length : null)}</td>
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
                    <th scope="col" className="py-2 pr-4">Player</th>
                    {past.map((e) => (
                      <th key={e.id} scope="col" className="px-3 py-2 text-center whitespace-nowrap">
                        <div className="font-semibold text-foreground">{format(inTz(e.startsAt, tz), "MMM d")}</div>
                        <div className="font-normal">{eventName(e)}</div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {roster.map(({ person: p }) => (
                    <tr key={p.id}>
                      <th scope="row" className="py-2 pr-4 text-left font-normal">{p.name}</th>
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
              <p className="pb-4 text-sm text-muted">No past events yet.</p>
            ))}
        </div>
        <p className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line pt-3 text-xs text-muted">
          {(["yes", "maybe", "no", null] as const).map((k) => (
            <span key={k ?? "none"} className="inline-flex items-center gap-1.5">
              <AnswerMark answer={k} /> {k === "yes" ? "Yes" : k === "maybe" ? "Maybe" : k === "no" ? "No" : "No answer"}
            </span>
          ))}
          <span>Change a cell to record an answer someone gave you in person.</span>
        </p>
      </section>
    </div>
  );
}
