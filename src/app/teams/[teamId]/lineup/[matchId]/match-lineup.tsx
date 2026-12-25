import Link from "next/link";
import { notFound } from "next/navigation";
import { format } from "date-fns";
import { ChevronLeft, ChevronRight, Trash2 } from "lucide-react";
import { getDb } from "@/db";
import { LINE_COMPLETIONS } from "@/db/schema";
import { LINE_COMPLETION_LABEL, STAGE_LABEL } from "@/lib/championship-rules";
import { effectiveCompletion } from "@/lib/eligibility";
import { lineupDrafts, lineupNoticeStatus, lineupReviewKey, savedSlots } from "@/lib/lineup-service";
import { availableSubs, matchContext, rosterWithAnswers, withSuggestedSub } from "@/lib/match-context";
import { deliverySummary } from "@/lib/messaging/outcomes";
import { settingsOf } from "@/lib/availability";
import { getSeason, getTeam } from "@/lib/team-data";
import { courtOf } from "@/lib/preferences";
import { headToHead, matchOutcome, teamStats } from "@/lib/stats";
import { inTz, longWhen, scheduleWindowWarning, shortWhen, ymd } from "@/lib/time";
import { formatNtrp } from "@/lib/usta";
import type { Slots } from "@/lib/lineup";
import { countedMatches } from "@/lib/season";
import { ActionForm, SubmitButton } from "@/components/forms";
import { AnswerBadge, cn } from "@/components/kit";
import { ParisCat } from "@/components/paris-cat";
import { SavedInput, SavedSelect } from "@/components/saved-field";
import { deleteDraftAction, retryLineupNoticesAction, saveResultsAction } from "@/app/actions";
import { LineupBuilder } from "./builder";
import { captainOrRedirect } from "@/lib/auth";

