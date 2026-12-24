import { z } from "zod";
import type { Person } from "@/db/schema";
import { outboxEnabled } from "../outbox-access";

export type Channel = "sms" | "email";
type Contact = Pick<Person, "phone" | "email" | "smsOptOut" | "optedOutEmail"> & Partial<Pick<Person, "channel" | "demo">>;

export function providerStatus() {
  return {
    sms: !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && (process.env.TWILIO_MESSAGING_SERVICE_SID || process.env.TWILIO_FROM)),
    email: !!(process.env.RESEND_API_KEY && process.env.EMAIL_FROM),
  };
}

// Simulate both channels for demos and provider-free local development.
// Once a provider is connected, a missing provider cannot intercept fallback.
export function deliveryMode(demo = false) {
  const providers = providerStatus();
  const simulated = demo || (!providers.sms && !providers.email && outboxEnabled());
  return { simulated, sms: simulated || providers.sms, email: simulated || providers.email };
}

export const address = z.email();

/** The opt-out belongs to the address, so correcting or replacing it makes email work again. */
export function emailOptedOut(p: Pick<Person, "email" | "optedOutEmail">) {
  return !!p.email && p.email.toLowerCase() === p.optedOutEmail;
}

export function channelsFor(p: Contact, mode = deliveryMode(p.demo)): Channel[] {
  const order: Channel[] = p.channel === "email" ? ["email", "sms"] : ["sms", "email"];
  return order.filter(channel => channel === "sms"
    ? mode.sms && !!p.phone && !p.smsOptOut
    : mode.email && address.safeParse(p.email).success && !emailOptedOut(p));
}

/** What someone opted out of, when that leaves no way to message them. Their captain has to contact them. */
export function optedOutOf(p: Contact) {
  if (channelsFor(p).length) return null;
  return [p.phone && p.smsOptOut && "texts", emailOptedOut(p) && "email"].filter(Boolean).join(" and ") || null;
}
