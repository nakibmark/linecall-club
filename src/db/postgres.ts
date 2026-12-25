import { createSecureContext, rootCertificates, type SecureContext } from "node:tls";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolConfig } from "pg";
import * as schema from "./schema";
import { SUPABASE_ROOT_CAS } from "./supabase-ca";

/**
 * Reading over a hundred certificates takes a few milliseconds of CPU. Given
 * as a list, every new connection would do that again, so they share one.
 */
let trusted: SecureContext | undefined;
const trustedAuthorities = () => (trusted ??= createSecureContext({ ca: [...rootCertificates, ...SUPABASE_ROOT_CAS] }));

/** The modes pg checks the server's certificate for, `require` included. */
const VERIFIED_SSL_MODES = ["prefer", "require", "verify-ca", "verify-full"];

/**
 * How to connect to `url`. When it asks for TLS, the server must present a
 * certificate for its own host name from an authority Node trusts (Neon) or
 * from Supabase. pg lets TLS settings in the URL replace the `ssl` option, which
 * names Supabase's authority, so those move out of the URL. That includes
 * `ssl`, which could otherwise turn TLS or the check off despite the `sslmode`.
 *
 * pg ignores URL parameters it doesn't know. Supabase's Vercel integration
 * adds `supa=base-pooler.x`, and that one can stay.
 */
export function postgresConfig(url: string): PoolConfig {
  if (!URL.canParse(url)) return { connectionString: url };
  const parsed = new URL(url);
  if (!VERIFIED_SSL_MODES.includes(parsed.searchParams.get("sslmode") ?? "")) return { connectionString: url };
  const direct = parsed.searchParams.get("sslnegotiation") === "direct";
  for (const p of ["sslmode", "ssl", "sslnegotiation"]) parsed.searchParams.delete(p);
  return {
    connectionString: parsed.toString(),
    ssl: { secureContext: trustedAuthorities() },
    ...(direct && { sslnegotiation: "direct" }),
  };
}

/**
 * A pool of at most `max` connections, opened as they're needed.
 *
 * Production goes through Supabase's transaction pooler, which can run every
 * query on a different connection. It supports neither prepared statements nor
 * pipelining, so don't name a query with Drizzle's `.prepare("name")` and don't
 * turn on pg's `pipeline` option.
 */
export function createPostgresDb(url: string, { max }: { max: number }) {
  // pg would otherwise wait forever for a server that doesn't answer.
  const pool = new Pool({ ...postgresConfig(url), max, connectionTimeoutMillis: 30_000 });
  // Losing a connection emits an error on it, and also on the pool if nothing
  // was using it. Node exits on an error event nobody listens for. The pool has
  // already dropped the connection, and a query it interrupted fails by itself.
  pool.on("connect", (client) => {
    client.on("error", (e) => console.warn(`Lost a database connection: ${e.message}`));
  });
  pool.on("error", () => {});
  return drizzle(pool, { schema });
}

/**
 * Opens connections ahead of a page that is about to need them all. Its first
 * query needs one and its next few need the rest, and each takes several round
 * trips to open. One at a time, the page would wait for that twice.
 */
export function openTogether(pool: Pool) {
  if (pool.idleCount) return;
  for (let i = pool.totalCount; i < pool.options.max; i++) {
    // Whatever is wrong, the query that needs a connection reports it.
    pool.connect().then((client) => client.release(), () => {});
  }
}
