"use client";

import { useEffect, useEffectEvent, useMemo, useRef, useState, useTransition } from "react";
import { GripVertical, Pencil, Save, Search, Sparkles, Undo2, X } from "lucide-react";
import type { ChampionshipRules, MatchStage } from "@/db/schema";
import {
  type Candidate,
  type Slots,
  type Strategy,
  eligibilityProblem,
  lineupOpenings,
  publishAudience,
  scoreSheetText,
  slotKeys,
  suggestLineup,
  validateLineup,
} from "@/lib/lineup";
import { type Format, formatNtrp, playableLines, playersPerLine, totalSlots } from "@/lib/usta";
import { type PlayStyle, pairSideNote, playStyleShort } from "@/lib/play-style-labels";
import { saveLineupAction, type FormState } from "@/app/actions";
import { CopyButton } from "@/components/forms";
import { AnswerBadge, AnswerMark, Badge, ConfirmationBadge, cn } from "@/components/kit";
import { Menu } from "@/components/menu";
import { isUndoKey } from "@/components/undo-key";
import { useUnsavedWarning } from "@/components/unsaved";
import { PlayerPicker, playerStats } from "./picker";
import { LineupReview } from "./review";

export type BuilderPlayer = Candidate & PlayStyle & { reachable: boolean; utr: number | null; singles: string; doubles: string; note: string | null };

type Props = {
  teamId: string;
  matchId: string;
  teamName: string;
  teamLevel: number;
  opponent: string;
  when: string;
  venue: string | null;
  matchDate: string;
  matchStage: MatchStage;
  championshipRules: ChampionshipRules;
  matchFee?: number;
  format: Format;
  players: BuilderPlayer[];
  initial: Slots;
  /** Current revision of the real lineup (0 if none saved yet). */
  lineupRevision: number;
  reviewKey: string;
  /** Set when editing a saved what-if draft instead of the real lineup. */
  draft: { id: string; name: string; revision: number } | null;
  confirmations: Record<string, "pending" | "confirmed" | "declined">;
  published: { version: number } | null;
  /** The real lineup's slots, to work out who a publish would message. */
  saved: Parameters<typeof publishAudience>[0]["saved"];
  locked: boolean;
  scouting: React.ReactNode;
};

type Filter = "available" | "all" | "unanswered";

/** Unsaved changes, kept while someone looks at another page. `base` is the saved lineup they were made to. */
type Unsaved = { base: string; slots: Slots; undo: Slots[]; editing: boolean };
const unsaved = new Map<string, Unsaved>();

const lineOf = (key: string) => key.replace(/-\d$/, "");
const slotId = (key: string) => `slot-${key}`;

