import { io } from "next/cache";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { getDb } from "@/db";
import { delivery, inboundMessage, membership, person } from "@/db/schema";
import { userOrRedirect } from "@/lib/auth";
import { outboxAllowedFor, outboxEnabled } from "@/lib/outbox-access";
import { ActionForm, SubmitButton } from "@/components/forms";
import { loadSampleTeamAction, runSchedulerAction, simulateSmsAction } from "@/app/actions";
import { Bone } from "@/components/skeleton";

export const metadata = { title: "Outbox · Line Call Club" };

/**
 * Until a texting number and email sender are set up, every message lands
 * here instead. Reply as any player to test the text-reply flow.
 */
export default function Outbox() {
  if (!outboxEnabled()) notFound();
  return (
    <Suspense
      fallback={
        <div className="space-y-3" role="status" aria-label="Loading">
          <Bone className="h-8 w-32" />
          {[0, 1, 2, 3].map((i) => (
            <Bone key={i} className="h-16 w-full" />
          ))}
        </div>
      }
    >
      <OutboxContent />
    </Suspense>
  );
}

async function OutboxContent() {
  await io();
  const user = await userOrRedirect();
  if (!outboxAllowedFor(user.email)) notFound();
  const db = await getDb();
  const teamIds = (
    await db
      .select({ teamId: membership.teamId })
      .from(membership)
      .where(and(eq(membership.personId, user.id), eq(membership.active, true), inArray(membership.role, ["captain", "co-captain"])))
  ).map((r) => r.teamId);
  const rows = await db
    .select({ d: delivery, name: person.name })
    .from(delivery)
    .leftJoin(person, eq(person.id, delivery.personId))
    .where(
      or(
        teamIds.length ? inArray(delivery.teamId, teamIds) : undefined,
        and(isNull(delivery.teamId), eq(delivery.to, user.email ?? "")),
      ),
    )
    .orderBy(desc(delivery.createdAt))
    .limit(150);
  const memberIds = teamIds.length
    ? (await db.select({ id: membership.personId }).from(membership).where(inArray(membership.teamId, teamIds))).map((r) => r.id)
    : [];
  const inbound = memberIds.length
    ? await db
        .select({ m: inboundMessage, name: person.name })
        .from(inboundMessage)
        .leftJoin(person, eq(person.id, inboundMessage.personId))
        .where(inArray(inboundMessage.personId, memberIds))
        .orderBy(desc(inboundMessage.createdAt))
        .limit(20)
    : [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="h1">Outbox</h1>
        <p className="muted">
          Texting and email aren&apos;t connected yet, so messages are stored here instead of sent. Open a link to answer as
          that player, or reply to a text below.
        </p>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <ActionForm action={simulateSmsAction} className="card space-y-2" resetOnSuccess>
          <h2 className="h2">Text Line Call Club as a player</h2>
          <div className="grid grid-cols-[9rem_1fr] gap-2">
            <input name="from" placeholder="860-555-0101" className="input" required />
            <input name="body" placeholder="Y, N, M or 1Y 2N" className="input" required />
          </div>
          <SubmitButton>Send text</SubmitButton>
        </ActionForm>
        <ActionForm action={runSchedulerAction} className="card space-y-2">
          <h2 className="h2">Scheduler</h2>
          <p className="muted">
            Runs hourly in production: sends asks that are due, reminders to non-responders and captain alerts.
          </p>
          <SubmitButton className="btn">Run it now</SubmitButton>
        </ActionForm>
        <ActionForm action={loadSampleTeamAction} className="card space-y-2 md:col-span-2">
          <h2 className="h2">Sample team</h2>
          <p className="muted">
            Adds a copy of Riverbend Aces (NCT 3.0 men) with 13 made-up players and 8 sample matches, with you as captain.
            Their phone numbers are fake, so it&apos;s safe to try even after texting is connected.
          </p>
          <SubmitButton className="btn">Load sample team</SubmitButton>
        </ActionForm>
      </div>

      {inbound.length > 0 && (
        <section className="space-y-2">
          <h2 className="h2">Texts received</h2>
          <ul className="card divide-y divide-line text-sm">
            {inbound.map(({ m, name }) => (
              <li key={m.id} className="flex justify-between gap-2 py-1.5">
                <span>
                  <b>{name ?? m.from}</b>: {m.body}
                </span>
                <span className="text-muted">{m.outcome}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="space-y-2">
        <h2 className="h2">Sent ({rows.length})</h2>
        <ul className="space-y-2">
          {rows.map(({ d, name }) => (
            <li key={d.id} className="card space-y-1 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-md bg-accent-soft px-2 py-0.5 text-xs font-semibold text-accent">
                  {d.channel === "sms" ? "Text" : "Email"}
                </span>
                <span className="font-medium">{name ?? d.to}</span>
                <span className="text-muted">{d.to}</span>
                <span className="text-muted">· {d.kind}</span>
                <span className="ml-auto text-xs text-muted">{d.createdAt.toLocaleString("en-US", { timeZone: "America/New_York" })}</span>
              </div>
              {d.subject && <div className="font-medium">{d.subject}</div>}
              <Body text={d.body} />
              {d.status === "failed" && <div className="text-no">Failed: {d.error}</div>}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function Body({ text }: { text: string }) {
  const parts = text.split(/(https?:\/\/\S+)/g);
  return (
    <p className="whitespace-pre-wrap break-words">
      {parts.map((part, i) =>
        /^https?:\/\//.test(part) ? (
          <a key={i} href={part} className="text-accent underline">
            {part}
          </a>
        ) : (
          part
        ),
      )}
    </p>
  );
}
