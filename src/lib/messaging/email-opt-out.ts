import { and, eq, isNull, or, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { delivery, person } from "@/db/schema";
import { hashToken } from "../tokens";

/** The email a "stop email" link came in. The link can do nothing else (ADR 0012). */
async function emailFor(db: DB, token: string) {
  const [row] = await db
    .select({ to: delivery.to, personId: person.id, demo: person.demo })
    .from(delivery)
    .innerJoin(person, eq(person.id, delivery.personId))
    .where(and(eq(delivery.unsubscribeHash, hashToken(token)), eq(delivery.channel, "email")));
  return row ? { ...row, to: row.to.toLowerCase() } : null;
}

/** Whether the address a link was sent to has stopped email. Null when the link isn't one of ours. */
export async function emailPreference(db: DB, token: string) {
  const sent = await emailFor(db, token);
  if (!sent) return null;
  const [out] = await db.select({ id: person.id }).from(person)
    .where(and(eq(person.demo, sent.demo), eq(person.optedOutEmail, sent.to))).limit(1);
  return { address: sent.to, stopped: !!out };
}

/**
 * Stop or restart email to the address a link was sent to, on every team and
 * for everyone who shares the address. Safe to repeat.
 */
export async function setEmailStopped(db: DB, token: string, stopped: boolean, now = new Date()) {
  const sent = await emailFor(db, token);
  if (!sent) return false;
  if (stopped) {
    await db.update(person).set({ optedOutEmail: sent.to, emailOptOutAt: now }).where(and(
      eq(person.demo, sent.demo),
      sql`${person.optedOutEmail} is distinct from ${sent.to}`,
      // Their address may have changed since. Remember the old one in case it comes back.
      or(sql`lower(${person.email}) = ${sent.to}`, and(eq(person.id, sent.personId), isNull(person.optedOutEmail))),
    ));
  } else {
    await db.update(person).set({ optedOutEmail: null, emailOptOutAt: null })
      .where(and(eq(person.demo, sent.demo), eq(person.optedOutEmail, sent.to)));
  }
  return true;
}

/** For a profile about to get this address: it stays stopped, whoever has it next. */
export async function existingOptOut(db: DB, email: string | null, demo: boolean) {
  if (!email) return null;
  const [out] = await db.select({ optedOutEmail: person.optedOutEmail, emailOptOutAt: person.emailOptOutAt }).from(person)
    .where(and(eq(person.demo, demo), eq(person.optedOutEmail, email.toLowerCase()))).limit(1);
  return out ?? null;
}
