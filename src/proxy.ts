import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { supabaseAuthConfig } from "@/lib/auth-config";

/**
 * Refreshes the Supabase Auth session cookie before pages render (Server
 * Components can't set cookies). Does nothing when Supabase Auth is off.
 * Not an authorization check: pages and actions still verify the user.
 */
export async function proxy(request: NextRequest) {
  const cfg = supabaseAuthConfig();
  if (!cfg) return NextResponse.next({ request });

  let response = NextResponse.next({ request });
  const supabase = createServerClient(cfg.url, cfg.publishableKey, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(toSet, headers) {
        for (const { name, value } of toSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of toSet) response.cookies.set(name, value, options);
        for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
      },
    },
  });
  // Nothing may run between creating the client and getClaims(): it is what
  // refreshes an expired session.
  await supabase.auth.getClaims();
  return response;
}

export const config = {
  matcher: [
    // Every page (any page may read the session, and a refresh must happen
    // here, not in a Server Component). Skip static assets and API routes
    // (cron, Twilio webhooks), which never use the session.
    "/((?!_next/static|_next/image|api/|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
