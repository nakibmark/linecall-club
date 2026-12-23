import { PLACES, type Court } from "@/lib/courts";
import { Scenery } from "./court-scenery";
import { cn } from "./kit";

/*
 * The court of a theme with whimsy on, seen from directly overhead. It is
 * decoration, so it is hidden from screen readers, and the controls on top of
 * it stay flat. Colors and textures are in app/court/court.css.
 */

/** Hardcourts are painted one color between the lines (--court) and another around them (--court-2). */
const isPainted = (court: Court) => PLACES[court].surface === "hard";

/** The painted lines and the ground on either side, turned around the point where `className` puts them. */
function Lines({ court, className, line, branch, inside }: { court: Court; className: string; line: string; branch?: string; inside?: boolean }) {
  return (
    <>
      <div className={cn("absolute size-0", className)}>
        <div className="court-side" data-surface={PLACES[court].surface} data-inside={inside || undefined} />
      </div>
      <div className="court-grit" />
      <div className={cn("absolute size-0", className)}>
        <div className={cn("court-line absolute -top-[1200px] h-[2400px]", line)} />
        {branch && <div className={cn("court-line absolute origin-top-left", branch)} />}
      </div>
    </>
  );
}

/** Painted courts are seen from behind the baseline, so the text is on the court itself and the branch is the center mark. */
const CENTER_MARK = "top-[150px] -left-[12px] h-[46px] w-[24px] rotate-90 @3xl/team:top-[80px]";
const SERVICE_LINE = "top-[92px] left-[12px] h-[1200px] w-[26px] -rotate-90";
/** When the grounds are visible, leave space beyond the baseline. On phones the corner of the court sits below the actions. */
const CORNER = "top-[23px] left-[12px] h-[1200px] w-[26px] -rotate-90 @3xl/team:top-[80px] @3xl/team:-left-[12px] @3xl/team:h-[46px] @3xl/team:w-[24px] @3xl/team:rotate-90";
const CORNER_COURTS: Court[] = ["montecarlo", "grass", "rome"];

/**
 * Behind the next match on Overview. The lines and everything else that's white
 * keep clear of the text: to its right, or below it on a phone. The drawing
 * doesn't grow with the reader's text size, so it is placed in pixels.
 */
export function CourtScene({ court, children }: { court: Court; children?: React.ReactNode }) {
  const corner = CORNER_COURTS.includes(court);
  return (
    <div aria-hidden className="absolute inset-0 overflow-hidden bg-(--court)">
      <Lines
        court={court}
        className="right-[132px] bottom-[44px] rotate-[82deg] @3xl/team:right-[308px] @3xl/team:bottom-[156px] @3xl/team:rotate-[17deg]"
        line={cn("-left-[15px] w-[30px]", corner && "@max-3xl/team:top-0")}
        branch={corner ? CORNER : isPainted(court) ? CENTER_MARK : SERVICE_LINE}
      />
      <Scenery court={court} phone className="h-[136px] @3xl/team:hidden" />
      <Scenery court={court} wide className="@max-3xl/team:hidden" />
      <Racket court={court} />
      {children}
    </div>
  );
}

/** Along the top of a player's card, and in the theme previews. The court is on the right of the line. */
export function CourtStrip({ court, className, children }: { court: Court; className?: string; children?: React.ReactNode }) {
  return (
    <div aria-hidden className={cn("relative overflow-hidden", isPainted(court) ? "bg-(--court-2)" : "bg-(--court)", className)}>
      <Lines court={court} className="top-1/2 left-1/2 rotate-[24deg]" line="-left-3 w-6" inside={isPainted(court)} />
      <Scenery court={court} className="h-full" />
      {children}
    </div>
  );
}

/** The racket lies between the baseline and the edge of the court. */
const RACKET: Partial<Record<Court, { at: string; turn: number }>> = {
  montecarlo: { at: "right-[142px] bottom-[170px]", turn: 17 },
  grass: { at: "right-[146px] bottom-[188px]", turn: -87 },
  rome: { at: "right-[160px] bottom-[172px]", turn: 28 },
  lagoon: { at: "right-[176px] bottom-[170px]", turn: 20 },
  hardcourt: { at: "right-[182px] bottom-[170px]", turn: 14 },
};

function Racket({ court }: { court: Court }) {
  const { at, turn } = RACKET[court] ?? { at: "right-[128px] bottom-[180px]", turn: -62 };
  const frame = (
    <>
      <ellipse rx={51} ry={67} strokeWidth={10} />
      <path d="M-37 47C-24 78-10 96-7 122M37 47C24 78 10 96 7 122" strokeWidth={10} />
      <path d="M-33 52Q0 74 33 52" strokeWidth={8} />
    </>
  );
  return (
    <svg width={1} height={1} className={cn("absolute hidden overflow-visible @3xl/team:block", at)} fill="none" strokeLinecap="round">
      <defs>
        <pattern id="racket-strings" width={8} height={8} patternUnits="userSpaceOnUse">
          <path d="M0 4H8M4 0V8" stroke="#fff" strokeWidth={1.1} />
        </pattern>
      </defs>
      <g className="translate-x-[13px] translate-y-[9px] opacity-27 dark:translate-x-[5px] dark:translate-y-[8px]">
        <g transform={`rotate(${turn})`} stroke="#000">
          {frame}
          <rect x={-10} y={116} width={20} height={96} rx={5} fill="#000" stroke="none" />
        </g>
      </g>
      <g transform={`rotate(${turn})`}>
        <ellipse rx={50} ry={66} fill="url(#racket-strings)" opacity={0.85} />
        <g className="stroke-(--racket)">{frame}</g>
        <path d="M-46-28A51 67 0 0 1-22-60M46-28A51 67 0 0 0 22-60" stroke="#fff" strokeWidth={10} strokeLinecap="butt" />
        <rect x={-10} y={116} width={20} height={96} rx={5} fill="#fff" />
        <path d="M-10 134 10 126M-10 150 10 142M-10 166 10 158M-10 182 10 174M-10 198 10 190" stroke="#0003" strokeWidth={2} />
        <rect x={-12} y={204} width={24} height={10} rx={4} fill="#1a1a1a" />
      </g>
    </svg>
  );
}

/** Matches won and lost, on number plates like the ones hung by a court. They swing when pointed at. */
export function ScorePlates({ won, lost }: { won: number; lost: number }) {
  const plate =
    "relative grid h-14 min-w-11 place-items-center rounded-[5px] px-1.5 pt-1.5 text-[2rem] leading-none font-bold tracking-tight before:absolute before:top-1 before:left-1/2 before:size-1.5 before:-translate-x-1/2 before:rounded-full before:bg-background";
  return (
    <div className="score-plates mt-1.5 flex w-fit gap-2">
      <span className="sr-only">
        Won {won}, lost {lost}
      </span>
      <span aria-hidden className={cn(plate, "-rotate-1 bg-(--court) text-white")}>
        {won}
      </span>
      <span aria-hidden className={cn(plate, "rotate-3 bg-foreground text-background")}>
        {lost}
      </span>
    </div>
  );
}
