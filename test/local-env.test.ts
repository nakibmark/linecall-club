import { expect, it } from "vitest";
import { localEnv } from "../scripts/local-env";
import { appDatabaseUrl, migrationDatabaseUrl } from "@/db/url";
import { showLocalLoginLink, supabaseAuthConfig } from "@/lib/auth-config";
import { outboxAllowedFor } from "@/lib/outbox-access";

it("isolates the local season even when launched from a configured shell", () => {
  const env = localEnv({
    NODE_ENV: "production", VERCEL: "1", VERCEL_ENV: "production", VERCEL_TARGET_ENV: "production",
    POSTGRES_URL: "postgres://remote", DATABASE_URL: "postgres://remote", DATABASE_URL_UNPOOLED: "postgres://remote",
    PGLITE_DIR: "/other", APP_URL: "https://example.org",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.org", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "configured",
    RESEND_API_KEY: "configured", EMAIL_FROM: "sender@example.org",
    TWILIO_ACCOUNT_SID: "configured", TWILIO_AUTH_TOKEN: "configured", TWILIO_FROM: "configured",
  });
  expect(appDatabaseUrl(env)).toBeUndefined();
  expect(migrationDatabaseUrl(env)).toBeUndefined();
  expect(env.PGLITE_DIR).toBe(".data/local-season");
  expect(env.APP_URL).toBe("http://127.0.0.1:3001");
  expect(supabaseAuthConfig(env)).toBeNull();
  expect(showLocalLoginLink(env)).toBe(true);
  expect(outboxAllowedFor("captain@example.com", env)).toBe(true);
  // Empty strings also prevent Next from filling these from .env.local.
  for (const key of ["POSTGRES_URL", "DATABASE_URL", "RESEND_API_KEY", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN"]) {
    expect(env[key]).toBe("");
  }
});
