import { io } from "next/cache";
import { notFound } from "next/navigation";
import { getTeam } from "@/lib/team-data";
import { settingsOf } from "@/lib/availability";
import { getFormat } from "@/lib/usta";
import { ActionForm, SubmitButton } from "@/components/forms";
import { updateTeamSettingsAction } from "@/app/actions";
import { PageHeader } from "@/components/kit";
import { captainOrRedirect } from "@/lib/auth";

export default async function Settings({
  params,
}: PageProps<"/teams/[teamId]/settings">) {
  await io();
  const { teamId } = await params;
  // Each page checks access itself: with Partial Prerendering the layout and
  // the page render in parallel, so the layout's check alone doesn't stop the
  // page's data from streaming.
  await captainOrRedirect(teamId);
  const t = await getTeam(teamId);
  if (!t) notFound();
  const s = settingsOf(t);
  const num = (name: keyof typeof s, label: string, hint: string) => (
    <div>
      <label className="label" htmlFor={name}>
        {label}
      </label>
      <input
        id={name}
        name={name}
        type="number"
        min={0}
        defaultValue={s[name] ?? ""}
        className="input"
      />
      <p className="mt-1 text-xs text-muted">{hint}</p>
    </div>
  );
  return (
    <div className="space-y-6">
      <PageHeader
        title="Settings"
        description="Team format, home courts, reminder timing and fees."
      />
      <ActionForm
        action={updateTeamSettingsAction}
        className="max-w-3xl space-y-6"
      >
        <input type="hidden" name="teamId" value={teamId} />
        <div>
          <h2 className="h2">Format</h2>
          <p className="muted">
            {getFormat(t.formatKey).label} ·{" "}
            {t.gender === "men" ? "Men" : "Women"} {t.level.toFixed(1)} ·
            players at {(t.level - 0.5).toFixed(1)} or {t.level.toFixed(1)} are
            eligible
          </p>
        </div>
        <div>
          <label className="label" htmlFor="homeVenue">
            Home courts
          </label>
          <input
            id="homeVenue"
            name="homeVenue"
            defaultValue={t.homeVenue ?? ""}
            className="input"
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {num(
            "askDaysAhead",
            "Ask this many days ahead",
            "Each match is asked automatically this far out.",
          )}
          {num(
            "firstReminderAfterHours",
            "First reminder after (hours)",
            "Only to players who haven't answered.",
          )}
          {num(
            "finalReminderHoursBefore",
            "Final reminder (hours before match)",
            "Last nudge to anyone still silent.",
          )}
          {num(
            "captainAlertHoursBefore",
            "Alert me if lineup isn't full (hours before)",
            "Defaulting 48+ hours ahead avoids court fees.",
          )}
          {num(
            "playoffMinMatches",
            "Matches needed for playoffs",
            "NCT: 2 on the team for computer-rated players.",
          )}
          {num(
            "matchFee",
            "Match fee per player ($)",
            "Shown in lineup messages and the desk list.",
          )}
        </div>
        <SubmitButton>Save settings</SubmitButton>
      </ActionForm>
    </div>
  );
}
