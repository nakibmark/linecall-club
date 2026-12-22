import { getDb } from "@/db";
import { subscriptions } from "@/lib/calendar/subscriptions";
import { CalendarSubscribe } from "@/components/calendar-subscribe";
import { io } from "next/cache";
import Link from "next/link";
import { notFound } from "next/navigation";
import { addMonths, endOfMonth, endOfWeek, format, isSameMonth, startOfMonth, startOfWeek, addDays } from "date-fns";
import { TZDate } from "@date-fns/tz";
import { CalendarDays, ChevronLeft, ChevronRight, List } from "lucide-react";
import type { EventKind, Match } from "@/db/schema";
import { getEventData, getEvents, getRoster, getTeam } from "@/lib/team-data";
import { inTz, scheduleWindowWarning, toLocalInput } from "@/lib/time";
import { eventName, formatPrice, KIND_LABEL } from "@/lib/events";
import { STAGE_LABEL } from "@/lib/championship-rules";
import { countAnswers } from "@/lib/dashboard";
import { getFormat, totalSlots } from "@/lib/usta";
import { ActionForm, SubmitButton } from "@/components/forms";
import { EmptyState, PageHeader, Tabs, cn } from "@/components/kit";
import { EventFields } from "@/components/event-fields";
import { FilterForm } from "@/components/filter-form";
import { addScheduleAction, createEventAction, deleteMatchAction, remindAction, updateMatchAction } from "@/app/actions";
import { captainOrRedirect } from "@/lib/auth";

// Hold the current tab until this one is ready; see "No flash of skeleton" in docs/design.md.
export const instant = false;

const FILTERS: { key: "all" | EventKind; label: string }[] = [
  { key: "all", label: "All events" },
  { key: "match", label: "Matches" },
  { key: "practice", label: "Practices" },
  { key: "clinic", label: "Clinics" },
  { key: "social", label: "Social & other" },
];

