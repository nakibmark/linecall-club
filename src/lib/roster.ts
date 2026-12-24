import type { Membership, Person, Team } from "@/db/schema";
import { channelsFor, deliveryMode, emailOptedOut, optedOutOf } from "./messaging/channels";
import { formatNtrp, isRatingEligible } from "./usta";
import { type PlayerRecord, emptyRecord, totals } from "./stats";
import { handLabel, playStyleShort, sideLabel } from "./play-style";
import type { PlayerEligibility, StageEligibility } from "./eligibility";

export type Flag = { text: string; tone: "red" | "amber" };

/** A match-count problem for one championship stage. Rating standing is flagged once, from `localRating`. */
function stageFlag(e: StageEligibility, name: string): Flag | null {
  if (!e.rating.eligible) return null;
  if (e.shortfall) return { text: `${name}: ${e.shortfall}`, tone: "amber" };
  if (e.status !== "at_risk") return null;
  return { text: `Needs ${e.counts.remaining} more match${e.counts.remaining === 1 ? "" : "es"} for ${name}`, tone: "amber" };
}

/** Eligibility and contact problems for one roster entry, shown on the roster and profile. */
export function rosterFlags(
  t: Pick<Team, "level">,
  p: Pick<Person, "ntrp" | "phone" | "email" | "smsOptOut" | "optedOutEmail" | "demo">,
  ms: Pick<Membership, "ustaExpires" | "onTennisLink">,
  ctx: {
    today: string;
    seasonEnd: string | null;
    played: number;
    required: number;
    upcoming: number;
    eligibility?: PlayerEligibility;
  },
): Flag[] {
  const flags: Flag[] = [];
  if (ctx.eligibility) {
    if (!ctx.eligibility.localRating.eligible && ctx.eligibility.localRating.reason) {
      flags.push({ text: ctx.eligibility.localRating.reason, tone: "red" });
    } else if (ctx.eligibility.localRating.note) {
      flags.push({ text: ctx.eligibility.localRating.note, tone: "amber" });
    }
  } else if (!isRatingEligible(p.ntrp, t.level)) {
    flags.push({ text: p.ntrp ? `${formatNtrp(p.ntrp)} can't play on a ${t.level.toFixed(1)} team` : "No NTRP rating", tone: "red" });
  }
  if (ms.ustaExpires && ms.ustaExpires < ctx.today) flags.push({ text: "USTA membership expired", tone: "red" });
  else if (ms.ustaExpires && ctx.seasonEnd && ms.ustaExpires < ctx.seasonEnd)
    flags.push({ text: `USTA expires ${ms.ustaExpires}, before the season ends`, tone: "amber" });
  if (!ms.onTennisLink) flags.push({ text: "Not on the league roster", tone: "red" });
  const optedOut = optedOutOf(p);
  if (!p.phone && !p.email) flags.push({ text: "No phone or email", tone: "red" });
  else if (!channelsFor(p).length && !optedOut) flags.push({
    text: deliveryMode(p.demo).email ? "Needs a valid email address" : "No available message channel",
    tone: "red",
  });
  if (p.smsOptOut) flags.push({ text: "Opted out of texts", tone: optedOut ? "red" : "amber" });
  if (emailOptedOut(p)) flags.push({ text: "Opted out of email", tone: optedOut ? "red" : "amber" });

  if (ctx.eligibility) {
    const { districts: d, sectionals: s, localRating } = ctx.eligibility;
    const districtFlag = stageFlag(d, "Districts");
    if (districtFlag && localRating.eligible) flags.push(districtFlag);
    // Same shortage at both stages reads as one problem, so only the first is shown.
    const sectionalFlag = stageFlag(s, "Sectionals");
    if (sectionalFlag && localRating.eligible && !(districtFlag && s.counts.remaining === d.counts.remaining)) {
      flags.push(sectionalFlag);
    }
  } else {
    const short = Math.max(0, ctx.required - ctx.played);
    if (short > 0 && ctx.upcoming > 0 && short >= ctx.upcoming)
      flags.push({ text: `Needs ${short} more match${short === 1 ? "" : "es"} for playoffs`, tone: "amber" });
  }
  return flags;
}

