import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "./db";
import type { DB } from "@/db";
import { availabilityRequest, delivery, match, membership, person, responseToken, team } from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import { startAutoAsksAction, stopAutoAsksAction } from "@/app/actions";
import { GET as openUnsubscribe, POST as postUnsubscribe } from "@/app/api/unsubscribe/[token]/route";
import { askPlan, issueToken, recordResponse, resolveToken, runScheduled, sendAsks, sendReminders, startAutoAsks, stopAutoAsks } from "@/lib/availability";
import { previewBroadcast } from "@/lib/broadcast";
import { channelsFor, optedOutOf } from "@/lib/messaging/channels";
import { emailPreference, setEmailStopped } from "@/lib/messaging/email-opt-out";
import { notifyPerson } from "@/lib/messaging/notify";
import { importRoster, saveMember } from "@/lib/people";
import { rosterFlags } from "@/lib/roster";
import { hashToken } from "@/lib/tokens";

// Who hears from a team, and who decides: a captain approves automatic
// requests first, replies reach a person, and players can stop email.

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const auth = vi.hoisted(() => ({ id: "11111111-1111-4111-8111-111111111111", email: "captain@example.com" }));
let db: DB;
let a: Awaited<ReturnType<typeof seedNct>>;
vi.mock("@/db", () => ({ getDb: async () => db }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "cookie" }) }) }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseForRequest: async () => ({
    auth: { getClaims: async () => ({ data: { claims: { sub: auth.id, email: auth.email } } }) },
  }),
}));

const fetchMock = vi.fn<typeof fetch>();
type Payload = { to: string; text: string; html?: string; reply_to?: string[]; headers?: Record<string, string> };
const emails = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)) as Payload);
const stopToken = (e: Payload) => e.text.match(/\/unsubscribe\/([\w-]{22})/)![1];

/** Production with email connected and texting off, as in the pilot. */
beforeEach(async () => {
  db = (await createTestDb()) as DB;
  a = await seedNct(db);
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("APP_URL", "https://linecall.example");
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("EMAIL_FROM", "Line Call Club <club@example.com>");
  vi.stubEnv("TWILIO_ACCOUNT_SID", "");
  vi.stubEnv("TWILIO_AUTH_TOKEN", "");
  vi.stubEnv("TRUSTED_LOGIN_EMAILS", auth.email);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "test");
  vi.stubEnv("AUTH_PROVIDER", undefined);
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ id: crypto.randomUUID() }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const form = (values: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(values)) fd.set(k, v);
  return fd;
};
const teamRow = async (id = a.team.id) => (await db.select().from(team).where(eq(team.id, id)))[0];
const personRow = async (id: string) => (await db.select().from(person).where(eq(person.id, id)))[0];
const hello = { kind: "ask" as const, sms: "hi", subject: "Hi", email: "Hi\n" };

describe("automatic requests", () => {
  // 9 days out at 7:30 PM local: in the ask window and the send window.
  const asking = () => new Date(a.matches[0].startsAt.getTime() - 9 * DAY);

  it("sends players nothing until a captain approves, and still alerts captains", async () => {
    expect((await teamRow()).autoAsksSince).toBeNull();
    expect(await runScheduled(db, asking())).toMatchObject({ askMessages: 0, reminders: 0 });
    // Asking by hand doesn't start reminders either.
    await sendAsks(db, a.team.id, { now: asking() });
    const sent = emails().length;
    expect(await runScheduled(db, new Date(asking().getTime() + 5 * DAY))).toMatchObject({ askMessages: 0, reminders: 0 });
    expect(emails()).toHaveLength(sent);

    const r = await runScheduled(db, new Date(a.matches[0].startsAt.getTime() - 58 * HOUR));
    expect(r).toMatchObject({ askMessages: 0, reminders: 0, captainAlerts: 1 });
  });

  it("sends exactly the reviewed requests when turned on, then keeps going on its own", async () => {
    const now = asking();
    const plan = await askPlan(db, a.team.id, { now });
    const r = await startAutoAsks(db, a.team.id, { review: plan.review!, now });
    expect(emails().map((e) => e.to)).toHaveLength(plan.ask.length);
    expect(r.outcomes).toHaveLength(plan.ask.length);
    expect((await teamRow()).autoAsksSince).toEqual(now);

    expect((await runScheduled(db, now)).askMessages).toBe(0);
    expect((await runScheduled(db, new Date(now.getTime() + 3 * DAY))).reminders).toBe(plan.ask.length);
  });

  it("stays off and sends nothing when the list changed since the review", async () => {
    const now = asking();
    const plan = await askPlan(db, a.team.id, { now });
    await recordResponse(db, { matchId: a.matches[0].id, personId: a.players[0].id, response: "yes", source: "web" });
    expect((await startAutoAsks(db, a.team.id, { review: plan.review!, now })).stale).toBe(true);
    // Someone to ask turned up after a review that showed nobody.
    expect((await startAutoAsks(db, a.team.id, { review: "", now })).stale).toBe(true);
    expect((await teamRow()).autoAsksSince).toBeNull();
    expect(emails()).toHaveLength(0);
  });

  it("can be turned on before anyone is due a request, and off again", async () => {
    const early = new Date(a.matches[0].startsAt.getTime() - 60 * DAY);
    expect((await askPlan(db, a.team.id, { now: early })).review).toBeUndefined();
    expect((await startAutoAsks(db, a.team.id, { review: "", now: early })).stale).toBe(false);
    expect((await teamRow()).autoAsksSince).toEqual(early);
    await stopAutoAsks(db, a.team.id);
    expect((await runScheduled(db, asking())).askMessages).toBe(0);
  });

  it("lets only the team's own captain turn them on or off", async () => {
    const b = await seedNct(db, { captainEmail: "other@example.com", captainPhone: "+18605550199" });
    await db.update(person).set({ authUserId: auth.id }).where(eq(person.id, a.captain.id));
    await db.update(match).set({ startsAt: new Date(Date.now() + 300 * DAY) });

    await expect(startAutoAsksAction(undefined, form({ teamId: b.team.id, review: "" }))).rejects.toThrow();
    expect((await teamRow(b.team.id)).autoAsksSince).toBeNull();
    expect(await startAutoAsksAction(undefined, form({ teamId: a.team.id, review: "" }))).toEqual({ message: "Turned on" });
    expect((await teamRow()).autoAsksSince).not.toBeNull();

    await db.update(team).set({ autoAsksSince: new Date() });
    await expect(stopAutoAsksAction(undefined, form({ teamId: b.team.id }))).rejects.toThrow();
    expect((await teamRow(b.team.id)).autoAsksSince).not.toBeNull();
    await stopAutoAsksAction(undefined, form({ teamId: a.team.id }));
    expect((await teamRow()).autoAsksSince).toBeNull();
  });
});

