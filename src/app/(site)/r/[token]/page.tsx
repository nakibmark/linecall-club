import { subscriptions } from "@/lib/calendar/subscriptions";
import { CalendarSubscribe } from "@/components/calendar-subscribe";
import { io } from "next/cache";
import Link from "next/link";
import { Suspense } from "react";
import { and, asc, eq, gt } from "drizzle-orm";
import { getDb } from "@/db";
import { availability, broadcast, broadcastRecipient, lineup, lineupSlot, match, person, team, RESPONSES, type Response } from "@/db/schema";
import { resolveToken } from "@/lib/availability";
import { longWhen } from "@/lib/time";
import { AutoSubmit, SubmitButton } from "@/components/forms";
import { broadcastAnswerAction, broadcastOpenedAction, playerAnswerAction } from "@/app/actions";
import { eventName } from "@/lib/events";
import { Bone } from "@/components/skeleton";

export const metadata = { title: "Can you play? · Line Call Club", robots: { index: false } };

const LABEL: Record<Response, string> = { yes: "Yes", maybe: "If needed", no: "No" };
const LONG: Record<Response, string> = { yes: "I’m in", maybe: "If needed", no: "Can’t make it" };
const SELECTED = "border-foreground bg-foreground text-background";
const ON: Record<Response, string> = { yes: SELECTED, maybe: SELECTED, no: SELECTED };
const OFF = "border-[#d4d4d0] bg-card text-foreground hover:border-foreground dark:border-line";

/**
 * The page behind every one-tap link. No login: the token in the URL
 * identifies the player. A GET never records anything (email scanners
 * prefetch links); a tap from a message auto-submits a POST in the browser.
 */
