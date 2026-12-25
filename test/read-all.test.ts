import { expect, it } from "vitest";
import { readAll } from "@/db/read-all";
import type { DB } from "@/db";
import { createTestDb } from "./db";

it("reads side by side on the pool, and one at a time inside a transaction", async () => {
  const db: DB = await createTestDb();
  const running = async (on: DB) => {
    let now = 0;
    let most = 0;
    const read = (value: string) => async () => {
      most = Math.max(most, ++now);
      await new Promise((resolve) => setTimeout(resolve, 5));
      now--;
      return value;
    };
    expect(await readAll(on, [read("a"), read("b"), read("c")])).toEqual(["a", "b", "c"]);
    return most;
  };
  expect(await running(db)).toBe(3);
  expect(await db.transaction((tx) => running(tx))).toBe(1);
});
