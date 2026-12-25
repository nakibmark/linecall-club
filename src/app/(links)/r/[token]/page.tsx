import { subscriptions } from "@/lib/calendar/subscriptions";
import { AnswerDeck, type AnswerCard } from "@/components/answer-deck";
import { CalendarSubscribe } from "@/components/calendar-subscribe";
import { CHOICE, Tick } from "@/components/choice";
import type { Metadata } from "next";
import { io } from "next/cache";
import { cookies } from "next/headers";
import Link from "next/link";
import { Suspense } from "react";
import { format } from "date-fns";
import { and, asc, eq, gt } from "drizzle-orm";
import { getDb, type DB } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { courtOf } from "@/lib/preferences";
import { availability, broadcast, broadcastRecipient, lineup, lineupSlot, match, person, team, RESPONSES, type Response } from "@/db/schema";
import { playerSpots, resolveToken } from "@/lib/availability";
import { DECK_COOKIE } from "@/lib/answer-deck";
import { restoreDeck } from "@/lib/answer-deck-restore";
import { inTz, longWhen, ymd } from "@/lib/time";
import { AutoSubmit, SubmitButton } from "@/components/forms";
import { ForgetPlayerPage, RememberPlayerPage } from "@/components/last-player-page";
import { broadcastAnswerAction, broadcastOpenedAction, playerAnswerAction } from "@/app/actions";
import { eventName } from "@/lib/events";
import { Bone } from "@/components/skeleton";

export const metadata: Metadata = {
  title: "Can you play? · Line Call Club",
  robots: { index: false },
  // The site's manifest starts at the captains' sign-in. Without one, an iPhone
  // adds this page itself to the Home Screen. RememberPlayerPage covers Android.
  manifest: null,
  appleWebApp: { capable: true, title: "Line Call" },
  other: { "apple-mobile-web-app-capable": "yes" },
};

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
    <div className="mx-auto max-w-md space-y-4 pt-2" role="status" aria-label="Loading">
      <Bone className="h-4 w-32" />
      <Bone className="h-9 w-64" />
      <div className="space-y-4 rounded-2xl border border-line p-5">
        <Bone className="h-7 w-52" />
        <Bone className="h-4 w-40" />
        <Bone className="h-52 w-full" />
        <Bone className="h-14 w-full" />
      </div>
    </div>
  );
}

/** The team's events still to come, with this player's answer and place in each lineup. */
async function upcomingEvents(db: DB, { personId, teamId }: { personId: string; teamId: string }) {
  const rows = await db
    .select({ match, answer: availability })
    .from(match)
    .leftJoin(availability, and(eq(availability.matchId, match.id), eq(availability.personId, personId)))
    .where(and(eq(match.teamId, teamId), eq(match.status, "scheduled"), gt(match.startsAt, new Date())))
    .orderBy(asc(match.startsAt));
  const spots = await playerSpots(db, personId, rows.map((r) => r.match.id));
  return rows.map((r) => ({ ...r, spot: spots.get(r.match.id) ?? null }));
}

