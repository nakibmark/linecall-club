import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "./db";
import type { DB } from "@/db";
import { availability, availabilityEvent, match, membership, person, responseToken } from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import { issueToken } from "@/lib/availability";
import { hashToken } from "@/lib/tokens";
import { publishLineup } from "@/lib/lineup-service";

// The endpoint behind the cards on a player's page. Its address and its request
// and reply shapes must stay the same: pages opened before a deploy still use them.

let db: DB;
vi.mock("@/db", () => ({ getDb: async () => db }));
const { POST } = await import("@/app/api/answer/route");

let a: Awaited<ReturnType<typeof seedNct>>;
let b: Awaited<ReturnType<typeof seedNct>>;
const later = new Date("2100-01-01");

beforeEach(async () => {
  db = (await createTestDb()) as DB;
  a = await seedNct(db);
  b = await seedNct(db, { captainEmail: "other@example.com", captainPhone: "+18605550199" });
});

const send = async (body: unknown) => {
  const res = await POST(new Request("http://localhost/api/answer", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
};
const invite = (kind: "availability" | "lineup" | "broadcast" = "availability", expiresAt = later) =>
  issueToken(db, { kind, personId: a.players[0].id, teamId: a.team.id, matchId: kind === "lineup" ? a.matches[0].id : undefined, expiresAt });
const answers = () => db.select().from(availability);

describe("POST /api/answer", () => {
  it("saves an answer, and saving it twice changes nothing", async () => {
    const token = await invite();
    const input = { token, matchId: a.matches[0].id, response: "yes" };
    expect(await send(input)).toEqual({ status: 200, body: { ok: true } });
    expect(await send(input)).toEqual({ status: 200, body: { ok: true } });
    expect(await answers()).toMatchObject([{ matchId: a.matches[0].id, personId: a.players[0].id, response: "yes", source: "web" }]);
    expect(await db.select().from(availabilityEvent)).toHaveLength(1);
    const [used] = await db.select().from(responseToken).where(eq(responseToken.tokenHash, hashToken(token.split(".")[0])));
    expect(used.lastUsedAt).toBeInstanceOf(Date);
    expect((await send({ ...input, response: "no" })).status).toBe(200);
    expect(await answers()).toMatchObject([{ response: "no" }]);
  });

  it("checks a No that gives up a lineup place only for pages that ask, and reports the place", async () => {
    const token = await invite();
    const matchId = a.matches[0].id;
    const id = a.players[0].id;
    await db.update(person).set({ ntrp: 3, ratingType: "C" }).where(eq(person.id, id));
    await db.update(membership).set({ onTennisLink: true, ustaExpires: null }).where(eq(membership.personId, id));
    const pub = await publishLineup(db, matchId, { "S1-1": id }, { acceptOpenings: true, now: new Date(a.matches[0].startsAt.getTime() - 86400_000) });
    expect(pub.ok).toBe(true);
    const no = { token, matchId, response: "no" };
    expect(await send({ ...no, askBeforeDropout: true })).toEqual({ status: 409, body: { error: expect.stringContaining("S1"), spot: { state: "playing", line: "S1" } } });
    expect(await answers()).toHaveLength(0);
    // A page opened before this existed doesn't ask, and still works.
    expect(await send(no)).toEqual({ status: 200, body: { ok: true, spot: { state: "gave-up", line: "S1" } } });
    expect(await send({ ...no, response: "yes" })).toEqual({ status: 200, body: { ok: true, spot: { state: "gave-up", line: "S1" } } });
  });

  it("refuses another team's match", async () => {
    expect(await send({ token: await invite(), matchId: b.matches[0].id, response: "yes" })).toEqual({ status: 409, body: { error: "That match isn't on this team." } });
    expect(await answers()).toHaveLength(0);
  });

  it("refuses cancelled events, and expired, made-up and broadcast links", async () => {
    const matchId = a.matches[1].id;
    await db.update(match).set({ status: "cancelled" }).where(and(eq(match.id, matchId), eq(match.teamId, a.team.id)));
    expect(await send({ token: await invite(), matchId, response: "yes" })).toMatchObject({ status: 409, body: { error: "This event was cancelled." } });
    for (const token of [await invite("availability", new Date(0)), "nope", await invite("broadcast")]) {
      expect((await send({ token, matchId: a.matches[0].id, response: "yes" })).status).toBe(409);
    }
    expect(await answers()).toHaveLength(0);
  });

  it("holds a lineup link to its own match", async () => {
    expect((await send({ token: await invite("lineup"), matchId: a.matches[1].id, response: "yes" })).status).toBe(409);
    expect(await answers()).toHaveLength(0);
  });

  it("rejects malformed requests", async () => {
    const token = await invite();
    for (const body of ["not json", {}, { token, matchId: "1", response: "yes" }, { token, matchId: a.matches[0].id, response: "sure" }]) {
      expect(await send(body)).toMatchObject({ status: 400, body: { error: expect.any(String) } });
    }
  });
});
