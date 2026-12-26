# Architecture

Last reviewed: 2026-12-10. This doc has four parts: the target, what exists today, the gaps between them, and the order in which to close them. Decisions with real trade-offs live in [decisions/](decisions/).

## 1. Target architecture

An API-first **modular monolith** with two clients and one specialized computational service, in one Git monorepo, on one primary Postgres database.

```
             ┌────────────────────┐      ┌───────────────────────┐
 Browser ───▶│  apps/web (Next.js)│◀────▶│ apps/ios (SwiftUI)    │
 (PWA)       │  UI + /api/v1      │ REST │ generated client      │
             │  Hono + OpenAPI    │      └───────────────────────┘
             │  packages/domain   │
             │  packages/database │──── Postgres (authoritative)
             └─────────┬──────────┘          ▲
                 jobs  │ bounded sync calls  │ own schema only
                       ▼                     │
             ┌────────────────────────────┐  │
             │ services/intelligence (Py) │──┘
             │ ingestion, scouting, stats,│
             │ optimization, AI analysis  │
             └────────────────────────────┘
```

### Components

**Web app and core backend (`apps/web`)**. Next.js App Router, React, strict TypeScript, Tailwind, shadcn/ui, Zod. TanStack Query and TanStack Table only where client-side server state or dense desktop tables need them. PWA with Web Push. The same deployment hosts the public API: Hono mounted in a catch-all Route Handler at `/api/v1`, with OpenAPI generated from Zod schemas ([ADR 0004](decisions/0004-api-hono-openapi-in-nextjs.md)). Hono is kept framework-agnostic so the API can be extracted into its own service later if operations ever require it.

**Domain (`packages/domain`)**. The authoritative business rules: teams, memberships, permissions, scheduling, RSVPs, lineups, results, notification preferences. Pure TypeScript modules organized by feature, each exporting application services that take an authenticated actor and validated input. Server Actions, Server Components, `/api/v1` handlers and jobs all call these services. Nothing else writes authoritative tables.

**Database (`packages/database`)**. Drizzle schema, migrations, and the connection factory. Drizzle owns the `public` schema.

**API contract (`packages/api`, `contracts/`)**. The generated OpenAPI document is committed in `contracts/openapi.json`. CI fails if the committed spec differs from the generated one or introduces a breaking change against the last release. TypeScript clients use openapi-typescript + openapi-fetch; iOS uses Apple's Swift OpenAPI Generator. Generated code is never hand-edited.

**Native iOS (`apps/ios`)**. Swift 6, SwiftUI, Observation, NavigationStack, structured concurrency, URLSession via the generated client, Keychain, AuthenticationServices (Sign in with Apple), APNs. SwiftData only where offline reads earn it. Widgets, App Intents, EventKit and Live Activities where they help players (RSVP from a notification, next match on the lock screen). Minimum iOS version is chosen when iOS work starts, from current adoption data; the working assumption is iOS 18. Android is served by the PWA only.

**Intelligence service (`services/intelligence`)**. Python with uv, Ruff, Pyright, Pytest, Hypothesis; FastAPI only when an HTTP interface is needed. Owns external data acquisition, normalization, identity resolution, scouting, statistics, lineup optimization and specialized AI analysis. Prefers stateless functions with explicit Pydantic inputs and outputs. If it needs persistence, it gets its own Postgres schema (`intelligence`) with its own migrations (Alembic) and a role that cannot write `public`. Deferred until features need it ([ADR 0007](decisions/0007-python-service-timing.md)).

### Cross-cutting rules

