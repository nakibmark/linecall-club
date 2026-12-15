# 0011. Optional passkeys for captain sign-in

Status: **Proposed** (2026-12-14). Production activation is pending.

## Context

Returning captains have to switch to email each time they sign in. We already use
Supabase Auth for accounts (ADR 0002). Player links and demo sessions have no
authority to manage account credentials (ADR 0006).

## Options

Keeping email alone leaves the inbox step in place. A separate WebAuthn service
would add credential storage and a second authentication system. Supabase can
manage discoverable passkeys for existing users and issue the same session as
email sign-in. Its [passkey API](https://supabase.com/docs/guides/auth/passkeys)
is still marked experimental.

## Decision

Propose Supabase passkeys as an optional first factor. Keep email for initial
access and recovery. Use the signed-in user's Supabase client for enrollment,
listing and removal. Supabase checks credential ownership and verifies WebAuthn
challenges. No admin key, new public tables or team permissions are involved.
The existing [pilot access rules](0010-pilot-access.md) check the verified
session and the invite list even for linked accounts. Removing an address therefore also ends app access on the next request.

## Consequences

For the hosted app, use a stable relying party ID of `linecall.club` and allow only
`https://linecall.club` in production. Changing that ID requires re-enrollment.
Keep the UI off until the matching origin is configured. Turning off the UI
alone leaves the provider API available. Disable passkeys in Supabase to stop
passkey authentication. Email recovery means the security of the inbox still
matters.
