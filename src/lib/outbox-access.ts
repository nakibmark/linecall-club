/**
 * Who may use the Outbox tools (read captured messages, "text as" any phone,
 * run the scheduler, load sample data).
 *
 * Locally and in tests: anyone signed in. In production: only when
 * ENABLE_OUTBOX=1, and only for addresses in OUTBOX_ADMIN_EMAILS (falling back
 * to TRUSTED_LOGIN_EMAILS when that is unset). Being signed in is not enough,
 * because simulating an inbound text records answers as another person.
 */
export function outboxAllowedFor(
  email: string | null | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  if (env.NODE_ENV !== "production") return true;
  if (env.ENABLE_OUTBOX !== "1") return false;
  if (!email) return false;
  const list = env.OUTBOX_ADMIN_EMAILS ?? env.TRUSTED_LOGIN_EMAILS ?? "";
  const admins = list
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return admins.includes(email.trim().toLowerCase());
}
