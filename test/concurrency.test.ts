import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, sql } from "drizzle-orm";
import { createTestDb } from "./db";
import type { DB } from "@/db";
import {
  availability,
  availabilityEvent,
  delivery,
  lineup,
  lineupDraft,
  lineupNotice,
  lineupSlot,
  match,
  membership,
} from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import { handleInboundSms, recordResponse, setSlotConfirmation } from "@/lib/availability";
import {
  LineupConflictError,
  STALE_DRAFT_ERROR,
  STALE_LINEUP_ERROR,
  STALE_REVIEW_ERROR,
  lineupReviewKey,
  loadMatchContext,
  publishLineup,
  saveLineup,
  saveLineupDraft,
} from "@/lib/lineup-service";
import { suggestLineup, type Slots } from "@/lib/lineup";
import { ymd } from "@/lib/time";
import { saveLineupAction } from "@/app/actions";

const auth = vi.hoisted(() => ({
  email: "captain@example.com",
  revalidatePath: vi.fn(),
}));
let db: DB;

vi.mock("@/db", () => ({ getDb: async () => db }));
vi.mock("next/cache", () => ({ revalidatePath: auth.revalidatePath }));
vi.mock("@/lib/auth", () => ({
  requireCaptain: async (teamId: string) => {
    const [cap] = await db
      .select({ personId: membership.personId })
      .from(membership)
      .where(and(eq(membership.teamId, teamId), eq(membership.role, "captain"), eq(membership.active, true)))
      .limit(1);
    if (!cap) throw new Error("Only captains can do that.");
    return { id: cap.personId, email: auth.email };
  },
}));

const clean = (s: Slots): Record<string, string> =>
  Object.fromEntries(Object.entries(s).filter((e): e is [string, string] => !!e[1]));
const now = new Date("2027-01-01T12:00:00Z");

let seed: Awaited<ReturnType<typeof seedNct>>;
let other: Awaited<ReturnType<typeof seedNct>>;

async function everyoneSaysYes(matchId: string) {
  for (const p of seed.players) {
    await recordResponse(db, { matchId, personId: p.id, response: "yes", source: "web" });
  }
}

async function suggestedSlots(matchId: string) {
  const ctx = (await loadMatchContext(db, matchId))!;
  const slots = suggestLineup({
    format: ctx.format,
    teamLevel: ctx.team.level,
    matchDate: ymd(ctx.match.startsAt, ctx.team.timezone),
    candidates: ctx.candidates,
  });
  const sub = ctx.candidates.find(
    (c) => !Object.values(slots).includes(c.personId) && c.ntrp! <= 3 && c.onTennisLink && c.ustaExpires! > "2027-01-08",
  )!;
  return { ctx, slots, sub };
}

beforeEach(async () => {
  db = (await createTestDb()) as DB;
  seed = await seedNct(db);
  other = await seedNct(db, { captainEmail: "other@example.com", captainPhone: "+18605550199" });
  auth.revalidatePath.mockReset();
});

afterEach(async () => {
  await (db as unknown as { $client: { close: () => Promise<void> } }).$client.close();
});

