import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterWait, setClock, wait } from "./captain-alerts";
import { createTestDb } from "./db";
import { emailsIn, resendReply, type SentEmail } from "./resend";
import type { DB } from "@/db";
import { delivery, lineup, lineupSlot, match, membership, person, spotAlert } from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import { recordResponse, runScheduled, setSlotConfirmation, undoCaptainAnswer } from "@/lib/availability";
import { suggestLineup, type Slots } from "@/lib/lineup";
import { loadMatchContext, publishLineup } from "@/lib/lineup-service";
import { withSuggestedSub } from "@/lib/match-context";
import { updateEvent } from "@/lib/schedule";
import { CAPTAIN_ALERT_WAIT_MS, URGENT_CAPTAIN_ALERT_WAIT_MS, noteSpotChange, sendDueSpotAlerts, sendSpotAlerts } from "@/lib/spot-alerts";
import { ymd } from "@/lib/time";

// One message per captain with where every player ended up, however often they
// changed their minds (ADR 0014).

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
type Seed = Awaited<ReturnType<typeof seedNct>>;

let db: DB;
let a: Seed;
let slots: Slots;
/** A week before the first match. */
let start: Date;
const fetchMock = vi.fn<typeof fetch>();

beforeEach(async () => {
  db = (await createTestDb()) as DB;
  a = await seedNct(db);
  start = new Date(a.matches[0].startsAt.getTime() - 7 * DAY);
  setClock(start);
  slots = await published(a, 0);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The sample team has only a couple of eligible subs. */
async function everyoneEligible() {
  await db.update(person).set({ ntrp: 3, ratingType: "C" }).where(inArray(person.id, a.players.map((p) => p.id)));
  await db.update(membership).set({ onTennisLink: true, ustaExpires: "2028-01-01", prefers: "either" }).where(eq(membership.teamId, a.team.id));
}

/** Everyone can play, and the suggested lineup is out. */
async function published(seed: Seed, i: number) {
  const m = seed.matches[i];
  for (const p of seed.players) await recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "web" });
  const ctx = (await loadMatchContext(db, m.id))!;
  const suggested = suggestLineup({ format: ctx.format, teamLevel: 3, matchDate: ymd(m.startsAt, ctx.team.timezone), candidates: ctx.candidates });
  const r = await publishLineup(db, m.id, suggested, new Date());
  if (!r.ok) throw new Error("publish failed");
  return suggested;
}
const nameOf = (id: string | undefined) => a.players.find((p) => p.id === id)!.name;
const playing = (key: string, from = slots) => from[key]!;
const no = (key: string, i = 0, from = slots) => recordResponse(db, { matchId: a.matches[i].id, personId: playing(key, from), response: "no", source: "web" });
const confirm = (key: string, i = 0, from = slots) => setSlotConfirmation(db, a.matches[i].id, playing(key, from), "confirmed", "web");
const decline = (key: string) => setSlotConfirmation(db, a.matches[0].id, playing(key), "declined", "web");
const alerts = () => db.select().from(delivery).where(eq(delivery.kind, "captain-alert")).orderBy(delivery.createdAt);
const waiting = () => db.select().from(spotAlert);
async function addCaptain(id = a.players.find((p) => !Object.values(slots).includes(p.id))!.id) {
  await db.update(membership).set({ role: "co-captain" }).where(and(eq(membership.teamId, a.team.id), eq(membership.personId, id)));
  return id;
}

