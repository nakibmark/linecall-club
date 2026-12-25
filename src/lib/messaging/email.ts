import type { Response } from "@/db/schema";

/**
 * The look of every team email: Quiet (docs/design.md), within what mail apps
 * can draw. Styles are inline because Gmail may drop the <style> element,
 * which only holds the dark colors.
 */

export type EmailButton = {
  label: string;
  href: string;
  /** The ink pill, for the one thing most people will do. */
  primary?: boolean;
  /** Fills an availability answer with its color. */
  answer?: Response;
};

export type EmailBlock =
  /** Text. A blank line starts a new paragraph. */
  | string
  | { buttons: EmailButton[] }
  /** An event with its own answers. */
  | { event: string; venue: string | null; buttons: EmailButton[] }
  /** Names or values beside short labels, like a lineup. */
  | { heading: string; rows: [label: string, value: string][] }
  | { heading: string; items: string[] };

/** Both versions of an email from the same content, so the plain text never lacks a link the buttons have. */
export function composeEmail(blocks: EmailBlock[]) {
  const shown = blocks.filter((b) => b !== "");
  return { email: `${shown.map(blockText).join("\n\n")}\n`, html: shown.map(blockHtml).join("") };
}

function blockText(b: EmailBlock): string {
  if (typeof b === "string") return b;
  if ("event" in b) return [`${b.event}${b.venue ? ` @ ${b.venue}` : ""}`, ...b.buttons.map((x) => `  ${x.label}: ${x.href}`)].join("\n");
  if ("buttons" in b) return b.buttons.map((x) => `${x.label}: ${x.href}`).join("\n");
  const heading = /[.:?!]$/.test(b.heading) ? b.heading : `${b.heading}:`;
  return [heading, ...("rows" in b ? b.rows.map(([label, value]) => `${label}: ${value}`) : b.items.map((x) => `- ${x}`))].join("\n");
}

const FONT = "font-family:system-ui,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const INK = "color:#1d1d1f";
const MUTED = "color:#6b6b68";
const HAIRLINE = "border-top:1px solid #e8e8e5";

/** Quiet's dark colors, for the classes used below. */
const DARK =
  ".ink{color:#ececea!important}.muted{color:#a0a09c!important}.line{border-color:#2b2b29!important}" +
  ".btn{color:#ececea!important;border-color:#4a4a47!important}" +
  ".primary{color:#121212!important;background-color:#ececea!important;border-color:#ececea!important}";

function blockHtml(b: EmailBlock): string {
  if (typeof b === "string") {
    return b.split(/\n{2,}/).map((p) => `<p style="margin:0 0 16px">${linked(p).replaceAll("\n", "<br>")}</p>`).join("");
  }
  if ("event" in b) {
    return (
      `<div class="line" style="${HAIRLINE};padding:16px 0 8px"><div style="font-weight:600">${escapeHtml(b.event)}</div>` +
      (b.venue ? `<div class="muted" style="${MUTED}">${escapeHtml(b.venue)}</div>` : "") +
      `<div style="padding-top:12px">${b.buttons.map(button).join("")}</div></div>`
    );
  }
  if ("buttons" in b) return `<div style="padding:4px 0 8px">${b.buttons.map(button).join("")}</div>`;
  const heading = `<h2 style="margin:8px 0;font-size:16px;line-height:24px;font-weight:600">${escapeHtml(b.heading)}</h2>`;
  if ("items" in b) {
    return `${heading}<ul style="margin:0 0 16px;padding:0 0 0 20px">${b.items.map((x) => `<li style="margin:0 0 4px">${escapeHtml(x)}</li>`).join("")}</ul>`;
  }
  const rows = b.rows.map(([label, value]) =>
    `<tr><td class="muted" style="${MUTED};padding:3px 16px 3px 0;vertical-align:top;white-space:nowrap">${escapeHtml(label)}</td>` +
    `<td style="padding:3px 0;vertical-align:top">${escapeHtml(value)}</td></tr>`);
  // Some mail apps reset the font inside tables.
  return `${heading}<table role="presentation" cellpadding="0" cellspacing="0" border="0" class="ink" style="${INK};${FONT};font-size:16px;line-height:24px;margin:0 0 16px">${rows.join("")}</table>`;
}

/** Green, amber and red, the same in light and dark. White text passes WCAG AA on each. */
const ANSWER_COLORS: Record<Response, string> = { yes: "#15803d", maybe: "#b45309", no: "#b91c1c" };

/** 46px tall, which is enough for a thumb. */
function button({ label, href, primary, answer }: EmailButton) {
  const fill = answer ? ANSWER_COLORS[answer] : primary ? "#1d1d1f" : null;
  const look = fill ? `background-color:${fill};border:1px solid ${fill};color:#ffffff` : `border:1px solid #d4d4d0;${INK}`;
  return `<a href="${escapeHtml(href)}" class="${answer ? "answer" : primary ? "btn primary" : "btn"}" style="display:inline-block;margin:0 8px 8px 0;padding:10px 20px;border-radius:999px;font-weight:600;text-align:center;text-decoration:none;${look}">${escapeHtml(label)}</a>`;
}

/** Captains paste links into messages. Not every mail app links them by itself in HTML. */
function linked(text: string) {
  return text.split(/(https?:\/\/[^\s<>"]*[^\s<>".,;:!?)'\]])/).map((part, i) =>
    i % 2 ? `<a href="${escapeHtml(part)}" class="ink" style="${INK}">${escapeHtml(part)}</a>` : escapeHtml(part)).join("");
}

export function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

const names = new Intl.ListFormat("en-US", { type: "conjunction" });

/** The finished email, with who a reply reaches and how to stop at the end of it. */
export function withFooter(msg: { email: string; html?: string }, { captains, stopUrl }: { captains: string[]; stopUrl: string }) {
  const replies = captains.length ? `Replies go to ${names.format(captains)}.` : null;
  const stop = "Stop all email from Line Call Club";
  return {
    text: `${msg.email.trimEnd()}\n\n--\n${replies ? `${replies}\n` : ""}${stop}: ${stopUrl}\n`,
    html: msg.html &&
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">` +
      `<style>:root{color-scheme:light dark}@media (prefers-color-scheme:dark){${DARK}}</style></head><body style="margin:0">` +
      `<div class="ink" style="${INK};${FONT};font-size:16px;line-height:24px;font-variant-numeric:tabular-nums;overflow-wrap:break-word;max-width:560px;margin:0 auto;padding:20px">${msg.html}` +
      `<p class="muted line" style="${MUTED};${HAIRLINE};margin:16px 0 0;padding-top:16px;font-size:13px;line-height:20px">${
        replies ? `${escapeHtml(replies)}<br>` : ""
      }<a href="${escapeHtml(stopUrl)}" class="muted" style="${MUTED}">${stop}</a></p></div></body></html>`,
  };
}