- **One rule, one place.** Business rules live in domain services. Entry points parse input, resolve the actor, call a service, and shape the response.
- **Authorization in the domain.** Every service call resolves the resource's team from the database and checks the actor's role in that team. Client-supplied IDs and roles are never trusted.
- **Data integrity in the database.** Foreign keys, unique and check constraints, transactions for multi-row changes, optimistic concurrency (row `version`) where stale clients can overwrite each other, idempotency keys for client retries.
- **Time.** Instants are `timestamptz`. Scheduled events also store the IANA zone of where they happen, so "7 PM at the club" survives DST and travel.
- **Background work is durable** ([ADR 0003](decisions/0003-background-jobs.md)): a Postgres job table written in the same transaction as the change that causes it, drained by a scheduled dispatcher. No in-memory timers or after-response work for anything that matters.
- **Core keeps working** when the Python service, AI providers or external tennis data sources are down. Those features degrade; scheduling, RSVPs and lineups do not.
- **Untrusted inputs:** scraped pages, imported files, uploads, inbound SMS and LLM output are all validated before use.

### API conventions (`/api/v1`)

- Resource-oriented REST, JSON, camelCase. Additive changes only within `v1`; breaking changes need `v2` and a deprecation window long enough for old iOS builds.
- Errors use one shape (RFC 9457 problem details: `type`, `title`, `status`, `detail`, plus `errors[]` for field validation).
- Cursor pagination (`?cursor=&limit=`), stable ordering.
- `Idempotency-Key` header on POSTs that create or send things; keys stored per actor for 24 hours.
- Updates to contended resources (lineups, matches) carry the `version` they were based on; a mismatch returns 409.
- Auth: bearer access token from the identity provider for iOS; the web app's cookie session for browser calls. Both resolve to the same `user` and go through the same authorization.

### Communications

Push (APNs, Web Push) first for routine activity, email for invitations and summaries, SMS for opted-in reminders and players without reliable push. One notification service decides channel per person and records each delivery; providers (Twilio, Resend, APNs, Web Push) sit behind small interfaces so tests and development never send real messages. Consent, opt-outs (STOP) and quiet hours are enforced in that service, not by providers.

**Tension worth stating:** for the TeamReach replacement, SMS Y/N replies are a core loop for players who will not install anything, not an edge case. Expect SMS to stay a primary channel for that segment, and budget for it (A2P 10DLC registration, per-message cost).

### Environments and hosting

| Concern | Choice |
| --- | --- |
| Web + API | Vercel. Hobby is for non-commercial use, so move to Pro before charging anyone. |
| Postgres, auth, storage | Supabase ([ADR 0002](decisions/0002-database-auth-storage-platform.md)). The demo uses Supabase for the database and captain sign-in. Previews still use Neon. |
| Scheduled work | Vercel Schedules ticking a dispatcher ([ADR 0003](decisions/0003-background-jobs.md)). |
| Python service | Railway or Render when it exists, in Docker. |
| CI | GitHub Actions: type check, lint, unit + Postgres integration tests, OpenAPI diff, Playwright smoke. Xcode Cloud or GitHub macOS runners for iOS. |
| Errors | Sentry (web, iOS, Python). |
| Environments | `development` (local PGlite or a dev database), `staging` (Vercel preview + its own database), `production`. Messaging providers only configured in production. |

## 2. Current state (December 2026)

One Next.js 16 app at the repo root. This repository is the source for the hosted demo. Vercel deploys `main` to its Production environment for feedback from invited testers.

