/**
 * Which Postgres the app connects to.
 *
 * - POSTGRES_URL: Supabase, set on Vercel Production by the Supabase
 *   integration (transaction pooler, port 6543). Wins when present.
 * - DATABASE_URL: Neon. Preview deployments use a Neon branch through it;
 *   production used it before the move to Supabase (ADR 0002).
 * - Neither: embedded PGlite for local development.
 *
 * postgres-js sends any URL query parameter it doesn't recognize to the
 * server as a session setting, and Postgres rejects unknown ones. Supabase's
 * Vercel integration adds `supa=base-pooler.x`, and Supabase's docs suggest
 * `workaround=supabase-pooler.vercel`; neither is a Postgres setting, so they
 * are dropped here.
 */
type Env = Readonly<Record<string, string | undefined>>;

const CLIENT_ONLY_PARAMS = ["supa", "workaround", "pgbouncer"];

export function cleanDatabaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    // Not WHATWG-parsable (e.g. an unescaped password): leave it to postgres-js.
    return raw;
  }
  for (const p of CLIENT_ONLY_PARAMS) url.searchParams.delete(p);
  return url.toString();
}

/** Connection string for the running app, or undefined for local PGlite. */
export function appDatabaseUrl(env: Env = process.env): string | undefined {
  const raw = env.POSTGRES_URL || env.DATABASE_URL;
  return raw ? cleanDatabaseUrl(raw) : undefined;
}

/** Connection string for running migrations at build time. */
export function migrationDatabaseUrl(env: Env = process.env): string | undefined {
  // Supabase: the transaction pooler is reachable from Vercel's build (IPv4)
  // and the migrator needs no session state. Neon: prefer the unpooled URL.
  const raw = env.POSTGRES_URL || env.DATABASE_URL_UNPOOLED || env.DATABASE_URL;
  return raw ? cleanDatabaseUrl(raw) : undefined;
}
