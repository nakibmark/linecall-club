import { inArray, or, sql, type SQL } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import type { DB } from "@/db";

/**
 * For the UPDATE that claims a group of recipients before a send: the rows
 * still in one of the given states. A row another run is claiming at this
 * moment is left to that run instead of waited for, so overlapping groups
 * can't deadlock.
 */
export function claimable(db: DB, table: PgTable & { id: PgColumn }, states: (SQL | undefined)[]) {
  const where = or(...states);
  if (!where) return sql`false`;
  return inArray(table.id, db.select({ id: table.id }).from(table as PgTable).where(where).for("update", { skipLocked: true }));
}
