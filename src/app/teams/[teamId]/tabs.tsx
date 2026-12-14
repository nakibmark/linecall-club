"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

export function TeamTabs({ teamId }: { teamId: string }) {
  const path = usePathname();
  const base = `/teams/${teamId}`;
  const tabs = [
    { href: base, label: "Availability", active: path === base || path.startsWith(`${base}/matches`) },
    { href: `${base}/schedule`, label: "Schedule" },
    { href: `${base}/roster`, label: "Roster" },
    { href: `${base}/settings`, label: "Settings" },
  ];
  return (
    <nav className="flex gap-1 overflow-x-auto border-b border-line">
      {tabs.map((t) => {
        const active = t.active ?? path.startsWith(t.href);
        return (
          <Link
            key={t.href}
            href={t.href}
            className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium ${
              active ? "border-accent text-foreground" : "border-transparent text-muted hover:text-foreground"
            }`}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
