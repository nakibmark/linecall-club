import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPgliteDb } from "@/db/pglite";
import type { DB } from "@/db";
import { delivery } from "@/db/schema";
import { seedNct } from "@/db/seed-data";

// The scheduler route: a private POST that only Vercel's scheduler can reach,
// and a CRON_SECRET GET for self-hosted installs.

let db: DB;
vi.mock("@/db", () => ({ getDb: async () => db }));
const { GET, POST } = await import("@/app/api/cron/route");

const dispatch = () =>
  new Request("http://localhost/api/cron", {
    method: "POST",
    headers: {
      "ce-specversion": "1.0",
      "ce-type": "com.vercel.schedule.v1beta",
      "ce-source": "test",
      "ce-id": "exec_1",
      "ce-vssscheduledat": "2027-01-01T14:00:00Z",
      "ce-vssscheduleid": "sch_1",
      "ce-vssschedulename": "scheduler",
      "ce-vssnamespace": "default",
      "ce-vssschedulesource": "static",
      "ce-vssexpression": "*/15 * * * *",
    },
  });

beforeEach(async () => {
  db = (await createPgliteDb("memory://")) as DB;
  await seedNct(db);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-01T14:00:00Z")); // 9:00 Eastern; asks for 1/8 are due
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await (db as unknown as { $client: { close: () => Promise<void> } }).$client.close();
});

describe("scheduled POST", () => {
  it("runs the scheduler for a schedule dispatch on Vercel", async () => {
    vi.stubEnv("VERCEL", "1");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const res = await POST(dispatch());
    expect(res.status).toBe(200);
    // On Vercel the Outbox is off, so with no providers nothing is delivered;
    // the run's log line shows the scheduler ran inside the send window.
    expect(log).toHaveBeenCalledOnce();
    expect(JSON.parse(String(log.mock.calls[0][0]))).toMatchObject({
      schedule: "scheduler",
      executionId: "exec_1",
      teams: 1,
      outsideWindow: 0,
    });
    log.mockRestore();
  });

  it("rejects requests that aren't schedule dispatches", async () => {
    vi.stubEnv("VERCEL", "1");
    const res = await POST(new Request("http://localhost/api/cron", { method: "POST" }));
    expect(res.status).toBe(400);
    expect(await db.select().from(delivery)).toHaveLength(0);
  });

  it("refuses even a well-formed dispatch off Vercel, where the route isn't private", async () => {
    vi.stubEnv("VERCEL", "");
    const res = await POST(dispatch());
    expect(res.status).toBe(404);
    expect(await db.select().from(delivery)).toHaveLength(0);
  });
});

describe("self-hosted GET", () => {
  const get = (auth?: string) =>
    GET(new Request("http://localhost/api/cron", { headers: auth ? { authorization: auth } : {} }));

  it("requires CRON_SECRET", async () => {
    vi.stubEnv("CRON_SECRET", "a-long-random-test-secret");
    expect((await get()).status).toBe(401);
    expect((await get("Bearer wrong")).status).toBe(401);
    expect(await db.select().from(delivery)).toHaveLength(0);
  });

  it("refuses everyone when CRON_SECRET is unset", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await get("Bearer ")).status).toBe(401);
  });

  it("runs the scheduler with the secret", async () => {
    vi.stubEnv("CRON_SECRET", "a-long-random-test-secret");
    const res = await get("Bearer a-long-random-test-secret");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ teams: 1, outsideWindow: 0 });
  });
});
