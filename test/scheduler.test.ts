import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { TZDate } from "@date-fns/tz";
import { format } from "date-fns";
import { readFileSync } from "node:fs";
import { createTestDb } from "./db";
import type { DB } from "@/db";
import { delivery, match, team } from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import { inSendWindow, runScheduled } from "@/lib/availability";
import { inTz } from "@/lib/time";

// The scheduler runs every 15 minutes (vercel.json). Automated sends must
// still land at sensible local times, including across daylight saving changes.

const TZ = "America/New_York";
const MIN = 60_000;
const local = (y: number, mo: number, d: number, h: number, mi = 0, tz = TZ) =>
  new Date(new TZDate(y, mo - 1, d, h, mi, tz).getTime());
const asLocal = (d: Date) => format(inTz(d, TZ), "yyyy-MM-dd HH:mm");

let db: DB | undefined;
afterEach(async () => {
  await (db as unknown as { $client: { close: () => Promise<void> } } | undefined)?.$client.close();
  db = undefined;
});

describe("vercel.json", () => {
  it("runs the scheduler every 15 minutes on a private function, with no legacy cron alongside it", () => {
    const config = JSON.parse(readFileSync("vercel.json", "utf8"));
    expect(config.crons).toBeUndefined();
    expect(config.schedules).toEqual({ scheduler: { schedule: "*/15 * * * *", function: "api/cron" } });
    // The trigger is what makes the route private; it must be the only one.
    expect(config.functions["src/app/api/cron/route.ts"]).toEqual({
      experimentalTriggers: [{ type: "schedule/v1beta" }],
    });
  });
});

describe("send window", () => {
  it("opens at 9:00 and closes at 20:00 local time", () => {
    expect(inSendWindow(local(2027, 1, 5, 8, 59), TZ)).toBe(false);
    expect(inSendWindow(local(2027, 1, 5, 9, 0), TZ)).toBe(true);
    expect(inSendWindow(local(2027, 1, 5, 19, 59), TZ)).toBe(true);
    expect(inSendWindow(local(2027, 1, 5, 20, 0), TZ)).toBe(false);
  });

  it("follows each team's own time zone", () => {
    const at = local(2027, 1, 5, 10, 0); // 10:00 Eastern = 7:00 Pacific
    expect(inSendWindow(at, TZ)).toBe(true);
    expect(inSendWindow(at, "America/Los_Angeles")).toBe(false);
  });

  it("shifts its UTC opening hour across daylight saving changes", () => {
    // 13:00 UTC is 8:00 EST the day before spring forward and 9:00 EDT on the day.
    expect(inSendWindow(new Date("2027-03-13T13:00:00Z"), TZ)).toBe(false);
    expect(inSendWindow(new Date("2027-03-14T13:00:00Z"), TZ)).toBe(true);
    // And the reverse at fall back: 9:00 EDT the day before, 8:00 EST on the day.
    expect(inSendWindow(new Date("2027-11-06T13:00:00Z"), TZ)).toBe(true);
    expect(inSendWindow(new Date("2027-11-07T13:00:00Z"), TZ)).toBe(false);
  });

  it("holds automated sends overnight, except for a manual Outbox run", async () => {
    db = (await createTestDb()) as DB;
    const seed = await seedNct(db);
    await db.update(team).set({ autoAsksSince: new Date(0) });
    const night = local(2027, 1, 1, 3, 0); // asks for the 1/8 match are due
    const quiet = await runScheduled(db, night);
    expect(quiet).toMatchObject({ teams: 1, outsideWindow: 1, askMessages: 0 });
    expect(await db.select().from(delivery)).toHaveLength(0);

    const manual = await runScheduled(db, night, { ignoreSendWindow: true });
    expect(manual.outsideWindow).toBe(0);
    expect(manual.askMessages).toBe(seed.players.length + 1);
  });
});

/**
 * Run the scheduler every 15 minutes from the day before the ask is due
 * until the match starts, with nobody answering, and record when each
 * player heard from us and when captains were alerted.
 */
async function simulate(matchStart: Date, from: Date) {
  db = (await createTestDb()) as DB;
  const seed = await seedNct(db, { schedule: [{ startsAt: matchStart, opponent: "Sample Team A", homeAway: "home" }] });
  await db.update(team).set({ autoAsksSince: from });
  for (let now = from; now < matchStart; now = new Date(now.getTime() + 15 * MIN)) {
    await runScheduled(db, now);
  }
  const sent = await db.select().from(delivery);
  const [m] = await db.select().from(match).where(eq(match.id, seed.matches[0].id));
  const members = [seed.captain, ...seed.players];
  const timesFor = (personId: string, kind: "ask" | "reminder") =>
    sent.filter((d) => d.personId === personId && d.kind === kind).map((d) => d.createdAt).sort((a, b) => +a - +b);
  return { members, timesFor, alertedAt: m.captainAlertedAt };
}

describe("15-minute scheduler across daylight saving changes", () => {
  it("keeps asks, reminders and alerts at 9:00 local around spring forward", async () => {
    // Saturday 3/20 8:00 EDT. Due times that fall before 9:00 wait for the window.
    const { members, timesFor, alertedAt } = await simulate(local(2027, 3, 20, 8, 0), local(2027, 3, 9, 0, 0));
    for (const p of members) {
      expect(timesFor(p.id, "ask").map(asLocal)).toEqual(["2027-03-10 09:00"]); // due 7:00 EST
      expect(timesFor(p.id, "reminder").map(asLocal)).toEqual(["2027-03-13 09:00", "2027-03-16 09:00"]);
      // Same local hour, one UTC hour apart across the change.
      expect(timesFor(p.id, "ask")[0].toISOString()).toBe("2027-03-10T14:00:00.000Z");
      expect(timesFor(p.id, "reminder")[1].toISOString()).toBe("2027-03-16T13:00:00.000Z");
    }
    expect(alertedAt && asLocal(alertedAt)).toBe("2027-03-17 09:00"); // due 8:00 EDT
  }, 60_000);

  it("keeps asks, reminders and alerts at 9:00 local around fall back", async () => {
    // Saturday 11/13 8:00 EST.
    const { members, timesFor, alertedAt } = await simulate(local(2027, 11, 13, 8, 0), local(2027, 11, 2, 0, 0));
    for (const p of members) {
      expect(timesFor(p.id, "ask").map(asLocal)).toEqual(["2027-11-03 09:00"]);
      expect(timesFor(p.id, "reminder").map(asLocal)).toEqual(["2027-11-06 09:00", "2027-11-09 09:00"]);
      expect(timesFor(p.id, "ask")[0].toISOString()).toBe("2027-11-03T13:00:00.000Z");
      expect(timesFor(p.id, "reminder")[1].toISOString()).toBe("2027-11-09T14:00:00.000Z");
    }
    expect(alertedAt && asLocal(alertedAt)).toBe("2027-11-10 09:00");
  }, 60_000);
});
