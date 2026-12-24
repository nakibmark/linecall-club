type Notice = { severity?: string; code?: string; message?: string };

/**
 * Prints what Postgres has to say while migrations run, one line per notice.
 *
 * Drizzle starts every run with `CREATE ... IF NOT EXISTS` for its own schema
 * and history table, so from the second run on Postgres answers that both
 * already exist. That is the expected case, not news; anything else (a skipped
 * drop, a shortened name) is about our migrations and is shown.
 */
export function logMigrationNotice({ severity = "NOTICE", code, message = "" }: Notice, log: (line: string) => void = console.log) {
  const drizzleIsSetUp =
    (code === "42P06" && message.startsWith('schema "drizzle" ')) ||
    (code === "42P07" && message.startsWith('relation "__drizzle_migrations" '));
  if (!drizzleIsSetUp) log(`${severity}: ${message}`);
}
