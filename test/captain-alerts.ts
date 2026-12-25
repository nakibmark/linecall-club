import { afterEach, vi } from "vitest";
import type { DB } from "@/db";
import { CAPTAIN_ALERT_WAIT_MS, sendSpotAlerts } from "@/lib/spot-alerts";

/** Captains hear about lineup spots after a wait, so tests that count those messages say what time it is. */
export function setClock(at: Date | number) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at);
}
afterEach(() => void vi.useRealTimers());

export function wait(ms: number) {
  vi.setSystemTime(Date.now() + ms);
}

/** Let the wait pass, and send the team's captains whatever they should hear by then. */
export async function afterWait(db: DB, teamId: string) {
  wait(CAPTAIN_ALERT_WAIT_MS);
  return sendSpotAlerts(db, teamId);
}
