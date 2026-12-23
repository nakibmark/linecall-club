import type { Theme } from "@/db/schema";

/** Every theme but Quiet is a court. */
export type Court = Exclude<Theme, "quiet">;
export type Surface = "grass" | "clay" | "hard";

/** Where each court is, in the order the tour visits: the four majors and the nine Masters 1000s. */
export const PLACES: Record<Court, { name: string; surface: Surface }> = {
  hardcourt: { name: "Melbourne", surface: "hard" },
  wisteria: { name: "Indian Wells", surface: "hard" },
  lagoon: { name: "Miami", surface: "hard" },
  montecarlo: { name: "Monte Carlo", surface: "clay" },
  madrid: { name: "Madrid", surface: "clay" },
  rome: { name: "Rome", surface: "clay" },
  clay: { name: "Paris", surface: "clay" },
  grass: { name: "London", surface: "grass" },
  toronto: { name: "Toronto", surface: "hard" },
  cincinnati: { name: "Cincinnati", surface: "hard" },
  newyork: { name: "New York", surface: "hard" },
  shanghai: { name: "Shanghai", surface: "hard" },
  ladefense: { name: "La Défense", surface: "hard" },
};
