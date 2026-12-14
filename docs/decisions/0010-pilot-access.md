# 0010. Access during the invite-only pilot

Status: Accepted (2026-12-14)

## Context
An invitation grants access to the app. Team membership controls captain actions. A player profile can belong to multiple teams and can also represent a sign-in identity. The Outbox contains development tools that can act on behalf of players.

## Options
Rely on operator configuration alone, enforce the pilot restrictions in the app, or introduce separate accounts and team contact records now.

## Decision
Enforce the existing pilot boundaries in the app without a schema change.

- Disable the Outbox in Vercel production even if a test flag is present. Keep development and test tools available.
- Check the invitation on every real session and when redeeming a link. Use the verified Auth email for Supabase. Demo sessions stay separate.
- Use active captain or co-captain membership for each team page and action. A roster import must never reactivate an inactive captain. Prevent demoting or deactivating the last active captain.
- Make contact fields read-only for shared or account-linked profiles. Check again during writes. An import must not fill in missing details on someone else's profile. Require matching contact details before attaching an existing profile from outside the team.

## Consequences
Removing an invitation blocks app access on the next request. It does not revoke the identity provider session. Captains can continue to edit team-specific fields. Corrections to protected contacts need a verified support process until account and roster identities are separated. Existing player links keep their own scope under [ADR 0006](0006-player-access-links.md).
