import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "./db";
import type { DB } from "@/db";
import { broadcast, broadcastRecipient, delivery, responseToken, type Person } from "@/db/schema";
import { seedNct } from "@/db/seed-data";
import { broadcastAnswerAction, playerAnswerAction, surveyAnswerAction } from "@/app/actions";
import { SurveyChoices } from "@/components/survey-choices";
import { issueToken } from "@/lib/availability";
import { broadcastDetail, choiceFor, choiceKey, pingNonResponders, saveBroadcast } from "@/lib/broadcast";

// A survey email has a button per choice. What the browser does with one is in
// test/runtime/survey-links.runtime.ts; this is what the server makes of it.

let db: DB;
vi.mock("@/db", () => ({ getDb: async () => db }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

let a: Awaited<ReturnType<typeof seedNct>>;
let b: Awaited<ReturnType<typeof seedNct>>;
beforeEach(async () => {
  db = (await createTestDb()) as DB;
  a = await seedNct(db);
  b = await seedNct(db, { captainEmail: "other@example.com", captainPhone: "+18605550199" });
});

const ask = async (teamId = a.team.id, options = ["Tuesday", "Wednesday"]) =>
  (await saveBroadcast(db, teamId, { kind: "survey", title: "Practice night?", body: "", channels: ["email"], options }, { intent: "send" })).broadcast;

/** The choices in the last email someone got, each with its link's token and key. */
async function buttonsTo(p: Pick<Person, "id">) {
  const sent = await db.select().from(delivery).where(and(eq(delivery.personId, p.id), eq(delivery.channel, "email"))).orderBy(delivery.createdAt);
  return new Map([...sent.at(-1)!.body.matchAll(/^(.+): \S+\/r\/([\w-]+)\?a=(\w+)$/gm)].map(([, choice, token, key]) => [choice, { token, key }]));
}
const post = (token: string, answer: string) => {
  const fd = new FormData();
  fd.set("token", token);
  fd.set("answer", answer);
  return broadcastAnswerAction(fd);
};
const submit = (token: string, answer: string) => {
  const fd = new FormData();
  fd.set("token", token);
  fd.set("answer", answer);
  return surveyAnswerAction(undefined, fd);
};
const answers = async (broadcastId: string) =>
  (await broadcastDetail(db, broadcastId))!.recipients.flatMap((r) => (r.answer ? [[r.person.id, r.answer]] : []));

describe("a survey button", () => {
  it("records its choice for the player it was sent to, and they can change it", async () => {
    const survey = await ask();
    const [dan, tom] = a.players;
    const { token, key } = (await buttonsTo(dan)).get("Tuesday")!;
    expect(choiceFor(survey, key)).toBe("Tuesday");
    expect(await answers(survey.id)).toEqual([]);

    await post(token, "Tuesday");
    expect(await answers(survey.id)).toEqual([[dan.id, "Tuesday"]]);
    // Answering counts as having opened it, and marks the link used.
    expect((await broadcastDetail(db, survey.id))!.summary).toMatchObject({ opened: 1, responded: 1, tally: { Tuesday: 1 } });
    const [used] = await db.select({ lastUsedAt: responseToken.lastUsedAt }).from(responseToken).where(eq(responseToken.personId, dan.id));
    expect(used.lastUsedAt).toBeInstanceOf(Date);

    await post(token, "Wednesday");
    expect(await answers(survey.id)).toEqual([[dan.id, "Wednesday"]]);
    expect(await buttonsTo(tom)).not.toEqual(await buttonsTo(dan));
  });

  it("is in the reminder too", async () => {
    const survey = await ask();
    await pingNonResponders(db, a.team.id, survey.id);
    const buttons = await buttonsTo(a.players[0]);
    expect([...buttons.keys()]).toEqual(["Tuesday", "Wednesday"]);
    await post(buttons.get("Wednesday")!.token, "Wednesday");
    expect(await answers(survey.id)).toEqual([[a.players[0].id, "Wednesday"]]);
  });

  it("means nothing once its choice is gone, even with another one in its place", async () => {
    const survey = await ask();
    const { token, key } = (await buttonsTo(a.players[0])).get("Tuesday")!;
    const [edited] = await db.update(broadcast).set({ options: ["Thursday", "Wednesday"] }).where(eq(broadcast.id, survey.id)).returning();
    expect(choiceFor(edited, key)).toBeUndefined();
    await expect(post(token, "Tuesday")).rejects.toThrow("Pick one of the choices");
    expect(await answers(survey.id)).toEqual([]);
    // Moving a choice doesn't change what its button means.
    expect(choiceFor(edited, choiceKey("Wednesday"))).toBe("Wednesday");
  });

  it("only takes the survey's own choices", async () => {
    const survey = await ask();
    const { token, key } = (await buttonsTo(a.players[0])).get("Tuesday")!;
    for (const bad of ["yes", "", "ack", "tuesday", "Tuesday Wednesday", "__proto__"]) {
      expect(choiceFor(survey, bad), bad).toBeUndefined();
      await expect(post(token, bad), bad).rejects.toThrow("Pick one of the choices");
    }
    // A button's key is only for its link. The page sends the words.
    await expect(post(token, key)).rejects.toThrow("Pick one of the choices");
    expect(choiceFor({ kind: "announcement", options: ["Tuesday"] }, key)).toBeUndefined();
    expect(choiceFor({ kind: "survey", options: null }, key)).toBeUndefined();
    expect(await answers(survey.id)).toEqual([]);
  });

  it("answers only the survey and the player its link is for", async () => {
    const ours = await ask();
    const theirs = await ask(b.team.id, ["Tuesday", "Friday"]);
    const token = (await buttonsTo(b.players[0])).get("Tuesday")!.token;
    // The other team's link has no say in this one, by its choices or its answers.
    await expect(post(token, "Wednesday")).rejects.toThrow("Pick one of the choices");
    await post(token, "Tuesday");
    expect(await answers(ours.id)).toEqual([]);
    expect(await answers(theirs.id)).toEqual([[b.players[0].id, "Tuesday"]]);

    const dan = (await buttonsTo(a.players[0])).get("Wednesday")!.token;
    await post(dan, "Wednesday");
    expect(await answers(ours.id)).toEqual([[a.players[0].id, "Wednesday"]]);
  });

  it("needs a survey link that still works", async () => {
    const survey = await ask();
    const [dan] = a.players;
    const link = { personId: dan.id, teamId: a.team.id };
    const day = 86400_000;
    const tokens = [
      "made-up",
      await issueToken(db, { ...link, kind: "broadcast", broadcastId: survey.id, expiresAt: new Date(0) }),
      await issueToken(db, { ...link, kind: "availability", expiresAt: new Date(Date.now() + day) }),
      await issueToken(db, { ...link, kind: "lineup", matchId: a.matches[0].id, expiresAt: new Date(Date.now() + day) }),
    ];
    for (const token of tokens) await expect(post(token, "Tuesday")).rejects.toThrow("expired");
    expect(await answers(survey.id)).toEqual([]);

    // And a survey link answers nothing else.
    const fd = new FormData();
    for (const [k, v] of Object.entries({ token: (await buttonsTo(dan)).get("Tuesday")!.token, matchId: a.matches[0].id, response: "yes" })) fd.set(k, v);
    await expect(playerAnswerAction(fd)).rejects.toThrow("can't record availability");
    expect(await db.select().from(broadcastRecipient).where(eq(broadcastRecipient.answer, "yes"))).toEqual([]);
  });

  it("returns an inline error instead of throwing when a survey choice or link is invalid", async () => {
    const survey = await ask();
    const { token } = (await buttonsTo(a.players[0])).get("Tuesday")!;
    expect(await submit(token, "Tuesday")).toEqual({});
    expect(await submit(token, "Thursday")).toEqual({ error: "Pick one of the choices" });
    expect(await submit("made-up", "Tuesday")).toEqual({ error: "This link has expired" });
    expect(await answers(survey.id)).toEqual([[a.players[0].id, "Tuesday"]]);
  });
});

describe("the survey page", () => {
  const render = (props: Partial<Parameters<typeof SurveyChoices>[0]>) =>
    renderToStaticMarkup(createElement(SurveyChoices, { token: "t", choices: ["Tuesday", "Wednesday"], saved: null, missed: false, ...props }));
  const chosen = (html: string) => [...html.matchAll(/<button[^>]*value="([^"]*)"[^>]*aria-pressed="true"/g)].map((m) => m[1]);

  it("shows what's saved, and doesn't call a tap from the email saved before it is", () => {
    expect(chosen(render({}))).toEqual([]);
    expect(render({})).not.toMatch(/Saved|Saving/);

    const saved = render({ saved: "Tuesday" });
    expect(chosen(saved)).toEqual(["Tuesday"]);
    expect(saved).toContain("Saved, and you can tap another choice to change it");

    const tapped = render({ saved: "Tuesday", tapped: "Wednesday" });
    expect(chosen(tapped)).toEqual(["Wednesday"]);
    expect(tapped).toContain("Saving…");
    expect(tapped).not.toContain("Saved");
    expect(tapped).toContain('<input type="hidden" name="answer" value="Wednesday"/>');
  });

  it("says so when the tapped choice is gone, and has nothing to send", () => {
    const html = render({ saved: "Tuesday", missed: true });
    expect(html).toContain("isn’t in this survey anymore");
    expect(html).not.toContain('name="answer" value="Tuesday"/>');
    expect(html).not.toContain("onetap");
  });
});
