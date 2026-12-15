import Link from "next/link";
import { ArrowLeft, Check, Monitor, Moon, Sun, type LucideIcon } from "lucide-react";
import { saveColorModeAction, saveMyNameAction, saveThemeAction } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/forms";
import { COLOR_MODES, THEMES, type ColorMode, type Theme } from "@/db/schema";
import { userOrRedirect } from "@/lib/auth";

export const metadata = { title: "Preferences · Line Call Club" };

const colorModes: Record<ColorMode, { label: string; Icon: LucideIcon }> = {
  light: { label: "Light", Icon: Sun },
  dark: { label: "Dark", Icon: Moon },
  system: { label: "Follow system", Icon: Monitor },
};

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
      <section className="card" aria-labelledby="name-heading">
        <h2 id="name-heading" className="h2">Name</h2>
        <p className="muted mt-1 mb-5">
          Your name appears in messages to your team and in the lineup.
        </p>
        <ActionForm action={saveMyNameAction} keepValues>
          <label className="sr-only" htmlFor="my-name">Your name</label>
          <div className="flex flex-wrap gap-2">
            <input id="my-name" name="name" className="input max-w-xs" autoComplete="name" required maxLength={80} defaultValue={user.name} placeholder="First and last name" />
            <SubmitButton>Save name</SubmitButton>
          </div>
        </ActionForm>
      </section>
      <section className="card" aria-labelledby="appearance-heading">
        <h2 id="appearance-heading" className="h2">Appearance</h2>
        <p className="muted mt-1 mb-5">
          Choose light or dark mode, or follow your device’s setting.
        </p>
        <ActionForm action={saveColorModeAction}>
          <div role="group" aria-labelledby="appearance-heading" className="grid grid-cols-1 gap-2.5 sm:grid-cols-3 sm:gap-3">
            {COLOR_MODES.map((mode) => {
              const selected = mode === user.colorMode;
              const { label, Icon } = colorModes[mode];
              return (
                <SubmitButton
                  key={mode}
                  name="colorMode"
                  value={mode}
                  pressed={selected}
                  className="flex min-h-12 cursor-pointer items-center justify-between gap-2 rounded-2xl border border-line px-4 py-3 text-left text-sm font-semibold hover:border-accent aria-pressed:border-accent aria-pressed:ring-1 aria-pressed:ring-accent disabled:cursor-wait"
                >
                  <span className="flex items-center gap-2.5">
                    <Icon aria-hidden className="size-4 text-accent" />
                    {label}
                  </span>
                  {selected && (
                    <span className="rounded-full bg-accent p-0.5 text-background">
                      <Check aria-hidden className="size-3.5" strokeWidth={3} />
                    </span>
                  )}
                </SubmitButton>
              );
            })}
          </div>
        </ActionForm>
      </section>
      <section className="card" aria-labelledby="theme-heading">
        <h2 id="theme-heading" className="h2">Theme</h2>
        <p className="muted mt-1 mb-5">
          Your theme applies across all your teams and devices.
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
