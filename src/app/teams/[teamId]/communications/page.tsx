import { io } from "next/cache";
import Link from "next/link";
import { notFound } from "next/navigation";
import { format } from "date-fns";
import { CalendarClock, ChevronDown, ClipboardCheck, Mail, Megaphone, MessageSquare, Newspaper, Plus } from "lucide-react";
import { getDb } from "@/db";
import type { BroadcastKind } from "@/db/schema";
import { getEvents, getRoster, getTeam } from "@/lib/team-data";
import { settingsOf } from "@/lib/availability";
import { BROADCAST_LABEL, teamBroadcasts } from "@/lib/broadcast";
import { engagementInsights, overallRates } from "@/lib/broadcast-analytics";
import { providerStatus } from "@/lib/messaging/channels";
import { getCurrentUser } from "@/lib/auth";
import { outboxAllowedFor } from "@/lib/outbox-access";
import { inTz, shortWhen, toLocalInput } from "@/lib/time";
import { eventName } from "@/lib/events";
import { ActionForm, SubmitButton } from "@/components/forms";
import { Badge, EmptyState, PageHeader, Tabs, pct } from "@/components/kit";
import { Menu } from "@/components/menu";
import { deleteBroadcastAction, pingAction, saveBroadcastAction, sendBroadcastNowAction, updateChannelsAction } from "@/app/actions";
import { captainOrRedirect } from "@/lib/auth";

// Hold the current tab until this one is ready; see "No flash of skeleton" in docs/design.md.
export const instant = false;

const KIND_ICON: Record<BroadcastKind, typeof Megaphone> = { announcement: Megaphone, newsletter: Newspaper, survey: ClipboardCheck, rsvp: CalendarClock };
const TABS = ["all", "scheduled", "surveys", "newsletters", "analytics"] as const;
type Tab = (typeof TABS)[number];