export function LineupBuilder(p: Props) {
  const initialSlotsKey = JSON.stringify(clean(p.initial));
  const initialKey = `${p.lineupRevision}:${p.draft?.revision ?? 0}:${initialSlotsKey}`;
  const memory = `${p.teamId}:${p.matchId}:${p.draft?.id ?? ""}`;
  const [kept] = useState(() => {
    const k = unsaved.get(memory);
    return k?.base === initialKey ? k : undefined;
  });
  const [slots, setSlots] = useState<Slots>(kept?.slots ?? p.initial);
  const [undo, setUndo] = useState<Slots[]>(kept?.undo ?? []);
  // A published lineup is locked until the captain chooses to edit it, so a
  // stray drag can't change what players were asked to confirm.
  const [editing, setEditing] = useState(kept?.editing ?? false);
  const [seenInitial, setSeenInitial] = useState(initialKey);
  if (initialKey !== seenInitial) {
    // A page can open on an older prefetched lineup, so the changes kept above
    // may belong to the one that has just arrived.
    const k = unsaved.get(memory);
    const again = k?.base === initialKey ? k : undefined;
    setSeenInitial(initialKey);
    setSlots(again?.slots ?? p.initial);
    setUndo(again?.undo ?? []);
    setEditing(again?.editing ?? false);
  }
  const sent = !!p.published && !p.draft;
  const frozen = p.locked || (sent && !editing);
  const [picked, setPicked] = useState<string | null>(null);
  const [choosing, setChoosing] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("available");
  const [announce, setAnnounce] = useState("");
  const [result, setResult] = useState<FormState>();
  const [pending, start] = useTransition();
  const naming = useRef<HTMLFormElement>(null);
  const reviewButton = useRef<HTMLButtonElement>(null);

  const byId = useMemo(() => new Map(p.players.map((c) => [c.personId, c])), [p.players]);
  const keys = slotKeys(p.format);
  const used = new Map(Object.entries(slots).filter((e): e is [string, string] => !!e[1]).map(([k, v]) => [v, k]));
  const rules = { teamLevel: p.teamLevel, matchDate: p.matchDate, matchStage: p.matchStage, championshipRules: p.championshipRules };
  const issues = validateLineup({ format: p.format, ...rules, candidates: p.players, slots });
  const errors = issues.filter((i) => i.level === "error");
  const problemOf = (c: Candidate) => eligibilityProblem(c, rules);
  const availableCount = p.players.filter((c) => (c.answer === "yes" || c.answer === "maybe") && !problemOf(c)).length;
  const plan = playableLines(p.format, availableCount);
  const dirty = JSON.stringify(clean(slots)) !== initialSlotsKey;
  const filled = keys.filter((k) => slots[k] && !(frozen && p.confirmations[`${k}:${slots[k]}`] === "declined")).length;
  const nameOf = (id: string) => byId.get(id)?.name ?? "Player";
  const pickedPlayer = picked ? byId.get(picked) : undefined;

  useUnsavedWarning(dirty);
  useEffect(() => {
    if (dirty) unsaved.set(memory, { base: initialKey, slots, undo, editing });
    else if (unsaved.get(memory)?.base === initialKey) unsaved.delete(memory);
  }, [memory, initialKey, dirty, slots, undo, editing]);

  const visible = p.players
    .filter((c) => !used.has(c.personId))
    .filter((c) => (filter === "all" ? true : filter === "unanswered" ? c.answer === null : c.answer === "yes" || c.answer === "maybe"))
    .filter((c) => c.name.toLowerCase().includes(query.trim().toLowerCase()));
  const hidden = p.players.length - used.size - visible.length;

  /** Every edit goes through here, so every edit can be undone. */
  function change(next: Slots, what: string) {
    if (frozen || pending) return;
    setUndo((u) => [...u.slice(-49), slots]);
    setSlots(next);
    setPicked(null);
    setResult(undefined);
    setAnnounce(what);
  }
  function assign(pid: string, key: string) {
    if (!byId.has(pid)) return;
    const next = { ...slots };
    const from = used.get(pid);
    next[key] = pid;
    if (from && from !== key) next[from] = slots[key]; // swap when moving between courts
    change(next, `${nameOf(pid)} placed at ${lineOf(key)}`);
  }
  function clear(key: string) {
    const pid = slots[key];
    if (pid) change({ ...slots, [key]: undefined }, `${nameOf(pid)} removed from ${lineOf(key)}`);
  }
  function suggest(strategy: Strategy) {
    const next = suggestLineup({ format: p.format, ...rules, candidates: p.players, strategy });
    if (!Object.values(next).some(Boolean)) return setResult({ error: "Nobody eligible has said they can play yet" });
    change(next, `Suggested lineup filled in, ${strategy === "strongest" ? "strongest available" : "fair rotation"}`);
  }
  function undoLast() {
    if (frozen || pending || !undo.length) return;
    setSlots(undo[undo.length - 1]);
    setUndo(undo.slice(0, -1));
    setPicked(null);
    setResult(undefined);
    setAnnounce("Last change undone");
  }
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (reviewing || choosing) return;
    if (e.key === "Escape" && picked) setPicked(null);
    if (!isUndoKey(e) || frozen || !undo.length) return;
    e.preventDefault();
    undoLast();
  });
  useEffect(() => {
    const listen = (e: KeyboardEvent) => onKey(e);
    document.addEventListener("keydown", listen);
    return () => document.removeEventListener("keydown", listen);
  }, []);

  /** Back to a court after a sheet closes, with the court in view. */
  function focusSlot(key: string) {
    requestAnimationFrame(() => {
      const el = document.getElementById(slotId(key));
      el?.focus({ preventScroll: true });
      el?.closest("[data-court]")?.scrollIntoView({ block: "nearest" });
    });
  }

  // Each save says exactly what it is. There's no form around the builder, so
  // Return in a search or name field can't save or publish by accident.
  function save(intent: "save" | "save-as" | "publish", extra: Record<string, string> = {}) {
    const fd = new FormData();
    const fields = {
      teamId: p.teamId,
      matchId: p.matchId,
      lineupRevision: String(p.lineupRevision),
      reviewKey: p.reviewKey,
      ...(p.draft && { draftId: p.draft.id, draftRevision: String(p.draft.revision) }),
      ...Object.fromEntries(keys.map((k) => [`slot:${k}`, slots[k] ?? ""])),
      intent,
      ...extra,
    };
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    setResult(undefined);
    start(async () => {
      let r: FormState;
      try {
        r = await saveLineupAction(undefined, fd);
      } catch {
        r = { error: "That didn’t save. Check your connection and try again" };
      }
      start(() => {
        setResult(r);
        if (r?.error) return;
        setReviewing(false);
        if (intent === "save-as") {
          naming.current?.reset();
          const menu = naming.current?.closest("details");
          if (menu) menu.open = false;
          menu?.querySelector("summary")?.focus();
        }
      });
    });
  }

  const state = pending
    ? "Saving…"
    : dirty
      ? "Unsaved changes"
      : p.locked
        ? "Results are in, so this lineup is locked"
        : sent
          ? `Version ${p.published!.version} is live`
          : p.draft
            ? `“${p.draft.name}” is saved`
            : p.lineupRevision
              ? "Draft saved"
              : null;
  const live = !!p.published;

  return (
    <div id="lineup" className="@container flex flex-col gap-5">
      <p aria-live="polite" className="sr-only">{announce}</p>

      {/* Above the courts on a wide screen, within thumb's reach on a phone. */}
      <div data-builder-bar className="sticky z-10 flex flex-wrap items-center gap-2 border-line bg-background/95 py-2 backdrop-blur max-lg:bottom-0 max-lg:order-last max-lg:-mx-4 max-lg:border-t max-lg:px-4 max-lg:pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:max-lg:-mx-6 sm:max-lg:px-6 lg:top-0 lg:border-b">
        <div role="status" className="min-w-0 flex-1 text-sm max-sm:basis-full">
          {result?.error && !reviewing ? (
            <span className="text-no">{result.error}</span>
          ) : result?.message ? (
            <>
              {result.message}
              {dirty && <span className="font-medium"> · Unsaved changes here</span>}
            </>
          ) : (
            <>
              <span>
                {filled} of {keys.length} spots filled
              </span>
              {state && <span className={dirty ? "font-medium" : "text-muted"}> · {state}</span>}
              {errors.length > 0 && !frozen && (
                <span className="text-no">
                  {" "}
                  · {errors.length} problem{errors.length === 1 ? "" : "s"}
                </span>
              )}
            </>
          )}
        </div>
        {!frozen && (
          <button type="button" className="btn px-3" onClick={undoLast} disabled={!undo.length} title="Undo (⌘Z)">
            <Undo2 aria-hidden className="h-4 w-4" /> <span className="max-[22rem]:sr-only">Undo</span>
          </button>
        )}
        {sent && !p.locked && !editing && (
          <button type="button" className="btn-primary" onClick={() => setEditing(true)}>
            <Pencil aria-hidden className="h-4 w-4" /> Edit lineup
          </button>
        )}
        {sent && editing && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              setSlots(p.initial);
              setUndo([]);
              setPicked(null);
              setEditing(false);
              setResult(undefined);
              setAnnounce(dirty ? "Changes discarded" : "Editing stopped");
            }}
          >
            {dirty ? "Discard changes" : "Stop editing"}
          </button>
        )}
        {/* A sent lineup only changes by publishing, so no plain save. */}
        {!sent && !p.locked && (
          <button type="button" className="btn" disabled={pending} onClick={() => save("save")}>
            <Save aria-hidden className="h-4 w-4" /> Save draft
          </button>
        )}
        {!frozen && (
          <button
            type="button"
            className="btn-primary"
            ref={reviewButton}
            disabled={pending}
            aria-haspopup="dialog"
            onClick={() => {
              setPicked(null);
              setResult(undefined);
              setReviewing(true);
            }}
          >
            Review
          </button>
        )}
      </div>

      <div className="relative flex flex-wrap items-center gap-2">
        {!frozen && (
          <Menu
            className="sm:relative"
            triggerClassName="btn list-none"
            trigger={
              <>
                <Sparkles aria-hidden className="h-4 w-4" /> Suggest lineup
              </>
            }
            panelClassName="absolute z-20 mt-1 rounded-xl border border-line bg-card p-1 shadow-lg max-sm:inset-x-0 sm:w-72"
          >
            <button type="button" onClick={() => suggest("rotation")} className="block w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-subtle">
              <span className="font-medium">Fair rotation</span>
              <span className="block text-xs text-muted">Available players who&apos;ve played least go first</span>
            </button>
            <button type="button" onClick={() => suggest("strongest")} className="block w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-subtle">
              <span className="font-medium">Strongest available</span>
              <span className="block text-xs text-muted">Highest rated available players first</span>
            </button>
          </Menu>
        )}
        <Menu
          className="sm:relative"
          triggerClassName="btn list-none"
          trigger="Save as new draft"
          panelClassName="absolute z-20 mt-1 rounded-xl border border-line bg-card p-2 shadow-lg max-sm:inset-x-0 sm:w-80"
        >
          <form
            ref={naming}
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              save("save-as", { draftName: String(new FormData(e.currentTarget).get("draftName") ?? "") });
            }}
          >
            <label className="sr-only" htmlFor="draftName">Draft name</label>
            <input id="draftName" name="draftName" placeholder="Draft B – Doubles focus" className="input min-w-0" />
            <button className="btn-primary" disabled={pending}>Save</button>
          </form>
        </Menu>
        <div className="min-w-[min(15rem,100%)] flex-1 space-y-1 sm:pl-2">
          {sent && !p.locked && (
            <p className="text-sm text-muted">
              {editing
                ? "Nothing goes out until you publish. Moved players get their new line, and anyone who already confirmed stays confirmed"
                : "Players can see this lineup, so it stays as it is until you choose Edit lineup"}
            </p>
          )}
          {p.draft && <p className="text-sm text-muted">A what-if draft only you and your co-captains see, until you publish it as the live lineup</p>}
          {!frozen && availableCount < totalSlots(p.format) && (
            <p className={cn("text-sm", plan.valid ? "text-muted" : "text-no")}>
              {availableCount} eligible player{availableCount === 1 ? "" : "s"} available
              {plan.defaulted.length > 0 && <>, so without more replies {plan.defaulted.join(", ")} will default</>}
              {!plan.valid && <>. A match needs {p.format.minPositions} positions to count</>}
            </p>
          )}
        </div>
      </div>

      <div className="grid items-start gap-x-10 gap-y-10 @min-[40rem]:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] @min-[64rem]:grid-cols-[minmax(0,0.9fr)_minmax(0,1.3fr)_minmax(0,0.7fr)]">
        {/* Phones pick players from a court instead (see PlayerPicker). */}
        <section aria-labelledby="roster-h" className="space-y-2 @max-[40rem]:hidden">
          <h2 id="roster-h" className="h2">
            Players <span className="font-normal text-muted">{availableCount} available</span>
          </h2>
          <div className="flex gap-2">
            <div className="relative min-w-0 flex-1">
              <Search aria-hidden className="pointer-events-none absolute top-2.5 left-2.5 h-4 w-4 text-muted pointer-coarse:top-3.5" />
              <label className="sr-only" htmlFor="roster-search">Search players</label>
              <input id="roster-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" className="input pl-8" />
            </div>
            <label className="sr-only" htmlFor="roster-filter">Show</label>
            <select id="roster-filter" value={filter} onChange={(e) => setFilter(e.target.value as Filter)} className="input w-auto">
              <option value="available">Available</option>
              <option value="unanswered">No answer</option>
              <option value="all">Everyone</option>
            </select>
          </div>
          {!frozen && <p className="text-xs text-muted">Drag a player onto a court, or choose a player and then a court</p>}
          <ul className="space-y-1">
            {visible.map((c) => (
              <li key={c.personId}>
                <PlayerCard c={c} problem={problemOf(c)} picked={picked === c.personId} readOnly={frozen} onPick={() => setPicked((x) => (x === c.personId ? null : c.personId))} />
              </li>
            ))}
            {!visible.length && <li className="py-3 text-center text-sm text-muted">No players match</li>}
          </ul>
          {hidden > 0 && filter !== "all" && (
            <p className="text-xs text-muted">
              {hidden} more under “Everyone”
            </p>
          )}
        </section>

        <section aria-labelledby="courts-h" className="@container space-y-2 [@media(min-height:50rem)]:sticky [@media(min-height:50rem)]:top-28 [@media(min-height:50rem)]:lg:top-20">
          <h2 id="courts-h" className="h2">Courts</h2>
          <span id="slot-hint" className="sr-only">
            {pickedPlayer ? `Puts ${pickedPlayer.name} here` : "Opens the list of players"}
          </span>
          {pickedPlayer && (
            <p className="flex items-center justify-between gap-2 rounded-lg bg-subtle py-1 pr-1 pl-3 text-sm">
              <span>
                Where should <b className="font-semibold">{pickedPlayer.name}</b> play?
              </span>
              <button type="button" className="btn btn-sm" onClick={() => setPicked(null)}>
                Cancel
              </button>
            </p>
          )}
          <div className="border-t border-line">
            {p.format.lines.map((line, i) => {
              const n = playersPerLine(line);
              const lineKeys = Array.from({ length: n }, (_, j) => `${line.key}-${j + 1}`);
              const ps = lineKeys.map((k) => (slots[k] ? byId.get(slots[k]!) : undefined));
              const combined = n === 2 && ps.every((x) => x?.ntrp != null) ? ps.reduce((s, x) => s + (x!.ntrp ?? 0), 0) : null;
              const sideNote = n === 2 && ps[0] && ps[1] ? pairSideNote(ps[0], ps[1]) : null;
              const mine = issues.filter((x) => x.slot && lineOf(x.slot) === line.key);
              return (
                <div key={line.key} data-court={line.key} className="grid grid-cols-1 @min-[15rem]:grid-cols-[2.75rem_minmax(0,1fr)] items-start gap-2 border-b border-line py-3">
                  <div className="pt-2.5 leading-tight">
                    <span className="block font-semibold">{line.key}</span>
                    <span className="block text-xs text-muted">Court {i + 1}</span>
                  </div>
                  <div>
                    <div className={cn("grid grid-cols-1 gap-2", n === 2 && "@min-[24rem]:grid-cols-2")}>
                      {lineKeys.map((k) => (
                        <Slot
                          key={k}
                          k={k}
                          label={`${line.key}${n === 2 ? ` partner ${k.slice(-1)}` : ""}`}
                          player={slots[k] ? byId.get(slots[k]!) : undefined}
                          conf={slots[k] ? p.confirmations[`${k}:${slots[k]}`] : undefined}
                          picked={pickedPlayer}
                          readOnly={frozen}
                          onDrop={(pid) => assign(pid, k)}
                          onClear={() => {
                            clear(k);
                            focusSlot(k);
                          }}
                          onPress={() => {
                            if (picked && picked !== slots[k]) {
                              assign(picked, k);
                              focusSlot(k);
                            } else setChoosing(k);
                          }}
                        />
                      ))}
                    </div>
                    {(combined != null || sideNote) && (
                      <p className="mt-1.5 text-xs text-muted">{[combined != null ? `Combined NTRP ${combined.toFixed(1)}` : null, sideNote].filter(Boolean).join(" · ")}</p>
                    )}
                    {mine.map((x, j) => (
                      <p key={j} className={cn("mt-1.5 text-xs", x.level === "error" ? "text-no" : "text-muted")}>
                        {x.message}
                      </p>
                    ))}
                  </div>
                </div>
              );
            })}
            {filled > 0 &&
              issues
                .filter((i) => !i.slot)
                .map((i, n) => (
                  <p key={n} className={cn("pt-3 text-sm", i.level === "error" ? "text-no" : "text-muted")}>
                    {i.message}
                  </p>
                ))}
          </div>
        </section>

        {/* Scouting (server-rendered) */}
        <section aria-labelledby="scout-h" className="@min-[40rem]:col-span-2 @min-[64rem]:col-span-1">
          <h2 id="scout-h" className="sr-only">Notes on {p.opponent}</h2>
          {p.scouting}
        </section>
      </div>

      <ScoreSheet {...p} slots={slots} />

      {choosing && (
        <PlayerPicker
          line={lineOf(choosing)}
          doubles={keys.filter((k) => lineOf(k) === lineOf(choosing)).length > 1}
          current={slots[choosing] ? byId.get(slots[choosing]!) : undefined}
          partner={keys.filter((k) => k !== choosing && lineOf(k) === lineOf(choosing) && slots[k]).map((k) => byId.get(slots[k]!))[0]}
          players={p.players}
          courtOf={(id) => {
            const k = used.get(id);
            return k && lineOf(k);
          }}
          problemOf={problemOf}
          onChoose={(pid) => {
            assign(pid, choosing);
            setChoosing(null);
            focusSlot(choosing);
          }}
          onRemove={() => {
            clear(choosing);
            setChoosing(null);
            focusSlot(choosing);
          }}
          onClose={() => {
            setChoosing(null);
            focusSlot(choosing);
          }}
        />
      )}
      {reviewing && (
        <LineupReview
          format={p.format}
          slots={slots}
          nameOf={nameOf}
          issues={issues}
          openings={lineupOpenings(p.format, slots)}
          reachable={(id) => !!byId.get(id)?.reachable}
          audience={publishAudience({ firstPublish: !live, saved: p.saved, slots, rosterIds: p.players.map((c) => c.personId) })}
          version={(p.published?.version ?? 0) + 1}
          live={live}
          pending={pending}
          error={result?.error}
          onPublish={(acceptOpenings) => save("publish", acceptOpenings ? { acceptOpenings: "1" } : {})}
          onFix={(slot) => {
            setReviewing(false);
            focusSlot(slot);
          }}
          onClose={() => {
            setReviewing(false);
            requestAnimationFrame(() => reviewButton.current?.focus());
          }}
        />
      )}
    </div>
  );
}

