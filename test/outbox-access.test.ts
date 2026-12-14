import { describe, expect, it } from "vitest";
import { outboxAllowedFor, outboxEnabled } from "@/lib/outbox-access";

const prod = { NODE_ENV: "production", ENABLE_OUTBOX: "1", TRUSTED_LOGIN_EMAILS: "Captain@Example.com" };

describe("outboxAllowedFor", () => {
  it("allows anyone signed in outside production", () => {
    expect(outboxAllowedFor("someone@example.com", { NODE_ENV: "development" })).toBe(true);
    expect(outboxAllowedFor("someone@example.com", { NODE_ENV: "test" })).toBe(true);
  });

  it("is off in production unless ENABLE_OUTBOX=1", () => {
    expect(outboxAllowedFor("captain@example.com", { ...prod, ENABLE_OUTBOX: undefined })).toBe(false);
  });

  it("rejects a signed-in user who is not an admin in production", () => {
    expect(outboxAllowedFor("player@example.com", prod)).toBe(false);
    expect(outboxAllowedFor(null, prod)).toBe(false);
    expect(outboxAllowedFor("", prod)).toBe(false);
  });

  it("allows listed admins, case-insensitively, falling back to TRUSTED_LOGIN_EMAILS", () => {
    expect(outboxAllowedFor(" captain@example.COM ", prod)).toBe(true);
  });

  it("prefers OUTBOX_ADMIN_EMAILS over TRUSTED_LOGIN_EMAILS when set", () => {
    const env = { ...prod, OUTBOX_ADMIN_EMAILS: "ops@example.com, other@example.com" };
    expect(outboxAllowedFor("ops@example.com", env)).toBe(true);
    expect(outboxAllowedFor("other@example.com", env)).toBe(true);
    expect(outboxAllowedFor("captain@example.com", env)).toBe(false);
  });

  it("treats an empty admin list as nobody", () => {
    expect(outboxAllowedFor("captain@example.com", { ...prod, TRUSTED_LOGIN_EMAILS: " , " })).toBe(false);
  });
});

describe("hosted Outbox", () => {
  it("blocks even explicit admins in Vercel production, including an old flag", () => {
    const enabled = { ...prod, VERCEL: "1", OUTBOX_ADMIN_EMAILS: "captain@example.com" };
    for (const env of [enabled, { ...enabled, VERCEL_ENV: "production" }, { ...enabled, VERCEL_TARGET_ENV: "production" }]) {
      expect(outboxEnabled(env)).toBe(false);
      expect(outboxAllowedFor("captain@example.com", env)).toBe(false);
    }
    expect(outboxAllowedFor("captain@example.com", { ...prod, VERCEL_ENV: "production" })).toBe(false);
  });

  it("does not grant preview admin rights just for signing in", () => {
    const env = { ...prod, VERCEL_ENV: "preview" };
    expect(outboxAllowedFor("captain@example.com", env)).toBe(false);
    expect(outboxAllowedFor("ops@example.com", { ...env, OUTBOX_ADMIN_EMAILS: "ops@example.com" })).toBe(true);
  });
});
