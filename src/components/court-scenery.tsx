import type { ReactNode } from "react";
import type { Court } from "@/lib/courts";
import { Cab, Cat, Churros, Dumplings, FlyingPig, Fox, Moth, Mouse, Penguins, Raccoon, Sailboat, Scooter, Turtle, type CourtView } from "./court-night";
import { cn } from "./kit";

/*
 * One hint of the place by day, a shadow or something lying on the court, and one surprise after dark.
 * Small views use a 268 by 136 canvas. The line runs down the middle of a
 * player card or preview, and along the bottom of a phone Overview. A wide
 * Overview uses 784 by 316, with the line near x = 480.
 */
const SMALL = { width: 268, height: 136 };
const WIDE = { width: 784, height: 316 };

type Point = [x: number, y: number];

const px = (n: number) => Number(n.toFixed(1));
const times = <T,>(length: number, draw: (i: number) => T) => Array.from({ length }, (_, i) => draw(i));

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

/** Miami. The leaflets bend towards the tip on both sides of the curved stem. */
function Palm({ small, phone }: CourtView) {
  const at = phone ? "translate(-13 -27) rotate(22) scale(1.05)" : small ? "translate(-13 -12) rotate(18) scale(.61)" : "translate(352 -30) rotate(24) scale(.98)";
  const leaflets = times(14, (i) => {
    const x = 12 + i * 16;
    const y = 0.0016 * x * x - 0.2 * x;
    const length = 106 - 0.78 * i - 0.84 * (i - 5) ** 2;
    const upper = `q${px(length * 0.32)} ${px(-length * 0.6)} ${px(length)} ${px(-length * 0.7)}q${px(-length * 0.51)} ${px(length * 0.25)} ${px(9 - length)} ${px(length * 0.72)}z`;
    const lower = `q${px(length * 0.35)} ${px(length * 0.74)} ${px(length * 0.76)} ${px(length * 0.97)}q${px(-length * 0.49)} ${px(-length * 0.05)} ${px(-length * 0.9)} ${px(-length * 1.01)}z`;
    return `M${x} ${px(y)}${upper}M${x + 5} ${px(y)}${lower}`;
  });
  return (
    <Shadow at={at} className="dark:hidden">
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
  const cast = phone ? "translate(26 -14) rotate(-34) skewX(18) scale(1.05 -1.2)" : small ? "translate(66 -14) rotate(-24) skewX(24) scale(.52 -.6)" : "translate(414 -34) rotate(-14) skewX(26) scale(.94 -1.02)";
  return (
    <Shadow at={cast} className="dark:hidden">
      <path d={cypress(-62, 192, 16) + cypress(-32, 288, 21) + cypress(44, 236, 19)} />
    </Shadow>
  );
}

/** London: a parasol in the club's colors, for the sun or the rain. */
function Parasol({ small, phone }: CourtView) {
  const canopy = "M0-53Q17-41 37-37Q39-16 53 0Q40 16 37 37Q16 40 0 53Q-17 40-37 37Q-40 16-53 0Q-40-16-37-37Q-16-40 0-53";
  return (
    <g className="dark:hidden">
      <Lying {...(phone ? { x: 224, y: 37, turn: 12, size: 0.44 } : small ? { x: 226, y: 101, turn: 12, size: 0.54 } : { x: 712, y: 250, turn: 12, size: 0.76 })} shape={<path d={canopy} />}>
        {[0, 90, 180, 270].map((turn) => (
          <g key={turn} transform={`rotate(${turn})`}>
            <path fill="#fffdf4" d="M0 0V-53Q17-41 37-37Z" />
            <path fill="#5a308e" d="M0 0L37-37Q39-16 53 0Z" />
          </g>
        ))}
        <circle r={3.5} fill="#e8bb63" />
      </Lying>
    </g>
  );
}

/** Madrid: a hand fan, left open. */
function OpenFan({ small, phone }: CourtView) {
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
    <g className="dark:hidden">
      <Lying
        {...(phone ? { x: 214, y: 57, turn: -10, size: 0.44 } : small ? { x: 222, y: 124, turn: -12, size: 0.54 } : { x: 712, y: 284, turn: -10, size: 0.66 })}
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
    </g>
  );
}

