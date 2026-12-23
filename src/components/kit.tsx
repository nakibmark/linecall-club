/**
 * Small shadcn/ui-style primitives (the shadcn registry isn't reachable from
 * this build environment, so these follow its conventions by hand: cva
 * variants, `cn` for class merging, lucide icons).
 */
import { cva, type VariantProps } from "class-variance-authority";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { Check, Clock, X } from "lucide-react";
import Link from "next/link";
import type { Response } from "@/db/schema";
import { LinkPending } from "./link-pending";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export const badgeVariants = cva(
  "inline-flex items-center gap-1.5 rounded-full py-0.5 text-xs font-medium whitespace-nowrap [&.bg-subtle]:px-2",
  {
    variants: {
      tone: {
        neutral: "text-muted",
        green: "text-foreground",
        amber: "text-foreground",
        red: "text-no",
        blue: "text-foreground",
        accent: "bg-subtle text-foreground",
      },
    },
    defaultVariants: { tone: "neutral" },
  },
);

export function Badge({
  tone,
  className,
  children,
  dot,
}: VariantProps<typeof badgeVariants> & { className?: string; children: React.ReactNode; dot?: boolean }) {
  return (
    <span className={cn(badgeVariants({ tone }), className)}>
      {dot && <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-current" />}
      {children}
    </span>
  );
}

const ANSWER: Record<Response | "none" | "pending", { label: string; tone: VariantProps<typeof badgeVariants>["tone"] }> = {
  yes: { label: "Yes", tone: "green" },
  maybe: { label: "If needed", tone: "amber" },
  no: { label: "No", tone: "neutral" },
  none: { label: "No answer", tone: "neutral" },
  pending: { label: "Not asked", tone: "neutral" },
};

/**
 * The answer as a shape, so it reads without colour (WCAG 1.4.1):
 * filled = yes, half = if needed, cross = no, ring = no answer, dash = not asked.
 */
export function AnswerMark({ answer, asked = true, size = 10, className }: { answer: Response | null; asked?: boolean; size?: number; className?: string }) {
  const k = answer ?? (asked ? "none" : "pending");
  const r = size / 2;
  const sw = Math.max(1.4, size / 7);
  return (
    <svg aria-hidden width={size} height={size} viewBox={`0 0 ${size} ${size}`} className={cn("shrink-0 text-current", className)}>
      {k === "yes" && <circle cx={r} cy={r} r={r} fill="currentColor" />}
      {k === "maybe" && (
        <>
          <circle cx={r} cy={r} r={r - sw / 2} fill="none" stroke="currentColor" strokeWidth={sw} />
          <path d={`M${r} 0 A${r} ${r} 0 0 0 ${r} ${size} Z`} fill="currentColor" />
        </>
      )}
      {k === "none" && <circle cx={r} cy={r} r={r - sw / 2} fill="none" stroke="currentColor" strokeWidth={sw} />}
      {k === "no" && <path d={`M${sw} ${sw} L${size - sw} ${size - sw} M${size - sw} ${sw} L${sw} ${size - sw}`} stroke="currentColor" strokeWidth={sw} strokeLinecap="round" />}
      {k === "pending" && <path d={`M${sw} ${r} L${size - sw} ${r}`} stroke="currentColor" strokeWidth={sw} strokeLinecap="round" opacity={0.6} />}
    </svg>
  );
}

/** Availability answer as a shape + word. */
export function AnswerBadge({ answer, asked = true, compact }: { answer: Response | null; asked?: boolean; compact?: boolean }) {
  const k = answer ?? (asked ? "none" : "pending");
  const a = ANSWER[k];
  return (
    <Badge tone={a.tone}>
      <AnswerMark answer={answer} asked={asked} />
      {compact ? <span className="sr-only">{a.label}</span> : a.label}
    </Badge>
  );
}

export function answerLabel(answer: Response | null) {
  return ANSWER[answer ?? "none"].label;
}

/** Icon-only answer marker for dense grids. */
export function AnswerDot({ answer, asked = true }: { answer: Response | null; asked?: boolean }) {
  const k = answer ?? (asked ? "none" : "pending");
  return (
    <span className={cn("inline-flex h-6 w-6 items-center justify-center", k === "pending" || k === "none" ? "text-muted" : "text-foreground")} title={ANSWER[k].label}>
      <AnswerMark answer={answer} asked={asked} size={11} />
      <span className="sr-only">{ANSWER[k].label}</span>
    </span>
  );
}


export function initials(name: string) {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

export function Avatar({ name, size = "md", className }: { name: string; size?: "sm" | "md" | "lg"; className?: string }) {
  const sz = { sm: "h-7 w-7 text-[11px]", md: "h-8 w-8 text-xs", lg: "h-14 w-14 text-lg" }[size];
  return (
    <span aria-hidden className={cn("inline-flex shrink-0 items-center justify-center rounded-full font-semibold bg-subtle text-muted", sz, className)}>
      {initials(name)}
    </span>
  );
}

/** Circular progress ring. `value` is 0..1; null shows an empty ring with a dash. */
export function Ring({ value, size = 64, label }: { value: number | null; size?: number; label: string }) {
  const r = (size - 8) / 2;
  const c = 2 * Math.PI * r;
  const pct = value == null ? null : Math.round(value * 100);
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} role="img" aria-label={`${label}: ${pct == null ? "no data" : `${pct}%`}`}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--line)" strokeWidth={4} />
        {value != null && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke="var(--accent)"
            strokeWidth={4}
            strokeLinecap="round"
            strokeDasharray={`${c * value} ${c}`}
          />
        )}
      </svg>
      <span className="absolute inset-0 flex items-center justify-center text-sm font-semibold">{pct == null ? "–" : `${pct}%`}</span>
    </div>
  );
}

