import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, isNotNull, ne } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import type { DB } from "@/db";
import {
  delivery,
  inboundMessage,
  availability,
  lineResult,
  lineup,
  lineupSlot,
  match,
  membership,
  person,
  team,
} from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import { createDemoTeam, demoCode, demoCodeMatches, demoPlayerLink, demoTeamCap, demoTeamCount, wipeDemoData } from "@/lib/demo";
import { handleInboundSms, resolveToken, sendAsks } from "@/lib/availability";
import { isCaptainOf } from "@/lib/guards";
import { linkAuthUser } from "@/lib/auth-link";
import { findPersonByContact } from "@/lib/people";

let db: DB;
const NOW = new Date("2027-01-20T17:00:00Z");

beforeEach(async () => {
  db = (await createPgliteDb("memory://")) as DB;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("demo code", () => {
  it("is off unless DEMO_CODE is set and long enough", () => {
    expect(demoCode({})).toBeNull();
    expect(demoCode({ DEMO_CODE: "short" })).toBeNull();
    expect(demoCode({ DEMO_CODE: "  long-enough-code " })).toBe("long-enough-code");
  });

  it("matches only the exact code", () => {
    const env = { DEMO_CODE: "aces-2027-demo" };
    expect(demoCodeMatches("aces-2027-demo", env)).toBe(true);
    expect(demoCodeMatches("aces-2027-dem", env)).toBe(false);
    expect(demoCodeMatches("ACES-2027-DEMO", env)).toBe(false);
    expect(demoCodeMatches("", {})).toBe(false);
  });

  it("caps demo teams at 100 by default", () => {
    expect(demoTeamCap({})).toBe(100);
    expect(demoTeamCap({ DEMO_MAX_TEAMS: "5" })).toBe(5);
    expect(demoTeamCap({ DEMO_MAX_TEAMS: "lots" })).toBe(100);
  });
});

describe("createDemoTeam", () => {
  it("builds a mid-season sandbox where every row is marked demo", async () => {
    const { team: t, captain, matches } = await createDemoTeam(db, NOW);
    expect(t.demo).toBe(true);
    expect(t.name).toBe("Ace Angels");
    expect(t.gender).toBe("women");
    expect(captain.demo).toBe(true);
    expect(captain.email).toBeNull();
    expect(await isCaptainOf(db, t.id, captain.id)).toBe(true);

    const members = await db
      .select({ demo: person.demo })
      .from(membership)
      .innerJoin(person, eq(person.id, membership.personId))
      .where(eq(membership.teamId, t.id));
    expect(members).toHaveLength(14);
    expect(members.every((m) => m.demo)).toBe(true);

    // Three played matches with results, the next one has a published lineup.
    const played = matches.filter((m) => m.startsAt < NOW).map((m) => m.id);
    expect(played).toHaveLength(3);
    const results = await db.select().from(lineResult).where(inArray(lineResult.matchId, played));
    expect(results).toHaveLength(15);
    const upcoming = matches.filter((m) => m.startsAt > NOW).sort((a, b) => +a.startsAt - +b.startsAt);
    const [nextLineup] = await db.select().from(lineup).where(eq(lineup.matchId, upcoming[0].id));
    expect(nextLineup.publishedAt).not.toBeNull();
    const practice = await db.select().from(match).where(and(eq(match.teamId, t.id), eq(match.kind, "practice")));
    expect(practice).toHaveLength(1);
  });

  it("keeps every message in the Outbox even when Twilio and Resend are configured", async () => {
    vi.stubEnv("TWILIO_ACCOUNT_SID", "AC_test");
    vi.stubEnv("TWILIO_AUTH_TOKEN", "secret");
    vi.stubEnv("TWILIO_FROM", "+18605550000");
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "Line Call Club <club@example.com>");
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ sid: "SM1", id: "em_1" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const { team: t } = await createDemoTeam(db, NOW);
    const sent = await db.select().from(delivery).where(eq(delivery.teamId, t.id));
    expect(sent.length).toBeGreaterThan(20);
    expect(sent.every((d) => d.status === "outbox" && d.provider === "demo")).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();

    // Control: a real team with the same providers does reach them.
    const real = await seedNct(db);
    const asked = await sendAsks(db, real.team.id, { now: new Date(real.matches[0].startsAt.getTime() - 9 * 86400_000) });
    expect(asked.messages).toBeGreaterThan(0);
    expect(fetchMock).toHaveBeenCalled();
    const realSent = await db.select().from(delivery).where(eq(delivery.teamId, real.team.id));
    expect(realSent.every((d) => d.provider !== "demo")).toBe(true);
  });
  it("never puts a player who said no into a demo lineup", async () => {
    const { team: t } = await createDemoTeam(db, NOW);
    const rows = await db
      .select({ response: availability.response, confirmation: lineupSlot.confirmation, published: lineup.publishedAt })
      .from(lineupSlot)
      .innerJoin(lineup, eq(lineup.id, lineupSlot.lineupId))
      .innerJoin(match, eq(match.id, lineup.matchId))
      .leftJoin(availability, and(eq(availability.matchId, match.id), eq(availability.personId, lineupSlot.personId)))
      .where(eq(match.teamId, t.id));
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.published).not.toBeNull();
      expect(r.response === "yes" || r.response === "maybe").toBe(true);
      expect(r.confirmation).not.toBe("declined");
      // Confirming a spot is a yes, so a confirmed player never still reads "maybe".
      if (r.confirmation === "confirmed") expect(r.response).toBe("yes");
    }
    expect(rows.some((r) => r.confirmation === "pending")).toBe(true);
  });
});

