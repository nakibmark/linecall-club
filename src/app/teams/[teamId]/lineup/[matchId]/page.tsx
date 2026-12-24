import type { Metadata } from "next";
import { io } from "next/cache";
import Link from "next/link";
import { notFound } from "next/navigation";
import { asc, eq } from "drizzle-orm";
import { format } from "date-fns";
import { ChevronLeft, ChevronRight, Trash2 } from "lucide-react";
import { getDb } from "@/db";
import { LINE_COMPLETIONS, lineupDraft } from "@/db/schema";
import { LINE_COMPLETION_LABEL, STAGE_LABEL } from "@/lib/championship-rules";
import { effectiveCompletion } from "@/lib/eligibility";
import { lineupNoticeStatus, lineupReviewKey, loadMatchContext, savedSlots } from "@/lib/lineup-service";
import { deliverySummary } from "@/lib/messaging/outcomes";
import { availableSubs, settingsOf } from "@/lib/availability";
import { getEvents, getTeamStats } from "@/lib/team-data";
import { teamPageTitle } from "@/lib/page-title";
import { courtOf } from "@/lib/preferences";
import { headToHead, matchOutcome } from "@/lib/stats";
import { inTz, longWhen, scheduleWindowWarning, shortWhen, ymd } from "@/lib/time";
import { formatNtrp } from "@/lib/usta";
import type { Slots } from "@/lib/lineup";
import { ActionForm, SubmitButton } from "@/components/forms";
import { AnswerBadge, cn } from "@/components/kit";
import { ParisCat } from "@/components/paris-cat";
import { ScrollableTable } from "@/components/scrollable-table";
import { deleteDraftAction, retryLineupNoticesAction, saveResultsAction } from "@/app/actions";
import { LineupBuilder } from "./builder";
import { captainOrRedirect } from "@/lib/auth";

// Hold the current tab until this one is ready; see "No flash of skeleton" in docs/design.md.
export const instant = false;

export async function generateMetadata({ params }: PageProps<"/teams/[teamId]/lineup/[matchId]">): Promise<Metadata> {
  const { teamId, matchId } = await params;
  return teamPageTitle(params, async () => {
    const m = (await getEvents(teamId)).find((e) => e.id === matchId);
    return m ? `Lineup vs ${m.opponent}` : null;
  });
}

