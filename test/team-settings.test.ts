import { eq } from "drizzle-orm";
import { beforeEach, expect, it, vi } from "vitest";
import { updateChannelsAction, updateTeamSettingsAction } from "@/app/actions";
import type { DB } from "@/db";
import { team } from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import { createTestDb } from "./db";

let db: DB;
vi.mock("@/db", () => ({ getDb: async () => db }));
vi.mock("@/lib/auth", () => ({ requireCaptain: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

beforeEach(async () => {
  db = await createTestDb();
});

function form(values: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(values)) fd.set(k, v);
  return fd;
}

it("keeps the default broadcast channels when other team settings are saved", async () => {
  const { team: t } = await seedNct(db);
  await updateChannelsAction(undefined, form({ teamId: t.id, channels: "email" }));
  await updateTeamSettingsAction(undefined, form({ teamId: t.id, homeVenue: "Home club", askDaysAhead: "7" }));

  const [saved] = await db.select().from(team).where(eq(team.id, t.id));
  expect(saved.homeVenue).toBe("Home club");
  expect(saved.settings).toMatchObject({ askDaysAhead: 7, broadcastChannels: ["email"] });
});