async function RespondContent({ params, searchParams }: PageProps<"/r/[token]">) {
  await io();
  const { token } = await params;
  const sp = await searchParams;
  const db = await getDb({ manyQueries: true });
  const tok = await resolveToken(db, token);
  if (!tok) {
    return (
      <div className="mx-auto max-w-md space-y-1 pt-6">
        <ForgetPlayerPage />
        <p className="text-xl font-semibold">This link has expired</p>
        <p className="muted">Reply to your latest text from Line Call Club, or ask your captain for a fresh link</p>
      </div>
    );
  }
  const forBroadcast = tok.kind === "broadcast" && !!tok.broadcastId;
  const forLineup = tok.kind === "lineup" && !!tok.matchId;
  const [[p], [t], upcoming, links] = await Promise.all([
    db.select().from(person).where(eq(person.id, tok.personId)),
    db.select().from(team).where(eq(team.id, tok.teamId)),
    forBroadcast || forLineup ? null : upcomingEvents(db, tok),
    !forBroadcast && !forLineup && tok.calendarAccessHash ? subscriptions(db, { invitation: token }) : null,
  ]);
  const first = p.name.split(" ")[0];
  const remember = <RememberPlayerPage />;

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

  if (forBroadcast && tok.broadcastId) {
    const [[b], [mine]] = await Promise.all([
      db.select().from(broadcast).where(eq(broadcast.id, tok.broadcastId)),
      db
        .select()
        .from(broadcastRecipient)
        .where(and(eq(broadcastRecipient.broadcastId, tok.broadcastId), eq(broadcastRecipient.personId, p.id))),
    ]);
    return (
      <div className="mx-auto max-w-lg space-y-4">
        {openPing}
        {remember}
        <p className="muted">{t.name}</p>
        <div className="space-y-4">
          <h1 className="font-display text-3xl font-medium tracking-[-0.015em]">{b.title}</h1>
          {b.body && <p className="whitespace-pre-line">{b.body}</p>}
          {b.kind === "survey" ? (
            <form action={broadcastAnswerAction} className="grid gap-2">
              <input type="hidden" name="token" value={token} />
              {(b.options ?? []).map((o) => (
                <SubmitButton
                  key={o}
                  name="answer"
                  value={o}
                  pressed={mine?.answer === o}
                  className={`flex min-h-14 items-center justify-between gap-3 rounded-2xl px-5 py-3 text-left ${CHOICE}`}
                >
                  {o}
                  <Tick />
                </SubmitButton>
              ))}
              {mine?.answer && <p className="text-sm text-muted">Saved</p>}
            </form>
          ) : (
            <form action={broadcastAnswerAction}>
              <input type="hidden" name="token" value={token} />
              <SubmitButton name="answer" value="ack" pressed={!!mine?.answer} className={`min-h-14 w-full rounded-2xl px-5 py-3 ${CHOICE}`}>
                Got it <Tick />
              </SubmitButton>
            </form>
          )}
        </div>
      </div>
    );
  }

  if (forLineup && tok.matchId) {
    const [m] = await db.select().from(match).where(eq(match.id, tok.matchId));
    if (!m || m.status === "cancelled") {
      return (
        <div className="mx-auto max-w-md space-y-4">
          <p className="muted">{t.name}</p>
          <div className="space-y-2">
            <h1 className="font-display text-3xl font-medium tracking-[-0.015em]">{first}, this match was cancelled</h1>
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
        {remember}
        <p className="muted">{t.name}</p>
        <div className="space-y-4">
          <h1 className="font-display text-3xl font-medium tracking-[-0.015em]">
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
                  pressed={mine.confirmation === "confirmed"}
                  className={`min-h-14 flex-1 rounded-2xl px-4 py-3 ${CHOICE}`}
                >
                  {mine.confirmation === "confirmed" ? "Confirmed" : "Confirm"} <Tick />
                </SubmitButton>
                <SubmitButton
                  name="response"
                  value="no"
                  pressed={mine.confirmation === "declined"}
                  className={`min-h-14 flex-1 rounded-2xl px-4 py-3 ${CHOICE}`}
                >
                  Can&apos;t make it <Tick />
                </SubmitButton>
              </form>
              {mine.confirmation === "declined" && <p className="text-sm text-muted">Your captain may find a sub. If you can play after all, tap Confirm soon</p>}
            </>
          )}
        </div>
      </div>
    );
  }

  const cards: AnswerCard[] = (upcoming ?? []).map(({ match: m, answer, spot }) => {
    const at = inTz(m.startsAt, t.timezone);
    return {
      id: m.id,
      isMatch: m.kind === "match",
      day: ymd(m.startsAt, t.timezone),
      date: format(at, "EEEE, MMMM d"),
      shortDate: format(at, "EEE, MMM d"),
      time: format(at, "h:mm a"),
      name: eventName(m),
      place: [m.kind === "match" ? (m.homeAway === "home" ? "Home" : "Away") : null, m.venue].filter(Boolean).join(", "),
      answer: answer?.response ?? null,
      spot,
    };
  });
  const tapped = cards.find((c) => c.id === tapMatch);
  // A link to one event puts it on top. Loading the page again (the address no
  // longer has ?m=) keeps whatever was on top.
  const saved = (await cookies()).get(DECK_COOKIE)?.value;
  const deck = restoreDeck(saved, cards, sp.m || !saved ? tapMatch : null);

  return (
    <div className="mx-auto max-w-md space-y-8 pt-2 short:space-y-3 short:pt-0">
      {openPing}
      {remember}
      {t.demo && (
        <p className="rounded-xl bg-subtle px-4 py-3 text-sm">
          <span className="font-medium">Demo:</span> this is what {first} sees from a text link, and answers you tap
          here update your team.{" "}
          <Link href={`/teams/${t.id}/availability`} prefetch={false} className="font-medium underline underline-offset-4">
            Back to captain view
          </Link>
        </p>
      )}
      <div className="space-y-8">
        <p className="mb-1 text-sm font-medium text-muted">{t.name}</p>
        <AnswerDeck
          token={token}
          first={first}
          cards={cards}
          start={deck}
          tap={tapped && tapAnswer ? { id: tapped.id, to: tapAnswer } : undefined}
          missed={!!tapAnswer && !tapped}
          court={courtOf(await getCurrentUser())}
        >
          {links && <CalendarSubscribe key={tok.id} invitation={token} initial={links} />}
        </AnswerDeck>
      </div>
    </div>
  );
}