describe("what captains hear", () => {
  it("is one dropout after a player's quick No, Yes, No", async () => {
    await decline("D2-1");
    await confirm("D2-1");
    await decline("D2-1");
    expect(await alerts()).toHaveLength(0);
    expect(await afterWait(db, a.team.id)).toBe(1);
    const [alert, ...others] = await alerts();
    expect(others).toEqual([]);
    expect(alert.subject).toBe(`${nameOf(playing("D2-1"))} dropped out of D2 (Fri 1/8 7:30pm)`);
    expect(alert.body).toContain(`${nameOf(playing("D2-1"))} can't make D2 on Fri 1/8 7:30pm vs ${a.matches[0].opponent}.`);
    expect(alert.body).toContain("Available subs: ");
    // And nothing more, however often anyone checks.
    expect(await afterWait(db, a.team.id)).toBe(0);
  });

  it("is nothing when a player says No and then Yes", async () => {
    await decline("D2-1");
    await confirm("D2-1");
    expect(await afterWait(db, a.team.id)).toBe(0);
    expect(await alerts()).toHaveLength(0);
    expect(await sendDueSpotAlerts(db, new Date(Date.now() + DAY))).toEqual({ sent: 0, failed: 0 });
  });

  it("covers several players and matches in one message, each player once per match", async () => {
    const second = await published(a, 1);
    await no("D2-1");
    await no("S1-1", 1, second);
    await no("S1-1");
    await decline("D1-2");
    await confirm("D1-2");
    expect(await afterWait(db, a.team.id)).toBe(1);
    const [alert, ...others] = await alerts();
    expect(others).toEqual([]);
    expect(alert.subject).toBe("3 lineup changes in 2 matches for Riverbend Aces");
    // By match, then down the lineup.
    const [, first, next] = alert.body.split(/\n\n(?=\w{3} \d+\/\d+ [^\n]* vs )/);
    expect(first).toMatch(new RegExp(`^Fri 1/8 7:30pm vs ${a.matches[0].opponent}:\n- ${nameOf(playing("S1-1"))} can't make S1\n- ${nameOf(playing("D2-1"))} can't make D2\n`));
    expect(next).toContain(`- ${nameOf(playing("S1-1", second))} can't make S1\n`);
    expect(first).toMatch(new RegExp(`Open the lineup for Fri 1/8 7:30pm: \\S+/lineup/${a.matches[0].id}$`));
    expect(next).toMatch(new RegExp(`Open the lineup for \\S+ \\S+ \\S+: \\S+/lineup/${a.matches[1].id}\n`));
    expect(alert.body).not.toContain(`${nameOf(playing("D1-2"))} can`);
  });

  it("names the match when several changes are about the same one", async () => {
    await no("D2-1");
    await no("S1-1");
    await afterWait(db, a.team.id);
    expect((await alerts())[0].subject).toBe(`2 lineup changes: Fri 1/8 7:30pm vs ${a.matches[0].opponent}`);
  });

  it("stays short in a text", async () => {
    await db.update(person).set({ channel: "sms" }).where(eq(person.id, a.captain.id));
    await everyoneEligible();
    await no("D2-1");
    await afterWait(db, a.team.id);
    const link = (i: number) => `http://localhost:3000/teams/${a.team.id}/lineup/${a.matches[i].id}`;
    expect((await alerts())[0].body).toMatch(new RegExp(`^Line Call Club: ${nameOf(playing("D2-1"))} can't make D2 on Fri 1/8 7:30pm vs .+\\. Available subs: .+\\. ${link(0)}$`));

    for (const key of ["S1-1", "S2-1", "D1-1", "D1-2", "D3-1", "D3-2"]) await no(key);
    await afterWait(db, a.team.id);
    const lines = (await alerts())[1].body.split("\n");
    expect(lines[0]).toBe("Line Call Club (Riverbend Aces): 6 lineup changes");
    expect(lines[1].match(/can't make/g)).toHaveLength(5);
    expect(lines[1]).toMatch(/ Subs: ([^,]+, ){2}[^,]+ \+\d more$/);
    expect(lines.slice(2)).toEqual(["+1 more", link(0)]);
  });

  it("goes to every captain once, and to nobody else", async () => {
    const co = await addCaptain();
    await no("D2-1");
    await no("S1-1");
    expect(await afterWait(db, a.team.id)).toBe(2);
    expect((await alerts()).map((d) => d.personId).sort()).toEqual([a.captain.id, co].sort());
  });

  it("says a player is back only to captains who heard they were out", async () => {
    await no("D2-1");
    await afterWait(db, a.team.id);
    await addCaptain();
    await confirm("D2-1");
    expect(await afterWait(db, a.team.id)).toBe(1);
    const [, back] = await alerts();
    expect(back.personId).toBe(a.captain.id);
    expect(back.subject).toBe(`${nameOf(playing("D2-1"))} can play D2 after all (Fri 1/8 7:30pm)`);
    expect(back.body).toMatch(/can play D2 on .+ after all and is confirmed again\./);
    // Out again is news again.
    await decline("D2-1");
    expect(await afterWait(db, a.team.id)).toBe(2);
  });

  it("leaves out a No a captain took back before the message went", async () => {
    const r = await recordResponse(db, { matchId: a.matches[0].id, personId: playing("D2-1"), response: "no", source: "captain" });
    if (!r.changed) throw new Error("expected a change");
    expect(await undoCaptainAnswer(db, a.team.id, r.eventId)).toMatchObject({ ok: true, spotBack: "D2" });
    expect(await afterWait(db, a.team.id)).toBe(0);
  });

  it("isn't triggered by answers that don't touch a published spot", async () => {
    const unused = a.players.find((p) => !Object.values(slots).includes(p.id))!;
    await recordResponse(db, { matchId: a.matches[0].id, personId: unused.id, response: "no", source: "web" });
    await recordResponse(db, { matchId: a.matches[1].id, personId: playing("D2-1"), response: "no", source: "web" });
    await confirm("D2-1");
    expect(await waiting()).toEqual([]);
  });
});

describe("how long captains wait", () => {
  it("is counted from the first change, however many follow", async () => {
    await no("D2-1");
    for (const key of ["S1-1", "S2-1", "D1-1"]) {
      wait(3 * MINUTE);
      await no(key);
    }
    expect(await sendSpotAlerts(db, a.team.id)).toBe(0);
    wait(MINUTE);
    expect(await sendSpotAlerts(db, a.team.id)).toBe(1);
    expect((await alerts())[0].subject).toMatch(/^4 lineup changes: /);
    expect((await waiting()).every((w) => w.dueAt === null)).toBe(true);
  });

  it("is counted from the first change when one player keeps changing their mind", async () => {
    await decline("D2-1");
    wait(4 * MINUTE);
    await confirm("D2-1");
    wait(4 * MINUTE);
    await decline("D2-1");
    wait(2 * MINUTE - 1);
    expect(await sendSpotAlerts(db, a.team.id)).toBe(0);
    wait(1);
    expect(await sendSpotAlerts(db, a.team.id)).toBe(1);
    expect((await alerts()).map((d) => d.subject)).toEqual([`${nameOf(playing("D2-1"))} dropped out of D2 (Fri 1/8 7:30pm)`]);
    wait(DAY);
    expect(await sendSpotAlerts(db, a.team.id)).toBe(0);
  });

  it("is shorter for a match within a day, which brings the rest forward", async () => {
    const second = await published(a, 1);
    // The second match is far off, and its change has waited a minute.
    setClock(new Date(a.matches[0].startsAt.getTime() - DAY + HOUR));
    await no("S1-1", 1, second);
    wait(MINUTE);
    await no("D2-1");
    wait(URGENT_CAPTAIN_ALERT_WAIT_MS - 1);
    expect(await sendSpotAlerts(db, a.team.id)).toBe(0);
    wait(1);
    expect(await sendSpotAlerts(db, a.team.id)).toBe(1);
    expect((await alerts())[0].subject).toMatch(/^2 lineup changes in 2 matches/);
    wait(CAPTAIN_ALERT_WAIT_MS);
    expect(await sendSpotAlerts(db, a.team.id)).toBe(0);
  });

  it("is ten minutes just outside a day", async () => {
    setClock(new Date(a.matches[0].startsAt.getTime() - DAY - 1));
    await no("D2-1");
    wait(CAPTAIN_ALERT_WAIT_MS - 1);
    expect(await sendSpotAlerts(db, a.team.id)).toBe(0);
    wait(1);
    expect(await sendSpotAlerts(db, a.team.id)).toBe(1);
  });
});

describe("what still matters when the message goes", () => {
  const event = (i: number, changes: Partial<Parameters<typeof updateEvent>[3]>) => {
    const { kind, stage, title, opponent, homeAway, venue, notes, priceCents, priceNote, capacity, leader, startsAt, endsAt } = a.matches[i];
    return updateEvent(db, a.team.id, a.matches[i].id, { kind, stage, title, opponent, homeAway, venue, notes, priceCents, priceNote, capacity, leader, startsAt, endsAt, status: "scheduled", ...changes }, { now: new Date() });
  };

  it("leaves out a match that was cancelled, and keeps the others", async () => {
    const second = await published(a, 1);
    await no("D2-1");
    await no("S1-1", 1, second);
    await event(0, { status: "cancelled" });
    expect(await afterWait(db, a.team.id)).toBe(1);
    const [alert] = await alerts();
    expect(alert.subject).toContain(nameOf(playing("S1-1", second)));
    expect(alert.body).not.toContain(nameOf(playing("D2-1")) + " can't");
    // Nothing is left for the scheduler to keep finding.
    expect((await waiting()).every((w) => w.dueAt === null)).toBe(true);
  });

  it("leaves out a match that has started", async () => {
    setClock(new Date(a.matches[0].startsAt.getTime() - MINUTE));
    await no("D2-1");
    expect(await afterWait(db, a.team.id)).toBe(0);
    expect((await waiting()).every((w) => w.dueAt === null)).toBe(true);
  });

  it("leaves out a player the captain already replaced", async () => {
    await no("D2-1");
    const ctx = (await loadMatchContext(db, a.matches[0].id))!;
    const sub = ctx.candidates.find((c) => c.answer === "yes" && !Object.values(slots).includes(c.personId) && c.ntrp! <= 3 && c.onTennisLink && c.ustaExpires! > "2027-01-08")!;
    expect((await publishLineup(db, a.matches[0].id, { ...slots, "D2-1": sub.personId }, new Date())).ok).toBe(true);
    expect(await afterWait(db, a.team.id)).toBe(0);
  });

  it("starts over with each published lineup", async () => {
    await no("D2-1");
    await afterWait(db, a.team.id);
    // Back in the lineup by the captain's own hand, so that isn't news. Dropping out again is.
    await recordResponse(db, { matchId: a.matches[0].id, personId: playing("D2-1"), response: "yes", source: "captain" });
    expect((await publishLineup(db, a.matches[0].id, slots, new Date())).ok).toBe(true);
    await confirm("D2-1");
    expect(await afterWait(db, a.team.id)).toBe(0);
    await decline("D2-1");
    expect(await afterWait(db, a.team.id)).toBe(1);
  });

  it("lists the subs there are by then", async () => {
    const open = Object.values(slots);
    await no("D2-1");
    for (const p of a.players.filter((x) => !open.includes(x.id))) {
      await recordResponse(db, { matchId: a.matches[0].id, personId: p.id, response: "no", source: "web" });
    }
    await afterWait(db, a.team.id);
    expect((await alerts())[0].body).toContain("No eligible unused players have said yes.");
  });

  it("isn't sent to someone who stopped being a captain", async () => {
    const co = await addCaptain();
    await no("D2-1");
    await db.update(membership).set({ role: "player" }).where(eq(membership.personId, co));
    expect(await afterWait(db, a.team.id)).toBe(1);
    expect((await alerts())[0].personId).toBe(a.captain.id);
  });
});

describe("sending once, and losing nothing", () => {
  it("sends one message when players drop out at the same time and runs overlap", async () => {
    await Promise.all(["D2-1", "S1-1", "S2-1"].map((key) => no(key)));
    wait(CAPTAIN_ALERT_WAIT_MS);
    const sent = await Promise.all([sendSpotAlerts(db, a.team.id), sendDueSpotAlerts(db).then((r) => r.sent), runScheduled(db).then((r) => r.spotAlerts)]);
    expect(sent.reduce((x, y) => x + y)).toBe(1);
    const [alert, ...others] = await alerts();
    expect(others).toEqual([]);
    expect(alert.subject).toMatch(/^3 lineup changes: /);
  });

  it("does nothing when it runs early or again", async () => {
    await no("D2-1");
    expect(await sendDueSpotAlerts(db)).toEqual({ sent: 0, failed: 0 });
    wait(CAPTAIN_ALERT_WAIT_MS);
    expect(await sendDueSpotAlerts(db)).toEqual({ sent: 1, failed: 0 });
    expect(await sendDueSpotAlerts(db)).toEqual({ sent: 0, failed: 0 });
    expect(await alerts()).toHaveLength(1);
  });

  it("writes each change once, even for a player who is in the lineup twice", async () => {
    await no("D2-1");
    // The app never saves this, and nothing in the database rules it out.
    await db.update(lineupSlot).set({ personId: playing("D2-1"), confirmation: "declined" }).where(eq(lineupSlot.personId, playing("S1-1")));
    await db.execute(sql`create table written (id uuid)`);
    await db.execute(sql`create function note() returns trigger language plpgsql as $$ begin insert into written values (new.id); return new; end $$`);
    await db.execute(sql`create trigger note after update on spot_alert for each row execute function note()`);
    expect(await afterWait(db, a.team.id)).toBe(1);
    expect((await db.execute(sql`select * from written`)).rows).toHaveLength(1);
    const [alert, ...others] = await alerts();
    expect(others).toEqual([]);
    expect(alert.subject).toContain(`${nameOf(playing("D2-1"))} dropped out of `);
  });

  it("notes the change with the answer or not at all", async () => {
    await expect(db.transaction(async (tx) => {
      await noteSpotChange(tx, a.matches[0], playing("D2-1"));
      throw new Error("crash");
    })).rejects.toThrow("crash");
    expect(await waiting()).toEqual([]);
  });

  it("goes out at night, from the scheduler too", async () => {
    setClock(new Date("2027-01-03T07:00:00Z")); // 2:00 Eastern
    await no("D2-1");
    wait(CAPTAIN_ALERT_WAIT_MS);
    expect(await runScheduled(db)).toMatchObject({ outsideWindow: 1, captainAlerts: 0, spotAlerts: 1 });
  });

  it("carries on with other teams when one fails", async () => {
    const b = await seedNct(db, { captainEmail: "other@example.com", captainPhone: "+18605550199" });
    const theirs = await published(b, 0);
    await no("D2-1");
    await recordResponse(db, { matchId: b.matches[0].id, personId: theirs["D2-1"]!, response: "no", source: "web" });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const transaction = db.transaction.bind(db);
    const broken = vi.spyOn(db, "transaction").mockImplementationOnce(() => Promise.reject(new Error("connection lost"))).mockImplementation(transaction);
    wait(CAPTAIN_ALERT_WAIT_MS);
    expect(await sendDueSpotAlerts(db)).toEqual({ sent: 1, failed: 1 });
    expect(error).toHaveBeenCalledOnce();
    broken.mockRestore();
    // The one that failed is still due.
    expect(await sendDueSpotAlerts(db)).toEqual({ sent: 1, failed: 0 });
    expect(new Set((await alerts()).map((d) => d.personId))).toEqual(new Set([a.captain.id, b.captain.id]));
  });

  describe("with a mail provider", () => {
    let refuse: (e: SentEmail) => string | false;
    beforeEach(() => {
      refuse = () => false;
      vi.stubEnv("RESEND_API_KEY", "re_test");
      vi.stubEnv("EMAIL_FROM", "Line Call Club <club@example.com>");
      vi.stubEnv("TWILIO_ACCOUNT_SID", "");
      vi.stubEnv("TWILIO_AUTH_TOKEN", "");
      fetchMock.mockReset();
      fetchMock.mockImplementation(async (url, init) => resendReply(url, init, (e) => refuse(e)));
      vi.stubGlobal("fetch", fetchMock);
    });
    const subjects = () => fetchMock.mock.calls.flatMap(([, init]) => emailsIn(init)).map((e) => `${e.to}: ${e.subject}`);

    it("puts a change that arrives during a send in the next message", async () => {
      await no("D2-1");
      wait(CAPTAIN_ALERT_WAIT_MS);
      fetchMock.mockImplementationOnce(async (url, init) => {
        await no("S1-1");
        await confirm("D2-1");
        return resendReply(url, init);
      });
      expect(await sendSpotAlerts(db, a.team.id)).toBe(1);
      expect(await sendSpotAlerts(db, a.team.id)).toBe(0);
      expect(await afterWait(db, a.team.id)).toBe(1);
      expect(subjects()).toEqual([
        expect.stringContaining(`${nameOf(playing("D2-1"))} dropped out of D2`),
        expect.stringContaining("2 lineup changes"),
      ]);
      const body = (await alerts())[1].body;
      expect(body).toContain(`${nameOf(playing("S1-1"))} can't make S1`);
      expect(body).toContain(`${nameOf(playing("D2-1"))} can play D2 after all`);
    });

    it("tries again later for a captain whose message was refused, and only for them", async () => {
      const co = await addCaptain();
      const coEmail = a.players.find((p) => p.id === co)!.email!;
      refuse = (e) => e.to === coEmail && "Invalid address";
      await no("D2-1");
      expect(await afterWait(db, a.team.id)).toBe(1);
      // Not due again right away: it waits as long again as it already has.
      refuse = () => false;
      expect(await sendSpotAlerts(db, a.team.id)).toBe(0);
      await no("S1-1");
      expect(await afterWait(db, a.team.id)).toBe(2);
      expect(subjects().slice(2).sort()).toEqual([
        expect.stringContaining(`captain@example.com: ${nameOf(playing("S1-1"))} dropped out of S1`),
        expect.stringContaining(`${coEmail}: 2 lineup changes`),
      ].sort((x, y) => (String(x) < String(y) ? -1 : 1)));
    });

    it("keeps the sooner time of a change that arrives while a late message is refused", async () => {
      await decline("D2-1");
      // It's an hour late, so on its own the next try would be an hour from now.
      wait(HOUR);
      fetchMock.mockImplementationOnce(async (url, init) => {
        await confirm("D2-1");
        await decline("D2-1");
        return resendReply(url, init, () => "Invalid address");
      });
      expect(await sendSpotAlerts(db, a.team.id)).toBe(0);
      expect(await waiting()).toMatchObject([{ changedAt: start, dueAt: new Date(Date.now() + CAPTAIN_ALERT_WAIT_MS) }]);
      wait(CAPTAIN_ALERT_WAIT_MS - 1);
      expect(await sendSpotAlerts(db, a.team.id)).toBe(0);
      wait(1);
      expect(await sendSpotAlerts(db, a.team.id)).toBe(1);
      expect(subjects()).toHaveLength(2);
    });

    it("drops a refused change the player has since taken back", async () => {
      refuse = () => "Invalid address";
      await decline("D2-1");
      expect(await afterWait(db, a.team.id)).toBe(0);
      refuse = () => false;
      await confirm("D2-1");
      expect(await afterWait(db, a.team.id)).toBe(0);
    });

    it("tries a dead address less and less", async () => {
      refuse = () => "Invalid address";
      await no("D2-1");
      let tries = 0;
      for (let i = 0; i < 24 * 60; i++) {
        wait(MINUTE);
        const before = fetchMock.mock.calls.length;
        await sendDueSpotAlerts(db);
        tries += fetchMock.mock.calls.length - before;
      }
      expect(tries).toBe(8); // after 10, 20, 40, 80, 160, 320, 640 and 1280 minutes
    });

    it("never repeats a message that may have arrived", async () => {
      fetchMock.mockImplementation(async () => new Response("", { status: 500 }));
      await no("D2-1");
      await afterWait(db, a.team.id);
      fetchMock.mockClear();
      wait(DAY);
      await sendSpotAlerts(db, a.team.id);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});

describe("teams", () => {
  it("never hear about each other's changes", async () => {
    // Two teams with the same names and dates, and one person captaining both.
    const b = await seedNct(db, { captainId: a.captain.id });
    const c = await seedNct(db, { captainEmail: "other@example.com", captainPhone: "+18605550199" });
    await published(b, 0);
    await published(c, 0);
    await no("D2-1");
    wait(CAPTAIN_ALERT_WAIT_MS);
    expect(await sendSpotAlerts(db, b.team.id)).toBe(0);
    expect(await sendSpotAlerts(db, c.team.id)).toBe(0);
    expect(await sendDueSpotAlerts(db)).toEqual({ sent: 1, failed: 0 });
    expect(await alerts()).toMatchObject([{ teamId: a.team.id, personId: a.captain.id }]);
  });

  it("can't be mixed in the table either", async () => {
    const b = await seedNct(db, { captainEmail: "other@example.com", captainPhone: "+18605550199" });
    const row = { teamId: a.team.id, matchId: a.matches[0].id, personId: a.players[0].id, captainId: a.captain.id };
    const at = new Date();
    for (const wrong of [
      { matchId: b.matches[0].id },
      { personId: b.players[0].id },
      { captainId: b.captain.id },
      { changedAt: at },
      { changedAt: at, dueAt: at },
      { toldOutVersion: 0 },
    ]) await expect(db.insert(spotAlert).values({ ...row, ...wrong }), JSON.stringify(wrong)).rejects.toThrow();
    await db.insert(spotAlert).values(row);
    await expect(db.insert(spotAlert).values(row)).rejects.toThrow();
  });
});

describe("a sub's button", () => {
  const links = async () => [...(await alerts())[0].body.matchAll(/^Put (.+) at (\w+): (\S+)$/gm)].map(([, name, line, href]) => ({ name, line, url: new URL(href) }));

  it("offers the three who suit the spot best", async () => {
    await everyoneEligible();
    const [maybe, singles, doubles, lower, higher] = a.players.filter((p) => !Object.values(slots).includes(p.id));
    const prefers = (id: string, line: "singles" | "doubles") => db.update(membership).set({ prefers: line }).where(eq(membership.personId, id));
    await recordResponse(db, { matchId: a.matches[0].id, personId: maybe.id, response: "maybe", source: "web" });
    await prefers(maybe.id, "doubles");
    await prefers(doubles.id, "doubles");
    await prefers(singles.id, "singles");
    await db.update(person).set({ ntrp: 2.5 }).where(eq(person.id, lower.id));
    await no("D2-1");
    await afterWait(db, a.team.id);
    expect((await links()).map((l) => l.name)).toEqual([doubles.name, higher.name, lower.name]);
    // The others are still named, in case the captain wants to ask them.
    expect((await alerts())[0].body).toContain(`${maybe.name} (if needed)`);
  });

  it("is offered once per line when both partners drop out, for the first open place", async () => {
    await everyoneEligible();
    await no("D1-2");
    await no("D1-1");
    await no("S1-1");
    await afterWait(db, a.team.id);
    const offered = await links();
    expect(offered.map((l) => `${l.url.searchParams.get("spot")} ${l.line}`)).toEqual([...Array(3).fill("S1-1 S1"), ...Array(3).fill("D1-1 D1")]);
    expect(new Set(offered.map((l) => `${l.name} at ${l.line}`)).size).toBe(6);
    // Both are still named.
    for (const key of ["D1-1", "D1-2"]) expect((await alerts())[0].body).toContain(`${nameOf(playing(key))} can't make D1`);
  });

  it("is for the second place when only that partner drops out", async () => {
    await everyoneEligible();
    await no("D1-2");
    await afterWait(db, a.team.id);
    expect((await links()).map((l) => l.url.searchParams.get("spot"))).toEqual(["D1-2", "D1-2", "D1-2"]);
  });

  it("opens the lineup with them in the spot, and changes nothing", async () => {
    await no("D2-1");
    await afterWait(db, a.team.id);
    const [first] = await links();
    expect(first.url.pathname).toBe(`/teams/${a.team.id}/lineup/${a.matches[0].id}`);
    const sub = first.url.searchParams.get("sub")!;
    expect(nameOf(sub)).toBe(first.name);
    const before = await db.select().from(lineupSlot);
    const ctx = (await loadMatchContext(db, a.matches[0].id))!;
    expect(withSuggestedSub(ctx, Object.fromEntries(first.url.searchParams))).toEqual({ slots: { ...ctx.slots, "D2-1": sub } });
    expect(await db.select().from(lineupSlot)).toEqual(before);
  });

  it("goes to the partner's place once the first one is taken", async () => {
    await everyoneEligible();
    await no("D1-1");
    await no("D1-2");
    await afterWait(db, a.team.id);
    const [first, second] = (await links()).map((l) => Object.fromEntries(l.url.searchParams));
    expect([first.spot, second.spot]).toEqual(["D1-1", "D1-1"]);
    const load = async () => (await loadMatchContext(db, a.matches[0].id))!;
    // While both are out, either button fills the first place.
    const before = await load();
    expect(withSuggestedSub(before, second)).toEqual({ slots: { ...before.slots, "D1-1": second.sub } });

    // The first sub is in, and D1-2 still has the player who dropped out.
    await db.update(lineupSlot).set({ personId: first.sub, confirmation: "pending" }).where(eq(lineupSlot.personId, playing("D1-1")));
    const filled = await load();
    expect(withSuggestedSub(filled, second)).toEqual({ slots: { ...filled.slots, "D1-1": first.sub, "D1-2": second.sub } });

    // The same when that place was left empty.
    await db.delete(lineupSlot).where(eq(lineupSlot.personId, playing("D1-2")));
    const empty = await load();
    expect(withSuggestedSub(empty, second)).toEqual({ slots: { ...empty.slots, "D1-2": second.sub } });

    // With both filled there's no place left.
    await db.update(lineupSlot).set({ line: "D1", position: 2 }).where(eq(lineupSlot.personId, playing("D3-1")));
    expect(withSuggestedSub(await load(), second)).toEqual({ problem: `D1 isn’t open anymore, so ${nameOf(second.sub)} wasn’t added` });
  });

  it("says so when the match has been cancelled", async () => {
    await no("D2-1");
    await afterWait(db, a.team.id);
    const [link] = await links();
    await db.update(match).set({ status: "cancelled" }).where(eq(match.id, a.matches[0].id));
    const ctx = (await loadMatchContext(db, a.matches[0].id))!;
    expect(withSuggestedSub(ctx, Object.fromEntries(link.url.searchParams))).toEqual({ problem: `This match was cancelled, so ${link.name} wasn’t added` });
  });

  it("does nothing with a spot or player that isn't this team's, or a spot that's taken", async () => {
    const b = await seedNct(db, { captainEmail: "other@example.com", captainPhone: "+18605550199" });
    await no("D2-1");
    await afterWait(db, a.team.id);
    const sub = (await links())[0].url.searchParams.get("sub")!;
    const load = async () => (await loadMatchContext(db, a.matches[0].id))!;
    const ctx = await load();
    for (const link of [
      {}, { spot: "D2-1" }, { sub },
      { spot: "D9-1", sub }, { spot: "__proto__", sub }, { spot: ["D2-1"], sub },
      { spot: "D2-1", sub: b.players[0].id }, { spot: "D2-1", sub: "nope" },
    ]) expect(withSuggestedSub(ctx, link), JSON.stringify(link)).toBeNull();
    expect(withSuggestedSub(ctx, { spot: "S1-1", sub })).toEqual({ problem: `S1 isn’t open anymore, so ${nameOf(sub)} wasn’t added` });

    await publishLineup(db, a.matches[0].id, { ...slots, "D2-1": sub }, new Date());
    expect(withSuggestedSub(await load(), { spot: "D2-1", sub })).toEqual({ problem: `${nameOf(sub)} is already in the lineup at D2` });
    await db.update(membership).set({ active: false }).where(eq(membership.personId, sub));
    expect(withSuggestedSub(await load(), { spot: "D2-1", sub })).toBeNull();
    await db.update(lineup).set({ publishedAt: null }).where(inArray(lineup.matchId, [a.matches[0].id]));
    expect(withSuggestedSub(await load(), { spot: "D2-1", sub: playing("S1-1") })).toBeNull();
  });
});
