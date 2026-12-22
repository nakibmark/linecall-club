import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "./db";
import type { DB } from "@/db";
import { person } from "@/db/schema";
import { isDemoLoginEmail, isNonProdEnv, normalizeEmail, showLocalLoginLink, signInAllowed, supabaseAuthConfig } from "@/lib/auth-config";
import { linkAuthUser } from "@/lib/auth-link";

const SUPA = {
  NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x",
  SUPABASE_SECRET_KEY: "sb_secret_x",
};

describe("supabaseAuthConfig", () => {
  it("is off without the project URL and publishable key (local, tests, previews)", () => {
    expect(supabaseAuthConfig({})).toBeNull();
    expect(supabaseAuthConfig({ NEXT_PUBLIC_SUPABASE_URL: SUPA.NEXT_PUBLIC_SUPABASE_URL })).toBeNull();
  });

  it("is on with them, and carries the secret key for admin calls", () => {
    expect(supabaseAuthConfig(SUPA)).toEqual({
      url: SUPA.NEXT_PUBLIC_SUPABASE_URL,
      publishableKey: "sb_publishable_x",
      secretKey: "sb_secret_x",
    });
  });

  it("falls back to the legacy anon and service-role key names", () => {
    const cfg = supabaseAuthConfig({
      NEXT_PUBLIC_SUPABASE_URL: SUPA.NEXT_PUBLIC_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
      SUPABASE_SERVICE_ROLE_KEY: "service",
    });
    expect(cfg).toMatchObject({ publishableKey: "anon", secretKey: "service" });
  });

  it("AUTH_PROVIDER=legacy switches Supabase Auth off", () => {
    expect(supabaseAuthConfig({ ...SUPA, AUTH_PROVIDER: "legacy" })).toBeNull();
  });
});

describe("signInAllowed", () => {
  const prod = { NODE_ENV: "production", TRUSTED_LOGIN_EMAILS: "Captain@Example.com, other@example.com" };
  it("lets anyone in outside production", () => {
    expect(signInAllowed("x@example.com", { NODE_ENV: "development" })).toBe(true);
  });
  it("is limited to TRUSTED_LOGIN_EMAILS in production, case-insensitively", () => {
    expect(signInAllowed(" captain@example.COM ", prod)).toBe(true);
    expect(signInAllowed("other@example.com", prod)).toBe(true);
    expect(signInAllowed("stranger@example.com", prod)).toBe(false);
    expect(signInAllowed("stranger@example.com", { NODE_ENV: "production" })).toBe(false);
  });
  it("never allows a missing email", () => {
    expect(signInAllowed(null, { NODE_ENV: "development" })).toBe(false);
    expect(signInAllowed("", { NODE_ENV: "development" })).toBe(false);
  });
});

describe("normalizeEmail", () => {
  it("trims, lowercases and rejects junk", () => {
    expect(normalizeEmail("  Mark@Example.COM ")).toBe("mark@example.com");
    expect(normalizeEmail("not an email")).toBeNull();
    expect(normalizeEmail("a@b")).toBeNull();
  });
});

describe("linkAuthUser", () => {
  let db: DB;
  const A = "11111111-1111-4111-8111-111111111111";
  const B = "22222222-2222-4222-8222-222222222222";

  beforeEach(async () => {
    db = (await createTestDb()) as DB;
  });

  const add = async (name: string, email: string | null, createdAt: Date, authUserId: string | null = null) =>
    (await db.insert(person).values({ name, email, createdAt, authUserId }).returning())[0];

  it("links on first sign-in by email, case-insensitively, then finds by auth id", async () => {
    const p = await add("Mark", "Mark@Example.com", new Date("2026-01-01"));
    const first = await linkAuthUser(db, A, "mark@example.com");
    expect(first?.id).toBe(p.id);
    expect(first?.authUserId).toBe(A);
    // Later sign-ins don't need the email at all.
    expect((await linkAuthUser(db, A, null))?.id).toBe(p.id);
  });

  it("returns null when no person has that email", async () => {
    await add("Mark", "mark@example.com", new Date("2026-01-01"));
    expect(await linkAuthUser(db, A, "someone@example.com")).toBeNull();
    expect(await linkAuthUser(db, A, null)).toBeNull();
  });

  it("with duplicate emails, links the oldest person, deterministically", async () => {
    await add("Newer", "dup@example.com", new Date("2026-06-01"));
    const older = await add("Older", "dup@example.com", new Date("2026-01-01"));
    expect((await linkAuthUser(db, A, "dup@example.com"))?.id).toBe(older.id);
  });

  it("never takes over a person already linked to a different auth user", async () => {
    await add("Mark", "mark@example.com", new Date("2026-01-01"), A);
    expect(await linkAuthUser(db, B, "mark@example.com")).toBeNull();
    const rows = await db.select().from(person).where(eq(person.email, "mark@example.com"));
    expect(rows.map((r) => r.authUserId)).toEqual([A]);
  });

  it("concurrent first sign-ins of one auth user end with exactly one link", async () => {
    await add("One", "dup@example.com", new Date("2026-01-01"));
    await add("Two", "dup@example.com", new Date("2026-02-01"));
    const results = await Promise.all([
      linkAuthUser(db, A, "dup@example.com"),
      linkAuthUser(db, A, "dup@example.com"),
      linkAuthUser(db, A, "dup@example.com"),
    ]);
    const ids = new Set(results.map((r) => r?.id));
    expect(ids.size).toBe(1);
    const linked = await db.select().from(person).where(eq(person.authUserId, A));
    expect(linked).toHaveLength(1);
  });

  it("the database refuses two people with one auth user", async () => {
    await add("One", "a@example.com", new Date("2026-01-01"), A);
    await expect(add("Two", "b@example.com", new Date("2026-01-02"), A)).rejects.toThrow();
  });
});

