import type { Metadata } from "next";
import { io } from "next/cache";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTeam } from "@/lib/team-data";
import { settingsOf } from "@/lib/availability";
import { getFormat } from "@/lib/usta";
import { resolveChampionshipRules } from "@/lib/eligibility";
import { ActionForm, SubmitButton } from "@/components/forms";
import { PageHeader } from "@/components/kit";
import { ParisCat } from "@/components/paris-cat";
import { stopAutoAsksAction, updateTeamSettingsAction } from "@/app/actions";
import { captainOrRedirect } from "@/lib/auth";
import { teamPageTitle } from "@/lib/page-title";
import { courtOf } from "@/lib/preferences";

// Hold the current tab until this one is ready; see "No flash of skeleton" in docs/design.md.
export const instant = false;

export function generateMetadata({ params }: PageProps<"/teams/[teamId]/settings">): Promise<Metadata> {
  return teamPageTitle(params, "Settings");
}

export default async function Settings({
  params,
}: PageProps<"/teams/[teamId]/settings">) {
  await io();
  const { teamId } = await params;
  // Each page checks access itself: with Partial Prerendering the layout and
  // the page render in parallel, so the layout's check alone doesn't stop the
  // page's data from streaming.
  const user = await captainOrRedirect(teamId);
  const t = await getTeam(teamId);
  if (!t) notFound();
  const s = settingsOf(t);
  const rules = resolveChampionshipRules(t);
  const num = (
    name: "askDaysAhead" | "firstReminderAfterHours" | "finalReminderHoursBefore" | "captainAlertHoursBefore" | "matchFee",
    label: string,
    hint?: string,
  ) => (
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
      {hint && <p className="mt-1 text-xs text-muted">{hint}</p>}
    </div>
  );
  const stageRows = [
    { key: "districts" as const, label: "Districts", rule: rules.districts },
    { key: "sectionals" as const, label: "Sectionals", rule: rules.sectionals },
    { key: "nationals" as const, label: "Nationals", rule: rules.nationals },
  ];
  return (
    <div className="space-y-6">
      <PageHeader
        title="Settings"
      />
      <section id="automatic" aria-labelledby="automatic-h" className="max-w-3xl scroll-mt-32 space-y-3 border-b border-line pb-6">
        <h2 id="automatic-h" className="h2">Automatic requests are {t.autoAsksSince ? "on" : "off"}</h2>
        <ActionForm action={stopAutoAsksAction}>
          <input type="hidden" name="teamId" value={teamId} />
          {t.autoAsksSince ? (
            <SubmitButton className="btn">Turn off</SubmitButton>
          ) : (
            <Link href={`/teams/${teamId}/availability?ask=auto`} className="btn">
              Review and turn on
            </Link>
          )}
        </ActionForm>
      </section>
      <ActionForm
        action={updateTeamSettingsAction}
        className="max-w-3xl space-y-8"
      >
        <input type="hidden" name="teamId" value={teamId} />
        <input type="hidden" name="championshipRulesPresent" value="1" />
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
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {num("askDaysAhead", "Ask this many days ahead")}
          {num("firstReminderAfterHours", "First reminder after (hours)")}
          {num("finalReminderHoursBefore", "Final reminder (hours before match)")}
          {num("captainAlertHoursBefore", "Alert me if lineup isn't full (hours before)")}
          {num(
            "matchFee",
            "Match fee per player ($)",
            "Shown in lineup messages and the desk list",
          )}
        </div>

        <section className="space-y-4 border-t border-line pt-6" aria-labelledby="elig-h">
          <div>
            <h2 id="elig-h" className="h2">Championship eligibility</h2>
            {t.section && (
              <p className="muted">
                Pre-filled from {[t.section, t.district].filter(Boolean).join(" · ")}
              </p>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="table-head">
                <tr>
                  <th scope="col" className="px-3 py-2">Stage</th>
                  <th scope="col" className="px-3 py-2">C / M / T matches</th>
                  <th scope="col" className="px-3 py-2">Max defaults</th>
                  <th scope="col" className="px-3 py-2">S / A matches</th>
                  <th scope="col" className="px-3 py-2">Max defaults</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {stageRows.map(({ key, label, rule }) => (
                  <tr key={key}>
                    <th scope="row" className="px-3 py-2 text-left font-medium">{label}</th>
                    <td className="px-3 py-2">
                      <input
                        name={`${key}_minMatches`}
                        type="number"
                        min={0}
                        max={20}
                        defaultValue={rule.minMatches}
                        aria-label={`${label} computer-rated minimum matches`}
                        className="input w-20"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <input
                        name={`${key}_maxDefaultsReceived`}
                        type="number"
                        min={0}
                        max={10}
                        defaultValue={rule.maxDefaultsReceived}
                        aria-label={`${label} computer-rated max defaults received`}
                        className="input w-20"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <input
                        name={`${key}_selfRatedMinMatches`}
                        type="number"
                        min={0}
                        max={20}
                        defaultValue={rule.selfRatedMinMatches}
                        aria-label={`${label} self-rated or appealed minimum matches`}
                        className="input w-20"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <input
                        name={`${key}_selfRatedMaxDefaultsReceived`}
                        type="number"
                        min={0}
                        max={10}
                        defaultValue={rule.selfRatedMaxDefaultsReceived}
                        aria-label={`${label} self-rated or appealed max defaults received`}
                        className="input w-20"
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <fieldset className="space-y-2 border-t border-line pt-4">
            <legend className="sr-only">Early Start League</legend>
            <label className="flex items-center gap-2 text-sm font-semibold">
              <input type="checkbox" name="earlyStart" defaultChecked={rules.earlyStart} />
              Early Start League
            </label>
            <div className="space-y-1.5 pl-6 text-sm">
              <label className="flex items-center gap-2">
                <input type="checkbox" name="earlyStartAllowsDistricts" defaultChecked={rules.earlyStartAllowsDistricts} />
                Allow normally bumped players in Districts
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" name="earlyStartAllowsSectionals" defaultChecked={rules.earlyStartAllowsSectionals} />
                Allow normally bumped players in Sectionals
              </label>
            </div>
          </fieldset>
        </section>

        <div className="flex flex-wrap items-center gap-2">
          <SubmitButton>Save settings</SubmitButton>
          <ParisCat court={courtOf(user)} pose="sleep" />
        </div>
      </ActionForm>
    </div>
  );
}
