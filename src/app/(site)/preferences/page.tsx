import Link from "next/link";
import { Suspense } from "react";
import { ArrowLeft, Check, Monitor, Moon, Sun, type LucideIcon } from "lucide-react";
import { saveColorModeAction, saveMyNameAction, saveThemeAction } from "@/app/actions";
import { CourtStrip } from "@/components/court";
import { ActionForm, SubmitButton } from "@/components/forms";
import { Bone } from "@/components/skeleton";
import { WhimsyToggle } from "@/components/whimsy-toggle";
import { COLOR_MODES, THEMES, type ColorMode, type Theme } from "@/db/schema";
import { userOrRedirect } from "@/lib/auth";
import { getLastTeam } from "@/lib/last-team";
import { PLACES } from "@/lib/courts";

export const metadata = { title: "Preferences · Line Call Club" };

const colorModes: Record<ColorMode, { label: string; Icon: LucideIcon }> = {
  light: { label: "Light", Icon: Sun },
  dark: { label: "Dark", Icon: Moon },
  system: { label: "Follow system", Icon: Monitor },
};

export default function Preferences() {
  return (
    <div className="mx-auto max-w-2xl space-y-7">
      <div>
        <Suspense fallback={<Bone className="mb-4 h-5 w-32" />}>
          <BackLink />
        </Suspense>
        <h1 className="h1">Preferences</h1>
      </div>
      {/* The heading opens at once; the choices need the signed-in account. */}
      <Suspense fallback={<ChoicesSkeleton />}>
        <Choices />
      </Suspense>
    </div>
  );
}

/** Back to the team they came from, or the list of teams if they haven't opened one. */
async function BackLink() {
  const last = await getLastTeam();
  return (
    <Link href={last ? `/teams/${last.id}` : "/teams"} className="mb-4 inline-flex max-w-full items-center gap-1.5 text-sm text-muted hover:text-foreground">
      <ArrowLeft aria-hidden className="size-4 shrink-0" /> <span className="truncate">{last?.name ?? "All teams"}</span>
    </Link>
  );
}

function ChoicesSkeleton() {
  return (
    <div className="space-y-7" role="status" aria-label="Loading">
      {[
        { count: 1, grid: "max-w-xs", bone: "h-10" },
        { count: 3, grid: "grid gap-2.5 sm:grid-cols-3 sm:gap-3", bone: "h-12" },
        { count: 6, grid: "grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4", bone: "h-36" },
      ].map(({ count, grid, bone }) => (
        <div key={count} className="card">
          <Bone className="h-5 w-24" />
          <Bone className="mt-2 mb-5 h-4 w-56" />
          <div className={grid}>
            {Array.from({ length: count }, (_, i) => (
              <Bone key={i} className={bone} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

async function Choices() {
  const user = await userOrRedirect();
  return (
    <>
      <section className="card" aria-labelledby="name-heading">
        <h2 id="name-heading" className="h2">Name</h2>
        <p className="muted mt-1 mb-5">
          Shown in team messages and lineups
        </p>
        <ActionForm action={saveMyNameAction}>
          <label className="sr-only" htmlFor="my-name">Your name</label>
          <div className="flex flex-wrap gap-2">
            <input id="my-name" name="name" className="input max-w-xs" autoComplete="name" required maxLength={80} defaultValue={user.name} placeholder="First and last name" />
            <SubmitButton>Save name</SubmitButton>
          </div>
        </ActionForm>
      </section>
      <section className="card" aria-labelledby="appearance-heading">
        <h2 id="appearance-heading" className="h2 mb-4">Appearance</h2>
        <ActionForm action={saveColorModeAction}>
          <div role="group" aria-labelledby="appearance-heading" className="grid grid-cols-1 gap-2.5 sm:grid-cols-3 sm:gap-3">
            {COLOR_MODES.map((mode) => {
              const { label, Icon } = colorModes[mode];
              return (
                <SubmitButton
                  key={mode}
                  name="colorMode"
                  value={mode}
                  pressed={mode === user.colorMode}
                  className="flex min-h-12 cursor-pointer items-center justify-between gap-2 rounded-2xl border border-line px-4 py-3 text-left text-sm font-semibold hover:border-accent aria-pressed:border-accent aria-pressed:ring-1 aria-pressed:ring-accent disabled:cursor-wait"
                >
                  <span className="flex items-center gap-2.5">
                    <Icon aria-hidden className="size-4 text-accent" />
                    {label}
                  </span>
                  <span className="hidden rounded-full bg-accent p-0.5 text-background in-aria-pressed:block">
                    <Check aria-hidden className="size-3.5" strokeWidth={3} />
                  </span>
                </SubmitButton>
              );
            })}
          </div>
        </ActionForm>
      </section>
      <section className="card" aria-labelledby="theme-heading">
        <h2 id="theme-heading" className="h2 mb-4">Theme</h2>
        <ActionForm action={saveThemeAction}>
          <div role="group" aria-labelledby="theme-heading" className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4">
            {THEMES.map((theme) => {
              return (
                <SubmitButton
                  key={theme}
                  name="theme"
                  value={theme}
                  pressed={theme === user.theme}
                  className="cursor-pointer rounded-2xl border border-line p-2 text-left hover:border-accent aria-pressed:border-accent aria-pressed:ring-1 aria-pressed:ring-accent disabled:cursor-wait"
                >
                  <CourtPreview theme={theme} whimsy={user.whimsy} />
                  <span className="flex items-center justify-between gap-1 px-1.5 pt-2.5 pb-1 text-sm font-semibold">
                    {theme === "quiet" ? "Quiet" : PLACES[theme].name}
                    <span className="hidden rounded-full bg-accent p-0.5 text-background in-aria-pressed:block">
                      <Check aria-hidden className="size-3.5" strokeWidth={3} />
                    </span>
                  </span>
                </SubmitButton>
              );
            })}
          </div>
        </ActionForm>
        {user.theme !== "quiet" && <WhimsyToggle disabled={!user.whimsy} />}
      </section>
    </>
  );
}

function CourtPreview({ theme, whimsy }: { theme: Theme; whimsy: boolean }) {
  if (whimsy && theme !== "quiet") {
    return (
      <div data-theme={theme}>
        <CourtStrip court={theme} className="aspect-[180/96] rounded-lg" />
      </div>
    );
  }
  const { surround, ground } = plainColors(theme);
  return (
    <svg aria-hidden data-theme={theme} viewBox="0 0 180 96" className={`w-full rounded-lg ${surround}`}>
      <g stroke="var(--background)" strokeWidth="1.5">
        <rect x="18" y="15" width="144" height="66" className={ground} />
        <path d="M18 23H162 M18 73H162 M51 23V73 M129 23V73 M51 48H129 M90 11V85" />
      </g>
    </svg>
  );
}

/** Without the court, a clay theme is mostly its accent, so both show where they differ. */
function plainColors(theme: Theme) {
  if (theme === "quiet" || theme === "grass" || theme === "clay") return { surround: "bg-accent-soft", ground: "fill-accent" };
  return PLACES[theme].surface === "clay" ? { surround: "bg-accent", ground: "fill-(--court)" } : { surround: "bg-(--court-2)", ground: "fill-(--court)" };
}
