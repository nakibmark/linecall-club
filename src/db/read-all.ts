import { is } from "drizzle-orm";
import { PgTransaction } from "drizzle-orm/pg-core";
import type { DB } from "./index";

/**
 * Runs independent reads side by side on the pool, or one after another inside
 * a transaction. A transaction has a single connection, which takes one query
 * at a time: pg warns about overlapping queries there, and pg 9 won't queue them.
 */
export async function readAll<const T extends readonly (() => PromiseLike<unknown>)[]>(db: DB, reads: T) {
  type Results = { -readonly [K in keyof T]: Awaited<ReturnType<T[K]>> };
  if (!is(db, PgTransaction)) return (await Promise.all(reads.map((read) => read()))) as Results;
  const results: unknown[] = [];
  for (const read of reads) results.push(await read());
  return results as Results;
}
