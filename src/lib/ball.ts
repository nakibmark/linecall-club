import { PLACES, type Court, type Surface } from "./courts";

/**
 * How a tennis ball travels across a court seen from above. Everything is in
 * pixels and seconds, scaled so that the ball's radius on screen is the real
 * 3.35 cm, which is what makes the timing look right at any size.
 */

/** A court's bounce: the speed kept going up, the speed kept going forward, and how much it slows a roll. */
const BOUNCES: Record<Surface, { bounce: number; grip: number; drag: number }> = {
  hard: { bounce: 0.75, grip: 0.66, drag: 0.06 },
  // Stays low and skids.
  grass: { bounce: 0.66, grip: 0.8, drag: 0.12 },
  // Sits up and slows down.
  clay: { bounce: 0.8, grip: 0.55, drag: 0.1 },
};

/** Forward speed kept on every bounce after the first, which takes most of the spin off. */
const LATER_GRIP = 0.94;
/** With backspin the ball checks up, so it bounces out near where it lands instead of running on. */
const BACKSPIN_GRIP = 0.7;
const MAX_BOUNCES = 14;

export const pixelsPerMetre = (radius: number) => radius / 0.0335;

export type Throw = {
  /** Until the ball has stopped. */
  seconds: number;
  /** How far along each bounce is, and when it lands there. */
  landings: number[];
  landsAt: number[];
  /** Moments to draw the ball at, so that straight lines between them look like its real path: each landing, and 60 a second between those. */
  moments: number[];
  at(seconds: number): { along: number; height: number; bounces: number };
};

/**
 * Throws a ball `distance` px so that it bounces, rolls and stops exactly
 * there. It starts `height` px above the court and rises to `apex` first.
 */
export function throwBall({
  distance,
  radius,
  court,
  height = 0,
  apex = height,
  backspin = false,
}: {
  distance: number;
  radius: number;
  court: Court;
  height?: number;
  apex?: number;
  backspin?: boolean;
}): Throw {
  const { bounce, grip, drag } = BOUNCES[PLACES[court].surface];
  const gravity = 9.81 * pixelsPerMetre(radius);
  const hops: { start: number; up: number; height: number; pace: number; along: number }[] = [];
  let up = Math.sqrt(2 * gravity * Math.max(apex - height, 0));
  let from = height;
  let pace = 1;
  let time = 0;
  // Distance covered per unit of forward speed, which is worked out below.
  let along = 0;
  while (hops.length < MAX_BOUNCES) {
    const impact = Math.sqrt(up * up + 2 * gravity * from);
    const flight = (up + impact) / gravity;
    hops.push({ start: time, up, height: from, pace, along });
    time += flight;
    along += pace * flight;
    pace *= (hops.length === 1 ? grip : LATER_GRIP) * (backspin ? BACKSPIN_GRIP : 1);
    up = impact * bounce;
    from = 0;
    if ((up * up) / (2 * gravity) < 0.5) break;
  }
  // The forward speed that uses up the distance: speed * along in the air, then the roll until it stops.
  const roll = (pace * pace) / (2 * drag * gravity);
  const speed = (Math.sqrt(along * along + 4 * roll * distance) - along) / (2 * roll);
  const seconds = time + (speed * pace) / (drag * gravity);
  const landsAt = [...hops.slice(1).map((h) => h.start), time];
  const legs = [0, ...landsAt, seconds];
  return {
    seconds,
    landings: [...hops.slice(1).map((h) => h.along * speed), along * speed],
    landsAt,
    moments: legs.flatMap((from, i) => {
      const steps = i ? Math.ceil((from - legs[i - 1]) * 60) : 1;
      return Array.from({ length: steps }, (_, step) => (i ? legs[i - 1] + ((from - legs[i - 1]) * (step + 1)) / steps : 0));
    }),
    at(t) {
      if (t >= seconds) return { along: distance, height: 0, bounces: hops.length };
      if (t >= time) {
        const rolling = t - time;
        return { along: speed * (along + pace * rolling) - (drag * gravity * rolling * rolling) / 2, height: 0, bounces: hops.length };
      }
      const i = hops.findLastIndex((h) => t >= h.start);
      const h = hops[Math.max(i, 0)];
      const air = Math.max(t - h.start, 0);
      return { along: speed * (h.along + h.pace * air), height: Math.max(h.height + h.up * air - (gravity * air * air) / 2, 0), bounces: Math.max(i, 0) };
    },
  };
}

/** How the ball is turned, as a rotation matrix. */
export type Turn = readonly (readonly [number, number, number])[];

/** Rolls the ball by `angle` in the direction (x, y), a unit vector on the court. */
export function rollBall(turn: Turn, x: number, y: number, angle: number): Turn {
  const [ax, ay] = [-y, x];
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const k = 1 - c;
  const by = [
    [c + ax * ax * k, ax * ay * k, ay * s],
    [ax * ay * k, c + ay * ay * k, -ax * s],
    [-ay * s, ax * s, c],
  ];
  const cell = (row: number[], j: number) => row[0] * turn[0][j] + row[1] * turn[1][j] + row[2] * turn[2][j];
  return by.map((row) => [cell(row, 0), cell(row, 1), cell(row, 2)] as const);
}

/** A ball at rest, turned so that its seam shows well. */
export const AT_REST: Turn = rollBall(rollBall([[1, 0, 0], [0, 1, 0], [0, 0, 1]], 0, -1, 0.5), 1, 0, 0.6);

const SEAM = Array.from({ length: 73 }, (_, i) => {
  const t = (i / 72) * Math.PI * 2;
  return [0.75 * Math.cos(t) + 0.25 * Math.cos(3 * t), 0.75 * Math.sin(t) - 0.25 * Math.sin(3 * t), 0.866 * Math.sin(2 * t)];
});

/** The part of the ball's seam that faces up, as an SVG path around (0, 0). */
export function seamPath(turn: Turn, radius: number) {
  let path = "";
  let drawing = false;
  for (const p of SEAM) {
    const [x, y, z] = turn.map((row) => row[0] * p[0] + row[1] * p[1] + row[2] * p[2]);
    if (z > 0.02) path += `${drawing ? "L" : "M"}${(x * radius * 0.97).toFixed(1)} ${(y * radius * 0.97).toFixed(1)}`;
    drawing = z > 0.02;
  }
  return path;
}