| Area | Today |
| --- | --- |
| Packages | npm, single package, no workspaces |
| Database | Supabase Postgres in production via the transaction pooler and `pg`, which checks the server's certificate (`src/db/postgres.ts`); previews on a Neon branch; PGlite locally and in tests, apart from `test/postgres.test.ts`, which runs `pg` against a real server. Drizzle schema and migrations; `vercel-build` runs migrations |
| Auth | Supabase Auth magic links for demo-site captains, with the legacy email flow for local development and previews. Only `src/proxy.ts` refreshes a session, on the pages that need a sign-in; pages opened with a link are in `src/app/(links)` and never do ([ADR 0006](decisions/0006-player-access-links.md)). Players have no accounts; they answer through hashed one-tap tokens or SMS from a known phone |
| Calendars | A read-only iCalendar snapshot at `/api/calendar/[file]` for each subscription. Clients poll on their own schedules. See [ADR 0009](decisions/0009-calendar-subscriptions.md). |
| Entry points | Server Actions (`src/app/actions.ts`), Route Handlers for cron and Twilio inbound. No public API |
| Team tabs | Each tab's page is `"use cache: private"` and prefetched by the nav: kept in the captain's browser for up to a minute, never on the server, and checked against the server on every visit. Settings isn't cached, because it's a form of saved values. See `src/lib/tab-cache.ts` |
| Loading a page | Queries find rows through the team instead of through ids loaded first, so a page sends them all at once. Who is signed in and the teams they captain come in one query (`getSignedIn` in `src/lib/auth.ts`), and the events, lineups and results in three (`src/lib/season.ts`), from which records, eligibility and lineup checks are worked out. Each query has to filter by team itself; `test/team-data.test.ts` checks that |
| Two captains at once | Saving or deleting an event sends the version it was based on, and an older one is refused (`eventVersion` in `src/lib/schedule.ts`). That version is made from the event's editable fields. There's no `version` column, because the scheduler also writes to `match` and shouldn't conflict with someone's edit. Messages send the draft's `updatedAt` the same way. Lineups have a revision of their own |
| Domain logic | `src/lib/`: availability asks/reminders/SMS parsing, lineup validation/suggestion/publish, USTA NCT rules |
| Formats | One hardcoded format, `usta-18-2s3d` (S1, S2, D1, D2, D3) |
| Jobs | One Vercel Schedule every 15 minutes (`vercel.json`) invoking a private function (`@vercel/schedules`) that runs asks, reminders, captain alerts, due broadcasts and due schedule updates inline. Automated sends wait for a 9:00–20:00 window in each team's time zone. Lineup changes for captains (`spot_alert`), scheduled broadcasts and batched schedule edits (`schedule_notice`) go out when they're due, at any hour: in production a `pg_cron` job calls `POST /api/dispatch` every minute that one is ([setup](dispatch.md), [ADR 0014](decisions/0014-captain-alert-batching.md)), with the schedule as the backup. No job table yet ([ADR 0003](decisions/0003-background-jobs.md)) |
| Messaging | Twilio and Resend behind env vars, otherwise an Outbox page. Every send is logged in `delivery`. A team's emails go out in one request ([ADR 0013](decisions/0013-batched-team-email.md)). Every team email shares one layout, as HTML with a plain-text version (`src/lib/messaging/email.ts`). Team broadcasts (announcements, newsletters, surveys, RSVP pushes) in `broadcast` / `broadcast_recipient`, claimed per recipient so retries don't double-send |
| Tests | Vitest covers parsers, rules and the full ask/reply/remind/publish flow on PGlite. `test/runtime/` checks tab switches, animations and concurrent edits in Firefox, Safari and Chrome through WebDriver BiDi, `safaridriver` and DevTools. A local proxy can hold back requests. The required `Verify app` check covers lint, type checking, tests and production builds with Firefox and Chrome in parallel, with the tests and each browser split over two runners. Its type check is the only one before a deploy: `next build` skips its own in CI and on Vercel. A merge isn't checked again on `main`, because the ruleset only takes up-to-date branches: a push there builds once to warm the caches. Local browser suites share a per-user lock on macOS. [Safari handoff](../CONTRIBUTING.md#safari-on-a-dedicated-desktop) uses a dedicated desktop. Safari runs in a separate advisory workflow on pull requests and once a day on `main` so macOS runner availability can't block merges. |
| Clients | Web only. Manifest exists; no service worker or Web Push |

What is already in good shape and should be kept: append-only availability history, hashed tokens, link-prefetch-safe one-tap answers, Twilio signature verification, reminders computed from the current match time (so reschedules re-evaluate automatically), and an end-to-end flow test on real Postgres semantics.

## 3. Gap analysis

Ordered by risk, not effort. "Must fix before…" marks the latest safe point.

### Security and integrity (fix first)

