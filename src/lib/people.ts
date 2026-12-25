import { and, eq, inArray, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "@/db";
import { membership, person, team, type EligibilityStatus, type Membership, type Person } from "@/db/schema";
import { eligibilityStatusSchema } from "./eligibility";
import { playerRating, type RosterRow } from "./parse";
import { channelsFor } from "./messaging/channels";
import { existingOptOut } from "./messaging/email-opt-out";
import { NotOnTeamError } from "./guards";

type Contact = { phone?: string | null; email?: string | null };

/** Match both supplied identifiers. Never choose arbitrarily between conflicting people. */
function contacts(db: DB, contact: Contact, demo: boolean) {
  const phone = contact.phone ? eq(person.phone, contact.phone) : undefined;
  const email = contact.email ? sql`lower(${person.email}) = ${contact.email.toLowerCase()}` : undefined;
  return db.select().from(person).where(and(eq(person.demo, demo), or(phone, email) ?? sql`false`)).limit(2);
}

export async function findPersonByContact(db: DB, contact: Contact, demo: boolean) {
  const matches = await contacts(db, contact, demo);
  return matches.length === 1 ? matches[0] : null;
}

/**
 * Sign-in creates a person named after their email address. Until they pick
 * a name, players would see "marknakib" in greetings and captain alerts.
 */
export function hasPlaceholderName(p: Pick<Person, "name" | "email">) {
  return !!p.email && p.name === p.email.split("@")[0];
}

const displayName = z.string().trim().min(1, "Enter your name.").max(80, "Keep it under 80 characters.");

/** Signed-in people may rename themselves; nobody else's record is reachable here. */
export async function setOwnName(db: DB, personId: string, raw: unknown) {
  const name = displayName.safeParse(raw);
  if (!name.success) return { error: name.error.issues[0].message };
  await db.update(person).set({ name: name.data }).where(eq(person.id, personId));
  return { name: name.data };
}

async function teamsFor(db: DB, personId: string) {
  return db.select({ teamId: membership.teamId, role: membership.role, active: membership.active })
    .from(membership).where(eq(membership.personId, personId));
}

/** Every team each person on this roster is or was on, by person. */
export async function rosterTeams(db: DB, teamId: string) {
  const onRoster = db.select({ id: membership.personId }).from(membership).where(eq(membership.teamId, teamId));
  const rows = await db.select({ personId: membership.personId, teamId: membership.teamId })
    .from(membership).where(inArray(membership.personId, onRoster));
  return Map.groupBy(rows, (r) => r.personId);
}

/**
 * Whether this team's captains may change someone's contact details, given
 * every team they're on. Inactive memberships count too: a previous team's
 * captain can still view the roster.
 */
export function canEditContact(p: Person, teams: Pick<Membership, "teamId">[], teamId: string) {
  return !p.authUserId && teams.length === 1 && teams[0].teamId === teamId;
}

/** Caller has checked the captain's team. Serialize profile edits and roster attachments on the person. */
export async function importRoster(db: DB, teamId: string, rows: RosterRow[], source: "paste" | "single" = "paste") {
  return db.transaction(async (tx) => {
    const [t] = await tx.select({ demo: team.demo, level: team.level }).from(team).where(eq(team.id, teamId));
    let added = 0;
    let updated = 0;
    let conflicts = 0;
    for (const row of rows) {
      const rating = playerRating.safeParse({ ...row, ntrp: row.ntrp ?? t.level });
      if (!rating.success) {
        conflicts++;
        continue;
      }
      const matches = await contacts(tx, row, t.demo).for("update");
      if (matches.length > 1) {
        conflicts++;
        continue;
      }
      const p = matches[0];
      if (!p) {
        const optOut = await existingOptOut(tx, row.email, t.demo);
        const channel = channelsFor({ ...row, smsOptOut: false, optedOutEmail: optOut?.optedOutEmail ?? null, demo: t.demo })[0] ?? "email";
        const [created] = await tx.insert(person)
          .values({ ...row, ...rating.data, ...optOut, channel, demo: t.demo }).returning({ id: person.id });
        await tx.insert(membership).values({ teamId, personId: created.id });
        added++;
        continue;
      }

      const teams = await teamsFor(tx, p.id);
      const current = teams.find((m) => m.teamId === teamId);
      if (!current) {
        // A single matching field cannot disclose a different or missing second contact.
        if (p.phone !== row.phone || (p.email?.toLowerCase() ?? null) !== row.email || p.ntrp == null) {
          conflicts++;
          continue;
        }
        await tx.insert(membership).values({ teamId, personId: p.id });
        added++;
        continue;
      }
      if (!current.active && current.role !== "player") {
        conflicts++;
        continue;
      }
      const canEdit = canEditContact(p, teams, teamId);
      // An import cannot assign a rating to a protected profile to reactivate it.
      if (!canEdit && !current.active && p.ntrp == null) {
        conflicts++;
        continue;
      }
      if (!canEdit && current.active) {
        // Never report a protected profile as updated when no fields were written.
        if ((row.email && row.email !== p.email?.toLowerCase()) || (row.phone && row.phone !== p.phone)) conflicts++;
        continue;
      }
      if (canEdit) {
        // The single-player form always submits its preselected level. A repeat
        // add must not replace an existing player's rating with that default.
        const keepRating = source === "single" && (p.ntrp != null || (p.demo && current.active));
        const ntrp = row.ntrp ?? p.ntrp ?? (current.active ? null : t.level);
        await tx.update(person).set({
          name: p.name.includes("@") ? row.name : p.name,
          phone: p.phone ?? row.phone,
          email: p.email ?? row.email,
          ...(!keepRating && { ntrp, ratingType: row.ratingType ?? p.ratingType }),
          ...(!p.email && (await existingOptOut(tx, row.email, t.demo))),
        }).where(eq(person.id, p.id));
      }
      if (!current.active) {
        await tx.update(membership).set({ active: true }).where(and(
          eq(membership.teamId, teamId), eq(membership.personId, p.id), eq(membership.role, "player"),
        ));
      }
      updated++;
    }
    return { added, updated, conflicts };
  });
}

type Profile = Pick<Person, "ntrp" | "ratingType" | "utr" | "hand" | "courtSide"> & {
  name?: string;
  contact?: Pick<Person, "phone" | "email" | "channel">;
};
type TeamFields = Pick<Membership, "prefers" | "ustaExpires" | "onTennisLink" | "statusNote"> & {
  /** Left out when the captain didn't change them, which keeps whatever they are by now. */
  role?: Membership["role"];
  active?: boolean;
  eligibilityStatus?: EligibilityStatus;
};

/** The team may edit its roster fields even when the contact belongs to several teams. */
export async function saveMember(db: DB, teamId: string, personId: string, profile: Profile, fields: TeamFields) {
  return db.transaction(async (tx) => {
    // Serialize role changes so two captains cannot each remove the last other captain.
    await tx.select({ id: team.id }).from(team).where(eq(team.id, teamId)).for("no key update");
    const [p] = await tx.select().from(person).where(eq(person.id, personId)).for("update");
    const teams = await teamsFor(tx, personId);
    const current = teams.find((m) => m.teamId === teamId);
    if (!p || !current) throw new NotOnTeamError("That player isn't on this team.");
    if (current.active && current.role === "captain" && (fields.active === false || (fields.role ?? "captain") !== "captain")) {
      const [another] = await tx.select({ id: membership.id }).from(membership).where(and(
        eq(membership.teamId, teamId), ne(membership.personId, personId),
        eq(membership.active, true), eq(membership.role, "captain"),
      )).limit(1);
      if (!another) return { error: "Make another active player captain first." };
    }
    if (!playerRating.safeParse(profile).success) return { error: "Choose a valid NTRP rating", field: "ntrp" };
    const { contact, ...other } = profile;
    const allowContact = canEditContact(p, teams, teamId);
    const optOut = allowContact && contact && contact.email !== p.email ? await existingOptOut(tx, contact.email, p.demo) : null;
    if (fields.eligibilityStatus !== undefined && !eligibilityStatusSchema.safeParse(fields.eligibilityStatus).success) {
      return { error: "Choose a valid eligibility status." };
    }
    // Drizzle skips undefined fields, so leaving out role, active or eligibilityStatus keeps the current one.
    await tx.update(person).set({ ...other, ...(allowContact ? contact : {}), ...optOut }).where(eq(person.id, personId));
    await tx.update(membership).set(fields).where(and(eq(membership.teamId, teamId), eq(membership.personId, personId)));
    return { message: contact && !allowContact ? "Profile saved. Protected contact details stayed unchanged." : "Profile saved." };
  });
}
