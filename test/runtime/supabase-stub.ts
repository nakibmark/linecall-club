import { generateKeyPairSync, sign } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const KID = "runtime-test";
const HOUR = 3600;

/**
 * Just enough of Supabase Auth, on localhost, for the app's own client code to
 * run unchanged: the signing keys getClaims() verifies against, and the
 * endpoints that refresh an expired session and start one from an email link.
 */
export async function startSupabaseStub(user: { id: string; email: string }) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: KID, alg: "ES256", use: "sig", key_ops: ["verify"] };
  let refreshes = 0;
  const logoutCalls: { scope: string | null; token: string | null }[] = [];

  const session = (expiresAt: number) => {
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const unsigned = `${part({ alg: "ES256", typ: "JWT", kid: KID })}.${part({
      sub: user.id, email: user.email, role: "authenticated", aud: "authenticated", iat: expiresAt - HOUR, exp: expiresAt,
    })}`;
    const signature = sign("sha256", Buffer.from(unsigned), { key: privateKey, dsaEncoding: "ieee-p1363" });
    return {
      access_token: `${unsigned}.${signature.toString("base64url")}`,
      refresh_token: "refresh-token",
      token_type: "bearer",
      expires_in: HOUR,
      expires_at: expiresAt,
      user: { id: user.id, email: user.email, aud: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" },
    };
  };
  const now = () => Math.floor(Date.now() / 1000);

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    let sent = "";
    for await (const chunk of req) sent += chunk;
    if (path === "/auth/v1/logout") {
      const auth = req.headers.authorization;
      logoutCalls.push({
        scope: url.searchParams.get("scope"),
        token: auth?.startsWith("Bearer ") ? auth.slice("Bearer ".length) : null,
      });
      res.writeHead(204);
      res.end();
      return;
    }
    const starts = path === "/auth/v1/token" || (path === "/auth/v1/verify" && JSON.parse(sent).token_hash !== "used");
    const body = path === "/auth/v1/.well-known/jwks.json" ? { keys: [jwk] } : starts ? session(now() + HOUR) : null;
    if (path === "/auth/v1/token") refreshes++;
    res.writeHead(body ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(body ?? { message: "not stubbed" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  /** The cookie @supabase/ssr writes: named after the host's first label. */
  const cookie = (expiresAt: number) =>
    `sb-localhost-auth-token=base64-${Buffer.from(JSON.stringify(session(expiresAt))).toString("base64url")}`;

  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    signedIn: () => cookie(now() + HOUR),
    expired: () => cookie(now() - HOUR),
    /** Still valid, but close enough to the end that Supabase's client would refresh it. */
    expiring: () => cookie(now() + 30),
    refreshes: () => refreshes,
    logouts: () => logoutCalls.length,
    logoutCalls: () => [...logoutCalls],
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