/** Rome: umbrella pines. */
function Pines({ small, phone }: CourtView) {
  const poses = phone
    ? ["matrix(1 -.14 -1.02 -1.16 26 -16)", "matrix(.78 -.14 -.73 -.87 147 -16)"]
    : small
      ? ["matrix(.73 -.12 -.58 -.7 21 -12)", "matrix(.55 -.08 -.4 -.5 110 -10)"]
      : ["matrix(1.14 -.18 -1.2 -1.28 300 -16)", "matrix(.66 -.12 -.72 -.66 452 -11)"];
  return (
    <Shadow className="dark:hidden">
      {poses.map((at) => (
        <g key={at} transform={at}>
          <path d="M-5 20C-3-20-10-50 1-88L-7-115M-2-77Q-10-92-45-111M-23-97L-21-114M-6-60Q-1-88 38-108M12-91L17-118" fill="none" stroke="#000" strokeWidth={5} strokeLinecap="round" />
          <path d="M-77-110Q-87-117-76-122Q-77-131-60-129Q-55-137-45-133Q-48-144-29-144Q-19-153-7-147Q3-157 14-150Q33-153 35-141Q45-145 53-138Q68-141 67-126Q85-124 80-114Q83-105 63-107Q58-100 46-105Q34-100 31-109Q24-104 19-110Q9-104 3-110Q-5-105-15-109Q-26-103-31-110Q-40-101-53-105Q-67-99-77-110Z" />
        </g>
      ))}
    </Shadow>
  );
}

/**
 * A landmark standing past the top edge, drawn upright from 0, 0. Its shadow
 * slants and falls the same way as the ball's and the racket's, and goes when
 * the sun does. `sizes` keep it clear of the racket, on the wide Overview, a
 * phone and a card. Something `broad` stands parallel to the edge, or the slant
 * would squash it.
 */
function Landmark({ small, phone, sizes = [1, 1, 1], broad, children }: CourtView & { sizes?: [wide: number, phone: number, card: number]; broad?: boolean; children: ReactNode }) {
  const slanted = phone ? "translate(4 0) rotate(-40) skewX(12) scale(1.25 -1.3)" : small ? "translate(20 -14) rotate(-44) skewX(14) scale(.7 -.98)" : "translate(420 -16) rotate(-14) skewX(26) scale(1.06 -1.17)";
  const parallel = phone ? "translate(112 -8) matrix(1.1 0 -.72 -1.1 0 0)" : small ? "translate(76 -8) matrix(.8 0 -.52 -.7 0 0)" : "translate(436 -12) matrix(1 0 -.62 -1 0 0)";
  const cast = broad ? parallel : slanted;
  const size = sizes[phone ? 1 : small ? 2 : 0];
  return (
    <g transform={size === 1 ? cast : `${cast} scale(${size})`}>
      <Shadow className="dark:hidden">{children}</Shadow>
    </g>
  );
}

/** Paris. */
function EiffelTower(view: CourtView) {
  return (
    <Landmark {...view}>
      <path
        fillRule="evenodd"
        d="M-64 0C-52-30-43-54-37-80H37C43-54 52-30 64 0H38C36-32 20-46 0-46C-20-46-36-32-38 0ZM-24-74L-32-52L-14-60ZM24-74L32-52L14-60ZM-8-74H8L0-60Z
          M-41-88H41V-80H-41ZM-34-88C-27-112-22-132-19-152H19C22-132 27-112 34-88ZM-19-92H19L0-138ZM-22-160H22V-152H-22Z
          M-16-160C-9-206-5-246-4-286H4C5-246 9-206 16-160ZM0-166L8-180L0-194L-8-180ZM0-200L5.5-213L0-226L-5.5-213ZM0-232L3.5-243L0-254L-3.5-243ZM-6-292H6V-286H-6ZM-1.5-314H1.5V-292H-1.5Z"
      />
    </Landmark>
  );
}

