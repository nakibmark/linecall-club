import { and, asc, eq, gt, gte, inArray, isNotNull, ne, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { DB } from "@/db";
import { availability, lineup, lineupSlot, match, membership, person, team, type CalendarScope } from "@/db/schema";
import { eventLine, formatPrice } from "../events";
import { appUrl } from "../messaging/notify";
import { renderCalendar, type CalendarEvent } from "./ical";
import { subscriptionTeams } from "./subscriptions";

const partner = alias(lineupSlot, "partner");

const names: Record<CalendarScope, string> = {
  team: "Schedule", matches: "Matches", other: "Practices & events",
  "all-teams": "Teams I captain", "player-team": "Team schedule", personal: "My schedule",
};

export async function calendarFeed(db: DB, token: string, now = new Date()) {
  const teams = await subscriptionTeams(db, token, now);
  if (!teams.length) return null;
  const { scope, personId, since } = teams[0];
  const personal = scope === "personal";
  const title = scope === "all-teams" ? "Line Call Club" : teams[0].teamName;

  // Keep events from the subscription onwards, including completed matches.
  // A cancellation or decline disappears from the next full snapshot.
  const rows = await db.select({
    event: {
      id: match.id, teamId: match.teamId, kind: match.kind, title: match.title, opponent: match.opponent,
      homeAway: match.homeAway, venue: match.venue, priceCents: match.priceCents,
      startsAt: match.startsAt, endsAt: match.endsAt, updatedAt: match.updatedAt,
    },
    teamName: team.name, settings: team.settings, homeVenue: team.homeVenue,
    line: lineupSlot.line, confirmation: lineupSlot.confirmation, partner: person.name,
    publishedAt: lineup.publishedAt, answeredAt: availability.respondedAt, response: availability.response,
  }).from(match)
    .innerJoin(team, eq(match.teamId, team.id))
    .leftJoin(availability, and(eq(availability.matchId, match.id), eq(availability.personId, personId)))
    .leftJoin(lineup, and(eq(lineup.matchId, match.id), isNotNull(lineup.publishedAt)))
    .leftJoin(lineupSlot, and(eq(lineupSlot.lineupId, lineup.id), eq(lineupSlot.personId, personId)))
    .leftJoin(partner, and(eq(partner.lineupId, lineup.id), eq(partner.line, lineupSlot.line),
      ne(partner.position, lineupSlot.position), ne(partner.confirmation, "declined")))
    .leftJoin(membership, and(eq(membership.personId, partner.personId), eq(membership.teamId, team.id), eq(membership.active, true)))
    .leftJoin(person, eq(person.id, membership.personId))
    .where(and(
      inArray(match.teamId, teams.map(t => t.teamId)), ne(match.status, "cancelled"),
      or(gte(match.startsAt, since), gt(match.endsAt, since)),
      scope === "matches" ? eq(match.kind, "match") : undefined,
      scope === "other" ? ne(match.kind, "match") : undefined,
      // Anyone available stays on the calendar when the lineup leaves them out: they may be called up.
      personal ? or(
        and(eq(match.kind, "match"), ne(lineupSlot.confirmation, "declined")),
        inArray(availability.response, ["yes", "maybe"]),
      ) : undefined,
    )).orderBy(asc(match.startsAt), asc(match.id));

  const base = appUrl();
  const events = rows.map(({ event: m, teamName, settings, homeVenue, line, confirmation, partner, publishedAt, answeredAt, response }): CalendarEvent => {
    const mine = personal && m.kind === "match";
    const playing = mine && line !== null && confirmation !== "declined";
    // First in the title, because phones cut off the end.
    const place = !mine ? null : playing ? `PLAYING ${line}` : publishedAt ? "ALTERNATE" : "No lineup yet";
    const home = m.kind === "match" && m.homeAway === "home";
    const fee = formatPrice(m.priceCents) ?? (home && settings.matchFee ? `$${settings.matchFee}` : null);
    const said = `You said ${response === "maybe" ? "if needed" : "yes"}`;
    const details = [
      playing && `You’re playing ${line}`,
      mine && !playing && (publishedAt
        ? "You’re not in the lineup, but you could get called up as an alternate"
        : `${said}, but the lineup isn’t out yet`),
      personal && !mine && response === "maybe" && said,
      playing && partner && `Partner: ${partner}`,
      playing && (confirmation === "confirmed" ? "Confirmed" : "Awaiting confirmation"),
      fee && `Fee: ${fee}`,
    ];
    const captain = !personal && scope !== "player-team";
    return {
      id: m.id,
      summary: [place, teamName, eventLine(m)].filter(Boolean).join(" · "),
      startsAt: m.startsAt, endsAt: m.endsAt,
      updatedAt: personal
        ? new Date(Math.max(m.updatedAt.getTime(), publishedAt?.getTime() ?? 0, answeredAt?.getTime() ?? 0))
        : m.updatedAt,
      location: m.venue || (home ? homeVenue : null),
      description: details.filter(Boolean).join("\n"),
      // Calendar services must never receive an RSVP link or an authenticated session.
      url: captain ? `${base}/teams/${m.teamId}/schedule?when=all#e-${m.id}` : base,
    };
  });
  return renderCalendar(`${title} · ${names[scope]}`, events);
}
