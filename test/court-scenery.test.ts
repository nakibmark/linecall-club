import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CourtScene, CourtStrip } from "@/components/court";
import { Scenery } from "@/components/court-scenery";
import { ParisCat } from "@/components/paris-cat";
import { THEMES } from "@/db/schema";
import { courtOf } from "@/lib/preferences";

const courts = THEMES.filter((theme) => theme !== "quiet");

it("keeps both hidden cats decorative and exclusive to Paris after dark with whimsy on", () => {
  for (const theme of THEMES) {
    for (const whimsy of [true, false]) {
      const court = courtOf({ theme, whimsy });
      const cats = (["peek", "sleep"] as const).map((pose) => renderToStaticMarkup(createElement(ParisCat, { court, pose })));
      if (theme !== "clay" || !whimsy) {
        expect(cats).toEqual(["", ""]);
        continue;
      }
      expect(cats[0]).not.toBe(cats[1]);
      for (const cat of cats) {
        expect(cat).toContain('aria-hidden="true"');
        const classes = cat.match(/^<svg [^>]*class="([^"]+)"/)?.[1].split(" ");
        expect(classes).toEqual(expect.arrayContaining(["pointer-events-none", "hidden", "dark:block"]));
      }
    }
  }
});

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

  // Nothing is lit in a shadow, and one thing at a time keeps the court uncluttered.
  it.each(courts)("%s swaps its one hint by day for one surprise after dark", (court) => {
    for (const view of [{ wide: true }, { phone: true }, {}]) {
      const art = renderToStaticMarkup(createElement(Scenery, { court, ...view }));
      const [day, night, ...rest] = art.match(/<svg\b[\s\S]*?<\/svg>/g) ?? [];
      expect(rest).toEqual([]);
      expect(day).toMatch(/^<svg[^>]*>(?:<g transform="[^"]*">)?<g (?:transform="[^"]*" )?class="[^"]*\bdark:hidden\b[^"]*">/);
      expect(day).not.toContain("dark:block");
      expect(night).toMatch(/^<svg[^>]*><g class="hidden dark:block"/);
    }
  });

  // Players answer from a stack of cards. A drawing that refers to another by id breaks when the card holding that id leaves.
  it.each(courts)("keeps the %s artwork on each card when another card leaves the stack", (court) => {
    const html = renderToStaticMarkup(createElement(Fragment, null, createElement(CourtStrip, { court }), createElement(CourtStrip, { court })));
    expect(html.match(/<svg\b/g)).toHaveLength(4);
    expect(html).not.toMatch(/ id="|href="#|url\(#/);
  });
});
