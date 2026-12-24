# 0012. Player outreach: approval, replies and email opt-out

Status: Proposed (2026-12-23). Mark asked for all three behaviors. The credential and storage choices below are for review.

## Context
The scheduler emailed every reachable player as soon as a team had a roster and an event inside the ask window, before its captain had agreed to anything. Replies went to an address nobody reads, and players could stop texts but not email. Players have no accounts, so stopping email needs a link that works without signing in, and ADR 0006 limits answer links to RSVPs and lineup confirmation.

## Options
- **Opt-out link:** reuse the answer link, sign links with a new server secret, or give each email its own token.
- **Opt-out scope:** per team, per person or per address.

## Decision
- **Approval.** Automatic requests and reminders are off for a team until a captain turns them on (`team.auto_asks_since`), from a review of exactly who gets the first ones. If that list has changed, nothing is sent and they stay off. Captain alerts, and messages a captain sends or schedules, don't depend on this.
- **Replies.** `Reply-To` is the team's active captains, or its co-captains when no captain has an address. This shows captains' addresses to their players, and the footer names who gets the reply.
- **Opt-out link.** Every team email has its own 128-bit token, stored as a hash on its `delivery` row. It can only stop or restart email to the address that email went to. It isn't an answer link and answer links can't use it. It doesn't expire, because people unsubscribe from old email.
- **Opening it changes nothing**, since mail scanners open links. The page posts to `/api/unsubscribe/[token]`, the same address mail apps use for one-click unsubscribe (RFC 8058).
- **Opt-out scope.** It covers the address on every team and everyone sharing it, as STOP does for a phone number. `person.opted_out_email` holds the address, so correcting or replacing it makes email work again, and giving the old address to any profile doesn't.
- **Captains see it.** With texting off, an opted-out player can't be reached at all, so the Roster lists them at the top with Call and Text buttons, and Overview points there.

## Consequences
Captains can't restart email for a player who stopped it. The player does that from the link in any earlier email. Sign-in email isn't affected. Anyone holding a forwarded email can stop or restart email to that address, and nothing else.
