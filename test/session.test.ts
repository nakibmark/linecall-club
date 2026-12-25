import { readdirSync } from "node:fs";
import { createChunks } from "@supabase/ssr";
import { unstable_doesMiddlewareMatch as runsOn } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "./db";
import { startSupabaseStub } from "./runtime/supabase-stub";
import { seedNct } from "@/db/seed-data";
import { person } from "@/db/schema";
import { confirmSupabaseLogin, getCurrentUser, logout, startDemoSession } from "@/lib/auth";
import { config, proxy } from "@/proxy";

// Presenting an old refresh token ends a captain's session everywhere, so who
// may present one is limited to the proxy, on pages that need a sign-in.
// test/runtime/session.runtime.ts checks the same on the real server.

describe("where the proxy refreshes a session", () => {
  const proxied = (url: string) => runsOn({ config, url });
  const routes = readdirSync("src/app", { recursive: true, encoding: "utf8" }).filter((file) => /(^|\/)(page|route)\.[jt]sx?$/.test(file));
  const urlOf = (file: string) => `/${file.split("/").slice(0, -1).filter((part) => !part.startsWith("(")).join("/").replace(/\[\w+\]/g, "x")}`;

  it("is every page and download that needs a sign-in, and nothing a private link opens", () => {
    expect(routes.length).toBeGreaterThan(20);
    for (const file of routes) expect(proxied(urlOf(file)), file).toBe(!/^(\(links\)|api)\//.test(file));
  });

  // The analytics script's address is different for each project, so there's no list of what to leave out.
  it.each(["/manifest.webmanifest", "/_vercel/insights/view", "/3f1c9a/view", "/_next/static/chunks/main.js"])("isn't %s, which any page can load", (url) => {
    expect(proxied(url)).toBe(false);
  });
});

const COOKIE = "sb-localhost-auth-token";
const captain = { id: "11111111-1111-4111-8111-111111111111", email: "captain@example.com" };
let db: Awaited<ReturnType<typeof createTestDb>>;
let supabase: Awaited<ReturnType<typeof startSupabaseStub>>;
const jar = new Map<string, string>();
const set = vi.fn();
vi.mock("@/db", () => ({ getDb: async () => db }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => Array.from(jar, ([name, value]) => ({ name, value })),
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
    set,
    delete: (name: string) => jar.delete(name),
  }),
}));