describe("replies", () => {
  const setRole = (personId: string, fields: Partial<typeof membership.$inferInsert>) =>
    db.update(membership).set(fields).where(and(eq(membership.personId, personId), eq(membership.teamId, a.team.id)));

  it("go to the team's active captains, never to the recipient or another team", async () => {
    await seedNct(db, { captainEmail: "other@example.com", captainPhone: "+18605550199" });
    const [player, second, inactive] = a.players;
    await setRole(second.id, { role: "captain" });
    await setRole(inactive.id, { role: "captain", active: false });
    await notifyPerson(db, await personRow(player.id), { ...hello, teamId: a.team.id, html: "<p>Hi</p>" });
    const [e] = emails();
    expect(e.reply_to!.sort()).toEqual([a.captain.email, second.email].sort());
    for (const body of [e.text, e.html]) expect(body).toMatch(new RegExp(`Replies go to .*${a.captain.name}`));

    await notifyPerson(db, await personRow(second.id), { ...hello, teamId: a.team.id });
    expect(emails()[1].reply_to).toEqual([a.captain.email]);
  });

  it("fall back to co-captains, and promise nothing when nobody could answer", async () => {
    const [player, co] = a.players;
    await db.update(person).set({ email: null }).where(eq(person.id, a.captain.id));
    await notifyPerson(db, await personRow(player.id), { ...hello, teamId: a.team.id });
    expect(emails()[0].reply_to).toBeUndefined();
    expect(emails()[0].text).not.toContain("Replies go to");
    await setRole(co.id, { role: "co-captain" });
    await notifyPerson(db, await personRow(player.id), { ...hello, teamId: a.team.id });
    expect(emails()[1].reply_to).toEqual([co.email]);
  });
});

