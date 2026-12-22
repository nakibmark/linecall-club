// Nothing leaves the app until a captain has looked it over, and every entry
// point answers only to the captain of the team it names.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "./db";
import type { DB } from "@/db";
import { availability, broadcast, delivery } from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import { captainSetAnswerAction, saveBroadcastAction, undoAnswerAction } from "@/app/actions";
import { Composer } from "@/app/teams/[teamId]/communications/composer";
import { eligibilityProblem, isCandidateEligible } from "@/lib/lineup";
import { sendSummary } from "@/lib/messaging/outcomes";
import { sendWhen, timeRange, toLocalInput } from "@/lib/time";

const auth = vi.hoisted(() => ({ teamId: "", userId: "" }));
let db: DB;

vi.mock("@/db", () => ({ getDb: async () => db }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock("@/lib/auth", () => ({
  requireCaptain: async (teamId: string) => {
    if (teamId !== auth.teamId) throw new Error("Only captains can do that.");
    return { id: auth.userId };
  },
}));

let a: Awaited<ReturnType<typeof seedNct>>;
let b: Awaited<ReturnType<typeof seedNct>>;

beforeEach(async () => {
  db = (await createTestDb()) as DB;
  a = await seedNct(db);
  b = await seedNct(db, { captainEmail: "other@example.com", captainPhone: "+18605550199" });
  auth.teamId = a.team.id;
  auth.userId = a.captain.id;
});

const form = (values: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ teamId: a.team.id, kind: "announcement", title: "Court change", body: "Court 5", channels: "email", ...values })) fd.set(k, v);
  return fd;
};
const save = (values: Record<string, string>) => saveBroadcastAction({}, form(values));
const saved = () => db.select().from(broadcast);
const sent = () => db.select().from(delivery);

describe("sending a message", () => {
  it("only reviews until the review's own button is pressed", async () => {
    // Return in a field, a page from before reviews, and a button from a review of something else.
    const early: Record<string, string>[] = [{}, { intent: "review" }, { intent: "send" }, { intent: "schedule", reviewed: "1" }];
    for (const values of early) {
      const r = (await save(values))!;
      expect(r.review).toMatchObject({ intent: "send", when: null });
      expect(r.review!.recipients.length).toBeGreaterThan(0);
    }
    expect(await saved()).toHaveLength(0);
    expect(await sent()).toHaveLength(0);

    await expect(save({ intent: "send", reviewed: "1" })).rejects.toThrow("done=sent-");
    expect((await sent()).length).toBeGreaterThan(0);
  });

  it("asks for another look when a time turns a send into a schedule", async () => {
    const scheduledFor = toLocalInput(new Date(Date.now() + 3 * 86400_000), a.team.timezone);
    expect((await save({ intent: "send", reviewed: "1", scheduledFor }))!.review).toMatchObject({ intent: "schedule" });
    expect(await saved()).toHaveLength(0);
    await expect(save({ intent: "schedule", reviewed: "1", scheduledFor })).rejects.toThrow("done=scheduled");
    expect(await saved()).toMatchObject([{ status: "scheduled" }]);
    expect(await sent()).toHaveLength(0);
  });

  it("points at the field to fix", async () => {
    expect(await save({ title: "" })).toMatchObject({ field: "title" });
    expect(await save({ scheduledFor: "2020-01-01T10:00" })).toMatchObject({ field: "scheduledFor" });
  });

  it("keeps the picked time on a draft, which doesn't go out at it", async () => {
    const scheduledFor = toLocalInput(new Date(Date.now() + 3 * 86400_000), a.team.timezone);
    await expect(save({ intent: "draft", scheduledFor })).rejects.toThrow("done=draft");
    const [row] = await saved();
    expect(row.status).toBe("draft");
    expect(toLocalInput(row.scheduledFor!, a.team.timezone)).toBe(scheduledFor);
  });

  it("refuses another team's page, event and message", async () => {
    await expect(save({ teamId: b.team.id })).rejects.toThrow("Only captains");
    const rsvp = { kind: "rsvp", matchId: b.matches[0].id, intent: "send" };
    await expect(save(rsvp)).rejects.toThrow();
    await expect(save({ ...rsvp, reviewed: "1" })).rejects.toThrow();
    const [theirs] = await db.insert(broadcast).values({ teamId: b.team.id, kind: "announcement", title: "Theirs", body: "", channels: ["email"] }).returning();
    await expect(save({ broadcastId: theirs.id, intent: "send", reviewed: "1" })).rejects.toThrow("can't be edited");
    expect(await sent()).toHaveLength(0);
  });

  it("puts Review first in the form, so it's what Return presses", () => {
    const html = renderToStaticMarkup(
      createElement(Composer, { teamId: "t", kind: "announcement", draft: null, events: [], channels: ["email"], reach: { sms: 1, email: 2 }, zone: "ET", closeHref: "/", startInReview: false }),
    );
    const first = html.match(/<button(?![^>]*type="button")[^>]*>/)![0];
    expect(first).toContain("data-review");
    expect(html).not.toContain('name="reviewed"');
  });
});

