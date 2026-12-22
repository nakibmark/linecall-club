"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { CalendarDays, ClipboardList, Clock3, House, Megaphone, Settings, Users } from "lucide-react";
import { cn } from "./kit";
import { LinkPending } from "./link-pending";

export function navItems(teamId: string) {
  const base = `/teams/${teamId}`;
  return [
    { href: base, label: "Overview", Icon: House, match: (p: string) => p === base },
    { href: `${base}/schedule`, label: "Schedule & Matches", Icon: CalendarDays },
    { href: `${base}/availability`, label: "Availability & RSVPs", Icon: Clock3 },
    {
      href: `${base}/lineup`,
      label: "Lineup Builder",
      Icon: ClipboardList,
      match: (p: string) => p.startsWith(`${base}/lineup`) || p.startsWith(`${base}/matches`),
    },
    { href: `${base}/roster`, label: "Roster & Stats", Icon: Users },
    { href: `${base}/communications`, label: "Communications", Icon: Megaphone },
    { href: `${base}/settings`, label: "Settings", Icon: Settings },
  ];
}

/** Sidebar navigation (desktop) and a scrolling tab bar (mobile). */
export function TeamNav({ teamId, variant }: { teamId: string; variant: "sidebar" | "bar" }) {
  const path = usePathname();
  const items = navItems(teamId);
  const nav = useRef<HTMLElement>(null);

  // On phones the tabs scroll sideways: bring the current one into view.
  useEffect(() => {
    const bar = nav.current;
    const tab = bar?.querySelector('[aria-current="page"]');
    if (variant !== "bar" || !bar || !tab) return;
    const b = bar.getBoundingClientRect();
    const t = tab.getBoundingClientRect();
    bar.scrollLeft += t.left - b.left - (b.width - t.width) / 2;
  }, [path, variant]);

  return (
    <nav ref={nav} aria-label="Team" className={variant === "bar" ? "flex gap-1 overflow-x-auto px-3 pb-2" : "space-y-0.5"}>
      {items.map(({ href, label, match }) => {
        const active = match ? match(path) : path.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex items-center gap-3 whitespace-nowrap",
              variant === "sidebar" ? "rounded-lg px-2.5 py-[7px] text-[0.95rem]" : "rounded-full px-3 py-1.5 text-sm",
              active ? "bg-accent-soft font-semibold text-accent" : "text-muted hover:text-foreground has-data-pending:bg-accent-soft has-data-pending:text-accent",
            )}
          >
            {label}
            <LinkPending />
          </Link>
        );
      })}
    </nav>
  );
}
