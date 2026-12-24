"use client";

import Link from "next/link";
import { useState } from "react";
import { ChevronRight, Plus } from "lucide-react";
import type { EventKind } from "@/db/schema";
import { Sheet } from "@/components/sheet";
import { AddEventForm } from "./add-event-form";
import { cn } from "@/components/kit";

export type CalendarEvent = {
  id: string;
  day: string;
  month: string;
  dayNum: string;
  weekday: string;
  time: string;
  chipTime: string;
  name: string;
  meta: string;
  href: string;
  isMatch: boolean;
  cancelled: boolean;
};

export type CalendarDay = {
  key: string;
  num: string;
  label: string;
  startsAt: string;
  inMonth: boolean;
};

/**
 * Desktop keeps the full 7-column month grid with readable event chips.
 * Mobile uses a compact dot-grid with a tappable agenda list underneath so
 * narrow cells never truncate into single digits like "1:...".
 */
export function ScheduleCalendar({
  teamId,
  timezone,
  addKind,
  venue,
  monthLabel,
  days,
  events,
}: {
  teamId: string;
  timezone: string;
  addKind: EventKind;
  venue: string | null;
  monthLabel: string;
  days: CalendarDay[];
  events: CalendarEvent[];
}) {
  const [selectedDay, setSelectedDay] = useState<string | null>(null);

  const [adding, setAdding] = useState<CalendarDay | null>(null);
  const [notice, setNotice] = useState("");

  function emptyDay(d: CalendarDay, compact: boolean) {
    return (
      <button
        key={d.key}
        type="button"
        aria-label={`Add event on ${d.label}`}
        aria-haspopup="dialog"
        onClick={() => {
          setNotice("");
          setAdding(d);
        }}
        className={cn(
          "group flex cursor-pointer justify-between hover:bg-accent-soft focus-visible:-outline-offset-2",
          compact ? "h-11 justify-center pt-1.5" : "min-h-24 p-1.5 text-xs",
          d.inMonth ? (compact ? "font-medium" : "bg-card") : (compact ? "text-muted" : "bg-subtle text-muted"),
        )}
      >
        <span className={compact ? "inline-flex size-7 items-center justify-center" : undefined}>{d.num}</span>
        {!compact && <Plus aria-hidden className="size-4 text-accent opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" />}
      </button>
    );
  }

  const byDay = new Map<string, CalendarEvent[]>();
  for (const e of events) {
    byDay.set(e.day, [...(byDay.get(e.day) ?? []), e]);
  }

  const inMonthKeys = new Set(days.filter((d) => d.inMonth).map((d) => d.key));
  const monthEvents = events.filter((e) => inMonthKeys.has(e.day));
  const shownEvents = selectedDay ? (byDay.get(selectedDay) ?? []) : monthEvents;

  return (
    <>
      <p role="status" className="mb-3 text-sm text-muted">{notice || "Select an empty day to add an event"}</p>
      <Sheet open={!!adding} onClose={() => setAdding(null)} title="Add an event" sub={adding?.label}>
        {adding && (
          <AddEventForm
            teamId={teamId}
            timezone={timezone}
            defaults={{ kind: addKind, venue, startsAt: adding.startsAt }}
            onAdded={(message) => {
              setNotice(message);
              setSelectedDay(null);
              setAdding(null);
            }}
          />
        )}
      </Sheet>
      {/* Mobile: compact calendar with dots + agenda list */}
      <div className="space-y-4 md:hidden">
        <div className="border-y border-line py-3">
          <div className="mb-1.5 grid grid-cols-7 text-center text-[11px] font-medium text-muted">
            {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => (
              <div key={i} className="py-1">{d}</div>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-y-1 text-center text-sm">
            {days.map((d) => {
              const dayEvents = byDay.get(d.key) ?? [];
              const hasEvents = dayEvents.length > 0;
              const active = selectedDay === d.key;
              const hasMatch = dayEvents.some((e) => e.isMatch && !e.cancelled);
              const hasOther = dayEvents.some((e) => !e.isMatch && !e.cancelled);
              const onlyCancelled = hasEvents && dayEvents.every((e) => e.cancelled);

              if (!hasEvents) return emptyDay(d, true);

              return (
                <button
                  key={d.key}
                  type="button"
                  aria-pressed={active}
                  aria-label={`${d.num}: ${dayEvents.map((e) => e.name).join(", ")}`}
                  onClick={() => setSelectedDay((cur) => (cur === d.key ? null : d.key))}
                  className={cn(
                    "flex h-11 cursor-pointer flex-col items-center justify-start pt-1.5",
                    !d.inMonth && "text-muted",
                  )}
                >
                  <span
                    className={cn(
                      "inline-flex size-7 items-center justify-center rounded-full font-semibold transition-colors",
                      active ? "bg-accent text-background" : "bg-accent/15 text-foreground",
                    )}
                  >
                    {d.num}
                  </span>
                  <span aria-hidden className="mt-0.5 flex items-center gap-1">
                    {hasMatch && <span className="size-1.5 rounded-full bg-foreground" />}
                    {hasOther && <span className="size-1.5 rounded-full border border-foreground" />}
                    {onlyCancelled && <span className="h-0.5 w-2 rounded-full bg-muted" />}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs text-muted">
            <span className="flex items-center gap-3">
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden className="size-1.5 rounded-full bg-foreground" /> Match
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden className="size-1.5 rounded-full border border-foreground" /> Other
              </span>
            </span>
            {selectedDay && (
              <button
                type="button"
                onClick={() => setSelectedDay(null)}
                className="font-medium text-foreground underline underline-offset-4"
              >
                All in {monthLabel.split(" ")[0]}
              </button>
            )}
          </div>

          {shownEvents.length ? (
            <ul className="divide-y divide-line border-t border-line">
              {shownEvents.map((e) => (
                <li key={e.id}>
                  <Link
                    href={e.href}
                    className={cn("flex items-center gap-3.5 py-3 hover:bg-subtle/60", e.cancelled && "text-muted")}
                  >
                    <div className="w-10 shrink-0 text-center">
                      <div className="text-[11px] font-medium text-muted">{e.month}</div>
                      <div className="font-display text-xl leading-none font-medium">{e.dayNum}</div>
                      <div className="mt-0.5 text-[11px] text-muted">{e.weekday}</div>
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className={cn("text-sm font-semibold", e.cancelled && "line-through")}>
                        {e.name}
                      </div>
                      <div className="mt-0.5 text-xs text-muted">
                        {e.time}{e.meta ? ` · ${e.meta}` : ""}
                      </div>
                    </div>
                    <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-muted" />
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="py-3 text-sm text-muted">No events in {monthLabel}</p>
          )}
        </div>
      </div>

      {/* Desktop: full 7-column month grid */}
      <div className="hidden grid-cols-7 gap-px overflow-hidden rounded-lg border border-line bg-line text-sm md:grid">
        {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
          <div key={d} className="bg-card px-2 py-1.5 text-xs font-medium text-muted">{d}</div>
        ))}
        {days.map((d) => !byDay.has(d.key) ? emptyDay(d, false) : (
          <div key={d.key} className={cn("min-h-24 p-1.5", d.inMonth ? "bg-card" : "bg-subtle text-muted")}>
            <div className="text-xs">{d.num}</div>
            <ul className="mt-1 space-y-1">
              {(byDay.get(d.key) ?? []).map((e) => (
                <li key={e.id}>
                  <Link
                    href={e.href}
                    className={cn(
                      "block rounded px-1.5 py-0.5 text-xs font-medium wrap-anywhere",
                      e.isMatch ? "bg-foreground text-background" : cn("text-foreground", inMonthKeys.has(d.key) ? "bg-subtle" : "bg-card"),
                      e.cancelled && "line-through",
                    )}
                  >
                    {e.chipTime} {e.name}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </>
  );
}
