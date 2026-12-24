export function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

const names = new Intl.ListFormat("en-US", { type: "conjunction" });

/** Who a reply reaches and how to stop, at the end of every team email. */
export function withFooter(msg: { email: string; html?: string }, { captains, stopUrl }: { captains: string[]; stopUrl: string }) {
  const replies = captains.length ? `Replies go to ${names.format(captains)}.` : null;
  const stop = "Stop all email from Line Call Club";
  return {
    text: `${msg.email.trimEnd()}\n\n--\n${replies ? `${replies}\n` : ""}${stop}: ${stopUrl}\n`,
    html: msg.html && `${msg.html}<p style="margin-top:28px;font-family:system-ui,sans-serif;font-size:12px;color:#666">${
      replies ? `${escapeHtml(replies)}<br>` : ""
    }<a href="${stopUrl}" style="color:#666">${stop}</a></p>`,
  };
}
