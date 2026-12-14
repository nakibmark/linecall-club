/**
 * Outbound message providers. With no credentials configured, messages go to
 * the "outbox" (stored in the delivery table and shown at /dev/outbox), which
 * is how the app runs before a texting number is registered.
 */

export type SendResult = {
  status: "sent" | "failed" | "outbox";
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
    const json = (await res.json()) as { sid?: string; message?: string };
    if (!res.ok) return { status: "failed", provider: "twilio", error: json.message ?? `HTTP ${res.status}` };
    return { status: "sent", provider: "twilio", providerId: json.sid };
  } catch (e) {
    return { status: "failed", provider: "twilio", error: String(e) };
  }
}

export async function sendEmail(to: string, subject: string, text: string, html?: string): Promise<SendResult> {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!key || !from) return { status: "outbox", provider: "outbox" };
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to, subject, text, html }),
    });
    const json = (await res.json()) as { id?: string; message?: string };
    if (!res.ok) return { status: "failed", provider: "resend", error: json.message ?? `HTTP ${res.status}` };
    return { status: "sent", provider: "resend", providerId: json.id };
  } catch (e) {
    return { status: "failed", provider: "resend", error: String(e) };
  }
}
