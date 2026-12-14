# 0006. Players without accounts: link and SMS access

Status: Accepted (Mark approved, 2026-12-10)

## Context
Players answer through one-tap links and SMS replies with no account. That is the product's best feature for the TeamReach replacement, and it must survive the move to managed auth and the iOS app.

## Decision
- Keep capability tokens: random, hashed at rest, scoped to (player, team) or (player, match), expiring and revocable. The page never records an answer on GET; the browser submits it (protects against link prefetchers). Keep this behavior.
- Scope checks are mandatory: every ID in a request is verified against the token's scope (matches today's `playerAnswerAction` check).
- Tokens grant only RSVP and lineup confirmation. Nothing else, ever.
- When a player later creates an account, their `player` record links to the `user` by verified email or phone; existing history stays.
- Inbound SMS is matched by phone to the player and by recent question context; Twilio signatures are verified on every call.

## Consequences
Two authentication paths (account and capability) to test. Mitigated by routing both through the same domain services with an `Actor` type that carries its scope.
