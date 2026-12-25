import "server-only";
import { combineChunks, createServerClient, isChunkLike, stringFromBase64URL } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { io } from "next/cache";
import { cookies } from "next/headers";
import { z } from "zod";
import type { SupabaseAuthConfig } from "@/lib/auth-config";

function statelessClient(cfg: SupabaseAuthConfig) {
  return createClient(cfg.url, cfg.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

async function verifiedClaims(cfg: SupabaseAuthConfig, token: string) {
  try {
    // A client with no session of its own to refresh, nor cookies to change.
    const { data } = await statelessClient(cfg).auth.getClaims(token);
    return data?.claims ?? null;
  } catch {
    return null; // Malformed JWT or decode failure: treat as signed out.
  }
}

/**
 * Who this request's session cookie says is signed in, once Supabase's
 * signature on the access token is checked, or null if it has expired. Never
 * refreshes it, unlike getClaims() on a client that knows the cookies: a
 * Server Component couldn't save the new session, and the browser would be
 * left with a used refresh token. Only the proxy refreshes (src/proxy.ts).
 *
 * The answer depends on the clock, so it is request-time data. cookies() alone
 * doesn't say so: it resolves while Next.js prerenders a page for prefetching.
 */
export async function sessionClaims(cfg: SupabaseAuthConfig) {
  await io();
  const token = await accessToken(cfg, (await cookies()).getAll());
  if (!token) return null;
  return verifiedClaims(cfg, token);
}

/**
 * Clears this browser's Supabase Auth session cookies, and never spends a
 * refresh token. With `revoke` (explicit sign-out), also revokes the session
 * at Supabase when the access token is still valid.
 */
export async function signOutSupabase(cfg: SupabaseAuthConfig, { revoke = true } = {}) {
  const jar = await cookies();
  const existing = jar.getAll();
  const token = revoke ? await accessToken(cfg, existing) : null;
  for (const { name } of existing) {
    if (isChunkLike(name, sessionCookie(cfg))) jar.delete(name);
  }
  if (!token || !(await verifiedClaims(cfg, token))) return;
  await statelessClient(cfg).auth.admin.signOut(token, "local").catch(() => {});
}

/** The name supabase-js gives the session. A long one is split over cookies with a number after the name. */
const sessionCookie = (cfg: SupabaseAuthConfig) => `sb-${new URL(cfg.url).hostname.split(".")[0]}-auth-token`;
const savedSession = z.object({ access_token: z.string() });

/** Reads the cookie the way @supabase/ssr writes it. It has no way to do that without also refreshing. */
async function accessToken(cfg: SupabaseAuthConfig, jar: { name: string; value: string }[]) {
  const saved = await combineChunks(sessionCookie(cfg), (name) => jar.find((c) => c.name === name)?.value);
  if (!saved?.startsWith("base64-")) return null;
  try {
    return savedSession.parse(JSON.parse(stringFromBase64URL(saved.slice("base64-".length)))).access_token;
  } catch {
    return null; // Cut short or tampered with.
  }
}

/**
 * Supabase client for establishing a new session in a Server Action (e.g.,
 * confirming an email sign-in link). Hides any previous session cookies so
 * creating the client never refreshes them, and deletes them once the new
 * session is written. Use sessionClaims() to read who is signed in and
 * signOutSupabase() to clear a session.
 */
export async function supabaseForRequest(cfg: SupabaseAuthConfig) {
  const jar = await cookies();
  let hidden = jar.getAll().filter(({ name }) => isChunkLike(name, sessionCookie(cfg)));
  return createServerClient(cfg.url, cfg.publishableKey, {
    cookies: {
      getAll: () => jar.getAll().filter(({ name }) => !hidden.some((old) => old.name === name)),
      setAll(toSet) {
        for (const { name } of hidden) jar.delete(name);
        hidden = [];
        for (const { name, value, options } of toSet) jar.set(name, value, options);
      },
    },
  });
}

/**
 * Stateless client for sending sign-in emails. Implicit flow, so the emailed
 * token hash verifies on any device, not only the browser that asked for it.
 */
export function supabaseMailer(cfg: SupabaseAuthConfig) {
  return createClient(cfg.url, cfg.publishableKey, {
    auth: { flowType: "implicit", persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

/** Admin client (secret key). Server-only; never pass it or its key to the browser. */
export function supabaseAdmin(cfg: SupabaseAuthConfig & { secretKey: string }) {
  return createClient(cfg.url, cfg.secretKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
