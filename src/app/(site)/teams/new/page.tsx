import { io } from "next/cache";
import { Suspense } from "react";
import { userOrRedirect } from "@/lib/auth";
import { NewTeamForm } from "./new-team-form";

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
        USTA men&apos;s and women&apos;s 18 &amp; Over teams for now: 2 singles and 3 doubles (S1, S2, D1, D2, D3), 8 players
        per match
      </p>
      <NewTeamForm />
    </div>
  );
}
