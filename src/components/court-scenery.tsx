import type { ReactNode } from "react";
import type { Court } from "@/lib/courts";
import { Beach, Garden, Marble, Tram, type CourtView } from "./court-grounds";
import { Cab, FoldedFan, Lamp, Moth, Rain } from "./court-night";
import { cn } from "./kit";

/*
 * Shadows, objects on the court and glimpses of the grounds at its edge.
 * Small views use a 268 by 136 canvas. The line runs down the middle of a
 * player card or preview, and along the bottom of a phone Overview. A wide
 * Overview uses 784 by 316, with the line near x = 480.
 */
const SMALL = { width: 268, height: 136 };
const WIDE = { width: 784, height: 316 };

type Point = [x: number, y: number];

const px = (n: number) => Number(n.toFixed(1));
const times = <T,>(length: number, draw: (i: number) => T) => Array.from({ length }, (_, i) => draw(i));

/** The same numbers every time, so the server and the browser scatter things alike. */
function scatter(seed: number) {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

/** Drawn in one group, so that where parts of a shadow overlap it doesn't get darker. */
function Shadow({ at, children, className }: { at?: string; children: ReactNode; className?: string }) {
  return (
    <g transform={at} className={cn("opacity-20 dark:opacity-35", className)}>
      {children}
    </g>
  );
}

/** Something lying on the court, with its own shadow falling the same way however it's turned. */
function Lying({ x, y, turn, size, shape, children }: { x: number; y: number; turn: number; size: number; shape: ReactNode; children: ReactNode }) {
  const pose = `rotate(${px(turn)}) scale(${size.toFixed(2)})`;
  return (
    <g transform={`translate(${px(x)} ${px(y)})`}>
      <g transform={`translate(4 5) ${pose}`} opacity={0.25}>
        {shape}
      </g>
      <g transform={pose}>{children}</g>
    </g>
  );
}

/** Melbourne: gulls, which come for the crumbs. */
function Gulls({ small, phone }: CourtView) {
  const wing = "M4-13C20-28 40-32 57-25C76-17 94-3 106 15C90 5 74 1 57 2C38 3 20 7 5 11Z";
  const poses = phone
    ? ["translate(106 64) rotate(32) scale(.86)", "translate(206 124) rotate(44) scale(.52)"]
    : small
      ? ["translate(66 42) rotate(28) scale(.55)", "translate(121 97) rotate(44) scale(.36)"]
      : ["translate(487 118) rotate(38) scale(.78)", "translate(397 41) rotate(28) scale(.45)"];
  return (
    <Shadow className="dark:hidden">
      {poses.map((at) => (
        <g key={at} transform={at}>
          <path d="M0-30C5-30 8-21 8-10L6 14L12 32L0 28L-12 32L-6 14L-8-10C-8-21-5-30 0-30Z" />
          <path d={wing} />
          <path d={wing} transform="scale(-1 1)" />
        </g>
      ))}
    </Shadow>
  );
}

/** Indian Wells: fallen bougainvillea, in single papery petals and in threes around a small white flower. */
function Bougainvillea({ small }: { small: boolean }) {
  const { width, height } = small ? SMALL : WIDE;
  const next = scatter(77);
  const petal = "M0 1C-9-2-10-12 0-19C10-12 9-2 0 1Z";
  return times(small ? 9 : 22, (i) => {
    const [x, y, turn, size] = [width * (0.55 + next() * 0.46), next() * height, next() * 360, 0.7 + next() * 0.4];
    const pink = next() > 0.5 ? "#ff5cae" : "#ff8ccb";
    const turns = i % 3 === 0 ? [0, 120, 240] : [0];
    return (
      <Lying key={i} x={x} y={y} turn={turn} size={size} shape={turns.map((t) => <path key={t} d={petal} transform={`rotate(${t})`} />)}>
        {turns.map((t) => (
          <g key={t} transform={`rotate(${t})`}>
            <path d={petal} fill={pink} />
            <path d="M0-2V-14" stroke="#c22a7c" strokeWidth={0.9} opacity={0.6} />
          </g>
        ))}
        {turns.length > 1 && <circle r={2.6} fill="#fff8e6" />}
      </Lying>
    );
  });
}

/** Miami. The leaflets bend towards the tip on both sides of the curved stem. */
function Palm({ small, phone }: CourtView) {
  const at = phone ? "translate(-13 -27) rotate(22) scale(1.05)" : small ? "translate(-13 -12) rotate(18) scale(.61)" : "translate(323 -30) rotate(24) scale(1.2)";
  const leaflets = times(14, (i) => {
    const x = 12 + i * 16;
    const y = 0.0016 * x * x - 0.2 * x;
    const length = 106 - 0.78 * i - 0.84 * (i - 5) ** 2;
    const upper = `q${px(length * 0.32)} ${px(-length * 0.6)} ${px(length)} ${px(-length * 0.7)}q${px(-length * 0.51)} ${px(length * 0.25)} ${px(9 - length)} ${px(length * 0.72)}z`;
    const lower = `q${px(length * 0.35)} ${px(length * 0.74)} ${px(length * 0.76)} ${px(length * 0.97)}q${px(-length * 0.49)} ${px(-length * 0.05)} ${px(-length * 0.9)} ${px(-length * 1.01)}z`;
    return `M${x} ${px(y)}${upper}M${x + 5} ${px(y)}${lower}`;
  });
  return (
    <Shadow at={at}>
      <path d={`M0-5Q140-31 266 58Q140-22 0 6Z${leaflets.join("")}`} />
    </Shadow>
  );
}

/** Half a cypress from its foot to its tip: how far up, and how wide there. The sprays of leaves point up, so each one ends in a notch. */
const CYPRESS: Point[] = [[0.05, 0.16], [0.06, 0.5], [0.13, 0.86], [0.15, 0.78], [0.24, 1], [0.265, 0.9], [0.35, 0.99], [0.375, 0.86], [0.46, 0.9], [0.485, 0.76], [0.57, 0.78], [0.595, 0.63], [0.68, 0.62], [0.705, 0.48], [0.79, 0.44], [0.815, 0.3], [0.89, 0.24], [0.91, 0.14]];

/** The cypresses around the club at Monte Carlo, standing past the top edge like the tower in Paris. */
function Cypresses({ small, phone }: CourtView) {
  const cypress = (x: number, tall: number, wide: number) => {
    // The two sides are a little different, so it doesn't look cut from folded paper.
    const side = (way: 1 | -1, slip: number) => CYPRESS.map(([up, out]) => `${px(x + way * out * wide)} ${px(-(up + slip) * tall)}`);
    return `M${x - wide * 0.16} 0L${side(-1, 0).join("L")}L${x + 2} ${-tall}L${side(1, 0.022).reverse().join("L")}L${x + wide * 0.16} 0Z`;
  };
  const cast = phone ? "translate(26 -14) rotate(-34) skewX(18) scale(1.05 -1.2)" : small ? "translate(150 -14) rotate(-24) skewX(24) scale(.52 -.6)" : "translate(430 -34) rotate(-14) skewX(26) scale(1.06 -1.2)";
  return (
    <Shadow at={cast}>
      <path d={cypress(-62, 192, 16) + cypress(-32, 288, 21) + cypress(44, 236, 19)} />
    </Shadow>
  );
}

/** Monte Carlo: the sea. The courts are on a terrace, so past its wall the sailboats are far below. */
function Terrace({ small, phone }: CourtView) {
  // The wall's edge from top to bottom, which side of it the sea is on, and what's on the water.
  const { from, to, sea, boats, waves }: { from: Point; to: Point; sea: 1 | -1; boats: string[]; waves: Point[] } = phone
    ? { from: [286, -8], to: [152, 158], sea: 1, boats: ["translate(240 104) rotate(30) scale(.62)"], waves: [[206, 130], [258, 58]] }
    : small
      ? { from: [92, -10], to: [22, 147], sea: -1, boats: ["translate(36 38) rotate(28) scale(.58)"], waves: [[10, 98], [12, 14]] }
      : { from: [796, -20], to: [626, 336], sea: 1, boats: ["translate(746 196) rotate(24) scale(.92)", "translate(700 286) rotate(30) scale(.6)"], waves: [[742, 296], [768, 262], [770, 106]] };
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const [outX, outY] = [(sea * (to[1] - from[1])) / length, (sea * (from[0] - to[0])) / length];
  /** A band along the wall, between two distances out from its edge. */
  const band = (near: number, far: number) => {
    const at = ([x, y]: Point, out: number) => `${px(x + outX * out)} ${px(y + outY * out)}`;
    return `M${at(from, near)}L${at(to, near)}L${at(to, far)}L${at(from, far)}Z`;
  };
  const thick = small ? 8 : 12;
  const sails = "M-1-12L29 3Q29 27 10 42Q9 14-1-12ZM0-45Q20-30 28-3Q14-7 4-13Q3-29 0-45Z";
  return (
    <>
      <path d={band(0, 400)} className="fill-[#0d84ad] dark:fill-[#0c4059]" />
      <path d={waves.map(([x, y]) => `M${x - 13} ${y}q6.5-6 13 0t13 0`).join("")} fill="none" stroke="#fff" strokeWidth={small ? 1.8 : 2.4} strokeLinecap="round" opacity={0.4} />
      <path d={band(thick, thick * 3.6)} opacity={0.22} />
      {boats.map((at) => (
        <g key={at} transform={at}>
          <path d="M-3 34C-7 58-12 78-21 104H-14C-8 84-4 66 0 48C4 66 8 84 14 104H21C12 78 7 58 3 34Z" fill="#fff" opacity={0.35} />
          <path d="M0-44C12-24 14 6 9 36H-9C-14 6-12-24 0-44Z" fill="#7a3f1f" />
          <path d="M0-32C7-16 9 8 6 31H-6C-9 8-7-16 0-32Z" fill="#dcae7c" />
          <path d={sails} transform="translate(4 5)" opacity={0.25} />
          <path d={sails} fill="#fff" className="dark:fill-[#b1cadd]" />
          <Lamp x={-8} y={-4} r={3.2} color="#ff4027" />
          <Lamp x={12} y={-4} r={3.2} color="#35e6b7" />
          <Lamp x={0} y={33} r={4.2} />
          <path className="hidden dark:block" d="M-6 46H6M-3 52H9M-6 58H1" stroke="#ffd891" strokeWidth="2.5" strokeLinecap="round" opacity=".72" />
        </g>
      ))}
      <path d={band(0, thick)} className="fill-[#f0e2cb] dark:fill-[#a3937c]" />
      <path d={band(thick, thick * 1.45)} className="fill-[#c4aa88] dark:fill-[#6f6250]" />
      {small && !phone && <Cypresses small phone={false} />}
    </>
  );
}

/** Madrid: a hand fan, left open. */
function OpenFan({ small }: { small: boolean }) {
  const [folds, from, step] = [16, -75, 150 / 16];
  const at = (angle: number, r: number) => {
    const a = (angle * Math.PI) / 180;
    return `${px(Math.sin(a) * r)} ${px(-Math.cos(a) * r)}`;
  };
  const wedge = (i: number, inner: number, outer: number) => {
    const [a, b] = [from + i * step, from + (i + 1) * step];
    return `M${at(a, inner)}L${at(a, outer)}Q${at((a + b) / 2, outer + 4)} ${at(b, outer)}L${at(b, inner)}Z`;
  };
  const ribs = times(folds + 1, (i) => `M0 0L${at(from + i * step, 44)}`).join("");
  const leaf = times(folds, (i) => wedge(i, 40, 92)).join("");
  return (
    <Lying
      {...(small ? { x: 226, y: 138, turn: -14, size: 0.84 } : { x: 640, y: 318, turn: -16, size: 1 })}
      shape={
        <>
          <path d={leaf} />
          <path d={ribs} stroke="#000" strokeWidth={4} />
        </>
      }
    >
      <path d={ribs} stroke="#2b1a14" strokeWidth={3.4} strokeLinecap="round" />
      {times(folds, (i) => (
        <path key={i} d={wedge(i, 40, 92)} fill={i % 2 ? "#0f9488" : "#19b3a4"} />
      ))}
      <path d={times(folds, (i) => wedge(i, 82, 88)).join("")} fill="#fff" opacity={0.85} />
      <circle r={5} fill="#2b1a14" />
    </Lying>
  );
}

function Fan({ small }: CourtView) {
  return (
    <>
      <g className="dark:hidden"><OpenFan small={small} /></g>
      <FoldedFan small={small} />
    </>
  );
}

/** Rome: umbrella pines. */
function Pines({ small, phone }: CourtView) {
  const poses = phone
    ? ["matrix(1 -.14 -1.02 -1.16 26 -16)", "matrix(.78 -.14 -.73 -.87 147 -16)"]
    : small
      ? ["matrix(.73 -.12 -.58 -.7 21 -12)", "matrix(.55 -.08 -.4 -.5 110 -10)"]
      : ["matrix(1.14 -.18 -1.2 -1.28 300 -16)", "matrix(.83 -.15 -.91 -.83 479 -11)"];
  return (
    <Shadow>
      {poses.map((at) => (
        <g key={at} transform={at}>
          <path d="M-5 20C-3-20-10-50 1-88L-7-115M-2-77Q-10-92-45-111M-23-97L-21-114M-6-60Q-1-88 38-108M12-91L17-118" fill="none" stroke="#000" strokeWidth={5} strokeLinecap="round" />
          <path d="M-77-110Q-87-117-76-122Q-77-131-60-129Q-55-137-45-133Q-48-144-29-144Q-19-153-7-147Q3-157 14-150Q33-153 35-141Q45-145 53-138Q68-141 67-126Q85-124 80-114Q83-105 63-107Q58-100 46-105Q34-100 31-109Q24-104 19-110Q9-104 3-110Q-5-105-15-109Q-26-103-31-110Q-40-101-53-105Q-67-99-77-110Z" />
        </g>
      ))}
    </Shadow>
  );
}

/** Paris: the tower, standing past the top edge. Its shadow slants and falls the same way as the ball's and the racket's. */
function EiffelTower({ small, phone }: CourtView) {
  const cast = phone ? "translate(4 0) rotate(-40) skewX(12) scale(1.25 -1.3)" : small ? "translate(20 -14) rotate(-44) skewX(14) scale(.7 -.98)" : "translate(420 -16) rotate(-14) skewX(26) scale(1.06 -1.17)";
  return (
    <g transform={cast}>
      <Shadow>
        <path
          fillRule="evenodd"
          d="M-64 0C-52-30-43-54-37-80H37C43-54 52-30 64 0H38C36-32 20-46 0-46C-20-46-36-32-38 0ZM-24-74L-32-52L-14-60ZM24-74L32-52L14-60ZM-8-74H8L0-60Z
            M-41-88H41V-80H-41ZM-34-88C-27-112-22-132-19-152H19C22-132 27-112 34-88ZM-19-92H19L0-138ZM-22-160H22V-152H-22Z
            M-16-160C-9-206-5-246-4-286H4C5-246 9-206 16-160ZM0-166L8-180L0-194L-8-180ZM0-200L5.5-213L0-226L-5.5-213ZM0-232L3.5-243L0-254L-3.5-243ZM-6-292H6V-286H-6ZM-1.5-314H1.5V-292H-1.5Z"
        />
      </Shadow>
      {/* Keep the phone's pin lights dim where the match details cross the tower. */}
      <g className={cn("hidden dark:block", phone && "opacity-25")} fill="none" stroke="#ffce76" strokeWidth="3.5" strokeLinecap="round" strokeDasharray=".1 10">
        <path d="M-53-6Q-20-98-12-162L-3-283M53-6Q20-98 12-162L3-283M-38-83H38M-20-155H20" />
        <path d="M0-296V-326M-11-310H11" stroke="#fff6c5" strokeDasharray="none" strokeWidth="2" />
      </g>
    </g>
  );
}

/** Toronto: maple leaves. */
function MapleLeaves({ small }: { small: boolean }) {
  const half: [number, number][] = [[0, -40], [6, -29], [11, -30], [8, -11], [12, -12], [20, -21], [22, -15], [35, -17], [32, -6], [38, 0], [20, 15], [21, 24], [1.6, 21]];
  const leaf = `M${[...half, ...half.slice(1).reverse().map(([x, y]) => [-x, y])].map((p) => p.join(" ")).join("L")}Z`;
  const stem = "M0 20V40";
  const veins = "M0 20V-28M0 16L26-10M0 16L-26-10";
  const spots = small
    ? [[176, 108, 30, 0.42], [232, 24, -28, 0.5], [246, 104, 74, 0.58], [150, 30, 120, 0.34]]
    : [[604, 288, 24, 0.8], [712, 262, -40, 0.62], [536, 92, 150, 0.54], [560, 250, -96, 0.46], [764, 296, 66, 0.7], [498, 296, 200, 0.5], [770, 40, 12, 0.5]];
  return spots.map(([x, y, turn, size], i) => (
    <Lying
      key={i}
      {...{ x, y, turn, size }}
      shape={
        <>
          <path d={leaf} />
          <path d={stem} stroke="#000" strokeWidth={3.4} />
        </>
      }
    >
      <path d={leaf} fill={["#e8622a", "#d8432a", "#f2a03d"][i % 3]} />
      <path d={stem} stroke="#8a3517" strokeWidth={3.4} strokeLinecap="round" />
      <path d={veins} stroke="#0003" strokeWidth={1.6} fill="none" />
    </Lying>
  ));
}

/** Cincinnati: the wooden roller coasters across the highway from the courts. */
function RollerCoaster({ small }: { small: boolean }) {
  const top = (x: number) => px(-58 - 44 * Math.cos((x - 62) / 38) * Math.exp(-x / 420) - 10 * Math.cos(x / 21));
  const posts = times(small ? 18 : 27, (i) => i * 14);
  const track = `M${posts.map((x) => `${x} ${top(x)}`).join("L")}`;
  return (
    <g transform={small ? "translate(118 150) rotate(-12) scale(.86)" : "translate(410 342) rotate(-8) scale(1.12)"}>
      <g fill="none" stroke="#000" className="opacity-20 dark:opacity-35">
        <path d={track} strokeWidth={6} strokeLinejoin="round" />
        <path d={posts.map((x) => `M${x} ${top(x)}V12`).join("")} strokeWidth={2.2} />
        <path d={posts.slice(1).map((x) => `M${x - 14} 12L${x} ${px(top(x) / 2)}M${x} ${px(top(x) / 2)}L${x - 14} ${top(x - 14)}`).join("")} strokeWidth={1.3} />
      </g>
      <g className="hidden dark:block" fill="none" strokeLinecap="round" strokeDasharray=".1 13">
        <path d={track} stroke="#ffa14a" strokeWidth="10" opacity=".28" />
        <path d={track} stroke="#ffde8a" strokeWidth="3.6" />
      </g>
    </g>
  );
}

/** New York: the chain-link fence of a public court. */
function Fence({ small }: { small: boolean }) {
  const { width, height } = small ? SMALL : WIDE;
  return (
    <g stroke="#000" fill="none" strokeWidth={2.4} className="opacity-13 dark:opacity-20">
      <path d={times(22, (i) => `M${px(width * 0.8 + i * 26)} -10l-190 ${height + 30}M${px(width * 0.54 + i * 26)} -10l250 ${height + 30}`).join("")} />
      <path d={`M${px(width * 0.98)} -10L${px(width * 0.7)} ${height + 20}`} strokeWidth={12} />
    </g>
  );
}

/** Shanghai: the stadium's roof, eight steel petals that open like the city's magnolia. */
function MagnoliaRoof({ small }: CourtView) {
  return (
    <g className="opacity-20 dark:opacity-60" transform={small ? "translate(224 78) scale(.6)" : "translate(640 206) scale(1.12)"}>
      {times(8, (i) => (
        <path key={i} transform={`rotate(${i * 45})`} d="M-10-40C-4-74 10-104 40-128C64-118 82-100 92-80C66-76 40-62 22-34C12-42 2-44-10-40Z" />
      ))}
      <g className="hidden dark:block" fill="none" stroke="#c1abff" strokeWidth="2.5">
        {times(8, (i) => (
          <path key={i} transform={`rotate(${i * 45})`} d="M0 0Q-16-61 33-115" />
        ))}
        <circle r="12" fill="#483871" />
      </g>
    </g>
  );
}

/** La Défense: the spotlights of an indoor arena. */
function Spotlights({ small }: { small: boolean }) {
  const pools = small ? [[196, 52, 50], [246, 104, 44], [262, 20, 34], [150, 122, 32]] : [[520, 210, 84], [650, 128, 108], [748, 264, 78], [600, 300, 56]];
  const gels = ["dark:fill-[#64c7ff]", "dark:fill-[#c688ff]", "dark:fill-[#ff8eac]", "dark:fill-[#73fddb]"];
  return pools.map(([cx, cy, r], i) => (
    <ellipse key={cx} cx={cx} cy={cy} rx={r} ry={px(r * 0.86)} fill="#fff" className={cn("opacity-10 dark:opacity-30", gels[i])} />
  ));
}

type Drawing = (props: CourtView) => ReactNode;

// Anchor the ground at the bottom right. Tall shadows start at the top even
// when the match details wrap. Monte Carlo's card looks over the opposite wall.
type Layers = { ground?: Drawing; top?: Drawing; night?: Drawing; strip?: Drawing };
const SCENERY: Record<Court, Layers> = {
  hardcourt: { ground: Tram, top: Gulls },
  wisteria: { ground: Bougainvillea, night: Moth },
  lagoon: { ground: Beach, top: Palm },
  montecarlo: { ground: Terrace, top: Cypresses, strip: Terrace },
  madrid: { ground: Fan },
  rome: { ground: Marble, top: Pines },
  clay: { top: EiffelTower },
  grass: { ground: Garden },
  toronto: { ground: MapleLeaves, night: Rain },
  cincinnati: { ground: RollerCoaster },
  newyork: { ground: Fence, night: Cab },
  shanghai: { ground: MagnoliaRoof },
  ladefense: { ground: Spotlights },
};

export function Scenery({ court, wide = false, phone = false, className }: { court: Court; wide?: boolean; phone?: boolean; className?: string }) {
  const { width, height } = wide ? WIDE : SMALL;
  const draw = (Drawing: Drawing, corner: string) => (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className={cn("absolute w-auto max-w-none overflow-visible", corner, wide && (Drawing === Fence ? "h-full" : "h-[316px]"), className)}
    >
      <Drawing small={!wide} phone={phone} />
    </svg>
  );

  const { ground, top, night, strip } = SCENERY[court];
  if (!wide && !phone && strip) return draw(strip, "top-0 left-0");
  return (
    <>
      {ground && draw(ground, "right-0 bottom-0")}
      {top && draw(top, wide ? "top-0 right-0" : "top-0 left-0")}
      {night && draw(night, "right-0 bottom-0")}
    </>
  );
}
