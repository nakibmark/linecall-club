import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "./db";
import { emailsIn, resendReply, type SentEmail } from "./resend";
import type { DB } from "@/db";
import { lineupSlot, type Match } from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import { alertCaptainsOfDropout, alertCaptainsOfReconfirm, recordResponse, sendAsks, sendCaptainAlerts, sendReminders } from "@/lib/availability";
import { saveBroadcast } from "@/lib/broadcast";
import { suggestLineup } from "@/lib/lineup";
import { loadMatchContext, publishLineup } from "@/lib/lineup-service";
import { composeEmail, withFooter } from "@/lib/messaging/email";
import { updateEvent } from "@/lib/schedule";
import { ymd } from "@/lib/time";

const HOUR = 3600_000;
const DAY = 24 * HOUR;

const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[e]!);
/** What each link in an email's HTML says and where it goes. */
const linksIn = (html: string) => [...html.matchAll(/<a href="([^"]*)"[^>]*>(.*?)<\/a>/g)].map(([, href, label]) => ({ label: decode(label), href: decode(href) }));
const urlsIn = (text: string) => text.match(/https?:\/\/\S+/g) ?? [];
/** The words a reader sees. */
const wordsIn = (html: string) => decode(html.replace(/<head>.*?<\/head>/, "").replace(/<[^>]+>/g, " "));

describe("composeEmail", () => {
  it("writes the same content as plain text and as HTML", () => {
    const { email, html } = composeEmail([
      "Hi Dana,",
      "",
      { event: "Fri 1/8 vs Aces", venue: "Home club", buttons: [{ label: "Yes", href: "https://x.test/r/t?m=1&a=yes" }] },
      { buttons: [{ label: "Confirm", href: "https://x.test/r/t?a=yes", primary: true }, { label: "Can't make it", href: "https://x.test/r/t?a=no" }] },
      { heading: "Full lineup", rows: [["S1", "Dana"], ["D1", "Eli / Fay"]] },
      { heading: "Which shirt?", items: ["Red", "Blue"] },
    ]);
    expect(email).toBe(
      "Hi Dana,\n\nFri 1/8 vs Aces @ Home club\n  Yes: https://x.test/r/t?m=1&a=yes\n\n" +
      "Confirm: https://x.test/r/t?a=yes\nCan't make it: https://x.test/r/t?a=no\n\n" +
      "Full lineup:\nS1: Dana\nD1: Eli / Fay\n\nWhich shirt?\n- Red\n- Blue\n",
    );
    expect(linksIn(html)).toEqual([
      { label: "Yes", href: "https://x.test/r/t?m=1&a=yes" },
      { label: "Confirm", href: "https://x.test/r/t?a=yes" },
      { label: "Can't make it", href: "https://x.test/r/t?a=no" },
    ]);
    for (const words of ["Home club", "Full lineup", "Eli / Fay", "Which shirt?", "Blue"]) expect(html).toContain(words);
  });

  it("escapes names, venues, labels and addresses", () => {
    const bad = `<img src=x onerror="alert(1)">`;
    const { html } = composeEmail([
      bad,
      { event: bad, venue: bad, buttons: [{ label: bad, href: `https://x.test/"${bad}` }] },
      { heading: bad, rows: [[bad, bad]] },
      { heading: bad, items: [bad] },
    ]);
    expect(html).not.toContain("<img");
    expect(html).not.toMatch(/href="[^"]*"</);
    expect(withFooter({ email: "x", html }, { captains: [bad], stopUrl: "https://x.test/u" }).html).not.toContain("<img");
  });

  it("keeps a captain's paragraphs and makes the links they paste work", () => {
    const { html } = composeEmail(["Sign up (https://x.test/a?b=1&c=2).\nThanks\n\nSee you <there>"]);
    expect(html.match(/<p /g)).toHaveLength(2);
    expect(html).toContain("<br>Thanks</p>");
    expect(html).toContain("&lt;there&gt;");
    expect(linksIn(html)).toEqual([{ label: "https://x.test/a?b=1&c=2", href: "https://x.test/a?b=1&c=2" }]);
    expect(html).toContain("</a>).<br>");
  });
});

