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

const people = (n: number) => `${n} player${n === 1 ? "" : "s"}`;

/**
 * What became of a captain's send, one message per player. "Sent" is kept for
 * what a provider accepted: simulated, failed and unconfirmed ones say so.
 */
export function sendSummary({ outcomes, unreachable }: { outcomes: Outcome[]; unreachable: string[] }) {
  const n = (s: Outcome) => outcomes.filter((o) => o === s).length;
  const parts = [
    n("sent") && `Sent to ${people(n("sent"))}`,
    n("outbox") && `Simulated for ${people(n("outbox"))}, so nothing really went out`,
    n("failed") && `${n("failed")} failed and can be sent again`,
    n("unknown") && `${n("unknown")} unconfirmed, so check with them before sending again`,
    unreachable.length && `Couldn't reach ${unreachable.join(", ")}`,
  ];
  return parts.filter(Boolean).join(". ");
}
