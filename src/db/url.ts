/**
 * Which Postgres the app connects to.
 *
 * - POSTGRES_URL: Supabase, set on Vercel Production by the Supabase
 *   integration (transaction pooler, port 6543). Wins when present.
 * - DATABASE_URL: Neon. Preview deployments use a Neon branch through it;
 *   production used it before the move to Supabase (ADR 0002).
 * - Neither: embedded PGlite for local development.
 */
type Env = Readonly<Record<string, string | undefined>>;

/** Connection string for the running app, or undefined for local PGlite. */
export function appDatabaseUrl(env: Env = process.env): string | undefined {
  return env.POSTGRES_URL || env.DATABASE_URL || undefined;
}

/** Connection string for running migrations at build time. */
export function migrationDatabaseUrl(env: Env = process.env): string | undefined {
  // Supabase: the transaction pooler is reachable from Vercel's build (IPv4)
  // and the migrator needs no session state. Neon: prefer the unpooled URL.
  return env.POSTGRES_URL || env.DATABASE_URL_UNPOOLED || env.DATABASE_URL || undefined;
}
