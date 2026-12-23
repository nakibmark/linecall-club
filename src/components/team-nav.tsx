"use client";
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
  messages: { inBar: "hidden @min-[39rem]:flex", inMenu: "@min-[39rem]:hidden", label: "@min-[39rem]:hidden", more: "hidden @min-[39rem]:inline" },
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
    { href: `${base}/settings`, label: "Settings", room: ROOM.settings },
  ];
}

const PENDING = "text-muted hover:text-foreground has-data-pending:bg-accent-soft has-data-pending:text-accent";
const CURRENT = "bg-accent-soft font-semibold text-accent";
const CURRENT_BALL = "font-semibold text-foreground pl-8";
const TAB = "items-center rounded-full px-1.5 py-1.5 text-[0.8125rem] whitespace-nowrap @min-[22rem]:px-2.5 @min-[22rem]:text-sm @min-[39rem]:px-3 pointer-coarse:min-h-11";

/** Sidebar navigation (desktop) and a one-line bar with a More menu (phones and tablets). */
export function TeamNav({ teamId, variant, ball }: { teamId: string; variant: "sidebar" | "bar"; /** Mark the current page in the sidebar with a tennis ball. */ ball?: boolean }) {
  const path = usePathname();
  const items = navItems(teamId).map((i) => ({ ...i, active: i.match ? i.match(path) : path.startsWith(i.href) }));

  if (variant === "sidebar") {
    return (
      <nav aria-label="Team" className="relative space-y-0.5">
        {ball && <NavBall at={items.findIndex((i) => i.active)} of={items.length} />}
        {items.map(({ href, label, active }) => (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={cn("flex items-center gap-3 rounded-lg px-2.5 py-[7px] text-[0.95rem] whitespace-nowrap pointer-coarse:min-h-11", ball && "transition-[padding] duration-200 motion-reduce:transition-none", active ? (ball ? CURRENT_BALL : CURRENT) : PENDING)}
          >
            {label}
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
      <div className="flex flex-wrap items-center px-1.5 @min-[22rem]:gap-0.5 @min-[22rem]:px-2 @min-[39rem]:gap-1">
        {items.map(({ href, label, active, room }) => (
          <Link key={href} href={href} aria-current={active ? "page" : undefined} className={cn(TAB, room ? room.inBar : "flex", active ? CURRENT : PENDING)}>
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
          {more.map(({ href, label, active, room }) => (
            <Link
              key={href}
              href={href}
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
  if (at < 0) return null;
  const move = "transition-transform duration-200 ease-out motion-reduce:transition-none";
  return (
    <span
      aria-hidden
      className={cn("pointer-events-none absolute top-0 left-2.5 z-1 flex items-center", move)}
      style={{ height: `calc((100% - ${(of - 1) * 0.125}rem) / ${of})`, transform: `translateY(calc(${at} * (100% + 0.125rem)))` }}
    >
      <svg viewBox="-7 -7 14 14" className={cn("size-3.5", move)} style={{ transform: `rotate(${at * 120}deg)` }}>
        <circle r={6.4} fill="#dcef3a" stroke="#6d7a00" strokeWidth={0.8} />
        <path d="M-5-4Q0 0-5 4M5-4Q0 0 5 4" fill="none" stroke="#fff" />
      </svg>
    </span>
  );
}
