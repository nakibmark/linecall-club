import type { lineupNotice } from "@/db/schema";

export type Outcome = typeof lineupNotice.$inferSelect.status;
export const outcomeLabel = {
  queued: "Queued", sending: "Sending", sent: "Accepted", outbox: "Simulated",
  failed: "Failed", unknown: "Unconfirmed", skipped: "Skipped",
} satisfies Record<Outcome, string>;

export function deliverySummary(statuses: Outcome[]) {
  const counts = new Map<Outcome, number>();
  for (const status of statuses) counts.set(status, (counts.get(status) ?? 0) + 1);
  return Array.from(counts, ([status, n]) => `${n} ${outcomeLabel[status].toLowerCase()}`).join(", ");
}
