import { eq } from "drizzle-orm";
import type { DB } from "@/db";
import { delivery, team, type Person } from "@/db/schema";
import { channelsFor, deliveryMode } from "./channels";
import { sendEmail, sendSms, type SendResult } from "./providers";

type Kind = (typeof delivery.$inferInsert)["kind"];

export type Outgoing = {
  kind: Kind;
  /** The team the message is about. Required: demo teams never reach a provider. */
  teamId: string;
  /** Plain text for SMS (keep it under ~300 characters). */
  sms: string;
  subject: string;
  /** Plain-text email body. */
  email: string;
  html?: string;
  context?: { type: "availability" | "lineup"; matchIds: string[] };
  /** Override the logged send time (scheduler runs and tests pass their clock). */
  at?: Date;
};

/** Demo teams are sandboxes: their messages land in the Outbox whatever providers are configured. */
async function isDemoTeam(db: DB, teamId: string) {
  const [t] = await db.select({ demo: team.demo }).from(team).where(eq(team.id, teamId));
  return t?.demo ?? false;
}

const SANDBOXED: SendResult = { status: "outbox", provider: "demo" };

/**
 * Send to one person on their preferred channel, falling back to email when
 * SMS isn't possible or fails. Every attempt is logged in `delivery`.
 */
export async function notifyPerson(db: DB, p: Person, msg: Outgoing) {
  const sandboxed = p.demo || (await isDemoTeam(db, msg.teamId));
  const order = channelsFor(p, deliveryMode(sandboxed));
  for (const channel of order) {
    const to = channel === "sms" ? p.phone! : p.email!;
    const result = sandboxed
      ? SANDBOXED
      : channel === "sms"
        ? await sendSms(to, msg.sms)
        : await sendEmail(to, msg.subject, msg.email, msg.html);
    // The simulated inbox needs working links. Don't retain the new invitation
    // credentials in the delivery log after a real provider attempt.
    const body = channel === "sms" ? msg.sms : msg.email;
    await db.insert(delivery).values({
      personId: p.id,
      teamId: msg.teamId,
      channel,
      to,
      subject: channel === "email" ? msg.subject : null,
      body: result.status === "outbox" ? body : body.replace(/\/r\/[\w-]{22}(?:\.[\w-]{22})?/g, "/r/[private]"),
      kind: msg.kind,
      context: msg.context,
      status: result.status,
      provider: result.provider,
      providerId: result.providerId,
      error: result.error,
      ...(msg.at ? { createdAt: msg.at } : {}),
    });
    if (result.status === "unknown") return { channel, ...result };
    if (result.status !== "failed") return { channel, ...result };
  }
  return null;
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

/**
 * Send on every requested channel the person can receive (used by team
 * broadcasts, where the captain picks the channels). Keep uncertain attempts
 * separate from accepted and simulated deliveries.
 */
export async function notifyOnChannels(db: DB, p: Person, msg: Outgoing, channels: ("sms" | "email")[]) {
  const used: ("sms" | "email")[] = [];
  const outcomes: SendResult["status"][] = [];
  const reachable = channelsFor(p, deliveryMode(p.demo || await isDemoTeam(db, msg.teamId)));
  for (const channel of new Set(channels)) {
    if (!reachable.includes(channel)) continue;
    const r = await notifyPerson(db, { ...p, phone: channel === "sms" ? p.phone : null, email: channel === "email" ? p.email : null }, msg);
    outcomes.push(r?.status ?? "failed");
    if (r && r.status !== "unknown") used.push(channel);
  }
  return { channels: used, outcomes };
}