describe("showLocalLoginLink", () => {
  it("never shows credentials on a deployed sign-in form, even for trusted emails", () => {
    expect(showLocalLoginLink({ NODE_ENV: "production", ENABLE_OUTBOX: "1", TRUSTED_LOGIN_EMAILS: "captain@example.com" })).toBe(false);
    expect(showLocalLoginLink({})).toBe(false);
  });

  it("supports local sign-in without an email provider", () => {
    expect(showLocalLoginLink({ NODE_ENV: "development" })).toBe(true);
    expect(showLocalLoginLink({ NODE_ENV: "test" })).toBe(true);
  });
});

describe("isNonProdEnv and isDemoLoginEmail", () => {
  it("allows local dev, test, and Vercel preview/development environments only", () => {
    expect(isNonProdEnv({ NODE_ENV: "development" })).toBe(true);
    expect(isNonProdEnv({ NODE_ENV: "test" })).toBe(true);
    expect(isNonProdEnv({ NODE_ENV: "production", VERCEL: "1", VERCEL_ENV: "preview" })).toBe(true);
    expect(isNonProdEnv({ NODE_ENV: "production", VERCEL: "1", VERCEL_ENV: "development" })).toBe(true);

    expect(isNonProdEnv({ NODE_ENV: "production" })).toBe(false);
    expect(isNonProdEnv({ NODE_ENV: "production", VERCEL: "1", VERCEL_ENV: "production" })).toBe(false);
    expect(isNonProdEnv({ NODE_ENV: "production", VERCEL: "1", VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "production" })).toBe(false);
    expect(isNonProdEnv({ NODE_ENV: "production", VERCEL: "1" })).toBe(false);
    expect(isNonProdEnv({})).toBe(false);
  });

  it("matches only exact @example.com emails outside production", () => {
    const preview = { NODE_ENV: "production", VERCEL: "1", VERCEL_ENV: "preview" };
    const prod = { NODE_ENV: "production", VERCEL: "1", VERCEL_ENV: "production" };

    expect(isDemoLoginEmail("mark@example.com", preview)).toBe(true);
    expect(isDemoLoginEmail("  MARK+preview@EXAMPLE.COM ", preview)).toBe(true);
    expect(isDemoLoginEmail("mark@example.com", { NODE_ENV: "development" })).toBe(true);

    expect(isDemoLoginEmail("mark@example.com", prod)).toBe(false);
    expect(isDemoLoginEmail("mark@example.com", { NODE_ENV: "production" })).toBe(false);
    expect(isDemoLoginEmail("mark@sub.example.com", preview)).toBe(false);
    expect(isDemoLoginEmail("mark@notexample.com", preview)).toBe(false);
    expect(isDemoLoginEmail("mark@example.com.evil.org", preview)).toBe(false);
    expect(isDemoLoginEmail("mark@gmail.com", preview)).toBe(false);
    expect(isDemoLoginEmail("@example.com", preview)).toBe(false);
    expect(isDemoLoginEmail("", preview)).toBe(false);
    expect(isDemoLoginEmail(null, preview)).toBe(false);
  });
});
