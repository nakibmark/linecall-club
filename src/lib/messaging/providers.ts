import { z } from "zod";

const smsReceipt = z.object({ sid: z.string().trim().min(1) });
const emailReceipt = z.object({ id: z.string().trim().min(1) });
const batchReceipt = z.object({
  data: z.array(z.unknown()),
  errors: z.array(z.object({ index: z.number().int(), message: z.string() })).nullish().transform((e) => e ?? []),
});
const resendError = z.object({ name: z.string() });

// An interrupted request or an unrecognizable success may already have
// reached the provider. Do not fail over or offer a blind retry.
function rejected(provider: string, status: number): SendResult {
  return { status: status >= 500 || status === 408 ? "unknown" : "failed", provider, error: `HTTP ${status}` };
}

export type SendResult = {
  status: "sent" | "failed" | "outbox" | "unknown";
  provider: string;
  providerId?: string;
  error?: string;
};

export async function sendSms(to: string, body: string): Promise<SendResult> {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const auth = process.env.TWILIO_AUTH_TOKEN;
  const service = process.env.TWILIO_MESSAGING_SERVICE_SID;
  const from = process.env.TWILIO_FROM;
  if (!sid || !auth || !(service || from)) return { status: "outbox", provider: "outbox" };

  const form = new URLSearchParams({ To: to, Body: body });
  if (service) form.set("MessagingServiceSid", service);
  else form.set("From", from!);
  try {
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${sid}:${auth}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form,
    });
    if (!res.ok) return rejected("twilio", res.status);
    const receipt = smsReceipt.safeParse(await res.json());
    if (receipt.success) return { status: "sent", provider: "twilio", providerId: receipt.data.sid };
  } catch {
    // The provider may have accepted the request before the connection closed.
  }
  return { status: "unknown", provider: "twilio", error: "No provider receipt" };
}

export type EmailOptions = {
  /** Who an answer to the email reaches. Nobody reads the sending address. */
  replyTo?: string[];
  /** A POST here stops email to this address (RFC 8058), for the mail app's own unsubscribe button. */
  unsubscribeUrl?: string;
};

export type Email = EmailOptions & { to: string; subject: string; text: string; html?: string };

/** The most emails Resend takes in one request. */
export const EMAIL_BATCH_LIMIT = 100;

const RESEND_TIMEOUT_MS = 30_000;
const RATE_LIMIT_RETRIES = 3;
/** Resend's rate limit resets every second. A longer wait is something else, and a captain may be watching. */
const RATE_LIMIT_MAX_WAIT_S = 5;

const NO_RECEIPT: SendResult = { status: "unknown", provider: "resend", error: "No provider receipt" };

function emailConfig() {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  return key && from ? { key, from } : null;
}

const emailPayload = (from: string, { to, subject, text, html, replyTo, unsubscribeUrl }: Email) => ({
  from, to, subject, text, html,
  ...(replyTo?.length && { reply_to: replyTo }),
  ...(unsubscribeUrl && {
    headers: { "List-Unsubscribe": `<${unsubscribeUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  }),
});

/** Seconds Resend wants us to wait before asking again. */
function retryAfter(headers: Headers) {
  for (const name of ["retry-after", "ratelimit-reset"]) {
    const raw = headers.get(name)?.trim();
    if (!raw) continue;
    const seconds = Number(raw);
    if (seconds >= 0) return seconds;
  }
  return 1;
}

/**
 * One request to Resend: its receipt, or what became of every email in it.
 *
 * Only a 429 is repeated, because it says the request was refused. The
 * idempotency key covers those repeats and nothing else: an attempt with an
 * uncertain outcome ends here as "unknown" and is never replayed (ADR 0013).
 */
async function postToResend(path: string, key: string, payload: unknown, headers?: Record<string, string>): Promise<{ receipt: unknown } | { result: SendResult }> {
  const request = {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID(), ...headers },
    body: JSON.stringify(payload),
  };
  try {
    for (let retries = 0; ; retries++) {
      const res = await fetch(`https://api.resend.com${path}`, { ...request, signal: AbortSignal.timeout(RESEND_TIMEOUT_MS) });
      if (res.ok) return { receipt: await res.json() };
      const name = resendError.safeParse(await res.json().catch(() => null)).data?.name;
      const wait = retryAfter(res.headers);
      // A used-up quota is a 429 too, but waiting doesn't help.
      if (res.status !== 429 || name?.includes("quota") || retries === RATE_LIMIT_RETRIES || wait > RATE_LIMIT_MAX_WAIT_S) {
        const result = rejected("resend", res.status);
        // A conflict means Resend already has a request with this key.
        return { result: { ...result, ...(res.status === 409 && { status: "unknown" }), error: [result.error, name].filter(Boolean).join(" ") } };
      }
      await new Promise((resolve) => setTimeout(resolve, wait * 1000));
    }
  } catch {
    // The provider may have accepted the request before the connection closed.
    return { result: NO_RECEIPT };
  }
}

function accepted(receipt: unknown): SendResult {
  const { data } = emailReceipt.safeParse(receipt);
  return data ? { status: "sent", provider: "resend", providerId: data.id } : NO_RECEIPT;
}

export async function sendEmail(to: string, subject: string, text: string, html?: string, opts: EmailOptions = {}): Promise<SendResult> {
  const config = emailConfig();
  if (!config) return { status: "outbox", provider: "outbox" };
  const res = await postToResend("/emails", config.key, emailPayload(config.from, { to, subject, text, html, ...opts }));
  return "receipt" in res ? accepted(res.receipt) : res.result;
}

/** Send up to EMAIL_BATCH_LIMIT different emails in one request. One result per email, in order. */
export async function sendEmailBatch(emails: Email[]): Promise<SendResult[]> {
  if (!emails.length) return [];
  const config = emailConfig();
  if (!config) return emails.map(() => ({ status: "outbox", provider: "outbox" }));
  const res = await postToResend("/emails/batch", config.key, emails.map((e) => emailPayload(config.from, e)), {
    // By default one bad address would reject the whole team's email.
    "x-batch-validation": "permissive",
  });
  if ("result" in res) return emails.map(() => res.result);
  const { data: receipt } = batchReceipt.safeParse(res.receipt);
  if (!receipt || receipt.errors.some((e) => !(e.index in emails))) return emails.map(() => NO_RECEIPT);

  // Receipts are in the order of the emails. Resend doesn't document whether a
  // refused email keeps an empty place there, so accept both. Any other count
  // can't be matched to people, so nobody is called sent or failed.
  const refused = new Map(receipt.errors.map((e) => [e.index, e.message]));
  const rest = receipt.data.values();
  const receipts =
    receipt.data.length === emails.length ? receipt.data
    : receipt.data.length === emails.length - refused.size ? emails.map((_, i) => (refused.has(i) ? null : rest.next().value))
    : null;
  if (!receipts) return emails.map(() => NO_RECEIPT);
  return emails.map((_, i) => {
    const result = accepted(receipts[i]);
    const error = refused.get(i);
    if (error === undefined) return result;
    // Refused, yet with a receipt: believe neither.
    return result.status === "sent" ? NO_RECEIPT : { status: "failed", provider: "resend", error };
  });
}
