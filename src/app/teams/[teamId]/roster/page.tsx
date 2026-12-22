import { Suspense } from "react";
import RosterLoading from "./loading";
import { io } from "next/cache";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Download, Mail, MessageSquare, Phone, Plus } from "lucide-react";
import { getDb } from "@/db";
import { ELIGIBILITY_STATUSES } from "@/db/schema";
import { getEventData, getEvents, getRoster, getTeam, getTeamStats } from "@/lib/team-data";
import { ELIGIBILITY_STATUS_LABEL } from "@/lib/championship-rules";
import { type StageEligibility, teamChampionshipEligibility } from "@/lib/eligibility";
import { rosterFlags, rosterRow } from "@/lib/roster";
import { formatNtrp } from "@/lib/usta";
import { eventName } from "@/lib/events";
import { handLabel, sideLabel } from "@/lib/play-style";
import { shortWhen, ymd } from "@/lib/time";
import { ActionForm, SubmitButton } from "@/components/forms";
import { Badge, EmptyState, PageHeader, cn } from "@/components/kit";
import { addPlayerAction, addRosterAction, saveNotesAction, updateMemberAction } from "@/app/actions";
import { ProfileNav } from "./profile-nav";
import { RosterTable } from "./roster-table";
import { canEditContact } from "@/lib/people";
import { captainOrRedirect } from "@/lib/auth";

type RosterProps = PageProps<"/teams/[teamId]/roster">;

export default function RosterPage(props: RosterProps) {
  return (
    <Suspense fallback={<RosterLoading />}>
      <RosterContent {...props} />
    </Suspense>
  );
}

