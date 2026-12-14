import "server-only";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import type { SupabaseAuthConfig } from "@/lib/auth-config";

/**
 * Supabase client bound to this request's cookies, for reading and changing
 * the signed-in session. Server Components can't write cookies; the proxy
 * (src/proxy.ts) refreshes expired tokens before they render.
 */
export async function supabaseForRequest(cfg: SupabaseAuthConfig) {
  const jar = await cookies();
  return createServerClient(cfg.url, cfg.publishableKey, {
    cookies: {
      getAll: () => jar.getAll(),
      setAll(toSet) {
        try {
          for (const { name, value, options } of toSet) jar.set(name, value, options);
        } catch {
          // Called from a Server Component: the proxy has already refreshed.
        }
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
