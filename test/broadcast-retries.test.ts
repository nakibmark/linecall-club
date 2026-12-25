import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb } from "./db";
import type { DB } from "@/db";
import { broadcast, delivery } from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import { MAX_BROADCAST_ATTEMPTS, gaveUpSending, saveBroadcast, sendDueBroadcasts, type BroadcastInput } from "@/lib/broadcast";

// A scheduled broadcast that can't be sent is tried again less and less often,
// and then left for the captain. The database asks every minute, so without a
// limit one bad message would be tried forever.

const MINUTE = 60_000;
const at = new Date("2027-01-02T14:00:00Z");
const after = (minutes: number) => new Date(at.getTime() + minutes * MINUTE);

let db: DB;
let teamId: string;
let id: string;
let error: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  db = (await createTestDb()) as DB;
  teamId = (await seedNct(db)).team.id;
  ({ broadcast: { id } } = await saveBroadcast(db, teamId, message(at), { intent: "schedule" }));
  error = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

const message = (scheduledFor: Date): BroadcastInput => ({ kind: "announcement", title: "Practice", body: "Bring water", channels: ["email"], scheduledFor });
const row = async () => (await db.select().from(broadcast).where(eq(broadcast.id, id)))[0];
const emails = () => db.select().from(delivery).where(eq(delivery.kind, "broadcast"));

/** Nobody can be added to any broadcast, so sending one fails before it reaches anyone. */
async function breakSending() {
  await db.execute(sql`create function refuse() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$`);
  await db.execute(sql`create trigger refuse before insert on broadcast_recipient for each row execute function refuse()`);
}
const fixSending = () => db.execute(sql`drop function refuse cascade`);

/** Asks every minute, as the database does. Returns the minutes at which it was tried. */
async function tries(from: number, to: number) {
  const minutes: number[] = [];
  for (let m = from; m <= to; m++) {
    const { sent, failed } = await sendDueBroadcasts(db, after(m));
    if (sent + failed) minutes.push(m);
  }
  return minutes;
}

describe("a scheduled broadcast that can't be sent", () => {
  it("waits twice as long after each try, and stops after the last", async () => {
    await breakSending();
    expect(await tries(-5, 24 * 60)).toEqual([0, 2, 6, 14, 30, 62, 126, 254]);
    expect(MAX_BROADCAST_ATTEMPTS).toBe(8);
    expect(error).toHaveBeenCalledTimes(8);
    const b = await row();
    // It keeps the time the captain picked, and they can still change or delete it.
    expect(b).toMatchObject({ status: "scheduled", scheduledFor: at, sendAttempts: 8, retryAfter: after(254 + 256) });
    expect(gaveUpSending(b)).toBe(true);
    expect(await emails()).toEqual([]);
    // Still not once the last wait is over.
    await fixSending();
    expect(await tries(509, 512)).toEqual([]);
  });

  it("goes out at the next try once it can, and then has nothing left to try", async () => {
    await breakSending();
    expect(await sendDueBroadcasts(db, at)).toEqual({ sent: 0, failed: 1 });
    expect(await row()).toMatchObject({ status: "scheduled", scheduledFor: at, sendAttempts: 1, retryAfter: after(2) });
    expect(gaveUpSending(await row())).toBe(false);
    await fixSending();
    expect(await tries(0, 30)).toEqual([2]);
    expect(await row()).toMatchObject({ status: "sent", sentAt: after(2), retryAfter: null });
    const people = (await emails()).map((d) => d.personId);
    expect(people.length).toBeGreaterThan(0);
    expect(new Set(people).size).toBe(people.length);
  });

  it("starts over when a captain saves it again after the last try", async () => {
    await breakSending();
    await tries(0, 254);
    await fixSending();
    await saveBroadcast(db, teamId, message(after(300)), { id, intent: "schedule" });
    expect(await row()).toMatchObject({ status: "scheduled", scheduledFor: after(300), sendAttempts: 0, retryAfter: null });
    expect(await tries(255, 310)).toEqual([300]);
    expect((await row()).status).toBe("sent");
  });

  it("goes by the new time when a captain moves it between tries", async () => {
    await breakSending();
    await sendDueBroadcasts(db, at);
    await fixSending();
    await saveBroadcast(db, teamId, message(after(60)), { id, intent: "schedule" });
    expect(await tries(1, 61)).toEqual([60]);
  });

  it("can be sent by the captain after the last try", async () => {
    await breakSending();
    await tries(0, 254);
    await fixSending();
    await saveBroadcast(db, teamId, message(at), { id, intent: "send", now: after(400) });
    expect(await row()).toMatchObject({ status: "sent", sendAttempts: 0, retryAfter: null });
    expect((await emails()).length).toBeGreaterThan(0);
  });

  it("can't have a negative number of tries", async () => {
    await expect(db.update(broadcast).set({ sendAttempts: -1 })).rejects.toThrow();
  });
});
