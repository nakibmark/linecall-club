import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { createTestDb } from "./db";
import { emailsIn, resendReply } from "./resend";
import type { DB } from "@/db";
import { availabilityRequest, broadcastRecipient, delivery, lineupNotice, membership, person, team } from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import { recordResponse, remindNow, resolveToken, sendAsks, sendReminders } from "@/lib/availability";
import { pingNonResponders, saveBroadcast } from "@/lib/broadcast";
import { loadMatchContext, publishLineup, retryLineupNotices } from "@/lib/lineup-service";
import { suggestLineup } from "@/lib/lineup";
import { claimable } from "@/lib/messaging/claim";
import { notifyAll, type Notice } from "@/lib/messaging/notify";
import { sendEmailBatch } from "@/lib/messaging/providers";
import { SCHEDULE_NOTICE_QUIET_MS, sendDueScheduleNotices, updateEvent } from "@/lib/schedule";
import { ymd } from "@/lib/time";
import { hashToken } from "@/lib/tokens";

// A team's emails go to Resend in one request (ADR 0013). Nobody may get one
// twice, and what became of each has to stay known person by person.

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const PLAYERS = 14;
let db: DB;
let a: Awaited<ReturnType<typeof seedNct>>;

const fetchMock = vi.fn<typeof fetch>();
const isText = (url: unknown) => new URL(String(url)).hostname === "api.twilio.com";
const emailCalls = () => fetchMock.mock.calls.filter(([url]) => !isText(url));
const emails = () => emailCalls().flatMap(([, init]) => emailsIn(init));
const texts = () => fetchMock.mock.calls.filter(([url]) => isText(url)).map(([, init]) => String((init?.body as URLSearchParams).get("To")));
const limited = (headers: Record<string, string> = { "retry-after": "0" }, name = "rate_limit_exceeded") =>
  Response.json({ name, message: "Too many requests" }, { status: 429, headers });

const asking = () => new Date(a.matches[0].startsAt.getTime() - 9 * DAY);
const after = (ms: number) => new Date(asking().getTime() + ms);
const ask = () => sendAsks(db, a.team.id, { matchIds: [a.matches[0].id], now: asking() });
const claims = () => db.select().from(availabilityRequest);
const log = () => db.select().from(delivery);
/** Everyone on the team: 13 players and the captain. */
const roster = () => [...a.players, a.captain];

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
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url, init) => resendReply(url, init));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function everyoneIn() {
  const m = a.matches[0];
  for (const p of a.players) await recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "web" });
  const ctx = (await loadMatchContext(db, m.id))!;
  return suggestLineup({ format: ctx.format, teamLevel: 3, matchDate: ymd(m.startsAt, ctx.team.timezone), candidates: ctx.candidates });
}
const announce = () =>
  saveBroadcast(db, a.team.id, { kind: "announcement", title: "News", body: "Hello", channels: ["sms", "email"] }, { intent: "send", now: asking() });

