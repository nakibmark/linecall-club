"use server";

import { z } from "zod";
import { getDb } from "@/db";
import { CALENDAR_SCOPES } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { appUrl } from "@/lib/messaging/notify";
import { createSubscription, revokeSubscription, subscriptions } from "@/lib/calendar/subscriptions";

const command = z.intersection(
  z.union([z.object({ invitation: z.string().regex(/^[\w-]{22}\.[\w-]{22}$/) }), z.object({ teamId: z.uuid() })]),
  z.discriminatedUnion("intent", [
    z.object({ intent: z.literal("create"), scope: z.enum(CALENDAR_SCOPES) }),
    z.object({ intent: z.literal("revoke"), id: z.uuid() }),
  ]),
);

export async function calendarAction(_previous: unknown, form: FormData) {
  const parsed = command.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: "Check the calendar settings and try again" };
  const input = parsed.data;
  const actor = "invitation" in input
    ? { invitation: input.invitation }
    : { captainId: (await requireUser()).id, teamId: input.teamId };
  const db = await getDb();
  const token = input.intent === "create" ? await createSubscription(db, actor, input.scope) : null;
  const revoked = input.intent === "revoke" && await revokeSubscription(db, actor, input.id);
  const links = await subscriptions(db, actor);
  if (!links) return { error: "Calendar access expired, so open a fresh link or sign in again" };
  if (token && input.intent === "create") {
    return { links, scope: input.scope, url: `${appUrl()}/api/calendar/${token}.ics` };
  }
  if (revoked) return { links, message: "Link revoked (you can remove the subscription from your calendar app)" };
  return { links, error: "That subscription changed, so check its current status below" };
}
