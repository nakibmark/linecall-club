"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { CalendarDays, ClipboardList, Clock3, House, Megaphone, Settings, Users } from "lucide-react";
import { cn } from "./kit";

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
  return (
    <nav aria-label="Team" className={variant === "bar" ? "flex gap-1 overflow-x-auto px-3 pb-2" : "space-y-0.5"}>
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
              active ? "bg-accent-soft font-semibold text-foreground" : "text-muted hover:text-foreground",
            )}
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
