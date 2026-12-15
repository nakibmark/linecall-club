import Link from "next/link";
import { ArrowLeft, Check } from "lucide-react";
import { saveThemeAction } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/forms";
import { THEMES, type Theme } from "@/db/schema";
import { userOrRedirect } from "@/lib/auth";

export const metadata = { title: "Preferences · Line Call Club" };

const names: Record<Theme, string> = {
  quiet: "Quiet",
  grass: "Grass",
  clay: "Clay",
  hardcourt: "Hardcourt",
  lagoon: "Lagoon",
  wisteria: "Wisteria",
};

export default async function Preferences() {
  const user = await userOrRedirect();
  return (
    <div className="mx-auto max-w-2xl space-y-7">
      <div>
        <Link href="/" className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-foreground">
          <ArrowLeft aria-hidden className="size-4" /> All teams
        </Link>
        <h1 className="h1">Preferences</h1>
      </div>
      <section className="card" aria-labelledby="theme-heading">
        <h2 id="theme-heading" className="h2">Theme</h2>
        <p className="muted mt-1 mb-5">
          Your theme applies to all your teams and follows your device’s light or dark mode.
        </p>
        <ActionForm action={saveThemeAction}>
          <div role="group" aria-labelledby="theme-heading" className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4">
            {THEMES.map((theme) => {
              const selected = theme === user.theme;
              return (
                <SubmitButton
                  key={theme}
                  name="theme"
                  value={theme}
                  pressed={selected}
                  className="cursor-pointer rounded-2xl border border-line p-2 text-left hover:border-accent aria-pressed:border-accent aria-pressed:ring-1 aria-pressed:ring-accent disabled:cursor-wait"
                >
                  <CourtPreview theme={theme} />
                  <span className="flex items-center justify-between gap-1 px-1.5 pt-2.5 pb-1 text-sm font-semibold">
                    {names[theme]}
                    {selected && (
                      <span className="rounded-full bg-accent p-0.5 text-background">
                        <Check aria-hidden className="size-3.5" strokeWidth={3} />
                      </span>
                    )}
                  </span>
                </SubmitButton>
              );
            })}
          </div>
        </ActionForm>
      </section>
    </div>
  );
}

function CourtPreview({ theme }: { theme: Theme }) {
  return (
    <svg aria-hidden data-theme={theme} viewBox="0 0 180 96" className="w-full rounded-lg bg-accent-soft">
      <g stroke="var(--background)" strokeWidth="1.5">
        <rect x="18" y="15" width="144" height="66" fill="var(--accent)" />
        <path d="M18 23H162 M18 73H162 M51 23V73 M129 23V73 M51 48H129 M90 11V85" />
      </g>
    </svg>
  );
}
