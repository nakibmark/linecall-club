import { beforeEach, describe, expect, it } from "vitest";
import { and, desc, eq } from "drizzle-orm";
import { afterWait, setClock } from "./captain-alerts";
import { createTestDb } from "./db";
import type { DB } from "@/db";
import { availability, availabilityEvent, delivery, lineup, lineupSlot, person, DEFAULT_TEAM_SETTINGS } from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import {
  handleInboundSms,
  recordResponse,
  reminderDue,
  resolveToken,
  runScheduled,
  sendAsks,
  sendReminders,
} from "@/lib/availability";
import { loadMatchContext, publishLineup, PUBLISHED_LINEUP_LOCKED, saveLineup } from "@/lib/lineup-service";
import { suggestLineup, type Slots } from "@/lib/lineup";

const clean = (s: Slots) => Object.fromEntries(Object.entries(s).filter(([, v]) => v));
import { ymd } from "@/lib/time";

let db: DB;
let seed: Awaited<ReturnType<typeof seedNct>>;
const HOUR = 3600_000;

beforeEach(async () => {
  db = (await createTestDb()) as DB;
  seed = await seedNct(db);
});

const lastSmsTo = async (phone: string) =>
  (await db.select().from(delivery).where(eq(delivery.to, phone)).orderBy(desc(delivery.createdAt)).limit(1))[0];

describe("reminderDue", () => {
  const s = DEFAULT_TEAM_SETTINGS;
  const starts = new Date("2027-01-08T00:30:00Z");
  const at = (h: number) => new Date(starts.getTime() - h * HOUR);
  it("first reminder 72h after ask, final in last 96h, max 2, never twice a day", () => {
    const sentAt = at(240); // asked 10 days out
    expect(reminderDue({ sentAt, remindersSent: 0, lastRemindedAt: null }, starts, s, at(200))).toBe(false);
    expect(reminderDue({ sentAt, remindersSent: 0, lastRemindedAt: null }, starts, s, at(168))).toBe(true);
    expect(reminderDue({ sentAt, remindersSent: 1, lastRemindedAt: at(168) }, starts, s, at(120))).toBe(false);
    expect(reminderDue({ sentAt, remindersSent: 1, lastRemindedAt: at(168) }, starts, s, at(96))).toBe(true);
    expect(reminderDue({ sentAt, remindersSent: 1, lastRemindedAt: at(100) }, starts, s, at(90))).toBe(false);
    expect(reminderDue({ sentAt, remindersSent: 2, lastRemindedAt: at(96) }, starts, s, at(10))).toBe(false);
    expect(reminderDue({ sentAt, remindersSent: 0, lastRemindedAt: null }, starts, s, at(-1))).toBe(false);
  });
});

