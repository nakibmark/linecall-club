import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { format } from "date-fns";
import { Download, Mail, MailX, MessageSquare, MoreHorizontal, Phone, Plus } from "lucide-react";
import { getDb } from "@/db";
import { ELIGIBILITY_STATUSES } from "@/db/schema";
import { getAnswers, getRoster, getSeason, getTeam } from "@/lib/team-data";
import { teamStats } from "@/lib/stats";
import { ELIGIBILITY_STATUS_LABEL } from "@/lib/championship-rules";
import { type StageEligibility, teamChampionshipEligibility } from "@/lib/eligibility";
import { rosterFlags, rosterRow } from "@/lib/roster";
import { emailOptedOut } from "@/lib/messaging/channels";
import { formatNtrp, getFormat, NTRP_TYPES, PLAYER_NTRP_LEVELS } from "@/lib/usta";
import { eventName } from "@/lib/events";
import { handLabel, sideLabel } from "@/lib/play-style";
import { inTz, shortWhen, ymd } from "@/lib/time";
import { ActionForm, SubmitButton } from "@/components/forms";
import { Badge, EmptyState, PageHeader, cn } from "@/components/kit";
import { addPlayerAction, addRosterAction, updateMemberAction } from "@/app/actions";
import { Menu } from "@/components/menu";
import { SavedCheckbox, SavedInput, SavedSelect } from "@/components/saved-field";
import { ScrollableTable } from "@/components/scrollable-table";
import { NotesForm } from "./notes-form";
import { ProfileNav } from "./profile-nav";
import { RosterTable } from "./roster-table";
import { canEditContact, rosterTeams } from "@/lib/people";
import { captainOrRedirect } from "@/lib/auth";
import { teamPageTitle } from "@/lib/page-title";
import { openFromPrefetch } from "@/lib/tab-cache";

// Hold the current tab until this one is ready; see "No flash of skeleton" in docs/design.md.
export const instant = false;

export function generateMetadata({ params }: PageProps<"/teams/[teamId]/roster">): Promise<Metadata> {
  return teamPageTitle(params, "Roster");
}

type RosterProps = PageProps<"/teams/[teamId]/roster">;