export function StatCard({
  icon,
  label,
  value,
  sub,
  children,
  className,
}: {
  icon?: React.ReactNode;
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex items-center justify-between gap-3 border-t border-line pt-3", className)}>
      <div className="min-w-0 space-y-1">
        <div className="flex items-center gap-1.5 text-sm text-muted">
          {icon}
          {label}
        </div>
        <div className="text-lg font-semibold tracking-tight">{value}</div>
        {sub && <div className="text-sm text-muted">{sub}</div>}
      </div>
      {children}
    </div>
  );
}

/** One view of the same thing or another. For filters and navigation use Tabs. */
export function Segmented({ items, label }: { items: { href: string; label: React.ReactNode; active: boolean }[]; label: string }) {
  return (
    <nav aria-label={label} className="segmented">
      {items.map((t) => (
        <Link key={t.href} href={t.href} scroll={false} aria-current={t.active ? "page" : undefined} className="has-data-pending:text-foreground">
          {t.label}
          <LinkPending />
        </Link>
      ))}
    </nav>
  );
}

export function PageHeader({
  title,
  description,
  actions,
  inline,
}: {
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  /** One small action that fits beside the title on a phone too. */
  inline?: boolean;
}) {
  return (
    <div className={cn("flex gap-3 sm:flex-row sm:items-start sm:justify-between", inline ? "flex-wrap items-center justify-between" : "flex-col")}>
      <div>
        <h1 className="h1">{title}</h1>
        {description && <p className="mt-1.5 max-w-2xl text-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

/** Honest placeholder for features that need data or services we don't have yet. */
export function EmptyState({ icon, title, children, action }: { icon?: React.ReactNode; title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-1.5 py-4">
      {icon && <div className="text-muted">{icon}</div>}
      <div className="text-sm font-medium">{title}</div>
      {children && <div className="max-w-md text-sm text-muted">{children}</div>}
      {action}
    </div>
  );
}

/** Link-style tab bar driven by search params. */
export function Tabs({ items, label }: { items: { href: string; label: React.ReactNode; active: boolean }[]; label: string }) {
  return (
    <nav aria-label={label} className="inline-flex max-w-full gap-1 overflow-x-auto">
      {items.map((t) => (
        <Link
          key={t.href}
          href={t.href}
          scroll={false}
          aria-current={t.active ? "page" : undefined}
          className={cn(
            "rounded-full px-3 py-1.5 text-sm font-medium whitespace-nowrap pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center",
            t.active ? "bg-accent-soft text-accent" : "text-muted hover:text-foreground has-data-pending:bg-accent-soft has-data-pending:text-accent",
          )}
        >
          <span>{t.label}</span>
          <LinkPending />
        </Link>
      ))}
    </nav>
  );
}

export function pct(v: number | null | undefined) {
  return v == null ? "–" : `${Math.round(v * 100)}%`;
}

// Lineup confirmation uses its own icons, not the availability dots, so a
// player waiting to confirm never reads as "said no".
export const CONFIRMATION = {
  confirmed: { label: "Confirmed", short: "Confirmed", Icon: Check, className: "text-foreground" },
  pending: { label: "Waiting to confirm", short: "Waiting", Icon: Clock, className: "text-muted" },
  declined: { label: "Dropped out", short: "Out", Icon: X, className: "text-no" },
} as const;

export type Confirmation = keyof typeof CONFIRMATION;

export function ConfirmationIcon({ state }: { state: Confirmation }) {
  const { Icon, className } = CONFIRMATION[state];
  return <Icon aria-hidden strokeWidth={2.5} className={cn("h-3.5 w-3.5 shrink-0", className)} />;
}

/** Icon + short word for a lineup spot's confirmation, for dense rows. */
export function ConfirmationBadge({ state }: { state: Confirmation }) {
  return (
    <Badge tone={state === "declined" ? "red" : "neutral"}>
      <ConfirmationIcon state={state} />
      {CONFIRMATION[state].short}
      <span className="sr-only"> ({CONFIRMATION[state].label.toLowerCase()})</span>
    </Badge>
  );
}
