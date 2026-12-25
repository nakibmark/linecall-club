import { X509Certificate } from "node:crypto";
import { rootCertificates } from "node:tls";
import { Client } from "pg";
import { describe, expect, it, vi } from "vitest";
import { postgresConfig } from "@/db/postgres";
import { SUPABASE_ROOT_CAS } from "@/db/supabase-ca";
import { appDatabaseUrl, migrationDatabaseUrl } from "@/db/url";

// A real context can't be asked which authorities it trusts, so keep what it was made from.
vi.mock("node:tls", async (original) => ({ ...(await original<typeof import("node:tls")>()), createSecureContext: (options: object) => options }));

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

describe("postgresConfig", () => {
  /** What pg makes of the settings, which the URL and the `ssl` option both feed. */
  const connection = (url: string) => new Client(postgresConfig(url));
  const verified = { secureContext: { ca: [...rootCertificates, ...SUPABASE_ROOT_CAS] } };

  it.each(["prefer", "require", "verify-ca", "verify-full"])("checks the server's certificate for sslmode=%s", (mode) => {
    // No checkServerIdentity or rejectUnauthorized, so Node's strict defaults hold.
    expect(connection(supabase.replace("require", mode)).ssl).toEqual(verified);
    expect(connection(neon.replace("require", mode)).ssl).toEqual(verified);
  });

  it("doesn't let other TLS parameters replace that check", () => {
    for (const extra of ["ssl=true", "ssl=0", "ssl=false", "ssl=no-verify", "sslnegotiation=direct", "uselibpqcompat=true"]) {
      expect(connection(`${supabase}&${extra}`).ssl, extra).toEqual(verified);
    }
    const negotiation = (url: string) => (connection(url) as unknown as { sslNegotiation: string }).sslNegotiation;
    expect(negotiation(`${supabase}&sslnegotiation=direct`)).toBe("direct");
    expect(negotiation(supabase)).toBe("postgres");
  });

  it("keeps the rest of the URL and skips parameters that aren't Postgres settings", () => {
    const client = connection(supabase + "&workaround=supabase-pooler.vercel&pgbouncer=true");
    expect(client).toMatchObject({ host: "aws-0-us-east-1.pooler.supabase.com", port: 6543, user: "postgres.ref", password: "pw", database: "postgres" });
    const { getStartupConf } = client as unknown as { getStartupConf: () => object };
    expect(getStartupConf.call(client)).toEqual({ user: "postgres.ref", database: "postgres" });
  });

  it("connects without TLS only when the URL doesn't ask for it", () => {
    expect(connection("postgres://u:pw@localhost/db").ssl).toBe(false);
    expect(connection("postgres://u:pw@localhost/db?sslmode=disable").ssl).toBe(false);
  });

  it("leaves strings it can't parse to pg", () => {
    expect(postgresConfig("not a url")).toEqual({ connectionString: "not a url" });
  });

  it("trusts certificate authorities that are still valid", () => {
    // Fails a year before the first one expires, in time to replace it.
    const nextYear = Date.now() + 365 * 86400_000;
    for (const ca of SUPABASE_ROOT_CAS.map((pem) => new X509Certificate(pem))) {
      expect(ca.ca).toBe(true);
      expect(ca.subject).toContain("O=Supabase Inc");
      expect(Date.parse(ca.validTo)).toBeGreaterThan(nextYear);
    }
  });
});
