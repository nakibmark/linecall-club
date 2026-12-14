import { createHmac, timingSafeEqual } from "node:crypto";
import { getDb } from "@/db";
import { delivery, person } from "@/db/schema";
import { handleInboundSms } from "@/lib/availability";
import { appUrl } from "@/lib/messaging/notify";
import { and, eq } from "drizzle-orm";

/**
 * Twilio inbound SMS webhook. Point the Messaging Service's incoming-message
 * URL at {APP_URL}/api/sms/inbound. Requests are verified with the
 * X-Twilio-Signature header, and the reply goes back as TwiML.
 */
export async function POST(req: Request) {
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  if (!authToken) return new Response("SMS not configured", { status: 503 });

  const raw = await req.text();
  const params = Object.fromEntries(new URLSearchParams(raw));
  const url = `${appUrl()}/api/sms/inbound`;
  const expected = createHmac("sha1", authToken)
    .update(url + Object.keys(params).sort().map((k) => k + params[k]).join(""))
    .digest("base64");
  const given = req.headers.get("x-twilio-signature") ?? "";
  if (given.length !== expected.length || !timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
    return new Response("Bad signature", { status: 403 });
  }

  const from = params.From ?? "";
  const body = params.Body ?? "";
  const db = await getDb();
  const reply = await handleInboundSms(db, from, body);
  if (reply) {
    const [p] = await db.select().from(person).where(and(eq(person.phone, from), eq(person.demo, false)));
    await db.insert(delivery).values({
      personId: p?.id ?? null,
      channel: "sms",
      to: from,
      body: reply,
      kind: "reply",
      status: "sent",
      provider: "twiml",
    });
  }
  const xml = `<?xml version="1.0" encoding="UTF-8"?><Response>${
    reply ? `<Message>${reply.replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c]!)}</Message>` : ""
  }</Response>`;
  return new Response(xml, { headers: { "Content-Type": "text/xml" } });
}