export default async function LineupPage({ params, searchParams }: PageProps<"/teams/[teamId]/lineup/[matchId]">) {
  await io();
  const { teamId, matchId } = await params;
  // Each page checks access itself: with Partial Prerendering the layout and
  // the page render in parallel, so the layout's check alone doesn't stop the
  // page's data from streaming.
  const user = await captainOrRedirect(teamId);
  const sp = await searchParams;
  const db = await getDb();
  const ctx = await loadMatchContext(db, matchId);
  if (!ctx || ctx.team.id !== teamId || ctx.match.kind !== "match") notFound();
  const { match: m, team: t, format: fmt } = ctx;
  const tz = t.timezone;
  const s = settingsOf(t);
  const now = new Date();

  const [notices, events, drafts, stats, subs] = await Promise.all([
    lineupNoticeStatus(db, m.id),
    getEvents(teamId),
    db.select().from(lineupDraft).where(eq(lineupDraft.matchId, m.id)).orderBy(asc(lineupDraft.updatedAt)),
    getTeamStats(teamId),
    ctx.lineup?.publishedAt ? availableSubs(db, m) : [],
  ]);
  const matches = events.filter((e) => e.kind === "match" && e.status !== "cancelled");
  const idx = matches.findIndex((x) => x.id === m.id);
  const prev = idx > 0 ? matches[idx - 1] : undefined;
  const next = idx >= 0 && idx < matches.length - 1 ? matches[idx + 1] : undefined;
  const draft = drafts.find((d) => d.id === sp.draft) ?? null;
  // Someone who left the team can't be saved back in, so their spot is really open.
  const onRoster = new Set(ctx.candidates.map((c) => c.personId));
  const initial: Slots = Object.fromEntries(Object.entries(draft ? draft.slots : ctx.slots).filter(([, id]) => id && onRoster.has(id)));
  const confirmations: Record<string, "pending" | "confirmed" | "declined"> = {};
  for (const r of ctx.slotRows) if (r.notifiedVersion != null) confirmations[`${r.line}-${r.position}:${r.personId}`] = r.confirmation;
  const myResults = stats.perMatch.find((x) => x.match.id === m.id);
  const outcome = myResults?.outcome ?? matchOutcome(fmt, []);
  const locked = outcome.entered > 0;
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
          <p className="text-muted">Available, not in the lineup</p>
          <ul className="mt-1">{subs.map((x) => <li key={x.id}>{x.name}</li>)}</ul>
        </section>
      )}
    </div>
  );

  return (
    <div className="space-y-8">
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

      <LineupBuilder
        key={`${m.id}:${draft?.id ?? ""}`}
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

      {m.startsAt <= now && (
      <section id="results" className="card space-y-3" aria-labelledby="results-h">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="results-h" className="h2">Results</h2>
          {outcome.result && <span className={cn("text-sm font-semibold", outcome.result === "L" && "text-no")}>{outcome.result === "W" ? "Won" : "Lost"} {outcome.won}–{outcome.lost}</span>}
        </div>
        {!ctx.lineup?.publishedAt ? (
          <p className="muted">Publish the lineup that played before entering results so scores credit to the right players</p>
        ) : (
          <ActionForm action={saveResultsAction} className="space-y-3">
            <input type="hidden" name="teamId" value={teamId} />
            <input type="hidden" name="matchId" value={m.id} />
            <ScrollableTable>
              <table className="w-full text-sm">
                <thead className="table-head">
                  <tr>
                    <th scope="col" className="sticky-col py-2 pr-3">Line</th>
                    <th scope="col" className="px-3 py-2">Players</th>
                    <th scope="col" className="px-3 py-2">Outcome</th>
                    <th scope="col" className="px-3 py-2">Score</th>
                    <th scope="col" className="px-3 py-2">Finish</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {fmt.lines.map((l) => {
                    const r = myResults?.results.find((x) => x.line === l.key);
                    const comp = r ? effectiveCompletion(r) : "completed";
                    const names = ctx.slotRows.filter((x) => x.line === l.key).sort((a, b) => a.position - b.position).map((x) => ctx.candidates.find((c) => c.personId === x.personId)?.name ?? "?");
                    return (
                      <tr key={l.key}>
                        <th scope="row" className="sticky-col py-2 pr-3 text-left">
                          {l.key}
                          <input type="hidden" name="line" value={l.key} />
                        </th>
                        <td className="px-3 py-2">{names.join(" / ") || <span className="text-muted">(no players)</span>}</td>
                        <td className="px-3 py-2">
                          <select name={`outcome:${l.key}`} defaultValue={r?.outcome ?? ""} className="input w-auto" aria-label={`${l.key} outcome`}>
                            <option value="">Not entered</option>
                            <option value="won">Won</option>
                            <option value="lost">Lost</option>
                          </select>
                        </td>
                        <td className="px-3 py-2">
                          <input name={`score:${l.key}`} defaultValue={r?.score ?? ""} placeholder="6-3 4-6 10-8" className="input w-40" aria-label={`${l.key} score`} />
                        </td>
                        <td className="px-3 py-2">
                          <select name={`completion:${l.key}`} defaultValue={comp} className="input w-auto" aria-label={`${l.key} finish`}>
                            {LINE_COMPLETIONS.map((c) => (
                              <option key={c} value={c}>{LINE_COMPLETION_LABEL[c]}</option>
                            ))}
                          </select>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </ScrollableTable>
            <SubmitButton>Save results</SubmitButton>
            <p className="text-xs text-muted">Retired matches count for both players, won defaults count as defaults received, and entering results locks the lineup</p>
          </ActionForm>
        )}
      </section>
      )}
    </div>
  );
}
