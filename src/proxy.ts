import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { supabaseAuthConfig } from "@/lib/auth-config";

/**
 * Refreshes the Supabase Auth session cookie before pages render (Server
 * Components can't set cookies). Does nothing when Supabase Auth is off.
 * Not an authorization check: pages and actions still verify the user.
 *
 * A refresh token works once. A browser that presents an old copy of one ends
 * the captain's session everywhere. Old copies do exist: Safari on a Mac starts
 * a web app with a copy of its cookies, and from then on each refreshes its
 * own. So only pages that need a sign-in may refresh, not the ones a private
 * link opens (src/app/(links)).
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
  // Every page that needs a sign-in. Those left out treat an expired session as
  // signed out. test/session.test.ts checks this list against src/app.
  matcher: ["/", "/teams/:path*", "/preferences", "/dev/:path*"],
};
