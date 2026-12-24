export type SentEmail = { to: string; subject: string; text: string; html?: string; reply_to?: string[]; headers?: Record<string, string> };

/** The emails in one request to Resend, sent alone or as a batch. */
export const emailsIn = (init?: RequestInit): SentEmail[] => [JSON.parse(String(init?.body))].flat();

/** Answer a request the way Resend does, refusing the emails `refuse` gives a reason for. */
export function resendReply(url: unknown, init?: RequestInit, refuse: (e: SentEmail) => string | false = () => false) {
  const emails = emailsIn(init);
  const errors = emails.flatMap((e, index) => {
    const message = refuse(e);
    return message ? [{ index, message }] : [];
  });
  const data = emails.slice(errors.length).map(() => ({ id: crypto.randomUUID() }));
  if (String(url).endsWith("/emails/batch")) return Response.json({ data, errors });
  return errors.length ? Response.json({ name: "validation_error", message: errors[0].message }, { status: 422 }) : Response.json(data[0]);
}
