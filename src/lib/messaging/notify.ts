import { and, asc, eq, inArray } from "drizzle-orm";
import type { DB } from "@/db";
import { delivery, membership, person, team, type Person } from "@/db/schema";
import { hashToken, newToken } from "../tokens";
import { address, channelsFor, deliveryMode, type Channel } from "./channels";
import { withFooter } from "./email";
import { EMAIL_BATCH_LIMIT, sendEmail, sendEmailBatch, sendSms, type Email, type SendResult } from "./providers";

type Kind = (typeof delivery.$inferInsert)["kind"];

export type Outgoing = {
  kind: Kind;
  /** Plain text for SMS (keep it under ~300 characters). */
  sms: string;
  subject: string;
  /** Both versions of the email's body, from composeEmail. The shared layout and footer are added on sending. */
  email: string;
  html?: string;
  context?: { type: "availability" | "lineup"; matchIds: string[] };
  /** Override the logged send time (scheduler runs and tests pass their clock). */
  at?: Date;
};

export type Notice = { person: Person; msg: Outgoing };
type Attempt = SendResult & { channel: Channel };
type Job = Notice & { teamId: string; sandboxed: boolean; channels: Channel[]; attempts: Attempt[] };

const SANDBOXED: SendResult = { status: "outbox", provider: "demo" };

/** The team's active captains and co-captains with an address, for replies. */
async function leadersOf(db: DB, teamId: string) {
  const rows = await db
    .select({ id: person.id, name: person.name, email: person.email, role: membership.role })
    .from(membership)
    .innerJoin(person, eq(person.id, membership.personId))
    .where(and(eq(membership.teamId, teamId), eq(membership.active, true), inArray(membership.role, ["captain", "co-captain"])))
    .orderBy(asc(person.name), asc(person.id));
  return rows.flatMap((r) => (r.email && address.safeParse(r.email).success ? [{ ...r, email: r.email }] : []));
}
type Leader = Awaited<ReturnType<typeof leadersOf>>[number];

/**
 * Who gets the answer when someone replies to a team email: the captains, or
 * the co-captains when no captain has an address. Never the recipient.
 */
function repliesTo(leaders: Leader[], recipientId: string) {
  const reachable = leaders.filter((r) => r.id !== recipientId);
  const captains = reachable.filter((r) => r.role === "captain");
  return captains.length ? captains : reachable;
}

/**
 * Send each notice on the person's preferred channel, falling back to the
 * other one when that isn't possible or fails. Returns what was tried for each
 * notice, in order; every attempt is also logged in `delivery`.
 *
 * All the team's emails go out together, and texts one by one. This doesn't
 * know who has been told already: callers claim every recipient first, and
 * give a claim back only when nothing went out.
 */
async function deliver(db: DB, teamId: string, notices: Notice[]): Promise<Attempt[][]> {
  if (!notices.length) return [];
  const [[t], leaders] = await Promise.all([
    db.select({ demo: team.demo }).from(team).where(eq(team.id, teamId)),
    leadersOf(db, teamId),
  ]);
  const jobs: Job[] = notices.map((n) => {
    // Demo teams are sandboxes: their messages land in the Outbox whatever providers are configured.
    const sandboxed = n.person.demo || (t?.demo ?? false);
    return { ...n, teamId, sandboxed, channels: channelsFor(n.person, deliveryMode(sandboxed)), attempts: [] };
  });
  // Texts first, so the ones that fail join the email batch. The last pass is
  // for people who prefer email and whose email was refused.
  for (const channel of ["sms", "email", "sms"] as const) {
    const waiting = jobs.filter((j) => j.channels[j.attempts.length] === channel && (j.attempts.at(-1)?.status ?? "failed") === "failed");
    if (channel === "sms") for (const job of waiting) await textOne(db, job);
    else for (let i = 0; i < waiting.length; i += EMAIL_BATCH_LIMIT) await emailTogether(db, waiting.slice(i, i + EMAIL_BATCH_LIMIT), leaders);
  }
  return jobs.map((j) => j.attempts);
}

async function textOne(db: DB, job: Job) {
  const to = job.person.phone!;
  const result = job.sandboxed ? SANDBOXED : await sendSms(to, job.msg.sms);
  await record(db, [{ job, channel: "sms", to, body: job.msg.sms, result }]);
}

