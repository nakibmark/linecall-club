import { and, asc, eq } from "drizzle-orm";
import type { DB } from "@/db";
import { readAll } from "@/db/read-all";
import { availability, match, membership, person, team, type Match, type Team } from "@/db/schema";
import { countQualifyingMatches, matchAppearances, resolveChampionshipRules, stageRuleFor } from "./eligibility";
import { isCandidateEligible, slotKeys, type Candidate, type Slots } from "./lineup";
import { channelsFor, deliveryMode } from "./messaging/channels";
import type { PlayStyle } from "./play-style";
import { loadSeason, type Season } from "./season";
import { ymd } from "./time";
import { getFormat } from "./usta";

/** The team's active players, by name, each with their answer for this match if it's the team's. */
export async function rosterWithAnswers(db: DB, teamId: string, matchId: string) {
  return db
    .select({ person, membership, answer: availability })
    .from(membership)
    .innerJoin(person, eq(person.id, membership.personId))
    // People can be on several teams, so their answer alone doesn't say whose match it is.
    .leftJoin(match, and(eq(match.id, matchId), eq(match.teamId, membership.teamId)))
    .leftJoin(availability, and(eq(availability.personId, person.id), eq(availability.matchId, match.id)))
    .where(and(eq(membership.teamId, teamId), eq(membership.active, true)))
    .orderBy(asc(person.name));
}

export async function loadMatchContext(db: DB, matchId: string) {
  const [found] = await db.select({ match, team }).from(match).innerJoin(team, eq(team.id, match.teamId)).where(eq(match.id, matchId));
  if (!found) return null;
  const [season, roster] = await readAll(db, [
    () => loadSeason(db, found.team.id),
    () => rosterWithAnswers(db, found.team.id, matchId),
  ]);
  return matchContext({ ...found, season, roster });
}

/** Everything about one match that building, checking and publishing its lineup needs. */
export function matchContext({ match: m, team: t, season, roster }: {
  match: Match;
  team: Team;
  season: Season;
  roster: Awaited<ReturnType<typeof rosterWithAnswers>>;
}) {
  const { byPerson } = matchAppearances(season, { before: m.startsAt, excludeMatchId: m.id });
  const rules = resolveChampionshipRules(t);
  const stageRule = m.stage !== "local" ? stageRuleFor(rules, m.stage) : null;
  const candidates: (Candidate & PlayStyle & { reachable: boolean; utr: number | null; note: string | null; answeredAt: Date | null; source: string | null })[] =
    roster.map(({ person: p, membership: ms, answer }) => {
      const apps = byPerson.get(p.id) ?? [];
      const playedIds = new Set(apps.filter((a) => a.outcome !== "default_given").map((a) => a.matchId));
      const stageCounts = stageRule ? countQualifyingMatches(apps, p.ratingType, stageRule) : null;
      return {
        personId: p.id,
        name: p.name,
        reachable: channelsFor(p, deliveryMode(p.demo || t.demo)).length > 0,
        ntrp: p.ntrp,
        ratingType: p.ratingType,
        utr: p.utr,
        prefers: ms.prefers,
        hand: p.hand,
        courtSide: p.courtSide,
        answer: answer?.response ?? null,
        note: answer?.note ?? null,
        answeredAt: answer?.respondedAt ?? null,
        source: answer?.source ?? null,
        matchesPlayed: playedIds.size,
        ustaExpires: ms.ustaExpires,
        onTennisLink: ms.onTennisLink,
        eligibilityStatus: ms.eligibilityStatus,
        stageQualifying: stageCounts?.qualifying,
        stageRequired: stageCounts?.required,
      };
    });
  const l = season.lineups.find((x) => x.matchId === m.id) ?? null;
  const slotRows = season.slots.filter((s) => s.lineupId === l?.id);
  const slots: Slots = {};
  for (const s of slotRows) slots[`${s.line}-${s.position}`] = s.personId;
  return { match: m, team: t, format: getFormat(t.formatKey), rules, candidates, lineup: l, slotRows, slots };
}

export type MatchContext = ReturnType<typeof matchContext>;

/** Players who said yes/maybe, aren't in this match's lineup and could be put in it under its eligibility rules. */
export function availableSubs({ match: m, team: t, rules, candidates, slotRows }: MatchContext) {
  const inLineup = new Set(slotRows.map((s) => s.personId));
  const context = { teamLevel: t.level, matchDate: ymd(m.startsAt, t.timezone), matchStage: m.stage, championshipRules: rules };
  return candidates
    .filter((c) => (c.answer === "yes" || c.answer === "maybe") && !inLineup.has(c.personId) && isCandidateEligible(c, context))
    .sort((a, b) => (a.answer === b.answer ? a.name.localeCompare(b.name) : a.answer === "yes" ? -1 : 1));
}

/**
 * The same subs for one line, best first: a Yes before an If needed, players
 * who like that kind of line, then whoever has played least, as in
 * suggestLineup.
 */
export function subsForLine(ctx: MatchContext, line: string) {
  const type = ctx.format.lines.find((l) => l.key === line)?.type;
  const fit = (c: Candidate) => (c.prefers === type ? 0 : c.prefers === "either" ? 1 : 2);
  return availableSubs(ctx).sort((a, b) =>
    Number(a.answer === "maybe") - Number(b.answer === "maybe") ||
    fit(a) - fit(b) ||
    a.matchesPlayed - b.matchesPlayed ||
    (b.ntrp ?? 0) - (a.ntrp ?? 0) ||
    a.name.localeCompare(b.name));
}

/** What a link in a captain's email asks the lineup page to show: this player in this spot. */
export type SuggestedSub = { spot: string; sub: string };

/** Opens the lineup with a sub in a spot, unsaved. The link itself changes nothing. */
export function suggestedSubPath(teamId: string, matchId: string, { spot, sub }: SuggestedSub) {
  return `/teams/${teamId}/lineup/${matchId}?${new URLSearchParams({ spot, sub })}`;
}

/**
 * The lineup with the suggested sub in it, or why it no longer fits. Null when
 * the address asks for nothing this lineup has. Both ids come from the address,
 * so they count only as a spot in this format and a player on this roster. When
 * someone has the spot by now, a partner's place that's open on the same line
 * will do: both partners' buttons in the email are for the first of them.
 */
export function withSuggestedSub(ctx: MatchContext, { spot, sub }: { [K in keyof SuggestedSub]?: unknown }): { slots: Slots } | { problem: string } | null {
  const key = slotKeys(ctx.format).find((k) => k === spot);
  const player = ctx.candidates.find((c) => c.personId === sub);
  if (!key || !player || !ctx.lineup?.publishedAt) return null;
  const line = key.split("-")[0];
  if (ctx.match.status === "cancelled") return { problem: `This match was cancelled, so ${player.name} wasn’t added` };
  const mine = ctx.slotRows.find((s) => s.personId === player.personId);
  if (mine) return { problem: `${player.name} is already in the lineup at ${mine.line}` };
  const taken = new Set(ctx.slotRows.filter((s) => s.confirmation !== "declined").map((s) => `${s.line}-${s.position}`));
  const open = [key, ...slotKeys(ctx.format).filter((k) => k.startsWith(`${line}-`))].find((k) => !taken.has(k));
  if (!open) return { problem: `${line} isn’t open anymore, so ${player.name} wasn’t added` };
  return { slots: { ...ctx.slots, [open]: player.personId } };
}
