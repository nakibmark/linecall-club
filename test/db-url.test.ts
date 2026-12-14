import { describe, expect, it } from "vitest";
import { appDatabaseUrl, cleanDatabaseUrl, migrationDatabaseUrl } from "@/db/url";

const supabase =
  "postgres://postgres.ref:pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres?sslmode=require&supa=base-pooler.x";
const neon = "postgres://u:pw@ep-x.us-east-1.aws.neon.tech/neondb?sslmode=require";
const neonUnpooled = "postgres://u:pw@ep-x-direct.us-east-1.aws.neon.tech/neondb?sslmode=require";

describe("database URL selection", () => {
  it("uses Supabase's POSTGRES_URL over DATABASE_URL", () => {
    expect(appDatabaseUrl({ POSTGRES_URL: supabase, DATABASE_URL: neon })).toContain("pooler.supabase.com");
    expect(migrationDatabaseUrl({ POSTGRES_URL: supabase, DATABASE_URL_UNPOOLED: neonUnpooled })).toContain(
      "pooler.supabase.com",
    );
  });

  it("falls back to Neon when POSTGRES_URL is not set (previews)", () => {
    expect(appDatabaseUrl({ DATABASE_URL: neon })).toBe(neon);
    expect(migrationDatabaseUrl({ DATABASE_URL: neon, DATABASE_URL_UNPOOLED: neonUnpooled })).toBe(neonUnpooled);
  });

  it("treats empty strings as unset and returns undefined for local PGlite", () => {
    expect(appDatabaseUrl({ POSTGRES_URL: "", DATABASE_URL: neon })).toBe(neon);
    expect(appDatabaseUrl({})).toBeUndefined();
    expect(migrationDatabaseUrl({})).toBeUndefined();
  });
});

describe("cleanDatabaseUrl", () => {
  it("drops parameters Postgres would reject as unknown settings", () => {
    const cleaned = new URL(cleanDatabaseUrl(supabase + "&workaround=supabase-pooler.vercel&pgbouncer=true"));
    expect([...cleaned.searchParams.keys()]).toEqual(["sslmode"]);
    expect(cleaned.password).toBe("pw");
    expect(cleaned.port).toBe("6543");
  });

  it("leaves a URL without extra parameters unchanged", () => {
    expect(cleanDatabaseUrl(neon)).toBe(neon);
  });

  it("returns unparsable strings untouched", () => {
    expect(cleanDatabaseUrl("not a url")).toBe("not a url");
  });
});
