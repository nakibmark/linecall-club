import { cn } from "./kit";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/**
 * One month with one day circled, to hold next to a calendar. `day` is
 * YYYY-MM-DD in the team's time zone, so the grid is plain date arithmetic.
 */
export function MiniMonth({ day, label, className }: { day: string; label: string; className?: string }) {
  const [year, month, date] = day.split("-").map(Number);
  const blanks = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return (
    <div role="img" aria-label={`${label}, circled on a calendar of ${MONTHS[month - 1]} ${year}`} className={cn("text-center text-[0.8125rem] text-muted", className)}>
      <div className="mb-1.5 text-left text-sm font-semibold text-foreground">
        {MONTHS[month - 1]} {year}
      </div>
      <div className="grid grid-cols-7">
        {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => (
          <span key={i} className="pb-0.5 text-xs">{d}</span>
        ))}
        {Array.from({ length: days }, (_, i) => i + 1).map((d) => (
          <span
            key={d}
            style={d === 1 ? { gridColumnStart: blanks + 1 } : undefined}
            className={cn("relative grid h-7 place-items-center", d === date && "font-bold text-foreground")}
          >
            {d}
            {d === date && (
              // A pen circle, not a perfect ring: that shape means "no answer" elsewhere.
              <svg aria-hidden viewBox="0 0 44 36" className="pointer-events-none absolute top-1/2 left-1/2 h-9 w-11 -translate-1/2 overflow-visible text-accent">
                <path
                  d="M31 6.5C24 2.5 12.5 3 7 9.5C1.5 16.5 4 26.5 13 30.5C22 34.5 35 32 39 23.5C42.5 15.5 36.5 6 24 3.5"
                  pathLength={1}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2.25}
                  strokeLinecap="round"
                  className="pen-circle"
                />
              </svg>
            )}
          </span>
        ))}
      </div>
    </div>
  );
}
