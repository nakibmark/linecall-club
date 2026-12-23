import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PLACES, type Court } from "@/lib/courts";

const css = readFileSync("src/app/court/court.css", "utf8");
const TOKENS = ["accent", "court", "court-2", "racket"] as const;
type Colors = Record<(typeof TOKENS)[number], string>;

function colorsOf(court: Court): { light: Colors; dark: Colors } {
  const block = css.match(new RegExp(`\\[data-theme="${court}"\\] \\{(.*?)\\n\\}`, "s"))?.[1] ?? "";
  const [light, dark = ""] = block.split("@variant dark");
  const read = (part: string) => Object.fromEntries(TOKENS.map((t) => [t, part.match(new RegExp(`--${t}: (#[0-9a-f]{6});`))?.[1]])) as Colors;
  return { light: read(light), dark: read(dark) };
}

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const luminance = (rgb: number[]) => {
  const [r, g, b] = rgb.map((c) => c / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
function contrast(a: number[], b: number[]) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

describe("court colors", () => {
  const white = channels("#ffffff");
  const pages = { light: white, dark: channels("#121212") };

  it.each(Object.keys(PLACES) as Court[])("%s reads in light and dark", (court) => {
    const colors = colorsOf(court);
    for (const mode of ["light", "dark"] as const) {
      const { accent, racket, ...paint } = colors[mode];
      expect(racket).toMatch(/^#/);
      // White text, with some to spare because the grit makes the paint a little lighter.
      expect(contrast(white, channels(paint.court))).toBeGreaterThan(5.1);
      // Focus outlines and icons on the paint around a hardcourt. Clay and grass have text there too.
      expect(contrast(white, channels(paint["court-2"]))).toBeGreaterThan(PLACES[court].surface === "hard" ? 3 : 4.8);
      // The accent as text and buttons on the page, and as text on the tint it gets with whimsy off.
      const ink = channels(accent);
      const tint = ink.map((c, i) => c * 0.14 + pages[mode][i] * 0.86);
      expect(contrast(ink, pages[mode])).toBeGreaterThan(4.5);
      expect(contrast(ink, tint)).toBeGreaterThan(4.5);
    }
  });
});
