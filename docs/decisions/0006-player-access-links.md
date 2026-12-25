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

## Notes
- 2026-12-22: Availability answers from the page go to `POST /api/answer`, which runs the same scope checks. It is a route, not a Server Action, because players leave the page open across deploys and action IDs change with each one. Keep its request and reply shapes working for pages already open.
- 2026-12-22: A player can add their page to a Home Screen. The installed app starts at their link, so the link is kept on that device as a bookmark would be, and it stops working when the link expires. Only an installed app remembers the last player page it showed; a browser tab does not.
- 2026-12-22: The page shows the player's own published place for the events it lists (their line, and whether they gave it up), and nothing about anyone else's. A No that would give up a place comes back as a refusal naming the line until the player agrees, and nothing changes meanwhile. Pages opened before this show the refusal as an ordinary error.
- 2026-12-23: The link that stops email is a separate credential, not one of these tokens. See [ADR 0012](0012-player-outreach.md).
- 2026-12-25: Pages opened with a link (`src/app/(links)`) never use a captain's refresh token. It works once, and a browser that presents an old copy ends that captain's session everywhere. Supabase calls that possible abuse, and that protection stays on. Old copies do exist: Safari on a Mac [starts a web app with a copy of its cookies](https://webkit.org/blog/14205/news-from-wwdc23-webkit-features-in-safari-17-beta/), and iPhones may do the same. On these pages a session that hasn't expired still gives the theme and account menu, and an expired one counts as signed out. Only the proxy refreshes, on the pages it lists. Links from these pages to a captain's page aren't prefetched, because that request would refresh too. A captain's page opened from an old copy still ends the session.
