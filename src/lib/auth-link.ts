import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { person } from "@/db/schema";

type Person = typeof person.$inferSelect;

/**
 * Find the person a Supabase Auth user signs in as.
 *
 * Already linked: that person. Otherwise link the oldest unlinked person with
 * the same (verified) email (never a made-up demo person). The unique index on person.auth_user_id means two
 * concurrent first sign-ins can't link the same auth user twice; the loser
 * re-reads the winner's link. Returns null when no person matches, which the
 * caller treats as signed out.
 */
export async function linkAuthUser(db: DB, authUserId: string, emailRaw: string | null | undefined): Promise<Person | null> {
  const linked = await byAuthUser(db, authUserId);
  if (linked) return linked;
  const email = emailRaw?.trim().toLowerCase();
  if (!email) return null;

  const [candidate] = await db
    .select({ id: person.id })
    .from(person)
    .where(and(sql`lower(${person.email}) = ${email}`, isNull(person.authUserId), eq(person.demo, false)))
    .orderBy(asc(person.createdAt), asc(person.id))
    .limit(1);
  if (!candidate) return null;

  try {
    const [row] = await db
      .update(person)
      .set({ authUserId })
      .where(and(eq(person.id, candidate.id), isNull(person.authUserId)))
      .returning();
    if (row) return row;
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
  }
  // Someone else linked first (this auth user to another row, or another auth
  // user to this row). Whatever is linked to us now is the answer.
  return byAuthUser(db, authUserId);
}

async function byAuthUser(db: DB, authUserId: string) {
  const [row] = await db.select().from(person).where(eq(person.authUserId, authUserId));
  return row ?? null;
}

function isUniqueViolation(e: unknown): boolean {
  for (let cur: unknown = e; cur && typeof cur === "object"; cur = (cur as { cause?: unknown }).cause) {
    if ((cur as { code?: unknown }).code === "23505") return true;
  }
  return false;
}