/** New York: a water tower on the roof next door. */
function WaterTower(view: CourtView) {
  return (
    <Landmark {...view} sizes={[0.74, 1, 0.86]}>
      <path fill="none" stroke="#000" strokeWidth={5} d="M-37 0L-29-124M37 0L29-124" />
      <path fill="none" stroke="#000" strokeWidth={3} d="M-36-10L32-64L-31-118M36-10L-32-64L31-118M-34-64H34M0 0V-124" />
      <path d="M-42-120H42V-128H-42ZM-37-131H37V-164H-37ZM-37-167H37V-200H-37ZM-37-203H37V-222H-37ZM-43-225H43L4-268V-280H-4V-268Z" />
    </Landmark>
  );
}

/** Shanghai: the broadcasting tower by the river, with its two big globes. */
function PearlTower(view: CourtView) {
  return (
    <Landmark {...view}>
      <path fill="none" stroke="#000" strokeWidth={7} d="M-46 0L-14-62M46 0L14-62" />
      <path d="M-14 0H-7V-190H-14ZM-3.5 0H3.5V-190H-3.5ZM7 0H14V-190H7Z" />
      <circle cy={-76} r={29} />
      <circle cy={-190} r={21} />
      <path d="M-5-208H5L3.4-236H-3.4ZM-2-240H2L.8-316H-.8Z" />
      <circle cy={-240} r={8.5} />
    </Landmark>
  );
}

/** La Défense: the great arch at the end of the avenue, a hollow cube. */
function GreatArch(view: CourtView) {
  return (
    <Landmark {...view} broad sizes={[0.62, 0.9, 0.7]}>
      <path fillRule="evenodd" d="M-100 0V-206H100V0H68V-168L60-174H-60L-68-168V0Z" />
    </Landmark>
  );
}

/** Cincinnati: a roller coaster from the park beside the courts, with a train going over the top of the loop. */
function RollerCoaster(view: CourtView) {
  // The track turns gently at the bottom and tightly at the top, as real loops do.
  // It starts and ends past the edge, so that it doesn't stop short on the court.
  const track: { x: number; y: number; turn: number }[] = [];
  let [x, y] = [-222, 3];
  for (let i = 0; i <= 72; i++) {
    const [up, down] = [(i / 72) ** 2.4, (1 - i / 72) ** 2.4];
    const turn = (2 * Math.PI * up) / (up + down);
    track.push({ x, y, turn });
    x += 12 * Math.cos(turn);
    y -= 12 * Math.sin(turn);
  }
  /** A point on the track, moved towards the inside of the loop. */
  const at = (i: number, inwards: number) => `${px(track[i].x - Math.sin(track[i].turn) * inwards)} ${px(track[i].y - Math.cos(track[i].turn) * inwards)}`;
  const rail = (inwards: number) => `M${track.map((_, i) => at(i, inwards)).join("L")}`;
  return (
    <Landmark {...view} broad sizes={[0.84, 1, 0.9]}>
      <path d={rail(-6) + rail(6)} fill="none" stroke="#000" strokeWidth={5} />
      <path d={times(24, (i) => `M${at(i * 3, -6)}L${at(i * 3, 6)}`).join("")} stroke="#000" strokeWidth={4} />
      <path d={[31, 34, 37, 40].map((i) => `M${at(i, 18)}L${at(i + 2, 18)}`).join("")} stroke="#000" strokeWidth={18} />
    </Landmark>
  );
}

