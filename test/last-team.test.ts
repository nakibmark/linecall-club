import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "./db";
import { seedNct } from "@/db/seed-data";
import { loginToken, membership, session } from "@/db/schema";
import { hashToken } from "@/lib/tokens";
import { getLastTeam, startPath } from "@/lib/last-team";
import { confirmLoginAction, logoutAction } from "@/app/actions";
import { POST } from "@/app/teams/[teamId]/opened/route";

const jar = vi.hoisted(() => new Map<string, string>());
let db: Awaited<ReturnType<typeof createTestDb>>;
let captainId: string;
let a: string;
let b: string;
let theirs: string;

vi.mock("@/db", () => ({ getDb: async () => db }));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T>(fn: T) => fn }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  notFound: vi.fn(),
}));

const opened = async (teamId: string) =>
  (await POST(new Request("https://example.com", { method: "POST" }), { params: Promise.resolve({ teamId }) })).status;

beforeEach(async () => {
  vi.stubEnv("AUTH_PROVIDER", "legacy");
  db = await createTestDb();
  const mine = await seedNct(db, { captainEmail: "captain@example.com" });
  captainId = mine.captain.id;
  a = mine.team.id;
  b = (await seedNct(db, { captainId, players: [] })).team.id;
  theirs = (await seedNct(db, { captainEmail: "other@example.com", players: [] })).team.id;
  jar.clear();
  jar.set("cc_session", "mine");
  await db.insert(session).values({ tokenHash: hashToken("mine"), personId: captainId, expiresAt: new Date(Date.now() + 86400_000) });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await db.$client.close();
});

it("starts at the list of teams until one is opened, then at the last one opened", async () => {
  expect(await startPath()).toBe("/teams");
  expect(await opened(a)).toBe(204);
  expect(await startPath()).toBe(`/teams/${a}`);
  expect(await opened(b)).toBe(204);
  expect(await startPath()).toBe(`/teams/${b}`);
});

it("never remembers or names a team the person doesn't captain", async () => {
  await opened(a);
  expect(await opened(theirs)).toBe(404);
  expect(await opened("not-a-team")).toBe(404);
  expect(await startPath()).toBe(`/teams/${a}`);
  for (const forged of [theirs, "not-a-team"]) {
    jar.set("last_team", forged);
    expect(await getLastTeam()).toBeNull();
    expect(await startPath()).toBe("/teams");
  }
});

it("goes back to the list when they stop being the team's captain", async () => {
  await opened(a);
  await db.update(membership).set({ role: "player" }).where(eq(membership.teamId, a));
  expect(await startPath()).toBe("/teams");
});

it("remembers nothing for signed-out visitors", async () => {
  jar.delete("cc_session");
  expect(await opened(a)).toBe(404);
  expect(jar.has("last_team")).toBe(false);
});

it("opens the list of teams after signing in, and forgets the team on signing out", async () => {
  await opened(a);
  await db.insert(loginToken).values({ tokenHash: hashToken("link"), email: "captain@example.com", expiresAt: new Date(Date.now() + 60_000) });
  const fd = new FormData();
  fd.set("token", "link");
  await expect(confirmLoginAction(fd)).rejects.toThrow(/^redirect \/teams$/);
  await expect(logoutAction()).rejects.toThrow(/^redirect \/$/);
  expect(jar.has("last_team")).toBe(false);
});
