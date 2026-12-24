import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "./db";
import { seedNct } from "@/db/seed-data";
import { broadcast, calendarSubscription, delivery, match, membership, responseToken } from "@/db/schema";
import { issueToken, recordResponse, resolveToken, setSlotConfirmation } from "@/lib/availability";
import { calendarFeed } from "@/lib/calendar/feed";
import { createSubscription, revokeSubscription, subscriptions } from "@/lib/calendar/subscriptions";
import { publishLineup, saveLineup } from "@/lib/lineup-service";
import { notifyPerson } from "@/lib/messaging/notify";
import * as providers from "@/lib/messaging/providers";
import { fromLocalInput } from "@/lib/time";
import { hashToken } from "@/lib/tokens";

const now = new Date("2027-01-01T12:00:00Z");
const tomorrow = new Date("2027-01-02T12:00:00Z");
const later = new Date("2027-02-01T12:00:00Z");
let db: Awaited<ReturnType<typeof createTestDb>>;
let seed: Awaited<ReturnType<typeof seedNct>>;
let captain: { captainId: string; teamId: string };
let player: { invitation: string };

beforeEach(async () => {
  db = await createTestDb();
  seed = await seedNct(db);
  captain = { captainId: seed.captain.id, teamId: seed.team.id };
  player = { invitation: await issueToken(db, {
    kind: "availability", personId: seed.players[0].id, teamId: seed.team.id, expiresAt: tomorrow,
  }) };
});

describe("calendar access", () => {
  it("separates RSVP, management and feed credentials and rejects revoked or expired invitations", async () => {
    const [answer, extra] = player.invitation.split(".");
    expect(await resolveToken(db, answer, now)).toMatchObject({ personId: seed.players[0].id });
    const lineup = await issueToken(db, {
      kind: "lineup", personId: seed.players[0].id, teamId: seed.team.id, matchId: seed.matches[0].id, expiresAt: tomorrow,
    });
    const push = await issueToken(db, {
      kind: "availability", personId: seed.players[0].id, teamId: seed.team.id, expiresAt: tomorrow,
      broadcastId: (await db.insert(broadcast).values({
        teamId: seed.team.id, kind: "rsvp", title: "Practice", body: "Join?", channels: ["email"],
      }).returning())[0].id,
    });
    for (const invitation of [answer, extra, lineup, push, player.invitation + "x", lineup + "." + extra]) {
      expect(await createSubscription(db, { invitation }, "personal", now)).toBeNull();
    }
    expect(await createSubscription(db, player, "all-teams", now)).toBeNull();
    expect(await createSubscription(db, captain, "personal", now)).toBeNull();
    const token = (await createSubscription(db, player, "player-team", now))!;
    expect(await resolveToken(db, token, now)).toBeNull();
    expect(await calendarFeed(db, player.invitation, now)).toBeNull();
    expect(await subscriptions(db, player, tomorrow)).toBeNull();
    await db.update(responseToken).set({ revokedAt: now });
    expect(await createSubscription(db, player, "personal", now)).toBeNull();
    expect(await calendarFeed(db, token, later)).toContain("Sample Team A");
    const [row] = await db.select().from(calendarSubscription);
    expect(row.tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(row)).not.toContain(token);
    expect(await calendarFeed(db, token, row.expiresAt)).toBeNull();
  });

  it("keeps working invitations in the simulated inbox and removes them from provider logs", async () => {
    const email = vi.spyOn(providers, "sendEmail")
      .mockResolvedValueOnce({ status: "sent", provider: "mock" })
      .mockResolvedValueOnce({ status: "outbox", provider: "outbox" });
    try {
      const recipient = { ...seed.players[0], phone: null };
      const url = `https://example.org/r/${player.invitation}`;
      const msg = {
        kind: "ask" as const, teamId: seed.team.id, subject: "Practice", sms: url, email: `${url}?a=yes or ${url}`,
      };
      await notifyPerson(db, recipient, msg);
      await notifyPerson(db, recipient, msg);
      expect(email.mock.calls[0][2].startsWith(`${msg.email}\n\n--\n`)).toBe(true);
      const logs = await db.select().from(delivery);
      expect(logs.find(row => row.status === "sent")?.body).toBe(
        "https://example.org/r/[private]?a=yes or https://example.org/r/[private]\n\n--\nReplies go to Demo Captain.\n" +
        "Stop all email from Line Call Club: http://localhost:3000/unsubscribe/[private]\n",
      );
      expect(logs.find(row => row.status === "outbox")?.body).toBe(email.mock.calls[1][2]);
    } finally {
      email.mockRestore();
    }
  });

  it("scopes creation, listing, refresh and revocation even for a player shared across teams", async () => {
    const other = await seedNct(db);
    const foreign = { captainId: captain.captainId, teamId: other.team.id };
    expect(await createSubscription(db, foreign, "team", now)).toBeNull();
    const personId = seed.players[0].id;
    const teamId = other.team.id;
    const invitation = await issueToken(db, { personId, teamId, kind: "availability", expiresAt: tomorrow });
    expect(await createSubscription(db, { invitation }, "personal", now)).toBeNull();
    await db.insert(membership).values({ personId, teamId });
    const token = (await createSubscription(db, player, "player-team", now))!;
    const [link] = (await subscriptions(db, player, now))!;
    expect(await subscriptions(db, { invitation }, now)).toEqual([]);
    expect(await revokeSubscription(db, { invitation }, link.id, now)).toBe(false);
    expect(await revokeSubscription(db, captain, link.id, now)).toBe(false);
    expect(await calendarFeed(db, token, now)).not.toContain(other.matches[0].id);
    expect(await revokeSubscription(db, player, link.id, now)).toBe(true);
    expect(await calendarFeed(db, token, now)).toBeNull();
    const second = (await createSubscription(db, player, "personal", now))!;
    await db.update(membership).set({ active: false }).where(and(eq(membership.teamId, seed.team.id), eq(membership.personId, personId)));
    expect(await calendarFeed(db, second, now)).toBeNull();
    expect(await subscriptions(db, player, now)).toBeNull();
  });

  it("follows active captain and co-captain roles without exposing teams played on", async () => {
    const other = await seedNct(db);
    const who = { personId: captain.captainId, teamId: other.team.id };
    const [ms] = await db.insert(membership).values(who).returning();
    const token = (await createSubscription(db, captain, "all-teams", now))!;
    const own = (await createSubscription(db, captain, "team", now))!;
    expect(await calendarFeed(db, token, now)).not.toContain(other.matches[0].id);
    await db.update(membership).set({ role: "co-captain" }).where(eq(membership.id, ms.id));
    const second = { ...captain, teamId: other.team.id };
    const [shared] = (await subscriptions(db, second, now))!;
    expect(shared.scope).toBe("all-teams");
    expect(await createSubscription(db, second, "all-teams", now)).toBeNull();
    const local = (await subscriptions(db, captain, now))!.find(s => s.scope === "team")!;
    expect(await revokeSubscription(db, second, local.id, now)).toBe(false);
    expect(await calendarFeed(db, token, now)).toContain(other.matches[0].id);
    expect(await calendarFeed(db, own, now)).not.toContain(other.matches[0].id);
    await db.update(membership).set({ active: false }).where(eq(membership.id, ms.id));
    expect(await calendarFeed(db, token, now)).not.toContain(other.matches[0].id);
    expect(await revokeSubscription(db, second, shared.id, now)).toBe(false);
    await db.update(membership).set({ role: "player" }).where(eq(membership.personId, captain.captainId));
    expect(await calendarFeed(db, token, now)).toBeNull();
    expect(await calendarFeed(db, own, now)).toBeNull();
  });

  it("enforces one live link per scope and permits renewal after expiry", async () => {
    const tokens = await Promise.all([1, 2].map(() => createSubscription(db, captain, "team", now)));
    expect(tokens.filter(Boolean)).toHaveLength(1);
    const [old] = (await subscriptions(db, captain, now))!;
    const nextSeason = new Date("2028-01-02");
    const renewed = await createSubscription(db, captain, "team", nextSeason);
    expect(await revokeSubscription(db, captain, old.id, nextSeason)).toBe(false);
    expect(renewed).toBeTruthy();
    expect(await calendarFeed(db, tokens.find(Boolean)!, now)).toBeNull();
    await expect(db.insert(calendarSubscription).values({
      personId: captain.captainId, teamId: null, scope: "team", tokenHash: "invalid", createdAt: now, expiresAt: later,
    })).rejects.toThrow();
  });
});