describe("concurrent and stale lineup edits", () => {
  it("rechecks the reviewed roster and event even when the lineup revision hasn't moved", async () => {
    const m = seed.matches[0];
    await everyoneSaysYes(m.id);
    const { ctx, slots, sub } = await suggestedSlots(m.id);
    const opts = { expectedRevision: 0, expectedReview: lineupReviewKey(ctx), now };
    await db.update(membership).set({ active: false }).where(eq(membership.personId, sub.personId));
    expect(await publishLineup(db, m.id, slots, opts)).toMatchObject({ ok: false, errors: [{ message: STALE_REVIEW_ERROR }] });
    const updated = (await loadMatchContext(db, m.id))!;
    await db.update(match).set({ status: "cancelled" }).where(eq(match.id, m.id));
    expect(await publishLineup(db, m.id, slots, { ...opts, expectedReview: lineupReviewKey(updated) }))
      .toMatchObject({ ok: false, errors: [{ message: expect.stringContaining("cancelled") }] });
    expect(await db.select().from(lineupNotice)).toHaveLength(0);
    expect(await db.select().from(lineup)).toHaveLength(0);
  });

  it("rejects foreign players and invalid positions when creating and updating named drafts", async () => {
    const m = seed.matches[0];
    const draft = await saveLineupDraft(db, seed.team.id, m.id, null, {}, { name: "B" });
    for (const id of [null, draft.id]) {
      for (const slots of [{ "S1-1": other.players[0].id }, { "X-42": seed.players[0].id }]) {
        await expect(saveLineupDraft(db, seed.team.id, m.id, id, slots)).rejects.toThrow(LineupConflictError);
      }
    }
    expect(await db.select().from(lineupDraft)).toMatchObject([{ slots: {}, revision: 1 }]);
  });

  it("rejects stale working-lineup saves and publishes when a co-captain saves first", async () => {
    const m = seed.matches[0];
    await everyoneSaysYes(m.id);
    const { slots, sub } = await suggestedSlots(m.id);
    const altSlots = { ...slots, "D3-2": sub.personId };

    // Both captains open the unpublished lineup at revision 0.
    const saved = await saveLineup(db, m.id, slots, { expectedRevision: 0, teamId: seed.team.id, now });
    expect(saved.revision).toBe(1);

    // Co-captain B tries to save over revision 0 -> rejected.
    await expect(
      saveLineup(db, m.id, altSlots, { expectedRevision: 0, teamId: seed.team.id, now }),
    ).rejects.toThrow(LineupConflictError);

    // Co-captain B tries to publish from stale revision 0 -> rejected, nothing sent.
    const stalePub = await publishLineup(db, m.id, altSlots, { expectedRevision: 0, teamId: seed.team.id, now });
    expect(stalePub).toMatchObject({ ok: false, conflict: true, errors: [{ message: STALE_LINEUP_ERROR }] });
    expect((await loadMatchContext(db, m.id))!.slots).toEqual(clean(slots));
    expect((await loadMatchContext(db, m.id))!.lineup?.publishedAt).toBeNull();
    expect(await db.select().from(delivery)).toHaveLength(0);

    // Reloading to revision 1 lets the publish succeed.
    const okPub = await publishLineup(db, m.id, altSlots, { expectedRevision: 1, teamId: seed.team.id, now });
    expect(okPub).toMatchObject({ ok: true, version: 1, revision: 2 });
  });

  it("rejects a stale publish after a co-captain publishes v2, preserving v2 and confirmations", async () => {
    const m = seed.matches[0];
    await everyoneSaysYes(m.id);
    const { slots, sub } = await suggestedSlots(m.id);

    const v1 = await publishLineup(db, m.id, slots, { expectedRevision: 0, teamId: seed.team.id, now });
    expect(v1.ok).toBe(true);
    if (!v1.ok) return;
    expect(v1.revision).toBe(1);

    // S1 confirms on v1.
    const s1Id = slots["S1-1"]!;
    await setSlotConfirmation(db, m.id, s1Id, "confirmed", "web");

    // Co-captain A moves S1 -> S2 (swapping S1/S2) and publishes v2 from revision 1.
    const v2Slots = { ...slots, "S1-1": slots["S2-1"], "S2-1": s1Id };
    const v2 = await publishLineup(db, m.id, v2Slots, { expectedRevision: v1.revision, teamId: seed.team.id, now });
    expect(v2.ok).toBe(true);
    if (!v2.ok) return;
    expect(v2.version).toBe(2);
    expect(v2.revision).toBe(2);

    // Co-captain B was still viewing v1 (revision 1) and tries to publish a different lineup.
    const deliveriesBefore = (await db.select().from(delivery)).length;
    const stale = await publishLineup(
      db,
      m.id,
      { ...slots, "D3-2": sub.personId },
      { expectedRevision: v1.revision, teamId: seed.team.id, now },
    );
    expect(stale).toMatchObject({ ok: false, conflict: true, errors: [{ message: STALE_LINEUP_ERROR }] });
    expect((await db.select().from(delivery)).length).toBe(deliveriesBefore);

    // v2 and S1's preserved confirmation at S2 are untouched.
    const after = (await loadMatchContext(db, m.id))!;
    expect(after.lineup?.version).toBe(2);
    expect(after.lineup?.revision).toBe(2);
    expect(after.slots).toEqual(clean(v2Slots));
    expect(after.slotRows.find((r) => r.personId === s1Id)).toMatchObject({ line: "S2", confirmation: "confirmed" });
  });

  it("lets only one of two simultaneous publishes with the same expectedRevision succeed without losing confirmations", async () => {
    const m = seed.matches[0];
    await everyoneSaysYes(m.id);
    const { slots, sub } = await suggestedSlots(m.id);

    const v1 = await publishLineup(db, m.id, slots, { expectedRevision: 0, now });
    if (!v1.ok) throw new Error("v1 publish failed");
    const s1Id = slots["S1-1"]!;
    await setSlotConfirmation(db, m.id, s1Id, "confirmed", "web");

    const swapA = { ...slots, "S1-1": slots["S2-1"], "S2-1": s1Id };
    const swapB = { ...slots, "D3-2": sub.personId };
    const [a, b] = await Promise.all([
      publishLineup(db, m.id, swapA, { expectedRevision: v1.revision, now }),
      publishLineup(db, m.id, swapB, { expectedRevision: v1.revision, now }),
    ]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    const winner = a.ok ? swapA : swapB;

    const after = (await loadMatchContext(db, m.id))!;
    expect(after.lineup?.version).toBe(2);
    expect(after.slots).toEqual(clean(winner));
    expect(after.slotRows.find((r) => r.personId === s1Id)?.confirmation).toBe("confirmed");
    const v2Notices = await db.select().from(lineupNotice).where(eq(lineupNotice.version, 2));
    expect(v2Notices.length).toBeGreaterThan(0);
    expect(await db.select().from(lineupNotice).where(eq(lineupNotice.version, 3))).toHaveLength(0);
  });

  it("preserves a player confirmation that runs concurrently with a publish moving their line", async () => {
    const m = seed.matches[0];
    await everyoneSaysYes(m.id);
    const { slots } = await suggestedSlots(m.id);

    const v1 = await publishLineup(db, m.id, slots, { expectedRevision: 0, now });
    if (!v1.ok) throw new Error("v1 publish failed");
    const s1Id = slots["S1-1"]!;
    const moved = { ...slots, "S1-1": slots["S2-1"], "S2-1": s1Id };

    const [pub, conf] = await Promise.all([
      publishLineup(db, m.id, moved, { expectedRevision: v1.revision, now }),
      setSlotConfirmation(db, m.id, s1Id, "confirmed", "web"),
    ]);
    expect(pub.ok).toBe(true);
    expect(conf).not.toBeNull();

    const after = (await loadMatchContext(db, m.id))!;
    expect(after.lineup?.version).toBe(2);
    expect(after.slotRows.find((r) => r.personId === s1Id)).toMatchObject({ line: "S2", confirmation: "confirmed" });
  });

  it("stays consistent when a player drops out concurrently with publish", async () => {
    const m = seed.matches[0];
    await everyoneSaysYes(m.id);
    const { slots } = await suggestedSlots(m.id);
    const targetId = slots["S1-1"]!;

    const [pub, drop] = await Promise.all([
      publishLineup(db, m.id, slots, { expectedRevision: 0, now }),
      recordResponse(db, { matchId: m.id, personId: targetId, response: "no", source: "web" }),
    ]);
    expect(drop.changed).toBe(true);
    const [ans] = await db
      .select()
      .from(availability)
      .where(and(eq(availability.matchId, m.id), eq(availability.personId, targetId)));
    expect(ans.response).toBe("no");

    if (pub.ok) {
      // Publish committed first, so the dropout must have marked the published slot declined and alerted the captain.
      const [slot] = await db.select().from(lineupSlot).where(eq(lineupSlot.personId, targetId));
      expect(slot.confirmation).toBe("declined");
      const alerts = await db.select().from(delivery).where(eq(delivery.kind, "captain-alert"));
      expect(alerts).toHaveLength(1);
    } else {
      // Dropout committed first, so publish must have refused with the "can't play" rule error.
      expect(pub.errors.some((e) => e.message.includes("can't play"))).toBe(true);
      expect(await db.select().from(lineup).where(eq(lineup.matchId, m.id))).toHaveLength(0);
    }
  });

  it("rejects stale or deleted what-if draft saves", async () => {
    const m = seed.matches[0];
    await everyoneSaysYes(m.id);
    const { slots, sub } = await suggestedSlots(m.id);
    const [draft] = await db.insert(lineupDraft).values({ matchId: m.id, name: "Plan B", slots: clean(slots) }).returning();
    expect(draft.revision).toBe(1);

    const updated = await saveLineupDraft(db, seed.team.id, m.id, draft.id, { ...slots, "D3-2": sub.personId }, { expectedRevision: 1, now });
    expect(updated.revision).toBe(2);

    await expect(
      saveLineupDraft(db, seed.team.id, m.id, draft.id, slots, { expectedRevision: 1, now }),
    ).rejects.toThrow(STALE_DRAFT_ERROR);

    await db.delete(lineupDraft).where(eq(lineupDraft.id, draft.id));
    await expect(
      saveLineupDraft(db, seed.team.id, m.id, draft.id, slots, { expectedRevision: 2, now }),
    ).rejects.toThrow(/deleted/i);
  });

  it("enforces cross-team isolation on lineup and draft mutations", async () => {
    const otherMatch = other.matches[0];
    const [otherDraft] = await db
      .insert(lineupDraft)
      .values({ matchId: otherMatch.id, name: "Other draft", slots: {} })
      .returning();

    await expect(saveLineup(db, otherMatch.id, {}, { teamId: seed.team.id })).rejects.toThrow(/isn't on this team/);
    await expect(publishLineup(db, otherMatch.id, {}, { teamId: seed.team.id })).rejects.toThrow(/isn't on this team/);
    await expect(saveLineupDraft(db, seed.team.id, otherMatch.id, otherDraft.id, {})).rejects.toThrow(/isn't on this team/);

    const fd = new FormData();
    fd.set("teamId", seed.team.id);
    fd.set("matchId", otherMatch.id);
    fd.set("intent", "save");
    fd.set("lineupRevision", "0");
    expect(await saveLineupAction(undefined, fd)).toEqual({ error: "Lineups are only for matches" });
  });

  it("saveLineupAction rejects stale or missing revisions without revalidating away unsaved edits", async () => {
    const m = seed.matches[0];
    await everyoneSaysYes(m.id);
    const { slots, sub } = await suggestedSlots(m.id);

    const makeForm = (intent: string, s: Slots, rev?: string) => {
      const fd = new FormData();
      fd.set("teamId", seed.team.id);
      fd.set("matchId", m.id);
      fd.set("intent", intent);
      if (rev !== undefined) fd.set("lineupRevision", rev);
      for (const [k, v] of Object.entries(s)) if (v) fd.set(`slot:${k}`, v);
      return fd;
    };

    // Missing revision is rejected safely.
    expect(await saveLineupAction(undefined, makeForm("save", slots))).toEqual({ error: STALE_LINEUP_ERROR });
    expect(auth.revalidatePath).not.toHaveBeenCalled();

    // Captain A saves revision 0 -> 1.
    const r1 = await saveLineupAction(undefined, makeForm("save", slots, "0"));
    expect(r1?.message).toMatch(/Lineup saved/);
    expect(auth.revalidatePath).toHaveBeenCalledTimes(1);

    // Captain B submits stale revision 0 -> rejected and does NOT revalidatePath.
    auth.revalidatePath.mockReset();
    const staleSave = await saveLineupAction(undefined, makeForm("save", { ...slots, "D3-2": sub.personId }, "0"));
    expect(staleSave).toEqual({ error: STALE_LINEUP_ERROR });
    expect(auth.revalidatePath).not.toHaveBeenCalled();

    const stalePublish = await saveLineupAction(undefined, makeForm("publish", { ...slots, "D3-2": sub.personId }, "0"));
    expect(stalePublish).toEqual({ error: STALE_LINEUP_ERROR });
    expect(auth.revalidatePath).not.toHaveBeenCalled();
  });
});

describe("atomic RSVP history and lineup publication rollbacks", () => {
  async function installFailTrigger(table: string, event: "INSERT" | "UPDATE") {
    const fn = `fail_${table}_${event.toLowerCase()}`;
    await db.execute(
      sql.raw(`
        CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger AS $$
        BEGIN
          RAISE EXCEPTION 'simulated ${table} ${event} failure';
        END;
        $$ LANGUAGE plpgsql
      `),
    );
    await db.execute(
      sql.raw(`
        CREATE TRIGGER ${fn}_trg BEFORE ${event} ON "${table}"
        FOR EACH ROW EXECUTE FUNCTION ${fn}()
      `),
    );
    return async () => {
      await db.execute(sql.raw(`DROP TRIGGER IF EXISTS ${fn}_trg ON "${table}"`));
      await db.execute(sql.raw(`DROP FUNCTION IF EXISTS ${fn}()`));
    };
  }

  it("rolls back availability when availability_event insert fails", async () => {
    const m = seed.matches[0];
    const p = seed.players[0];
    const cleanup = await installFailTrigger("availability_event", "INSERT");
    try {
      await expect(
        recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "web" }),
      ).rejects.toMatchObject({ cause: { message: "simulated availability_event INSERT failure" } });
    } finally {
      await cleanup();
    }
    expect(await db.select().from(availability).where(eq(availability.matchId, m.id))).toHaveLength(0);
    expect(await db.select().from(availabilityEvent).where(eq(availabilityEvent.matchId, m.id))).toHaveLength(0);
  });

  it("rolls back availability and history when marking a published slot declined fails", async () => {
    const m = seed.matches[0];
    await everyoneSaysYes(m.id);
    const { slots } = await suggestedSlots(m.id);
    await publishLineup(db, m.id, slots, now);
    const s1Id = slots["S1-1"]!;
    await setSlotConfirmation(db, m.id, s1Id, "confirmed", "web");

    const eventsBefore = (await db.select().from(availabilityEvent).where(eq(availabilityEvent.personId, s1Id))).length;
    const alertsBefore = (await db.select().from(delivery).where(eq(delivery.kind, "captain-alert"))).length;

    const cleanup = await installFailTrigger("lineup_slot", "UPDATE");
    try {
      await expect(
        recordResponse(db, { matchId: m.id, personId: s1Id, response: "no", source: "web" }),
      ).rejects.toMatchObject({ cause: { message: "simulated lineup_slot UPDATE failure" } });
    } finally {
      await cleanup();
    }

    const [ans] = await db
      .select()
      .from(availability)
      .where(and(eq(availability.matchId, m.id), eq(availability.personId, s1Id)));
    expect(ans.response).toBe("yes");
    expect(await db.select().from(availabilityEvent).where(eq(availabilityEvent.personId, s1Id))).toHaveLength(eventsBefore);
    expect((await db.select().from(lineupSlot).where(eq(lineupSlot.personId, s1Id)))[0].confirmation).toBe("confirmed");
    expect(await db.select().from(delivery).where(eq(delivery.kind, "captain-alert"))).toHaveLength(alertsBefore);
  });

  it("rolls back slot confirmation when availability_event insert fails inside setSlotConfirmation", async () => {
    const m = seed.matches[0];
    await everyoneSaysYes(m.id);
    const { slots } = await suggestedSlots(m.id);
    await publishLineup(db, m.id, slots, now);
    const s1Id = slots["S1-1"]!;
    await setSlotConfirmation(db, m.id, s1Id, "confirmed", "web");

    const cleanup = await installFailTrigger("availability_event", "INSERT");
    try {
      await expect(setSlotConfirmation(db, m.id, s1Id, "declined", "web")).rejects.toMatchObject({
        cause: { message: "simulated availability_event INSERT failure" },
      });
    } finally {
      await cleanup();
    }

    expect((await db.select().from(lineupSlot).where(eq(lineupSlot.personId, s1Id)))[0].confirmation).toBe("confirmed");
    const [ans] = await db
      .select()
      .from(availability)
      .where(and(eq(availability.matchId, m.id), eq(availability.personId, s1Id)));
    expect(ans.response).toBe("yes");
    expect(await db.select().from(delivery).where(eq(delivery.kind, "captain-alert"))).toHaveLength(0);
  });

  it("rolls back lineup version and slots when lineup_notice insert fails during publish", async () => {
    const m = seed.matches[0];
    await everyoneSaysYes(m.id);
    const { slots } = await suggestedSlots(m.id);
    const deliveriesBefore = (await db.select().from(delivery)).length;

    const cleanup = await installFailTrigger("lineup_notice", "INSERT");
    try {
      await expect(publishLineup(db, m.id, slots, now)).rejects.toMatchObject({
        cause: { message: "simulated lineup_notice INSERT failure" },
      });
    } finally {
      await cleanup();
    }

    expect(await db.select().from(lineup).where(eq(lineup.matchId, m.id))).toHaveLength(0);
    expect(await db.select().from(lineupSlot)).toHaveLength(0);
    expect(await db.select().from(lineupNotice)).toHaveLength(0);
    expect((await db.select().from(delivery)).length).toBe(deliveriesBefore);
  });

  it("serializes concurrent recordResponse calls so history is exact and dropout alerts fire once", async () => {
    const m = seed.matches[0];
    await everyoneSaysYes(m.id);
    const { slots } = await suggestedSlots(m.id);
    await publishLineup(db, m.id, slots, now);
    const s1Id = slots["S1-1"]!;

    // Two concurrent identical "no" submissions should record one event and send one captain alert.
    const [r1, r2] = await Promise.all([
      recordResponse(db, { matchId: m.id, personId: s1Id, response: "no", source: "web" }),
      recordResponse(db, { matchId: m.id, personId: s1Id, response: "no", source: "web" }),
    ]);
    expect([r1.changed, r2.changed].sort()).toEqual([false, true]);
    const events = await db
      .select()
      .from(availabilityEvent)
      .where(and(eq(availabilityEvent.matchId, m.id), eq(availabilityEvent.personId, s1Id)))
      .orderBy(asc(availabilityEvent.createdAt));
    expect(events.map((e) => [e.previous, e.response])).toEqual([
      [null, "yes"],
      ["yes", "no"],
    ]);
    expect(await db.select().from(delivery).where(eq(delivery.kind, "captain-alert"))).toHaveLength(1);
  });
});

describe("dropout then re-confirm captain alerts", () => {
  it("alerts all active captains and co-captains when a dropped-out player re-confirms on the web", async () => {
    const m = seed.matches[0];
    await everyoneSaysYes(m.id);
    const { slots } = await suggestedSlots(m.id);

    // Promote an unused player to co-captain so we verify both captain and co-captain are alerted.
    const coCaptain = seed.players.find((p) => !Object.values(slots).includes(p.id))!;
    await db
      .update(membership)
      .set({ role: "co-captain" })
      .where(and(eq(membership.teamId, seed.team.id), eq(membership.personId, coCaptain.id)));

    await publishLineup(db, m.id, slots, now);
    const s1 = seed.players.find((p) => p.id === slots["S1-1"])!;

    // Normal first-time confirmation does NOT alert captains.
    const firstConfirm = await setSlotConfirmation(db, m.id, s1.id, "confirmed", "web");
    expect(firstConfirm).toEqual({ line: "S1", reconfirmed: false });
    expect(await db.select().from(delivery).where(eq(delivery.kind, "captain-alert"))).toHaveLength(0);

    // Player drops out -> alerts both captain and co-captain.
    await setSlotConfirmation(db, m.id, s1.id, "declined", "web");
    const afterDrop = await db.select().from(delivery).where(eq(delivery.kind, "captain-alert"));
    expect(afterDrop).toHaveLength(2);

    // Player re-confirms -> alerts both captain and co-captain, updates availability & history.
    const reconfirm = await setSlotConfirmation(db, m.id, s1.id, "confirmed", "web");
    expect(reconfirm).toEqual({ line: "S1", reconfirmed: true });
    const allAlerts = await db.select().from(delivery).where(eq(delivery.kind, "captain-alert"));
    expect(allAlerts).toHaveLength(4);
    const reconfirmAlerts = allAlerts.slice(2);
    expect(new Set(reconfirmAlerts.map((a) => a.personId))).toEqual(new Set([seed.captain.id, coCaptain.id]));
    for (const alert of reconfirmAlerts) {
      expect(alert.body).toContain(s1.name);
      expect(alert.body).toContain("S1");
      expect(alert.body).toMatch(/re-confirmed/i);
      expect(alert.body).toContain(`/teams/${seed.team.id}/lineup/${m.id}`);
    }

    const [ans] = await db
      .select()
      .from(availability)
      .where(and(eq(availability.matchId, m.id), eq(availability.personId, s1.id)));
    expect(ans.response).toBe("yes");
    const [slot] = await db.select().from(lineupSlot).where(eq(lineupSlot.personId, s1.id));
    expect(slot.confirmation).toBe("confirmed");

    // Clicking Confirm a second time is idempotent and sends no extra alert.
    const dup = await setSlotConfirmation(db, m.id, s1.id, "confirmed", "web");
    expect(dup).toEqual({ line: "S1", reconfirmed: false });
    expect(await db.select().from(delivery).where(eq(delivery.kind, "captain-alert"))).toHaveLength(4);
  });

  it("alerts captains when a player drops out via availability and re-confirms via lineup SMS", async () => {
    const m = seed.matches[0];
    await everyoneSaysYes(m.id);
    const { slots } = await suggestedSlots(m.id);
    await publishLineup(db, m.id, slots, now);
    const s1 = seed.players.find((p) => p.id === slots["S1-1"])!;

    // Drop out through availability (marks published slot declined and alerts captain).
    await recordResponse(db, { matchId: m.id, personId: s1.id, response: "no", source: "web" });
    expect(await db.select().from(delivery).where(eq(delivery.kind, "captain-alert"))).toHaveLength(1);

    // Re-confirm by replying Y to the lineup text.
    const reply = await handleInboundSms(db, s1.phone!, "Y", now);
    expect(reply).toMatch(/^Confirmed: S1.*captain has been told/i);
    const alerts = await db.select().from(delivery).where(eq(delivery.kind, "captain-alert"));
    expect(alerts).toHaveLength(2);
    expect(alerts[1].body).toContain(s1.name);
    expect(alerts[1].body).toMatch(/re-confirmed/i);
  });

  it("does not alert captains if the player was already replaced before trying to re-confirm", async () => {
    const m = seed.matches[0];
    await everyoneSaysYes(m.id);
    const { slots, sub } = await suggestedSlots(m.id);
    await publishLineup(db, m.id, slots, now);
    const s1 = seed.players.find((p) => p.id === slots["S1-1"])!;

    await setSlotConfirmation(db, m.id, s1.id, "declined", "web");
    expect(await db.select().from(delivery).where(eq(delivery.kind, "captain-alert"))).toHaveLength(1);

    // Captain replaces S1 with sub and publishes v2.
    const v2 = await publishLineup(db, m.id, { ...slots, "S1-1": sub.personId }, now);
    expect(v2.ok).toBe(true);

    // S1 tries to re-confirm -> no longer in lineup, no alert.
    expect(await setSlotConfirmation(db, m.id, s1.id, "confirmed", "web")).toBeNull();
    expect(await db.select().from(delivery).where(eq(delivery.kind, "captain-alert"))).toHaveLength(1);
  });
});
