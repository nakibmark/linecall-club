/**
 * Which sign-in system this deployment uses, and who may sign in.
 *
 * Supabase Auth is used when the project URL and publishable key are set
 * (production, via the Supabase Vercel integration). Without them (local dev,
 * tests, previews on the Neon preview branch) the legacy email-link sign-in is
 * used. Only local development and tests may show links inline.
 *
 * AUTH_PROVIDER=legacy forces the legacy flow, as a rollback switch that needs
 * no code change.
 */

type Env = Readonly<Record<string, string | undefined>>;

export type SupabaseAuthConfig = {
  url: string;
  publishableKey: string;
  /** Server-only. Needed to create auth users while public sign-ups are off. */
  secretKey: string | null;
};

export function supabaseAuthConfig(env: Env = process.env): SupabaseAuthConfig | null {
  if (env.AUTH_PROVIDER === "legacy") return null;
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !publishableKey) return null;
  return { url, publishableKey, secretKey: env.SUPABASE_SECRET_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY ?? null };
}

/** Public browser settings only. An explicit origin keeps aliases and previews out of enrollment. */
export function passkeyConfig(env: Env = process.env) {
  const cfg = supabaseAuthConfig(env);
  const origin = env.PASSKEY_ORIGIN?.trim().replace(/\/$/, "");
  if (!cfg || !origin || !URL.canParse(origin)) return null;
  const url = new URL(origin);
  if (origin !== url.origin || !(url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "localhost"))) {
    return null;
  }
  return { origin, url: cfg.url, publishableKey: cfg.publishableKey };
}

export type PasskeyConfig = NonNullable<ReturnType<typeof passkeyConfig>>;

// Allow the space a keyboard shortcut can append before the form is submitted.
export const emailPattern = /^\s*[^@\s]+@[^@\s]+\.[^@\s]+\s*$/;

export function normalizeEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase();
  return emailPattern.test(email) ? email : null;
}

/**
 * Captain sign-in is invite-only until launch: in production only addresses in
 * TRUSTED_LOGIN_EMAILS may sign in. Anyone may outside production (where no
 * real email is sent).
 */
export function signInAllowed(email: string | null | undefined, env: Env = process.env): boolean {
  if (!email) return false;
  if (env.NODE_ENV !== "production") return true;
  const trusted = (env.TRUSTED_LOGIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return trusted.includes(email.trim().toLowerCase());
}

/** A public sign-in form must never return a credential to the requester. */
export function showLocalLoginLink(env: Env = process.env): boolean {
  return env.NODE_ENV === "development" || env.NODE_ENV === "test";
}

/**
 * Non-production environments (local dev, tests, Vercel previews).
 * Fails closed in production and when a Vercel deployment omits VERCEL_ENV.
 */
export function isNonProdEnv(env: Env = process.env): boolean {
  if (env.VERCEL_ENV === "production" || env.VERCEL_TARGET_ENV === "production") return false;
  if (env.VERCEL && !env.VERCEL_ENV) return false;
  if (env.VERCEL_ENV === "preview" || env.VERCEL_ENV === "development") return true;
  return env.NODE_ENV === "development" || env.NODE_ENV === "test";
}

/**
 * Outside production, `@example.com` addresses sign directly into demo mode
 * so previews and local environments don't need real email delivery or a demo code.
 */
export function isDemoLoginEmail(emailRaw: string | null | undefined, env: Env = process.env): boolean {
  if (!isNonProdEnv(env) || !emailRaw) return false;
  const email = normalizeEmail(emailRaw);
  return email !== null && email.endsWith("@example.com");
}