export default function RespondPage({ params, searchParams }: PageProps<"/r/[token]">) {
  return (
    <Suspense fallback={<RespondSkeleton />}>
      <RespondContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

function RespondSkeleton() {
  return (
    <div className="mx-auto max-w-lg space-y-4" role="status" aria-label="Loading">
      <div className="space-y-2">
        <Bone className="h-4 w-32" />
        <Bone className="h-8 w-56" />
      </div>
      {[0, 1, 2].map((i) => (
        <div key={i} className="card space-y-3">
          <Bone className="h-5 w-48" />
          <Bone className="h-4 w-40" />
          <Bone className="h-12 w-full" />
        </div>
      ))}
    </div>
  );
}

async function RespondContent({ params, searchParams }: PageProps<"/r/[token]">) {
  await io();
  const { token } = await params;
  const sp = await searchParams;
  const db = await getDb();
  const tok = await resolveToken(db, token);
  if (!tok) {
    return (
      <div className="mx-auto max-w-md space-y-1 pt-6">
        <p className="text-xl font-semibold">This link has expired.</p>
        <p className="muted">Reply to the latest text from Line Call Club, or ask your captain for a new link.</p>
      </div>
    );
  }
  const [p] = await db.select().from(person).where(eq(person.id, tok.personId));
  const [t] = await db.select().from(team).where(eq(team.id, tok.teamId));
  const first = p.name.split(" ")[0];

  const tapMatch = typeof sp.m === "string" ? sp.m : tok.matchId;
  const tapAnswer = typeof sp.a === "string" && (RESPONSES as readonly string[]).includes(sp.a) ? (sp.a as Response) : null;
  const oneTap = tapMatch && tapAnswer ? (
    <form id="onetap" action={playerAnswerAction} className="hidden">
      <input type="hidden" name="token" value={token} />
      <input type="hidden" name="matchId" value={tapMatch} />
      <input type="hidden" name="response" value={tapAnswer} />
      <AutoSubmit formId="onetap" />
    </form>
  ) : null;

  // Opening a link sent with a broadcast counts as "opened". Posted from the
  // browser (not recorded on GET) so link scanners don't inflate it.
  const openPing = tok.broadcastId ? (
    <form id="opened" action={broadcastOpenedAction} className="hidden">
      <input type="hidden" name="token" value={token} />
      <AutoSubmit formId="opened" keepUrl />
    </form>
  ) : null;

  if (tok.kind === "broadcast" && tok.broadcastId) {
    const [b] = await db.select().from(broadcast).where(eq(broadcast.id, tok.broadcastId));
    const [mine] = await db
      .select()
      .from(broadcastRecipient)
      .where(and(eq(broadcastRecipient.broadcastId, b.id), eq(broadcastRecipient.personId, p.id)));
    return (
      <div className="mx-auto max-w-lg space-y-4">
        {openPing}
        <p className="muted">{t.name}</p>
        <div className="space-y-4">
          <h1 className="text-3xl font-semibold tracking-tight">{b.title}</h1>
          {b.body && <p className="whitespace-pre-line">{b.body}</p>}
          {b.kind === "survey" ? (
            <form action={broadcastAnswerAction} className="grid gap-2">
              <input type="hidden" name="token" value={token} />
              {(b.options ?? []).map((o) => (
                <SubmitButton
                  key={o}
                  name="answer"
                  value={o}
                  className={`min-h-14 rounded-2xl border px-5 py-3 text-left font-semibold ${mine?.answer === o ? SELECTED : OFF}`}
                >
                  {o}
                  {mine?.answer === o ? " ✓" : ""}
                </SubmitButton>
              ))}
              <p className="text-sm text-muted">{mine?.answer ? "Thanks! You can change your answer." : `${first}, tap your answer.`}</p>
            </form>
          ) : (
            <form action={broadcastAnswerAction}>
              <input type="hidden" name="token" value={token} />
              <SubmitButton name="answer" value="ack" className={`min-h-14 w-full rounded-2xl border px-5 py-3 font-semibold ${mine?.answer ? SELECTED : OFF}`}>
                {mine?.answer ? "Got it ✓" : "Got it"}
              </SubmitButton>
            </form>
          )}
        </div>
      </div>
    );
  }

  if (tok.kind === "lineup" && tok.matchId) {
    const [m] = await db.select().from(match).where(eq(match.id, tok.matchId));
    if (!m || m.status === "cancelled") {
      return (
        <div className="mx-auto max-w-md space-y-4">
          <p className="muted">{t.name}</p>
          <div className="space-y-2">
            <h1 className="text-3xl font-semibold tracking-tight">{first}, this match was cancelled</h1>
            {m && (
              <p className="text-muted">
                {longWhen(m.startsAt, t.timezone)} vs {m.opponent}
              </p>
            )}
          </div>
        </div>
      );
    }
    const rows = await db
      .select({ slot: lineupSlot })
      .from(lineupSlot)
      .innerJoin(lineup, eq(lineup.id, lineupSlot.lineupId))
      .where(eq(lineup.matchId, m.id));
    const mine = rows.find((r) => r.slot.personId === p.id)?.slot;
    const partnerId = mine?.line.startsWith("D")
      ? rows.find((r) => r.slot.line === mine.line && r.slot.personId !== p.id)?.slot.personId
      : undefined;
    const [partner] = partnerId ? await db.select().from(person).where(eq(person.id, partnerId)) : [];
    return (
      <div className="mx-auto max-w-md space-y-4">
        {oneTap}
        <p className="muted">{t.name}</p>
        <div className="space-y-4">
          <h1 className="text-3xl font-semibold tracking-tight">
            {!mine
              ? `${first}, you're not in this lineup now`
              : mine.confirmation === "declined"
                ? `${first}, you're out of ${mine.line}`
                : `${first}, you're playing ${mine.line}`}
          </h1>
          <p>
            {longWhen(m.startsAt, t.timezone)} vs {m.opponent}
            {m.venue ? ` @ ${m.venue}` : ` (${m.homeAway})`}
            {partner ? (
              <>
                <br />
                Partner: <b>{partner.name}</b>
              </>
            ) : null}
          </p>
          {mine && (
            <>
              <form action={playerAnswerAction} className="flex gap-2">
                <input type="hidden" name="token" value={token} />
                <input type="hidden" name="matchId" value={m.id} />
                <SubmitButton
                  name="response"
                  value="yes"
                  className={`min-h-14 flex-1 rounded-2xl border px-4 py-3 font-semibold ${mine.confirmation === "confirmed" ? SELECTED : OFF}`}
                >
                  {mine.confirmation === "confirmed" ? "Confirmed ✓" : "Confirm"}
                </SubmitButton>
                <SubmitButton
                  name="response"
                  value="no"
                  className={`min-h-14 flex-1 rounded-2xl border px-4 py-3 font-semibold ${mine.confirmation === "declined" ? SELECTED : OFF}`}
                >
                  {mine.confirmation === "declined" ? "Can't make it ✓" : "Can't make it"}
                </SubmitButton>
              </form>
              {mine.confirmation === "declined" && <p className="text-sm text-muted">Your captain has been told and may find a sub.</p>}
            </>
          )}
        </div>
      </div>
    );
  }

  const links = tok.calendarAccessHash ? await subscriptions(db, { invitation: token }) : null;
  const matches = await db
    .select()
    .from(match)
    .where(and(eq(match.teamId, t.id), eq(match.status, "scheduled"), gt(match.startsAt, new Date())))
    .orderBy(asc(match.startsAt));
  const answers = await db.select().from(availability).where(eq(availability.personId, p.id));
  const answerFor = (id: string) => answers.find((a) => a.matchId === id) ?? null;

  const focus = matches.find((m) => m.id === tapMatch) ?? matches.find((m) => !answerFor(m.id)) ?? matches[0];
  const rest = matches.filter((m) => m.id !== focus?.id);
  const where = (m: (typeof matches)[number]) =>
    [m.kind === "match" ? (m.homeAway === "home" ? "Home" : "Away") : null, m.venue].filter(Boolean).join(", ");
  const focusAnswer = focus ? answerFor(focus.id) : null;

  return (
    <div className="mx-auto max-w-md space-y-10 pt-2">
      {oneTap}
      {openPing}
      {t.demo && (
        <p className="rounded-xl bg-subtle px-4 py-3 text-sm">
          <span className="font-medium">Demo:</span> this is what {first} sees after tapping the link in a text.
          Answers you give here show up on your team.{" "}
          <Link href={`/teams/${t.id}/availability`} className="font-medium underline underline-offset-4">
            Back to the captain view
          </Link>
        </p>
      )}
      <p className="text-sm font-medium text-muted">{t.name}</p>
      {!focus && <p className="text-xl font-semibold">Nothing coming up right now.</p>}
      {focus && (
        <section aria-labelledby="ask-h" className="space-y-5">
          <div>
            <p className="text-muted">{longWhen(focus.startsAt, t.timezone)}</p>
            <h1 className="mt-1 text-[2.1rem] leading-tight font-semibold tracking-[-0.03em]">{focus.kind === "match" ? focus.opponent : eventName(focus)}</h1>
            {where(focus) && <p className="mt-1 text-muted">{where(focus)}</p>}
          </div>
          <h2 id="ask-h" className="text-xl font-semibold">
            {focus.kind === "match" ? "Can you play" : "Can you make it"}, {first}?
          </h2>
          <form action={playerAnswerAction} className="grid gap-2.5">
            <input type="hidden" name="token" value={token} />
            <input type="hidden" name="matchId" value={focus.id} />
            {RESPONSES.map((r) => (
              <SubmitButton
                key={r}
                name="response"
                value={r}
                pressed={focusAnswer?.response === r}
                className={`flex min-h-14 items-center justify-between rounded-2xl border px-5 text-[1.05rem] font-semibold ${focusAnswer?.response === r ? SELECTED : OFF}`}
              >
                {LONG[r]}
                {focusAnswer?.response === r && <span aria-hidden>✓</span>}
              </SubmitButton>
            ))}
          </form>
          <p className="text-sm text-muted">
            {focusAnswer ? "Saved. You can change it here any time, and your captain sees the change right away." : "Your captain sees your answer right away."}
          </p>
        </section>
      )}
      {links && <CalendarSubscribe key={tok.id} invitation={token} initial={links} />}
      {rest.length > 0 && (
        <section aria-labelledby="next-h">
          <h2 id="next-h" className="mb-1 font-semibold">Next up</h2>
          <ul className="divide-y divide-line border-y border-line">
            {rest.map((m) => {
              const a = answerFor(m.id);
              return (
                <li key={m.id} className="space-y-2 py-3">
                  <div>
                    <div>{longWhen(m.startsAt, t.timezone)}</div>
                    <div className="text-sm text-muted">{[eventName(m), where(m)].filter(Boolean).join(" · ")}</div>
                  </div>
                  <form action={playerAnswerAction} className="grid grid-cols-3 gap-2" aria-label={`Answer for ${longWhen(m.startsAt, t.timezone)}`}>
                    <input type="hidden" name="token" value={token} />
                    <input type="hidden" name="matchId" value={m.id} />
                    {RESPONSES.map((r) => (
                      <SubmitButton
                        key={r}
                        name="response"
                        value={r}
                        pressed={a?.response === r}
                        className={`min-h-11 rounded-full border px-2 text-sm font-semibold ${a?.response === r ? ON[r] : OFF}`}
                      >
                        {LABEL[r]}
                      </SubmitButton>
                    ))}
                  </form>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