describe("one request for the whole team", () => {
  it("gives every player their own links, reply-to and unsubscribe headers", async () => {
    await db.update(membership).set({ role: "captain" }).where(and(eq(membership.teamId, a.team.id), eq(membership.personId, a.players[1].id)));
    expect(await ask()).toEqual({ asked: PLAYERS, messages: PLAYERS });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.resend.com/emails/batch");
    expect(init?.headers).toMatchObject({ "x-batch-validation": "permissive", "Idempotency-Key": expect.stringMatching(/^[\w-]{36}$/) });

    const rows = await log();
    expect(rows).toHaveLength(PLAYERS);
    expect(new Set(rows.map((r) => r.providerId)).size).toBe(PLAYERS);
    const sent = emails();
    expect(sent.map((e) => e.to).sort()).toEqual(roster().map((p) => p.email).sort());
    for (const e of sent) {
      const p = roster().find((x) => x.email === e.to)!;
      const row = rows.find((r) => r.personId === p.id)!;
      expect((await resolveToken(db, e.text.match(/\/r\/([\w.-]+)\?/)![1], asking()))?.personId).toBe(p.id);
      const stop = e.text.match(/\/unsubscribe\/([\w-]{22})/)![1];
      expect(row.unsubscribeHash).toBe(hashToken(stop));
      expect(e.headers).toEqual({
        "List-Unsubscribe": `<https://linecall.example/api/unsubscribe/${stop}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      });
      expect(e.reply_to!.sort()).toEqual([a.captain.email, a.players[1].email].filter((x) => x !== e.to).sort());
      expect(row).toMatchObject({ to: e.to, status: "sent", provider: "resend", kind: "ask" });
      expect(row.body).toContain("/r/[private]");
      expect(row.body).toContain("/unsubscribe/[private]");
      expect(JSON.stringify(row)).not.toContain(stop);
    }
  });

  it("is used by every way a captain or the scheduler messages the team", async () => {
    const m = a.matches[0];
    const requests = async (send: () => Promise<unknown>) => {
      fetchMock.mockClear();
      await send();
      return [emailCalls().length, new Set(emails().map((e) => e.to)).size, emails().length];
    };
    const once = [1, PLAYERS, PLAYERS];
    expect(await requests(ask)).toEqual(once);
    expect(await requests(() => sendReminders(db, a.team.id, after(4 * DAY)))).toEqual(once);
    expect(await requests(() => remindNow(db, a.team.id, m.id, { now: after(5 * DAY) }))).toEqual(once);
    let sent!: Awaited<ReturnType<typeof announce>>;
    expect(await requests(async () => { sent = await announce(); })).toEqual(once);
    expect(await requests(() => pingNonResponders(db, a.team.id, sent.broadcast.id, { now: after(HOUR) }))).toEqual(once);
    const slots = await everyoneIn();
    expect(await requests(() => publishLineup(db, m.id, slots, asking()))).toEqual(once);
    const { kind, stage, title, opponent, homeAway, venue, notes, priceCents, priceNote, capacity, leader, endsAt } = m;
    const event = { kind, stage, title, opponent, homeAway, venue, notes, priceCents, priceNote, capacity, leader, endsAt, status: "scheduled" as const };
    expect(
      await requests(async () => {
        await updateEvent(db, a.team.id, m.id, { ...event, startsAt: new Date(m.startsAt.getTime() - HOUR) }, { now: asking() });
        await sendDueScheduleNotices(db, new Date(asking().getTime() + SCHEDULE_NOTICE_QUIET_MS));
      }),
    ).toEqual(once);
  });

  it("splits more than 100 emails", async () => {
    const people = await db.select().from(person).where(inArray(person.id, a.players.map((p) => p.id)));
    const notices: Notice[] = Array.from({ length: 230 }, (_, i) => ({
      person: people[i % people.length], msg: { kind: "other", sms: "hi", subject: `No. ${i}`, email: "Hi" },
    }));
    const results = await notifyAll(db, a.team.id, notices);
    expect(emailCalls().map(([, init]) => emailsIn(init).length)).toEqual([100, 100, 30]);
    expect(results.every((r) => r?.status === "sent")).toBe(true);
    expect((await log()).map((r) => r.subject)).toEqual(notices.map((n) => n.msg.subject));
  });
});

describe("a batch where Resend refuses some emails", () => {
  it("fails only those, and asks only them again", async () => {
    const [bad, other] = a.players;
    const refuse = (e: { to: string }) => (e.to === bad.email || e.to === other.email) && "Invalid `to` field";
    fetchMock.mockImplementation(async (url, init) => resendReply(url, init, refuse));
    expect(await ask()).toEqual({ asked: PLAYERS - 2, messages: PLAYERS - 2 });
    const failed = (await log()).filter((r) => r.status === "failed");
    expect(failed.map((r) => r.personId).sort()).toEqual([bad.id, other.id].sort());
    expect(failed[0]).toMatchObject({ error: "Invalid `to` field", providerId: null });
    expect((await claims()).map((c) => c.personId)).not.toContain(bad.id);
    expect(await claims()).toHaveLength(PLAYERS - 2);

    fetchMock.mockClear();
    fetchMock.mockImplementation(async (url, init) => resendReply(url, init));
    expect(await ask()).toEqual({ asked: 2, messages: 2 });
    expect(emails().map((e) => e.to).sort()).toEqual([bad.email, other.email].sort());
  });

  it("matches receipts to people whether or not a refused email keeps its place", async () => {
    const three = ["a", "b", "c"].map((n) => ({ to: `${n}@example.com`, subject: "s", text: "t" }));
    const errors = [{ index: 1, message: "Bad" }];
    const refused = { status: "failed", error: "Bad" };
    for (const data of [[{ id: "1" }, { id: "3" }], [{ id: "1" }, null, { id: "3" }], [{ id: "1" }, {}, { id: "3" }]]) {
      fetchMock.mockResolvedValueOnce(Response.json({ data, errors }));
      expect(await sendEmailBatch(three)).toMatchObject([{ status: "sent", providerId: "1" }, refused, { status: "sent", providerId: "3" }]);
    }
  });

  it("calls nobody sent when the receipts can't be matched to people", async () => {
    const two = ["a", "b"].map((n) => ({ to: `${n}@example.com`, subject: "s", text: "t" }));
    const statuses = async (body: unknown) => {
      fetchMock.mockResolvedValueOnce(Response.json(body));
      return (await sendEmailBatch(two)).map((r) => r.status);
    };
    expect(await statuses({ data: [{ id: "1" }] })).toEqual(["unknown", "unknown"]);
    expect(await statuses({ id: "1" })).toEqual(["unknown", "unknown"]);
    expect(await statuses({ data: [{ id: "1" }, {}] })).toEqual(["sent", "unknown"]);
    // Refusing an email that wasn't there.
    expect(await statuses({ data: [{ id: "1" }], errors: [{ index: 2, message: "Bad" }] })).toEqual(["unknown", "unknown"]);
    // Refused and accepted at once.
    expect(await statuses({ data: [{ id: "1" }, { id: "2" }], errors: [{ index: 1, message: "Bad" }] })).toEqual(["sent", "unknown"]);
    // Unmatchable count alongside errors still leaves everyone unconfirmed.
    expect(await statuses({ data: [{ id: "1" }, { id: "2" }, { id: "3" }], errors: [{ index: 1, message: "Bad" }] })).toEqual(["unknown", "unknown"]);
    expect(await statuses({ data: [], errors: [{ index: 1, message: "Bad" }] })).toEqual(["unknown", "unknown"]);
    // Explicit null errors field on a clean batch.
    expect(await statuses({ data: [{ id: "1" }, { id: "2" }], errors: null })).toEqual(["sent", "sent"]);
    // Empty batch makes no request.
    fetchMock.mockClear();
    expect(await sendEmailBatch([])).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("rate limits", () => {
  it("repeats the same request, under the same key, until it is accepted", async () => {
    fetchMock.mockResolvedValueOnce(limited()).mockResolvedValueOnce(limited());
    expect(await ask()).toEqual({ asked: PLAYERS, messages: PLAYERS });
    const requests = fetchMock.mock.calls.map(([, init]) => [init?.body, new Headers(init?.headers).get("Idempotency-Key")]);
    expect(requests).toHaveLength(3);
    expect(new Set(requests.map((r) => JSON.stringify(r))).size).toBe(1);
    expect((await log()).map((r) => r.status)).toEqual(Array(PLAYERS).fill("sent"));

    // Another send is another key.
    await sendReminders(db, a.team.id, after(4 * DAY));
    expect(new Headers(fetchMock.mock.lastCall![1]?.headers).get("Idempotency-Key")).not.toBe(requests[0][1]);
  });

  it("gives up after three repeats, and the next run may ask again", async () => {
    fetchMock.mockImplementation(async () => limited());
    expect(await ask()).toEqual({ asked: 0, messages: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect((await log()).map((r) => [r.status, r.error])).toEqual(Array(PLAYERS).fill(["failed", "HTTP 429 rate_limit_exceeded"]));
    expect(await claims()).toHaveLength(0);

    fetchMock.mockImplementation(async (url, init) => resendReply(url, init));
    expect(await ask()).toEqual({ asked: PLAYERS, messages: PLAYERS });
  });

  it("waits as long as Resend says", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const one = [{ to: "a@example.com", subject: "s", text: "t" }];
    for (const [headers, ms] of [
      [{ "retry-after": "2", "ratelimit-reset": "1" }, 2000],
      [{ "ratelimit-reset": "3" }, 3000],
      [{ "retry-after": "", "ratelimit-reset": "3" }, 3000],
      [{ "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT", "ratelimit-reset": "2" }, 2000],
      [{ "retry-after": "   " }, 1000],
      [{}, 1000],
    ] as [Record<string, string>, number][]) {
      fetchMock.mockClear();
      fetchMock.mockResolvedValueOnce(limited(headers));
      const sending = sendEmailBatch(one);
      await vi.advanceTimersByTimeAsync(ms - 1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(await sending).toMatchObject([{ status: "sent" }]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    }
  });

  it("doesn't wait out a used-up quota or a long block", async () => {
    const one = [{ to: "a@example.com", subject: "s", text: "t" }];
    for (const reply of [limited({ "retry-after": "1" }, "daily_quota_exceeded"), limited({ "retry-after": "3600" })]) {
      fetchMock.mockClear();
      fetchMock.mockResolvedValueOnce(reply);
      expect(await sendEmailBatch(one)).toMatchObject([{ status: "failed" }]);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });
});

describe("a batch with no clear answer", () => {
  const uncertain: [string, () => Promise<Response>][] = [
    ["a timeout", async () => { throw new DOMException("The operation timed out", "TimeoutError"); }],
    ["a server error", async () => Response.json({ name: "application_error" }, { status: 500 })],
    ["a request Resend already has", async () => Response.json({ name: "concurrent_idempotent_requests" }, { status: 409 })],
  ];

  it.each(uncertain)("marks everyone unconfirmed after %s, and never sends again", async (_, reply) => {
    fetchMock.mockImplementation(reply);
    await ask();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    expect((await log()).map((r) => r.status)).toEqual(Array(PLAYERS).fill("unknown"));
    expect(await claims()).toHaveLength(PLAYERS);

    fetchMock.mockImplementation(async (url, init) => resendReply(url, init));
    expect(await ask()).toEqual({ asked: 0, messages: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the claims of lineup notices, broadcasts and nudges too", async () => {
    const sent = await announce();
    const slots = await everyoneIn();
    fetchMock.mockClear();
    fetchMock.mockImplementation(uncertain[0][1]);

    const ping = () => pingNonResponders(db, a.team.id, sent.broadcast.id, { expectedPings: new Map(recipients.map((r) => [r.id, 0])) });
    const recipients = await db.select().from(broadcastRecipient);
    expect(new Set((await ping()).outcomes)).toEqual(new Set(["unknown"]));
    expect(await ping()).toEqual({ pinged: 0, outcomes: [] });

    const res = await publishLineup(db, a.matches[0].id, slots, asking());
    if (!res.ok) throw new Error("publish failed");
    expect((await db.select().from(lineupNotice)).map((n) => n.status)).toEqual(Array(PLAYERS).fill("unknown"));
    expect(await retryLineupNotices(db, a.team.id, a.matches[0].id, res.version, asking())).toEqual({ notified: 0, outcomes: [] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("leaves everyone unconfirmed when a repeat after a 429 times out", async () => {
    fetchMock.mockResolvedValueOnce(limited()).mockRejectedValueOnce(new Error("socket hang up"));
    await ask();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(new Set((await log()).map((r) => r.status))).toEqual(new Set(["unknown"]));
    expect(await claims()).toHaveLength(PLAYERS);
  });
});

describe("overlapping runs", () => {
  /** Both runs are under way before either hears back. */
  beforeEach(() => {
    fetchMock.mockImplementation(async (url, init) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return resendReply(url, init);
    });
  });

  it("email each player once", async () => {
    const m = a.matches[0];
    const twice = async (send: () => Promise<unknown>) => {
      fetchMock.mockClear();
      await Promise.all([send(), send()]);
      return emails().map((e) => e.to).sort();
    };
    const everyone = roster().map((p) => p.email).sort();
    expect(await twice(ask)).toEqual(everyone);
    expect(await twice(() => sendReminders(db, a.team.id, after(4 * DAY)))).toEqual(everyone);
    expect((await claims()).every((c) => c.remindersSent === 1)).toBe(true);
    expect(await twice(() => remindNow(db, a.team.id, m.id, { now: after(5 * DAY) }))).toEqual(everyone);

    const sent = await announce();
    const recipients = await db.select().from(broadcastRecipient);
    const expectedPings = new Map(recipients.map((r) => [r.id, r.pings]));
    expect(await twice(() => pingNonResponders(db, a.team.id, sent.broadcast.id, { expectedPings }))).toEqual(everyone);

    const slots = await everyoneIn();
    fetchMock.mockImplementationOnce(async () => Response.json({ name: "validation_error" }, { status: 422 }));
    const res = await publishLineup(db, m.id, slots, asking());
    if (!res.ok) throw new Error("publish failed");
    expect(res.outcomes).toEqual(Array(PLAYERS).fill("failed"));
    expect(await twice(() => retryLineupNotices(db, a.team.id, m.id, res.version, asking()))).toEqual(everyone);
  });

  it("claimable matches nothing when given no defined conditions", async () => {
    await ask();
    expect(await claims()).toHaveLength(PLAYERS);
    for (const states of [[], [undefined]]) {
      const updated = await db
        .update(availabilityRequest)
        .set({ remindersSent: 99 })
        .where(claimable(db, availabilityRequest, states))
        .returning({ id: availabilityRequest.id });
      expect(updated).toEqual([]);
    }
    expect((await claims()).every((c) => c.remindersSent === 0)).toBe(true);
  });
});

describe("texts and emails together", () => {
  beforeEach(async () => {
    vi.stubEnv("TWILIO_ACCOUNT_SID", "AC_test");
    vi.stubEnv("TWILIO_AUTH_TOKEN", "secret");
    vi.stubEnv("TWILIO_FROM", "+18605550000");
  });

  it("texts people one by one, emails the rest together, and falls back both ways", async () => {
    const [refusedText, unsureText, noTexts, refusedEmail, ...others] = a.players;
    const byEmail = [refusedEmail, a.captain, ...others.slice(0, 5)];
    const byText = others.slice(5);
    await db.update(person).set({ channel: "email" }).where(inArray(person.id, byEmail.map((p) => p.id)));
    await db.update(person).set({ smsOptOut: true }).where(eq(person.id, noTexts.id));
    fetchMock.mockImplementation(async (url, init) => {
      if (!isText(url)) return resendReply(url, init, (e) => e.to === refusedEmail.email && "Invalid `to` field");
      const to = (init?.body as URLSearchParams).get("To");
      if (to === refusedText.phone) return Response.json({}, { status: 400 });
      if (to === unsureText.phone) return Response.json({}, { status: 503 });
      return Response.json({ sid: crypto.randomUUID() });
    });

    expect(await ask()).toEqual({ asked: PLAYERS, messages: PLAYERS });
    expect(emailCalls()).toHaveLength(1);
    expect(emails().map((e) => e.to).sort()).toEqual([refusedText, noTexts, ...byEmail].map((p) => p.email).sort());
    expect(texts().sort()).toEqual([refusedText, unsureText, refusedEmail, ...byText].map((p) => p.phone).sort());

    const tried = async (id: string) => (await log()).filter((r) => r.personId === id).map((r) => `${r.channel} ${r.status}`).sort();
    expect(await tried(refusedText.id)).toEqual(["email sent", "sms failed"]);
    expect(await tried(unsureText.id)).toEqual(["sms unknown"]);
    expect(await tried(noTexts.id)).toEqual(["email sent"]);
    expect(await tried(refusedEmail.id)).toEqual(["email failed", "sms sent"]);
    expect(await tried(byText[0].id)).toEqual(["sms sent"]);
  });

  it("sends a broadcast on every chosen channel each person has, without falling back", async () => {
    const [noEmail, refusedText] = a.players;
    await db.update(person).set({ email: null }).where(eq(person.id, noEmail.id));
    fetchMock.mockImplementation(async (url, init) => {
      if (!isText(url)) return resendReply(url, init);
      const refused = (init?.body as URLSearchParams).get("To") === refusedText.phone;
      return Response.json({ sid: "SM1" }, { status: refused ? 400 : 200 });
    });
    const r = await announce();
    expect([r.sent, texts().length, emailCalls().length, emails().length]).toEqual([PLAYERS, PLAYERS, 1, PLAYERS - 1]);
    expect(r.outcomes).toHaveLength(2 * PLAYERS - 1);
    const reached = new Map((await db.select().from(broadcastRecipient)).map((x) => [x.personId, x.channels]));
    expect(reached.get(noEmail.id)).toEqual(["sms"]);
    expect(reached.get(refusedText.id)).toEqual(["email"]);
    expect(reached.get(a.players[2].id)).toEqual(["sms", "email"]);
  });
});

describe("demos", () => {
  it("leaves a made-up person on a real team out of the request", async () => {
    const [madeUp] = a.players;
    await db.update(person).set({ demo: true, channel: "email" }).where(eq(person.id, madeUp.id));
    expect(await ask()).toEqual({ asked: PLAYERS, messages: PLAYERS });
    expect(emails()).toHaveLength(PLAYERS - 1);
    expect(emails().map((e) => e.to)).not.toContain(madeUp.email);
    const [row] = await db.select().from(delivery).where(eq(delivery.personId, madeUp.id));
    expect(row).toMatchObject({ channel: "email", status: "outbox", provider: "demo" });
  });

  it("never contacts a provider for a demo team", async () => {
    await db.update(team).set({ demo: true }).where(eq(team.id, a.team.id));
    await ask();
    await sendReminders(db, a.team.id, after(4 * DAY));
    await announce();
    await publishLineup(db, a.matches[0].id, await everyoneIn(), asking());
    expect(fetchMock).not.toHaveBeenCalled();
    const rows = await log();
    expect(rows).toHaveLength(5 * PLAYERS);
    expect(new Set(rows.map((r) => `${r.status} ${r.provider}`))).toEqual(new Set(["outbox demo"]));
  });
});
