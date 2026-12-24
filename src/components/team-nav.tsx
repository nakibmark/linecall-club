"use client";
import { useLayoutEffect, useRef, type RefObject } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronDown } from "lucide-react";
import { cn } from "./kit";
import { LinkPending } from "./link-pending";
import { Menu } from "./menu";

/**
 * Where each destination of the phone bar moves out of More, as the bar gets
 * wide enough for it. The bar is its own container measured in rem, so larger
 * text sends more of them into the menu instead of off the screen.
 */
const ROOM = {
  first: { inBar: "hidden @min-[19rem]:flex", inMenu: "@min-[19rem]:hidden", label: "@min-[19rem]:hidden", more: "hidden @min-[19rem]:inline" },
  lineup: { inBar: "hidden @min-[27rem]:flex", inMenu: "@min-[27rem]:hidden", label: "@min-[27rem]:hidden", more: "hidden @min-[27rem]:inline" },
  roster: { inBar: "hidden @min-[32rem]:flex", inMenu: "@min-[32rem]:hidden", label: "@min-[32rem]:hidden", more: "hidden @min-[32rem]:inline" },
  messages: { inBar: "hidden @min-[41rem]:flex", inMenu: "@min-[41rem]:hidden", label: "@min-[41rem]:hidden", more: "hidden @min-[41rem]:inline" },
  settings: { inBar: "hidden @min-[46rem]:flex", inMenu: "@min-[46rem]:hidden", label: "@min-[46rem]:hidden", more: "hidden @min-[46rem]:inline" },
};

export function navItems(teamId: string) {
  const base = `/teams/${teamId}`;
  return [
    { href: base, label: "Overview", match: (p: string) => p === base },
    { href: `${base}/schedule`, label: "Schedule", room: ROOM.first },
    { href: `${base}/availability`, label: "Availability", room: ROOM.first },
    {
      href: `${base}/lineup`,
      label: "Lineups",
      match: (p: string) => p.startsWith(`${base}/lineup`) || p.startsWith(`${base}/matches`),
      room: ROOM.lineup,
    },
    { href: `${base}/roster`, label: "Roster", room: ROOM.roster },
    { href: `${base}/communications`, label: "Messages", room: ROOM.messages },
    // A form of saved values, so it always starts from the server (see src/lib/tab-cache.ts).
    { href: `${base}/settings`, label: "Settings", room: ROOM.settings, fresh: true },
  ];
}

const PENDING = "text-muted hover:text-foreground has-data-pending:bg-accent-soft has-data-pending:text-accent";
const CURRENT = "bg-accent-soft font-semibold text-accent";
const CURRENT_BALL = "font-semibold text-foreground";
const turnedAt = (row: number) => ({ transform: `rotate(${row * 120}deg)` });
/** A title moves aside as the ball comes within a row of it, and back as the ball leaves. */
const asideAt = (title: number, ball: number) => ({ translate: `${(0.6875 * (1 + Math.cos(Math.PI * Math.min(1, Math.abs(ball - title))))).toFixed(4)}rem` });
/** Longer rolls take longer, so the titles on the way have time to move aside calmly. */
const rollTime = (rows: number) => 300 + 110 * rows;

/**
 * Rolls the ball to row `at` when the page changes. The ball and every title
 * are placed from the same row and share one easing, so they can't get out of
 * step. They only move by `transform` and `translate`, worked out up front,
 * which browsers can run without the page. It is busiest just then, putting up
 * the page that was picked, and Safari used to freeze the ball meanwhile.
 */
