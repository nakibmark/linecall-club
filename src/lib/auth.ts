import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { and, asc, eq, gt, isNull, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/db";
import { loginToken, membership, person, session, team } from "@/db/schema";
import { hashToken, newToken } from "./tokens";
import { appUrl } from "./messaging/notify";
import { sendEmail } from "./messaging/providers";
import { delivery } from "@/db/schema";
import { captainRole } from "./guards";
import { outboxAllowedFor } from "./outbox-access";
import { isDemoLoginEmail, normalizeEmail, showLocalLoginLink, signInAllowed, supabaseAuthConfig } from "./auth-config";
import { linkAuthUser } from "./auth-link";
import { createDemoTeam, demoTeamCap, demoTeamCount } from "./demo";
import { supabaseAdmin, supabaseForRequest, supabaseMailer } from "./supabase/server";

const COOKIE = "cc_session";
/** The team opened last in this browser (see last-team.ts). Signing out forgets it. */
export const LAST_TEAM_COOKIE = "last_team";
const SESSION_DAYS = 60;

/**
 * One person and the teams they're active on, by name. Every signed-in page
 * needs to know who it is and what they captain before it reads anything
 * else, so both come in one query.
 */
async function personWithTeams(who: SQL) {
  const db = await getDb({ manyQueries: true });
  const rows = await db
    .select({ person, role: membership.role, team })
    .from(person)
    .leftJoin(membership, and(eq(membership.personId, person.id), eq(membership.active, true)))
    .leftJoin(team, eq(team.id, membership.teamId))
    .where(who)
    .orderBy(asc(team.name));
  if (!rows.length) return null;
  return { person: rows[0].person, teams: rows.flatMap(({ role, team }) => (role && team ? [{ role, team }] : [])) };
}

/**
 * The signed-in person with their teams, or null.
 *
 * Supabase Auth: the access token in the session cookie is verified with
 * getClaims() (never getSession(), whose user object is unverified), then
 * mapped to a person by auth user id, linking by verified email on first
 * sign-in. Legacy: the cc_session cookie.
 */
export const getSignedIn = cache(async () => {
  const cfg = supabaseAuthConfig();
  if (cfg) {
    const supabase = await supabaseForRequest(cfg);
    const { data, error } = await supabase.auth.getClaims();
    const claims = error ? null : data?.claims;
    if (!claims?.sub) return demoSession();
    const email = typeof claims.email === "string" ? claims.email : null;
    if (!signInAllowed(email)) return null;
    const linked = await personWithTeams(eq(person.authUserId, claims.sub));
    if (linked) return linked;
    const p = await linkAuthUser(await getDb(), claims.sub, email);
    return p && personWithTeams(eq(person.id, p.id));
  }
  const me = await legacySession();
  return me?.person.demo || signInAllowed(me?.person.email) ? me : null;
});

/** The signed-in person, or null. */
export async function getCurrentUser() {
  return (await getSignedIn())?.person ?? null;
}

/** The signed-in person and this team, if they're one of its captains. */
export async function captainOf(teamId: string) {
  const me = await getSignedIn();
  const mine = me?.teams.find((x) => x.team.id === teamId);
  return me && mine && captainRole(mine.role) ? { user: me.person, team: mine.team } : null;
}

async function legacySession() {
  const raw = (await cookies()).get(COOKIE)?.value;
  if (!raw) return null;
  const db = await getDb();
  return personWithTeams(eq(
    person.id,
    db.select({ id: session.personId }).from(session).where(and(eq(session.tokenHash, hashToken(raw)), gt(session.expiresAt, new Date()))),
  ));
}

/**
 * With Supabase Auth on, real people sign in only through Supabase. The
 * cc_session cookie still carries demo sessions, and only for demo people.
 */
async function demoSession() {
  const me = await legacySession();
  return me?.person.demo ? me : null;
}

const DEMO_SESSION_DAYS = 7;

/** Sign the browser in as a demo person (see src/lib/demo.ts). Ends any other session first. */
export async function startDemoSession(personId: string) {
  const db = await getDb();
  const [p] = await db.select({ demo: person.demo }).from(person).where(eq(person.id, personId));
  if (!p?.demo) throw new Error("Only demo people get demo sessions.");
  await logout();
  const raw = newToken();
  const expiresAt = new Date(Date.now() + DEMO_SESSION_DAYS * 86400_000);
  await db.insert(session).values({ tokenHash: hashToken(raw), personId, expiresAt });
  (await cookies()).set(COOKIE, raw, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: expiresAt,
  });
}