export default async function CommunicationsPage({ params, searchParams }: PageProps<"/teams/[teamId]/communications">) {
  await io();
  const { teamId } = await params;
  // Each page checks access itself: with Partial Prerendering the layout and
  // the page render in parallel, so the layout's check alone doesn't stop the
  // page's data from streaming.
  await captainOrRedirect(teamId);
  const sp = await searchParams;
  const now = new Date();
  const db = await getDb();
  const [t, members, events, list] = await Promise.all([getTeam(teamId), getRoster(teamId), getEvents(teamId), teamBroadcasts(db, teamId)]);
  if (!t) notFound();
  const tz = t.timezone;
  const s = settingsOf(t);
  const roster = members.filter((m) => m.membership.active);
  const tab: Tab = (TABS as readonly string[]).includes(String(sp.tab)) ? (sp.tab as Tab) : "all";
  const editing = typeof sp.edit === "string" ? list.find((b) => b.broadcast.id === sp.edit && b.broadcast.status !== "sent") : undefined;
  const newKind = (["announcement", "newsletter", "survey", "rsvp"] as const).find((k) => k === sp.new);
  const composeKind = editing?.broadcast.kind ?? newKind;
  const upcoming = events.filter((e) => e.startsAt > now && e.status === "scheduled");
  const defaults = s.broadcastChannels ?? ["sms", "email"];
  const providers = providerStatus();
  const reachSms = roster.filter((r) => r.person.phone && !r.person.smsOptOut).length;
  const reachEmail = roster.filter((r) => r.person.email).length;
  const sent = list.filter((b) => b.broadcast.status === "sent");
  const rates = overallRates(sent);
  const insights = engagementInsights(sent);
  const pendingTotal = sent.filter((b) => b.broadcast.kind === "survey" || b.broadcast.kind === "rsvp").reduce((n, b) => n + b.recipients.filter((r) => r.state === "pending").length, 0);
  const tracked = (typeof sp.b === "string" ? sent.find((b) => b.broadcast.id === sp.b) : undefined) ?? sent.find((b) => b.broadcast.kind === "survey" || b.broadcast.kind === "rsvp") ?? sent[0];
  const shown = list.filter((b) =>
    tab === "scheduled" ? b.broadcast.status !== "sent" : tab === "surveys" ? b.broadcast.kind === "survey" || b.broadcast.kind === "rsvp" : tab === "newsletters" ? b.broadcast.kind === "newsletter" : true,
  );
  const count = (f: (k: (typeof list)[number]) => boolean) => list.filter(f).length;
  const base = `/teams/${teamId}/communications`;
  const done = typeof sp.done === "string" ? sp.done : undefined;
  const showOutbox = outboxAllowedFor((await getCurrentUser())?.email);

  return (
    <div className="space-y-10">
      <PageHeader
        title="Communications"
        description="Announcements, newsletters, surveys and RSVP pushes to the whole team, by text and email."
        actions={
          <Menu
            triggerClassName="btn-primary list-none"
            trigger={
              <>
                <Plus aria-hidden className="h-4 w-4" /> Create broadcast <ChevronDown aria-hidden className="h-4 w-4" />
              </>
            }
            panelClassName="absolute right-0 z-30 mt-1 w-60 rounded-xl border border-line bg-card p-1 shadow-lg"
          >
            {(["announcement", "newsletter", "survey", "rsvp"] as const).map((k) => {
              const Icon = KIND_ICON[k];
              return (
                <Link key={k} href={`${base}?new=${k}#compose`} className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-subtle">
                  <Icon aria-hidden className="h-4 w-4 text-muted" />
                  {k === "newsletter" ? "Scheduled newsletter" : k === "survey" ? "Survey / poll" : k === "rsvp" ? "RSVP push" : "Announcement"}
                </Link>
              );
            })}
          </Menu>
        }
      />

      {done && (
        <p role="status" className="group-box py-3 text-sm">
          {done.startsWith("sent-") ? `Sent to ${done.slice(5)} player${done.slice(5) === "1" ? "" : "s"}.` : done === "scheduled" ? "Scheduled. It goes out within about half an hour of that time." : "Draft saved."}
          {showOutbox && done.startsWith("sent-") && !providers.sms && !providers.email ? " Texting and email aren't connected yet, so the messages are in the Outbox." : ""}
        </p>
      )}

      <Tabs
        label="Broadcast filters"
        items={[
          { key: "all", href: base, label: "All", n: list.length },
          { key: "scheduled", href: `${base}?tab=scheduled`, label: "Scheduled & drafts", n: count((b) => b.broadcast.status !== "sent") },
          { key: "surveys", href: `${base}?tab=surveys`, label: "Surveys & RSVPs", n: count((b) => b.broadcast.kind === "survey" || b.broadcast.kind === "rsvp") },
          { key: "newsletters", href: `${base}?tab=newsletters`, label: "Newsletters", n: count((b) => b.broadcast.kind === "newsletter") },
          { key: "analytics", href: `${base}?tab=analytics`, label: "Delivery", n: sent.length },
        ]
          .filter((x) => x.key === "all" || x.key === tab || x.n > 0)
          .map((x) => ({
            href: x.href,
            label: x.key === "analytics" ? x.label : (
              <>
                {x.label} <span className="text-muted">{x.n}</span>
              </>
            ),
            active: tab === x.key,
          }))}
      />

      <p className="-mt-6 text-sm text-muted">
        {[
          rates.openRate != null ? `${pct(rates.openRate)} open their link` : null,
          rates.responseRate != null ? `${pct(rates.responseRate)} respond` : null,
          pendingTotal ? `${pendingTotal} waiting on an answer` : null,
          `${reachSms} reachable by text, ${reachEmail} by email`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>

      {composeKind && (
        <section id="compose" className="group-box scroll-mt-24 space-y-4 py-5" aria-labelledby="compose-h">
          <div className="flex items-center justify-between">
            <h2 id="compose-h" className="h2">{editing ? `Edit ${BROADCAST_LABEL[composeKind].toLowerCase()}` : `New ${composeKind === "newsletter" ? "newsletter" : BROADCAST_LABEL[composeKind].toLowerCase()}`}</h2>
            <Link href={base} className="text-sm text-muted hover:underline">Cancel</Link>
          </div>
          <ActionForm action={saveBroadcastAction} className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]" keepValues>
            <input type="hidden" name="teamId" value={teamId} />
            <input type="hidden" name="kind" value={composeKind} />
            {editing && <input type="hidden" name="broadcastId" value={editing.broadcast.id} />}
            <div className="space-y-3">
              {composeKind === "rsvp" ? (
                <div>
                  <label className="label" htmlFor="b-event">Event</label>
                  <select id="b-event" name="matchId" defaultValue={editing?.broadcast.matchId ?? upcoming[0]?.id} className="input" required>
                    {upcoming.map((e) => <option key={e.id} value={e.id}>{shortWhen(e.startsAt, tz)} {eventName(e)}</option>)}
                  </select>
                  <p className="mt-1 text-xs text-muted">Sends the standard “can you make it?” message with one-tap answers to everyone who hasn&apos;t answered yet.</p>
                </div>
              ) : null}
              <div>
                <label className="label" htmlFor="b-title">{composeKind === "survey" ? "Question" : "Title"}</label>
                <input id="b-title" name="title" defaultValue={editing?.broadcast.title ?? (composeKind === "rsvp" ? "RSVP" : "")} className="input" required placeholder={composeKind === "survey" ? "Which night works for practice?" : composeKind === "newsletter" ? "Weekly team newsletter" : "Court change for Saturday"} />
              </div>
              {composeKind !== "rsvp" && (
                <div>
                  <label className="label" htmlFor="b-body">{composeKind === "survey" ? "Details (optional)" : "Message"}</label>
                  <textarea id="b-body" name="body" rows={composeKind === "newsletter" ? 8 : 4} defaultValue={editing?.broadcast.body ?? ""} className="input" />
                </div>
              )}
              {composeKind === "survey" && (
                <div>
                  <label className="label" htmlFor="b-options">Choices (one per line)</label>
                  <textarea id="b-options" name="options" rows={4} defaultValue={editing?.broadcast.options?.join("\n") ?? ""} className="input" placeholder={"Tuesday 7pm\nWednesday 7pm\nThursday 7pm"} />
                </div>
              )}
              {composeKind === "newsletter" && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="includeSchedule" defaultChecked={editing?.broadcast.includeSchedule ?? true} /> Add the next three weeks of the schedule at the bottom
                </label>
              )}
            </div>
            <div className="space-y-3">
              <fieldset>
                <legend className="label">Channels</legend>
                <div className="space-y-1.5 text-sm">
                  <label className="flex items-center gap-2"><input type="checkbox" name="channels" value="email" defaultChecked={(editing?.broadcast.channels ?? defaults).includes("email")} /> <Mail aria-hidden className="h-4 w-4" /> Email ({reachEmail} players)</label>
                  <label className="flex items-center gap-2"><input type="checkbox" name="channels" value="sms" defaultChecked={(editing?.broadcast.channels ?? defaults).includes("sms")} /> <MessageSquare aria-hidden className="h-4 w-4" /> Text ({reachSms} players)</label>
                                  </div>
              </fieldset>
              <div>
                <label className="label" htmlFor="b-when">Schedule for <span className="font-normal text-muted">(to schedule)</span></label>
                <input id="b-when" type="datetime-local" name="scheduledFor" defaultValue={editing?.broadcast.scheduledFor ? toLocalInput(editing.broadcast.scheduledFor, tz) : ""} className="input" />
              </div>
              <p className="text-xs text-muted">Goes to all {roster.length} active players{composeKind === "rsvp" ? " who haven't answered" : ""}. Each person gets it once.</p>
              <div className="flex flex-wrap gap-2">
                <SubmitButton name="intent" value="send">Send now</SubmitButton>
                <SubmitButton className="btn" name="intent" value="schedule">Schedule</SubmitButton>
                <SubmitButton className="btn" name="intent" value="draft">Save draft</SubmitButton>
              </div>
            </div>
          </ActionForm>
        </section>
      )}

      {tab === "analytics" ? (
        <section aria-labelledby="analytics-h">
          <h2 id="analytics-h" className="h2 pb-3">Delivery and engagement by broadcast</h2>
          {sent.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="table-head">
                  <tr>
                    <th scope="col" className="py-2 pr-3">Broadcast</th>
                    <th scope="col" className="px-3 py-2">Sent</th>
                    <th scope="col" className="px-3 py-2">Reached</th>
                    <th scope="col" className="px-3 py-2">Couldn&apos;t reach</th>
                    <th scope="col" className="px-3 py-2">Opened link</th>
                    <th scope="col" className="px-3 py-2">Responded</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {sent.map((b) => (
                    <tr key={b.broadcast.id}>
                      <th scope="row" className="py-2 pr-3 text-left font-medium">{b.broadcast.title} <span className="font-normal text-muted">· {BROADCAST_LABEL[b.broadcast.kind]}</span></th>
                      <td className="px-3 py-2 whitespace-nowrap">{b.broadcast.sentAt ? format(inTz(b.broadcast.sentAt, tz), "MMM d") : "–"}</td>
                      <td className="px-3 py-2">{b.summary.reached}</td>
                      <td className="px-3 py-2">{b.summary.unreachable || "–"}</td>
                      <td className="px-3 py-2">{pct(b.summary.openRate)}</td>
                      <td className="px-3 py-2">{b.broadcast.kind === "announcement" || b.broadcast.kind === "newsletter" ? `${b.summary.responded} confirmed` : pct(b.summary.responseRate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="pb-4 text-sm text-muted">Send a broadcast to see delivery and engagement here.</p>
          )}
          <p className="border-t border-line pt-3 text-xs text-muted">
            “Opened” means the player opened their personal link. Email open pixels and SMS delivery receipts aren&apos;t tracked yet; those need provider webhooks once texting and email are connected.
          </p>
        </section>
      ) : (
        <div className="grid gap-12 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <section aria-labelledby="list-h" className="space-y-3">
            <h2 id="list-h" className="sr-only">Broadcasts</h2>
            {shown.length ? (
              <ul className="border-t border-line">
                {shown.map(({ broadcast: b, summary, recipients }) => {
                  const Icon = KIND_ICON[b.kind];
                  const waiting = recipients.filter((r) => r.state === "pending" || r.state === "unopened").length;
                  return (
                    <li key={b.id} className="space-y-2 border-b border-line py-4">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex items-center gap-2 font-semibold">
                          <Icon aria-hidden className="h-4 w-4 text-muted" />
                          <span className="text-muted capitalize">{b.status === "sending" ? "Sending" : b.status}</span> · {b.title}
                        </div>
                        <span className="text-sm text-muted">{BROADCAST_LABEL[b.kind]}</span>
                      </div>
                      <div className="text-sm text-muted">
                        {b.status === "sent" && b.sentAt ? `Sent ${format(inTz(b.sentAt, tz), "MMM d, h:mm a")}` : b.status === "scheduled" && b.scheduledFor ? `Scheduled for ${format(inTz(b.scheduledFor, tz), "EEE, MMM d 'at' h:mm a")}` : `Last edited ${format(inTz(b.updatedAt, tz), "MMM d")}`}
                        {" · "}Channels: {b.channels.map((c) => (c === "sms" ? "Text" : "Email")).join(", ")}
                        {" · "}To: {b.status === "sent" ? `${summary.recipients} players` : `all team (${roster.length})`}
                      </div>
                      {b.body && <p className="line-clamp-2 text-sm">{b.body}</p>}
                      {b.kind === "survey" && b.options && (
                        <div className="flex flex-wrap gap-1.5 text-xs">
                          {b.options.map((o) => <Badge key={o} tone="neutral">{o}{b.status === "sent" ? `: ${summary.tally[o] ?? 0}` : ""}</Badge>)}
                        </div>
                      )}
                      {b.status === "sent" && (
                        <div className="text-sm">
                          Opened: {pct(summary.openRate)} ({summary.opened}/{summary.reached})
                          {" · "}
                          {b.kind === "survey" || b.kind === "rsvp" ? `Responded: ${pct(summary.responseRate)} (${summary.responded}/${summary.reached})` : `Confirmed: ${summary.responded}`}
                          {summary.unreachable ? ` · ${summary.unreachable} couldn't be reached` : ""}
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-2">
                        {b.status === "sent" && waiting > 0 && <Badge tone="red">{waiting} {b.kind === "survey" || b.kind === "rsvp" ? "unanswered" : "unopened"}</Badge>}
                        <span className="grow" />
                        {b.status !== "sent" && b.status !== "sending" && (
                          <>
                            <Link className="btn btn-sm" href={`${base}?edit=${b.id}#compose`}>Edit</Link>
                            <ActionForm action={sendBroadcastNowAction}>
                              <input type="hidden" name="teamId" value={teamId} />
                              <input type="hidden" name="broadcastId" value={b.id} />
                              <SubmitButton className="btn btn-sm">Send now</SubmitButton>
                            </ActionForm>
                            <form action={deleteBroadcastAction}>
                              <input type="hidden" name="teamId" value={teamId} />
                              <input type="hidden" name="broadcastId" value={b.id} />
                              <button className="btn btn-sm text-no">Delete</button>
                            </form>
                          </>
                        )}
                        {b.status === "sent" && waiting > 0 && (
                          <ActionForm action={pingAction}>
                            <input type="hidden" name="teamId" value={teamId} />
                            <input type="hidden" name="broadcastId" value={b.id} />
                            <SubmitButton className="btn btn-sm">Resend to {b.kind === "survey" || b.kind === "rsvp" ? "non-responders" : "unopened"} ({waiting})</SubmitButton>
                          </ActionForm>
                        )}
                        {b.status === "sent" && <Link className="btn btn-sm" href={`${base}?b=${b.id}#tracking`}>View engagement</Link>}
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <EmptyState
                icon={<Megaphone className="h-6 w-6" />}
                title={list.length ? "Nothing in this view" : "No broadcasts yet"}
                action={<Link href={`${base}?new=announcement#compose`} className="btn-primary">Create a broadcast</Link>}
              >
                Announcements, newsletters, surveys and RSVP pushes go to the whole team by text and email, with response tracking.
              </EmptyState>
            )}
          </section>

          <aside className="space-y-4" aria-label="Campaign analytics and channels">
            <section id="tracking" className="scroll-mt-24 space-y-3">
              {tracked ? (
                <>
                  <h2 className="h2">Who answered “{tracked.broadcast.title}”</h2>
                  <div className="flex items-center gap-4">
                    <dl className="grid grid-cols-3 gap-6 text-sm">
                      <div><dt className="text-muted">Responded</dt><dd className="text-2xl font-semibold tracking-tight">{tracked.summary.responded}</dd></div>
                      <div><dt className="text-muted">Opened only</dt><dd className="text-2xl font-semibold tracking-tight">{Math.max(0, tracked.summary.opened - tracked.summary.responded)}</dd></div>
                      <div><dt className="text-muted">No response</dt><dd className="text-2xl font-semibold tracking-tight">{tracked.recipients.filter((r) => r.state === "pending" || r.state === "unopened").length}</dd></div>
                    </dl>
                  </div>
                  <div>
                    <div className="text-sm font-medium">Haven&apos;t responded</div>
                    <ul className="mt-1 divide-y divide-line text-sm">
                      {tracked.recipients
                        .filter((r) => r.state === "pending" || r.state === "unopened" || r.state === "unreachable")
                        .map((r) => (
                          <li key={r.id} className="flex items-center gap-2 py-1.5">
                            <span className="min-w-0 flex-1">
                              {r.person.name} · <span className="text-muted">{r.state === "unreachable" ? "No contact on these channels" : r.openedAt ? "Opened (no answer)" : "Unopened"}</span>
                              <span className="block text-xs text-muted">
                                Sent {format(inTz(r.sentAt, tz), "MMM d")} via {r.channels.map((c) => (c === "sms" ? "text" : "email")).join(" + ") || "–"}
                                {r.pings ? ` · nudged ${r.pings}×` : ""}
                              </span>
                            </span>
                            {r.state !== "unreachable" && (
                              <ActionForm action={pingAction}>
                                <input type="hidden" name="teamId" value={teamId} />
                                <input type="hidden" name="broadcastId" value={tracked.broadcast.id} />
                                <input type="hidden" name="personId" value={r.person.id} />
                                <SubmitButton className="btn btn-sm">Nudge</SubmitButton>
                              </ActionForm>
                            )}
                          </li>
                        ))}
                    </ul>
                    {tracked.recipients.every((r) => r.state === "responded" || r.state === "opened") && <p className="text-sm text-muted">Everyone has responded.</p>}
                  </div>
                  {tracked.recipients.some((r) => r.state === "pending" || r.state === "unopened") && (
                    <ActionForm action={pingAction}>
                      <input type="hidden" name="teamId" value={teamId} />
                      <input type="hidden" name="broadcastId" value={tracked.broadcast.id} />
                      <SubmitButton className="btn">
                        Remind everyone who hasn&apos;t answered
                      </SubmitButton>
                    </ActionForm>
                  )}
                </>
              ) : null}
            </section>

            <section className="space-y-2 border-t border-line pt-4">
              <h2 className="h2">Default channels</h2>
              <ActionForm action={updateChannelsAction} className="space-y-1.5 text-sm">
                <input type="hidden" name="teamId" value={teamId} />
                <label className="flex items-center gap-2"><input type="checkbox" name="channels" value="email" defaultChecked={defaults.includes("email")} /> Email (detailed newsletters, links) · <Badge>{providers.email ? "Connected" : "Outbox only"}</Badge></label>
                <label className="flex items-center gap-2"><input type="checkbox" name="channels" value="sms" defaultChecked={defaults.includes("sms")} /> Text (alerts, RSVP questions) · <Badge>{providers.sms ? "Connected" : "Outbox only"}</Badge></label>
                                <SubmitButton className="btn btn-sm">Save default channels</SubmitButton>
              </ActionForm>
              {showOutbox && <Link href="/dev/outbox" className="text-sm underline underline-offset-4">Test channels in the Outbox</Link>}
            </section>

            {insights.length > 0 && (
              <section className="space-y-1 border-t border-line pt-4 text-sm">
                <h2 className="h2">Patterns</h2>
                <ul className="list-disc space-y-1 pl-5">{insights.map((i) => <li key={i}>{i}</li>)}</ul>
              </section>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
