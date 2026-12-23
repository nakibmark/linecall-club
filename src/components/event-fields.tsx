"use client";
import { useState } from "react";
import type { EventKind, MatchStage } from "@/db/schema";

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
  endsAt?: string;
  opponent?: string;
  homeAway?: "home" | "away";
  venue?: string | null;
  price?: string;
  priceNote?: string | null;
  capacity?: number | null;
  leader?: string | null;
  notes?: string | null;
};

/** Add/edit event fields. Shows opponent fields for matches, title/spots/coach for everything else. */
export function EventFields({ d, idPrefix }: { d: EventDefaults; idPrefix: string }) {
  const [kind, setKind] = useState<EventKind>(d.kind);
  const id = (k: string) => `${idPrefix}-${k}`;
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <fieldset className="sm:col-span-2 lg:col-span-3">
        <legend className="label">Type</legend>
        <div className="flex flex-wrap gap-2">
          {KINDS.map((k) => (
            <label key={k.value} className={`btn cursor-pointer has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent ${kind === k.value ? "border-accent bg-accent-soft text-accent" : ""}`}>
              <input type="radio" name="kind" value={k.value} checked={kind === k.value} onChange={() => setKind(k.value)} className="sr-only" />
              {k.label}
            </label>
          ))}
        </div>
      </fieldset>
      {kind === "match" ? (
        <>
          <div>
            <label className="label" htmlFor={id("opponent")}>Opponent</label>
            <input id={id("opponent")} name="opponent" defaultValue={d.opponent ?? ""} className="input" required />
          </div>
          <div>
            <label className="label" htmlFor={id("homeAway")}>Home or away</label>
            <select id={id("homeAway")} name="homeAway" defaultValue={d.homeAway ?? "home"} className="input">
              <option value="home">Home</option>
              <option value="away">Away</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor={id("stage")}>Stage</label>
            <select id={id("stage")} name="stage" defaultValue={d.stage ?? "local"} className="input">
              <option value="local">Local season</option>
              <option value="district">Districts</option>
              <option value="sectional">Sectionals</option>
              <option value="national">Nationals</option>
            </select>
          </div>
        </>
      ) : (
        <>
          <div>
            <label className="label" htmlFor={id("title")}>Title</label>
            <input id={id("title")} name="title" defaultValue={d.title ?? ""} className="input" placeholder={kind === "clinic" ? "Doubles strategy clinic" : kind === "practice" ? "Weekly team practice" : "Season social"} />
          </div>
          <div>
            <label className="label" htmlFor={id("leader")}>{kind === "clinic" ? "Coach" : "Organizer"} <span className="font-normal text-muted">(optional)</span></label>
            <input id={id("leader")} name="leader" defaultValue={d.leader ?? ""} className="input" />
          </div>
        </>
      )}
      <div>
        <label className="label" htmlFor={id("venue")}>Location</label>
        <input id={id("venue")} name="venue" defaultValue={d.venue ?? ""} className="input" placeholder="Club name (courts)" />
      </div>
      <div>
        <label className="label" htmlFor={id("startsAt")}>Starts</label>
        <input id={id("startsAt")} type="datetime-local" name="startsAt" defaultValue={d.startsAt} className="input" required />
      </div>
      <div>
        <label className="label" htmlFor={id("endsAt")}>Ends <span className="font-normal text-muted">(optional)</span></label>
        <input id={id("endsAt")} type="datetime-local" name="endsAt" defaultValue={d.endsAt} className="input" />
      </div>
      {kind !== "match" && (
        <div>
          <label className="label" htmlFor={id("capacity")}>Spots <span className="font-normal text-muted">(blank = no limit)</span></label>
          <input id={id("capacity")} type="number" min={1} name="capacity" defaultValue={d.capacity ?? ""} className="input" />
        </div>
      )}
      <div>
        <label className="label" htmlFor={id("price")}>Price per player ($)</label>
        <input id={id("price")} name="price" inputMode="decimal" defaultValue={d.price ?? ""} className="input" placeholder="15" />
      </div>
      <div>
        <label className="label" htmlFor={id("priceNote")}>Price note</label>
        <input id={id("priceNote")} name="priceNote" defaultValue={d.priceNote ?? ""} className="input" placeholder={kind === "clinic" ? "Coaching & court fee" : "Court fee"} />
      </div>
      <div className="sm:col-span-2 lg:col-span-3">
        <label className="label" htmlFor={id("notes")}>Notes</label>
        <input id={id("notes")} name="notes" defaultValue={d.notes ?? ""} className="input" />
      </div>
    </div>
  );
}
