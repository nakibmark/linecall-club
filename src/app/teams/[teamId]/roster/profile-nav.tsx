import Link from "next/link";
import { cn } from "@/components/kit";
import { LinkPending } from "@/components/link-pending";

const sections = [
  { tab: "overview", label: "Overview & stats" },
  { tab: "history", label: "Match history" },
  { tab: "contact", label: "Contact & details" },
] as const;

export function ProfileNav({ playerUrl, active }: {
  playerUrl: string;
  active: (typeof sections)[number]["tab"];
}) {
  return (
    <nav aria-label="Profile sections" className="grid grid-cols-3 border-b border-line">
      {sections.map(({ tab, label }) => (
        <Link
          key={tab}
          href={`${playerUrl}${tab === "overview" ? "" : `&tab=${tab}`}#player-detail`}
          aria-current={active === tab ? "page" : undefined}
          className={cn(
            "-mb-px flex min-h-11 min-w-0 items-center justify-center border-b-2 px-1 py-2 text-center text-sm leading-tight text-balance wrap-anywhere",
            active === tab
              ? "border-accent font-semibold text-accent"
              : "border-transparent font-medium text-muted hover:border-muted/50 hover:text-foreground has-data-pending:border-accent has-data-pending:text-accent",
          )}
        >
          {label}
          <LinkPending />
        </Link>
      ))}
    </nav>
  );
}
