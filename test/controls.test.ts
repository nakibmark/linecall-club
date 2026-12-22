import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { AnswerCell } from "@/components/answer-cell";
import { FilterForm, filterUrl } from "@/components/filter-form";
import { SubmitButton } from "@/components/forms";
import { Tabs } from "@/components/kit";

vi.mock("@/app/actions", () => ({ captainSetAnswerAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

it("builds filter URLs from the values that are set", () => {
  expect(filterUrl("/teams/t/schedule", { kind: undefined, location: "", when: "past" })).toBe("/teams/t/schedule?when=past");
  expect(filterUrl("/teams/t/schedule", { location: "Club & Courts" })).toBe("/teams/t/schedule?location=Club+%26+Courts");
  expect(filterUrl("/teams/t/schedule", { location: "" })).toBe("/teams/t/schedule");
});

it("filters without JavaScript through a plain GET form that keeps the other filters", () => {
  const html = renderToStaticMarkup(
    createElement(FilterForm, {
      action: "/teams/t/schedule",
      keep: { kind: "practice", view: undefined },
      selects: [{ name: "when", label: "Status", value: "past", options: [{ value: "upcoming", label: "Upcoming" }, { value: "past", label: "Past" }] }],
    }),
  );
  expect(html).toMatch(/<form [^>]*action="\/teams\/t\/schedule" method="get">/);
  expect(html).toContain('<input type="hidden" name="kind" value="practice"/>');
  expect(html).not.toContain('name="view"');
  expect(html).toContain('<option value="past" selected="">Past</option>');
  expect(html).toMatch(/<noscript><button[^>]*>Apply<\/button><\/noscript>/);
});

it("offers a blank answer only while there is none", () => {
  const cell = (answer: "yes" | null) =>
    renderToStaticMarkup(createElement(AnswerCell, { teamId: "t", matchId: "m", personId: "p", answer, asked: true, label: "Pat, Sat" }));
  expect(cell(null)).toContain('<option value="" selected="">No answer</option>');
  expect(cell(null)).toContain("<svg ");
  expect(cell("yes")).not.toContain('value=""');
  expect(cell("yes")).toContain('<option value="yes" selected="">Yes</option>');
});

it("marks the saved choice as pressed, and leaves ordinary buttons unmarked", () => {
  const button = (pressed?: boolean) => {
    const props = { name: "response", value: "yes", pressed, children: "Yes" };
    return renderToStaticMarkup(createElement(SubmitButton, props));
  };
  expect(button(true)).toContain('aria-pressed="true"');
  expect(button(false)).toContain('aria-pressed="false"');
  expect(button()).not.toContain("aria-pressed");
});

it("links tabs and marks the current one", () => {
  const html = renderToStaticMarkup(
    createElement(Tabs, { label: "View", items: [{ href: "/a", label: "List", active: true }, { href: "/a?view=calendar", label: "Calendar", active: false }] }),
  );
  expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  expect(html).toMatch(/<a [^>]*href="\/a\?view=calendar"/);
});
