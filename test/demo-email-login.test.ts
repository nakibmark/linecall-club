import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "./db";
import { seedNct } from "@/db/seed-data";
import { loginToken, team } from "@/db/schema";
import { getCurrentUser, requireCaptain } from "@/lib/auth";
import { demoTeamCount } from "@/lib/demo";
import { isCaptainOf } from "@/lib/guards";
import { loginAction } from "@/app/actions";

const cookieJar = vi.hoisted(() => new Map<string, string>());
const redirectMock = vi.hoisted(() =>
  vi.fn((url: string): never => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
);

let db: Awaited<ReturnType<typeof createTestDb>>;

vi.mock("@/db", () => ({ getDb: async () => db }));
vi.mock("react", async (orig) => {
  const actual = await orig<typeof import("react")>();
  return { ...actual, cache: <T extends (...args: never[]) => unknown>(fn: T) => fn };
});
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = cookieJar.get(name);
      return value ? { value } : undefined;
    },
    set: (name: string, value: string) => {
      cookieJar.set(name, value);
    },
    delete: (name: string) => {
      cookieJar.delete(name);
    },
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: redirectMock,
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

function form(email: string) {
  const fd = new FormData();
  fd.set("email", email);
  return fd;
}

beforeEach(async () => {
  db = await createTestDb();
  cookieJar.clear();
  redirectMock.mockClear();
  vi.stubEnv("AUTH_PROVIDER", "legacy");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await db.$client.close();
});

describe("example.com demo login", () => {
  it("logs any @example.com address into an isolated demo session on Vercel previews", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("TRUSTED_LOGIN_EMAILS", "");

    const real = await seedNct(db, { captainEmail: "real@club.org" });

    await expect(loginAction(undefined, form("  Alice@Example.COM "))).rejects.toThrow(/NEXT_REDIRECT:\/teams\/.+/);
    const aliceUrl = redirectMock.mock.calls[0][0];
    const aliceTeamId = aliceUrl.replace("/teams/", "");

    const alice = await getCurrentUser();
    expect(alice?.demo).toBe(true);
    expect(await isCaptainOf(db, aliceTeamId, alice!.id)).toBe(true);
    // Cross-team isolation: demo captain cannot touch the real team.
    expect(await isCaptainOf(db, real.team.id, alice!.id)).toBe(false);
    await expect(requireCaptain(real.team.id)).rejects.toThrow(/captains/);
    expect(await db.select().from(loginToken)).toHaveLength(0);

    // A second @example.com login gets its own separate demo team and cannot access the first.
    await expect(loginAction(undefined, form("bob@example.com"))).rejects.toThrow(/NEXT_REDIRECT:\/teams\/.+/);
    const bobTeamId = redirectMock.mock.calls[1][0].replace("/teams/", "");
    expect(bobTeamId).not.toBe(aliceTeamId);

    const bob = await getCurrentUser();
    expect(bob?.demo).toBe(true);
    expect(bob?.id).not.toBe(alice?.id);
    expect(await isCaptainOf(db, bobTeamId, bob!.id)).toBe(true);
    expect(await isCaptainOf(db, aliceTeamId, bob!.id)).toBe(false);
    await expect(requireCaptain(aliceTeamId)).rejects.toThrow(/captains/);
  });

  it("never triggers demo mode in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("TRUSTED_LOGIN_EMAILS", "");

    const res = await loginAction(undefined, form("alice@example.com"));
    expect(res).toEqual({ message: "If that address has an account, a sign-in link is on its way" });
    expect(redirectMock).not.toHaveBeenCalled();
    expect(await demoTeamCount(db)).toBe(0);
    expect(await getCurrentUser()).toBeNull();
  });

  it("enforces DEMO_MAX_TEAMS cap on preview demo logins", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("DEMO_MAX_TEAMS", "1");

    await expect(loginAction(undefined, form("first@example.com"))).rejects.toThrow(/NEXT_REDIRECT:\/teams\/.+/);
    const res = await loginAction(undefined, form("second@example.com"));
    expect(res).toEqual({ error: "The demo is full right now, ask Mark to clear it" });
    expect(await demoTeamCount(db)).toBe(1);
  });

  it("keeps seeded LINECALL_LOCAL accounts on local sign-in while routing new @example.com emails to demo", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("LINECALL_LOCAL", "1");

    const seeded = await seedNct(db, { captainEmail: "captain@example.com" });
    const localRes = await loginAction(undefined, form("captain@example.com"));
    expect(localRes?.devLink).toContain("/auth/");
    expect(await demoTeamCount(db)).toBe(0);

    await expect(loginAction(undefined, form("guest@example.com"))).rejects.toThrow(/NEXT_REDIRECT:\/teams\/.+/);
    const guestTeamId = redirectMock.mock.calls[0][0].replace("/teams/", "");
    expect(guestTeamId).not.toBe(seeded.team.id);
    const [guestTeam] = await db.select().from(team).where(eq(team.id, guestTeamId));
    expect(guestTeam?.demo).toBe(true);
  });
});