async function RosterContent({ params, searchParams }: RosterProps) {
  await io();
  const { teamId } = await params;
  // Each page checks access itself: with Partial Prerendering the layout and
  // the page render in parallel, so the layout's check alone doesn't stop the
  // page's data from streaming.
  await captainOrRedirect(teamId);
  const sp = await searchParams;
  const now = new Date();
  const db = await getDb();
  const [t, members, events] = await Promise.all([getTeam(teamId), getRoster(teamId), getEvents(teamId)]);
  if (!t) notFound();
  const today = ymd(now, t.timezone);
  const nextMatch = events.find((e) => e.kind === "match" && e.startsAt > now && e.status === "scheduled");
  const shown = (members.find((m) => m.person.id === sp.player) ?? members.find((m) => m.membership.active) ?? members[0])?.person;
  const [stats, champ, nextData, contactEditable] = await Promise.all([
    getTeamStats(teamId),
    teamChampionshipEligibility(db, t, now),
    getEventData(nextMatch ? [nextMatch.id] : []),
    shown ? canEditContact(db, teamId, shown) : true,
  ]);

  const enriched = members.map(({ person: p, membership: ms }) => {
    const eligibility = champ.players.get(p.id);
    const flags = rosterFlags(t, p, ms, {
      today,
      seasonEnd: champ.seasonEnd,
      played: eligibility?.districts.counts.qualifying ?? 0,
      required: eligibility?.districts.counts.required ?? champ.rules.districts.minMatches,
      upcoming: champ.upcomingByStage.local,
      eligibility,
    });
    return { p, ms, eligibility, flags, row: rosterRow(p, ms, stats.players.get(p.id), flags, eligibility) };
  });
  const active = enriched.filter((e) => e.ms.active);
  const levels = [...new Set(members.map((m) => (m.person.ntrp != null ? m.person.ntrp.toFixed(1) : null)).filter((x): x is string => !!x))].sort();
  const selected = enriched.find((e) => e.p.id === shown?.id);
  const contactLocked = !contactEditable;
  const ptab = sp.tab === "history" || sp.tab === "contact" ? sp.tab : "overview";
  const ntrps = active.map((e) => e.p.ntrp).filter((x): x is number => x != null);
  const utrs = active.map((e) => e.p.utr).filter((x): x is number => x != null);
  const yesNext = nextMatch ? nextData.answers.filter((a) => a.response === "yes" && active.some((e) => e.p.id === a.personId)).length : 0;
  const showAdd = sp.add === "1" || !members.length;

  return (
    <div className="space-y-10 [&_.btn]:border-muted/50">
      <PageHeader
        title="Roster & Stats"
        description="Player ratings, season performance, championship eligibility, history and private notes."
        actions={
          <>
            <Link href={`/teams/${teamId}/roster?add=1#add-players`} className="btn-primary">
              <Plus aria-hidden className="h-4 w-4" /> Add player to roster
            </Link>
            <a href={`/teams/${teamId}/roster/export`} className="btn" download>
              <Download aria-hidden className="h-4 w-4" /> Export stats (CSV)
            </a>
          </>
        }
      />

      <p className="-mt-6 text-muted">
        {[
          `${active.length} player${active.length === 1 ? "" : "s"}${enriched.length > active.length ? ` (${enriched.length - active.length} inactive)` : ""}`,
          stats.record.w + stats.record.l ? `season ${stats.record.w}–${stats.record.l}` : null,
          ntrps.length ? `average NTRP ${(ntrps.reduce((a, b) => a + b, 0) / ntrps.length).toFixed(2)}` : null,
          utrs.length ? `average UTR ${(utrs.reduce((a, b) => a + b, 0) / utrs.length).toFixed(2)}` : null,
          nextMatch ? `${yesNext} available ${shortWhen(nextMatch.startsAt, t.timezone)} ${eventName(nextMatch)}` : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>

      {showAdd && (
        <section id="add-players" className="group-box scroll-mt-24 grid gap-6 py-5 lg:grid-cols-2" aria-label="Add players">
          <ActionForm action={addPlayerAction} className="space-y-3" resetOnSuccess>
            <h2 className="h2">Add one player</h2>
            <input type="hidden" name="teamId" value={teamId} />
            <div className="grid gap-3 sm:grid-cols-2">
              <div><label className="label" htmlFor="np-name">Name</label><input id="np-name" name="name" required className="input" /></div>
              <div><label className="label" htmlFor="np-ntrp">NTRP</label><input id="np-ntrp" name="ntrp" placeholder="3.0C" className="input" /></div>
              <div><label className="label" htmlFor="np-phone">Mobile</label><input id="np-phone" name="phone" type="tel" className="input" /></div>
              <div><label className="label" htmlFor="np-email">Email</label><input id="np-email" name="email" type="email" className="input" /></div>
            </div>
            <SubmitButton>Add player</SubmitButton>
          </ActionForm>
          <ActionForm action={addRosterAction} className="space-y-3" resetOnSuccess>
            <h2 className="h2">Paste a roster</h2>
            <input type="hidden" name="teamId" value={teamId} />
            <p className="muted">One player per line: name, mobile, email and NTRP in any order. Copy straight from TeamReach or a spreadsheet.</p>
            <textarea name="roster" rows={5} className="input font-mono text-xs pointer-coarse:text-base" aria-label="Roster to paste" placeholder={"Dan Reyes, 860-555-0101, dan@example.com, 3.0C\nKevin Liu, 860-555-0104, 2.5C"} required />
            <SubmitButton>Add players</SubmitButton>
          </ActionForm>
        </section>
      )}

      {members.length ? (
        <>
        <div className="grid gap-10 2xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
          <section className="min-w-0" aria-labelledby="roster-h">
            <h2 id="roster-h" className="sr-only">Team roster</h2>
            <RosterTable rows={enriched.map((e) => e.row)} selectedId={selected?.p.id} teamId={teamId} levels={levels} />
          </section>

          {selected && (
            <aside id="player-detail" className="min-w-0 scroll-mt-24 space-y-5 xl:border-l xl:border-line xl:pl-10" aria-labelledby="profile-h">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <h2 id="profile-h" className="text-2xl font-semibold tracking-tight">{selected.p.name}</h2>
                  <div className="text-sm text-muted">
                    NTRP {formatNtrp(selected.p.ntrp, selected.p.ratingType)}
                    {selected.p.utr != null ? ` · UTR ${selected.p.utr.toFixed(2)}` : ""}
                    {selected.ms.eligibilityStatus !== "normal" ? ` · ${ELIGIBILITY_STATUS_LABEL[selected.ms.eligibilityStatus]}` : ""}
                  </div>
                  <div className="text-sm text-muted capitalize">
                    {selected.ms.role} · prefers {selected.ms.prefers}
                  </div>
                  <div className="text-sm text-muted">
                    {handLabel(selected.p.hand)} · {sideLabel(selected.p.courtSide)}
                  </div>
                </div>
                <Badge tone={selected.row.statusTone}>{selected.row.status}</Badge>
              </div>

              <ProfileNav playerUrl={`/teams/${teamId}/roster?player=${selected.p.id}`} active={ptab} />

              {ptab === "overview" && (
                <div className="space-y-4 text-sm">
                  <div>
                    <div className="font-semibold">Ratings &amp; season</div>
                    <ul className="mt-1 list-disc space-y-0.5 pl-5">
                      <li>NTRP: {formatNtrp(selected.p.ntrp, selected.p.ratingType)}</li>
                      <li>UTR: {selected.p.utr != null ? selected.p.utr.toFixed(2) : "not entered"}</li>
                      <li>
                        This season: {selected.row.total} ({selected.row.singles} singles, {selected.row.doubles} doubles
                        {selected.row.winPct != null ? ` · ${Math.round(selected.row.winPct * 100)}% wins` : ""})
                      </li>
                    </ul>
                  </div>

                  {selected.eligibility && (
                    <div className="border-t border-line pt-3">
                      <div className="font-semibold">Championship eligibility</div>
                      <dl className="mt-1.5 divide-y divide-line">
                        {(
                          [
                            ["Districts", selected.eligibility.districts],
                            ["Sectionals", selected.eligibility.sectionals],
                            ["Nationals", selected.eligibility.nationals],
                          ] as const
                        ).map(([label, st]) => (
                          <div key={label} className="py-2">
                            <div className="flex items-baseline justify-between gap-2">
                              <dt className="font-medium">{label}</dt>
                              <dd className={cn("text-right", stageTone(st))}>
                                {st.counts.qualifying}/{st.counts.required} · {st.label}
                              </dd>
                            </div>
                            <StageDetail st={st} />
                          </div>
                        ))}
                      </dl>
                    </div>
                  )}

                  {selected.flags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {selected.flags.map((f) => <Badge key={f.text} tone={f.tone}>{f.text}</Badge>)}
                    </div>
                  )}
                </div>
              )}
              {ptab === "history" &&
                ((stats.players.get(selected.p.id)?.history.length ?? 0) ? (
                  <ul className="divide-y divide-line text-sm">
                    {stats.players.get(selected.p.id)!.history.map((h, i) => (
                      <li key={i} className="flex items-center justify-between gap-2 py-1.5">
                        <span>
                          {shortWhen(h.match.startsAt, t.timezone)} {eventName(h.match)} · {h.line}
                          {h.partnerId ? ` with ${members.find((m) => m.person.id === h.partnerId)?.person.name ?? "?"}` : ""}
                        </span>
                        <span className={h.outcome === "won" ? "" : "text-no"}>
                          {h.outcome === "won" ? "W" : "L"} {h.score ?? ""}
                          {h.completion === "retired" ? " (Ret.)" : ""}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted">No results with {selected.p.name.split(" ")[0]} yet this season.</p>
                ))}
              {ptab === "contact" && (
                <div className="space-y-2 text-sm">
                  <div className="flex flex-wrap gap-2">
                    {selected.p.phone && (
                      <>
                        <a className="btn" href={`tel:${selected.p.phone}`}><Phone aria-hidden className="h-4 w-4" /> {selected.p.phone}</a>
                        <a className="btn" href={`sms:${selected.p.phone}`}><MessageSquare aria-hidden className="h-4 w-4" /> Text</a>
                      </>
                    )}
                    {selected.p.email && <a className="btn" href={`mailto:${selected.p.email}`}><Mail aria-hidden className="h-4 w-4" /> {selected.p.email}</a>}
                  </div>
                  <p className="text-muted">
                    Team messages go by {selected.p.channel === "sms" ? "text" : "email"}
                    {selected.p.smsOptOut ? " (opted out of texts)" : ""}. USTA membership expires {selected.ms.ustaExpires ?? "(not entered)"}.
                  </p>
                </div>
              )}

              <ActionForm key={selected.p.id} action={saveNotesAction} className="group-box space-y-2 py-4" keepValues>
                <input type="hidden" name="teamId" value={teamId} />
                <input type="hidden" name="personId" value={selected.p.id} />
                <label htmlFor="notes" className="flex items-center gap-1.5 text-sm font-semibold">
                  Captain&apos;s notes <span className="font-normal text-muted">(private, never shown to players)</span>
                </label>
                <textarea id="notes" name="notes" rows={4} defaultValue={selected.ms.notes ?? ""} className="input" placeholder="Strengths, preferred side, partners who work well, injuries…" />
                <SubmitButton className="btn">Save notes</SubmitButton>
              </ActionForm>

              <details className="border-t border-line pt-4">
                <summary className="btn">Edit profile info</summary>
                <ActionForm key={selected.p.id} action={updateMemberAction} className="mt-3 grid gap-3 sm:grid-cols-2">
                  <input type="hidden" name="teamId" value={teamId} />
                  <input type="hidden" name="personId" value={selected.p.id} />
                  <Field id="f-name" label="Name"><input id="f-name" name="name" defaultValue={selected.p.name} className="input" /></Field>
                  {contactLocked && (
                    <p className="muted sm:col-span-2">Contact details and delivery preferences are read-only for shared profiles and signed-in accounts.</p>
                  )}
                  <Field id="f-phone" label="Mobile"><input id="f-phone" disabled={contactLocked} name="phone" defaultValue={selected.p.phone ?? ""} className="input" /></Field>
                  <Field id="f-email" label="Email"><input id="f-email" disabled={contactLocked} name="email" defaultValue={selected.p.email ?? ""} className="input" /></Field>
                  <Field id="f-ntrp" label="NTRP">
                    <div className="flex gap-2">
                      <input id="f-ntrp" name="ntrp" defaultValue={selected.p.ntrp ?? ""} className="input" inputMode="decimal" />
                      <select name="ratingType" defaultValue={selected.p.ratingType ?? ""} className="input" aria-label="NTRP rating type">
                        <option value="">–</option><option value="C">C</option><option value="S">S</option><option value="A">A</option><option value="M">M</option><option value="T">T</option><option value="D">D</option>
                      </select>
                    </div>
                  </Field>
                  <Field id="f-utr" label="UTR"><input id="f-utr" name="utr" defaultValue={selected.p.utr ?? ""} className="input" inputMode="decimal" placeholder="e.g. 6.85" /></Field>
                  <Field id="f-elig" label="Eligibility standing">
                    <select id="f-elig" name="eligibilityStatus" defaultValue={selected.ms.eligibilityStatus} className="input">
                      {ELIGIBILITY_STATUSES.map((st) => (
                        <option key={st} value={st}>{ELIGIBILITY_STATUS_LABEL[st]}</option>
                      ))}
                    </select>
                  </Field>
                  <Field id="f-status" label="Status note"><input id="f-status" name="statusNote" defaultValue={selected.ms.statusNote ?? ""} className="input" placeholder="Injured (wrist)" /></Field>
                  <Field id="f-prefers" label="Prefers">
                    <select id="f-prefers" name="prefers" defaultValue={selected.ms.prefers} className="input">
                      <option value="either">Either</option><option value="singles">Singles</option><option value="doubles">Doubles</option>
                    </select>
                  </Field>
                  <Field id="f-hand" label="Hand">
                    <select id="f-hand" name="hand" defaultValue={selected.p.hand ?? ""} className="input">
                      <option value="">Not set</option><option value="right">Right</option><option value="left">Left</option>
                    </select>
                  </Field>
                  <Field id="f-side" label="Doubles side">
                    <select id="f-side" name="courtSide" defaultValue={selected.p.courtSide ?? ""} className="input">
                      <option value="">Not set</option><option value="deuce">Deuce</option><option value="ad">Ad</option><option value="both">Either side</option>
                    </select>
                  </Field>
                  <Field id="f-channel" label="Contact by">
                    <select id="f-channel" disabled={contactLocked} name="channel" defaultValue={selected.p.channel} className="input">
                      <option value="sms">Text</option><option value="email">Email</option>
                    </select>
                  </Field>
                  <Field id="f-role" label="Role">
                    <select id="f-role" name="role" defaultValue={selected.ms.role} className="input">
                      <option value="player">Player</option><option value="co-captain">Co-captain</option><option value="captain">Captain</option>
                    </select>
                  </Field>
                  <Field id="f-usta" label="USTA membership expires"><input id="f-usta" type="date" name="ustaExpires" defaultValue={selected.ms.ustaExpires ?? ""} className="input" /></Field>
                  <div className="flex flex-col justify-end gap-1 text-sm sm:col-span-2">
                    <label className="flex items-center gap-2"><input type="checkbox" name="onTennisLink" defaultChecked={selected.ms.onTennisLink} /> On the league roster</label>
                    <label className="flex items-center gap-2"><input type="checkbox" name="active" defaultChecked={selected.ms.active} /> Active on team</label>
                  </div>
                  <div className="sm:col-span-2"><SubmitButton className="btn-primary">Save profile</SubmitButton></div>
                </ActionForm>
              </details>
            </aside>
          )}
        </div>

        {active.length > 0 && (
          <section id="championship-eligibility" className="space-y-3 border-t border-line pt-8" aria-labelledby="champ-h">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 id="champ-h" className="h2">Championship eligibility</h2>
                <p className="text-sm text-muted">
                  {[
                    `${champ.summary.districtsEligible} of ${champ.summary.activeCount} eligible for Districts`,
                    `${champ.summary.sectionalsEligible} for Sectionals`,
                    `${champ.summary.nationalsEligible} for Nationals`,
                    champ.upcomingByStage.local > 0 ? `${champ.upcomingByStage.local} local match${champ.upcomingByStage.local === 1 ? "" : "es"} left` : null,
                    champ.rules.earlyStart ? "Early Start league" : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              <Link href={`/teams/${teamId}/settings#elig-h`} className="text-sm text-muted underline-offset-4 hover:text-foreground hover:underline">
                Edit rules in Settings
              </Link>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="table-head">
                  <tr>
                    <th scope="col" className="px-3 py-2">Player</th>
                    <th scope="col" className="px-3 py-2">Rating</th>
                    <th scope="col" className="px-3 py-2">Districts</th>
                    <th scope="col" className="px-3 py-2">Sectionals</th>
                    <th scope="col" className="px-3 py-2">Nationals</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {active.map(({ p, ms, eligibility }) => {
                    if (!eligibility) return null;
                    return (
                      <tr key={p.id}>
                        <th scope="row" className="px-3 py-2 text-left font-medium whitespace-nowrap">
                          <Link href={`/teams/${teamId}/roster?player=${p.id}#player-detail`} className="hover:underline">
                            {p.name}
                          </Link>
                        </th>
                        <td className="px-3 py-2 whitespace-nowrap">
                          {formatNtrp(p.ntrp, p.ratingType)}
                          {ms.eligibilityStatus !== "normal" && (
                            <span className={cn("block text-xs", ms.eligibilityStatus === "early_start_bumped" ? "text-muted" : "text-no")}>
                              {ELIGIBILITY_STATUS_LABEL[ms.eligibilityStatus]}
                            </span>
                          )}
                        </td>
                        {([eligibility.districts, eligibility.sectionals, eligibility.nationals] as const).map((st) => (
                          <td key={st.stage} className="px-3 py-2 whitespace-nowrap">
                            <span className={stageTone(st)}>
                              {st.counts.qualifying}/{st.counts.required} · {st.label}
                            </span>
                            {st.status === "ineligible" && st.reasons[0] && (
                              <span className="block max-w-xs truncate text-xs text-muted" title={st.reasons[0]}>
                                {st.reasons[0]}
                              </span>
                            )}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}
        </>
      ) : (
        <EmptyState title="No players yet">Add players above to build your roster.</EmptyState>
      )}
    </div>
  );
}

function stageTone(st: StageEligibility) {
  if (st.status === "ineligible") return "text-no";
  if (st.status === "eligible" || st.status === "at_risk") return "font-medium text-foreground";
  return "text-muted";
}

function StageDetail({ st }: { st: StageEligibility }) {
  const parts: string[] = [];
  const playedTotal = st.counts.played + st.counts.unrecorded;
  if (playedTotal > 0) parts.push(`${playedTotal} played`);
  if (st.counts.retired > 0) parts.push(`${st.counts.retired} retired`);
  if (st.counts.defaultsCounted > 0) parts.push(`${st.counts.defaultsCounted} default rec'd`);
  if (st.counts.defaultsGiven > 0) parts.push(`${st.counts.defaultsGiven} default given (not counted)`);
  const summary = parts.join(", ");
  if (!summary && !st.reasons.length && !st.rating.note) return null;
  return (
    <div className="mt-0.5 space-y-0.5 text-xs text-muted">
      {summary && <div>{summary}</div>}
      {st.rating.note && <div>{st.rating.note}</div>}
      {st.reasons.map((r) => (
        <div key={r} className={st.status === "ineligible" ? "text-no" : ""}>{r}</div>
      ))}
    </div>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="label" htmlFor={id}>{label}</label>
      {children}
    </div>
  );
}
