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
      <p className="muted">USTA 18 &amp; Over (2 singles, 3 doubles)</p>
      <NewTeamForm />
    </div>
  );
}