export type RosterRow = {
  id: string;
  name: string;
  role: Membership["role"];
  ntrp: string;
  ntrpValue: number | null;
  utr: number | null;
  prefers: Membership["prefers"];
  hand: Person["hand"];
  courtSide: Person["courtSide"];
  /** e.g. "Lefty · Ad"; empty when neither is known. */
  plays: string;
  singles: string;
  doubles: string;
  total: string;
  winPct: number | null;
  form: string;
  active: boolean;
  status: string;
  statusTone: "green" | "amber" | "red" | "neutral";
  flags: number;
  /** "email", "texts" or both, when opting out left no way to message them. */
  optedOut: string | null;
  districts?: string;
  sectionals?: string;
  nationals?: string;
};

export function rosterRow(
  p: Person,
  ms: Membership,
  rec: PlayerRecord | undefined,
  flags: Flag[],
  eligibility?: PlayerEligibility,
): RosterRow {
  const r = rec ?? emptyRecord();
  const tot = totals(r);
  const optedOut = optedOutOf(p);
  const stageCell = (e?: PlayerEligibility["districts"]) =>
    e ? `${e.label} (${e.counts.qualifying}/${e.counts.required})` : undefined;
  return {
    id: p.id,
    name: p.name,
    role: ms.role,
    ntrp: formatNtrp(p.ntrp, p.ratingType),
    ntrpValue: p.ntrp,
    utr: p.utr,
    prefers: ms.prefers,
    hand: p.hand,
    courtSide: p.courtSide,
    plays: playStyleShort(p),
    singles: `${r.singles.w}-${r.singles.l}`,
    doubles: `${r.doubles.w}-${r.doubles.l}`,
    total: `${tot.w}-${tot.l}`,
    winPct: tot.pct,
    form: r.form.slice(-5).join(""),
    active: ms.active,
    status: !ms.active ? "Inactive" : ms.statusNote ? ms.statusNote : optedOut ? "Opted out" : flags.some((f) => f.tone === "red") ? "Check eligibility" : "Active",
    statusTone: !ms.active ? "neutral" : ms.statusNote ? "amber" : flags.some((f) => f.tone === "red") ? "red" : "green",
    flags: flags.length,
    optedOut,
    districts: stageCell(eligibility?.districts),
    sectionals: stageCell(eligibility?.sectionals),
    nationals: stageCell(eligibility?.nationals),
  };
}

const csvCell = (v: unknown) => {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // spreadsheet formula injection
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function rosterCsv(rows: (RosterRow & { phone: string | null; email: string | null })[]) {
  const includeStages = rows.some((r) => r.districts != null || r.sectionals != null || r.nationals != null);
  const head = [
    "Name", "Role", "NTRP", "UTR", "Prefers", "Hand", "Side", "Singles", "Doubles", "Total", "Win %", "Status",
    ...(includeStages ? ["Districts", "Sectionals", "Nationals"] : []),
    "Phone", "Email",
  ];
  const body = rows.map((r) =>
    [
      r.name, r.role, r.ntrp, r.utr?.toFixed(2) ?? "", r.prefers, r.hand ? handLabel(r.hand) : "", r.courtSide ? sideLabel(r.courtSide) : "",
      r.singles, r.doubles, r.total, r.winPct == null ? "" : Math.round(r.winPct * 100), r.status,
      ...(includeStages ? [r.districts ?? "", r.sectionals ?? "", r.nationals ?? ""] : []),
      r.phone, r.email,
    ]
      .map(csvCell)
      .join(","),
  );
  return [head.join(","), ...body].join("\n") + "\n";
}
