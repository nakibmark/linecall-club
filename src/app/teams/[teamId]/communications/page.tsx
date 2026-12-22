import type { Metadata } from "next";
import { io } from "next/cache";
import Link from "next/link";
import { notFound } from "next/navigation";
import { format } from "date-fns";
import { CalendarClock, ChevronDown, ClipboardCheck, Megaphone, Newspaper, Plus } from "lucide-react";
import { getDb } from "@/db";
import type { BroadcastKind } from "@/db/schema";
import { getEvents, getRoster, getTeam } from "@/lib/team-data";
import { settingsOf } from "@/lib/availability";
import { BROADCAST_LABEL, teamBroadcasts } from "@/lib/broadcast";
import { engagementInsights, overallRates } from "@/lib/broadcast-analytics";
import { providerStatus } from "@/lib/messaging/channels";
import { getCurrentUser } from "@/lib/auth";
import { outboxAllowedFor } from "@/lib/outbox-access";
import { teamPageTitle } from "@/lib/page-title";
import { inTz, sendWhen, shortWhen, toLocalInput, zoneLabel } from "@/lib/time";
import { eventName } from "@/lib/events";
import { ActionForm, SubmitButton } from "@/components/forms";
import { Badge, EmptyState, PageHeader, Tabs, pct } from "@/components/kit";
import { Menu } from "@/components/menu";
import { ScrollableTable } from "@/components/scrollable-table";
import { deleteBroadcastAction, pingAction, updateChannelsAction } from "@/app/actions";
import { captainOrRedirect } from "@/lib/auth";
import { Composer } from "./composer";

// Hold the current tab until this one is ready; see "No flash of skeleton" in docs/design.md.
export const instant = false;

