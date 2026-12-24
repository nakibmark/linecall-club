"use client";
import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { defaultEventEnd } from "@/lib/events";
import { fromLocalInput, toLocalInput } from "@/lib/time";
import type { EventKind, MatchStage } from "@/db/schema";
import { recheck } from "./forms";
import { SavedInput, SavedSelect } from "./saved-field";

const KINDS: { value: EventKind; label: string }[] = [
  { value: "match", label: "Match" },
  { value: "practice", label: "Practice" },
  { value: "clinic", label: "Clinic" },
  { value: "social", label: "Social / other" },
];

export type EventDefaults = {
  kind: EventKind;
  stage?: MatchStage;
  title?: string | null;
  startsAt?: string;
  /** Null keeps a legacy event without an end unchanged on unrelated edits. */
  endsAt?: string | null;
  opponent?: string;
  homeAway?: "home" | "away";
  venue?: string | null;
  price?: string;
  priceNote?: string | null;
  capacity?: number | null;
  leader?: string | null;
  notes?: string | null;
};

function suggestedEnd(kind: EventKind, start: string, timezone: string) {
  const instant = fromLocalInput(start, timezone);
  return instant ? toLocalInput(defaultEventEnd(kind, instant), timezone) : "";
}

/** What each field holds, by name, before anyone edits it. */
export function savedEventFields(d: EventDefaults, timezone: string) {
  const startsAt = d.startsAt ?? "";
  return {
    kind: d.kind,
    opponent: d.opponent ?? "",
    homeAway: d.homeAway ?? "home",
    stage: d.stage ?? "local",
    title: d.title ?? "",
    leader: d.leader ?? "",
    venue: d.venue ?? "",
    startsAt,
    endsAt: d.endsAt === undefined ? suggestedEnd(d.kind, startsAt, timezone) : d.endsAt ?? "",
    capacity: d.capacity != null ? String(d.capacity) : "",
    price: d.price ?? "",
    priceNote: d.priceNote ?? "",
    notes: d.notes ?? "",
  };
}

