import { and, eq, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { person } from "@/db/schema";

/**
 * The existing person a roster line refers to, matched by phone, else email,
 * so one human is one row across teams. Demo teams only match demo people and
 * real teams only real people, so the demo can't look up or attach to anyone
 * real (and real rosters never pick up a made-up person).
 */
export async function findPersonByContact(db: DB, contact: { phone?: string | null; email?: string | null }, demo: boolean) {
  const sameKind = eq(person.demo, demo);
  const [existing] = contact.phone
    ? await db.select().from(person).where(and(eq(person.phone, contact.phone), sameKind))
    : contact.email
      ? await db.select().from(person).where(and(sql`lower(${person.email}) = ${contact.email.toLowerCase()}`, sameKind))
      : [];
  return existing ?? null;
}