/** One match's lineup, results and answers. The Lineups tab shows the next match's; the rest have their own page. */
export async function MatchLineup({ teamId, matchId, draftId, suggested }: {
  teamId: string;
  matchId: string;
  draftId?: string | string[];
  /** From a sub's button in an email about someone dropping out. */
  suggested?: { spot?: string | string[]; sub?: string | string[] };
}) {
  // Both pages check access through this, before anything is read.
  const user = await captainOrRedirect(teamId);
  const db = await getDb();
  // The match id comes from the address, so each of these finds it through the team.
  const [t, season, roster, notices, drafts] = await Promise.all([
    getTeam(teamId),
    getSeason(teamId),
    rosterWithAnswers(db, teamId, matchId),
    lineupNoticeStatus(db, teamId, matchId),
    lineupDrafts(db, teamId, matchId),
  ]);
  const m = season.events.find((e) => e.id === matchId && e.kind === "match");
  if (!t || !m) notFound();
  const ctx = matchContext({ match: m, team: t, season, roster });
  const fmt = ctx.format;
  const stats = teamStats(season, fmt);
  const subs = ctx.lineup?.publishedAt ? availableSubs(ctx) : [];
  const tz = t.timezone;
  const s = settingsOf(t);
  const now = new Date();

  const matches = countedMatches(season);
  const idx = matches.findIndex((x) => x.id === m.id);
  const prev = idx > 0 ? matches[idx - 1] : undefined;
  const next = idx >= 0 && idx < matches.length - 1 ? matches[idx + 1] : undefined;
  const draft = drafts.find((d) => d.id === draftId) ?? null;
  // Someone who left the team can't be saved back in, so their spot is really open.
  const onRoster = new Set(ctx.candidates.map((c) => c.personId));
  const rostered = (slots: Slots): Slots => Object.fromEntries(Object.entries(slots).filter(([, id]) => id && onRoster.has(id)));
  const initial = rostered(draft ? draft.slots : ctx.slots);
  const confirmations: Record<string, "pending" | "confirmed" | "declined"> = {};
  for (const r of ctx.slotRows) if (r.notifiedVersion != null) confirmations[`${r.line}-${r.position}:${r.personId}`] = r.confirmation;
  const myResults = stats.perMatch.find((x) => x.match.id === m.id);
  const outcome = myResults?.outcome ?? matchOutcome(fmt, []);
  const locked = outcome.entered > 0;
  // Only fills in the builder. Nothing is saved until the captain publishes.
  const withSub = suggested && !draft && !locked ? withSuggestedSub(ctx, suggested) : null;
  const utrOf = new Map(ctx.candidates.map((c) => [c.personId, c.utr]));
  const rec = (pid: string, kind: "singles" | "doubles") => {
    const r = stats.players.get(pid)?.[kind];
    return r ? `${r.w}-${r.l}` : "0-0";
  };
  const players = ctx.candidates.map((c) => ({
    personId: c.personId,
    reachable: c.reachable,
    name: c.name,
    ntrp: c.ntrp,
    ratingType: c.ratingType,
    prefers: c.prefers,
    hand: c.hand,
    courtSide: c.courtSide,
    answer: c.answer,
    matchesPlayed: c.matchesPlayed,
    ustaExpires: c.ustaExpires,
    onTennisLink: c.onTennisLink,
    eligibilityStatus: c.eligibilityStatus,
    stageQualifying: c.stageQualifying,
    stageRequired: c.stageRequired,
    utr: c.utr,
    singles: rec(c.personId, "singles"),
    doubles: rec(c.personId, "doubles"),
    note: c.note,
  }));
  const singles = fmt.lines.filter((l) => l.type === "singles").length;
  const doubles = fmt.lines.length - singles;
  const h2h = headToHead(stats.perMatch, m.opponent, m.startsAt);
  const lineupAvg = (() => {
    const ids = Object.values(initial).filter((x): x is string => !!x);
    const ntrps = ids.map((id) => players.find((p) => p.personId === id)?.ntrp).filter((x): x is number => x != null);
    const u = ids.map((id) => utrOf.get(id)).filter((x): x is number => x != null);
    return { ntrp: ntrps.length ? ntrps.reduce((a, b) => a + b, 0) / ntrps.length : null, utr: u.length ? u.reduce((a, b) => a + b, 0) / u.length : null, utrCount: u.length };
  })();
  const warn = scheduleWindowWarning(m.startsAt, tz);
  const base = `/teams/${teamId}/lineup/${m.id}`;

  const scouting = (
    <div className="space-y-8 text-sm">
      <section>
        <h3 className="h2 mb-1">This lineup</h3>
        <dl className="divide-y divide-line">
          <div className="flex justify-between py-2">
            <dt className="text-muted">Average NTRP</dt>
            <dd>{lineupAvg.ntrp != null ? lineupAvg.ntrp.toFixed(2) : "–"}</dd>
          </div>
          {lineupAvg.utr != null && (
            <div className="flex justify-between py-2">
              <dt className="text-muted">Average UTR</dt>
              <dd>
                {lineupAvg.utr.toFixed(2)} <span className="text-muted">({lineupAvg.utrCount} rated)</span>
              </dd>
            </div>
          )}
        </dl>
      </section>
      <section>
        <h3 className="h2 mb-1">Against {m.opponent}</h3>
        {h2h.length ? (
          <ul className="divide-y divide-line">
            {h2h.map((x) => (
              <li key={x.match.id} className="flex justify-between gap-2 py-2">
                <span>{shortWhen(x.match.startsAt, tz)}</span>
                <span className={x.outcome.result === "L" ? "text-no" : ""}>
                  {x.outcome.result === "W" ? "Won" : x.outcome.result === "L" ? "Lost" : "–"} {x.outcome.won}–{x.outcome.lost}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted">First time playing them this season</p>
        )}
      </section>
      {subs.length > 0 && (
        <section>
          <h3 className="h2">Available subs</h3>
          <ul className="mt-1">{subs.map((x) => <li key={x.personId}>{x.name}</li>)}</ul>
        </section>
      )}
    </div>
  );

  return (
    // The Lineups tab moves on to another match by itself. Nothing typed or shown for this one may carry over.
    <div key={m.id} className="space-y-8">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-muted">
            {format(inTz(m.startsAt, tz), "EEEE, MMMM d 'at' h:mm a")}
            {ctx.lineup?.publishedAt ? ` · Published v${ctx.lineup.version}, ${shortWhen(ctx.lineup.publishedAt, tz)}` : ""}
          </p>
          <h1 className="h1 mt-1">Lineup vs {m.opponent}</h1>
          <p className="mt-1 text-muted">
            {[m.stage !== "local" ? STAGE_LABEL[m.stage] : null, m.homeAway === "home" ? "Home" : "Away", m.venue, `${singles} singles, ${doubles} doubles`].filter(Boolean).join(" · ")}
          </p>
          {warn && <p className="mt-1 text-sm text-no">{warn}</p>}
        </div>
        <nav aria-label="Other matches" className="flex gap-2">
          {prev ? (
            <Link href={`/teams/${teamId}/lineup/${prev.id}`} className="btn px-2.5" aria-label={`Previous match: ${shortWhen(prev.startsAt, tz)} vs ${prev.opponent}`} title={`${shortWhen(prev.startsAt, tz)} vs ${prev.opponent}`}>
              <ChevronLeft aria-hidden className="h-4 w-4" />
            </Link>
          ) : (
            <span className="btn px-2.5 opacity-40" aria-disabled>
              <ChevronLeft aria-hidden className="h-4 w-4" />
            </span>
          )}
          {next ? (
            <Link href={`/teams/${teamId}/lineup/${next.id}`} className="btn px-2.5" aria-label={`Next match: ${shortWhen(next.startsAt, tz)} vs ${next.opponent}`} title={`${shortWhen(next.startsAt, tz)} vs ${next.opponent}`}>
              <ChevronRight aria-hidden className="h-4 w-4" />
            </Link>
          ) : (
            <span className="btn px-2.5 opacity-40" aria-disabled>
              <ChevronRight aria-hidden className="h-4 w-4" />
            </span>
          )}
        </nav>
      </header>

      {m.status !== "cancelled" && m.startsAt <= now && (
        <section id="results" className="@container card space-y-3 lg:scroll-mt-36" aria-labelledby="results-h">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="results-h" className="h2">Results <span className="font-normal text-muted lg:sr-only">vs {m.opponent} · {shortWhen(m.startsAt, tz)}</span></h2>
            {outcome.result && <span className={cn("text-sm font-semibold", outcome.result === "L" && "text-no")}>{outcome.result === "W" ? "Won" : "Lost"} {outcome.won}–{outcome.lost}</span>}
          </div>
          {!ctx.lineup?.publishedAt ? (
            <p className="muted">Publish the lineup that played before entering results so scores credit to the right players</p>
          ) : (
            <ActionForm action={saveResultsAction} className="space-y-3">
              <input type="hidden" name="teamId" value={teamId} />
              <input type="hidden" name="matchId" value={m.id} />
              <div className="divide-y divide-line text-sm">
                {fmt.lines.map((l, i) => {
                  const r = myResults?.results.find((x) => x.line === l.key);
                  const comp = r ? effectiveCompletion(r) : "completed";
                  const names = ctx.slotRows.filter((x) => x.line === l.key).sort((a, b) => a.position - b.position).map((x) => ctx.candidates.find((c) => c.personId === x.personId)?.name ?? "?");
                  const label = cn("label", i > 0 && "@min-[44rem]:sr-only");
                  return (
                    <div key={l.key} className="grid grid-cols-1 items-end gap-2 py-3 @min-[20rem]:grid-cols-2 @min-[32rem]:grid-cols-3 @min-[44rem]:grid-cols-[1fr_10rem_11rem_9rem]">
                      <div className="col-span-full flex items-baseline gap-3 @min-[44rem]:col-span-1 @min-[44rem]:pb-2.5">
                        <strong>{l.key}</strong>
                        <input type="hidden" name="line" value={l.key} />
                        {names.join(" / ") || <span className="text-muted">(no players)</span>}
                      </div>
                      <label>
                        <span className={label}>Outcome</span>
                        <SavedSelect name={`outcome:${l.key}`} saved={r?.outcome ?? ""} className="input" aria-label={`${l.key} outcome`}>
                          <option value="">Not entered</option>
                          <option value="won">Won</option>
                          <option value="lost">Lost</option>
                        </SavedSelect>
                      </label>
                      <label>
                        <span className={label}>Score</span>
                        <SavedInput name={`score:${l.key}`} saved={r?.score ?? ""} placeholder="6-3 4-6 10-8" className="input" aria-label={`${l.key} score`} />
                      </label>
                      <label className="@min-[20rem]:@max-[32rem]:col-span-full">
                        <span className={label}>Finish</span>
                        <SavedSelect name={`completion:${l.key}`} saved={comp} className="input" aria-label={`${l.key} finish`}>
                          {LINE_COMPLETIONS.map((c) => (
                            <option key={c} value={c}>{LINE_COMPLETION_LABEL[c]}</option>
                          ))}
                        </SavedSelect>
                      </label>
                    </div>
                  );
                })}
              </div>
              <SubmitButton>Save results</SubmitButton>
              <p className="text-xs text-muted">Saving results locks the lineup</p>
            </ActionForm>
          )}
        </section>
      )}

      {notices && notices.rows.some((r) => r.status === "failed" || r.status === "unknown") && (
        <section className="group-box space-y-2 py-3 text-sm" aria-label="Lineup messages">
          <p>
            <span className="font-medium">Lineup messages for v{notices.version}:</span> {deliverySummary(notices.rows.map((r) => r.status))}
          </p>
          {notices.rows.some((r) => r.status === "failed") && (
            <p className="text-no">Not delivered to {notices.rows.filter((r) => r.status === "failed").map((r) => r.name).join(", ")} (check their contact details, then resend)</p>
          )}
          {notices.rows.some((r) => r.status === "unknown") && (
            <p className="text-muted">
              Unconfirmed for {notices.rows.filter((r) => r.status === "unknown").map((r) => r.name).join(", ")} — these may already have gone out, so they aren&apos;t resent automatically
            </p>
          )}
          {notices.rows.some((r) => r.status === "failed") && m.startsAt > now && m.status === "scheduled" && (
            <ActionForm action={retryLineupNoticesAction}>
              <input type="hidden" name="teamId" value={teamId} />
              <input type="hidden" name="matchId" value={m.id} />
              <input type="hidden" name="version" value={notices.version} />
              <SubmitButton>Resend failed messages</SubmitButton>
            </ActionForm>
          )}
        </section>
      )}

      {drafts.length > 0 && (
        <nav aria-label="Lineup drafts" className="flex flex-wrap items-center gap-1">
          <Link href={base} aria-current={!draft ? "page" : undefined} className={cn("rounded-full px-3 py-1.5 text-sm font-medium pointer-coarse:py-3", !draft ? "bg-subtle text-foreground" : "text-muted hover:text-foreground")}>
            {ctx.lineup?.publishedAt ? "Published lineup" : "Working lineup"}
          </Link>
          {drafts.map((d) => (
            <span key={d.id} className="flex items-center">
              <Link href={`${base}?draft=${d.id}`} aria-current={draft?.id === d.id ? "page" : undefined} className={cn("rounded-full px-3 py-1.5 text-sm font-medium pointer-coarse:py-3", draft?.id === d.id ? "bg-subtle text-foreground" : "text-muted hover:text-foreground")}>
                {d.name}
              </Link>
              {draft?.id === d.id && (
                <form action={deleteDraftAction}>
                  <input type="hidden" name="teamId" value={teamId} />
                  <input type="hidden" name="matchId" value={m.id} />
                  <input type="hidden" name="draftId" value={d.id} />
                  <button className="grid size-8 place-items-center rounded-full text-muted hover:text-no pointer-coarse:size-11" aria-label={`Delete draft ${d.name}`}>
                    <Trash2 aria-hidden className="h-3.5 w-3.5" />
                  </button>
                </form>
              )}
            </span>
          ))}
        </nav>
      )}

      {withSub && "problem" in withSub && <p role="status" className="muted">{withSub.problem}</p>}

      <LineupBuilder
        key={draft?.id ?? ""}
        teamId={teamId}
        matchId={m.id}
        teamName={t.name}
        teamLevel={t.level}
        opponent={m.opponent}
        when={longWhen(m.startsAt, tz)}
        venue={m.venue}
        matchDate={ymd(m.startsAt, tz)}
        matchStage={m.stage}
        championshipRules={ctx.rules}
        matchFee={s.matchFee}
        format={fmt}
        players={players}
        initial={initial}
        suggested={withSub && "slots" in withSub ? rostered(withSub.slots) : null}
        reviewKey={lineupReviewKey(ctx)}
        lineupRevision={ctx.lineup?.revision ?? 0}
        draft={draft ? { id: draft.id, name: draft.name, revision: draft.revision } : null}
        confirmations={draft ? {} : confirmations}
        published={ctx.lineup?.publishedAt ? { version: ctx.lineup.version } : null}
        saved={savedSlots(ctx.slotRows)}
        locked={locked && !draft}
        scouting={scouting}
      />

      <details className="border-t border-line pt-4">
        <summary className="h2 cursor-pointer">Everyone&apos;s answers ({ctx.candidates.length})</summary>
        <div className="mt-3 space-y-3">
        <ul className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2 lg:grid-cols-3">
          {ctx.candidates.map((c) => (
            <li key={c.personId} className="flex items-start justify-between gap-2 border-b border-line py-1.5">
              <div className="min-w-0">
                <div>{c.name} <span className="text-xs text-muted">{formatNtrp(c.ntrp, c.ratingType)}</span></div>
                {c.note && <div className="text-xs text-muted">“{c.note}”</div>}
                {c.answeredAt && <div className="text-xs text-muted">by {c.source === "sms" ? "text" : c.source} {shortWhen(c.answeredAt, tz)}</div>}
              </div>
              <AnswerBadge answer={c.answer} />
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <Link href={`/teams/${teamId}/availability?event=${m.id}`} className="text-sm underline underline-offset-4">Follow up on availability</Link>
          <ParisCat court={courtOf(user)} pose="peek" />
        </div>
        </div>
      </details>
    </div>
  );
}