describe("who is signed in", () => {
  const save = (cookie: string) => jar.set(COOKIE, cookie.slice(COOKIE.length + 1));
  beforeAll(async () => {
    db = await createTestDb();
    await seedNct(db, { captainEmail: captain.email });
    supabase = await startSupabaseStub(captain);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", supabase.url);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "test");
    vi.stubEnv("AUTH_PROVIDER", undefined);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await supabase.close();
    await db.$client.close();
  });
  beforeEach(() => {
    jar.clear();
    set.mockReset();
  });

  it("is nobody once the session has expired, without refreshing it", async () => {
    save(supabase.expired());
    expect(await getCurrentUser()).toBeNull();
    expect(supabase.refreshes()).toBe(0);
    expect(set).not.toHaveBeenCalled();
  });

  // The proxy leaves a session with 91 seconds to go alone. The page may only get to it a moment later.
  it("is the captain until the last second, without refreshing the session early", async () => {
    save(supabase.expiring());
    expect(await getCurrentUser()).toMatchObject({ email: captain.email });
    expect(supabase.refreshes()).toBe(0);
    expect(set).not.toHaveBeenCalled();
  });

  it("is the captain when the session is split over several cookies", async () => {
    const chunks = createChunks(COOKIE, supabase.signedIn().slice(COOKIE.length + 1), 200);
    expect(chunks.length).toBeGreaterThan(2);
    for (const { name, value } of chunks) jar.set(name, value);
    expect(await getCurrentUser()).toMatchObject({ email: captain.email });
    jar.delete(`${COOKIE}.1`);
    expect(await getCurrentUser()).toBeNull();
  });

  it("is nobody when the token was changed, malformed, or isn't Supabase's", async () => {
    const { access_token, ...rest } = JSON.parse(Buffer.from(supabase.signedIn().split("base64-")[1], "base64url").toString());
    const [header, , signature] = access_token.split(".");
    const claims = Buffer.from(JSON.stringify({ sub: captain.id, email: captain.email, exp: rest.expires_at })).toString("base64url");
    const forged = { ...rest, access_token: `${header}.${claims}.${signature}` };
    const malformed = { ...rest, access_token: "aaaa.bbbb.cccc" };
    for (const value of [
      `base64-${Buffer.from(JSON.stringify(forged)).toString("base64url")}`,
      `base64-${Buffer.from(JSON.stringify(malformed)).toString("base64url")}`,
      "base64-e30",
      "base64-%",
      "nonsense",
    ]) {
      jar.set(COOKIE, value);
      expect(await getCurrentUser(), value).toBeNull();
    }
    expect(supabase.refreshes()).toBe(0);
  });

  it("is refreshed once by the proxy, for the page and the browser alike", async () => {
    const before = supabase.refreshes();
    const response = await proxy(new NextRequest("https://linecall.example/teams", { headers: { cookie: supabase.expired() } }));
    expect(supabase.refreshes() - before).toBe(1);
    const saved = response.cookies.get(COOKIE)?.value;
    expect(saved).toBeTruthy();
    expect(response.headers.get("x-middleware-request-cookie")).toContain(saved);
    expect(response.headers.get("cache-control")).toContain("no-store");
    jar.set(COOKIE, saved!);
    expect(await getCurrentUser()).toMatchObject({ email: captain.email });
    expect(supabase.refreshes() - before).toBe(1);
  });

  it("is whoever just used a sign-in link, without refreshing the session from before", async () => {
    const before = supabase.refreshes();
    for (const { name, value } of createChunks(COOKIE, supabase.expired().slice(COOKIE.length + 1), 500)) jar.set(name, value);
    const old = [...jar];
    expect(await confirmSupabaseLogin("")).toBe(false);
    expect(await confirmSupabaseLogin("used")).toBe(false);
    expect([...jar]).toEqual(old);

    set.mockImplementation((name: string, value: string) => jar.set(name, value));
    expect(await confirmSupabaseLogin("from-the-email")).toBe(true);
    expect([...jar.keys()]).toEqual([COOKIE]);
    expect(await getCurrentUser()).toMatchObject({ email: captain.email });
    // Supabase's client would do it in the background.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(supabase.refreshes()).toBe(before);
  });

  it("can sign out from a page left open until the session expired or with a malformed token, without refreshing", async () => {
    const beforeRefreshes = supabase.refreshes();
    const beforeLogouts = supabase.logouts();
    for (const { name, value } of createChunks(COOKIE, supabase.expired().slice(COOKIE.length + 1), 200)) jar.set(name, value);
    await logout();
    expect([...jar.keys()]).toEqual([]);

    jar.set(COOKIE, `base64-${Buffer.from(JSON.stringify({ access_token: "aaaa.bbbb.cccc" })).toString("base64url")}`);
    await logout();
    expect([...jar.keys()]).toEqual([]);
    expect(supabase.refreshes()).toBe(beforeRefreshes);
    expect(supabase.logouts()).toBe(beforeLogouts);
  });

  it("revokes only this browser's still-valid session on sign-out without refreshing it", async () => {
    for (const cookie of [supabase.signedIn(), supabase.expiring()]) {
      const beforeRefreshes = supabase.refreshes();
      const beforeLogouts = supabase.logouts();
      const expectedToken = JSON.parse(Buffer.from(cookie.split("base64-")[1], "base64url").toString()).access_token;
      save(cookie);
      await logout();
      expect([...jar.keys()]).toEqual([]);
      expect(supabase.refreshes()).toBe(beforeRefreshes);
      expect(supabase.logoutCalls().slice(beforeLogouts)).toEqual([{ scope: "local", token: expectedToken }]);
    }
  });

  it("starts a demo by clearing this browser's auth cookies without refreshing or revoking at Supabase", async () => {
    const [demoPerson] = await db.insert(person).values({ name: "Demo Captain", demo: true, channel: "email" }).returning();
    set.mockImplementation((name: string, value: string) => jar.set(name, value));
    for (const cookie of [supabase.signedIn(), supabase.expired()]) {
      jar.clear();
      const beforeRefreshes = supabase.refreshes();
      const beforeLogouts = supabase.logouts();
      for (const { name, value } of createChunks(COOKIE, cookie.slice(COOKIE.length + 1), 200)) jar.set(name, value);
      await startDemoSession(demoPerson.id);
      expect([...jar.keys()]).toEqual(["cc_session"]);
      expect(supabase.refreshes()).toBe(beforeRefreshes);
      expect(supabase.logouts()).toBe(beforeLogouts);
    }
  });
});
