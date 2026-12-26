# Architecture decision records

One file per consequential decision, numbered, never deleted (superseded ones are marked). Format: Context, Options, Decision, Consequences. Statuses: **Accepted** (decided), **Proposed** (recommendation awaiting Mark's decision), **Superseded**.

| # | Decision | Status |
| --- | --- | --- |
| [0001](0001-modular-monolith-baseline.md) | API-first modular monolith as the baseline | Accepted |
| [0002](0002-database-auth-storage-platform.md) | Database, auth and storage platform: move to Supabase | Accepted |
| [0003](0003-background-jobs.md) | Durable background jobs on Postgres | Accepted |
| [0004](0004-api-hono-openapi-in-nextjs.md) | Public API: Hono + OpenAPI inside Next.js | Accepted |
| [0005](0005-configurable-competition-formats.md) | Configurable competition formats | Accepted |
| [0006](0006-player-access-links.md) | Players without accounts: link and SMS access | Accepted |
| [0007](0007-python-service-timing.md) | Defer the Python intelligence service | Accepted |
| [0008](0008-monorepo-and-pnpm.md) | Monorepo with pnpm, timing of the move | Accepted |
| [0009](0009-calendar-subscriptions.md) | Private read-only calendar subscriptions | Proposed |
| [0010](0010-pilot-access.md) | Access during the invite-only pilot | Accepted |
| [0011](0011-captain-passkeys.md) | Optional passkeys for captain sign-in | Proposed |
| [0012](0012-player-outreach.md) | Player outreach: approval, replies and email opt-out | Proposed |
| [0013](0013-batched-team-email.md) | Team email in one request | Proposed |
| [0014](0014-captain-alert-batching.md) | One alert per captain, sent when the database says it's due | Accepted |
| [0015](0015-safari-desktop.md) | Run Safari on a dedicated desktop | Accepted |
| [0016](0016-mac-housekeeping.md) | Per-user housekeeping for test and benchmark artifacts | Accepted |