describe("undoing a captain's entry", () => {
  const answer = async (personId: string) =>
    (await db.select().from(availability).where(and(eq(availability.matchId, a.matches[0].id), eq(availability.personId, personId))))[0] ?? null;

  it("takes it back, once, for that team only", async () => {
    const p = a.players[0];
    const fd = new FormData();
    for (const [k, v] of Object.entries({ teamId: a.team.id, matchId: a.matches[0].id, personId: p.id, response: "no" })) fd.set(k, v);
    const { eventId } = (await captainSetAnswerAction(fd))!;
    expect((await answer(p.id))?.response).toBe("no");

    // The other team's captain, naming their own team or this one.
    auth.teamId = b.team.id;
    await expect(undoAnswerAction(a.team.id, eventId!)).rejects.toThrow("Only captains");
    await expect(undoAnswerAction(b.team.id, eventId!)).rejects.toThrow("isn't on this team");
    expect((await answer(p.id))?.response).toBe("no");

    auth.teamId = a.team.id;
    expect(await undoAnswerAction(a.team.id, "nonsense")).toMatchObject({ ok: false });
    expect(await undoAnswerAction(a.team.id, eventId!)).toMatchObject({ ok: true });
    expect(await answer(p.id)).toBeNull();
    expect(await undoAnswerAction(a.team.id, eventId!)).toMatchObject({ ok: false });
  });
});

describe("saying what happened", () => {
  it("only says sent for what a provider took", () => {
    expect(sendSummary({ outcomes: ["sent", "sent", "failed", "unknown"], unreachable: ["Ana"] })).toBe(
      "Sent to 2 players. 1 failed and can be sent again. 1 unconfirmed, so check with them before sending again. Couldn't reach Ana",
    );
    expect(sendSummary({ outcomes: ["outbox"], unreachable: [] })).toBe("Simulated for 1 player, so nothing really went out");
    expect(sendSummary({ outcomes: [], unreachable: [] })).toBe("");
  });

  it("names times with the team's zone, across a clock change", () => {
    const tz = "America/New_York";
    const now = new Date("2027-03-13T17:00:00Z");
    expect(sendWhen(new Date("2027-03-13T23:30:00Z"), tz, now)).toBe("today at 6:30 PM ET");
    expect(sendWhen(new Date("2027-03-14T22:30:00Z"), tz, now)).toBe("tomorrow at 6:30 PM ET");
    expect(sendWhen(new Date("2027-03-15T22:30:00Z"), tz, now)).toBe("Monday at 6:30 PM ET");
    expect(sendWhen(new Date("2027-03-22T22:30:00Z"), tz, now)).toBe("Monday, March 22 at 6:30 PM ET");
    expect(timeRange(new Date("2027-01-09T00:30:00Z"), new Date("2027-01-09T02:30:00Z"), tz)).toBe("7:30–9:30 PM");
    expect(timeRange(new Date("2027-01-09T16:30:00Z"), new Date("2027-01-09T18:00:00Z"), tz)).toBe("11:30 AM–1:00 PM");
    expect(timeRange(new Date("2027-01-09T00:30:00Z"), null, tz)).toBe("7:30 PM");
  });

  it("says why someone can't play, exactly when they can't", () => {
    const ok = { ntrp: 3, ratingType: "C", eligibilityStatus: "normal" as const, onTennisLink: true, ustaExpires: null };
    const opts = { teamLevel: 3, matchDate: "2027-01-08" };
    expect(eligibilityProblem(ok, opts)).toBeNull();
    for (const [change, reason] of [
      [{ onTennisLink: false }, /TennisLink/],
      [{ ustaExpires: "2027-01-01" }, /expires 2027-01-01/],
      [{ ntrp: 4.5 }, /./],
    ] as const) {
      expect(eligibilityProblem({ ...ok, ...change }, opts)).toMatch(reason);
      expect(isCandidateEligible({ ...ok, ...change }, opts)).toBe(false);
    }
  });
});
