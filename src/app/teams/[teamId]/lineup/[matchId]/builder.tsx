"use client";

import { useMemo, useState } from "react";
import { GripVertical, Pencil, Save, Search, Send, Sparkles, X } from "lucide-react";
import type { ChampionshipRules, MatchStage } from "@/db/schema";
import { type Candidate, type Slots, type Strategy, isCandidateEligible, scoreSheetText, slotKeys, suggestLineup, validateLineup } from "@/lib/lineup";
import { type Format, formatNtrp, playableLines, playersPerLine, totalSlots } from "@/lib/usta";
import { ActionForm, CopyButton, SubmitButton } from "@/components/forms";
import { AnswerBadge, AnswerMark, Badge, ConfirmationBadge, cn } from "@/components/kit";
import { saveLineupAction } from "@/app/actions";
import { type PlayStyle, pairSideNote, playStyleShort } from "@/lib/play-style";

export type BuilderPlayer = Candidate & PlayStyle & { utr: number | null; singles: string; doubles: string; note: string | null };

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
  /** Set when editing a saved what-if draft instead of the real lineup. */
  draft: { id: string; name: string; revision: number } | null;
  confirmations: Record<string, "pending" | "confirmed" | "declined">;
  published: { version: number } | null;
  locked: boolean;
  scouting: React.ReactNode;
};

type Filter = "available" | "all" | "unanswered";

