import { io } from "next/cache";
import { Suspense } from "react";
import { userOrRedirect } from "@/lib/auth";
import { ActionForm, SubmitButton } from "@/components/forms";
import { createTeamAction } from "@/app/actions";
import { NTRP_LEVELS } from "@/lib/usta";

async function RequireUser() {
  await io();
  await userOrRedirect();
  return null;
}

export default function NewTeam() {
  return (
    <div className="mx-auto max-w-xl space-y-4">
      {/* The form is static; only the sign-in check waits on the request. createTeamAction re-checks. */}
      <Suspense>
        <RequireUser />
      </Suspense>
      <h1 className="h1">New team</h1>
      <p className="muted">
        USTA men&apos;s and women&apos;s 18 &amp; Over teams for now: 2 singles + 3 doubles (S1, S2, D1, D2, D3), 8 players
        a match.
      </p>
      <ActionForm action={createTeamAction} className="card space-y-4">
        <div>
          <label className="label" htmlFor="name">Team name</label>
          <input id="name" name="name" required className="input" placeholder="Riverbend Aces" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label" htmlFor="gender">Division</label>
            <select id="gender" name="gender" className="input">
              <option value="men">Men</option>
              <option value="women">Women</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="level">NTRP level</label>
            <select id="level" name="level" className="input" defaultValue="3">
              {NTRP_LEVELS.map((l) => (
                <option key={l} value={l}>{l.toFixed(1)}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label" htmlFor="section">USTA section</label>
            <input id="section" name="section" className="input" placeholder="USTA/New England" />
          </div>
          <div>
            <label className="label" htmlFor="district">Local league</label>
            <input id="district" name="district" className="input" placeholder="Northern Connecticut" />
          </div>
          <div>
            <label className="label" htmlFor="league">League</label>
            <input id="league" name="league" className="input" placeholder="2027 NCT Adult 18 & Over Men" />
          </div>
          <div>
            <label className="label" htmlFor="flight">Flight</label>
            <input id="flight" name="flight" className="input" placeholder="3.0 Adult Men 1/5" />
          </div>
        </div>
        <div>
          <label className="label" htmlFor="homeVenue">Home courts</label>
          <input id="homeVenue" name="homeVenue" className="input" placeholder="Club name and town" />
        </div>
        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className="label" htmlFor="playoffMinMatches">Matches for playoffs</label>
            <input id="playoffMinMatches" name="playoffMinMatches" type="number" min={0} defaultValue={2} className="input" />
          </div>
          <div>
            <label className="label" htmlFor="matchFee">Match fee ($)</label>
            <input id="matchFee" name="matchFee" type="number" min={0} className="input" placeholder="30" />
          </div>
          <div>
            <label className="label" htmlFor="timezone">Time zone</label>
            <select id="timezone" name="timezone" className="input" defaultValue="America/New_York">
              <option value="America/New_York">Eastern</option>
              <option value="America/Chicago">Central</option>
              <option value="America/Denver">Mountain</option>
              <option value="America/Phoenix">Arizona</option>
              <option value="America/Los_Angeles">Pacific</option>
            </select>
          </div>
        </div>
        <SubmitButton>Create team</SubmitButton>
      </ActionForm>
    </div>
  );
}
