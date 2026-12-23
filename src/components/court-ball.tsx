"use client";

import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import type { Response } from "@/db/schema";
import { AT_REST, pixelsPerMetre, rollBall, seamPath, throwBall, type Turn } from "@/lib/ball";
import { PLACES, type Court } from "@/lib/courts";
import { cn } from "./kit";

type Spot = readonly [x: number, y: number];

/** Late afternoon has one long shadow. At night there is one for each floodlight. */
const LIGHTS = [
  { from: 0.486, elevation: 0.44, strength: 0.28, when: "dark:hidden" },
  ...[0.5, 2.55, -0.75, -2.45].map((from) => ({ from, elevation: 0.4, strength: 0.14, when: "hidden dark:block" })),
];
/** How far above the court it's seen from, in metres. A ball that comes closer looks bigger. */
const CAMERA = 1.5;

const ballTransform = (radius: number, [x, y]: Spot, height: number) => {
  const camera = CAMERA * pixelsPerMetre(radius);
  return `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) scale(${(camera / (camera - height)).toFixed(4)})`;
};
/** The shadow slides away from the ball as it rises, and meets it again as it lands. */
const shadowStyle = (radius: number, [x, y]: Spot, height: number, light: (typeof LIGHTS)[number]) => {
  const away = (height + radius) / Math.tan(light.elevation);
  return {
    transform: `translate(${(x + Math.cos(light.from) * away).toFixed(2)}px, ${(y + Math.sin(light.from) * away).toFixed(2)}px) rotate(${light.from}rad)`,
    opacity: (light.strength * (1 - 0.5 * Math.min(1, height / (0.35 * pixelsPerMetre(radius))))).toFixed(3),
  };
};

/**
 * A ball and its shadows, `at` a place measured from where `className` puts
 * it, or out of sight without one. Only drawn once here: `useThrow` moves it.
 */
function Ball({ ref, radius, at, className, onClick }: { ref: RefObject<HTMLDivElement | null>; radius: number; at: Spot | null; className: string; onClick?: () => void }) {
  const spot = at ?? ([0, 0] as const);
  return (
    <div ref={ref} className={cn("absolute size-0", className)} style={{ visibility: at ? "visible" : "hidden" }}>
      <div data-marks />
      {LIGHTS.map((light) => {
        const [w, h] = [(radius * 2) / Math.sin(light.elevation), radius * 1.94];
        return (
          <i
            key={light.from}
            data-shadow
            className={cn("absolute rounded-full bg-black", light.when)}
            style={{ width: `${w.toFixed(1)}px`, height: `${h.toFixed(1)}px`, margin: `${(-h / 2).toFixed(1)}px ${(-w / 2).toFixed(1)}px`, ...shadowStyle(radius, spot, 0, light) }}
          />
        );
      })}
      <div data-ball className="absolute size-0 will-change-transform" style={{ transform: ballTransform(radius, spot, 0) }}>
        <svg
          viewBox={`${-radius} ${-radius} ${radius * 2} ${radius * 2}`}
          width={radius * 2}
          height={radius * 2}
          className="absolute max-w-none"
          style={{ left: -radius, top: -radius }}
          onClick={onClick}
        >
          <circle r={radius} fill="#dcef3a" />
          <path d={seamPath(AT_REST, radius)} fill="none" stroke="#fff" strokeWidth={radius / 6.5} strokeLinecap="round" />
        </svg>
      </div>
    </div>
  );
}

/** Clay keeps a mark where the ball bounced. */
function markClay(root: HTMLElement, radius: number, [x, y]: Spot, angle: number, faint: number) {
  const el = document.createElement("i");
  el.className = "absolute rounded-full bg-black";
  Object.assign(el.style, {
    width: `${radius * 1.9}px`,
    height: `${radius}px`,
    margin: `${-radius / 2}px ${-radius * 0.95}px`,
    transform: `translate(${x}px, ${y}px) rotate(${angle}rad)`,
    opacity: `${0.26 * faint}`,
  });
  root.querySelector("[data-marks]")?.append(el);
}

/**
 * Moves a `Ball` without rendering it again, since it changes on every frame.
 * With reduced motion it is simply there.
 */
