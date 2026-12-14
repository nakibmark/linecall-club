type Env = Readonly<Record<string, string | undefined>>;

/** Never expose test tools on the hosted production app, even with a stale flag. */
export function outboxEnabled(env: Env = process.env): boolean {
  if (env.VERCEL_ENV === "production" || env.VERCEL_TARGET_ENV === "production") return false;
  if (env.VERCEL && !env.VERCEL_ENV) return false;
  return env.NODE_ENV === "development" || env.NODE_ENV === "test" || env.ENABLE_OUTBOX === "1";
}

/** Both the UI and every Outbox action must pass this check. */
export function outboxAllowedFor(
  email: string | null | undefined,
  env: Env = process.env,
): boolean {
  if (!outboxEnabled(env)) return false;
  if (env.NODE_ENV === "development" || env.NODE_ENV === "test") return true;
  if (!email) return false;
  // Preserve the existing self-hosted opt-in. Vercel previews require explicit admins.
  const list = env.OUTBOX_ADMIN_EMAILS ?? (env.VERCEL_ENV ? "" : env.TRUSTED_LOGIN_EMAILS) ?? "";
  const admins = list
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return admins.includes(email.trim().toLowerCase());
}