export async function requireUser() {
  const u = await getCurrentUser();
  if (!u) throw new Error("Please sign in.");
  return u;
}

/** Throws unless the signed-in user captains (or co-captains) the team. */
export async function requireCaptain(teamId: string) {
  const mine = await captainOf(teamId);
  if (mine) return mine.user;
  await requireUser();
  throw new Error("Only the team's captains can do that.");
}

/** Throws unless the signed-in user may use the Outbox tools (see outbox-access). */
export async function requireOutboxAdmin() {
  const u = await requireUser();
  if (!outboxAllowedFor(u.email)) throw new Error("Not available");
  return u;
}

type DemoEmailLoginResult = { ok: true; teamId: string } | { ok: false; error: string };

/**
 * Outside production, signing in with an `@example.com` address starts a fresh
 * isolated demo session instead of emailing a login link. In `LINECALL_LOCAL=1`,
 * an already-seeded local account (like Riverbend Aces' captain@example.com)
 * still uses normal local sign-in.
 */
export async function loginWithDemoEmail(
  emailRaw: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<DemoEmailLoginResult | null> {
  if (!isDemoLoginEmail(emailRaw, env)) return null;
  const email = normalizeEmail(emailRaw)!;
  const db = await getDb();
  if (env.LINECALL_LOCAL === "1") {
    const [existing] = await db
      .select({ id: person.id })
      .from(person)
      .where(and(sql`lower(${person.email}) = ${email}`, eq(person.demo, false)));
    if (existing) return null;
  }
  if ((await demoTeamCount(db)) >= demoTeamCap(env)) {
    return { ok: false, error: "The demo is full right now, ask Mark to clear it" };
  }
  const { team: t, captain } = await createDemoTeam(db);
  await startDemoSession(captain.id);
  return { ok: true, teamId: t.id };
}

/**
 * Email a sign-in link. Returns the link itself when email isn't configured
 * and the dev outbox is on, so local testing needs no mail server.
 */
export async function requestLogin(emailRaw: string): Promise<LoginRequestResult> {
  const email = normalizeEmail(emailRaw);
  if (!email) return { ok: false, error: "Enter a valid email." };
  const cfg = supabaseAuthConfig();
  if (cfg) return requestSupabaseLogin(cfg, email);
  if (!signInAllowed(email)) return { ok: true };
  await ensurePerson(email);
  return requestLegacyLogin(email);
}

type LoginRequestResult = { ok: true; devLink?: string } | { ok: false; error: string };

async function ensurePerson(email: string) {
  const db = await getDb();
  const [existing] = await db
    .select({ id: person.id })
    .from(person)
    .where(and(sql`lower(${person.email}) = ${email}`, eq(person.demo, false)));
  if (!existing) {
    await db.insert(person).values({ name: email.split("@")[0], email, channel: "email" });
  }
}

/**
 * Supabase Auth magic link. Public sign-ups are off in Supabase, so the auth
 * user is created here with the secret key, only for allowed addresses.
 * Addresses that may not sign in get the same answer as ones that may, so the
 * form doesn't reveal who has an account.
 */
async function requestSupabaseLogin(
  cfg: NonNullable<ReturnType<typeof supabaseAuthConfig>>,
  email: string,
): Promise<LoginRequestResult> {
  if (!signInAllowed(email)) return { ok: true };
  const { secretKey } = cfg;
  if (!secretKey) return { ok: false, error: "Sign-in isn't set up on this server yet." };

  await ensurePerson(email);
  const created = await supabaseAdmin({ ...cfg, secretKey }).auth.admin.createUser({ email, email_confirm: true });
  if (created.error && created.error.code !== "email_exists") {
    console.error("supabase createUser failed", created.error.code, created.error.status);
    return { ok: false, error: "Couldn't send the email. Try again." };
  }

  const sent = await supabaseMailer(cfg).auth.signInWithOtp({ email, options: { shouldCreateUser: false } });
  const db = await getDb();
  await db.insert(delivery).values({
    channel: "email",
    to: email,
    subject: "Sign-in link",
    body: "Supabase Auth magic link (content not stored)",
    kind: "login",
    status: sent.error ? "failed" : "sent",
    provider: "supabase-auth",
    error: sent.error ? `${sent.error.code ?? "error"} (${sent.error.status ?? "?"})` : null,
  });
  if (sent.error) {
    if (sent.error.status === 429) return { ok: false, error: "Too many sign-in emails. Wait a few minutes and try again." };
    return { ok: false, error: "Couldn't send the email. Try again." };
  }
  return { ok: true };
}

/**
 * Finish a Supabase magic-link sign-in: exchange the emailed token hash for a
 * session (set as cookies), then link the person. Called from a POST so link
 * scanners can't use up the token.
 */
export async function confirmSupabaseLogin(tokenHash: string): Promise<boolean> {
  const cfg = supabaseAuthConfig();
  if (!cfg || !tokenHash) return false;
  const supabase = await supabaseForRequest(cfg);
  const { data, error } = await supabase.auth.verifyOtp({ type: "email", token_hash: tokenHash });
  if (error || !data.user) return false;
  const email = data.user.email ?? null;
  const db = await getDb();
  const p = signInAllowed(email) ? await linkAuthUser(db, data.user.id, email) : null;
  if (!p) {
    await supabase.auth.signOut({ scope: "local" });
    return false;
  }
  return true;
}

export function usesSupabaseAuth() {
  return supabaseAuthConfig() !== null;
}

/** Legacy: email a sign-in link, or show it on the page via the Outbox. */
async function requestLegacyLogin(email: string): Promise<LoginRequestResult> {
  const db = await getDb();
  const token = newToken();
  await db.insert(loginToken).values({
    tokenHash: hashToken(token),
    email,
    expiresAt: new Date(Date.now() + 30 * 60_000),
  });
  const link = `${appUrl()}/auth/${token}`;
  const res = await sendEmail(email, "Your Line Call Club sign-in link", `Sign in to Line Call Club:\n\n${link}\n\nThe link works once and expires in 30 minutes.`);
  await db.insert(delivery).values({
    channel: "email",
    to: email,
    subject: "Your Line Call Club sign-in link",
    body: `Sign in to Line Call Club: ${link}`,
    kind: "login",
    status: res.status,
    provider: res.provider,
    providerId: res.providerId,
    error: res.error,
  });
  if (res.status === "failed") return { ok: false, error: "Couldn't send the email. Try again." };
  return { ok: true, devLink: res.status === "outbox" && showLocalLoginLink() ? link : undefined };
}

export async function peekLoginToken(token: string) {
  // Legacy links stop working once Supabase Auth is on.
  if (usesSupabaseAuth()) return null;
  const db = await getDb();
  const [row] = await db
    .select()
    .from(loginToken)
    .where(and(eq(loginToken.tokenHash, hashToken(token)), isNull(loginToken.usedAt), gt(loginToken.expiresAt, new Date())));
  return row && signInAllowed(row.email) ? row : null;
}

export async function consumeLoginToken(token: string) {
  const db = await getDb();
  const row = await peekLoginToken(token);
  if (!row) return false;
  await db.update(loginToken).set({ usedAt: new Date() }).where(eq(loginToken.id, row.id));
  const [p] = await db
    .select()
    .from(person)
    .where(and(sql`lower(${person.email}) = ${row.email}`, eq(person.demo, false)));
  if (!p) return false;
  const raw = newToken();
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400_000);
  await db.insert(session).values({ tokenHash: hashToken(raw), personId: p.id, expiresAt });
  (await cookies()).set(COOKIE, raw, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: expiresAt,
  });
  return true;
}

export async function logout() {
  const cfg = supabaseAuthConfig();
  if (cfg) {
    const supabase = await supabaseForRequest(cfg);
    await supabase.auth.signOut({ scope: "local" });
  }
  const jar = await cookies();
  const raw = jar.get(COOKIE)?.value;
  if (raw) {
    const db = await getDb();
    await db.delete(session).where(eq(session.tokenHash, hashToken(raw)));
  }
  jar.delete(COOKIE);
  jar.delete(LAST_TEAM_COOKIE);
}

/** For pages: send signed-out visitors to the sign-in page. */
export async function userOrRedirect() {
  const u = await getCurrentUser();
  if (!u) redirect("/");
  return u;
}

/**
 * For team pages: only that team's captains get in. Called by the team layout
 * and by every team page (they render in parallel), so it is memoized per
 * request.
 */
export const captainOrRedirect = cache(async (teamId: string) => {
  const mine = await captainOf(teamId);
  if (mine) return mine.user;
  await userOrRedirect();
  notFound();
});
