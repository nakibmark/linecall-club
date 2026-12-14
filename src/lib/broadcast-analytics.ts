import type { BroadcastKind } from "@/db/schema";
import type { RecipientState } from "./broadcast";

type Sent = {
  broadcast: { kind: BroadcastKind; sentAt: Date | null };
  summary: { reached: number; opened: number; responded: number };
  recipients: { channels: ("sms" | "email")[]; state: RecipientState; sentAt: Date; answeredAt: Date | null; openedAt: Date | null }[];
};

const expectsAnswer = (k: BroadcastKind) => k === "survey" || k === "rsvp";

/** Averages across sent broadcasts, weighted by people reached. Null when there's no data. */
export function overallRates(sent: Sent[]) {
  let reached = 0;
  let opened = 0;
  let askReached = 0;
  let responded = 0;
  for (const b of sent) {
    reached += b.summary.reached;
    opened += b.summary.opened;
    if (expectsAnswer(b.broadcast.kind)) {
      askReached += b.summary.reached;
      responded += b.summary.responded;
    }
  }
  return { openRate: reached ? opened / reached : null, responseRate: askReached ? responded / askReached : null };
}

function median(xs: number[]) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function duration(ms: number) {
  const h = ms / 3600_000;
  if (h < 1) return `${Math.max(1, Math.round(ms / 60_000))} minutes`;
  if (h < 48) return `${Math.round(h)} hour${Math.round(h) === 1 ? "" : "s"}`;
  return `${Math.round(h / 24)} days`;
}

/**
 * Plain-language insights computed from real responses only. Says nothing
 * until there's enough data (at least 5 answers) to mean something.
 */
export function engagementInsights(sent: Sent[]) {
  const out: string[] = [];
  const asks = sent.filter((b) => expectsAnswer(b.broadcast.kind));
  const answered = asks.flatMap((b) => b.recipients.filter((r) => r.state === "responded" && r.answeredAt && r.answeredAt >= r.sentAt));
  if (answered.length < 5) return out;
  const t = median(answered.map((r) => r.answeredAt!.getTime() - r.sentAt.getTime()));
  if (t != null) out.push(`Half of the answers come in within ${duration(t)} of sending.`);
  const by = (ch: "sms" | "email") => {
    const rs = asks.flatMap((b) => b.recipients.filter((r) => r.channels.length === 1 && r.channels[0] === ch));
    return rs.length >= 5 ? rs.filter((r) => r.state === "responded").length / rs.length : null;
  };
  const sms = by("sms");
  const email = by("email");
  if (sms != null && email != null) {
    out.push(`Players reached only by text respond ${Math.round(sms * 100)}% of the time, vs ${Math.round(email * 100)}% for email only.`);
  }
  return out;
}