describe("availability loop", () => {
  it("asks each player once for matches in the window, one message each", async () => {
    const now = new Date(seed.matches[0].startsAt.getTime() - 9 * 24 * HOUR);
    const r = await sendAsks(db, seed.team.id, { now });
    // Only match 1 is within 10 days; 14 members.
    expect(r).toEqual({ asked: 14, messages: 14 });
    const again = await sendAsks(db, seed.team.id, { now });
    expect(again).toEqual({ asked: 0, messages: 0 });

    const dan = seed.players[0];
    const sms = await lastSmsTo(dan.phone!);
    expect(sms.channel).toBe("sms");
    expect(sms.status).toBe("outbox");
    expect(sms.body).toMatch(/^Line Call Club \(Riverbend Aces\): Dan, can you play Fri 1\/8 7:30pm vs Sample Team A \(home\)\? Reply Y, N or M/);
    expect(sms.body).toMatch(/\/r\/[A-Za-z0-9_-]{22}/);
    // Captain prefers email.
    const cap = await lastSmsTo(seed.captain.email!);
    expect(cap.channel).toBe("email");
  });

  it("records a Y text reply and confirms back", async () => {
    const now = new Date(seed.matches[0].startsAt.getTime() - 9 * 24 * HOUR);
    await sendAsks(db, seed.team.id, { now });
    const dan = seed.players[0];
    const reply = await handleInboundSms(db, dan.phone!, "y", now);
    expect(reply).toBe("Got it: Fri 1/8 7:30pm Yes. Text again anytime to change.");
    const [a] = await db.select().from(availability).where(eq(availability.personId, dan.id));
    expect(a).toMatchObject({ response: "yes", source: "sms", matchId: seed.matches[0].id });

    await handleInboundSms(db, dan.phone!, "no", now);
    const events = await db.select().from(availabilityEvent).where(eq(availabilityEvent.personId, dan.id));
    expect(events.map((e) => [e.previous, e.response])).toEqual([[null, "yes"], ["yes", "no"]]);
  });

  it("season ask: numbered replies, and asks which match on a bare Y", async () => {
    const now = new Date("2026-12-03T15:00:00Z");
    const r = await sendAsks(db, seed.team.id, { now, matchIds: seed.matches.slice(0, 3).map((m) => m.id) });
    expect(r.messages).toBe(14);
    const tom = seed.players[1];
    const sms = await lastSmsTo(tom.phone!);
    expect(sms.body).toContain("1) Fri 1/8 7:30pm vs Sample Team A (home)");
    expect(sms.body).toContain("3) Sun 1/24 1:00pm vs Sample Team C (home)");
    expect(sms.body).toContain("Reply like 1Y 2N 3M");

    expect(await handleInboundSms(db, tom.phone!, "Y", now)).toMatch(/^Which match\? Reply like 1Y 2Y 3Y/);
    expect(await handleInboundSms(db, tom.phone!, "1Y 2N 3M", now)).toBe(
      "Got it: Fri 1/8 7:30pm Yes; Sat 1/16 3:00pm No; Sun 1/24 1:00pm If needed. Text again anytime to change.",
    );
    expect(await handleInboundSms(db, tom.phone!, "5y", now)).toMatch(/no match #5/);
  });

  it("reminds only non-responders, and batches into one message", async () => {
    const sentAt = new Date(seed.matches[0].startsAt.getTime() - 10 * 24 * HOUR);
    await sendAsks(db, seed.team.id, { now: sentAt, matchIds: [seed.matches[0].id, seed.matches[1].id] });
    const [dan, tom] = seed.players;
    await handleInboundSms(db, dan.phone!, "1y 2y", sentAt);
    await handleInboundSms(db, tom.phone!, "1y", sentAt); // tom still owes match 2

    const later = new Date(sentAt.getTime() + 73 * HOUR);
    const before = (await db.select().from(delivery)).length;
    const r = await sendReminders(db, seed.team.id, later);
    expect(r.messages).toBe(13); // everyone but Dan
    const after = await db.select().from(delivery);
    expect(after.length - before).toBe(13);
    const tomMsg = await lastSmsTo(tom.phone!);
    expect(tomMsg.kind).toBe("reminder");
    expect(tomMsg.body).toMatch(/^Reminder from Line Call Club/);
    expect(tomMsg.body).toContain("Sample Team B");
    expect(tomMsg.body).not.toContain("Sample Team A");
    expect(tomMsg.context?.matchIds).toEqual([seed.matches[1].id]);
    // Not again the same day.
    expect((await sendReminders(db, seed.team.id, new Date(later.getTime() + 2 * HOUR))).messages).toBe(0);
  });

  it("STOP opts out of texts and falls back to email", async () => {
    const now = new Date(seed.matches[0].startsAt.getTime() - 9 * 24 * HOUR);
    await sendAsks(db, seed.team.id, { now });
    const dan = seed.players[0];
    expect(await handleInboundSms(db, dan.phone!, "STOP", now)).toBeNull();
    const [p] = await db.select().from(person).where(eq(person.id, dan.id));
    expect(p.smsOptOut).toBe(true);
    await sendAsks(db, seed.team.id, { now: new Date(now.getTime() + 60_000), matchIds: [seed.matches[1].id] });
    const last = (await db.select().from(delivery).where(eq(delivery.personId, dan.id)).orderBy(desc(delivery.createdAt)))[0];
    expect(last.channel).toBe("email");
  });

  it("one-tap tokens resolve and expire", async () => {
    const now = new Date(seed.matches[0].startsAt.getTime() - 9 * 24 * HOUR);
    await sendAsks(db, seed.team.id, { now });
    const sms = await lastSmsTo(seed.players[0].phone!);
    const token = sms.body.match(/\/r\/([A-Za-z0-9_-]+)/)![1];
    expect(await resolveToken(db, token, now)).toMatchObject({ personId: seed.players[0].id, kind: "availability" });
    expect(await resolveToken(db, token, new Date(seed.matches[0].startsAt.getTime() + 3 * 24 * HOUR))).toBeNull();
    expect(await resolveToken(db, "nope", now)).toBeNull();
  });
});

describe("lineups", () => {
  async function everyoneSaysYes(matchId: string) {
    for (const p of seed.players) {
      await recordResponse(db, { matchId, personId: p.id, response: "yes", source: "web" });
    }
  }

  it("publishes, notifies players, and handles a dropout by text", async () => {
    const m = seed.matches[0];
    await everyoneSaysYes(m.id);
    const ctx = (await loadMatchContext(db, m.id))!;
    const slots = suggestLineup({ format: ctx.format, teamLevel: 3, matchDate: ymd(m.startsAt, ctx.team.timezone), candidates: ctx.candidates });
    const res = await publishLineup(db, m.id, slots, new Date("2027-01-01T12:00:00Z"));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.version).toBe(1);
    // 8 players + info to the other 6 members (captain + 5 not picked).
    const lineupMsgs = await db.select().from(delivery).where(eq(delivery.kind, "lineup"));
    expect(lineupMsgs).toHaveLength(14);

    const s1 = seed.players.find((p) => p.id === slots["S1-1"])!;
    const s1Sms = await lastSmsTo(s1.phone!);
    expect(s1Sms.body).toMatch(/you're playing S1, Fri 1\/8 7:30pm vs Sample Team A @ Home club\. Match fee \$30\. Reply Y to confirm/);

    expect(await handleInboundSms(db, s1.phone!, "Y")).toMatch(/^Confirmed: S1/);
    let [slot] = await db.select().from(lineupSlot).where(eq(lineupSlot.personId, s1.id));
    expect(slot.confirmation).toBe("confirmed");

    setClock(new Date("2027-01-01T13:00:00Z"));
    expect(await handleInboundSms(db, s1.phone!, "N", new Date())).toMatch(/We'll tell your captain you can't make Fri 1\/8/);
    [slot] = await db.select().from(lineupSlot).where(eq(lineupSlot.personId, s1.id));
    expect(slot.confirmation).toBe("declined");
    await afterWait(db, seed.team.id);
    const alert = (await db.select().from(delivery).where(and(eq(delivery.kind, "captain-alert"), eq(delivery.personId, seed.captain.id))))[0];
    expect(alert.body).toContain(`${s1.name} can't make S1`);
    expect(alert.body).toMatch(/Available subs: /);
  });

  it("republishing only notifies changed players", async () => {
    const m = seed.matches[0];
    await everyoneSaysYes(m.id);
    const ctx = (await loadMatchContext(db, m.id))!;
    const slots = suggestLineup({ format: ctx.format, teamLevel: 3, matchDate: ymd(m.startsAt, ctx.team.timezone), candidates: ctx.candidates });
    await publishLineup(db, m.id, slots);
    const before = (await db.select().from(delivery)).length;
    const unused = ctx.candidates.find((c) => !Object.values(slots).includes(c.personId) && c.ntrp! <= 3 && c.onTennisLink && c.ustaExpires! > "2027-01-08")!;
    const swapped = { ...slots, "D3-2": unused.personId };
    const res = await publishLineup(db, m.id, swapped);
    expect(res).toMatchObject({ ok: true, version: 2, notified: 2 }); // new player + the one taken off
    expect((await db.select().from(delivery)).length - before).toBe(2);
  });

  it("locks a published lineup: only publishing changes it", async () => {
    const m = seed.matches[0];
    await everyoneSaysYes(m.id);
    const ctx = (await loadMatchContext(db, m.id))!;
    const slots = suggestLineup({ format: ctx.format, teamLevel: 3, matchDate: ymd(m.startsAt, ctx.team.timezone), candidates: ctx.candidates });
    await saveLineup(db, m.id, slots); // drafts before publishing are fine
    await publishLineup(db, m.id, slots);
    const moved = { ...slots, "S1-1": slots["S2-1"], "S2-1": slots["S1-1"] };
    await expect(saveLineup(db, m.id, moved)).rejects.toThrow(PUBLISHED_LINEUP_LOCKED);
    expect((await loadMatchContext(db, m.id))!.slots).toEqual(clean(slots));
  });

  it("keeps a confirmation when a player moves lines, and tells them their new line", async () => {
    const m = seed.matches[0];
    await everyoneSaysYes(m.id);
    const ctx = (await loadMatchContext(db, m.id))!;
    const slots = suggestLineup({ format: ctx.format, teamLevel: 3, matchDate: ymd(m.startsAt, ctx.team.timezone), candidates: ctx.candidates });
    await publishLineup(db, m.id, slots);
    const a = seed.players.find((p) => p.id === slots["S1-1"])!;
    const b = seed.players.find((p) => p.id === slots["S2-1"])!;
    expect(await handleInboundSms(db, a.phone!, "Y")).toMatch(/^Confirmed: S1/);

    // Swap S1 and S2, and bring in someone new at D3.
    const unused = ctx.candidates.find((c) => !Object.values(slots).includes(c.personId) && c.ntrp! <= 3 && c.onTennisLink && c.ustaExpires! > "2027-01-08")!;
    const res = await publishLineup(db, m.id, { ...slots, "S1-1": b.id, "S2-1": a.id, "D3-2": unused.personId });
    expect(res).toMatchObject({ ok: true, version: 2, notified: 4 }); // a, b, the new player, and the one taken off

    const rows = await db.select().from(lineupSlot);
    const slotOf = (pid: string) => rows.find((r) => r.personId === pid)!;
    expect(slotOf(a.id)).toMatchObject({ line: "S2", confirmation: "confirmed" });
    expect(slotOf(b.id)).toMatchObject({ line: "S1", confirmation: "pending" });
    expect(slotOf(unused.personId)).toMatchObject({ line: "D3", confirmation: "pending" });
    expect((await lastSmsTo(a.phone!)).body).toMatch(/You're now playing S2.*You're still confirmed/);
    expect((await lastSmsTo(b.phone!)).body).toMatch(/you're playing S1.*Reply Y to confirm/);
  });

  it("a confirm from an old message confirms the player and names their current line", async () => {
    const m = seed.matches[0];
    await everyoneSaysYes(m.id);
    const ctx = (await loadMatchContext(db, m.id))!;
    const slots = suggestLineup({ format: ctx.format, teamLevel: 3, matchDate: ymd(m.startsAt, ctx.team.timezone), candidates: ctx.candidates });
    await publishLineup(db, m.id, slots);
    const a = seed.players.find((p) => p.id === slots["S1-1"])!;
    await publishLineup(db, m.id, { ...slots, "S1-1": slots["S2-1"], "S2-1": a.id });
    // They answer the first text ("you're playing S1") after the change.
    expect(await handleInboundSms(db, a.phone!, "Y")).toMatch(/^Confirmed: S2/);
    expect((await db.select().from(lineupSlot).where(eq(lineupSlot.personId, a.id)))[0]).toMatchObject({ line: "S2", confirmation: "confirmed" });
  });

  it("refuses to publish rule errors", async () => {
    const m = seed.matches[0];
    const paul = seed.players.find((p) => p.name === "Paul Nguyen")!;
    const res = await publishLineup(db, m.id, { "S1-1": paul.id });
    expect(res.ok).toBe(false);
  });

  it("refuses to publish a player who said they can't play, and notifies nobody", async () => {
    const m = seed.matches[0];
    await everyoneSaysYes(m.id);
    const ctx = (await loadMatchContext(db, m.id))!;
    const slots = suggestLineup({ format: ctx.format, teamLevel: 3, matchDate: ymd(m.startsAt, ctx.team.timezone), candidates: ctx.candidates });
    const out = seed.players.find((p) => p.id === slots["D2-1"])!;
    await recordResponse(db, { matchId: m.id, personId: out.id, response: "no", source: "web" });
    const before = (await db.select().from(delivery)).length;
    const res = await publishLineup(db, m.id, slots);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.map((e) => e.message)).toContain(`${out.name} said they can't play. Replace them, or change their answer if they can play after all.`);
    expect((await db.select().from(delivery)).length).toBe(before);
    expect(await db.select().from(lineup).where(eq(lineup.matchId, m.id))).toEqual([]);

    // The captain hears they can play after all and changes the answer.
    await recordResponse(db, { matchId: m.id, personId: out.id, response: "yes", source: "captain" });
    expect((await publishLineup(db, m.id, slots)).ok).toBe(true);
  });

  it("alerts captains 72h out when the lineup isn't ready, once", async () => {
    const m = seed.matches[0];
    // Wednesday 9:30am local: inside the alert window and the daytime send window.
    const now = new Date(m.startsAt.getTime() - 58 * HOUR);
    const r1 = await runScheduled(db, now);
    expect(r1.captainAlerts).toBe(1);
    const r2 = await runScheduled(db, new Date(now.getTime() + HOUR));
    expect(r2.captainAlerts).toBe(0);
  });
});