1. **Cross-team writes (IDOR).** *Fixed in the redesign PR: every mutation now loads the match or person and checks it belongs to the caller's team (`src/lib/guards.ts`), with cross-team tests.* `saveLineupAction` checks that the caller captains the `teamId` in the form, but never checks that `matchId` belongs to that team. `captainSetAnswerAction` does the same with `matchId` and `personId`. A captain of one team can change another team's lineup or a player's answers. Today only `TRUSTED_LOGIN_EMAILS` can sign in, which contains the risk. **Must fix before anyone else can sign in.**
2. **Pilot access.** Vercel production blocks Outbox tools. Team pages and actions use the same active membership check as exports. See [ADR 0010](decisions/0010-pilot-access.md) and the [release checklist](go-live.md) for rollout status.
   *Also fixed (demo PR): team pages relied on the team layout's captain check, but with Partial Prerendering the layout and page render in parallel, so a signed-out visitor who knew a team's id still received the page's data in the streamed response. Every team page now calls `captainOrRedirect` itself.*
3. **Partial transaction coverage.** Roster imports and member edits use transactions. Lineup publication and response recording still span multiple writes. `recordResponse` reads then writes, so concurrent replies can record the wrong `previous`. Lineup `version` is read-then-increment.
4. **Sends are not idempotent.** Messages go out inline inside requests and the cron loop; a retry or timeout mid-loop can double-send or skip. There is no delivery idempotency key. *Partly fixed: asks, reminders, Remind now, captain alerts, lineup notices and broadcasts now claim a row before sending, so overlapping runs and double-submits send once. A crash between claim and send still skips those messages, now for the whole group being sent to ([ADR 0013](decisions/0013-batched-team-email.md)), until the job table exists. Captains' messages about lineup spots are recorded with the change itself, so a crash before the claim can't lose them ([ADR 0014](decisions/0014-captain-alert-batching.md)).*
5. **Floats for ratings.** `person.ntrp` and `team.level` are `real`. Eligibility code rounds to compensate. Use integer tenths (30 = 3.0) or `numeric(2,1)`.
6. **Few database-level invariants.** No check constraints (e.g., doubles positions 1–2, one slot per person per lineup), phone and email are not unique, settings live in untyped `jsonb`.

### Model (blocks multi-league growth)

7. **USTA-specific schema.** `team.gender` (men/women only), `team.level`, `membership.ustaExpires`, `membership.onTennisLink`, `LINES` constant, and league/flight as free text on `team`. Needs organizations, leagues, seasons, divisions, configurable formats and rule sets ([ADR 0005](decisions/0005-configurable-competition-formats.md), [domain-model.md](domain-model.md)).
8. **Matches only.** *Partly addressed: `match.kind` now covers match, practice, clinic and social events, with price, capacity and end time. Still one table; a general `event` model comes with the season/division work.*
9. **No results.** *Partly addressed: `line_result` stores per-line outcomes and scores (requires a published lineup) and feeds season stats. Corrections overwrite; revisions and audit come in Phase 5.*
10. **Lineup history is a counter.** Republishing overwrites slots; previous published versions are lost. Needs immutable published revisions.
11. **No audit log** for administrative actions (role changes, roster edits, result corrections).
12. **Identity mixed with roster entries.** `person` is both the login identity and a captain-entered roster row. Needs `user` (an account) separate from `player` profile and from external identities ([ADR 0006](decisions/0006-player-access-links.md)).

### Platform

13. **Custom auth.** *Partly fixed: production captains sign in with Supabase Auth magic links, mapped to `person` by `person.auth_user_id`. The hand-built flow remains for local, tests and previews; Sign in with Apple waits for iOS.* Email magic links and sessions are hand-built. The target is managed auth with native iOS flows (Sign in with Apple) and token verification on the server ([ADR 0002](decisions/0002-database-auth-storage-platform.md)).
14. **No public API or contract.** Everything is Server Actions. iOS needs `/api/v1` + OpenAPI ([ADR 0004](decisions/0004-api-hono-openapi-in-nextjs.md)).
15. **No monorepo, npm not pnpm** ([ADR 0008](decisions/0008-monorepo-and-pnpm.md)).
16. **Once-a-day scheduler.** Reminders can be up to 24 hours late, and all teams are processed in one invocation, which will hit function time limits as teams grow ([ADR 0003](decisions/0003-background-jobs.md)).
17. **Staging and monitoring.** CI and isolated preview builds are in place. A dedicated staging environment and error monitoring remain open.
18. **Hobby plan.** Fine for the pilot, not allowed for a commercial product.
19. **No iOS app, no Python service, no PWA service worker or Web Push.**