describe("team emails", () => {
  let db: DB;
  let a: Awaited<ReturnType<typeof seedNct>>;
  let m: Match;
  const fetchMock = vi.fn<typeof fetch>();
  const asking = () => new Date(m.startsAt.getTime() - 9 * DAY);

  beforeEach(async () => {
    db = (await createTestDb()) as DB;
    a = await seedNct(db);
    m = a.matches[0];
    vi.stubEnv("APP_URL", "https://linecall.example");
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "Line Call Club <club@example.com>");
    vi.stubEnv("TWILIO_ACCOUNT_SID", "");
    vi.stubEnv("TWILIO_AUTH_TOKEN", "");
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url, init) => resendReply(url, init));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  /** The emails one action sends. Each must have a button or link for every address in its plain text, and show none of them bare. */
  async function sentBy(action: () => Promise<unknown>) {
    fetchMock.mockClear();
    await action();
    const sent = fetchMock.mock.calls.flatMap(([, init]) => emailsIn(init));
    expect(sent).not.toHaveLength(0);
    for (const e of sent) {
      expect(e.html, e.subject).toMatch(/^<!doctype html>/);
      expect(linksIn(e.html!).map((l) => l.href), e.subject).toEqual(urlsIn(e.text));
      expect(wordsIn(e.html!), e.subject).not.toMatch(/https?:/);
    }
    return sent;
  }
  const labels = (e: SentEmail) => linksIn(e.html!).map((l) => l.label);
  const STOP = "Stop all email from Line Call Club";

  async function lineupFor() {
    for (const p of a.players) await recordResponse(db, { matchId: m.id, personId: p.id, response: "yes", source: "web" });
    const ctx = (await loadMatchContext(db, m.id))!;
    return suggestLineup({ format: ctx.format, teamLevel: 3, matchDate: ymd(m.startsAt, ctx.team.timezone), candidates: ctx.candidates });
  }
  const emailOf = (id: string | undefined) => a.players.find((p) => p.id === id)!.email!;
  const update = (changes: Partial<Parameters<typeof updateEvent>[3]>) => {
    const { kind, stage, title, opponent, homeAway, venue, notes, priceCents, priceNote, capacity, leader, startsAt, endsAt } = m;
    return updateEvent(db, a.team.id, m.id, { kind, stage, title, opponent, homeAway, venue, notes, priceCents, priceNote, capacity, leader, startsAt, endsAt, status: "scheduled", ...changes }, { now: asking() });
  };

  it("have buttons for requests and reminders", async () => {
    const answers = ["Yes", "If needed", "No", "See or change all your answers", STOP];
    for (const e of await sentBy(() => sendAsks(db, a.team.id, { matchIds: [m.id], now: asking() }))) expect(labels(e)).toEqual(answers);
    for (const e of await sentBy(() => sendReminders(db, a.team.id, new Date(asking().getTime() + 4 * DAY)))) expect(labels(e)).toEqual(answers);
  });

  it("color Yes, If needed and No green, amber and red, in light and dark", async () => {
    const [e] = await sentBy(() => sendAsks(db, a.team.id, { matchIds: [m.id], now: asking() }));
    const fills = [...e.html!.matchAll(/<a [^>]*class="answer"[^>]*background-color:(#\w+)[^>]*color:#ffffff[^>]*>([^<]*)</g)].map(([, color, label]) => [label, color]);
    expect(fills).toEqual([["Yes", "#15803d"], ["If needed", "#b45309"], ["No", "#b91c1c"]]);
    // The dark colors restyle the other buttons and leave these alone.
    expect(e.html).not.toMatch(/\.answer\b/);
  });

  it("have buttons for lineups and changes to them", async () => {
    const slots = await lineupFor();
    const published = await sentBy(() => publishLineup(db, m.id, slots, asking()));
    const playing = published.find((e) => e.to === emailOf(slots["D3-1"]))!;
    expect(playing.subject).toMatch(/^You're playing D3/);
    expect(labels(playing)).toEqual(["Confirm", "Can't make it", STOP]);
    for (const name of Object.values(slots).map((id) => a.players.find((p) => p.id === id)!.name)) expect(wordsIn(playing.html!)).toContain(name);
    expect(labels(published.find((e) => e.subject.startsWith("Lineup:"))!)).toEqual([STOP]);

    await db.update(lineupSlot).set({ confirmation: "confirmed" }).where(eq(lineupSlot.personId, slots["S1-1"]!));
    const swapped = { ...slots, "S1-1": slots["S2-1"], "S2-1": slots["S1-1"] };
    const moved = (await sentBy(() => publishLineup(db, m.id, swapped, asking()))).find((e) => e.to === emailOf(slots["S1-1"]))!;
    expect(labels(moved)).toEqual(["Can't make it after all", STOP]);
  });

  it("have buttons for schedule changes, with and without a spot in the lineup", async () => {
    const slots = await lineupFor();
    await publishLineup(db, m.id, slots, asking());
    const unused = a.players.find((p) => !Object.values(slots).includes(p.id))!;
    const both = (sent: SentEmail[]) => [emailOf(slots["S1-1"]), unused.email].map((to) => labels(sent.find((e) => e.to === to)!)[0]);

    expect(both(await sentBy(() => update({ venue: "Eastside" })))).toEqual(["View or update your confirmation", "Update your availability if needed"]);
    expect(both(await sentBy(() => update({ venue: "Eastside", startsAt: new Date(m.startsAt.getTime() - HOUR) })))).toEqual(["Confirm", "Update your availability"]);
    expect(both(await sentBy(() => update({ venue: "Eastside", startsAt: new Date(m.startsAt.getTime() - HOUR), status: "cancelled" })))).toEqual([STOP, STOP]);
  });

  it("have a button for captain alerts", async () => {
    const alerts = [
      () => alertCaptainsOfDropout(db, m.id, a.players[0].id, "S1"),
      () => alertCaptainsOfReconfirm(db, m.id, a.players[0].id, "S1"),
      () => sendCaptainAlerts(db, a.team.id, new Date(m.startsAt.getTime() - 58 * HOUR)),
    ];
    for (const alert of alerts) expect(labels((await sentBy(alert))[0])).toEqual(["Open the lineup", STOP]);
  });

  it("have a button for messages from a captain", async () => {
    const send = (kind: "announcement" | "newsletter" | "survey", extra = {}) =>
      sentBy(() => saveBroadcast(db, a.team.id, { kind, title: "Shirts", body: "Order by Friday", channels: ["email"], ...extra }, { intent: "send", now: asking() }));
    expect(labels((await send("announcement"))[0])).toEqual(["Read and confirm", STOP]);
    const [newsletter] = await send("newsletter", { includeSchedule: true });
    expect(labels(newsletter)).toEqual(["Read it here", STOP]);
    expect(wordsIn(newsletter.html!)).toContain("Coming up");
    const [survey] = await send("survey", { options: ["Red", "Blue"] });
    expect(labels(survey)).toEqual(["Answer here", STOP]);
    expect(survey.text).toContain("Shirts:\n- Red\n- Blue\n");
  });
});
