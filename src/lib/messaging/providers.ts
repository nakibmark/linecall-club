import { z } from "zod";

const smsReceipt = z.object({ sid: z.string().trim().min(1) });
const emailReceipt = z.object({ id: z.string().trim().min(1) });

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
    if (!res.ok) return rejected("resend", res.status);
    const receipt = emailReceipt.safeParse(await res.json());
    if (receipt.success) return { status: "sent", provider: "resend", providerId: receipt.data.id };
  } catch {
    // The provider may have accepted the request before the connection closed.
  }
  return { status: "unknown", provider: "resend", error: "No provider receipt" };
}