export function generateMetadata({ params }: PageProps<"/teams/[teamId]/communications">): Promise<Metadata> {
  return teamPageTitle(params, "Messages");
}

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
        title="Messages"
        actions={
          <Menu
            triggerClassName="btn-primary list-none"
            trigger={
              <>
                <Plus aria-hidden className="h-4 w-4" /> New message <ChevronDown aria-hidden className="h-4 w-4" />
              </>
            }
            panelClassName="absolute left-0 z-30 mt-1 w-60 max-w-[calc(100vw-2rem)] sm:right-0 sm:left-auto rounded-xl border border-line bg-card p-1 shadow-lg"
          >
            {(["announcement", "newsletter", "survey", "rsvp"] as const).map((k) => {
              const Icon = KIND_ICON[k];
              return (
                <Link key={k} href={`${base}?new=${k}#compose`} className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-subtle pointer-coarse:py-3">
                  <Icon aria-hidden className="h-4 w-4 text-muted" />
                  {k === "newsletter" ? "Newsletter" : k === "survey" ? "Survey" : k === "rsvp" ? "RSVP push" : "Announcement"}
                </Link>
              );
            })}
          </Menu>
        }
      />

      {done && (
        <p role="status" className="group-box py-3 text-sm">
          {done.startsWith("sent-") ? `Sent to ${done.slice(5)} player${done.slice(5) === "1" ? "" : "s"}` : done === "scheduled" ? "Scheduled to go out within about half an hour of that time" : "Draft saved"}
          {showOutbox && done.startsWith("sent-") && !providers.sms && !providers.email ? " (stored in the Outbox while texting and email are disconnected)" : ""}
        </p>
      )}

      <Tabs
        label="Which messages"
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
        <section id="compose" className="group-box space-y-4 py-5" aria-labelledby="compose-h">
          <div>
            <h2 id="compose-h" className="h2">{editing ? `Edit ${BROADCAST_LABEL[composeKind].toLowerCase()}` : `New ${composeKind === "newsletter" ? "newsletter" : BROADCAST_LABEL[composeKind].toLowerCase()}`}</h2>
          </div>
          <Composer
            key={editing?.broadcast.id ?? composeKind}
            teamId={teamId}
            kind={composeKind}
            draft={
              editing
                ? {
                    id: editing.broadcast.id,
                    scheduled: editing.broadcast.status === "scheduled",
                    title: editing.broadcast.title,
                    body: editing.broadcast.body,
                    options: editing.broadcast.options?.join("\n") ?? "",
                    matchId: editing.broadcast.matchId,
                    includeSchedule: editing.broadcast.includeSchedule,
                    scheduledFor: editing.broadcast.scheduledFor ? toLocalInput(editing.broadcast.scheduledFor, tz) : "",
                  }
                : null
            }
            events={upcoming.map((e) => ({ id: e.id, label: `${shortWhen(e.startsAt, tz)} ${eventName(e)}` }))}
            channels={editing?.broadcast.channels ?? defaults}
            reach={{ sms: reachSms, email: reachEmail }}
            zone={zoneLabel(now, tz)}
            closeHref={base}
            startInReview={!!editing && sp.review === "1"}
          />
        </section>
      )}

      {tab === "analytics" ? (
        <section aria-labelledby="analytics-h">
          <h2 id="analytics-h" className="h2 pb-3">Delivery and engagement by message</h2>
          {sent.length ? (
            <ScrollableTable>
              <table className="w-full text-sm">
                <thead className="table-head">
                  <tr>
                    <th scope="col" className="sticky-col py-2 pr-3">Message</th>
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
                      <th scope="row" className="sticky-col max-w-44 py-2 pr-3 text-left font-medium sm:max-w-none">{b.broadcast.title} <span className="font-normal text-muted">· {BROADCAST_LABEL[b.broadcast.kind]}</span></th>
                      <td className="px-3 py-2 whitespace-nowrap">{b.broadcast.sentAt ? format(inTz(b.broadcast.sentAt, tz), "MMM d") : "–"}</td>
                      <td className="px-3 py-2">{b.summary.reached}</td>
                      <td className="px-3 py-2">{b.summary.unreachable || "–"}</td>
                      <td className="px-3 py-2">{pct(b.summary.openRate)}</td>
                      <td className="px-3 py-2">{b.broadcast.kind === "announcement" || b.broadcast.kind === "newsletter" ? `${b.summary.responded} confirmed` : pct(b.summary.responseRate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollableTable>
          ) : (
            <p className="pb-4 text-sm text-muted">Send a message to see delivery and engagement here</p>
          )}
          <p className="border-t border-line pt-3 text-xs text-muted">
            “Opened” counts players who opened their personal link (email open pixels and SMS delivery receipts need provider webhooks once connected)
          </p>
        </section>
      ) : (
        <div className="grid grid-cols-1 gap-12 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <section aria-labelledby="list-h" className="space-y-3">
            <h2 id="list-h" className="sr-only">Messages</h2>
            {shown.length ? (
              <ul className="border-t border-line">
                {shown.map(({ broadcast: b, summary, recipients }) => {
                  const Icon = KIND_ICON[b.kind];
                  const waiting = recipients.filter((r) => r.state === "pending" || r.state === "unopened").length;
                  return (
                    <li key={b.id} className="space-y-2 border-b border-line py-4">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex min-w-0 items-start gap-2 font-semibold">
                          <Icon aria-hidden className="mt-1 h-4 w-4 shrink-0 text-muted" />
                          <span className="min-w-0">
                            <span className="text-muted capitalize">{b.status}</span> · {b.title}
                          </span>
                        </div>
                        <span className="text-sm text-muted">{BROADCAST_LABEL[b.kind]}</span>
                      </div>
                      <div className="text-sm text-muted">
                        {b.status === "sent" && b.sentAt ? `Sent ${format(inTz(b.sentAt, tz), "MMM d, h:mm a")}` : b.status === "scheduled" && b.scheduledFor ? `Goes out ${sendWhen(b.scheduledFor, tz, now)}` : `Last edited ${format(inTz(b.updatedAt, tz), "MMM d")}`}
                        {" · "}
                        {b.channels.map((c) => (c === "sms" ? "Text" : "Email")).join(" and ")}
                        {" · "}
                        {b.status === "sent" ? `${summary.recipients} player${summary.recipients === 1 ? "" : "s"}` : b.kind === "rsvp" ? "Everyone who hasn’t answered" : "Whole team"}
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
                            <Link className="btn btn-sm" href={`${base}?edit=${b.id}&review=1#compose`}>{b.status === "scheduled" ? "Review" : "Review and send"}</Link>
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
                title={list.length ? "Nothing in this view" : "No messages yet"}
                action={<Link href={`${base}?new=announcement#compose`} className="btn-primary">Write an announcement</Link>}
              >
                Let everyone know at once by text and email, and see who has read it
              </EmptyState>
            )}
          </section>

          <aside className="space-y-4" aria-label="Campaign analytics and channels">
            <section id="tracking" className="space-y-3">
              {tracked ? (
                <>
                  <h2 className="h2">Who answered “{tracked.broadcast.title}”</h2>
                  <div className="flex items-center gap-4">
                    <dl className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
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
                    {tracked.recipients.every((r) => r.state === "responded" || r.state === "opened") && <p className="text-sm text-muted">Everyone has responded</p>}
                  </div>
                  {tracked.recipients.some((r) => r.state === "pending" || r.state === "unopened") && (
                    <ActionForm action={pingAction}>
                      <input type="hidden" name="teamId" value={teamId} />
                      <input type="hidden" name="broadcastId" value={tracked.broadcast.id} />
                      <SubmitButton className="btn">
                        Remind {tracked.recipients.filter((r) => r.state === "pending" || r.state === "unopened").length} who haven&apos;t answered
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
                <label className="flex flex-wrap items-center gap-2"><input type="checkbox" name="channels" value="email" defaultChecked={defaults.includes("email")} /> Email (detailed newsletters, links) <Badge>{providers.email ? "Connected" : "Outbox only"}</Badge></label>
                <label className="flex flex-wrap items-center gap-2"><input type="checkbox" name="channels" value="sms" defaultChecked={defaults.includes("sms")} /> Text (alerts, RSVP questions) <Badge>{providers.sms ? "Connected" : "Outbox only"}</Badge></label>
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