describe("calendar snapshots", () => {
  it("shows available players as undecided, playing or alternate through publication, confirmation, replacement and decline", async () => {
    const token = (await createSubscription(db, player, "personal", now))!;
    const m = seed.matches[0];
    const [practice] = await db.insert(match).values({
      teamId: seed.team.id, startsAt: tomorrow, kind: "practice", title: "Footwork", homeAway: "home",
    }).returning();
    const personId = seed.players[0].id;
    const read = async () => (await calendarFeed(db, token, now))!.replaceAll("\r\n ", "");
    expect(await read()).not.toContain("BEGIN:VEVENT");
    for (const response of ["maybe", "no", "yes"] as const) {
      await recordResponse(db, { matchId: m.id, personId, response, source: "web" });
      expect((await read()).includes(m.id)).toBe(response !== "no");
    }
    const slots = Object.fromEntries(["D1-1", "D1-2", "D2-1", "D2-2", "D3-1", "D3-2", "S1-1", "S2-1"].map((k, i) => [k, seed.players[i].id]));
    await saveLineup(db, m.id, slots);
    // A draft lineup stays private, so the match still reads as undecided.
    const undecided = await read();
    expect(undecided).toContain("SUMMARY:No lineup yet · ");
    expect(undecided).toContain("DESCRIPTION:You said yes\\, but the lineup isn’t out yet");
    for (const detail of ["D1", "PLAYING", "ALTERNATE", "Partner", "Awaiting confirmation"]) expect(undecided).not.toContain(detail);
    expect((await publishLineup(db, m.id, slots, now)).ok).toBe(true);
    expect(await read()).toContain("SUMMARY:PLAYING D1 · ");
    expect(await read()).toContain("Partner: Tom Becker");
    expect(await read()).toContain("Awaiting confirmation");
    expect(await read()).toContain("Fee: $30");
    await setSlotConfirmation(db, m.id, personId, "confirmed", "web");
    expect(await read()).toContain("Confirmed");
    expect((await publishLineup(db, m.id, { ...slots, "D1-1": seed.players[8].id }, now)).ok).toBe(true);
    for (const response of ["maybe", "yes"] as const) {
      await recordResponse(db, { matchId: m.id, personId, response, source: "web" });
      const alternate = await read();
      expect(alternate).toContain("SUMMARY:ALTERNATE · ");
      expect(alternate).toContain("DESCRIPTION:You’re not in the lineup\\, but you could get called up as an alternate");
      for (const detail of ["PLAYING", "Partner", "Confirmed", "Awaiting confirmation"]) expect(alternate).not.toContain(detail);
    }
    await publishLineup(db, m.id, slots, now);
    expect(await read()).toContain("SUMMARY:PLAYING D1 · ");
    await setSlotConfirmation(db, m.id, personId, "declined", "web");
    expect(await read()).not.toContain(m.id);
    // Available again after giving up the spot, but the line is no longer theirs.
    await recordResponse(db, { matchId: m.id, personId, response: "yes", source: "web" });
    expect(await read()).toContain("SUMMARY:ALTERNATE · ");
    expect(await read()).not.toContain("Partner");
    await recordResponse(db, { matchId: m.id, personId, response: "no", source: "web" });
    expect(await read()).not.toContain(m.id);
    for (const response of ["maybe", "yes", "no"] as const) {
      await recordResponse(db, { matchId: practice.id, personId, response, source: "web" });
      expect((await read()).includes("Footwork")).toBe(response !== "no");
    }
    // A match turned into a practice keeps its old lineup, which no longer decides anything.
    await publishLineup(db, m.id, { ...slots, "D1-1": seed.players[8].id }, now);
    await recordResponse(db, { matchId: m.id, personId, response: "yes", source: "web" });
    expect(await read()).toContain("SUMMARY:ALTERNATE · ");
    await db.update(match).set({ kind: "practice" }).where(eq(match.id, m.id));
    expect(await read()).toContain(m.id);
    expect(await read()).not.toMatch(/ALTERNATE|PLAYING|lineup/);
  });

  it("filters matches and other events and updates by UID across DST, cancellation and deletion", async () => {
    const matches = (await createSubscription(db, captain, "matches", now))!;
    const events = (await createSubscription(db, captain, "other", now))!;
    const [clinic] = await db.insert(match).values({
      teamId: captain.teamId, kind: "clinic", title: "Volley", homeAway: "home",
      startsAt: fromLocalInput("2027-03-13T19:00", seed.team.timezone)!,
    }).returning();
    expect(await calendarFeed(db, matches, now)).not.toContain(clinic.id);
    expect(await calendarFeed(db, matches, now)).toContain(seed.matches[0].id);
    const before = await calendarFeed(db, events, now);
    expect(before).not.toContain(seed.matches[0].id);
    expect(before).toContain("DTSTART:20270314T000000Z");
    await db.update(match).set({
      startsAt: fromLocalInput("2027-03-14T19:00", seed.team.timezone)!,
      endsAt: fromLocalInput("2027-03-14T20:00", seed.team.timezone)!,
    }).where(eq(match.id, clinic.id));
    const after = await calendarFeed(db, events, now);
    for (const data of [before, after]) expect(data).toContain(`UID:${clinic.id}@linecall.club`);
    expect(after).toContain("DTSTART:20270314T230000Z\r\nDTEND:20270315T000000Z");
    await db.update(match).set({ status: "cancelled" }).where(eq(match.id, clinic.id));
    expect(await calendarFeed(db, events, now)).not.toContain(clinic.id);
    await db.delete(match).where(eq(match.id, seed.matches[0].id));
    expect(await calendarFeed(db, matches, now)).not.toContain(seed.matches[0].id);
  });

  it("folds UTF-8 at 75 octets, escapes content lines and leaves out secrets and notes", async () => {
    const token = (await createSubscription(db, player, "player-team", now))!;
    const long = "🎾é".repeat(35);
    await db.update(match).set({
      venue: "One, Two; Three\\Four\r\nBEGIN:VALARM", opponent: long, notes: "Captain confidential",
    }).where(eq(match.id, seed.matches[0].id));
    const body = (await calendarFeed(db, token, now))!;
    expect(body.endsWith("END:VCALENDAR\r\n")).toBe(true);
    for (const line of body.split("\r\n")) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    expect(body).not.toContain("\r\nBEGIN:VALARM");
    const unfolded = body.replaceAll("\r\n ", "");
    expect(unfolded).toContain(long);
    expect(unfolded).toContain("One\\, Two\\; Three\\\\Four\\nBEGIN:VALARM");
    for (const secret of [player.invitation, token, "confidential", "@example.com", "+186055501", "/r/"]) {
      expect(unfolded).not.toContain(secret);
    }
  });
});
