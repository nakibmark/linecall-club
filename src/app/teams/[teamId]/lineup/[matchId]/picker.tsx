"use client";
import { useState } from "react";
import { Search } from "lucide-react";
import { formatNtrp } from "@/lib/usta";
import { playStyleShort } from "@/lib/play-style-labels";
import { AnswerBadge } from "@/components/kit";
import { Sheet } from "@/components/sheet";
import type { BuilderPlayer } from "./builder";

/** "NTRP 3.0C · UTR 4.12 · S 2-1, D 0-0" */
export function playerStats(c: BuilderPlayer) {
  return [
    `NTRP ${formatNtrp(c.ntrp, c.ratingType)}`,
    c.utr != null && `UTR ${c.utr.toFixed(2)}`,
    `S ${c.singles}, D ${c.doubles}`,
    c.stageRequired != null && `${c.stageQualifying ?? 0}/${c.stageRequired} qualifying`,
    playStyleShort(c),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Everyone who could take one spot, best choices first. Choosing someone from another court swaps the two. */
export function PlayerPicker({
  line,
  doubles,
  current,
  partner,
  players,
  courtOf,
  problemOf,
  onChoose,
  onRemove,
  onClose,
}: {
  line: string;
  doubles: boolean;
  current?: BuilderPlayer;
  partner?: BuilderPlayer;
  players: BuilderPlayer[];
  /** "S1" when they're already in this lineup. */
  courtOf: (personId: string) => string | undefined;
  problemOf: (c: BuilderPlayer) => string | null;
  onChoose: (personId: string) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const found = players.filter((c) => c !== current && c !== partner && c.name.toLowerCase().includes(query.trim().toLowerCase()));
  const groupOf = (c: BuilderPlayer) =>
    courtOf(c.personId) ? "On another court" : problemOf(c) ? "Not eligible" : c.answer === "yes" ? "Available" : c.answer === "maybe" ? "If needed" : c.answer === "no" ? "Can’t play" : "No answer yet";
  const groups = ["Available", "If needed", "No answer yet", "On another court", "Can’t play", "Not eligible"]
    .map((title) => ({ title, people: found.filter((c) => groupOf(c) === title) }))
    .filter((g) => g.people.length);

  return (
    <Sheet
      open
      tall
      onClose={onClose}
      title={`${line} · ${current ? `Replace ${current.name}` : doubles && partner ? "Choose a partner" : "Choose a player"}`}
      sub={partner && `Playing with ${partner.name}, ${playerStats(partner)}`}
      footer={
        current && (
          <button type="button" className="btn" onClick={onRemove}>
            Remove {current.name}
          </button>
        )
      }
    >
      <div className="sticky top-0 z-10 bg-card pb-2">
        <Search aria-hidden className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-muted pointer-coarse:top-3.5" />
        <label className="sr-only" htmlFor="picker-search">
          Search players
        </label>
        <input id="picker-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search players" className="input pl-9" />
      </div>
      {groups.map((g) => (
        <section key={g.title} aria-label={g.title} className="pt-2">
          <h3 className="text-xs font-medium text-muted">{g.title}</h3>
          <ul className="divide-y divide-line">
            {g.people.map((c) => {
              const problem = problemOf(c);
              const court = courtOf(c.personId);
              return (
                <li key={c.personId}>
                  <button type="button" onClick={() => onChoose(c.personId)} className="-mx-2 flex min-h-12 w-[calc(100%+1rem)] items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-subtle">
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">{c.name}</span>
                      <span className="block text-xs text-muted">{playerStats(c)}</span>
                      {problem && <span className="block text-xs text-no">{problem}</span>}
                      {court && <span className="block text-xs">{current ? `Swaps ${c.name} (${court}) with ${current.name}` : `Moves here from ${court}`}</span>}
                    </span>
                    <AnswerBadge answer={c.answer} />
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {!groups.length && <p className="py-6 text-center text-sm text-muted">No players match “{query.trim()}”</p>}
    </Sheet>
  );
}
