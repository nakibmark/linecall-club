import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import { seedNct } from "@/db/seed-data";
import { loginToken, membership, person, session } from "@/db/schema";
import { captainOrRedirect, confirmSupabaseLogin, consumeLoginToken, getCurrentUser, requireCaptain } from "@/lib/auth";
import { hashToken } from "@/lib/tokens";
import { canEditContact, hasPlaceholderName, importRoster } from "@/lib/people";
import { personOnTeam } from "@/lib/guards";
import { loadSampleTeamAction, runSchedulerAction, saveMyNameAction, simulateSmsAction, updateMemberAction } from "@/app/actions";
import { GET as exportRoster } from "@/app/teams/[teamId]/roster/export/route";

const auth = vi.hoisted(() => ({
  id: "11111111-1111-4111-8111-111111111111",
  email: "captain@example.com",
  signOut: vi.fn(),
}));
let db: Awaited<ReturnType<typeof createPgliteDb>>;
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

beforeEach(async () => {
  db = await createPgliteDb("memory://");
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
    expect(await canEditContact(db, a.id, p)).toBe(true);
    await expect(edit(b.id, p.id)).rejects.toThrow(/captains/);
    await importRoster(db, b.id, [p]);
    await db.update(membership).set({ active: false }).where(eq(membership.teamId, b.id));
    expect(await canEditContact(db, a.id, p)).toBe(false);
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
    expect(await saveMyNameAction(undefined, fd)).toEqual({ message: "Thanks, Pat Captain." });
    expect((await get(captain.id)).name).toBe("Pat Captain");
    expect((await get(players[0].id)).name).toBe(players[0].name);
    expect(hasPlaceholderName(await get(captain.id))).toBe(false);

    // A real name can still be corrected later (from Preferences).
    const fix = new FormData();
    fix.set("name", "Patricia Captain");
    expect(await saveMyNameAction(undefined, fix)).toEqual({ message: "Name updated to Patricia Captain." });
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
