import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "./db";
import type { DB } from "@/db";
import { delivery, lineupNotice, lineupSlot, membership, person } from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import { recordResponse } from "@/lib/availability";
import { loadMatchContext, publishLineup, retryLineupNotices } from "@/lib/lineup-service";
import { suggestLineup } from "@/lib/lineup";
import { channelsFor, deliveryMode } from "@/lib/messaging/channels";
import { notifyPerson } from "@/lib/messaging/notify";
import { sendEmail } from "@/lib/messaging/providers";
import { importRoster } from "@/lib/people";
import { rosterFlags } from "@/lib/roster";
import { ymd } from "@/lib/time";

let db: DB;
let seed: Awaited<ReturnType<typeof seedNct>>;
const fetchMock = vi.fn<typeof fetch>();
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const status = (code: number) => new Response(JSON.stringify({ message: "nope" }), { status: code });

/** Production with email connected and texting not yet set up. */
function emailOnlyProduction() {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("EMAIL_FROM", "Line Call Club <club@example.com>");
  vi.stubEnv("TWILIO_ACCOUNT_SID", "");
  vi.stubEnv("TWILIO_AUTH_TOKEN", "");
}

beforeEach(async () => {
  db = (await createTestDb()) as DB;
  seed = await seedNct(db);
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("channel choice", () => {
  const both = { phone: "+18605550101", email: "pat@example.com", smsOptOut: false, optedOutEmail: null, channel: "sms" as const };

  it("uses email when texting isn't connected, even for players who prefer texts", () => {
    emailOnlyProduction();
    expect(channelsFor(both)).toEqual(["email"]);
    expect(channelsFor({ ...both, email: null })).toEqual([]);
    expect(channelsFor({ ...both, email: "not-an-address" })).toEqual([]);
  });

  it("never simulates delivery in production without providers", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("RESEND_API_KEY", "");
    vi.stubEnv("TWILIO_ACCOUNT_SID", "");
    expect(deliveryMode()).toEqual({ simulated: false, sms: false, email: false });
    expect(channelsFor(both)).toEqual([]);
    // Demo teams stay simulated.
    expect(channelsFor({ ...both, demo: true })).toEqual(["sms", "email"]);
  });

  it("flags players nobody can reach", () => {
    emailOnlyProduction();
    const ctx = { today: "2027-01-01", seasonEnd: null, played: 0, required: 0, upcoming: 0 };
    const ms = { ustaExpires: null, onTennisLink: true };
    const t = { level: 3 };
    const p = { ntrp: 3, phone: "+18605550101", email: null, smsOptOut: false, optedOutEmail: null, demo: false };
    expect(rosterFlags(t, p, ms, ctx).map((f) => f.text)).toContain("Needs a valid email address");
    expect(rosterFlags(t, { ...p, email: "pat@example.com" }, ms, ctx).map((f) => f.text)).not.toContain("Needs a valid email address");
  });

  it("imports players with both fields as email while texting is off", async () => {
    emailOnlyProduction();
    await importRoster(db, seed.team.id, [
      { name: "Robin Fictional", phone: "+18605550188", email: "robin.fictional@example.com", ntrp: 3, ratingType: "C" },
    ]);
    const [p] = await db.select().from(person).where(eq(person.email, "robin.fictional@example.com"));
    expect(p.channel).toBe("email");
  });
});

describe("provider results", () => {
  beforeEach(emailOnlyProduction);

  it("treats only a receipt as sent", async () => {
    fetchMock.mockResolvedValueOnce(ok({ id: "email_1" }));
    expect(await sendEmail("a@example.com", "s", "t")).toMatchObject({ status: "sent", providerId: "email_1" });
    fetchMock.mockResolvedValueOnce(ok({}));
    expect((await sendEmail("a@example.com", "s", "t")).status).toBe("unknown");
  });

  it("separates rejections from outcomes it can't know", async () => {
    fetchMock.mockResolvedValueOnce(status(422));
    expect((await sendEmail("a@example.com", "s", "t")).status).toBe("failed");
    fetchMock.mockResolvedValueOnce(status(503));
    expect((await sendEmail("a@example.com", "s", "t")).status).toBe("unknown");
    fetchMock.mockRejectedValueOnce(new Error("socket hang up"));
    expect((await sendEmail("a@example.com", "s", "t")).status).toBe("unknown");
  });

  it("sends a text-preferring player's message by email and logs it", async () => {
    fetchMock.mockResolvedValue(ok({ id: "email_2" }));
    const [p] = await db.select().from(person).where(eq(person.id, seed.players[0].id));
    expect(p.channel).toBe("sms");
    const r = await notifyPerson(db, p, { kind: "ask", teamId: seed.team.id, sms: "hi", subject: "Hi", email: "Hi" });
    expect(r).toMatchObject({ channel: "email", status: "sent" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain("api.resend.com");
    const rows = await db.select().from(delivery).where(eq(delivery.personId, p.id));
    expect(rows.map((d) => [d.channel, d.status])).toEqual([["email", "sent"]]);
  });
});

describe("lineup notices", () => {
  async function published() {
    const m = seed.matches[0];
    for (const p of seed.players) await recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "web" });
    const ctx = (await loadMatchContext(db, m.id))!;
    const slots = suggestLineup({ format: ctx.format, teamLevel: 3, matchDate: ymd(m.startsAt, ctx.team.timezone), candidates: ctx.candidates });
    return { m, slots, ctx };
  }
  const now = new Date("2027-01-01T12:00:00Z");

  it("records a failed notice as failed, keeps the player un-notified, and retries it once", async () => {
    const { m, slots } = await published();
    emailOnlyProduction();
    const failing = seed.players.find((p) => Object.values(slots).includes(p.id))!;
    fetchMock.mockImplementation(async (_url, init) =>
      JSON.parse(String(init?.body)).to === failing.email ? status(422) : ok({ id: crypto.randomUUID() }),
    );
    const res = await publishLineup(db, m.id, slots, now);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.outcomes.filter((o) => o === "failed")).toHaveLength(1);
    expect(res.outcomes.every((o) => o === "sent" || o === "failed")).toBe(true);
    const slot = async () => (await db.select().from(lineupSlot).where(eq(lineupSlot.personId, failing.id)))[0];
    expect((await slot()).notifiedVersion).toBeNull();

    fetchMock.mockImplementation(async () => ok({ id: crypto.randomUUID() }));
    const calls = fetchMock.mock.calls.length;
    expect(await retryLineupNotices(db, seed.team.id, m.id, res.version, now)).toEqual({ notified: 1, outcomes: ["sent"] });
    expect(fetchMock.mock.calls.length - calls).toBe(1);
    expect((await slot()).notifiedVersion).toBe(res.version);
    // Nothing left to send: a second click sends nothing.
    expect(await retryLineupNotices(db, seed.team.id, m.id, res.version, now)).toEqual({ notified: 0, outcomes: [] });
  });

  it("never resends an unconfirmed notice", async () => {
    const { m, slots } = await published();
    emailOnlyProduction();
    fetchMock.mockResolvedValue(status(503));
    const res = await publishLineup(db, m.id, slots, now);
    if (!res.ok) throw new Error("publish failed");
    expect(new Set(res.outcomes)).toEqual(new Set(["unknown"]));
    const calls = fetchMock.mock.calls.length;
    expect(await retryLineupNotices(db, seed.team.id, m.id, res.version, now)).toEqual({ notified: 0, outcomes: [] });
    expect(fetchMock.mock.calls.length).toBe(calls);
  });

  it("marks players with no reachable address as failed, not sent", async () => {
    const { m, slots } = await published();
    emailOnlyProduction();
    fetchMock.mockResolvedValue(ok({ id: "x" }));
    const target = seed.players.find((p) => Object.values(slots).includes(p.id))!;
    await db.update(person).set({ email: null }).where(eq(person.id, target.id));
    const res = await publishLineup(db, m.id, slots, now);
    if (!res.ok) throw new Error("publish failed");
    const [n] = await db.select().from(lineupNotice).where(eq(lineupNotice.personId, target.id));
    expect(n.status).toBe("failed");
  });

  it("skips notices for players who left the team before the retry", async () => {
    const { m, slots } = await published();
    emailOnlyProduction();
    const leaving = seed.players.find((p) => Object.values(slots).includes(p.id))!;
    fetchMock.mockImplementation(async (_url, init) =>
      JSON.parse(String(init?.body)).to === leaving.email ? status(422) : ok({ id: crypto.randomUUID() }),
    );
    const res = await publishLineup(db, m.id, slots, now);
    if (!res.ok) throw new Error("publish failed");
    await db.update(membership).set({ active: false })
      .where(and(eq(membership.personId, leaving.id), eq(membership.teamId, seed.team.id)));
    const r = await retryLineupNotices(db, seed.team.id, m.id, res.version, now);
    expect(r?.outcomes).toEqual(["skipped"]);
  });

  it("refuses retries for another team's match and after the match starts", async () => {
    const { m, slots } = await published();
    const other = await seedNct(db, { captainEmail: "other@example.com", captainPhone: "+18605550199" });
    const res = await publishLineup(db, m.id, slots, now);
    if (!res.ok) throw new Error("publish failed");
    expect(await retryLineupNotices(db, other.team.id, m.id, res.version, now)).toBeNull();
    expect(await retryLineupNotices(db, seed.team.id, m.id, res.version, new Date(m.startsAt.getTime() + 1))).toBeNull();
  });

  it("lets only one of two simultaneous publishes through", async () => {
    const { m, slots, ctx } = await published();
    const other = ctx.candidates.find((c) => !Object.values(slots).includes(c.personId) && c.ntrp! <= 3 && c.onTennisLink && c.ustaExpires! > "2027-01-08")!;
    const [a, b] = await Promise.all([
      publishLineup(db, m.id, slots, now),
      publishLineup(db, m.id, { ...slots, "D3-2": other.personId }, now),
    ]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    const notices = await db.select().from(lineupNotice);
    expect(new Set(notices.map((n) => n.version))).toEqual(new Set([1]));
  });
});