async function emailTogether(db: DB, jobs: Job[], leaders: Leader[]) {
  const drafts = jobs.map((job) => {
    const token = newToken();
    const captains = repliesTo(leaders, job.person.id);
    const email: Email = {
      to: job.person.email!,
      subject: job.msg.subject,
      ...withFooter(job.msg, { captains: captains.map((c) => c.name), stopUrl: `${appUrl()}/unsubscribe/${token}` }),
      replyTo: captains.map((c) => c.email),
      unsubscribeUrl: `${appUrl()}/api/unsubscribe/${token}`,
    };
    return { job, email, token };
  });
  const real = drafts.filter((d) => !d.job.sandboxed);
  const results = real.length === 1
    ? [await sendEmail(real[0].email.to, real[0].email.subject, real[0].email.text, real[0].email.html, real[0].email)]
    : real.length ? await sendEmailBatch(real.map((d) => d.email)) : [];
  const resultOf = new Map(real.map((d, i) => [d, results[i]]));
  await record(db, drafts.map((d) => ({
    job: d.job, channel: "email", to: d.email.to, subject: d.email.subject, body: d.email.text,
    unsubscribeHash: hashToken(d.token), result: resultOf.get(d) ?? SANDBOXED,
  })));
}

type Sent = { job: Job; channel: Channel; to: string; subject?: string; body: string; unsubscribeHash?: string; result: SendResult };

async function record(db: DB, sent: Sent[]) {
  for (const { job, channel, result } of sent) job.attempts.push({ channel, ...result });
  await db.insert(delivery).values(sent.map(({ job, result, body, ...columns }) => ({
    ...columns,
    ...result,
    personId: job.person.id,
    teamId: job.teamId,
    // The simulated inbox needs working links. Don't retain the new invitation
    // credentials in the delivery log after a real provider attempt.
    body: result.status === "outbox" ? body : body.replace(/\/(r|unsubscribe)\/[\w-]{22}(?:\.[\w-]{22})?/g, "/$1/[private]"),
    kind: job.msg.kind,
    context: job.msg.context,
    createdAt: job.msg.at,
  })));
}

/**
 * Message several people about one team, on the first channel that works for
 * each. A null means nothing went out to that person.
 */
export async function notifyAll(db: DB, teamId: string, notices: Notice[]) {
  return (await deliver(db, teamId, notices)).map((attempts) => {
    const last = attempts.at(-1);
    return last && last.status !== "failed" ? last : null;
  });
}

/** notifyAll for one person. */
export async function notifyPerson(db: DB, p: Person, { teamId, ...msg }: Outgoing & { teamId: string }) {
  const [result] = await notifyAll(db, teamId, [{ person: p, msg }]);
  return result;
}

/**
 * Message several people on every requested channel each can receive (used by
 * team broadcasts, where the captain picks the channels). Keep uncertain
 * attempts separate from accepted and simulated deliveries.
 */
export async function notifyOnChannels(db: DB, teamId: string, notices: (Notice & { channels: Channel[] })[]) {
  const results = notices.map(() => ({ channels: [] as Channel[], outcomes: [] as SendResult["status"][] }));
  // One notice per channel, each with only that contact, so none falls back to another.
  const each = notices.flatMap(({ person: p, msg, channels }, i) => [...new Set(channels)].map((channel) => ({
    result: results[i], msg, person: { ...p, phone: channel === "sms" ? p.phone : null, email: channel === "email" ? p.email : null },
  })));
  (await deliver(db, teamId, each)).forEach((attempts, i) => {
    for (const { channel, status } of attempts) {
      each[i].result.outcomes.push(status);
      if (status === "sent" || status === "outbox") each[i].result.channels.push(channel);
    }
  });
  return results;
}

type UrlEnv = Record<string, string | undefined>;

/**
 * Public base URL for links in messages and sign-in links.
 *
 * APP_URL wins when set. Otherwise, on a Vercel preview, links point at the
 * preview itself (its branch URL, else the deployment URL), so a sign-in link
 * opened from a preview signs you in there instead of on production. Elsewhere
 * on Vercel, the production domain.
 */
export function appUrl(env: UrlEnv = process.env) {
  const host =
    env.VERCEL_ENV === "preview"
      ? (env.VERCEL_BRANCH_URL ?? env.VERCEL_URL)
      : env.VERCEL_PROJECT_PRODUCTION_URL;
  return (env.APP_URL || (host ? `https://${host}` : "http://localhost:3000")).replace(/\/$/, "");
}
