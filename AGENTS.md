# AGENTS.md

Instructions for coding agents (and humans) working in this repository. Read this first, then the doc that matches your task:

- [docs/architecture.md](docs/architecture.md): target architecture, current state, gaps, migration plan.
- [docs/domain-model.md](docs/domain-model.md): domain terms, entities, invariants.
- [docs/decisions/](docs/decisions/): architecture decision records (ADRs). Check them before changing anything they cover.
- [docs/design.md](docs/design.md): the visual language ("Quiet"). Read it before changing UI.
- [The shirt you keep](docs/brand/README.md): the creative brief for Line Call Club. Read it before work on identity, customer-facing copy, illustration, or product design. Look at the linked studies, too. The brief explains how to carry the club's character into Quiet.

## What this is

An open-source tennis team management platform named **Line Call Club** (https://linecall.club), built by one engineer with heavy LLM assistance. Players are mostly on phones and want to answer "can you play?" with minimal friction. Captains are power users who schedule, build lineups and scout, often on desktop.

Priorities, in order: correctness, security and data integrity; user experience; simplicity and maintainability; developer productivity; extensibility; performance. Be ambitious about product quality and conservative about architectural complexity. Every dependency, service and abstraction must earn its place.

## Current state (read before assuming the target exists)

The repo is a single Next.js app at the root, using **npm**, **Postgres on Supabase** (production; previews use a Neon branch until the move finishes), **Drizzle**, and captain sign-in through **Supabase Auth** magic links in production (`src/lib/auth.ts`; the old custom email-link flow still runs where Supabase env vars are absent: local, tests, previews). There is no monorepo, no Hono, no OpenAPI contract, no iOS app and no Python service yet. The target layout and stack are in [docs/architecture.md](docs/architecture.md). Do not restructure toward the target unless the task asks for that step of the migration plan.

| Area | Where |
| --- | --- |
| Schema and migrations | `src/db/schema.ts`, `drizzle/` (Drizzle owns every table) |
| Domain logic | `src/lib/` (availability, lineups, USTA rules, parsers, messaging) |
| Server actions | `src/app/actions.ts` |
| Route handlers | `src/app/api/` (cron, Twilio inbound) |
| Tests | `test/` (Vitest, in-memory PGlite; get a migrated database from `createTestDb()` in `test/db.ts`) |

## Supabase tooling

- `.claude/skills/supabase` and `.claude/skills/supabase-postgres-best-practices` are Supabase's agent skills (pinned in `skills-lock.json`; update with `npx skills update`). Follow them for Supabase Auth, security and Postgres practice, **except** their schema-change workflow: here Drizzle owns `public`, so change `src/db/schema.ts` and run `npm run db:generate`. Never use `supabase migration`, `supabase db pull/push`, MCP `apply_migration`, or the dashboard to change tables, and don't add a `supabase/` folder (the Supabase GitHub integration would act on it).
- The app talks to Postgres only as the server role. `anon` and `authenticated` have no grants in `public`; keep it that way unless an ADR says otherwise.

## Commands

```bash
npm install
npm run dev        # embedded PGlite in .data/ when DATABASE_URL is unset
npm test           # Vitest
npm run test:runtime  # after `npm run build`: opens every page on the production and dev servers, fails on anything they log, and switches tabs and watches things move in Firefox (which it needs installed)
npm run test:safari   # dedicated desktop only, see CONTRIBUTING.md
npm run test:chrome   # and in Chrome
npm run lint
npx tsc --noEmit   # type check
npm run db:generate  # after editing src/db/schema.ts; commit the generated SQL
```

Only report that a build, type check or test passed if you ran it and it passed. Say which commands you ran.

## Rules

**Boundaries**
- Business rules live in domain modules (today `src/lib/`, later `packages/domain`). Server Actions, Route Handlers, Server Components, the future `/api/v1` and cron jobs call the same functions. Never duplicate a rule in an entry point.
- Server components call domain services directly; never `fetch` your own API from the server.
- The Python service (when it exists) computes; it never authenticates users, publishes lineups or writes authoritative tables. TypeScript validates its output before storing it.

**Authorization**
- Authentication says who; authorization says what. Check both on every entry point.
- Never trust `teamId`, `matchId`, `personId` or a role from the client. Load the resource, derive its team from the database, then check the caller's membership and role for that team. A check against a client-supplied `teamId` is not enough if the other IDs are not proven to belong to it.
- One-tap player links are capability tokens scoped to a person and team (and match for lineups). Treat them with the same rules: verify every ID against the token's scope.
- Only the proxy refreshes a Supabase session on the server, and only on pages that need a sign-in. Pages opened with a link go in `src/app/(links)`, which never refreshes one ([ADR 0006](docs/decisions/0006-player-access-links.md)). Creating a Supabase client that can see the session cookies is enough to refresh an expired one, so find out who is signed in with `getSignedIn`.
- Add a cross-team test for every new mutation.

**Data**
- Postgres is the source of truth. Enforce invariants with foreign keys, unique and check constraints, not only in code.
- Multi-step writes that must succeed together go in one transaction. Assume concurrent requests, duplicate submissions and stale clients.
- `timestamptz` for instants; store the IANA time zone alongside anything scheduled in local time. Test DST transitions.
- No floats for ratings, money or anything that needs exact values: use integers (tenths, cents) or `numeric`.
- Every schema change is a committed migration. One migration owner per schema: Drizzle owns `public`.
- Do not hardcode one league's format or rules into the data model. Format-specific rules go in format definitions (see ADR 0005).

**Side effects**
- Never send SMS, email or push from development or test environments to real people. Providers are off unless their env vars are set; the Outbox captures everything.
- Outbound messages and scheduled work must be idempotent and safe under at-least-once execution (see ADR 0003).
- Never let LLM output change scores, lineups, permissions or send messages without human approval.

**Browsers**
- Firefox comes first: build and look at UI in it, then check Safari (what every iPhone uses), then Chrome. Something that only works or is only smooth in Chrome isn't done. Run the browser checks in all three for changes to navigation, forms or anything that moves.
- Safari takes over the desktop. Never run it on the MacBook unless the user explicitly requests that machine. For navigation, forms or motion, automatically delegate Safari checks through T3 to the linked Mac mini following [the handoff instructions](CONTRIBUTING.md#safari-on-a-dedicated-desktop). Include uncommitted changes and verify the tree. On the mini run there directly, never delegate back. If unavailable, report the gap and use hosted Safari CI. Do not fall back to the laptop. Skip Safari for unrelated changes unless requested.
- Move things only with `transform`, `translate`, `rotate`, `scale` and `opacity`, as CSS or `element.animate()`: those keep going in every browser while the page is busy. Not with `requestAnimationFrame`, custom properties or `linear()` easing, which Safari runs on the page's own thread. Put anything else that has to change at the same time, like `z-index`, in an animation of its own. `test/runtime/motion.runtime.ts` checks this.
- Large turned or blurred boxes are slow to draw in Firefox when something moves with them. Draw at an angle inside an unturned box instead (see `.court-side`).

**Code**
- TypeScript strict. No `any`, no unchecked `as` casts on external data: validate with Zod at the boundary.
- Prefer framework-native patterns and small, focused modules organized by feature. No generic repositories, no utility dumping grounds.
- Do not add Redis, queues, GraphQL, Kubernetes, vector databases or new services without a concrete requirement and an ADR.
- Do not upgrade dependencies unless asked. The installed versions are the source of truth.
- Consult current official docs for Next.js, Drizzle, Supabase, Twilio and Apple APIs; they change faster than training data.
- Tests come with the change. Never weaken or delete a test to make code pass. Use real Postgres (PGlite or a database) for anything involving constraints or transactions.

**Compute**
- On macOS, run throwaway benchmarks with `npm run housekeeping:experiment -- /absolute/path/to/command`. Its working directory and TMPDIR are disposable. Save results elsewhere before exit. Never use live data. Avoid copying dependency trees. Register test processes with the runtime keeper and clean up experiments on failure as well as success. Report leftovers. See [local housekeeping](docs/decisions/0016-mac-housekeeping.md).
- Several agents share this machine and a small pool of CI runners. While you work, run only the tests for what you changed: `npx vitest run test/roster-table.test.ts`, `npm run test:runtime -- roster-edits`. Run each full suite once, when the change is finished, and again only if the code changes after that.
- Run one heavy command (build, full suite, browser suite) at a time, and look for someone else's with `pgrep -fl vitest` first. Browser suites take about 40% longer when two sessions overlap.
- Push when the local checks pass, with review fixes together in one push. Every push starts eight Linux jobs and a Mac, and GitHub often has no Mac to give.
- Don't wait with `sleep`. Run the command in the background and carry on, or end your turn until it reports.
- Before you finish, stop the servers and browsers you started, by process id. Once a branch is merged, verify the worktree is idle, clean and contains no unique commits or valuable ignored files before removing it with `git worktree remove` (each is over 1 GB).

**Process**
- Routine, reversible choices: pick a sensible default and say what you picked.
- Architecture, security, irreversible or data-destroying choices: stop and ask, or write a proposed ADR.
- No unrelated refactoring. Keep diffs focused.
- Update `docs/` when you change architecture, domain terms or a decision.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
