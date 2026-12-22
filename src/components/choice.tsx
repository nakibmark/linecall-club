/** A large answer button on a player's page. The chosen one is filled in. */
export const CHOICE =
  "touch-manipulation border border-[#d4d4d0] bg-card font-semibold text-foreground hover:border-foreground active:bg-subtle aria-pressed:border-foreground aria-pressed:bg-foreground aria-pressed:text-background dark:border-line dark:aria-pressed:border-foreground";

/** Shows on the chosen answer, including one that is still saving. */
export function Tick() {
  return (
    <span aria-hidden className="hidden in-aria-pressed:inline">
      ✓
    </span>
  );
}
