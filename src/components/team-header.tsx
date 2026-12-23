"use client";

import { usePathname } from "next/navigation";

/**
 * The toolbar of a team page. On a wide Overview with a court it sits on top of
 * the court (see court.css). That goes by the address as well, because Next.js
 * keeps the pages someone just left in the document, out of sight.
 */
export function TeamHeader({ teamId, className, children }: { teamId: string; className?: string; children: React.ReactNode }) {
  const path = usePathname();
  return (
    <header data-overview={path === `/teams/${teamId}` || undefined} className={className}>
      {children}
    </header>
  );
}
