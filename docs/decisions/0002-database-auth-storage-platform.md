# 0002. Database, auth and storage platform: Supabase vs. staying on Neon

Status: **Accepted** (Mark chose option A, Supabase, 2026-12-10). The move happens in Phase 1 of the migration plan.

## Context
The brief prefers Supabase for Postgres, auth and object storage. The live app uses Neon Postgres and hand-built email-link sign-in. Data today is a pilot team's rosters, matches and answers: trivially small to move.

What the platform must provide:
1. Postgres with real integration-test and branching/staging workflows.
2. Managed auth with native iOS flows (Sign in with Apple via AuthenticationServices), email OTP or magic link, session refresh, and server-side token verification.
3. Object storage (avatars, imports, later scouting files).
4. Least-privilege access: the app talks to Postgres as a server role; clients never touch authoritative tables directly.

Facts checked on 2026-12-10 (docs may change, so recheck before migrating):
- Supabase Auth supports native Sign in with Apple through ID-token sign-in, with an official Swift client. Neon's managed auth (Managed Better Auth) stores users in the `neon_auth` schema, is billed by monthly active users, and its docs I could read describe email/password and OAuth with Next.js and React examples; I found no native-iOS guidance or Apple/magic-link detail there, so iOS fit is unverified.
- Neon has database branching, which suits per-PR and staging databases well. Supabase has branching too, but it is tied to its own project model.
- Both provide Postgres. Neon's object storage and functions exist but are newer.

## Options
**A. Move to Supabase (database + Auth + Storage).** One vendor for all three needs, mature native Apple sign-in, and it is what the brief asks for. Costs: a one-time data move; new connection handling (pooler) from Vercel functions; Supabase Auth's `auth` schema lives in the same database, so account deletion and user records must be modeled around `auth.users`; Row Level Security is available but the app should still use a server-side role, as the brief says, and never expose the service-role key. The free tier pauses idle projects, so staging and production should be on a paid plan before real users.

**B. Stay on Neon, add a separate auth provider** (Managed Better Auth, Clerk, or Better Auth self-run). Keeps the database where it is and branching stays excellent. Costs: auth and storage become two more vendors or a less-proven native iOS path; more integration for a solo developer.

**C. Stay on Neon and keep custom auth.** Cheapest now, but it contradicts the brief's rule against custom authentication, and Sign in with Apple, token refresh and account recovery are exactly where hand-rolled auth goes wrong.

## Decision
**Option A, Supabase.** the deciding factor is a single managed identity provider with a documented native Apple flow, which the iOS app needs from phase 1. The migration cost is small today and grows with every user added, so decide before onboarding anyone beyond the pilot.

Guardrails:
- Drizzle remains the sole migration owner of `public`. Do not use Supabase's dashboard to alter tables.
- The web app and API connect with a server-side role over the pooler; clients never get table access. RLS is enabled on tables as defense in depth but is not the primary control.
- Our `player`/`user` tables reference `auth.users(id)` by UUID only; no business data in the `auth` schema.
- Use two projects (staging, production). Test restore from backup before launch.
- Keep a thin `AuthProvider` seam (verify token → actor) so a provider swap stays a one-module change. Do not add other provider abstractions.

## What would change my mind
If iOS native sign-in turns out to be well supported by Neon's managed auth when tested, or branch-per-PR databases become the dominant workflow need, option B becomes reasonable. A one-day spike on each provider's Apple sign-in from a SwiftUI app would settle it.

## Migration cost (option A)
About 1–2 days: create projects, `pg_dump`/restore from Neon, switch env vars in Vercel, rerun migrations check, verify the pilot flow, keep Neon read-only for two weeks, then delete. Auth swap is the larger piece (Phase 1, step 3): replace `requestLogin`/`consumeLoginToken`/`session` with provider tokens, map existing `person.email` to auth users, and keep one-tap links unchanged.

## Consequences
Positive: one managed identity system for web and iOS, storage included. Negative: vendor dependency for auth data; free-tier pausing; a second database vendor change within weeks of the first deploy.
