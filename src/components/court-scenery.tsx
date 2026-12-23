import type { ReactNode } from "react";
import type { Court } from "@/lib/courts";
import { cn } from "./kit";

/*
 * What tells one place from another: a shadow falling across the court, or
 * something left lying on it. Each is drawn flat from above, twice: `small`
 * for a player's card, the previews and phones (268 by 136, with the court's
 * line down the middle), and wide for Overview (784 by 316, with the line at
 * about x = 480 and the racket around 656, 136).
 */
const SMALL = { width: 268, height: 136 };
const WIDE = { width: 784, height: 316 };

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
function Gulls({ small }: { small: boolean }) {
  const wing = "M4-13C20-28 40-32 57-25C76-17 94-3 106 15C90 5 74 1 57 2C38 3 20 7 5 11Z";
  const poses = small ? ["translate(226 24) rotate(-24) scale(.5)"] : ["translate(514 126) rotate(38) scale(.72)", "translate(636 282) rotate(52) scale(.5)"];
  return (
    <Shadow>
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

/** Miami: a palm frond. */
function Palm({ small }: { small: boolean }) {
  return (
    <Shadow at={small ? "translate(290 -30) rotate(140) scale(.62)" : "translate(800 -40) rotate(142) scale(1.35)"}>
      <path d="M0-3Q130-26 262 26Q130-10 0 5Z" />
      {times(13, (i) => {
        const at = `M${18 + i * 18} ${px(-6 - Math.sin((i / 13) * 3) * 8 + i * 1.5)}`;
        const l = 96 - Math.abs(i - 5) * 6;
        const upper = `q${px(l * 0.32)} ${px(-l * 0.5)} ${px(l * 0.72)} ${px(-l * 0.86)}q${px(-l * 0.12)} ${px(l * 0.52)} ${px(-l * 0.6)} ${px(l * 0.88)}z`;
        const lower = `q${px(l * 0.45)} ${px(l * 0.32)} ${px(l * 0.92)} ${px(l * 0.66)}q${px(-l * 0.6)} ${px(-l * 0.1)} ${px(-l * 0.98)} ${px(-l * 0.62)}z`;
        return <path key={i} d={at + upper + at + lower} />;
      })}
    </Shadow>
  );
}

/** Monte Carlo: the balustrade of a terrace over the sea. */
function Balustrade({ small }: { small: boolean }) {
  return (
    <Shadow at={small ? "translate(128 146) rotate(-16) scale(.92)" : "translate(424 334) rotate(-9) scale(1.25)"}>
      <path d="M-20-66H340V-57H-20ZM-20 0H340V9H-20Z" />
      {times(14, (i) => (
        <path key={i} transform={`translate(${i * 24} 0)`} d="M-6-57H6V-53H3C3-46 9-41 9-30C9-20 3-15 4-5H7V0H-7V-5H-4C-3-15-9-20-9-30C-9-41-3-46-3-53H-6Z" />
      ))}
    </Shadow>
  );
}

/** Madrid: a hand fan, left open. */
function Fan({ small }: { small: boolean }) {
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

/** Rome: umbrella pines. */
function Pines({ small }: { small: boolean }) {
  const poses = small ? ["translate(262 168) rotate(-22) scale(.95)"] : ["translate(574 334) rotate(-4) scale(.72)", "translate(660 336) rotate(-2) scale(.5)", "translate(740 336) rotate(-7) scale(.6)"];
  return (
    <Shadow>
      {poses.map((at) => (
        <g key={at} transform={at}>
          <path d="M-5 20C-3-20-6-50-2-84L-34-108M-2-80L4-112M-2-72L36-108" fill="none" stroke="#000" strokeWidth={7} strokeLinecap="round" />
          <path d="M-74-108C-84-122-68-136-54-132C-50-148-26-154-14-144C-2-158 26-154 32-142C48-150 70-138 68-126C84-122 84-106 70-103C56-98 44-104 34-102C20-97 8-103-2-102C-16-97-28-103-38-102C-52-98-68-99-74-108Z" />
        </g>
      ))}
    </Shadow>
  );
}

/** Paris: the tower, standing past the top edge. Its shadow slants and falls the same way as the ball's and the racket's. */
function EiffelTower({ small }: { small: boolean }) {
  return (
    <Shadow at={small ? "translate(184 -12) rotate(-16) skewX(24) scale(.5 -.48)" : "translate(420 -16) rotate(-14) skewX(26) scale(1.06 -1.17)"}>
      <path
        fillRule="evenodd"
        d="M-64 0C-52-30-43-54-37-80H37C43-54 52-30 64 0H38C36-32 20-46 0-46C-20-46-36-32-38 0ZM-24-74L-32-52L-14-60ZM24-74L32-52L14-60ZM-8-74H8L0-60Z
          M-41-88H41V-80H-41ZM-34-88C-27-112-22-132-19-152H19C22-132 27-112 34-88ZM-19-92H19L0-138ZM-22-160H22V-152H-22Z
          M-16-160C-9-206-5-246-4-286H4C5-246 9-206 16-160ZM0-166L8-180L0-194L-8-180ZM0-200L5.5-213L0-226L-5.5-213ZM0-232L3.5-243L0-254L-3.5-243ZM-6-292H6V-286H-6ZM-1.5-314H1.5V-292H-1.5Z"
      />
    </Shadow>
  );
}

/** London: an umbrella, just in case. */
function Umbrella({ small }: { small: boolean }) {
  const at = (i: number, r: number) => `${px(Math.sin((i * Math.PI) / 4) * r)} ${px(-Math.cos((i * Math.PI) / 4) * r)}`;
  // Each edge sags a little between two ribs.
  const panel = (i: number) => `M0 0L${at(i, 70)}Q${at(i + 0.5, 57)} ${at(i + 1, 70)}Z`;
  return (
    <Lying {...(small ? { x: 232, y: 104, turn: 14, size: 0.66 } : { x: 676, y: 282, turn: 14, size: 0.96 })} shape={<path d={times(8, panel).join("")} />}>
      {times(8, (i) => (
        <path key={i} d={panel(i)} fill={i % 2 ? "#fff" : "#5a2a8c"} />
      ))}
      <path d={times(8, (i) => `M0 0L${at(i, 70)}`).join("")} stroke="#0003" strokeWidth={1.4} />
      <circle r={4} fill="#d9b45a" />
    </Lying>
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
    <Shadow at={small ? "translate(118 150) rotate(-12) scale(.86)" : "translate(410 342) rotate(-8) scale(1.12)"}>
      <g fill="none" stroke="#000">
        <path d={track} strokeWidth={6} strokeLinejoin="round" />
        <path d={posts.map((x) => `M${x} ${top(x)}V12`).join("")} strokeWidth={2.2} />
        <path d={posts.slice(1).map((x) => `M${x - 14} 12L${x} ${px(top(x) / 2)}M${x} ${px(top(x) / 2)}L${x - 14} ${top(x - 14)}`).join("")} strokeWidth={1.3} />
      </g>
    </Shadow>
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
function MagnoliaRoof({ small }: { small: boolean }) {
  return (
    <Shadow at={small ? "translate(224 78) scale(.6)" : "translate(640 206) scale(1.12)"}>
      {times(8, (i) => (
        <path key={i} transform={`rotate(${i * 45})`} d="M-10-40C-4-74 10-104 40-128C64-118 82-100 92-80C66-76 40-62 22-34C12-42 2-44-10-40Z" />
      ))}
    </Shadow>
  );
}

/** La Défense: the spotlights of an indoor arena. */
function Spotlights({ small }: { small: boolean }) {
  const pools = small ? [[196, 52, 50], [246, 104, 44], [262, 20, 34], [150, 122, 32]] : [[520, 210, 84], [650, 128, 108], [748, 264, 78], [600, 300, 56]];
  return pools.map(([cx, cy, r]) => <ellipse key={cx} cx={cx} cy={cy} rx={r} ry={px(r * 0.86)} fill="#fff" className="opacity-10" />);
}

const SCENERY: Record<Court, (props: { small: boolean }) => ReactNode> = {
  hardcourt: Gulls,
  wisteria: Bougainvillea,
  lagoon: Palm,
  montecarlo: Balustrade,
  madrid: Fan,
  rome: Pines,
  clay: EiffelTower,
  grass: Umbrella,
  toronto: MapleLeaves,
  cincinnati: RollerCoaster,
  newyork: Fence,
  shanghai: MagnoliaRoof,
  ladefense: Spotlights,
};
/** These reach in from outside, so they grow with a taller court instead of keeping their size. */
const REACHING: Court[] = ["lagoon", "newyork"];

/** Placed from the bottom right corner. */
export function Scenery({ court, wide = false, className }: { court: Court; wide?: boolean; className?: string }) {
  const Drawing = SCENERY[court];
  const { width, height } = wide ? WIDE : SMALL;
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className={cn("absolute right-0 bottom-0 w-auto max-w-none overflow-visible", wide && (REACHING.includes(court) ? "h-full" : "h-[316px]"), className)}
    >
      <Drawing small={!wide} />
    </svg>
  );
}
