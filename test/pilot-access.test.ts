import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "./db";
import { seedNct } from "@/db/seed-data";
import { loginToken, match, membership, person, session, team } from "@/db/schema";
import { captainOrRedirect, confirmSupabaseLogin, consumeLoginToken, getCurrentUser, requireCaptain } from "@/lib/auth";
import { hashToken } from "@/lib/tokens";
import { canEditContact, hasPlaceholderName, importRoster, rosterTeams } from "@/lib/people";
import { personOnTeam } from "@/lib/guards";
import { addPlayerAction, addRosterAction, addScheduleAction, createEventAction, createTeamAction, loadSampleTeamAction, runSchedulerAction, saveMyNameAction, simulateSmsAction, updateMemberAction } from "@/app/actions";
import { GET as exportRoster } from "@/app/teams/[teamId]/roster/export/route";

const auth = vi.hoisted(() => ({
  id: "11111111-1111-4111-8111-111111111111",
  email: "captain@example.com",
  signOut: vi.fn(),
}));
let db: Awaited<ReturnType<typeof createTestDb>>;
vi.mock("@/db", () => ({ getDb: async () => db }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "cookie" }) }) }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseForRequest: async () => ({
    auth: {
      getClaims: async () => ({ data: { claims: { sub: auth.id, email: auth.email } } }),
      verifyOtp: async () => ({ data: { user: { id: auth.id, email: auth.email } } }),
      signOut: auth.signOut,
    },
  }),
}));

/** What the roster page asks before it offers contact fields. */
const canEdit = async (teamId: string, p: typeof person.$inferSelect) =>
  canEditContact(p, (await rosterTeams(db, teamId)).get(p.id) ?? [], teamId);

beforeEach(async () => {
  db = await createTestDb();
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("TRUSTED_LOGIN_EMAILS", auth.email);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "test");
  vi.stubEnv("AUTH_PROVIDER", undefined);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  await db.$client.close();
});