function useRoll(nav: RefObject<HTMLElement | null>, at: number) {
  const roll = useRef<{ from: number; to: number; moves: Animation[] }>({ from: at, to: at, moves: [] });
  useLayoutEffect(() => {
    const { from, to, moves } = roll.current;
    if (to === at) return;
    // One that's still rolling carries on from there.
    const progress = moves[0]?.playState === "running" ? (moves[0].effect?.getComputedTiming().progress ?? 1) : 1;
    const start = from + (to - from) * progress;
    moves.forEach((move) => move.cancel());
    roll.current = { from: start, to: at, moves: [] };
    const [first, second] = [...(nav.current?.querySelectorAll("a") ?? [])].map((a) => a.getBoundingClientRect().top);
    const apart = second - first;
    if (!apart || start === at || start < 0 || at < 0 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const steps = Math.ceil(Math.abs(at - start) * 10);
    const rows = Array.from({ length: steps + 1 }, (_, i) => start + ((at - start) * i) / steps);
    const timing = { duration: rollTime(Math.abs(at - to)), easing: "cubic-bezier(0.4, 0, 0.3, 1)" };
    const move = (selector: string, frames: (i: number) => Keyframe[]) =>
      [...(nav.current?.querySelectorAll(selector) ?? [])].map((el, i) => el.animate(frames(i), timing));
    roll.current.moves = [
      // In pixels: Safari rounds what a percentage here goes by, and ends up beside the row.
      ...move("[data-ball]", () => [{ transform: `translateY(${(start - at) * apart}px)` }, { transform: "translateY(0)" }]),
      ...move("[data-ball] > span", () => [turnedAt(start), turnedAt(at)]),
      ...move("[data-title]", (title) => rows.map((row) => asideAt(title, row))),
    ];
  }, [nav, at]);
}

/** Its focus ring is inside, because the toolbar covers what's just above the tabs. */
const TAB = "items-center rounded-full px-1.5 py-1.5 text-[0.8125rem] whitespace-nowrap -outline-offset-2 @min-[23.25rem]:px-2 @min-[23.25rem]:text-sm @min-[25rem]:px-2.5 @min-[39rem]:px-3 pointer-coarse:min-h-11";

/** Sidebar navigation (desktop) and a one-line bar with a More menu (phones and tablets). */
export function TeamNav({ teamId, variant, ball }: { teamId: string; variant: "sidebar" | "bar"; /** Mark the current page in the sidebar with a tennis ball. */ ball?: boolean }) {
  const path = usePathname();
  const items = navItems(teamId).map((i) => ({ ...i, active: i.match ? i.match(path) : path.startsWith(i.href) }));
  const at = items.findIndex((i) => i.active);
  const nav = useRef<HTMLElement>(null);
  useRoll(nav, at);

  if (variant === "sidebar") {
    return (
      <nav ref={nav} aria-label="Team" className="relative space-y-0.5">
        {ball && at >= 0 && <NavBall at={at} of={items.length} />}
        {items.map(({ href, label, active, fresh }, row) => (
          <Link
            key={href}
            href={href}
            prefetch={!fresh || null}
            aria-current={active ? "page" : undefined}
            className={cn("flex items-center gap-3 rounded-lg px-2.5 py-[7px] text-[0.95rem] whitespace-nowrap pointer-coarse:min-h-11", active ? (ball ? CURRENT_BALL : CURRENT) : PENDING)}
          >
            {ball ? <span data-title style={asideAt(row, at)}>{label}</span> : <span>{label}</span>}
            <LinkPending />
          </Link>
        ))}
      </nav>
    );
  }

  const more = items.filter((i) => i.room);
  const current = more.find((i) => i.active);
  return (
    <nav aria-label="Team" className="@container">
      <div className="flex flex-wrap items-center px-1.5 @min-[25rem]:gap-0.5 @min-[25rem]:px-2 @min-[39rem]:gap-1">
        {items.map(({ href, label, active, room, fresh }) => (
          <Link key={href} href={href} prefetch={!fresh || null} aria-current={active ? "page" : undefined} className={cn(TAB, room ? room.inBar : "flex", active ? CURRENT : PENDING)}>
            {label}
            <LinkPending />
          </Link>
        ))}
        <Menu
          className="relative ml-auto max-w-full @min-[46rem]:hidden"
          triggerClassName={cn(
            TAB,
            "flex cursor-pointer list-none gap-1 text-muted hover:text-foreground @max-[12rem]:px-0",
            // Marked as current only while the current page is tucked inside it.
            current && "relative isolate",
          )}
          trigger={
            <>
              {current?.room ? (
                <>
                  <span className={cn(current.room.label, "font-semibold text-accent before:absolute before:inset-0 before:-z-10 before:rounded-full before:bg-accent-soft")}>
                    <span className="sr-only">More, now on </span>
                    {current.label}
                  </span>
                  <span className={current.room.more}>More</span>
                </>
              ) : (
                "More"
              )}
              <ChevronDown aria-hidden className="h-3.5 w-3.5" />
            </>
          }
          panelClassName="absolute right-0 z-30 mt-1 max-h-[60dvh] w-48 overflow-y-auto overscroll-contain max-w-[calc(100vw-1rem)] rounded-xl border border-line bg-card p-1 shadow-lg"
        >
          {more.map(({ href, label, active, room, fresh }) => (
            <Link
              key={href}
              href={href}
              prefetch={!fresh || null}
              aria-current={active ? "page" : undefined}
              className={cn("flex min-h-11 items-center justify-between rounded-lg px-3 text-sm font-medium hover:bg-subtle", active && "bg-accent-soft text-accent", room?.inMenu)}
            >
              {label}
              <LinkPending />
            </Link>
          ))}
        </Menu>
      </div>
    </nav>
  );
}

/** Rolls to the page that was picked. Navigation is used all day, so it doesn't bounce. */
function NavBall({ at, of }: { at: number; of: number }) {
  return (
    <span
      data-ball
      aria-hidden
      className="pointer-events-none absolute left-2.5 z-1 flex items-center"
      style={{ top: `calc((100% + 0.125rem) * ${at} / ${of})`, height: `calc((100% + 0.125rem) / ${of} - 0.125rem)` }}
    >
      <span style={turnedAt(at)}>
        <svg viewBox="-7 -7 14 14" className="block size-3.5">
          <circle r={6.4} fill="#dcef3a" stroke="#6d7a00" strokeWidth={0.8} />
          <path d="M-5-4Q0 0-5 4M5-4Q0 0 5 4" fill="none" stroke="#fff" />
        </svg>
      </span>
    </span>
  );
}
