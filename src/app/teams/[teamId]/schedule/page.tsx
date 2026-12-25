import { getDb } from "@/db";
import { subscriptions } from "@/lib/calendar/subscriptions";
import { CalendarSubscribe } from "@/components/calendar-subscribe";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { addMonths, endOfMonth, endOfWeek, format, isSameMonth, startOfMonth, startOfWeek, addDays } from "date-fns";
import { TZDate } from "@date-fns/tz";
import { CalendarDays, ChevronLeft, ChevronRight, List, SlidersHorizontal } from "lucide-react";
import type { EventKind, Match, ScheduleNotice } from "@/db/schema";
import { getAnswersAndAsks, getPendingScheduleNotices, getRoster, getSeason, getTeam } from "@/lib/team-data";
import { teamStats } from "@/lib/stats";
import { inTz, scheduleWindowWarning, timeRange, toLocalInput } from "@/lib/time";
import { eventName, formatPrice, KIND_LABEL } from "@/lib/events";
import { eventVersion, gaveUpScheduleNotice, MAX_SCHEDULE_NOTICE_ATTEMPTS } from "@/lib/schedule";
import { STAGE_LABEL } from "@/lib/championship-rules";
import { countAnswers, scoreAction } from "@/lib/dashboard";
import { getFormat, totalSlots } from "@/lib/usta";
import { ActionForm, SubmitButton } from "@/components/forms";
import { EmptyState, PageHeader, Segmented, Tabs, cn } from "@/components/kit";
import { FilterForm } from "@/components/filter-form";
import { Menu } from "@/components/menu";
import { addScheduleAction, deleteMatchAction, sendScheduleNoticeNowAction } from "@/app/actions";
import { captainOrRedirect } from "@/lib/auth";
import { teamPageTitle } from "@/lib/page-title";
import { openFromPrefetch } from "@/lib/tab-cache";
import { AddEventForm } from "./add-event-form";
import { EventEditForm } from "./event-edit-form";
import { ScheduleCalendar, type CalendarDay, type CalendarEvent } from "./schedule-calendar";

// Hold the current tab until this one is ready; see "No flash of skeleton" in docs/design.md.
export const instant = false;

export function generateMetadata({ params }: PageProps<"/teams/[teamId]/schedule">): Promise<Metadata> {
  return teamPageTitle(params, "Schedule");
}

const FILTERS: { key: "all" | EventKind; label: string }[] = [
  { key: "all", label: "All events" },
  { key: "match", label: "Matches" },
  { key: "practice", label: "Practices" },
  { key: "clinic", label: "Clinics" },
  { key: "social", label: "Social & other" },
];