describe("pilot access", () => {
  it("revokes reads, export and actions on just the deactivated team during a session", async () => {
    const { captain, team: a } = await seedNct(db);
    const { team: b } = await seedNct(db, { captainId: captain.id, players: [] });
    const mine = and(eq(membership.personId, captain.id), eq(membership.teamId, a.id));
    await db.update(membership).set({ role: "co-captain" }).where(mine);
    expect((await requireCaptain(a.id)).id).toBe(captain.id);
    expect((await captainOrRedirect(a.id)).id).toBe(captain.id);
    await db.update(membership).set({ active: false }).where(mine);
    await expect(requireCaptain(a.id)).rejects.toThrow(/captains/);
    await expect(captainOrRedirect(a.id)).rejects.toThrow(/404/);
    const response = await exportRoster(new Request("https://example.com"), { params: Promise.resolve({ teamId: a.id }) });
    expect(response.status).toBe(404);
    expect((await requireCaptain(b.id)).id).toBe(captain.id);
    expect((await captainOrRedirect(b.id)).id).toBe(captain.id);
    await importRoster(db, a.id, [captain]);
    expect((await personOnTeam(db, a.id, captain.id)).active).toBe(false);
  });

  it("cannot run Outbox actions directly, even as an invited admin", async () => {
    await seedNct(db);
    vi.stubEnv("ENABLE_OUTBOX", "1");
    vi.stubEnv("OUTBOX_ADMIN_EMAILS", auth.email);
    expect(await getCurrentUser()).toMatchObject({ email: auth.email });
    await expect(simulateSmsAction(undefined, new FormData())).rejects.toThrow("Not available");
    await expect(runSchedulerAction()).rejects.toThrow("Not available");
    await expect(loadSampleTeamAction()).rejects.toThrow("Not available");
  });

  it("checks the verified email before reusing a linked account or accepting a sign-in link", async () => {
    const { captain } = await seedNct(db);
    expect((await getCurrentUser())?.id).toBe(captain.id);
    vi.stubEnv("TRUSTED_LOGIN_EMAILS", "other@example.com");
    expect(await getCurrentUser()).toBeNull();
    expect(await confirmSupabaseLogin("test")).toBe(false);
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("also closes existing legacy sessions and links while preserving the separate demo session", async () => {
    vi.stubEnv("AUTH_PROVIDER", "legacy");
    const { captain } = await seedNct(db);
    const expiresAt = new Date(Date.now() + 60_000);
    await db.insert(session).values({ personId: captain.id, tokenHash: hashToken("cookie"), expiresAt });
    await db.insert(loginToken).values({ email: auth.email, tokenHash: hashToken("link"), expiresAt });
    expect((await getCurrentUser())?.id).toBe(captain.id);
    vi.stubEnv("TRUSTED_LOGIN_EMAILS", "");
    expect(await getCurrentUser()).toBeNull();
    expect(await consumeLoginToken("link")).toBe(false);
    await db.update(person).set({ demo: true }).where(eq(person.id, captain.id));
    expect((await getCurrentUser())?.demo).toBe(true);
  });
});

describe("roster contacts", () => {
  const get = async (id: string) => (await db.select().from(person).where(eq(person.id, id)))[0];
  const edit = async (teamId: string, personId: string) => {
    const fd = new FormData();
    for (const [key, value] of Object.entries({
      teamId, personId, email: "edited@example.com", phone: "8605550199", channel: "email",
      statusNote: "Available", active: "on", role: "player", ntrp: "3.0",
    })) fd.set(key, value);
    return updateMemberAction(undefined, fd);
  };

  it("does not lock a team out by demoting its last active captain", async () => {
    const { team, captain } = await seedNct(db);
    expect(await edit(team.id, captain.id)).toMatchObject({ error: /another active player/ });
    expect((await requireCaptain(team.id)).id).toBe(captain.id);
    expect((await get(captain.id)).email).toBe(captain.email);
  });

  it("changes a player's access only when the captain did, even from a form that was open before", async () => {
    const { team, players } = await seedNct(db);
    const personId = players[0].id;
    const mine = and(eq(membership.teamId, team.id), eq(membership.personId, personId));
    const access = async () => (await db.select({ role: membership.role, active: membership.active, statusNote: membership.statusNote }).from(membership).where(mine))[0];
    // Opened while they were an active co-captain. Someone has demoted and removed them since.
    const open = { teamId: team.id, personId, ntrp: "3.0", roleWas: "co-captain", activeWas: "on" };
    await db.update(membership).set({ role: "player", active: false }).where(mine);

    await updateMemberAction(undefined, form({ ...open, role: "co-captain", active: "on", statusNote: "Back Tuesday" }));
    expect(await access()).toEqual({ role: "player", active: false, statusNote: "Back Tuesday" });
    await updateMemberAction(undefined, form({ ...open, role: "captain", active: "on" }));
    expect(await access()).toMatchObject({ role: "captain", active: false });
    await updateMemberAction(undefined, form({ ...open, roleWas: "captain", activeWas: "off", role: "captain", active: "on" }));
    expect(await access()).toMatchObject({ role: "captain", active: true });
    await updateMemberAction(undefined, form({ ...open, roleWas: "captain", role: "player" }));
    expect(await access()).toMatchObject({ role: "player", active: false });
  });

  it("rolls back an entire import on a database error", async () => {
    const { team } = await seedNct(db, { players: [] });
    const row = { name: "Test", phone: null, email: null, ntrp: null, ratingType: null };
    await expect(importRoster(db, team.id, [row, { ...row, name: "invalid\0name" }])).rejects.toThrow();
    expect(await db.select().from(membership)).toHaveLength(1);
    expect(await db.select().from(person)).toHaveLength(1);
  });

  it("preserves contact details even for forged edits, inactive second memberships and repeat imports", async () => {
    const { team: a, players: [p] } = await seedNct(db);
    const { team: b } = await seedNct(db, { players: [], captainEmail: "b@example.com", captainPhone: "+18605550198" });
    expect(await canEdit(a.id, p)).toBe(true);
    await expect(edit(b.id, p.id)).rejects.toThrow(/captains/);
    await importRoster(db, b.id, [p]);
    await db.update(membership).set({ active: false }).where(eq(membership.teamId, b.id));
    expect(await canEdit(a.id, p)).toBe(false);
    await edit(a.id, p.id);
    expect(await get(p.id)).toMatchObject({ phone: p.phone, email: p.email, channel: p.channel });
    expect((await personOnTeam(db, a.id, p.id)).statusNote).toBe("Available");
    expect((await personOnTeam(db, b.id, p.id)).statusNote).toBeNull();
    await db.update(person).set({ email: null }).where(eq(person.id, p.id));
    await importRoster(db, a.id, [p]);
    expect((await get(p.id)).email).toBeNull();
  });

  it("rejects partial and conflicting cross-team matches without altering or attaching the player", async () => {
    const { team: a, players: [p, q] } = await seedNct(db);
    const { team: b, captain: other } = await seedNct(db, { players: [], captainEmail: "b@example.com", captainPhone: "+18605550198" });
    await expect(edit(a.id, other.id))
      .rejects.toThrow(/isn't on this team/);
    const result = await importRoster(db, b.id, [{ ...p, email: null }, { ...p, phone: q.phone }, { ...p, phone: "+18605550199" }]);
    expect(result).toEqual({ added: 0, updated: 0, conflicts: 3 });
    await expect(personOnTeam(db, b.id, p.id)).rejects.toThrow(/isn't on this team/);
    expect(await get(p.id)).toEqual(p);
  });

  it("keeps an unshared player's contact editable and protects a linked account", async () => {
    const { team, players: [p, q] } = await seedNct(db);
    await edit(team.id, p.id);
    expect(await get(p.id)).toMatchObject({ phone: "+18605550199", email: "edited@example.com", channel: "email" });
    await db.update(person).set({ authUserId: "22222222-2222-4222-8222-222222222222" }).where(eq(person.id, q.id));
    await edit(team.id, q.id);
    expect(await get(q.id)).toMatchObject({ phone: q.phone, email: q.email, channel: q.channel });
  });
});

describe("own name", () => {
  it("renames only the signed-in person, whatever IDs the form carries", async () => {
    const { captain, players } = await seedNct(db);
    await db.update(person).set({ name: "captain" }).where(eq(person.id, captain.id));
    const get = async (id: string) => (await db.select().from(person).where(eq(person.id, id)))[0];
    expect(hasPlaceholderName(await get(captain.id))).toBe(true);

    const blank = new FormData();
    blank.set("name", "   ");
    expect(await saveMyNameAction(undefined, blank)).toEqual({ error: "Enter your name." });

    const fd = new FormData();
    fd.set("name", "  Pat Captain ");
    fd.set("personId", players[0].id);
    expect(await saveMyNameAction(undefined, fd)).toEqual({ message: "Thanks, Pat Captain" });
    expect((await get(captain.id)).name).toBe("Pat Captain");
    expect((await get(players[0].id)).name).toBe(players[0].name);
    expect(hasPlaceholderName(await get(captain.id))).toBe(false);

    // A real name can still be corrected later (from Preferences).
    const fix = new FormData();
    fix.set("name", "Patricia Captain");
    expect(await saveMyNameAction(undefined, fix)).toEqual({ message: "Name updated to Patricia Captain" });
    expect((await get(captain.id)).name).toBe("Patricia Captain");
    expect((await get(players[0].id)).name).toBe(players[0].name);
  });

  it("requires a signed-in, invited user", async () => {
    await seedNct(db);
    vi.stubEnv("TRUSTED_LOGIN_EMAILS", "other@example.com");
    const fd = new FormData();
    fd.set("name", "Someone");
    await expect(saveMyNameAction(undefined, fd)).rejects.toThrow(/sign in/);
  });
});

function form(values: Record<string, string>) {
  const fd = new FormData();
  for (const [key, value] of Object.entries(values)) fd.set(key, value);
  return fd;
}

describe("captain form defaults", () => {
  it("sets the first team level for an unrated captain without changing a rating on later teams", async () => {
    const [captain] = await db.insert(person).values({ name: "Pat", email: auth.email }).returning();
    const create = (level: string) => createTeamAction(undefined, form({ name: "Ace Angels", level }));
    expect(await create("3.24")).toMatchObject({ field: "level" });
    await expect(create("3.5")).rejects.toThrow(/NEXT_REDIRECT/);
    await expect(create("4.0")).rejects.toThrow(/NEXT_REDIRECT/);
    expect((await db.select().from(person).where(eq(person.id, captain.id)))[0].ntrp).toBe(3.5);
  });

  it("requires discrete ratings for adds and edits and keeps an existing rating on a repeat add", async () => {
    const { team: t } = await seedNct(db, { players: [] });
    const player = { teamId: t.id, name: "Robin", email: "robin@example.com" };
    for (const ntrp of ["", "3.24", "unrated", "7.5"]) {
      expect(await addPlayerAction(undefined, form({ ...player, ntrp }))).toMatchObject({ field: "ntrp" });
    }
    expect(await db.select().from(membership)).toHaveLength(1);
    await addPlayerAction(undefined, form({ ...player, ntrp: "2.5", ratingType: "S" }));
    const get = async () => (await db.select().from(person).where(eq(person.email, player.email)))[0];
    const personId = (await get()).id;
    await addPlayerAction(undefined, form({ ...player, ntrp: "3.0" }));
    for (const ntrp of ["", "3.24"]) {
      expect(await updateMemberAction(undefined, form({ ...player, personId, ntrp }))).toMatchObject({ field: "ntrp" });
    }
    expect(await get()).toMatchObject({ ntrp: 2.5, ratingType: "S" });
    await updateMemberAction(undefined, form({ ...player, personId, ntrp: "3.0", ratingType: "C", active: "on" }));
    expect(await get()).toMatchObject({ ntrp: 3, ratingType: "C" });
  });

  it("uses the team's actual level for new pasted players and returns bad ratings for correction", async () => {
    const { team: t } = await seedNct(db, { players: [] });
    await db.update(team).set({ level: 4.5 }).where(eq(team.id, t.id));
    const paste = (roster: string) => addRosterAction(undefined, form({ teamId: t.id, roster }));
    const bad = "Chris, 3.24\nMorgan, unrated";
    expect(await paste(`Pat, pat@example.com, 4.0C\nTaylor\n${bad}`)).toMatchObject({ values: { roster: bad }, field: "roster" });
    await paste("Pat, pat@example.com");
    const rows = await db.select().from(person);
    expect(rows).toHaveLength(3);
    expect(rows.find((p) => p.name === "Pat")).toMatchObject({ ntrp: 4, ratingType: "C" });
    expect(rows.find((p) => p.name === "Taylor")).toMatchObject({ ntrp: 4.5, ratingType: null });
  });

  it("leaves legacy demo players unrated when adding other players or repeating an add", async () => {
    const { team: t, players: [demo] } = await seedNct(db, { demo: true });
    await db.update(person).set({ ntrp: null, ratingType: null }).where(eq(person.id, demo.id));
    await importRoster(db, t.id, [{ name: "New", phone: null, email: null, ntrp: null, ratingType: null }]);
    await importRoster(db, t.id, [demo], "single");
    const rows = await db.select().from(person);
    expect(rows.find((p) => p.id === demo.id)?.ntrp).toBeNull();
    expect(rows.find((p) => p.name === "New")?.ntrp).toBe(t.level);
  });

  it("does not fill another team's unrated profile or add an unrated player by matching contacts", async () => {
    const { team: t } = await seedNct(db, { players: [] });
    const { players: [other] } = await seedNct(db, { captainEmail: "b@example.com", captainPhone: "+18605550198" });
    await db.update(person).set({ ntrp: null }).where(eq(person.id, other.id));
    expect(await importRoster(db, t.id, [other])).toMatchObject({ conflicts: 1, added: 0 });
    expect((await db.select().from(person).where(eq(person.id, other.id)))[0].ntrp).toBeNull();
    await expect(personOnTeam(db, t.id, other.id)).rejects.toThrow(/isn't on this team/);
  });

  it("saves default durations across DST and midnight, preserves explicit ends and covers pasted matches", async () => {
    const { team: t, matches } = await seedNct(db, { players: [] });
    const add = (kind: string, startsAt: string, endsAt = "") =>
      createEventAction(undefined, form({ teamId: t.id, kind, startsAt, endsAt, opponent: "Aces" }));
    await add("match", "2027-03-14T01:30");
    await add("clinic", "2027-11-07T00:45", "2027-11-07T01:15");
    await add("practice", "2027-12-31T23:30");
    await add("social", "2027-01-01T12:00");
    await add("practice", "2027-01-02T11:00", "2027-01-02T11:45");
    await addScheduleAction(undefined, form({ teamId: t.id, schedule: "2/1/2027 7pm vs Tigers" }));
    const all = await db.select().from(match).where(eq(match.teamId, t.id)).orderBy(match.startsAt);
    const rows = all.filter((r) => !matches.some((m) => m.id === r.id));
    expect(rows.map((r) => [r.kind, r.endsAt && (+r.endsAt - +r.startsAt) / 60_000])).toEqual([
      ["social", 60], ["practice", 45], ["match", 120], ["match", 120], ["clinic", 90], ["practice", 90],
    ]);
  });
});
