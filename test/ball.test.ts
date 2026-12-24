import { describe, expect, it } from "vitest";
import { AT_REST, pixelsPerMetre, rollBall, seamPath, throwBall } from "@/lib/ball";
import { PLACES, type Court } from "@/lib/courts";

const radius = 13;
const height = 0.26 * pixelsPerMetre(radius);
const COURTS = Object.keys(PLACES) as Court[];

/** The highest point between one bounce and the next. */
function peaks(path: ReturnType<typeof throwBall>) {
  const top: number[] = [];
  for (let t = 0; t < path.seconds; t += 0.002) {
    const { height, bounces } = path.at(t);
    top[bounces] = Math.max(top[bounces] ?? 0, height);
  }
  return top;
}

describe("throwBall", () => {
  it.each(COURTS)("stops exactly at the spot on %s, always moving toward it and never below the court", (court) => {
    for (const distance of [40, 147, 420]) {
      const path = throwBall({ distance, radius, court, height });
      expect(path.at(0)).toEqual({ along: 0, height, bounces: 0 });
      let before = 0;
      for (let t = 0; t <= path.seconds + 0.1; t += 0.01) {
        const { along, height } = path.at(t);
        expect(along).toBeGreaterThanOrEqual(before - 1e-6);
        expect(height).toBeGreaterThanOrEqual(0);
        before = along;
      }
      expect(path.at(path.seconds - 0.001).along).toBeCloseTo(distance, 1);
      expect(path.at(path.seconds)).toMatchObject({ along: distance, height: 0 });
      expect(path.seconds).toBeLessThan(2.5);
    }
  });

  it.each(COURTS)("says when it lands on %s, and which moments to draw so that nothing in between is off by a pixel", (court) => {
    for (const from of [{ height }, { height: 40, apex: 90 }]) {
      const path = throwBall({ distance: 147, radius, court, ...from });
      const { landings, landsAt, moments, seconds, at } = path;
      expect(landsAt).toHaveLength(landings.length);
      landsAt.forEach((t, i) => {
        expect(at(t).height).toBeCloseTo(0, 6);
        expect(at(t).along).toBeCloseTo(landings[i], 6);
        expect(moments).toContain(t);
      });
      expect(moments[0]).toBe(0);
      expect(moments.at(-1)).toBe(seconds);
      moments.slice(1).forEach((t, i) => {
        const [a, middle, b] = [at(moments[i]), at((moments[i] + t) / 2), at(t)];
        expect(t).toBeGreaterThan(moments[i]);
        expect(t - moments[i]).toBeLessThanOrEqual(1 / 60 + 1e-9);
        expect(Math.abs(middle.height - (a.height + b.height) / 2)).toBeLessThan(0.5);
        expect(Math.abs(middle.along - (a.along + b.along) / 2)).toBeLessThan(0.5);
      });
    }
  });

  it("bounces lower each time, by the square of the speed it keeps", () => {
    const [drop, first, second, third] = peaks(throwBall({ distance: 140, radius, court: "hardcourt", height }));
    expect(drop).toBeCloseTo(height, 3);
    expect(first / drop).toBeCloseTo(0.75 ** 2, 2);
    expect(second / first).toBeCloseTo(0.75 ** 2, 2);
    expect(third / second).toBeCloseTo(0.75 ** 2, 1);
  });

  it("sits up on clay and stays low on grass", () => {
    const first = (court: Court) => peaks(throwBall({ distance: 140, radius, court, height }))[1];
    expect(first("clay")).toBeGreaterThan(first("hardcourt"));
    expect(first("hardcourt")).toBeGreaterThan(first("grass"));
  });

  it("carries on from mid-air when it's sent somewhere else", () => {
    const path = throwBall({ distance: 100, radius, court: "clay", height: 40, apex: 90 });
    expect(path.at(0).height).toBe(40);
    expect(peaks(path)[0]).toBeCloseTo(90, 1);
  });

  it("shows where a thrown-in answer lands before its card moves on", () => {
    for (const court of COURTS) {
      const path = throwBall({ distance: 147, radius, court, height, backspin: true });
      expect(147 - path.at(1).along).toBeLessThan(radius * 1.5);
    }
  });
});

it("turns the seam as the ball rolls, and brings it back after a full turn", () => {
  const quarter = rollBall(AT_REST, 1, 0, Math.PI / 2);
  expect(seamPath(quarter, radius)).not.toBe(seamPath(AT_REST, radius));
  const full = [1, 2, 3].reduce((turn) => rollBall(turn, 1, 0, Math.PI / 2), quarter);
  full.flat().forEach((n, i) => expect(n).toBeCloseTo(AT_REST.flat()[i], 9));
});
