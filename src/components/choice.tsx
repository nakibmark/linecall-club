import { cn } from "./kit";

/** A large answer button on a player's page. The chosen one is filled in. */
export const CHOICE =
  "touch-manipulation border border-[#d4d4d0] bg-card font-semibold text-foreground hover:border-foreground active:bg-subtle aria-pressed:border-foreground aria-pressed:bg-foreground aria-pressed:text-background dark:border-line dark:aria-pressed:border-foreground whimsy:aria-pressed:border-accent whimsy:aria-pressed:bg-accent";

/** Shows on the chosen answer, including one that is still saving. The font's cross is small, so it is set larger to match the check. */
export function Tick({ mark = "✓" }: { mark?: "✓" | "✕" }) {
  return (
    <span aria-hidden className={cn("hidden in-aria-pressed:inline", mark === "✕" && "text-[1.3em] leading-none")}>
      {mark}
    </span>
  );
}