function PlayerCard({ c, problem, picked, readOnly, onPick }: { c: BuilderPlayer; problem: string | null; picked: boolean; readOnly: boolean; onPick: () => void }) {
  const body = (
    <>
      {!readOnly && <GripVertical aria-hidden className="h-4 w-4 shrink-0 cursor-grab text-muted" />}
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{c.name}</span>
        <span className="block text-xs text-muted">{playerStats(c)}</span>
        {problem && <span className="block text-xs text-no">{problem}</span>}
      </span>
      <AnswerBadge answer={c.answer} />
    </>
  );
  if (readOnly) return <div className="flex items-center gap-2 px-2 py-2">{body}</div>;
  return (
    <button
      type="button"
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData("text/plain", c.personId);
        e.dataTransfer.effectAllowed = "move";
      }}
      onClick={onPick}
      aria-pressed={picked}
      className={cn("flex w-full items-center gap-2 rounded-lg border px-2 py-2 text-left", picked ? "border-foreground bg-subtle ring-1 ring-foreground" : "border-transparent hover:border-line hover:bg-subtle")}
    >
      {body}
    </button>
  );
}

function Slot({
  k,
  label,
  player,
  conf,
  picked,
  readOnly,
  onDrop,
  onClear,
  onPress,
}: {
  k: string;
  label: string;
  player?: BuilderPlayer;
  conf?: "pending" | "confirmed" | "declined";
  picked?: BuilderPlayer;
  readOnly: boolean;
  onDrop: (pid: string) => void;
  onClear: () => void;
  onPress: () => void;
}) {
  const [over, setOver] = useState(false);
  const dropProps = readOnly
    ? {}
    : {
        onDragOver: (e: React.DragEvent) => {
          e.preventDefault();
          setOver(true);
        },
        onDragLeave: () => setOver(false),
        onDrop: (e: React.DragEvent) => {
          e.preventDefault();
          setOver(false);
          const pid = e.dataTransfer.getData("text/plain");
          if (pid) onDrop(pid);
        },
      };
  if (!player) {
    if (readOnly) return <div className="flex min-h-11 items-center rounded-lg border border-dashed border-line px-3 text-sm text-muted">Open</div>;
    return (
      <button
        type="button"
        id={slotId(k)}
        {...dropProps}
        onClick={onPress}
        aria-label={picked ? `Place ${picked.name} at ${label}` : `Open, ${label}`}
        aria-describedby="slot-hint"
        className={cn(
          "flex min-h-11 w-full items-center justify-center rounded-lg border border-dashed px-3 text-sm",
          over || picked ? "border-foreground bg-subtle text-foreground" : "border-muted/60 text-muted hover:border-foreground hover:text-foreground",
        )}
      >
        {picked ? `Place ${picked.name}` : "Open"}
      </button>
    );
  }
  const body = (
    <span className="min-w-0">
      <span className="sr-only">{label}: </span>
      <span className="block text-sm font-medium">{player.name}</span>
      <span className="block text-xs text-muted">
        {[`NTRP ${formatNtrp(player.ntrp, player.ratingType)}`, player.utr != null && `UTR ${player.utr.toFixed(2)}`, playStyleShort(player)].filter(Boolean).join(" · ")}
      </span>
      {/* Status gets its own row so doubles names keep their width. */}
      {(player.answer === "no" || (player.answer !== "yes" && conf !== "confirmed") || conf) && (
        <span className="mt-0.5 flex flex-wrap gap-x-2">
          {player.answer === "no" ? (
            <Badge tone="red">
              <AnswerMark answer="no" /> Can&apos;t play
            </Badge>
          ) : (
            // A confirmed spot means they're playing, whatever they answered before.
            player.answer !== "yes" && conf !== "confirmed" && <AnswerBadge answer={player.answer} />
          )}
          {conf && <ConfirmationBadge state={conf} />}
        </span>
      )}
      {picked && picked !== player && <span className="block text-xs">Swap in {picked.name}</span>}
    </span>
  );
  const box = cn("flex min-h-11 items-center gap-1 rounded-lg border bg-subtle py-1.5 pl-2.5", over || (picked && picked !== player) ? "border-foreground" : player.answer === "no" ? "border-no" : "border-transparent");
  if (readOnly) return <div className={cn(box, "pr-2.5")}>{body}</div>;
  return (
    <div {...dropProps} draggable onDragStart={(e) => e.dataTransfer.setData("text/plain", player.personId)} className={box}>
      <button type="button" id={slotId(k)} onClick={onPress} aria-describedby="slot-hint" className="flex min-w-0 flex-1 items-center self-stretch rounded text-left">
        {body}
      </button>
      <button type="button" onClick={onClear} className="grid size-8 shrink-0 place-items-center rounded-full text-muted hover:bg-card hover:text-foreground pointer-coarse:size-11" aria-label={`Remove ${player.name} from ${label}`}>
        <X aria-hidden className="h-4 w-4" />
      </button>
    </div>
  );
}

function ScoreSheet(p: Props & { slots: Slots }) {
  const text = scoreSheetText({
    teamName: p.teamName,
    opponent: p.opponent,
    when: p.when,
    venue: p.venue,
    format: p.format,
    candidates: p.players,
    slots: p.slots,
    matchFee: p.matchFee,
  });
  return (
    <details className="border-t border-line pt-4">
      <summary className="h2 cursor-pointer">Score sheet and desk list</summary>
      <div className="mt-2 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <p className="muted">Copy this onto the official score sheet before the match</p>
          <CopyButton text={text} />
        </div>
        <pre className="overflow-x-auto rounded-lg bg-subtle p-3 text-xs">{text}</pre>
      </div>
    </details>
  );
}

function clean(s: Slots) {
  return Object.fromEntries(Object.entries(s).filter(([, v]) => v).sort());
}
