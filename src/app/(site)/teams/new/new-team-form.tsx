"use client";

import { useState } from "react";
import { Check } from "lucide-react";
import { createTeamAction } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/forms";
import { cn } from "@/components/kit";
import { NTRP_LEVELS } from "@/lib/usta";
import {
  TIMEZONE_OPTIONS,
  USTA_SECTIONS,
  districtsForSection,
  lookupUstaDistrict,
  lookupUstaSection,
} from "@/lib/usta-directory";
import { parseUstaTeams, type ParsedUstaTeam } from "@/lib/usta-paste";

const SUPPORTED_LEVELS: ReadonlySet<number> = new Set(NTRP_LEVELS);

const PASTE_PLACEHOLDER = `2027
FV:ACES:Moir/Ha
2027 NCT Adult 18 & Over Men 3.0 Adult Men 1/5
Captain: Chad Moir`;

export function NewTeamForm() {
  const [pasteText, setPasteText] = useState("");
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [importNotes, setImportNotes] = useState<string[]>([]);
  const [importedLabel, setImportedLabel] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [gender, setGender] = useState<"men" | "women">("men");
  const [level, setLevel] = useState("3");
  const [section, setSection] = useState("");
  const [sectionAutoFilled, setSectionAutoFilled] = useState(false);
  const [district, setDistrict] = useState("");
  const [league, setLeague] = useState("");
  const [flight, setFlight] = useState("");
  const [homeVenue, setHomeVenue] = useState("");
  const [homeVenueAutoFilled, setHomeVenueAutoFilled] = useState(false);
  const [playoffMinMatches, setPlayoffMinMatches] = useState("2");
  const [playoffTouched, setPlayoffTouched] = useState(false);
  const [matchFee, setMatchFee] = useState("");
  const [timezone, setTimezone] = useState("America/New_York");
  const [timezoneTouched, setTimezoneTouched] = useState(false);

  const parsedTeams = parseUstaTeams(pasteText);
  const districtOptions = districtsForSection(section);

  function applyTeam(team: ParsedUstaTeam, index: number) {
    setSelectedIndex(index);
    setImportNotes(team.notes);
    setImportedLabel(team.rawName || team.name || team.league || "TennisLink");

    if (team.name) setName(team.name);
    if (team.division === "men" || team.division === "women") setGender(team.division);
    if (team.level != null && SUPPORTED_LEVELS.has(team.level)) setLevel(String(team.level));
    setSection(team.section ?? "");
    setSectionAutoFilled(Boolean(team.section));
    setDistrict(team.district ?? "");
    setLeague(team.league ?? "");
    setFlight(team.flight ?? "");
    if (team.homeVenue) {
      setHomeVenue(team.homeVenue);
      setHomeVenueAutoFilled(true);
    } else if (homeVenueAutoFilled) {
      setHomeVenue("");
      setHomeVenueAutoFilled(false);
    }
    if (team.timezone) {
      setTimezone(team.timezone);
      setTimezoneTouched(false);
    }
    if (team.playoffMinMatches != null && !playoffTouched) {
      setPlayoffMinMatches(String(team.playoffMinMatches));
    }
  }

  function handlePasteChange(value: string) {
    setPasteText(value);
    const teams = parseUstaTeams(value);
    if (teams.length === 1) {
      applyTeam(teams[0], 0);
    } else {
      setSelectedIndex(null);
      setImportNotes([]);
      setImportedLabel(null);
    }
  }

  function clearPaste() {
    setPasteText("");
    setSelectedIndex(null);
    setImportNotes([]);
    setImportedLabel(null);
  }

  function handleSectionChange(value: string) {
    setSection(value);
    setSectionAutoFilled(false);
    const sec = lookupUstaSection(value);
    if (sec && !timezoneTouched) setTimezone(sec.timezone);
  }

  function handleDistrictChange(value: string) {
    setDistrict(value);
    const d = lookupUstaDistrict(value);
    if (!d) return;
    if (!section.trim() || sectionAutoFilled) {
      setSection(d.section);
      setSectionAutoFilled(true);
    }
    if (!timezoneTouched) setTimezone(d.timezone);
    if (d.playoffMinMatches != null && !playoffTouched) {
      setPlayoffMinMatches(String(d.playoffMinMatches));
    }
  }

  return (
    <div className="space-y-5">
      <section className="group-box space-y-3 py-4" aria-labelledby="tennislink-import-heading">
        <div className="flex items-baseline justify-between gap-2">
          <div>
            <h2 id="tennislink-import-heading" className="h2">Paste from TennisLink</h2>
            <p className="muted">
              Copy one or more teams from My Teams or Team Summary to fill the form below
            </p>
          </div>
          {pasteText && (
            <button
              type="button"
              onClick={clearPaste}
              className="text-sm text-muted hover:text-foreground hover:underline"
            >
              Clear
            </button>
          )}
        </div>

        <textarea
          id="tennislink-paste"
          rows={4}
          value={pasteText}
          onChange={(e) => handlePasteChange(e.target.value)}
          className="input font-mono text-xs pointer-coarse:text-base"
          placeholder={PASTE_PLACEHOLDER}
          aria-label="Paste TennisLink team details"
        />

        {parsedTeams.length > 1 && (
          <div className="space-y-2">
            <p className="text-sm font-medium">
              Found {parsedTeams.length} teams, pick one to fill the form
            </p>
            <div className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-card">
              {parsedTeams.map((t, i) => {
                const selected = selectedIndex === i;
                const detail = [t.league, t.flight].filter(Boolean).join(" · ");
                return (
                  <button
                    key={`${t.rawName}-${t.league}-${i}`}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => applyTeam(t, i)}
                    className={cn(
                      "flex w-full items-start justify-between gap-3 px-3 py-2.5 text-left text-sm transition-colors hover:bg-subtle",
                      selected && "bg-accent-soft",
                    )}
                  >
                    <span className="min-w-0 space-y-0.5">
                      <span className="flex flex-wrap items-baseline gap-x-2">
                        <span className="font-medium text-foreground">{t.name || t.rawName || "Untitled team"}</span>
                        {t.year && <span className="text-xs text-muted">{t.year}</span>}
                        {t.division === "mixed" && <span className="text-xs text-muted">Mixed</span>}
                      </span>
                      {detail && <span className="block truncate text-xs text-muted">{detail}</span>}
                    </span>
                    {selected && <Check aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-accent" />}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {pasteText.trim() && parsedTeams.length === 0 && (
          <p className="muted" role="status">
            Couldn&apos;t read a TennisLink team from that yet (include the team name and league line)
          </p>
        )}

        {importedLabel && (
          <div className="space-y-1 text-sm" role="status">
            <p className="text-muted">Filled from {importedLabel}, give the fields below a quick check before creating</p>
            {importNotes.map((note) => (
              <p key={note} className="text-no">{note}</p>
            ))}
          </div>
        )}
      </section>

      <ActionForm action={createTeamAction} keepValues className="card space-y-4">
        <div>
          <label className="label" htmlFor="name">Team name</label>
          <input
            id="name"
            name="name"
            required
            className="input"
            placeholder="Riverbend Aces"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label" htmlFor="gender">Division</label>
            <select
              id="gender"
              name="gender"
              className="input"
              value={gender}
              onChange={(e) => setGender(e.target.value === "women" ? "women" : "men")}
            >
              <option value="men">Men</option>
              <option value="women">Women</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="level">NTRP level</label>
            <select
              id="level"
              name="level"
              className="input"
              value={level}
              onChange={(e) => setLevel(e.target.value)}
            >
              {NTRP_LEVELS.map((l) => (
                <option key={l} value={l}>{l.toFixed(1)}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label" htmlFor="section">USTA section</label>
            <input
              id="section"
              name="section"
              list="usta-sections"
              className="input"
              placeholder="USTA/New England"
              value={section}
              onChange={(e) => handleSectionChange(e.target.value)}
            />
            <datalist id="usta-sections">
              {USTA_SECTIONS.map((s) => (
                <option key={s.name} value={s.name} />
              ))}
            </datalist>
          </div>
          <div>
            <label className="label" htmlFor="district">Local league</label>
            <input
              id="district"
              name="district"
              list="usta-districts"
              className="input"
              placeholder="Northern Connecticut"
              value={district}
              onChange={(e) => handleDistrictChange(e.target.value)}
            />
            <datalist id="usta-districts">
              {districtOptions.map((d) => (
                <option key={`${d.section}-${d.name}`} value={d.name} />
              ))}
            </datalist>
          </div>
          <div>
            <label className="label" htmlFor="league">League</label>
            <input
              id="league"
              name="league"
              className="input"
              placeholder="2027 NCT Adult 18 & Over Men"
              value={league}
              onChange={(e) => setLeague(e.target.value)}
            />
          </div>
          <div>
            <label className="label" htmlFor="flight">Flight</label>
            <input
              id="flight"
              name="flight"
              className="input"
              placeholder="3.0 Adult Men 1/5"
              value={flight}
              onChange={(e) => setFlight(e.target.value)}
            />
          </div>
        </div>
        <div>
          <label className="label" htmlFor="homeVenue">Home courts</label>
          <input
            id="homeVenue"
            name="homeVenue"
            className="input"
            placeholder="Club name and town"
            value={homeVenue}
            onChange={(e) => {
              setHomeVenue(e.target.value);
              setHomeVenueAutoFilled(false);
            }}
          />
        </div>
        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className="label" htmlFor="playoffMinMatches">Matches for playoffs</label>
            <input
              id="playoffMinMatches"
              name="playoffMinMatches"
              type="number"
              min={0}
              className="input"
              value={playoffMinMatches}
              onChange={(e) => {
                setPlayoffMinMatches(e.target.value);
                setPlayoffTouched(true);
              }}
            />
          </div>
          <div>
            <label className="label" htmlFor="matchFee">Match fee ($)</label>
            <input
              id="matchFee"
              name="matchFee"
              type="number"
              min={0}
              className="input"
              placeholder="30"
              value={matchFee}
              onChange={(e) => setMatchFee(e.target.value)}
            />
          </div>
          <div>
            <label className="label" htmlFor="timezone">Time zone</label>
            <select
              id="timezone"
              name="timezone"
              className="input"
              value={timezone}
              onChange={(e) => {
                setTimezone(e.target.value);
                setTimezoneTouched(true);
              }}
            >
              {TIMEZONE_OPTIONS.map((tz) => (
                <option key={tz.value} value={tz.value}>{tz.label}</option>
              ))}
            </select>
          </div>
        </div>
        <SubmitButton>Create team</SubmitButton>
      </ActionForm>
    </div>
  );
}