/** Add/edit event fields. Shows opponent fields for matches, title/spots/coach for everything else. */
export function EventFields({ d, idPrefix, timezone }: { d: EventDefaults; idPrefix: string; timezone: string }) {
  const saved = savedEventFields(d, timezone);
  const [kind, setKind] = useState<EventKind>(d.kind);
  // Like SavedInput: follow the saved type until someone picks another.
  const [lastKind, setLastKind] = useState<EventKind>(d.kind);
  if (lastKind !== d.kind) {
    setLastKind(d.kind);
    if (kind === lastKind) setKind(d.kind);
  }

  // Move the end along with the start or type, unless someone chose their own.
  const filledEnd = useRef("");
  function updateEnd(form: HTMLFormElement | null, type: EventKind) {
    const start = form?.elements.namedItem("startsAt");
    const end = form?.elements.namedItem("endsAt");
    if (!(start instanceof HTMLInputElement) || !(end instanceof HTMLInputElement)) return;
    if (end.value && end.value !== filledEnd.current && end.value !== suggestedEnd(d.kind, saved.startsAt, timezone)) return;
    end.value = filledEnd.current = suggestedEnd(type, start.value, timezone);
    recheck(end);
  }

  // Someone can pick a type before React has taken over the page. The browser
  // keeps that choice and would send it, so show the fields that go with it.
  const types = useRef<HTMLFieldSetElement>(null);
  const followPicked = useEffectEvent(() => {
    const picked = types.current?.querySelector<HTMLInputElement>("[name=kind]:checked");
    const type = KINDS.find((k) => k.value === picked?.value)?.value;
    if (!picked || !type || type === kind) return;
    setKind(type);
    updateEnd(picked.form, type);
  });
  useLayoutEffect(() => followPicked(), []);

  // The other type's fields stay in the form, hidden and not sent, so switching back finds what was typed.
  const isMatch = kind === "match";
  const id = (k: string) => `${idPrefix}-${k}`;
  return (
    <div className="grid grid-cols-1 gap-3 @min-[29rem]:grid-cols-2 @min-[48rem]:grid-cols-3">
      <fieldset ref={types} className="col-span-full">
        <legend className="label">Type</legend>
        <div className="flex flex-wrap gap-2">
          {KINDS.map((k) => (
            <label key={k.value} className={`btn cursor-pointer has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent ${kind === k.value ? "border-accent bg-accent-soft text-accent" : ""}`}>
              <input type="radio" name="kind" value={k.value} checked={kind === k.value} onChange={(e) => { setKind(k.value); updateEnd(e.target.form, k.value); }} className="sr-only" />
              {k.label}
            </label>
          ))}
        </div>
      </fieldset>
      <div className={isMatch ? "contents" : "hidden"}>
        <div>
          <label className="label" htmlFor={id("opponent")}>Opponent</label>
          <SavedInput id={id("opponent")} name="opponent" saved={saved.opponent} disabled={!isMatch} className="input" required />
        </div>
        <div>
          <label className="label" htmlFor={id("homeAway")}>Home or away</label>
          <SavedSelect id={id("homeAway")} name="homeAway" saved={saved.homeAway} disabled={!isMatch} className="input">
            <option value="home">Home</option>
            <option value="away">Away</option>
          </SavedSelect>
        </div>
        <div>
          <label className="label" htmlFor={id("stage")}>Stage</label>
          <SavedSelect id={id("stage")} name="stage" saved={saved.stage} disabled={!isMatch} className="input">
            <option value="local">Local season</option>
            <option value="district">Districts</option>
            <option value="sectional">Sectionals</option>
            <option value="national">Nationals</option>
          </SavedSelect>
        </div>
      </div>
      <div className={isMatch ? "hidden" : "contents"}>
        <div>
          <label className="label" htmlFor={id("title")}>Title</label>
          <SavedInput id={id("title")} name="title" saved={saved.title} disabled={isMatch} className="input" placeholder={kind === "clinic" ? "Doubles strategy clinic" : kind === "practice" ? "Weekly team practice" : "Season social"} />
        </div>
        <div>
          <label className="label" htmlFor={id("leader")}>{kind === "clinic" ? "Coach" : "Organizer"}</label>
          <SavedInput id={id("leader")} name="leader" saved={saved.leader} disabled={isMatch} className="input" />
        </div>
      </div>
      <div>
        <label className="label" htmlFor={id("venue")}>Location</label>
        <SavedInput id={id("venue")} name="venue" saved={saved.venue} className="input" placeholder="Club name (courts)" />
      </div>
      <div>
        <label className="label" htmlFor={id("startsAt")}>Starts</label>
        <SavedInput id={id("startsAt")} type="datetime-local" name="startsAt" saved={saved.startsAt} onChange={(e) => updateEnd(e.target.form, kind)} className="input" required />
      </div>
      <div>
        <label className="label" htmlFor={id("endsAt")}>Ends</label>
        <SavedInput id={id("endsAt")} type="datetime-local" name="endsAt" saved={saved.endsAt} className="input" />
      </div>
      <div className={isMatch ? "hidden" : undefined}>
        <label className="label" htmlFor={id("capacity")}>Spots</label>
        <SavedInput id={id("capacity")} type="number" min={1} name="capacity" saved={saved.capacity} disabled={isMatch} placeholder="No limit" className="input" />
      </div>
      <div>
        <label className="label" htmlFor={id("price")}>Price per player ($)</label>
        <SavedInput id={id("price")} name="price" inputMode="decimal" saved={saved.price} className="input" placeholder="15" />
      </div>
      <div>
        <label className="label" htmlFor={id("priceNote")}>Price note</label>
        <SavedInput id={id("priceNote")} name="priceNote" saved={saved.priceNote} className="input" placeholder={kind === "clinic" ? "Coaching & court fee" : "Court fee"} />
      </div>
      <div className="col-span-full">
        <label className="label" htmlFor={id("notes")}>Notes</label>
        <SavedInput id={id("notes")} name="notes" saved={saved.notes} className="input" />
      </div>
    </div>
  );
}
