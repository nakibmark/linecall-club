import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveThemeAction } from "@/app/actions";
import type { DB } from "@/db";
import { createPgliteDb } from "@/db/pglite";
import { person, THEMES } from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import { requireUser } from "@/lib/auth";
import { setAccountTheme } from "@/lib/preferences";

let db: DB;
vi.mock("@/db", () => ({ getDb: async () => db }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn() }));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));

beforeEach(async () => {
  db = await createPgliteDb("memory://");
});

const themeOf = async (id: string) =>
  (await db.select({ theme: person.theme }).from(person).where(eq(person.id, id)))[0].theme;

describe("account preferences", () => {
  it("defaults to Quiet and lets users without a team choose any theme and switch back", async () => {
    const [user] = await db.insert(person).values({ name: "Sam" }).returning();
    expect(user.theme).toBe("quiet");
    for (const theme of [...THEMES, "quiet"]) {
      await setAccountTheme(db, user, theme);
      expect(await themeOf(user.id)).toBe(theme);
    }
  });

  it("only changes the signed-in account even with forged cross-team IDs", async () => {
    const a = await seedNct(db);
    const b = await seedNct(db, { captainEmail: "b@example.com", captainPhone: "+18605559999" });
    vi.mocked(requireUser).mockResolvedValueOnce(a.captain);
    const form = new FormData();
    form.set("theme", "grass");
    form.set("personId", b.captain.id);
    form.set("teamId", b.team.id);
    expect(await saveThemeAction(undefined, form)).toHaveProperty("message");
    expect(await themeOf(a.captain.id)).toBe("grass");
    expect(await themeOf(a.players[0].id)).toBe("quiet");
    expect(await themeOf(b.captain.id)).toBe("quiet");
  });

  it("requires a signed-in user", async () => {
    vi.mocked(requireUser).mockRejectedValueOnce(new Error("Please sign in."));
    await expect(saveThemeAction(undefined, new FormData())).rejects.toThrow("Please sign in.");
  });

  it("rejects missing or unknown themes in the service and enforces the allowed values in Postgres", async () => {
    const [user] = await db.insert(person).values({ name: "Alex", theme: "clay" }).returning();
    for (const value of [null, "", "unknown"]) {
      expect(await setAccountTheme(db, user, value)).toHaveProperty("error");
    }
    await expect(db.execute(sql`update person set theme = 'unknown' where id = ${user.id}`)).rejects.toThrow();
    expect(await themeOf(user.id)).toBe("clay");
  });
});