export default async function SchedulePage({ params, searchParams }: PageProps<"/teams/[teamId]/schedule">) {
  await io();
  const { teamId } = await params;
  // Each page checks access itself: with Partial Prerendering the layout and
  // the page render in parallel, so the layout's check alone doesn't stop the
  // page's data from streaming.
  const captain = await captainOrRedirect(teamId);
  const sp = await searchParams;
  const now = new Date();
  const [t, members, events, links] = await Promise.all([
    getTeam(teamId), getRoster(teamId), getEvents(teamId),
    subscriptions(await getDb(), { captainId: captain.id, teamId }),
  ]);
  if (!t) notFound();
  const tz = t.timezone;
  const fmt = getFormat(t.formatKey);
  const rosterIds = members.filter((m) => m.membership.active).map((m) => m.person.id);
  const kind = (FILTERS.find((f) => f.key === sp.kind)?.key ?? "all") as "all" | EventKind;
  const view = sp.view === "calendar" ? "calendar" : "list";
  const when = sp.when === "past" || sp.when === "all" ? sp.when : "upcoming";
  const location = typeof sp.location === "string" ? sp.location : "";
  const addKind = (["match", "practice", "clinic", "social"] as const).find((k) => k === sp.add);

  const locations = [...new Set(events.map((e) => e.venue).filter((v): v is string => !!v))].sort();
  const filtered = events.filter(
    (e) =>
      (kind === "all" || e.kind === kind) &&
      (!location || e.venue === location) &&
      (when === "all" || (when === "upcoming" ? e.startsAt > now || (e.endsAt && e.endsAt > now) : e.startsAt <= now)),
  );
  if (when === "past") filtered.reverse();
  // The calendar shows names and times only, so it doesn't need the answers.
  const data = await getEventData(view === "calendar" ? [] : filtered.map((e) => e.id));
  const answers = Map.groupBy(data.answers, (a) => a.matchId);
  const asked = new Set(data.asks.map((a) => a.matchId));
  const lineups = new Map(data.lineups.map((l) => [l.matchId, l]));
  const filled = Map.groupBy(data.slots, (s) => s.lineupId);
  const base = `/teams/${teamId}/schedule`;
  const href = (o: Record<string, string | undefined>) => {
    const u = new URLSearchParams();
    const merged: Record<string, string | undefined> = { kind: kind === "all" ? undefined : kind, view: view === "list" ? undefined : view, when: when === "upcoming" ? undefined : when, location: location || undefined, ...o };
    for (const [k, v] of Object.entries(merged)) if (v) u.set(k, v);
    const s = u.toString();
    return s ? `${base}?${s}` : base;
  };
  const editing = typeof sp.edit === "string" ? sp.edit : undefined;

  return (
    <div className="space-y-8">
      <PageHeader
        title="Schedule"
        actions={links && <CalendarSubscribe key={teamId} teamId={teamId} initial={links} />}
      />

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5">
        <Tabs
          label="Event type"
          items={FILTERS.filter((f) => f.key === "all" || f.key === kind || events.some((e) => e.kind === f.key)).map((f) => ({
            href: href({ kind: f.key === "all" ? undefined : f.key }),
            label: (
              <>
                {f.label} <span className="text-muted">{f.key === "all" ? events.length : events.filter((e) => e.kind === f.key).length}</span>
              </>
            ),
            active: kind === f.key,
          }))}
        />
        <div className="flex w-full flex-wrap items-center justify-between gap-2 lg:ml-auto lg:w-auto lg:justify-end">
          <Tabs
            label="View"
            items={[
              { href: href({ view: undefined }), label: <span className="flex items-center gap-1.5"><List aria-hidden className="h-4 w-4" />List</span>, active: view === "list" },
              { href: href({ view: "calendar" }), label: <span className="flex items-center gap-1.5"><CalendarDays aria-hidden className="h-4 w-4" />Calendar</span>, active: view === "calendar" },
            ]}
          />
          <FilterForm
            action={base}
            keep={{ kind: kind === "all" ? undefined : kind, view: view === "list" ? undefined : view }}
            selects={[
              { name: "location", label: "Location", value: location, options: [{ value: "", label: "All locations" }, ...locations.map((l) => ({ value: l, label: l }))] },
              { name: "when", label: "Status", value: when, options: [{ value: "upcoming", label: "Upcoming" }, { value: "past", label: "Past" }, { value: "all", label: "All" }] },
            ]}
            className="flex min-w-0 flex-wrap items-center gap-2"
          />
        </div>
      </div>

      {addKind && (
        <section id="add-event" className="group-box scroll-mt-24 space-y-4 py-5" aria-labelledby="add-title">
          <div className="flex items-center justify-between">
            <h2 id="add-title" className="h2">Add an event</h2>
            <Link href={href({})} className="text-sm text-muted hover:underline">Close</Link>
          </div>
          <ActionForm action={createEventAction} className="space-y-4" resetOnSuccess>
            <input type="hidden" name="teamId" value={teamId} />
            <EventFields idPrefix="new" d={{ kind: addKind, venue: addKind === "match" ? null : t.homeVenue }} />
            <SubmitButton>Add event</SubmitButton>
          </ActionForm>
          <details className="rounded-lg border border-line p-3">
            <summary className="cursor-pointer text-sm font-medium">Paste a whole schedule instead</summary>
            <ActionForm action={addScheduleAction} className="mt-3 space-y-3" resetOnSuccess>
              <input type="hidden" name="teamId" value={teamId} />
              <p className="muted">One match per line, using &quot;vs&quot; for home and &quot;at&quot; or &quot;@ venue&quot; for away</p>
              <textarea name="schedule" rows={6} className="input font-mono text-xs pointer-coarse:text-base" placeholder={"1/8 7:30pm vs Glastonbury @ home\nSat 1/16 3pm at Wethersfield (Wethersfield Tennis Club)"} required aria-label="Schedule to paste" />
              <SubmitButton>Add matches</SubmitButton>
            </ActionForm>
          </details>
        </section>
      )}

      {view === "calendar" ? (
        <Calendar events={filtered.length || when !== "upcoming" ? filtered : events} tz={tz} month={typeof sp.month === "string" ? sp.month : undefined} teamId={teamId} href={href} />
      ) : filtered.length ? (
        <ul className="border-t border-line">
          {filtered.map((e) => {
            const lineup = lineups.get(e.id);
            return (
              <EventRow key={e.id} e={e} teamId={teamId} tz={tz} c={countAnswers(rosterIds, answers.get(e.id) ?? [])} rosterSize={rosterIds.length} needed={totalSlots(fmt)} lineup={lineup} filled={(lineup && filled.get(lineup.id)?.length) ?? 0} now={now} asked={asked.has(e.id)} hasAnswers={answers.has(e.id)} editing={editing === e.id} editHref={href({ edit: e.id }) + `#e-${e.id}`} closeHref={href({}) + `#e-${e.id}`} />
            );
          })}
        </ul>
      ) : (
        <EmptyState title="No events match these filters" action={<Link href={href({ add: kind === "all" ? "match" : kind }) + "#add-event"} className="btn-primary">Add an event</Link>}>
          {events.length ? "Try another type, location, or time range" : "Add your league matches, practices, and clinics to get started"}
        </EmptyState>
      )}
    </div>
  );
}

