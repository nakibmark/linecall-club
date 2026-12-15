import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { checkPasskeyLoginAction } from "@/app/actions";
import { createTestDb } from "./db";
import { seedNct } from "@/db/seed-data";
import { getCurrentUser, requireCaptain } from "@/lib/auth";
import { passkeyConfig } from "@/lib/auth-config";
import { managePasskeys, signInWithPasskey } from "@/lib/supabase/passkeys";

const config = { url: "https://example.supabase.co", publishableKey: "sb_publishable_test", origin: "https://linecall.club" };
const env = {
  NEXT_PUBLIC_SUPABASE_URL: config.url,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: config.publishableKey,
  SUPABASE_SECRET_KEY: "never-send-this",
  PASSKEY_ORIGIN: config.origin,
};

it("only exposes public settings for a configured, secure Supabase origin", () => {
  expect(passkeyConfig(env)).toEqual(config);
  expect(passkeyConfig({ ...env, AUTH_PROVIDER: "legacy" })).toBeNull();
  expect(passkeyConfig({ PASSKEY_ORIGIN: config.origin })).toBeNull();
  for (const origin of [undefined, "broken", "http://example.com", "https://example.com/path"]) {
    expect(passkeyConfig({ ...env, PASSKEY_ORIGIN: origin })).toBeNull();
  }
  expect(passkeyConfig({ ...env, PASSKEY_ORIGIN: "http://localhost:3000/" })?.origin).toBe("http://localhost:3000");
});

// Exercise both installed SDK clients with simulated WebAuthn prompts and
// Auth HTTP responses. The server only sees what the browser wrote to cookies.
let db: Awaited<ReturnType<typeof createTestDb>>;
const jar = new Map<string, string>();
vi.mock("@/db", () => ({ getDb: async () => db }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ getAll: () => Array.from(jar, ([name, value]) => ({ name, value })), get: () => undefined }),
}));

const user = { id: crypto.randomUUID(), email: "a@example.com" };
const other = crypto.randomUUID();
const key = { id: crypto.randomUUID(), friendly_name: "Phone", created_at: "2026-11-03T12:30:00Z" };
const exp = Math.floor(Date.now() / 1000) + 3600;
const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const token = [encode({ alg: "HS256" }), encode({ sub: user.id, email: user.email, exp }), "dGVzdA"].join(".");
const session = { user, access_token: token, refresh_token: "test", expires_in: 3600, expires_at: exp };
class Credential {
  toJSON() { return { id: "test-credential", type: "public-key" }; }
}
const credentials = { get: vi.fn(async () => new Credential()), create: vi.fn(async () => new Credential()) };
const deleted = vi.fn();
const logout = vi.fn();
const request = vi.fn(async (url: string, init: RequestInit) => {
  const path = new URL(url).pathname.replace("/auth/v1", "");
  const options = { challenge_id: "challenge", options: { challenge: "dGVzdA", user: { id: "dGVzdA" } } };
  if (path === "/passkeys/authentication/options") return Response.json(options);
  if (path === "/passkeys/authentication/verify") return Response.json(session);
  if (new Headers(init.headers).get("authorization") !== `Bearer ${token}`) return new Response(null, { status: 401 });
  if (path === "/user") return Response.json(user);
  if (path === "/passkeys/registration/options") return Response.json(options);
  if (path === "/passkeys/registration/verify") return Response.json(key);
  if (path === "/passkeys") return Response.json([key]);
  if (path === `/passkeys/${key.id}` && init.method === "DELETE") {
    deleted(key.id);
    return new Response(null, { status: 204 });
  }
  if (path === "/logout") {
    logout(new URL(url).searchParams.get("scope"));
    return new Response(null, { status: 204 });
  }
  return new Response(null, { status: 404 });
});

describe("passkeys", () => {
  const warn = console.warn;
  beforeAll(async () => {
    // PGlite needs its Node runtime before we simulate the browser.
    db = await createTestDb();
    // Server code shares this process with the simulated browser, so each
    // server Supabase client looks like a second browser client to supabase-js.
    vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      if (!String(args[0]).includes("Multiple GoTrueClient instances")) warn(...args);
    });
  });

  afterAll(async () => {
    vi.mocked(console.warn).mockRestore();
    await db.$client.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    jar.clear();
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_PROVIDER", undefined);
    vi.stubEnv("TRUSTED_LOGIN_EMAILS", user.email);
    const document = {
      get cookie() { return Array.from(jar, ([name, value]) => `${name}=${value}`).join("; "); },
      set cookie(raw: string) {
        const [name, value] = raw.split(";")[0].split("=");
        if (value) jar.set(name, value);
        else jar.delete(name);
      },
    };
    vi.stubGlobal("fetch", request);
    vi.stubGlobal("document", document);
    vi.stubGlobal("window", { document, PublicKeyCredential: Credential, location: new URL(config.origin), addEventListener: vi.fn() });
    vi.stubGlobal("PublicKeyCredential", Credential);
    vi.stubGlobal("navigator", { credentials });
    vi.stubGlobal("BroadcastChannel", undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("uses the existing captain identity and team permissions, and rejects a revoked invitation", async () => {
    const a = await seedNct(db, { captainEmail: user.email });
    const b = await seedNct(db, { captainEmail: "b@example.com", captainPhone: "+18605559999" });
    expect(await signInWithPasskey(config, checkPasskeyLoginAction)).toBe(true);
    expect((await requireCaptain(a.team.id)).id).toBe(a.captain.id);
    await expect(requireCaptain(b.team.id)).rejects.toThrow("Only the team's captains");
    vi.stubEnv("TRUSTED_LOGIN_EMAILS", "b@example.com");
    expect(await getCurrentUser()).toBeNull();
    expect(await signInWithPasskey(config, checkPasskeyLoginAction)).toBe(false);
    expect(logout).toHaveBeenCalledWith("local");
    expect(jar.size).toBe(0);
  });

  it("keeps cancellation signed out without trying to send an email", async () => {
    credentials.get.mockRejectedValueOnce(new DOMException("Cancelled", "NotAllowedError"));
    const check = vi.fn();
    expect(await signInWithPasskey(config, check)).toBe(false);
    expect(check).not.toHaveBeenCalled();
    expect(jar.size).toBe(0);
    expect(request.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(["/auth/v1/passkeys/authentication/options"]);
  });

  it("enrolls and removes only the active account's credentials, even with another captain's IDs", async () => {
    expect(await signInWithPasskey(config, async () => true)).toBe(true);
    expect(await managePasskeys(config, other, { action: "add" })).toHaveProperty("error");
    expect(credentials.create).not.toHaveBeenCalled();
    expect(await managePasskeys(config, user.id, { action: "add" })).toEqual({ keys: [key] });
    expect(credentials.create).toHaveBeenCalledOnce();
    expect(await managePasskeys(config, other, { action: "remove", id: key.id })).toHaveProperty("error");
    expect(await managePasskeys(config, user.id, { action: "remove", id: crypto.randomUUID() })).toHaveProperty("error");
    expect(deleted).not.toHaveBeenCalled();
    expect(await managePasskeys(config, user.id, { action: "remove", id: key.id })).toEqual({ keys: [] });
    expect(deleted).toHaveBeenCalledExactlyOnceWith(key.id);
  });
});