export default async function RosterPage({ params, searchParams }: RosterProps) {
  "use cache: private";
  openFromPrefetch();
  const { teamId } = await params;
  // Each page checks access itself: with Partial Prerendering the layout and
  // the page render in parallel, so the layout's check alone doesn't stop the
  // page's data from streaming.
  await captainOrRedirect(teamId);
  const sp = await searchParams;
  const now = new Date();
  const db = await getDb();
  const [t, members, season, upcomingAnswers, teamsOf] = await Promise.all([
    getTeam(teamId), getRoster(teamId), getSeason(teamId), getAnswers(teamId, now), rosterTeams(db, teamId),
  ]);
  if (!t) notFound();
  const today = ymd(now, t.timezone);
  const nextMatch = season.events.find((e) => e.kind === "match" && e.startsAt > now && e.status === "scheduled");
  const shown = (members.find((m) => m.person.id === sp.player) ?? members.find((m) => m.membership.active) ?? members[0])?.person;
  const stats = teamStats(season, getFormat(t.formatKey));
  const champ = teamChampionshipEligibility(t, members, season, now);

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
  const optedOut = active.filter((e) => e.row.optedOut);
  const levels = [...new Set(members.map((m) => (m.person.ntrp != null ? m.person.ntrp.toFixed(1) : null)).filter((x): x is string => !!x))].sort();
  const selected = enriched.find((e) => e.p.id === shown?.id);
  const contactLocked = !!shown && !canEditContact(shown, teamsOf.get(shown.id) ?? [], teamId);
  const ptab = sp.tab === "history" || sp.tab === "contact" ? sp.tab : "overview";
  const ntrps = active.map((e) => e.p.ntrp).filter((x): x is number => x != null);
  const utrs = active.map((e) => e.p.utr).filter((x): x is number => x != null);
  const yesNext = nextMatch ? upcomingAnswers.filter((a) => a.matchId === nextMatch.id && a.response === "yes" && active.some((e) => e.p.id === a.personId)).length : 0;
  const showAdd = sp.add === "1" || !members.length;

  return (
    <div className="space-y-10 [&_.btn]:border-muted/50">
      <PageHeader
        title="Roster"
        actions={
          <>
            <Link href={`/teams/${teamId}/roster?add=1#add-players`} className="btn-primary">
              <Plus aria-hidden className="h-4 w-4" /> Add players
            </Link>
            <a href={`/teams/${teamId}/roster/export`} className="btn max-sm:hidden" download>
              <Download aria-hidden className="h-4 w-4" /> Export stats (CSV)
            </a>
            <Menu
              className="relative sm:hidden"
              triggerClassName="btn list-none"
              trigger={
                <>
                  <MoreHorizontal aria-hidden className="h-4 w-4" /> More
                </>
              }
              panelClassName="absolute z-30 mt-1 w-52 max-sm:-left-16 rounded-xl border border-line bg-card p-1 text-sm shadow-lg"
            >
              <a href={`/teams/${teamId}/roster/export`} className="flex min-h-11 items-center gap-2 rounded-lg px-3 font-medium hover:bg-subtle" download>
                <Download aria-hidden className="h-4 w-4" /> Export stats (CSV)
              </a>
            </Menu>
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

      {optedOut.length > 0 && (
        <section id="opted-out" className="scroll-mt-32 space-y-3 rounded-2xl border-2 border-no bg-no-soft px-5 py-4" aria-labelledby="opted-out-h">
          <div>
            <h2 id="opted-out-h" className="flex items-start gap-2 text-lg font-semibold text-no">
              <MailX aria-hidden className="mt-1 h-5 w-5 shrink-0" />
              {optedOut.length === 1 ? `${optedOut[0].p.name} opted out` : `${optedOut.length} players opted out`}
            </h2>
            <p className="mt-1 text-sm">
              They won’t get requests, lineups, or cancellations — enter their answers in{" "}
              <Link href={`/teams/${teamId}/availability`} className="underline underline-offset-4">Availability</Link>
            </p>
          </div>
          <ul className="divide-y divide-no/25">
            {optedOut.map(({ p, row }) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2">
                <span className="min-w-[min(8rem,100%)] flex-1">
                  <span className="font-medium">{p.name}</span>
                  <span className="block text-sm">Opted out of {row.optedOut}</span>
                </span>
                {p.phone ? (
                  <span className="flex flex-wrap gap-2">
                    <a className="btn btn-sm" href={`tel:${p.phone}`}><Phone aria-hidden className="h-4 w-4" /> Call<span className="sr-only"> {p.name}</span></a>
                    <a className="btn btn-sm" href={`sms:${p.phone}`}><MessageSquare aria-hidden className="h-4 w-4" /> Text<span className="sr-only"> {p.name}</span></a>
                  </span>
                ) : (
                  <Link className="btn btn-sm" href={`/teams/${teamId}/roster?player=${p.id}&tab=contact#player-detail`}>Add phone number<span className="sr-only"> for {p.name}</span></Link>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {showAdd && (
        <section id="add-players" className="group-box grid gap-6 py-5 lg:grid-cols-2" aria-label="Add players">
          <ActionForm action={addPlayerAction} className="@container space-y-3" resetOnSuccess>
            <h2 className="h2">Add one player</h2>
            <input type="hidden" name="teamId" value={teamId} />
            <div className="grid grid-cols-1 gap-3 @min-[24rem]:grid-cols-2">
              <div><label className="label" htmlFor="np-name">Name</label><input id="np-name" name="name" required className="input" /></div>
              <RatingField id="np-ntrp" rating={t.level} />
              <div><label className="label" htmlFor="np-phone">Mobile</label><input id="np-phone" name="phone" type="tel" className="input" /></div>
              <div><label className="label" htmlFor="np-email">Email</label><input id="np-email" name="email" type="email" className="input" /></div>
            </div>
            <SubmitButton>Add player</SubmitButton>
          </ActionForm>
          <ActionForm action={addRosterAction} className="space-y-3" resetOnSuccess>
            <h2 className="h2">Paste a roster</h2>
            <input type="hidden" name="teamId" value={teamId} />
            <p className="muted">Paste one player per line with name, mobile, email and NTRP in any order. New players without a rating start at {t.level.toFixed(1)}</p>
            <textarea name="roster" rows={5} className="input font-mono text-xs pointer-coarse:text-base" aria-label="Roster to paste" placeholder={"Dan Reyes, 860-555-0101, dan@example.com, 3.0C\nKevin Liu, 860-555-0104, 2.5C"} required />
            <SubmitButton>Add players</SubmitButton>
          </ActionForm>
        </section>
      )}

      {members.length ? (
        <>
        {/* A block in print: Firefox prints a grid that crosses a page on top of what follows. */}
        <div className="grid grid-cols-1 gap-10 print:block print:space-y-10 @min-[79rem]/team:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] @min-[63rem]/team:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
          <section className="min-w-0" aria-labelledby="roster-h">
            <h2 id="roster-h" className="sr-only">Team roster</h2>
            {selected && (
              <a href="#player-detail" className="skip-link">
                Skip the table to {selected.p.name}
              </a>
            )}
            <RosterTable rows={enriched.map((e) => e.row)} selectedId={selected?.p.id} teamId={teamId} levels={levels} />
          </section>

          {selected && (
            <aside id="player-detail" tabIndex={-1} className="min-w-0 outline-none space-y-5 @min-[63rem]/team:border-l @min-[63rem]/team:border-line @min-[63rem]/team:pl-10" aria-labelledby="profile-h">
              <a href={`#p-${selected.p.id}`} className="btn btn-sm @min-[63rem]/team:hidden">
                Back to the list
              </a>
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <h2 id="profile-h" className="font-display text-2xl font-medium tracking-[-0.015em]">{selected.p.name}</h2>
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
                          <div key={label} className="flex flex-wrap items-baseline justify-between gap-x-2 py-2">
                            <dt className="font-medium">{label}</dt>
                            <dd className={cn("text-right", stageTone(st))}>
                              {st.counts.qualifying}/{st.counts.required} · {st.label}
                            </dd>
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
                  <p className="muted">No results for {selected.p.name.split(" ")[0]} yet this season</p>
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
                  {emailOptedOut(selected.p) && selected.p.emailOptOutAt && (
                    <p className="font-medium text-no">
                      Opted out of email on {format(inTz(selected.p.emailOptOutAt, t.timezone), "MMMM d, yyyy")}. Only they can turn it back on, from the link at the end of any email they got
                    </p>
                  )}
                  <p className="text-muted">
                    {selected.row.optedOut ? "No team messages reach them" : `Team messages go by ${selected.p.channel === "sms" ? "text" : "email"}`}
                    {selected.p.smsOptOut ? " (opted out of texts)" : ""} · USTA membership expires {selected.ms.ustaExpires ?? "not entered"}
                  </p>
                </div>
              )}

              <NotesForm key={selected.p.id} teamId={teamId} personId={selected.p.id} name={selected.p.name} notes={selected.ms.notes ?? ""} />

              <details className="border-t border-line pt-4">
                <summary className="btn list-none">Edit profile info</summary>
                <ActionForm key={selected.p.id} action={updateMemberAction} className="mt-3 grid gap-3 sm:grid-cols-2">
                  <input type="hidden" name="teamId" value={teamId} />
                  <input type="hidden" name="personId" value={selected.p.id} />
                  {/* What these were, so saving something else leaves this player's access alone. */}
                  <input type="hidden" name="roleWas" value={selected.ms.role} />
                  <input type="hidden" name="activeWas" value={selected.ms.active ? "on" : "off"} />
                  <Field id="f-name" label="Name"><SavedInput id="f-name" name="name" saved={selected.p.name} className="input" /></Field>
                  {contactLocked && (
                    <p className="muted sm:col-span-2">Contact details and delivery preferences are read-only for shared profiles and signed-in accounts</p>
                  )}
                  <Field id="f-phone" label="Mobile"><SavedInput id="f-phone" disabled={contactLocked} name="phone" saved={selected.p.phone ?? ""} className="input" /></Field>
                  <Field id="f-email" label="Email"><SavedInput id="f-email" disabled={contactLocked} name="email" saved={selected.p.email ?? ""} className="input" /></Field>
                  <RatingField id="f-ntrp" rating={selected.p.ntrp} type={selected.p.ratingType} />
                  <Field id="f-utr" label="UTR"><SavedInput id="f-utr" name="utr" saved={selected.p.utr?.toString() ?? ""} className="input" inputMode="decimal" placeholder="e.g. 6.85" /></Field>
                  <Field id="f-elig" label="Eligibility standing">
                    <SavedSelect id="f-elig" name="eligibilityStatus" saved={selected.ms.eligibilityStatus} className="input">
                      {ELIGIBILITY_STATUSES.map((st) => (
                        <option key={st} value={st}>{ELIGIBILITY_STATUS_LABEL[st]}</option>
                      ))}
                    </SavedSelect>
                  </Field>
                  <Field id="f-status" label="Status note"><SavedInput id="f-status" name="statusNote" saved={selected.ms.statusNote ?? ""} className="input" placeholder="Injured (wrist)" /></Field>
                  <Field id="f-prefers" label="Prefers">
                    <SavedSelect id="f-prefers" name="prefers" saved={selected.ms.prefers} className="input">
                      <option value="either">Either</option><option value="singles">Singles</option><option value="doubles">Doubles</option>
                    </SavedSelect>
                  </Field>
                  <Field id="f-hand" label="Hand">
                    <SavedSelect id="f-hand" name="hand" saved={selected.p.hand ?? ""} className="input">
                      <option value="">Not set</option><option value="right">Right</option><option value="left">Left</option>
                    </SavedSelect>
                  </Field>
                  <Field id="f-side" label="Doubles side">
                    <SavedSelect id="f-side" name="courtSide" saved={selected.p.courtSide ?? ""} className="input">
                      <option value="">Not set</option><option value="deuce">Deuce</option><option value="ad">Ad</option><option value="both">Either side</option>
                    </SavedSelect>
                  </Field>
                  <Field id="f-channel" label="Contact by">
                    <SavedSelect id="f-channel" disabled={contactLocked} name="channel" saved={selected.p.channel} className="input">
                      <option value="sms">Text</option><option value="email">Email</option>
                    </SavedSelect>
                  </Field>
                  <Field id="f-role" label="Role">
                    <SavedSelect id="f-role" name="role" saved={selected.ms.role} className="input">
                      <option value="player">Player</option><option value="co-captain">Co-captain</option><option value="captain">Captain</option>
                    </SavedSelect>
                  </Field>
                  <Field id="f-usta" label="USTA membership expires"><SavedInput id="f-usta" type="date" name="ustaExpires" saved={selected.ms.ustaExpires ?? ""} className="input" /></Field>
                  <div className="flex flex-col justify-end gap-1 text-sm sm:col-span-2">
                    <label className="flex items-center gap-2"><SavedCheckbox name="onTennisLink" saved={selected.ms.onTennisLink} /> On the league roster</label>
                    <label className="flex items-center gap-2"><SavedCheckbox name="active" saved={selected.ms.active} /> Active on team</label>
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
              <Link href={`/teams/${teamId}/settings#elig-h`} className="btn btn-sm">
                Edit rules in Settings
              </Link>
            </div>
            <ScrollableTable>
              <table className="w-full text-sm">
                <thead className="table-head">
                  <tr>
                    <th scope="col" className="sticky-col py-2 pr-3">Player</th>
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
                        <th scope="row" className="sticky-col max-w-36 py-2 pr-3 text-left font-medium sm:max-w-none sm:whitespace-nowrap">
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
                              <span className="block max-w-xs min-w-44 text-xs whitespace-normal text-muted">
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
            </ScrollableTable>
          </section>
        )}
        </>
      ) : (
        <EmptyState title="No players yet" />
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
    <dd className="mt-0.5 basis-full space-y-0.5 text-xs text-muted">
      {summary && <div>{summary}</div>}
      {st.rating.note && <div>{st.rating.note}</div>}
      {st.reasons.map((r) => (
        <div key={r} className={st.status === "ineligible" ? "text-no" : ""}>{r}</div>
      ))}
    </dd>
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

function RatingField({ id, rating, type }: { id: string; rating: number | null; type?: string | null }) {
  const selected = PLAYER_NTRP_LEVELS.find((level) => level === rating);
  return (
    <div className="flex flex-wrap gap-2">
      <div className="min-w-0 flex-[1_1_6rem]">
        <label className="label" htmlFor={id}>NTRP</label>
        {/* A new field once there's a rating: when a chosen option goes away, the browser picks the first one left. */}
        <SavedSelect key={selected == null ? "unrated" : "rated"} id={id} name="ntrp" saved={selected?.toFixed(1) ?? ""} className="input" required>
          {selected == null && <option value="" disabled>Choose rating</option>}
          {PLAYER_NTRP_LEVELS.map((level) => (
            <option key={level} value={level.toFixed(1)}>{level.toFixed(1)}</option>
          ))}
        </SavedSelect>
      </div>
      <div className="w-20 max-w-full">
        <label className="label" htmlFor={`${id}-type`}>Type</label>
        <SavedSelect id={`${id}-type`} name="ratingType" saved={type ?? ""} className="input" aria-label="NTRP rating type">
          <option value="">–</option>
          {NTRP_TYPES.map((code) => <option key={code} value={code}>{code}</option>)}
        </SavedSelect>
      </div>
    </div>
  );
}