function EventRow({
  e,
  teamId,
  tz,
  c,
  rosterSize,
  needed,
  lineup,
  filled,
  now,
  asked,
  hasAnswers,
  editing,
  editHref,
  closeHref,
}: {
  e: Match;
  teamId: string;
  tz: string;
  c: { yes: number; maybe: number; no: number; none: number };
  rosterSize: number;
  needed: number;
  lineup?: { id: string; publishedAt: Date | null };
  /** Lineup spots with a player in them. */
  filled: number;
  now: Date;
  asked: boolean;
  hasAnswers: boolean;
  editing: boolean;
  editHref: string;
  closeHref: string;
}) {
  const start = inTz(e.startsAt, tz);
  const warn = e.kind === "match" ? scheduleWindowWarning(e.startsAt, tz) : null;
  const hasHistory = hasAnswers || !!lineup?.publishedAt || filled > 0;
  const price = formatPrice(e.priceCents);
  const past = e.startsAt <= now;
  const full = e.capacity != null && c.yes >= e.capacity;
  const where = [
    e.kind === "match" ? (e.homeAway === "home" ? "Home" : "Away") : null,
    e.venue ?? (e.kind === "match" && e.homeAway === "home" ? null : "Location TBD"),
    e.leader ? `led by ${e.leader}` : null,
    price ? (price === "Free" ? "Free" : `${price} per player`) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const timeRange = `${format(start, "h:mm a")}${e.endsAt ? `–${format(inTz(e.endsAt, tz), "h:mm a")}` : ""}`;
  const lineupText =
    e.kind !== "match" ? null : lineup?.publishedAt ? "Lineup set" : filled ? `Lineup ${filled} of ${needed}` : !past ? "No lineup yet" : null;
  const answerDetail = [c.none ? `${c.none} no answer` : null, c.no ? `${c.no} out` : null].filter(Boolean).join(", ");
  return (
    <li id={`e-${e.id}`} className={cn("scroll-mt-24 border-b border-line", e.status === "cancelled" && "text-muted")}>
      <div className="flex items-start gap-4 py-4 md:grid md:grid-cols-[3.5rem_minmax(0,1fr)_11rem_7.5rem_auto] md:items-center md:gap-x-6">
        <div className="w-11 shrink-0 pt-0.5 text-center md:w-auto">
          <div className="text-[11px] font-medium text-muted">{format(start, "MMM")}</div>
          <div className="font-display text-2xl leading-none font-medium">{format(start, "d")}</div>
          <div className="mt-0.5 text-[11px] text-muted">{format(start, "EEE")}</div>
        </div>
        <div className="min-w-0 flex-1 md:contents">
          <div className="min-w-0">
            <div className="flex items-baseline justify-between gap-2">
              <div className={cn("truncate font-semibold md:font-medium", e.status === "cancelled" && "line-through")}>
                {eventName(e)}
                {e.kind === "match" && e.stage !== "local" && <span className="font-normal text-muted"> · {STAGE_LABEL[e.stage]}</span>}
                {e.kind !== "match" && e.title && <span className="font-normal text-muted"> · {KIND_LABEL[e.kind]}</span>}
                {e.status !== "scheduled" && <span className={cn("ml-2 text-sm font-normal", e.status === "cancelled" ? "text-no" : "text-muted")}>{e.status === "cancelled" ? "Cancelled" : "Played"}</span>}
              </div>
              {lineupText && (
                <span className={cn("shrink-0 text-xs md:hidden", lineupText === "Lineup set" ? "font-medium text-foreground" : "text-muted")}>
                  {lineupText}
                </span>
              )}
            </div>
            <div className="mt-0.5 truncate text-sm text-muted">
              {timeRange}{where ? ` · ${where}` : ""}
            </div>
            {warn && <div className="mt-1 text-xs text-no">{warn}</div>}
          </div>
          <div className="mt-1.5 text-xs md:mt-0 md:text-sm">
            {e.capacity ? (
              <div className="flex flex-wrap items-baseline gap-x-1.5 md:block">
                <span className="font-medium md:font-normal">{Math.min(c.yes, e.capacity)} of {e.capacity} spots</span>
                <span className="text-muted md:block">
                  <span aria-hidden className="md:hidden">· </span>
                  {full ? `Full${c.yes > e.capacity ? `, ${c.yes - e.capacity} waitlisted` : ""}` : `${e.capacity - c.yes} open`}
                </span>
              </div>
            ) : asked || c.yes || c.no ? (
              <div className="flex flex-wrap items-baseline gap-x-1.5 md:block">
                <span className="font-medium md:font-normal">{c.yes} yes{e.kind !== "match" ? ` of ${rosterSize}` : ""}</span>
                {answerDetail && (
                  <span className="text-muted md:block">
                    <span aria-hidden className="md:hidden">· </span>
                    {answerDetail}
                  </span>
                )}
              </div>
            ) : (
              <span className="text-muted">Not asked yet</span>
            )}
          </div>
          <div className={cn("hidden text-sm md:block", lineupText === "Lineup set" ? "" : "text-muted")}>{lineupText}</div>
          <div className="mt-3 flex flex-wrap items-center gap-2 md:mt-0 md:justify-end">
            {e.kind === "match" ? (
              <Link href={`/teams/${teamId}/lineup/${e.id}`} className="btn btn-sm">{lineup?.publishedAt ? "Lineup" : "Build lineup"}</Link>
            ) : (
              <Link href={`/teams/${teamId}/availability?event=${e.id}`} className="btn btn-sm">RSVPs</Link>
            )}
            {!past && asked && e.status === "scheduled" && c.none > 0 && (
              <ActionForm action={remindAction}>
                <input type="hidden" name="teamId" value={teamId} />
                <input type="hidden" name="matchId" value={e.id} />
                <SubmitButton className="btn btn-sm">Remind</SubmitButton>
              </ActionForm>
            )}
            <Link href={editing ? closeHref : editHref} className="ml-auto px-1 text-sm text-muted underline-offset-4 hover:text-foreground hover:underline md:ml-1" aria-expanded={editing}>
              {editing ? "Close" : "Edit"}
            </Link>
          </div>
        </div>
      </div>
      {editing && (
        <div className="group-box mb-4 py-4">
          <ActionForm action={updateMatchAction} className="space-y-3">
            <input type="hidden" name="teamId" value={teamId} />
            <input type="hidden" name="matchId" value={e.id} />
            <EventFields
              idPrefix={e.id}
              d={{
                kind: e.kind,
                stage: e.stage,
                title: e.title,
                opponent: e.opponent,
                homeAway: e.homeAway,
                venue: e.venue,
                startsAt: toLocalInput(e.startsAt, tz),
                endsAt: e.endsAt ? toLocalInput(e.endsAt, tz) : undefined,
                price: e.priceCents != null ? String(e.priceCents / 100) : "",
                priceNote: e.priceNote,
                capacity: e.capacity,
                leader: e.leader,
                notes: e.notes,
              }}
            />
            <div className="max-w-xs">
              <label className="label" htmlFor={`${e.id}-status`}>Status</label>
              <select id={`${e.id}-status`} name="status" defaultValue={e.status} className="input">
                <option value="scheduled">Scheduled</option>
                <option value="played">Played</option>
                <option value="cancelled">Cancelled</option>
              </select>
            </div>
            <p className="muted">Changing the time or location, or cancelling an upcoming event, notifies affected players</p>
            <SubmitButton>Save changes</SubmitButton>
          </ActionForm>
          {hasHistory ? (
            <p className="muted mt-3 text-xs">
              {e.status === "cancelled"
                ? "Stays cancelled to keep its answers, lineup, or results history"
                : "Can\u2019t delete once an event has answers, a lineup, or results (set Status to Cancelled instead)"}
            </p>
          ) : (
            <ActionForm action={deleteMatchAction} className="mt-3">
              <input type="hidden" name="teamId" value={teamId} />
              <input type="hidden" name="matchId" value={e.id} />
              <SubmitButton className="text-sm text-no hover:underline">Delete event</SubmitButton>
            </ActionForm>
          )}
        </div>
      )}
    </li>
  );
}

function Calendar({
  events,
  tz,
  month,
  teamId,
  href,
}: {
  events: Match[];
  tz: string;
  month?: string;
  teamId: string;
  href: (o: Record<string, string | undefined>) => string;
}) {
  const m = month?.match(/^(\d{4})-(\d{2})$/);
  const first = m ? new TZDate(+m[1], +m[2] - 1, 1, tz) : startOfMonth(inTz(new Date(), tz));
  const gridStart = startOfWeek(startOfMonth(first));
  const gridEnd = endOfWeek(endOfMonth(first));
  const days: Date[] = [];
  for (let d = gridStart; d <= gridEnd; d = addDays(d, 1)) days.push(d);
  const key = (d: Date) => format(d, "yyyy-MM-dd");
  const byDay = new Map<string, Match[]>();
  for (const e of events) {
    const k = key(inTz(e.startsAt, tz));
    byDay.set(k, [...(byDay.get(k) ?? []), e]);
  }
  return (
    <section aria-label={`Calendar for ${format(first, "MMMM yyyy")}`}>
      <div className="mb-3 flex items-center justify-between">
        <Link className="btn" href={href({ view: "calendar", month: format(addMonths(first, -1), "yyyy-MM") })} aria-label="Previous month">
          <ChevronLeft aria-hidden className="h-4 w-4" />
        </Link>
        <h2 className="h2">{format(first, "MMMM yyyy")}</h2>
        <Link className="btn" href={href({ view: "calendar", month: format(addMonths(first, 1), "yyyy-MM") })} aria-label="Next month">
          <ChevronRight aria-hidden className="h-4 w-4" />
        </Link>
      </div>
      <div className="grid grid-cols-7 gap-px overflow-hidden rounded-lg border border-line bg-line text-sm">
        {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
          <div key={d} className="bg-card px-2 py-1.5 text-xs font-medium text-muted">{d}</div>
        ))}
        {days.map((d) => (
          <div key={key(d)} className={cn("min-h-24 bg-card p-1.5", !isSameMonth(d, first) && "text-muted/60")}>
            <div className="text-xs">{format(d, "d")}</div>
            <ul className="mt-1 space-y-1">
              {(byDay.get(key(d)) ?? []).map((e) => (
                <li key={e.id}>
                  <Link
                    href={e.kind === "match" ? `/teams/${teamId}/lineup/${e.id}` : `/teams/${teamId}/availability?event=${e.id}`}
                    className={cn(
                      "block truncate rounded px-1.5 py-0.5 text-xs font-medium",
                      e.kind === "match" ? "bg-foreground text-background" : "bg-subtle text-foreground",
                      e.status === "cancelled" && "line-through",
                    )}
                  >
                    {format(inTz(e.startsAt, tz), "h:mma").toLowerCase()} {eventName(e)}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
