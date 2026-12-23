import { eq } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "@/db";
import { COLOR_MODES, person, THEMES, type Person } from "@/db/schema";
import type { Court } from "./courts";

/** The court someone's pages are drawn on, or null for the plain look: Quiet, or a theme with whimsy turned off. */
export function courtOf(user: Pick<Person, "theme" | "whimsy"> | null | undefined): Court | null {
  return user?.whimsy && user.theme !== "quiet" ? user.theme : null;
}

/** The account comes from the session. Team roles never grant access to someone else's preferences. */
export async function setAccountTheme(db: DB, actor: { id: string }, input: unknown) {
  const theme = z.enum(THEMES).safeParse(input);
  if (!theme.success) return { error: "Choose a theme from the list." };
  const [saved] = await db.update(person).set({ theme: theme.data }).where(eq(person.id, actor.id)).returning({ id: person.id });
  if (!saved) return { error: "Sign in again to save your theme." };
  return { message: "Theme saved." };
}

/** The account comes from the session. Team roles never grant access to someone else's preferences. */
export async function setAccountColorMode(db: DB, actor: { id: string }, input: unknown) {
  const colorMode = z.enum(COLOR_MODES).safeParse(input);
  if (!colorMode.success) return { error: "Choose Light, Dark, or Follow system." };
  const [saved] = await db
    .update(person)
    .set({ colorMode: colorMode.data })
    .where(eq(person.id, actor.id))
    .returning({ id: person.id });
  if (!saved) return { error: "Sign in again to save your appearance." };
  return { message: "Appearance saved." };
}

/** The account comes from the session. Team roles never grant access to someone else's preferences. */
export async function setAccountWhimsy(db: DB, actor: { id: string }, input: unknown) {
  const whimsy = z.boolean().safeParse(input);
  if (!whimsy.success) return { error: "Choose whether to disable whimsy." };
  const [saved] = await db.update(person).set({ whimsy: whimsy.data }).where(eq(person.id, actor.id)).returning({ id: person.id });
  if (!saved) return { error: "Sign in again to save your theme." };
  return { message: "Theme saved." };
}