function useThrow(ref: RefObject<HTMLDivElement | null>, { radius, court, at }: { radius: number; court: Court; at: Spot | null }) {
  const ball = useRef<{ at: Spot; height: number; turn: Turn; frame: number }>({ at: at ?? [0, 0], height: 0, turn: AT_REST, frame: 0 });

  function draw(root: HTMLElement) {
    const { at, height, turn } = ball.current;
    root.querySelectorAll<HTMLElement>("[data-shadow]").forEach((el, i) => Object.assign(el.style, shadowStyle(radius, at, height, LIGHTS[i])));
    root.querySelector<HTMLElement>("[data-ball]")!.style.transform = ballTransform(radius, at, height);
    root.querySelector("[data-ball] path")!.setAttribute("d", seamPath(turn, radius));
  }

  /** Bounces the ball over to a spot, from where it is or thrown in from somewhere else, `height` metres up. */
  function send(to: Spot, thrown?: { from: Spot; height: number; backspin?: boolean }) {
    const root = ref.current;
    if (!root) return;
    const b = ball.current;
    cancelAnimationFrame(b.frame);
    root.style.visibility = "visible";
    root.querySelector("[data-marks]")?.replaceChildren();
    const from = thrown?.from ?? b.at;
    const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
    const distance = Math.hypot(dx, dy);
    if (!distance || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      Object.assign(b, { at: to, height: 0 });
      draw(root);
      return;
    }
    const [ux, uy] = [dx / distance, dy / distance];
    const metre = pixelsPerMetre(radius);
    // One that's changing its mind in mid-air carries on from there.
    const height = thrown ? thrown.height * metre : b.height;
    const apex = thrown ? height : Math.max(height, 0.07 * metre + 0.45 * distance);
    const path = throwBall({ distance, radius, court, height, apex, backspin: thrown?.backspin });
    let began: number | undefined;
    let bounces = 0;
    let along = 0;
    const step = (time: number) => {
      if (!root.isConnected) return;
      began ??= time;
      const seconds = (time - began) / 1000;
      const now = path.at(seconds);
      for (; PLACES[court].surface === "clay" && bounces < Math.min(now.bounces, 5); bounces++) {
        const landed = path.landings[bounces];
        markClay(root, radius, [from[0] + ux * landed, from[1] + uy * landed], Math.atan2(uy, ux), 0.73 ** bounces);
      }
      b.turn = rollBall(b.turn, ux, uy, ((now.along - along) / radius) * (now.bounces ? 1 : 0.4));
      along = now.along;
      b.at = [from[0] + ux * along, from[1] + uy * along];
      b.height = now.height;
      draw(root);
      if (seconds < path.seconds) b.frame = requestAnimationFrame(step);
    };
    b.frame = requestAnimationFrame(step);
  }

  function hide() {
    cancelAnimationFrame(ball.current.frame);
    if (ref.current) ref.current.style.visibility = "hidden";
  }

  return { send, hide };
}

/** Around the ball's place on Overview, next to where the lines meet. */
const KNOCKS: Record<"wide" | "phone", readonly Spot[]> = {
  wide: [[0, 0], [82, 30], [-39, -134], [36, -100]],
  phone: [[0, 0], [70, -26], [-84, 34], [-60, -18]],
};
// Read the same container query that positions the ball, including at larger text sizes.
const wideCourt = (root: HTMLElement) => getComputedStyle(root).getPropertyValue("--court-wide") === "1";

/**
 * The ball on Overview's court. It comes in every time the page is shown, and
 * again on a new court. Clicking it knocks it somewhere else, just for fun.
 */
export function HeroBall({ court }: { court: Court }) {
  const ref = useRef<HTMLDivElement>(null);
  const { send, hide } = useThrow(ref, { radius: 15, court, at: null });
  const knock = useRef(0);

  const serve = useEffectEvent(() => {
    const root = ref.current;
    const scene = root?.offsetParent;
    if (!root || !scene) return;
    knock.current = 0;
    send([0, 0], { from: [scene.clientWidth - root.offsetLeft + 40, wideCourt(root) ? 96 : 24], height: 0.34 });
  });
  const clear = useEffectEvent(hide);

  // Next.js hides a page that's left instead of removing it, and runs this again when it's back.
  useEffect(() => {
    serve();
    return () => clear();
  }, [court]);

  return (
    <Ball
      ref={ref}
      radius={15}
      at={null}
      className="right-[220px] bottom-[72px] @3xl/team:right-[300px] @3xl/team:bottom-[110px] @3xl/team:[--court-wide:1]"
      onClick={() => {
        const spots = KNOCKS[ref.current && wideCourt(ref.current) ? "wide" : "phone"];
        knock.current = (knock.current + 1) % spots.length;
        send(spots[knock.current]);
      }}
    />
  );
}

/** Where each answer lands, from the middle of the line: in, on the line, out. */
const CALLS: Record<Response, Spot> = { yes: [64, -10], maybe: [-3, 2], no: [-72, 16] };
/** Where the ball comes from, out of sight past the nearest edge, so the call is clear before the card moves on. */
function comesFrom(answer: Response, { clientWidth: w, clientHeight: h }: Element): Spot {
  if (answer === "yes") return [w / 2 + 28, -42];
  return answer === "no" ? [-w / 2 - 28, -26] : [66, -h / 2 - 28];
}

/**
 * A player's answer as a line call: Yes is in, If needed catches the line and
 * No is out. `arriving` throws in an answer that the page opened with.
 */
export function CallBall({ court, answer, arriving }: { court: Court; answer: Response | null; arriving?: boolean }) {
  const [opening] = useState(arriving ? null : answer);
  const at = opening && CALLS[opening];
  const ref = useRef<HTMLDivElement>(null);
  const { send, hide } = useThrow(ref, { radius: 13, court, at });
  const shown = useRef(opening);

  useEffect(() => {
    const before = shown.current;
    if (answer === before) return;
    shown.current = answer;
    const strip = ref.current?.offsetParent;
    if (!answer) hide();
    else send(CALLS[answer], before || !strip ? undefined : { from: comesFrom(answer, strip), height: 0.26, backspin: true });
  });

  return <Ball ref={ref} radius={13} at={at} className="top-1/2 left-1/2" />;
}
