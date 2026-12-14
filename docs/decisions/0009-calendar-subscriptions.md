# 0009. Read-only calendar subscriptions

Status: Proposed

## Context
Captains and players want calendar changes to follow the schedule without importing another file. Calendar providers fetch URLs without a browser session. Under [ADR 0006](0006-player-access-links.md), an RSVP credential must never grant additional permissions.

## Options
A file import goes stale. CalDAV adds accounts and a write protocol we do not need. A hosted iCalendar snapshot lets calendar clients refresh on their own schedule.

## Decision
Serve private, read-only iCalendar feeds. A signed-in active captain can manage their own team, matches, other events or combined captain feed. For the combined feed the server derives the current teams on every read.

New team availability invitations carry two independent random secrets in one path segment, separated by a dot. The first still authorizes only the original response. The second lets the holder manage their own team and personal calendars, only alongside the matching first secret. Store a separate digest of the pair on the invitation. The whole invitation is private. Old invitations, lineup confirmations and broadcasts carry no calendar permission. Validate expiry, revocation and active membership before management. A GET never creates a feed.

Only an explicit POST creates a separate random feed credential, shown once and stored as a hash. One per person, scope and team (or all captain teams). It lasts one year independently of invitation expiry, so the calendar continues to work after the match. A fresh invitation can revoke it. Check active membership and any required role on every refresh. Never put an invitation, roster, contact details or private notes in the feed.

## Consequences
Treat both invitation and subscription URLs as secrets, including in access logs. The simulated Outbox preserves invitations for testing. Provider delivery logs redact the paired credentials. The calendar provider receives a copy of the schedule. Revoking a feed stops future reads but cannot erase past downloads. A leaked invitation can create a new feed until it expires or is revoked. Clients choose when to poll, so keep sending urgent changes directly.
