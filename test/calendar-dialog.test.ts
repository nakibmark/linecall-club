import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { CalendarSubscribe } from "@/components/calendar-subscribe";

vi.mock("@/app/calendar-actions", () => ({ calendarAction: vi.fn() }));

it.each([
  { teamId: "sample-team" },
  { invitation: "sample-invitation" },
])("renders a labelled calendar dialog with explicit dismissal for %o", props => {
  const html = renderToStaticMarkup(createElement(CalendarSubscribe, { ...props, initial: [] }));
  expect(html).toContain('aria-haspopup="dialog"');
  expect(html).toMatch(/<dialog [^>]*aria-labelledby="([^"]+)"[^>]*>[\s\S]*<h2 id="\1"[^>]*>Subscribe to calendar<\/h2>/);
  expect(html).toContain('closedby="closerequest"');
  expect(html).toContain('aria-label="Close calendar settings"');
});