## 4. Migration plan

Vertical slices, following the brief's sequencing. Each phase ends deployable, with tests. Phase 0 is new: it closes the safety gaps before anything is built on top.

### Phase 0: Make the pilot safe (days)
- Fix the cross-team checks (gap 1) with a shared `loadMatchForCaptain(actor, matchId)` style guard, and add cross-team tests.
- Lock down Outbox tools (gap 2).
- Wrap publish, import and response recording in transactions; atomic version bump (gap 3).
- Completed GitHub Actions checks for lint, TypeScript, Vitest and the production build.

### Phase 1: Foundation (repo, infrastructure, auth, API)
1. Move to Supabase ([ADR 0002](decisions/0002-database-auth-storage-platform.md)): create staging and production projects, `pg_dump`/restore the Neon data (tiny today), switch `DATABASE_URL`, verify, then retire Neon.
2. Convert to a pnpm workspace and move the app to `apps/web`, with `packages/database` and `packages/domain` extracted from `src/db` and `src/lib` ([ADR 0008](decisions/0008-monorepo-and-pnpm.md)). Update the Vercel root directory in the same change.
3. Replace custom captain sign-in with managed auth (email OTP/magic link + Sign in with Apple). Map existing `person` rows to auth users by verified email.
4. Mount Hono at `/api/v1` with `@hono/zod-openapi`; first endpoints: `GET /me`, `GET /teams`, `GET /teams/{id}/events`. Commit `contracts/openapi.json`, add the spec diff to CI.
5. Job table + dispatcher on Vercel Schedules ([ADR 0003](decisions/0003-background-jobs.md)); move asks, reminders and alerts onto it. The 15-minute schedule already replaced the daily cron.
6. Sentry, staging environment, Vercel Pro before any paid customer.
7. Start `apps/ios`: sign-in, team list, upcoming events, against the generated client. Proves the API is client-independent from the start.

### Phase 2: Teams, memberships, invitations, permissions
Organizations, leagues, seasons, divisions, team-season rosters, invitations, role management, audit log. Ratings as integers. Formats as data (ADR 0005), with the current NCT format as the first seeded definition.

### Phase 3: Scheduling, events, availability, RSVPs
Generic events (match, practice, clinic, social) with local time zone. Availability and RSVP on events with history, optimistic concurrency, and idempotent submissions. Reschedule and cancel invalidate pending jobs. Calendar subscriptions are available for current team events. Web Push and APNs with interactive RSVP notifications.

### Phase 4: Lineups, publication, notifications
Lineup drafts and immutable published revisions, eligibility from format rule sets, confirmation tracking, change notifications through the notification service with dedupe across channels. Sub requests from the same team.

### Phase 5: Scores and statistics
Line scores with validation per format (sets, tiebreaks, retirements, defaults), corrections as revisions, player and team history.

### Phase 6: External data and scouting
Licensing and terms review first (start this research in Phase 1; it may change what scouting can be). Then the intelligence service, raw → normalized → identity-matched records with provenance and confidence, manual correction UI.

### Phase 7: Lineup optimization
Hard constraints from the domain's eligibility rules, soft objectives scored transparently. The TypeScript domain re-validates every candidate before a captain can adopt it.

### Phase 8: AI-assisted analysis
Explanations, scouting summaries, message drafts, using validated and team-scoped inputs with structured outputs. Human approval for anything consequential.

### Phase 9: Advanced iOS and refinement
Widgets, App Intents, Live Activities, deeper offline support where a sync strategy exists.

## Open questions

- Final product name and domain. Blocks SMS registration (A2P 10DLC) and App Store listing.
- External data licensing (USTA TennisLink, TennisRecord, UTR). Affects whether scouting is automated, partner-based or manual import.
- Pricing model, which decides whether billing enters Phase 2 or later.
