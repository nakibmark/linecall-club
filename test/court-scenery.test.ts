import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CourtScene, CourtStrip } from "@/components/court";
import { Scenery } from "@/components/court-scenery";
import { THEMES } from "@/db/schema";

const courts = THEMES.filter((theme) => theme !== "quiet");

describe("court scenery", () => {
  it.each(courts)("%s includes its night details in every view without interactive artwork", (court) => {
    for (const view of [{ wide: true }, { phone: true }, {}]) {
      const scene = createElement(Scenery, { court, ...view });
      const art = renderToStaticMarkup(scene);
      // A change of appearance can happen without another render. Nothing in
      // the picture should take focus, animate, or fetch an external asset.
      expect(art).toContain("dark:");
      expect(art).not.toMatch(/<(?:a|button|animate|image)\b|tabindex=|NaN|Infinity/i);
      expect(renderToStaticMarkup(scene)).toBe(art);
    }
    for (const component of [CourtScene, CourtStrip]) {
      expect(renderToStaticMarkup(createElement(component, { court }))).toMatch(/^<div aria-hidden="true"/);
    }
  });

  it("keeps the London flowers on each card when another card leaves the stack", () => {
    const card = () => createElement(CourtStrip, { court: "grass" });
    const html = renderToStaticMarkup(createElement(Fragment, null, card(), card()));
    const definitions = new Set<string>();
    for (const svg of html.match(/<svg\b[\s\S]*?<\/svg>/g) ?? []) {
      const ids = [...svg.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
      for (const id of ids) {
        expect(definitions.has(id)).toBe(false);
        definitions.add(id);
      }
      for (const [, target] of svg.matchAll(/href="#([^"]+)"/g)) expect(ids).toContain(target);
    }
    expect(definitions.size).toBeGreaterThanOrEqual(2);
  });
});