export default async function SchedulePage({ params, searchParams }: PageProps<"/teams/[teamId]/schedule">) {
  "use cache: private";
  openFromPrefetch();
  const { teamId } = await params;
  // Each page checks access itself: with Partial Prerendering the layout and
  // the page render in parallel, so the layout's check alone doesn't stop the
  // page's data from streaming.
  const captain = await captainOrRedirect(teamId);
  const sp = await searchParams;
  const now = new Date();
  const view = sp.view === "calendar" ? "calendar" : "list";
  const db = await getDb();
  const [t, members, season, data, pendingNotices, links] = await Promise.all([
    getTeam(teamId), getRoster(teamId), getSeason(teamId),
    // The calendar shows names and times only, so it doesn't need the answers.
    view === "list" ? getAnswersAndAsks(teamId) : { answers: [], asks: [] },
    view === "list" ? getPendingScheduleNotices(teamId) : [],
    subscriptions(db, { captainId: captain.id, teamId }),
  ]);
  if (!t) notFound();
  const { events } = season;
  const tz = t.timezone;
  const fmt = getFormat(t.formatKey);
  const stats = teamStats(season, fmt);
  const rosterIds = members.filter((m) => m.membership.active).map((m) => m.person.id);
  const kind = FILTERS.find((f) => f.key === sp.kind)?.key ?? "all";
  // A calendar month includes past matches, even when there are upcoming ones.
  const defaultWhen = view === "calendar" ? "all" : "upcoming";
  const when = sp.when === "past" || sp.when === "all" || sp.when === "upcoming" ? sp.when : defaultWhen;
  const month = view === "calendar" && typeof sp.month === "string" ? sp.month : undefined;
  const keep = { view: view === "list" ? undefined : view, month, when: when === defaultWhen ? undefined : when };
  const scores = new Map(stats.perMatch.map((r) => [r.match.id, scoreAction(r, fmt, now)]));
  const location = typeof sp.location === "string" ? sp.location : "";
  const addKind = (["match", "practice", "clinic", "social"] as const).find((k) => k === sp.add);

  const editing = typeof sp.edit === "string" ? sp.edit : undefined;
  const locations = [...new Set(events.map((e) => e.venue).filter((v): v is string => !!v))].sort();
  const filtered = events.filter(
    (e) =>
      // An open edit form stays, even when saving moves its event out of these filters.
      (view === "list" && e.id === editing) ||
      ((kind === "all" || e.kind === kind) &&
        (!location || e.venue === location) &&
        (when === "all" || (when === "upcoming" ? e.startsAt > now || (e.endsAt && e.endsAt > now) : e.startsAt <= now))),
  );
  if (view === "list" && when === "past") filtered.reverse();
  const answers = Map.groupBy(data.answers, (a) => a.matchId);
  const asked = new Set(data.asks.map((a) => a.matchId));
  const lineups = new Map(season.lineups.map((l) => [l.matchId, l]));
  const notices = new Map(pendingNotices.map((n) => [n.matchId, n]));
  const filled = Map.groupBy(season.slots.filter((slot) => slot.confirmation !== "declined"), (s) => s.lineupId);
  const base = `/teams/${teamId}/schedule`;
  const href = (o: Record<string, string | undefined>) => {
    const u = new URLSearchParams();
    const merged: Record<string, string | undefined> = { kind: kind === "all" ? undefined : kind, ...keep, location: location || undefined, ...o };
    for (const [k, v] of Object.entries(merged)) if (v) u.set(k, v);
    const s = u.toString();
    return s ? `${base}?${s}` : base;
  };
  const kinds = FILTERS.filter((f) => f.key === "all" || f.key === kind || events.some((e) => e.kind === f.key));
  const locationSelect = { name: "location", label: "Location", value: location, options: [{ value: "", label: "All locations" }, ...locations.map((l) => ({ value: l, label: l }))] };
  const activeFilters = [kind !== "all", !!location].filter(Boolean).length;

  return (
    <div className="space-y-8">
      <PageHeader
        title="Schedule"
        actions={links && <CalendarSubscribe key={teamId} teamId={teamId} initial={links} />}
      />

      <div className="flex flex-wrap items-center gap-3">
        <div className="flex flex-wrap items-center gap-3 max-lg:hidden">
          <Tabs
            label="Event type"
            items={kinds.map((f) => ({
              href: href({ kind: f.key === "all" ? undefined : f.key }),
              label: (
                <>
                  {f.label} <span className="text-muted">{f.key === "all" ? events.length : events.filter((e) => e.kind === f.key).length}</span>
                </>
              ),
              active: kind === f.key,
            }))}
          />
          <FilterForm action={base} keep={{ ...keep, kind: kind === "all" ? undefined : kind }} selects={[locationSelect]} className="flex min-w-0 flex-wrap items-center gap-2" />
        </div>
        <Menu
          className="relative lg:hidden"
          triggerClassName="btn list-none max-[23rem]:px-3"
          trigger={
            <>
              <SlidersHorizontal aria-hidden className="h-4 w-4" /> <span className="max-[23rem]:sr-only">Filters</span>
              {activeFilters > 0 && (
                <span className="rounded-full bg-accent px-1.5 text-xs text-background">
                  {activeFilters}
                  <span className="sr-only"> on</span>
                </span>
              )}
            </>
          }
          panelClassName="absolute left-0 z-30 mt-1 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-line bg-card p-3 shadow-lg"
        >
          <FilterForm
            action={base}
            keep={keep}
            selects={[{ name: "kind", label: "Event type", value: kind === "all" ? "" : kind, options: kinds.map((f) => ({ value: f.key === "all" ? "" : f.key, label: f.label })) }, locationSelect]}
            className="grid gap-2 *:w-full"
          />
          {activeFilters > 0 && (
            <Link href={href({ kind: undefined, location: undefined })} className="btn btn-sm mt-3">
              Clear filters
            </Link>
          )}
        </Menu>
        <div className="max-w-full max-sm:order-last max-sm:w-full">
          <Segmented
            label="Date range"
            items={[
              { href: href({ when: view === "list" ? undefined : "upcoming" }), label: "Upcoming", active: when === "upcoming" },
              { href: href({ when: "past" }), label: "Past", active: when === "past" },
              { href: href({ when: view === "calendar" ? undefined : "all" }), label: "All", active: when === "all" },
            ]}
          />
        </div>
        <div className="ml-auto max-w-full">
          <Segmented
            label="View"
            items={[
              { href: href({ view: undefined, month: undefined }), label: <><List aria-hidden className="h-4 w-4" />List</>, active: view === "list" },
              { href: href({ view: "calendar" }), label: <><CalendarDays aria-hidden className="h-4 w-4" />Calendar</>, active: view === "calendar" },
            ]}
          />
        </div>
      </div>

      {addKind && (
        <section id="add-event" className="group-box space-y-4 py-5" aria-labelledby="add-title">
          <div className="flex items-center justify-between">
            <h2 id="add-title" className="h2">Add an event</h2>
            <Link href={href({})} className="btn btn-sm">Close</Link>
          </div>
          <AddEventForm teamId={teamId} timezone={tz} defaults={{ kind: addKind, venue: addKind === "match" ? null : t.homeVenue }} />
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
        <Calendar
          events={filtered}
          scores={scores}
          tz={tz}
          month={month}
          addKind={kind === "all" ? "match" : kind}
          venue={location || (kind === "all" || kind === "match" ? null : t.homeVenue)}
          teamId={teamId}
          href={href}
        />
      ) : filtered.length ? (
        <ul className="@container border-t border-line">
          {filtered.map((e) => {
            const lineup = lineups.get(e.id);
            const pendingNotice = e.status !== "played" && e.startsAt > now ? notices.get(e.id) : undefined;
            return (
              <EventRow key={e.id} e={e} teamId={teamId} tz={tz} c={countAnswers(rosterIds, answers.get(e.id) ?? [])} rosterSize={rosterIds.length} needed={totalSlots(fmt)} lineup={lineup} scoreLabel={scores.get(e.id)} filled={(lineup && filled.get(lineup.id)?.length) ?? 0} now={now} asked={asked.has(e.id)} hasAnswers={answers.has(e.id)} pendingNotice={pendingNotice} editing={editing === e.id} editHref={href({ edit: e.id }) + `#e-${e.id}`} closeHref={href({}) + `#e-${e.id}`} />
            );
          })}
        </ul>
      ) : (
        <EmptyState
          title={events.length ? "No events match these filters" : "No events yet"}
          action={<Link href={href({ add: kind === "all" ? "match" : kind }) + "#add-event"} className="btn-primary">Add an event</Link>}
        />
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
  scoreLabel,
  filled,
  now,
  asked,
  hasAnswers,
  pendingNotice,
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
  scoreLabel?: string | null;
  /** Lineup spots with a player in them. */
  filled: number;
  now: Date;
  asked: boolean;
  hasAnswers: boolean;
  pendingNotice?: ScheduleNotice;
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
  const lineupText =
    e.kind !== "match" ? null : lineup?.publishedAt ? (filled < needed ? `Lineup out, ${needed - filled} open` : "Lineup set") : filled ? `Lineup ${filled} of ${needed}` : !past ? "No lineup yet" : null;
  const answerDetail = [c.none ? `${c.none} no answer` : null, c.no ? `${c.no} out` : null].filter(Boolean).join(", ");
  return (
    <li id={`e-${e.id}`} className={cn("border-b border-line", e.status === "cancelled" && "text-muted")}>
      <div className="flex items-start gap-4 py-4 @min-[55rem]:grid @min-[55rem]:grid-cols-[3.5rem_minmax(0,1fr)_8.5rem_7.5rem_18rem] @min-[55rem]:items-center @min-[55rem]:gap-x-5">
        <div className="w-11 shrink-0 pt-0.5 text-center @min-[55rem]:w-auto">
          <div className="text-[11px] font-medium text-muted">{format(start, "MMM")}</div>
          <div className="font-display text-2xl leading-none font-medium">{format(start, "d")}</div>
          <div className="mt-0.5 text-[11px] text-muted">{format(start, "EEE")}</div>
        </div>
        <div className="min-w-0 flex-1 @min-[55rem]:contents">
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
              <div className={cn("min-w-0 font-semibold @min-[55rem]:font-medium", e.status === "cancelled" && "line-through")}>
                {eventName(e)}
                {e.kind === "match" && e.stage !== "local" && <span className="font-normal text-muted"> · {STAGE_LABEL[e.stage]}</span>}
                {e.kind !== "match" && e.title && <span className="font-normal text-muted"> · {KIND_LABEL[e.kind]}</span>}
                {e.status !== "scheduled" && <span className={cn("ml-2 text-sm font-normal", e.status === "cancelled" ? "text-no" : "text-muted")}>{e.status === "cancelled" ? "Cancelled" : "Played"}</span>}
              </div>
              {lineupText && (
                <span className={cn("text-xs @min-[55rem]:hidden", lineupText === "Lineup set" ? "font-medium text-foreground" : "text-muted")}>
                  {lineupText}
                </span>
              )}
            </div>
            <div className="mt-0.5 text-sm text-muted">
              <span className="text-foreground">{timeRange(e.startsAt, e.endsAt, tz)}</span>
              {where ? ` · ${where}` : ""}
            </div>
            {warn && <div className="mt-1 text-xs text-no">{warn}</div>}
          </div>
          <div className="mt-1.5 text-xs @min-[55rem]:mt-0 @min-[55rem]:text-sm">
            {e.capacity ? (
              <div className="flex flex-wrap items-baseline gap-x-1.5 @min-[55rem]:block">
                <span className="font-medium @min-[55rem]:font-normal">{Math.min(c.yes, e.capacity)} of {e.capacity} spots</span>
                <span className="text-muted @min-[55rem]:block">
                  <span aria-hidden className="@min-[55rem]:hidden">· </span>
                  {full ? `Full${c.yes > e.capacity ? `, ${c.yes - e.capacity} waitlisted` : ""}` : `${e.capacity - c.yes} open`}
                </span>
              </div>
            ) : asked || c.yes || c.no ? (
              <div className="flex flex-wrap items-baseline gap-x-1.5 @min-[55rem]:block">
                <span className="font-medium @min-[55rem]:font-normal">{c.yes} yes{e.kind !== "match" ? ` of ${rosterSize}` : ""}</span>
                {answerDetail && (
                  <span className="text-muted @min-[55rem]:block">
                    <span aria-hidden className="@min-[55rem]:hidden">· </span>
                    {answerDetail}
                  </span>
                )}
              </div>
            ) : (
              <span className="text-muted">Not asked yet</span>
            )}
          </div>
          <div className={cn("hidden text-sm @min-[55rem]:block", lineupText === "Lineup set" ? "" : "text-muted")}>{lineupText}</div>
          <div className="mt-3 flex flex-wrap items-center gap-2 @min-[55rem]:mt-0 @min-[55rem]:justify-end">
            {scoreLabel && (
              <Link href={`/teams/${teamId}/lineup/${e.id}#results`} className="btn btn-sm">
                {scoreLabel}
              </Link>
            )}
            {e.kind === "match" && (
              <Link href={`/teams/${teamId}/lineup/${e.id}${scoreLabel ? "#lineup" : ""}`} className="btn btn-sm">
                {past || lineup?.publishedAt || filled ? "Lineup" : "Build lineup"}
              </Link>
            )}
            {!past && e.status === "scheduled" && (
              <Link href={`/teams/${teamId}/availability?event=${e.id}`} className="btn btn-sm">
                Availability
              </Link>
            )}
            <Link href={editing ? closeHref : editHref} className="btn btn-sm" aria-expanded={editing}>
              {editing ? "Close" : "Edit"}
            </Link>
          </div>
        </div>
      </div>
      {pendingNotice && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 pl-15 text-xs @min-[55rem]:pl-19">
          <span className={cn(pendingNotice.sendAttempts > 0 ? "text-no" : "text-muted")}>
            {gaveUpScheduleNotice(pendingNotice)
              ? `Couldn’t send schedule update after ${MAX_SCHEDULE_NOTICE_ATTEMPTS} tries`
              : pendingNotice.sendAttempts > 0 && pendingNotice.retryAfter
                ? `Couldn’t send schedule update yet — retrying around ${format(inTz(pendingNotice.retryAfter, tz), "h:mm a")}`
                : `Schedule update goes out around ${format(inTz(pendingNotice.dueAt, tz), "h:mm a")}`}
          </span>
          <ActionForm action={sendScheduleNoticeNowAction} lockWhilePending className="flex flex-wrap items-center gap-2">
            <input type="hidden" name="teamId" value={teamId} />
            <input type="hidden" name="matchId" value={e.id} />
            <SubmitButton className="btn btn-sm">Send now</SubmitButton>
          </ActionForm>
        </div>
      )}
      {editing && (
        <div className="group-box mb-4 py-4">
          <EventEditForm
            teamId={teamId}
            matchId={e.id}
            timezone={tz}
            status={e.status}
            version={eventVersion(e)}
            defaults={{
              kind: e.kind,
              stage: e.stage,
              title: e.title,
              opponent: e.opponent,
              homeAway: e.homeAway,
              venue: e.venue,
              startsAt: toLocalInput(e.startsAt, tz),
              endsAt: e.endsAt ? toLocalInput(e.endsAt, tz) : null,
              price: e.priceCents != null ? String(e.priceCents / 100) : "",
              priceNote: e.priceNote,
              capacity: e.capacity,
              leader: e.leader,
              notes: e.notes,
            }}
          />
          {hasHistory ? (
            e.status !== "cancelled" && (
              <p className="muted mt-3 text-xs">
                Has answers, a lineup, or results — set Status to Cancelled instead
              </p>
            )
          ) : (
            <ActionForm action={deleteMatchAction} className="mt-3">
              <input type="hidden" name="teamId" value={teamId} />
              <input type="hidden" name="matchId" value={e.id} />
              <input type="hidden" name="eventVersion" value={eventVersion(e)} />
              <SubmitButton className="btn btn-sm text-no">Delete event</SubmitButton>
            </ActionForm>
          )}
        </div>
      )}
    </li>
  );
}

function Calendar({
  events,
  scores,
  tz,
  month,
  addKind,
  venue,
  teamId,
  href,
}: {
  events: Match[];
  scores: Map<string, string | null>;
  tz: string;
  month?: string;
  addKind: EventKind;
  venue: string | null;
  teamId: string;
  href: (o: Record<string, string | undefined>) => string;
}) {
  const m = month?.match(/^(\d{4})-(\d{2})$/);
  const first = m ? new TZDate(+m[1], +m[2] - 1, 1, tz) : startOfMonth(inTz(new Date(), tz));
  const gridStart = startOfWeek(startOfMonth(first));
  const gridEnd = endOfWeek(endOfMonth(first));
  const days: CalendarDay[] = [];
  for (let d = gridStart; d <= gridEnd; d = addDays(d, 1)) {
    const key = format(d, "yyyy-MM-dd");
    days.push({
      key,
      num: format(d, "d"),
      label: format(d, "EEEE, MMMM d, yyyy"),
      startsAt: key + (d.getDay() === 0 || d.getDay() === 6 ? "T10:00" : "T18:00"),
      inMonth: isSameMonth(d, first),
    });
  }
  const visibleKeys = new Set(days.map((d) => d.key));
  const monthLabel = format(first, "MMMM yyyy");
  const calendarEvents: CalendarEvent[] = events
    .map((e) => {
      const start = inTz(e.startsAt, tz);
      const day = format(start, "yyyy-MM-dd");
      const meta = [
        e.kind === "match" ? (e.homeAway === "home" ? "Home" : "Away") : KIND_LABEL[e.kind],
        e.venue,
      ]
        .filter(Boolean)
        .join(" · ");
      return {
        id: e.id,
        day,
        month: format(start, "MMM"),
        dayNum: format(start, "d"),
        weekday: format(start, "EEE"),
        time: timeRange(e.startsAt, e.endsAt, tz),
        chipTime: format(start, "h:mma").toLowerCase(),
        name: eventName(e),
        meta,
        href: e.kind === "match" ? `/teams/${teamId}/lineup/${e.id}${scores.get(e.id) ? "#results" : ""}` : `/teams/${teamId}/availability?event=${e.id}`,
        isMatch: e.kind === "match",
        cancelled: e.status === "cancelled",
      };
    })
    .filter((e) => visibleKeys.has(e.day));

  return (
    <section aria-label={`Calendar for ${monthLabel}`}>
      <div className="mb-3 flex items-center justify-between">
        <Link className="btn min-w-11 px-2" href={href({ view: "calendar", month: format(addMonths(first, -1), "yyyy-MM") })} aria-label="Previous month">
          <ChevronLeft aria-hidden className="h-4 w-4" />
        </Link>
        <h2 className="h2 text-center">{monthLabel}</h2>
        <Link className="btn min-w-11 px-2" href={href({ view: "calendar", month: format(addMonths(first, 1), "yyyy-MM") })} aria-label="Next month">
          <ChevronRight aria-hidden className="h-4 w-4" />
        </Link>
      </div>
      <ScheduleCalendar key={monthLabel} timezone={tz} teamId={teamId} addKind={addKind} venue={venue} monthLabel={monthLabel} days={days} events={calendarEvents} />
    </section>
  );
}