describe("stopping email", () => {
  const url = (token: string) => `https://linecall.example/api/unsubscribe/${token}`;
  const ctx = (token: string) => ({ params: Promise.resolve({ token }) });
  const post = (token: string, body?: Record<string, string>) =>
    postUnsubscribe(new Request(url(token), { method: "POST", body: body && new URLSearchParams(body) }), ctx(token));
  /** Email one player and return the token from it. */
  async function linkFor(personId: string) {
    await notifyPerson(db, await personRow(personId), { ...hello, teamId: a.team.id });
    return stopToken(emails().at(-1)!);
  }

  it("works from the mail app's own button, and only stores a hash of the link", async () => {
    const p = a.players[0];
    const token = await linkFor(p.id);
    expect(emails()[0].headers).toEqual({ "List-Unsubscribe": `<${url(token)}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
    const [logged] = await db.select().from(delivery).where(eq(delivery.personId, p.id));
    expect(logged.unsubscribeHash).toBe(hashToken(token));
    expect(JSON.stringify(logged)).not.toContain(token);

    const res = await post(token, { "List-Unsubscribe": "One-Click" });
    expect([res.status, res.headers.get("location")]).toEqual([200, null]);
    expect(channelsFor(await personRow(p.id))).toEqual([]);
    expect(optedOutOf(await personRow(p.id))).toBe("email");
    // Everyone else still gets email.
    expect(channelsFor(await personRow(a.players[1].id))).toEqual(["email"]);
  });

  it("changes nothing when the link is only opened, and can be undone from the page", async () => {
    const p = a.players[0];
    const token = await linkFor(p.id);
    const opened = await openUnsubscribe(new Request(url(token)), ctx(token));
    expect([opened.status, opened.headers.get("location")]).toEqual([303, `/unsubscribe/${token}`]);
    expect(await emailPreference(db, token)).toEqual({ address: p.email, stopped: false });

    const stopped = await post(token, { choice: "stop" });
    expect([stopped.status, stopped.headers.get("location")]).toEqual([303, `/unsubscribe/${token}`]);
    const first = (await personRow(p.id)).emailOptOutAt;
    await post(token, { choice: "stop" });
    expect((await personRow(p.id)).emailOptOutAt).toEqual(first);
    expect(await emailPreference(db, token)).toMatchObject({ stopped: true });

    await post(token, { choice: "start" });
    expect(await emailPreference(db, token)).toMatchObject({ stopped: false });
    expect(channelsFor(await personRow(p.id))).toEqual(["email"]);
  });

  it("keeps the link apart from answer links", async () => {
    const p = a.players[0];
    const token = await linkFor(p.id);
    const answer = await issueToken(db, { kind: "availability", personId: p.id, teamId: a.team.id, expiresAt: new Date("2100-01-01") });
    expect(await resolveToken(db, token)).toBeNull();
    for (const other of [answer, answer.split(".")[0], "x".repeat(22), ""]) {
      expect(await emailPreference(db, other)).toBeNull();
      expect((await post(other)).status).toBe(404);
    }
    expect((await personRow(p.id)).optedOutEmail).toBeNull();
  });

  it("is honored by requests, reminders and messages, and says why to the captain", async () => {
    const p = a.players[0];
    const now = new Date(a.matches[0].startsAt.getTime() - 9 * DAY);
    await sendAsks(db, a.team.id, { now, matchIds: [a.matches[0].id] });
    await setEmailStopped(db, stopToken(emails().find((e) => e.to === p.email)!), true);
    fetchMock.mockClear();

    const tokens = async () => (await db.select().from(responseToken).where(eq(responseToken.personId, p.id))).length;
    const before = await tokens();
    await sendReminders(db, a.team.id, new Date(now.getTime() + 4 * DAY));
    await sendAsks(db, a.team.id, { now, matchIds: [a.matches[1].id] });
    expect(emails().length).toBeGreaterThan(0);
    expect(emails().map((e) => e.to)).not.toContain(p.email);
    // The scheduler runs every 15 minutes, so skipping them leaves no trace.
    expect(await tokens()).toBe(before);
    expect(await db.select().from(availabilityRequest).where(and(eq(availabilityRequest.personId, p.id), eq(availabilityRequest.matchId, a.matches[1].id)))).toEqual([]);

    const plan = await askPlan(db, a.team.id, { matchIds: [a.matches[1].id], now });
    expect(plan.unreachable).toEqual([p.name]);
    const preview = await previewBroadcast(db, a.team.id, { kind: "announcement", channels: ["sms", "email"], matchId: null });
    expect(preview.excluded).toEqual([{ name: p.name, reason: "opted out of email" }]);
    const flags = rosterFlags({ level: 3 }, await personRow(p.id), { ustaExpires: null, onTennisLink: true }, { today: "2027-01-01", seasonEnd: null, played: 0, required: 0, upcoming: 0 });
    expect(flags).toEqual([{ text: "Opted out of email", tone: "red" }]);
  });

  it("belongs to the address: another one works, and nobody can bring the old one back", async () => {
    const [p, other] = a.players;
    await setEmailStopped(db, await linkFor(p.id), true);
    const fields = { role: "player", prefers: "either", ustaExpires: null, onTennisLink: true, active: true, statusNote: null } as const;
    const setEmail = async (id: string, email: string) => {
      const q = await personRow(id);
      await saveMember(db, a.team.id, id, {
        ntrp: q.ntrp, ratingType: q.ratingType, utr: null, hand: null, courtSide: null, contact: { phone: q.phone, email, channel: "email" },
      }, fields);
      return channelsFor(await personRow(id));
    };
    expect(await setEmail(p.id, "new.address@example.com")).toEqual(["email"]);
    expect(await setEmail(p.id, p.email!)).toEqual([]);
    expect(await setEmail(p.id, "new.address@example.com")).toEqual(["email"]);

    // Not through another profile, or a new one, either.
    expect(await setEmail(other.id, p.email!)).toEqual([]);
    await db.update(person).set({ email: null }).where(eq(person.id, other.id));
    await importRoster(db, a.team.id, [{ name: "Pat Again", phone: null, email: p.email!, ntrp: 3, ratingType: "C" }]);
    const [again] = await db.select().from(person).where(eq(person.name, "Pat Again"));
    expect(channelsFor(again)).toEqual([]);
  });

  it("covers everyone who shares the address, on every team", async () => {
    const [p, partner] = a.players;
    await db.update(person).set({ email: p.email!.toUpperCase() }).where(eq(person.id, partner.id));
    await setEmailStopped(db, await linkFor(p.id), true);
    expect(channelsFor(await personRow(partner.id))).toEqual([]);
  });
});
