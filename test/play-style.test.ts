import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import type { DB } from "@/db";
import { membership, person } from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import { createDemoTeam } from "@/lib/demo";
import { loadMatchContext } from "@/lib/lineup-service";
import { NotOnTeamError } from "@/lib/guards";
import { pairSideNote, playStyleShort, setPlayStyle } from "@/lib/play-style";
import { rosterRow } from "@/lib/roster";

let db: DB;

beforeEach(async () => {
  db = (await createPgliteDb("memory://")) as DB;
});

const get = async (id: string) => (await db.select().from(person).where(eq(person.id, id)))[0];

describe("setPlayStyle", () => {
  it("starts unknown, sets values, and clears back to unknown", async () => {
    const { team: t, players } = await seedNct(db);
    const p = players[0];
    expect(await get(p.id)).toMatchObject({ hand: null, courtSide: null });

    expect(await setPlayStyle(db, t.id, p.id, { hand: "left", courtSide: "ad" })).toMatchObject({ ok: true });
    expect(await get(p.id)).toMatchObject({ hand: "left", courtSide: "ad" });

    // An empty form value means "not set", not a default like right/deuce.
    await setPlayStyle(db, t.id, p.id, { hand: "", courtSide: "" });
    expect(await get(p.id)).toMatchObject({ hand: null, courtSide: null });
  });

  it("rejects values outside the lists without writing", async () => {
    const { team: t, players } = await seedNct(db);
    const r = await setPlayStyle(db, t.id, players[0].id, { hand: "ambidextrous", courtSide: "ad" });
    expect(r.ok).toBe(false);
    expect(await get(players[0].id)).toMatchObject({ hand: null, courtSide: null });
  });

  it("won't change a player on another team (cross-team)", async () => {
    const a = await seedNct(db, { captainEmail: "a@example.com" });
    const b = await seedNct(db, { captainEmail: "b@example.com", captainPhone: "+18605559999" });
    const other = b.players[0];
    await expect(setPlayStyle(db, a.team.id, other.id, { hand: "left", courtSide: "ad" })).rejects.toThrow(NotOnTeamError);
    expect(await get(other.id)).toMatchObject({ hand: null, courtSide: null });
  });

  it("the database refuses bad values even if code skips validation", async () => {
    const { players } = await seedNct(db);
    await expect(db.execute(sql`update person set hand = 'both' where id = ${players[0].id}`)).rejects.toThrow();
    await expect(db.execute(sql`update person set court_side = 'middle' where id = ${players[0].id}`)).rejects.toThrow();
  });
});

describe("labels and pairing notes", () => {
  it("shows only what is known", () => {
    expect(playStyleShort({ hand: null, courtSide: null })).toBe("");
    expect(playStyleShort({ hand: "left", courtSide: null })).toBe("Lefty");
    expect(playStyleShort({ hand: "right", courtSide: "both" })).toBe("Righty · Either");
  });

  it("notes a doubles pair that both want the same side", () => {
    expect(pairSideNote({ hand: null, courtSide: "ad" }, { hand: null, courtSide: "ad" })).toBe("Both prefer the ad side");
    expect(pairSideNote({ hand: null, courtSide: "deuce" }, { hand: null, courtSide: "deuce" })).toBe("Both prefer the deuce side");
    expect(pairSideNote({ hand: null, courtSide: "ad" }, { hand: null, courtSide: "deuce" })).toBeNull();
    expect(pairSideNote({ hand: null, courtSide: "both" }, { hand: null, courtSide: "both" })).toBeNull();
    expect(pairSideNote({ hand: null, courtSide: "ad" }, { hand: null, courtSide: null })).toBeNull();
  });
});

describe("demo team and captain views", () => {
  it("seeds hand and side on the demo team, with some left unset", async () => {
    const { players, matches } = await createDemoTeam(db, new Date("2027-01-20T17:00:00Z"));
    const rows = await Promise.all(players.map((p) => get(p.id)));
    expect(rows.filter((r) => r.hand === "left")).toHaveLength(2);
    expect(rows.some((r) => r.courtSide === null)).toBe(true);
    expect(rows.filter((r) => r.courtSide !== null).length).toBeGreaterThan(8);

    // The Lineup Builder gets them for every candidate.
    const ctx = (await loadMatchContext(db, matches[3].id))!;
    const priya = ctx.candidates.find((c) => c.name === "Priya Patel")!;
    expect(priya).toMatchObject({ hand: "left", courtSide: "ad" });
  });

  it("puts them on the roster row", async () => {
    const { team: t, players } = await seedNct(db);
    await setPlayStyle(db, t.id, players[0].id, { hand: "left", courtSide: "deuce" });
    const [ms] = await db.select().from(membership).where(eq(membership.personId, players[0].id));
    const row = rosterRow(await get(players[0].id), ms, undefined, []);
    expect(row).toMatchObject({ hand: "left", courtSide: "deuce", plays: "Lefty · Deuce" });
  });
});