/** Indian Wells: a pair of tall desert palms. */
function DesertPalms(view: CourtView) {
  // Each frond arches up and out from the crown, then hangs.
  const fronds: Point[] = [[-52, 22], [-60, -4], [-48, -30], [-24, -48], [6, -54], [32, -42], [54, -22], [58, 6], [44, 28]];
  const palm = (x: number, tall: number, lean: number, size: number) => (
    <g key={x}>
      <path d={`M${x - 5.5} 0Q${px(x + lean * 0.2 - 4)} ${-tall * 0.5} ${x + lean - 3} ${-tall}H${x + lean + 3}Q${px(x + lean * 0.2 + 4)} ${-tall * 0.5} ${x + 5.5} 0Z`} />
      <g transform={`translate(${x + lean} ${-tall}) scale(${size})`}>
        <path d="M-6-4L-11 14L-6 11L-5 24L0 16L4 25L6 11L11 15L6-4Z" />
        {fronds.map(([tipX, tipY]) => (
          <path key={tipX} d={`M-2 2Q${px(tipX * 0.42)} ${tipY - 24} ${tipX} ${tipY}Q${px(tipX * 0.62)} ${tipY - 4} ${px(tipX * 0.36)} ${px(tipY * 0.5 + 1)}T2 3Z`} />
        ))}
      </g>
    </g>
  );
  return (
    <Landmark {...view} sizes={[1, 0.94, 0.8]}>
      {palm(-28, 252, 10, 0.94)}
      {palm(-66, 168, -8, 0.8)}
    </Landmark>
  );
}

/** Toronto: a few maple leaves. */
function MapleLeaves({ small, phone }: CourtView) {
  const half: Point[] = [[0, -40], [6, -29], [11, -30], [8, -11], [12, -12], [20, -21], [22, -15], [35, -17], [32, -6], [38, 0], [20, 15], [21, 24], [1.6, 21]];
  const leaf = `M${[...half, ...half.slice(1).reverse().map(([x, y]) => [-x, y])].map((p) => p.join(" ")).join("L")}Z`;
  const stem = "M0 20V40";
  const veins = "M0 20V-28M0 16L26-10M0 16L-26-10";
  const spots = phone
    ? [[226, 38, -28, 0.56], [184, 30, 40, 0.36]]
    : small
      ? [[222, 96, -28, 0.72], [204, 24, 40, 0.42]]
      : [[676, 254, -28, 1], [742, 282, 150, 0.56], [584, 272, 40, 0.6]];
  return (
    <g className="dark:hidden">
      {spots.map(([x, y, turn, size], i) => (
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
          <path d={leaf} fill={["#e8522a", "#f2a03d", "#d8432a"][i % 3]} />
          <path d={stem} stroke="#8a3517" strokeWidth={3.4} strokeLinecap="round" />
          <path d={veins} stroke="#0003" strokeWidth={1.6} fill="none" />
        </Lying>
      ))}
    </g>
  );
}

type Drawing = (props: CourtView) => ReactNode;

// Things on the court are anchored at the bottom right. Tall shadows start at
// the top even when the match details wrap.
type Layers = { ground?: Drawing; top?: Drawing; night: Drawing };
const SCENERY: Record<Court, Layers> = {
  hardcourt: { top: Gulls, night: Penguins },
  wisteria: { top: DesertPalms, night: Moth },
  lagoon: { top: Palm, night: Turtle },
  montecarlo: { top: Cypresses, night: Sailboat },
  madrid: { ground: OpenFan, night: Churros },
  rome: { top: Pines, night: Scooter },
  clay: { top: EiffelTower, night: Cat },
  grass: { ground: Parasol, night: Fox },
  toronto: { ground: MapleLeaves, night: Raccoon },
  cincinnati: { top: RollerCoaster, night: FlyingPig },
  newyork: { top: WaterTower, night: Cab },
  shanghai: { top: PearlTower, night: Dumplings },
  ladefense: { top: GreatArch, night: Mouse },
};

export function Scenery({ court, wide = false, phone = false, className }: { court: Court; wide?: boolean; phone?: boolean; className?: string }) {
  const { width, height } = wide ? WIDE : SMALL;
  const draw = (Drawing: Drawing, corner: string) => (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className={cn("absolute w-auto max-w-none overflow-visible", corner, wide && "h-[316px]", className)}
    >
      <Drawing small={!wide} phone={phone} />
    </svg>
  );

  const { ground, top, night } = SCENERY[court];
  return (
    <>
      {ground && draw(ground, "right-0 bottom-0")}
      {top && draw(top, wide ? "top-0 right-0" : "top-0 left-0")}
      {draw(night, "right-0 bottom-0")}
    </>
  );
}