describe("demo isolation from real data", () => {
  it("a demo captain captains only their own team", async () => {
    const real = await seedNct(db, { captainEmail: "captain@real.test" });
    const demo = await createDemoTeam(db, NOW);
    expect(await isCaptainOf(db, real.team.id, demo.captain.id)).toBe(false);
    expect(await isCaptainOf(db, demo.team.id, real.captain.id)).toBe(false);
  });

  it("roster matching never crosses between demo and real people", async () => {
    const real = await seedNct(db, { captainEmail: "captain@real.test" });
    const realPlayer = real.players[0];
    // Typing a real player's phone or email into a demo roster finds nobody.
    expect(await findPersonByContact(db, { phone: realPlayer.phone }, true)).toBeNull();
    expect(await findPersonByContact(db, { email: "CAPTAIN@real.test" }, true)).toBeNull();
    expect((await findPersonByContact(db, { phone: realPlayer.phone }, false))?.id).toBe(realPlayer.id);
    expect((await findPersonByContact(db, { email: "CAPTAIN@real.test" }, false))?.id).toBe(real.captain.id);

    // And a real roster never picks up a made-up demo person.
    await wipeDemoData(db);
    await db.delete(team).where(eq(team.id, real.team.id));
    await db.delete(person);
    const demo = await createDemoTeam(db, NOW);
    expect(await findPersonByContact(db, { phone: demo.players[0].phone }, false)).toBeNull();
    expect((await findPersonByContact(db, { phone: demo.players[0].phone }, true))?.demo).toBe(true);
  });

  it("an inbound text never answers for a demo person", async () => {
    const demo = await createDemoTeam(db, NOW);
    const phone = demo.players[0].phone!;
    expect(await handleInboundSms(db, phone, "Y", NOW)).toBeNull();
    const [log] = await db.select().from(inboundMessage).where(eq(inboundMessage.from, phone));
    expect(log.outcome).toBe("unknown-number");
    expect(log.personId).toBeNull();
    await handleInboundSms(db, phone, "STOP", NOW);
    const [p] = await db.select().from(person).where(eq(person.id, demo.players[0].id));
    expect(p.smsOptOut).toBe(false);
  });

  it("a sign-in never links to a demo person, even with the same email", async () => {
    const [p] = await db.insert(person).values({ name: "Fake", email: "friend@real.test", demo: true }).returning();
    expect(await linkAuthUser(db, "00000000-0000-4000-8000-000000000001", "friend@real.test")).toBeNull();
    const [after] = await db.select().from(person).where(eq(person.id, p.id));
    expect(after.authUserId).toBeNull();
  });
});

describe("demoPlayerLink", () => {
  it("opens a demo player's own page, scoped to the demo team", async () => {
    const demo = await createDemoTeam(db, NOW);
    const token = await demoPlayerLink(db, demo.team.id, NOW);
    const tok = await resolveToken(db, token, NOW);
    expect(tok?.teamId).toBe(demo.team.id);
    expect(tok?.kind).toBe("availability");
    const [p] = await db.select().from(person).where(eq(person.id, tok!.personId));
    expect(p.demo).toBe(true);
    expect(tok!.personId).not.toBe(demo.captain.id);
  });

  it("refuses real teams", async () => {
    const real = await seedNct(db);
    await expect(demoPlayerLink(db, real.team.id, NOW)).rejects.toThrow(/demo/);
  });
});

describe("wipeDemoData", () => {
  it("removes every demo row and nothing real", async () => {
    const real = await seedNct(db, { captainEmail: "captain@real.test" });
    await sendAsks(db, real.team.id, { now: new Date(real.matches[0].startsAt.getTime() - 9 * 86400_000) });
    await createDemoTeam(db, NOW);
    await createDemoTeam(db, NOW);
    expect(await demoTeamCount(db)).toBe(2);

    const realPeople = (await db.select().from(person).where(eq(person.demo, false))).length;
    const realDeliveries = (await db.select().from(delivery).where(eq(delivery.teamId, real.team.id))).length;
    const r = await wipeDemoData(db);
    expect(r).toEqual({ teams: 2, people: 28 });

    expect(await demoTeamCount(db)).toBe(0);
    expect(await db.select().from(person).where(eq(person.demo, true))).toHaveLength(0);
    expect(await db.select().from(team)).toHaveLength(1);
    expect(await db.select().from(person)).toHaveLength(realPeople);
    expect(await db.select().from(delivery).where(eq(delivery.teamId, real.team.id))).toHaveLength(realDeliveries);
    expect(await db.select().from(delivery).where(and(isNotNull(delivery.teamId), ne(delivery.teamId, real.team.id)))).toHaveLength(0);
    expect(await db.select().from(match).where(ne(match.teamId, real.team.id))).toHaveLength(0);
  });
});
