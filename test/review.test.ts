// Nothing leaves the app until a captain has looked it over, and every entry
// point answers only to the captain of the team it names.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { createTestDb } from "./db";
import type { DB } from "@/db";
import { availability, broadcast, broadcastRecipient, delivery, match, membership } from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import { captainSetAnswerAction, pingAction, saveBroadcastAction, undoAnswerAction } from "@/app/actions";
import { Composer } from "@/app/teams/[teamId]/communications/composer";
import { eligibilityProblem, isCandidateEligible } from "@/lib/lineup";
import { sendSummary } from "@/lib/messaging/outcomes";
import { fromLocalInput, sendWhen, timeRange, toLocalInput } from "@/lib/time";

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
async function reviewed(values: Record<string, string> = {}) {
  const r = await save({ ...values, intent: "review" });
  if (!r?.review) throw new Error(r?.error ?? "Missing review");
  return { ...values, intent: r.review.intent, reviewed: r.review.key, submissionId: r.review.submissionId };
}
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

    expect(await save({ intent: "send", reviewed: "1" })).toMatchObject({ review: { changed: true } });
    await expect(save(await reviewed())).rejects.toThrow("done=sent-0-14-0-0-0");
    expect((await sent()).length).toBeGreaterThan(0);
  });

  it("asks for another look when a time turns a send into a schedule", async () => {
    const scheduledFor = toLocalInput(new Date(Date.now() + 3 * 86400_000), a.team.timezone);
    expect((await save({ intent: "send", reviewed: "1", scheduledFor }))!.review).toMatchObject({ intent: "schedule" });
    expect(await saved()).toHaveLength(0);
    await expect(save(await reviewed({ scheduledFor }))).rejects.toThrow("done=scheduled");
    expect(await saved()).toMatchObject([{ status: "scheduled" }]);
    expect(await sent()).toHaveLength(0);
  });

  it("won't send different content or to a different roster than the captain reviewed", async () => {
    const button = await reviewed();
    expect(await save({ ...button, body: "Court 6" })).toMatchObject({ review: { changed: true, body: "Court 6" } });
    await db.update(membership).set({ active: false }).where(eq(membership.personId, a.players[0].id));
    const next = await save(button);
    expect(next?.review?.changed).toBe(true);
    expect(next?.review?.recipients).toHaveLength(13);
    expect(await saved()).toHaveLength(0);
    expect(await sent()).toHaveLength(0);
  });

  it("one reviewed message and one reminder each go out once even on a double submission", async () => {
    const button = await reviewed();
    const results = await Promise.allSettled([save(button), save(button)]);
    expect(results.filter((r) => r.status === "rejected" && /done=sent-/.test(String(r.reason)))).toHaveLength(1);
    expect(results).toContainEqual(expect.objectContaining({ status: "fulfilled", value: { error: expect.stringContaining("Already submitted") } }));
    expect(await saved()).toHaveLength(1);
    expect(await sent()).toHaveLength(14);
    const [row] = await db.select().from(broadcastRecipient);
    const remind = () => pingAction(undefined, form({ broadcastId: row.broadcastId, reminder: `${row.id}:0` }));
    await Promise.all([remind(), remind()]);
    await remind();
    expect(await sent()).toHaveLength(15);
    expect((await sent()).at(-1)?.personId).toBe(row.personId);
  });

  it("names the RSVP event and never schedules a request for a cancelled or finished event", async () => {
    const at = new Date(Date.now() + 86400_000);
    const event = a.matches[0];
    await db.update(match).set({ startsAt: at }).where(eq(match.id, event.id));
    const input = { kind: "rsvp", matchId: event.id };
    const button = await reviewed(input);
    expect((await save(input))?.review?.event).toContain(event.opponent);
    const after = toLocalInput(new Date(at.getTime() + 60_000), a.team.timezone);
    expect((await save({ ...input, scheduledFor: after }))?.field).toBe("scheduledFor");
    await db.update(match).set({ status: "cancelled" }).where(eq(match.id, event.id));
    expect((await save(button))?.field).toBe("matchId");
    expect(await sent()).toHaveLength(0);
  });

  it("keeps survey choices visible and rejects duplicates and silently truncated lists", async () => {
    const input = { kind: "survey", options: "Monday\nTuesday" };
    expect((await save(input))?.review?.options).toEqual(["Monday", "Tuesday"]);
    expect((await save({ ...input, options: "A\nA" }))?.field).toBe("options");
    expect((await save({ ...input, options: "1\n2\n3\n4\n5\n6\n7\n8\n9" }))?.field).toBe("options");
  });

  it("points at the field to fix", async () => {
    // Clocks skip this time. Saving the draft without it would lose what the captain picked.
    expect(await save({ intent: "draft", scheduledFor: "2027-03-14T02:30" })).toMatchObject({ field: "scheduledFor" });
    expect(await saved()).toHaveLength(0);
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
    expect(await save({ broadcastId: theirs.id, intent: "draft", title: "Hijacked", updatedAt: theirs.updatedAt.toISOString() }))
      .toMatchObject({ error: expect.stringContaining("changed or was already sent") });
    expect((await db.select().from(broadcast).where(eq(broadcast.id, theirs.id)))[0].title).toBe("Theirs");
    expect(await sent()).toHaveLength(0);
  });

  it("refuses to save or send over a newer draft, and says when there's one to look at", async () => {
    await expect(save({ intent: "draft", title: "Draft v1" })).rejects.toThrow("done=draft");
    const [v1] = await saved();
    const old = { broadcastId: v1.id, updatedAt: v1.updatedAt.toISOString() };
    const button = await reviewed({ ...old, title: "Mine" });
    await db.update(broadcast).set({ title: "Draft v2", updatedAt: new Date(v1.updatedAt.getTime() + 1) });

    vi.mocked(revalidatePath).mockClear();
    const refused = { error: "Nothing was saved or sent because the message changed first" };
    expect(await save({ ...old, intent: "draft", title: "Mine" })).toEqual(refused);
    expect(await save(button)).toEqual(refused);
    expect(revalidatePath).toHaveBeenCalledTimes(2);
    expect(await saved()).toMatchObject([{ title: "Draft v2", status: "draft" }]);
    expect(await sent()).toHaveLength(0);

    await db.update(broadcast).set({ status: "sent" });
    expect(await save({ ...old, intent: "draft", title: "Mine" })).toMatchObject({ error: expect.stringContaining("already sent") });
    expect(revalidatePath).toHaveBeenCalledTimes(2);
  });

  it("won't silently choose the next event if the RSVP draft's event is gone", () => {
    const html = renderToStaticMarkup(createElement(Composer, {
      teamId: "t", kind: "rsvp", events: [{ id: "next", label: "Another event" }],
      draft: { id: "b", matchId: "gone", title: "RSVP", updatedAt: "", body: "", scheduled: false,
        scheduledFor: "", options: "", includeSchedule: false },
      channels: ["email"], reach: { sms: 1, email: 2 }, zone: "ET", closeHref: "/", startInReview: false,
    }));
    expect(html).toMatch(/<option value=""[^>]*selected[^>]*>Choose another event/);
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
    expect(fromLocalInput("2027-03-14T02:30", tz)).toBeNull();
    expect(fromLocalInput("2027-02-29T13:00", tz)).toBeNull();
    expect(fromLocalInput("2027-03-14T03:30", tz)?.toISOString()).toBe("2027-03-14T07:30:00.000Z");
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
