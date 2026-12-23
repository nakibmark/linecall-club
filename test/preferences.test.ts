import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveColorModeAction, saveThemeAction, saveWhimsyAction } from "@/app/actions";
import type { DB } from "@/db";
import { createTestDb } from "./db";
import { COLOR_MODES, person, THEMES } from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import { requireUser } from "@/lib/auth";
import { courtOf, setAccountColorMode, setAccountTheme, setAccountWhimsy } from "@/lib/preferences";

let db: DB;
vi.mock("@/db", () => ({ getDb: async () => db }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn() }));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));

beforeEach(async () => {
  db = await createTestDb();
});

const prefsOf = async (id: string) =>
  (await db.select({ theme: person.theme, colorMode: person.colorMode }).from(person).where(eq(person.id, id)))[0];

const whimsyOf = async (id: string) => (await db.select({ whimsy: person.whimsy }).from(person).where(eq(person.id, id)))[0].whimsy;

describe("account preferences", () => {
  it("draws a court for every theme but Quiet until whimsy is disabled, and remembers that across themes", async () => {
    const [user] = await db.insert(person).values({ name: "Sam" }).returning();
    expect(user.whimsy).toBe(true);
    expect(THEMES.map((theme) => courtOf({ ...user, theme }))).toEqual(THEMES.map((theme) => (theme === "quiet" ? null : theme)));
    expect(THEMES.map((theme) => courtOf({ theme, whimsy: false }))).toEqual(THEMES.map(() => null));
    expect(courtOf(null)).toBeNull();
    expect(await setAccountWhimsy(db, user, false)).toHaveProperty("message");
    await setAccountTheme(db, user, "clay");
    expect(await whimsyOf(user.id)).toBe(false);
    for (const value of [null, undefined, "", "on", 1]) expect(await setAccountWhimsy(db, user, value)).toHaveProperty("error");
    expect(await whimsyOf(user.id)).toBe(false);
  });

  it("only disables whimsy for the signed-in account", async () => {
    const a = await seedNct(db);
    const b = await seedNct(db, { captainEmail: "b@example.com", captainPhone: "+18605559999" });
    vi.mocked(requireUser).mockResolvedValueOnce(a.captain);
    expect(await saveWhimsyAction(true)).toHaveProperty("message");
    expect(await whimsyOf(a.captain.id)).toBe(false);
    expect(await whimsyOf(a.players[0].id)).toBe(true);
    expect(await whimsyOf(b.captain.id)).toBe(true);
    // Whatever else a request carries is refused, not read as an account.
    vi.mocked(requireUser).mockResolvedValueOnce(a.captain);
    expect(await saveWhimsyAction({ disabled: false, personId: b.captain.id } as unknown as boolean)).toHaveProperty("error");
    expect(await whimsyOf(a.captain.id)).toBe(false);
    expect(await whimsyOf(b.captain.id)).toBe(true);
  });

  it("defaults to Quiet and Follow system and lets users without a team change either independently", async () => {
    const [user] = await db.insert(person).values({ name: "Sam" }).returning();
    expect(user.theme).toBe("quiet");
    expect(user.colorMode).toBe("system");
    for (const theme of [...THEMES, "quiet"]) {
      await setAccountTheme(db, user, theme);
      expect(await prefsOf(user.id)).toEqual({ theme, colorMode: "system" });
    }
    await setAccountTheme(db, user, "grass");
    for (const colorMode of [...COLOR_MODES, "system"]) {
      await setAccountColorMode(db, user, colorMode);
      expect(await prefsOf(user.id)).toEqual({ theme: "grass", colorMode });
    }
  });

  it("only changes the signed-in account even with forged cross-team IDs", async () => {
    const a = await seedNct(db);
    const b = await seedNct(db, { captainEmail: "b@example.com", captainPhone: "+18605559999" });

    vi.mocked(requireUser).mockResolvedValueOnce(a.captain);
    const themeForm = new FormData();
    themeForm.set("theme", "grass");
    themeForm.set("personId", b.captain.id);
    themeForm.set("teamId", b.team.id);
    expect(await saveThemeAction(undefined, themeForm)).toHaveProperty("message");
    expect(await prefsOf(a.captain.id)).toEqual({ theme: "grass", colorMode: "system" });
    expect(await prefsOf(a.players[0].id)).toEqual({ theme: "quiet", colorMode: "system" });
    expect(await prefsOf(b.captain.id)).toEqual({ theme: "quiet", colorMode: "system" });

    vi.mocked(requireUser).mockResolvedValueOnce(a.captain);
    const modeForm = new FormData();
    modeForm.set("colorMode", "dark");
    modeForm.set("personId", b.captain.id);
    modeForm.set("teamId", b.team.id);
    expect(await saveColorModeAction(undefined, modeForm)).toHaveProperty("message");
    expect(await prefsOf(a.captain.id)).toEqual({ theme: "grass", colorMode: "dark" });
    expect(await prefsOf(a.players[0].id)).toEqual({ theme: "quiet", colorMode: "system" });
    expect(await prefsOf(b.captain.id)).toEqual({ theme: "quiet", colorMode: "system" });
  });

  it("requires a signed-in user", async () => {
    vi.mocked(requireUser).mockRejectedValueOnce(new Error("Please sign in."));
    await expect(saveThemeAction(undefined, new FormData())).rejects.toThrow("Please sign in.");
    vi.mocked(requireUser).mockRejectedValueOnce(new Error("Please sign in."));
    await expect(saveColorModeAction(undefined, new FormData())).rejects.toThrow("Please sign in.");
    vi.mocked(requireUser).mockRejectedValueOnce(new Error("Please sign in."));
    await expect(saveWhimsyAction(true)).rejects.toThrow("Please sign in.");
  });

  it("rejects missing or unknown values in the service and enforces the allowed values in Postgres", async () => {
    const [user] = await db.insert(person).values({ name: "Alex", theme: "clay", colorMode: "light" }).returning();
    for (const value of [null, "", "unknown"]) {
      expect(await setAccountTheme(db, user, value)).toHaveProperty("error");
    }
    for (const value of [null, "", "auto", "unknown"]) {
      expect(await setAccountColorMode(db, user, value)).toHaveProperty("error");
    }
    await expect(db.execute(sql`update person set theme = 'unknown' where id = ${user.id}`)).rejects.toThrow();
    await expect(db.execute(sql`update person set color_mode = 'auto' where id = ${user.id}`)).rejects.toThrow();
    expect(await prefsOf(user.id)).toEqual({ theme: "clay", colorMode: "light" });
  });
});