export function LineupBuilder(p: Props) {
  const [slots, setSlots] = useState<Slots>(p.initial);
  const initialSlotsKey = JSON.stringify(clean(p.initial));
  const initialKey = `${p.lineupRevision}:${p.draft?.revision ?? 0}:${initialSlotsKey}`;
  const [seenInitial, setSeenInitial] = useState(initialKey);
  // A published lineup is locked until the captain chooses to edit it, so a
  // stray drag can't change what players were asked to confirm.
  const [editing, setEditing] = useState(false);
  if (initialKey !== seenInitial) {
    setSeenInitial(initialKey);
    setSlots(p.initial);
    setEditing(false);
  }
  const sent = !!p.published && !p.draft;
  const frozen = p.locked || (sent && !editing);
  const [picked, setPicked] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("available");
  const [announce, setAnnounce] = useState("");
  const byId = useMemo(() => new Map(p.players.map((c) => [c.personId, c])), [p.players]);
  const keys = slotKeys(p.format);
  const used = new Map(Object.entries(slots).filter((e): e is [string, string] => !!e[1]).map(([k, v]) => [v, k]));
  const issues = validateLineup({
    format: p.format,
    teamLevel: p.teamLevel,
    matchDate: p.matchDate,
    matchStage: p.matchStage,
    championshipRules: p.championshipRules,
    candidates: p.players,
    slots,
  });
  const errors = issues.filter((i) => i.level === "error");
  const eligible = (c: Candidate) =>
    isCandidateEligible(c, {
      teamLevel: p.teamLevel,
      matchDate: p.matchDate,
      matchStage: p.matchStage,
      championshipRules: p.championshipRules,
    });
  const availableCount = p.players.filter((c) => (c.answer === "yes" || c.answer === "maybe") && eligible(c)).length;
  const plan = playableLines(p.format, availableCount);
  const dirty = JSON.stringify(clean(slots)) !== initialSlotsKey;
  const filled = keys.filter((k) => slots[k]).length;

  const visible = p.players
    .filter((c) => !used.has(c.personId))
    .filter((c) => (filter === "all" ? true : filter === "unanswered" ? c.answer === null : c.answer === "yes" || c.answer === "maybe"))
    .filter((c) => c.name.toLowerCase().includes(query.trim().toLowerCase()));
  const benched = p.players.filter((c) => !used.has(c.personId) && !visible.includes(c));

  function assign(pid: string, key: string) {
    if (frozen) return;
    setSlots((s) => {
      const next = { ...s };
      const from = Object.entries(s).find(([, v]) => v === pid)?.[0];
      const occupant = s[key];
      next[key] = pid;
      if (from && from !== key) next[from] = occupant; // swap when moving between courts
      return next;
    });
    setPicked(null);
    setAnnounce(`${byId.get(pid)?.name ?? "Player"} placed at ${key.replace(/-\d$/, "")}`);
  }
  function clear(key: string) {
    const pid = slots[key];
    setSlots((s) => ({ ...s, [key]: undefined }));
    if (pid) setAnnounce(`${byId.get(pid)?.name ?? "Player"} removed from ${key.replace(/-\d$/, "")}`);
  }
  function suggest(strategy: Strategy) {
    setSlots(
      suggestLineup({
        format: p.format,
        teamLevel: p.teamLevel,
        matchDate: p.matchDate,
        matchStage: p.matchStage,
        championshipRules: p.championshipRules,
        candidates: p.players,
        strategy,
      }),
    );
    setAnnounce(`Suggested lineup filled (${strategy === "strongest" ? "strongest available" : "fair rotation"}). Review, then save or publish.`);
  }

  return (
    <ActionForm action={saveLineupAction} className="space-y-4" keepValues>
      <input type="hidden" name="teamId" value={p.teamId} />
      <input type="hidden" name="matchId" value={p.matchId} />
      <input type="hidden" name="lineupRevision" value={p.lineupRevision} />
      {p.draft && <input type="hidden" name="draftId" value={p.draft.id} />}
      {p.draft && <input type="hidden" name="draftRevision" value={p.draft.revision} />}
      {keys.map((k) => (
        <input key={k} type="hidden" name={`slot:${k}`} value={slots[k] ?? ""} />
      ))}
      <p aria-live="polite" className="sr-only">{announce}</p>

      <div className="flex flex-wrap items-center gap-2">
        {!frozen && (
          <details className="relative">
            <summary className="btn list-none" aria-disabled={frozen}>
              <Sparkles aria-hidden className="h-4 w-4" /> Suggest lineup
            </summary>
            <div className="absolute z-20 mt-1 w-72 rounded-xl border border-line bg-card p-1 shadow-lg">
              <button type="button" disabled={frozen} onClick={() => suggest("rotation")} className="block w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-subtle">
                <span className="font-medium">Fair rotation</span>
                <span className="block text-xs text-muted">Available players who&apos;ve played least go first</span>
              </button>
              <button type="button" disabled={frozen} onClick={() => suggest("strongest")} className="block w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-subtle">
                <span className="font-medium">Strongest available</span>
                <span className="block text-xs text-muted">Highest rated available players first</span>
              </button>
            </div>
          </details>
        )}
        {/* A sent lineup only changes by publishing, so no plain save. */}
        {!sent && (
          <SubmitButton className="btn" name="intent" value="save">
            <Save aria-hidden className="h-4 w-4" /> {p.draft ? `Save “${p.draft.name}”` : "Save draft"}
          </SubmitButton>
        )}
        <details className="relative">
          <summary className="btn list-none">Save as new draft</summary>
          <div className="absolute z-20 mt-1 flex w-72 gap-2 rounded-xl border border-line bg-card p-2 shadow-lg">
            <label className="sr-only" htmlFor="draftName">Draft name</label>
            <input id="draftName" name="draftName" placeholder="Draft B – Doubles focus" className="input" />
            <SubmitButton className="btn-primary" name="intent" value="save-as">Save</SubmitButton>
          </div>
        </details>
        <span className="grow" />
        {dirty && <span className="text-sm text-muted">Unsaved changes</span>}
        {sent && !p.locked && !editing ? (
          <button type="button" className="btn" onClick={() => setEditing(true)}>
            <Pencil aria-hidden className="h-4 w-4" /> Edit lineup
          </button>
        ) : (
          <>
            {sent && editing && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setSlots(p.initial);
                  setEditing(false);
                  setAnnounce("Changes discarded. The published lineup is unchanged.");
                }}
              >
                Discard changes
              </button>
            )}
            <SubmitButton name="intent" value="publish">
              <Send aria-hidden className="h-4 w-4" />
              {p.published ? `Publish changes (v${p.published.version + 1})` : "Publish lineup"}
            </SubmitButton>
          </>
        )}
      </div>
      {sent && !p.locked && (
        <p className="text-sm text-muted">
          {editing
            ? "Nothing changes for players until you publish. Players who move are told their new line; anyone who already confirmed stays confirmed."
            : `Version ${p.published!.version} was sent to players to confirm, so it's locked. Edit it to make changes, or save a what-if draft.`}
        </p>
      )}
      {p.draft && (
        <p className="text-sm text-muted">
          You&apos;re editing the what-if draft “{p.draft.name}”. Publishing makes it the real lineup and notifies players.
        </p>
      )}

      {availableCount < totalSlots(p.format) && (
        <div className={cn("text-sm", plan.valid ? "text-muted" : "text-no")}>
          {availableCount} eligible player{availableCount === 1 ? "" : "s"} available.{" "}
          {plan.defaulted.length > 0 && <>If no one else answers, {plan.defaulted.join(", ")} will be defaulted (bottom-up). </>}
          {!plan.valid && <b>Fewer than {p.format.minPositions} positions won&apos;t count as a match.</b>}
        </div>
      )}

      <div className="grid gap-10 xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.3fr)_minmax(0,0.7fr)]">
        {/* Available roster */}
        <section aria-labelledby="roster-h" className="space-y-2">
          <h2 id="roster-h" className="h2">Players <span className="font-normal text-muted">{availableCount} available</span></h2>
          <div className="space-y-2">
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Search aria-hidden className="pointer-events-none absolute top-2.5 left-2.5 h-4 w-4 text-muted" />
                <label className="sr-only" htmlFor="roster-search">Search roster</label>
                <input id="roster-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" className="input pl-8" />
              </div>
              <label className="sr-only" htmlFor="roster-filter">Show</label>
              <select id="roster-filter" value={filter} onChange={(e) => setFilter(e.target.value as Filter)} className="input w-auto">
                <option value="available">Available</option>
                <option value="unanswered">Unanswered</option>
                <option value="all">Everyone</option>
              </select>
            </div>
            <p className="text-xs text-muted">
              Drag a player onto a court, or press a player then press a court. Eligible: NTRP {(p.teamLevel - 0.5).toFixed(1)} or {p.teamLevel.toFixed(1)}.
            </p>
            <ul className="space-y-1.5">
              {visible.map((c) => (
                <li key={c.personId}>
                  <PlayerCard
                    c={c}
                    eligible={eligible(c)}
                    picked={picked === c.personId}
                    onPick={() => setPicked((x) => (x === c.personId ? null : c.personId))}
                    draggable={!frozen}
                  />
                </li>
              ))}
              {!visible.length && <li className="py-3 text-center text-sm text-muted">No players match.</li>}
            </ul>
            {benched.length > 0 && filter !== "all" && (
              <p className="text-xs text-muted">{benched.length} more not shown (unavailable or no answer). Switch to “Everyone” to see them.</p>
            )}
          </div>
        </section>

        {/* Courts */}
        <section aria-labelledby="courts-h" className="space-y-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="courts-h" className="h2">Courts</h2>
            <span className={cn("text-sm", errors.length ? "text-no" : "text-muted")}>
              {filled} of {keys.length} spots filled · {errors.length ? `${errors.length} rule problem${errors.length === 1 ? "" : "s"}` : "eligibility checks pass"}
            </span>
          </div>
          <div className="border-t border-line">
            {p.format.lines.map((line, i) => {
              const n = playersPerLine(line);
              const lineKeys = Array.from({ length: n }, (_, j) => `${line.key}-${j + 1}`);
              const ps = lineKeys.map((k) => (slots[k] ? byId.get(slots[k]!) : undefined));
              const combined = n === 2 && ps.every((x) => x?.ntrp != null) ? ps.reduce((s, x) => s + (x!.ntrp ?? 0), 0) : null;
              const sideNote = n === 2 && ps[0] && ps[1] ? pairSideNote(ps[0], ps[1]) : null;
              return (
                <div key={line.key} className="grid grid-cols-[2.75rem_minmax(0,1fr)] items-start gap-2 border-b border-line py-3">
                  <div className="pt-2.5 leading-tight">
                    <span className="block font-semibold">{line.key}</span>
                    <span className="block text-xs text-muted">Court {i + 1}</span>
                  </div>
                  <div>
                  <div className={cn("grid gap-2", n === 2 && "sm:grid-cols-2")}>
                    {lineKeys.map((k) => (
                      <Slot
                        key={k}
                        k={k}
                        label={`${line.key}${n === 2 ? ` partner ${k.slice(-1)}` : ""}`}
                        player={slots[k] ? byId.get(slots[k]!) : undefined}
                        conf={slots[k] ? p.confirmations[`${k}:${slots[k]}`] : undefined}
                        picked={picked}
                        locked={frozen}
                        onDrop={(pid) => assign(pid, k)}
                        onClear={() => clear(k)}
                        onPickFilled={() => setPicked(slots[k] ?? null)}
                      />
                    ))}
                  </div>
                  {(combined != null || sideNote) && (
                    <p className="mt-1.5 text-xs text-muted">
                      {[combined != null ? `Combined NTRP ${combined.toFixed(1)}` : null, sideNote].filter(Boolean).join(" · ")}
                    </p>
                  )}
                  </div>
                </div>
              );
            })}
            {issues.length > 0 && (
              <ul className="space-y-1 pt-3 text-sm">
                {issues.map((i, n) => (
                  <li key={n} className={i.level === "error" ? "text-no" : "text-muted"}>
                    {i.message}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        {/* Scouting (server-rendered) */}
        <section aria-labelledby="scout-h" className="space-y-2">
          <h2 id="scout-h" className="sr-only">Notes on {p.opponent}</h2>
          {p.scouting}
        </section>
      </div>

      <p className="text-xs text-muted">
        Publishing texts each player their line and partner with a confirm link. After that, only players whose spot changed hear about it again.
      </p>
      <ScoreSheet {...p} slots={slots} />
    </ActionForm>
  );
}

function PlayerCard({
  c,
  eligible,
  picked,
  onPick,
  draggable,
}: {
  c: BuilderPlayer;
  eligible: boolean;
  picked: boolean;
  onPick: () => void;
  draggable: boolean;
}) {
  return (
    <button
      type="button"
      draggable={draggable}
      onDragStart={(e) => {
        e.dataTransfer.setData("text/plain", c.personId);
        e.dataTransfer.effectAllowed = "move";
      }}
      onClick={onPick}
      aria-pressed={picked}
      aria-label={`${c.name}, ${formatNtrp(c.ntrp, c.ratingType)}${playStyleShort(c) ? `, ${playStyleShort(c)}` : ""}${eligible ? "" : ", not eligible"}. ${picked ? "Selected. Now choose a court." : "Select to place on a court."}`}
      className={cn(
        "flex w-full items-center gap-2 rounded-lg border px-2 py-2 text-left",
        picked ? "border-foreground bg-subtle ring-1 ring-foreground" : "border-transparent hover:border-line hover:bg-subtle",
        !eligible && "opacity-60",
      )}
    >
      <GripVertical aria-hidden className="h-4 w-4 shrink-0 cursor-grab text-muted/60" />
      <span className="min-w-0 flex-1">
        <span className={cn("block truncate text-sm font-medium", !eligible && "line-through")}>{c.name}</span>
        <span className="block truncate text-xs text-muted">
          NTRP {formatNtrp(c.ntrp, c.ratingType)}
          {c.utr != null ? ` · UTR ${c.utr.toFixed(2)}` : ""} · S: {c.singles}, D: {c.doubles}
          {c.stageRequired != null ? ` · ${c.stageQualifying ?? 0}/${c.stageRequired} qual.` : ""}
        </span>
        {playStyleShort(c) && <span className="block truncate text-xs text-muted">{playStyleShort(c)}</span>}
      </span>
      <AnswerBadge answer={c.answer} />
    </button>
  );
}

function Slot({
  k,
  label,
  player,
  conf,
  picked,
  locked,
  onDrop,
  onClear,
  onPickFilled,
}: {
  k: string;
  label: string;
  player?: BuilderPlayer;
  conf?: "pending" | "confirmed" | "declined";
  picked: string | null;
  locked: boolean;
  onDrop: (pid: string) => void;
  onClear: () => void;
  onPickFilled: () => void;
}) {
  const [over, setOver] = useState(false);
  const dropProps = {
    onDragOver: (e: React.DragEvent) => {
      if (locked) return;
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
    return (
      <button
        type="button"
        {...dropProps}
        disabled={locked}
        onClick={() => picked && onDrop(picked)}
        aria-label={picked ? `Place selected player at ${label}` : `${label} is empty. Select a player first.`}
        className={cn(
          "flex min-h-11 w-full items-center justify-center rounded-lg border border-dashed px-3 text-sm",
          over || picked ? "border-foreground bg-subtle text-foreground" : "border-line text-muted",
        )}
      >
        {picked ? "Place here" : "Open"}
      </button>
    );
  }
  return (
    <div
      {...dropProps}
      draggable={!locked}
      onDragStart={(e) => {
        e.dataTransfer.setData("text/plain", player.personId);
      }}
      className={cn(
        "flex min-h-11 items-center gap-2 rounded-lg border bg-subtle px-2.5 py-1.5",
        over ? "border-foreground" : player.answer === "no" ? "border-no" : "border-transparent",
      )}
      data-slot={k}
    >
      <button
        type="button"
        onClick={() => (picked && picked !== player.personId ? onDrop(picked) : onPickFilled())}
        className="flex min-w-0 flex-1 items-center gap-2 text-left"
        aria-label={picked && picked !== player.personId ? `Swap selected player into ${label}` : `${player.name}${playStyleShort(player) ? `, ${playStyleShort(player)}` : ""}, at ${label}. Select to move.`}
      >
        <span className="min-w-0">
          <span className="block truncate text-sm font-medium">{player.name}</span>
          <span className="block truncate text-xs text-muted">
            {formatNtrp(player.ntrp, player.ratingType)}
            {player.utr != null ? ` · UTR ${player.utr.toFixed(2)}` : ""}
          </span>
          {playStyleShort(player) && <span className="block truncate text-xs text-muted">{playStyleShort(player)}</span>}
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
        </span>
      </button>
      {!locked && (
        <button type="button" onClick={onClear} className="rounded p-1 text-muted hover:bg-card hover:text-foreground" aria-label={`Remove ${player.name} from ${label}`}>
          <X aria-hidden className="h-4 w-4" />
        </button>
      )}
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
          <p className="muted">Enter this lineup on the official score sheet at the start of the match.</p>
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
