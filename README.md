# Line Call Club

Captains can schedule tennis matches and practices, ask who can play, publish lineups and record scores. Players can answer from a one-tap link or by text without creating an account.

This is the active repository for [Line Call Club](https://linecall.club). The app includes sample data and supports USTA 18 & Over teams playing two singles and three doubles lines.

## Hosted demo

We’re sharing an early demo with friends for feedback. Each visitor who starts the [demo](docs/demo.md) gets a separate team with fictional players. Keep invitation links and demo codes out of public issues and pull requests.

Open pull requests against `main`. GitHub Actions runs lint, type checks, tests and a build. Merging to `main` triggers a Vercel deployment to the hosted demo. Vercel calls this environment **Production**. Its build runs database migrations, so review migration files before merging. Preview deployments use a separate database.

## Try a season locally

Use Node.js 24. Run `npm ci` on a new checkout, then **`npm run dev:local`**.
Open [127.0.0.1:3001](http://127.0.0.1:3001). Stop any other Next development server in this checkout first.
The local banner identifies the isolated app. The launcher overrides database, authentication and delivery settings from the shell and Next environment files. It binds only to loopback.

- **Start fresh as captain** creates a new Ace Angels season relative to today. Try match history, a partially confirmed lineup and **See it as a player**. Sign out to start another season. Each session has its own team and lasts up to a week.
- **Get local sign-in link** uses the prefilled `captain@example.com`. Follow **sign in** below the form and confirm. Riverbend Aces has a fixed winter 2027 schedule. Edits survive restarts. Use this account to test the normal captain workflow, including **Outbox**.

The first launch seeds `.data/local-season` once. For a clean database, stop the server, rename that directory to an unused backup name and start again. This also resets the 100-team demo limit. The ordinary `npm run dev` still uses your configured environment or `.data/pglite`. It does not use this isolated season.

### Before merging a change

1. Run `npm run lint`, `npx tsc --noEmit` and `npm test`. Check the PR build too.
2. Exercise the changed screen at phone and desktop widths. For roster changes, check a completed score in a player's history and check a player with no results.
3. For messaging or lineup changes, request availability on a future match, follow a player link in Outbox, answer and verify the captain sees the response. Publish a lineup and check the player view.
4. Record what you exercised and any gaps on the PR. Use an isolated Supabase test project for Supabase sign-in or passkeys. Local email links and simulated delivery cannot verify those integrations or real provider delivery.

## Documentation

| Doc | Read it for |
| --- | --- |
| [Subscribe to a calendar](docs/calendar.md) | Captain and player subscriptions for Apple Calendar, Google Calendar and Outlook |
| [AGENTS.md](AGENTS.md) | Rules for anyone (human or agent) changing the code |
| [Go-live checklist](docs/go-live.md) | Pilot readiness, verification and handoff between threads |
| [docs/architecture.md](docs/architecture.md) | Target architecture, what exists today, gaps, and the migration plan |
| [docs/domain-model.md](docs/domain-model.md) | Domain terms, entities and invariants |
| [docs/decisions/](docs/decisions/) | Architecture decision records |

## How it works

| Piece | Where |
| --- | --- |
| Data model (people, teams, memberships, matches, availability with history, lineups, tokens, delivery log) | `src/db/schema.ts` |
| Ask, reminders to non-responders only, captain alerts, inbound SMS | `src/lib/availability.ts` |
| One message to captains about lineup spots given up or taken back | `src/lib/spot-alerts.ts` ([how it's sent](docs/dispatch.md)) |
| USTA formats, NTRP eligibility (level or 0.5 below the team), bottom-up defaults | `src/lib/usta.ts` |
| Lineup checks, suggestions, score sheet text | `src/lib/lineup.ts`, `src/lib/lineup-service.ts` |
| Paste parsers for rosters, schedules and SMS replies | `src/lib/parse.ts` |
| One-tap answer page (no login) | `src/app/(links)/r/[token]`, `src/components/answer-deck.tsx`, `src/lib/answer-deck.ts` |
| Where the app opens: the last team used in this browser, or the list of teams right after signing in | `src/lib/last-team.ts`, `src/app/(site)/page.tsx`, `src/app/(site)/teams` |
| Twilio inbound webhook / scheduled cron / messages due this minute | `src/app/api/sms/inbound`, `src/app/api/cron`, `src/app/api/dispatch` |

One-tap links carry a random token (only its SHA-256 is stored). Opening a link never records anything by itself: the page submits the answer from the browser, so email scanners that prefetch links can't create phantom answers.

Northern Connecticut rules built in: eligibility at level or 0.5 up (2.2), one position per player (2.1.1), USTA membership and TennisLink roster checks (2.3.1, 2.3.3), playoff match counts (2.3.7.1), winter start-time windows (2.8.3), score-sheet lineup export (3.3), 3-position minimum and bottom-up defaults (3.12.2, 5.1.3), and a 72-hour captain alert (5.1.5).

## Tests

```bash
npm test
```

Covers the parsers, eligibility and default rules, lineup suggestions, and the full ask, reply, remind, publish and dropout flow against an in-memory database.

```bash
TEST_DATABASE_URL=postgres://user:password@localhost:5432/postgres npm test
```

Also runs `test/postgres.test.ts`, which is skipped otherwise: the driver production uses, on a Postgres server on your machine. It creates a database of its own and drops it afterwards.

```bash
npm run build && npm run test:runtime
```

Runs the built app and the dev server on a throwaway database with a local stand-in for Supabase Auth, opens every page as a captain, a demo captain, a player and a signed-out visitor, and fails if either server logs anything. Add new pages to `test/runtime/season.ts`. It also uses the app in Firefox, which has to be installed. `npm run test:safari` and `npm run test:chrome` do the same in those browsers.

## Deploying to Vercel + Supabase

1. Import the repo at vercel.com/new. The `vercel-build` script applies database migrations, then builds. `vercel.json` clears `npm_config_cache_dir` first: Vercel sets that pnpm option for every build, and npm warns that it will stop accepting it.
2. Production uses Supabase: connect the Supabase project through Supabase's Vercel integration, which sets `POSTGRES_URL` (transaction pooler) on Production. The app and migrations prefer `POSTGRES_URL` over `DATABASE_URL` (see `src/db/url.ts`). Redeploy.
   With `sslmode=require` in the URL, the server's certificate is checked too. Supabase and any publicly trusted certificate work as they are. For a Postgres with a private certificate authority, add `sslrootcert=/path/to/ca.crt`.
   Previews must not share the production database: `vercel-build` runs migrations on every deploy, so a PR's preview would apply its migrations to production. The Preview environment has no `POSTGRES_URL` and uses its own `DATABASE_URL` (today a Neon branch named `preview`). Lock down Supabase's Data API before creating tables: the app connects only as the server role, and `anon`/`authenticated` get no grants in `public`.
3. Environment variables:
   - `CRON_SECRET`: not needed on Vercel, where the scheduler is a private function. Self-hosted installs set any long random string and call `GET /api/cron` with `Authorization: Bearer <CRON_SECRET>` from their own cron.
   - `DISPATCH_SECRET`: lets the production database's own job send captain alerts about lineup spots and scheduled broadcasts on time. [docs/dispatch.md](docs/dispatch.md) says where it comes from. Without it the scheduler sends them, up to half an hour late.
   - Leave `ENABLE_OUTBOX` unset in production. Vercel production always blocks Outbox pages and actions. Local development and tests retain them.
   - `TRUSTED_LOGIN_EMAILS`: comma-separated emails that may sign in to production. The app rechecks invitations on each request and when redeeming links. Updating the list on Vercel takes effect with the next deployment.
   - `OUTBOX_ADMIN_EMAILS` (optional): comma-separated admins for test deployments with `ENABLE_OUTBOX=1`. Vercel previews require an explicit list. Self-hosted builds outside Vercel fall back to `TRUSTED_LOGIN_EMAILS` if the list is absent.
   - `DEMO_CODE` (optional): turns on the shared demo link `/demo/<DEMO_CODE>` (8+ characters). `DEMO_MAX_TEAMS` caps demo teams (default 100). See [docs/demo.md](docs/demo.md).
   - `APP_URL` is optional. Production defaults to the Vercel production domain; previews default to their own branch URL, so sign-in links stay on the preview.
4. Captain sign-in (production) uses Supabase Auth magic links. It turns on when `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` are set (the Supabase Vercel integration sets them, with `SUPABASE_SECRET_KEY`, on Production). Without these settings the legacy flow runs. Only development and tests show links inline. A deployed legacy instance needs a working email provider and an explicit sign-in allowlist. `AUTH_PROVIDER=legacy` forces the legacy flow as a rollback switch. In the Supabase dashboard (Authentication):
   - URL Configuration: set Site URL to your own HTTPS origin.
   - Sign In / Providers: turn off **Allow new users to sign up**. The server creates auth users itself, with the secret key, only for allowed addresses.
   - Emails, **Magic Link** template: the link must be `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email`. That page asks for a button press before using the token, so link scanners can't spend it.
   - Supabase's built-in mailer only delivers to the project's team members and is rate-limited. Set custom SMTP (Resend) before inviting other captains.
   A signed-in auth user maps to a `person` through `person.auth_user_id`, linked on first sign-in to the oldest person with that verified email.
   - Optional [passkey sign-in](docs/decisions/0011-captain-passkeys.md) requires Supabase Auth. Under **Authentication → Passkeys**, enable passkeys and set the display name, relying party ID (your stable domain) and allowed origin (your exact HTTPS site URL). For Line Call Club these are `Line Call Club`, `linecall.club` and `https://linecall.club`. Set `PASSKEY_ORIGIN` to the same origin in Vercel Production and redeploy. Leave it unset on previews.
   - To verify, sign in by email with an invited account, open **Your teams → Passkeys → Add a passkey**, sign out, then sign in with the passkey and confirm the same teams appear. Remove it and verify email still works. For local device tests use an isolated Supabase test project with relying party ID `localhost` and origin `http://localhost:3000`.
5. The scheduler runs every 15 minutes (the `scheduler` Vercel Schedule in `vercel.json`, the Hobby minimum). It targets `src/app/api/cron/route.ts` as a private function (`schedule/v1beta` trigger, `@vercel/schedules`), so it has no public URL. Automated asks, reminders and captain alerts go out only between 9:00 and 20:00 in each team's time zone; scheduled broadcasts go out when due, and so do messages to captains about lineup spots. New static schedules start active in production and inactive in Preview, so previews never run it unless you enable it.
6. Email later: `RESEND_API_KEY` and `EMAIL_FROM` (a domain with SPF/DKIM).
7. Texting later: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_MESSAGING_SERVICE_SID` (or `TWILIO_FROM`). Point the Messaging Service's incoming webhook at `{APP_URL}/api/sms/inbound`. US texting needs A2P 10DLC or toll-free registration, which needs the final brand name.

The Outbox page has a **Load sample team** button that adds the NCT 3.0 test team with you as captain.

## Not built yet

Automatic sub offers when someone drops out (captains get an alert listing available subs for now), quiet hours, web push, email-open and SMS delivery tracking, USTA/UTR data pulls, mixed doubles and tri-level formats.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) for checks and licensing. Please report security issues [privately](SECURITY.md). Use fictional teams and contacts in all public examples.

## License

Copyright © 2026 Mark Nakib and contributors. The application is available under the [GNU Affero General Public License version 3 only](LICENSE), without warranty. If you run a modified version over a network, offer its users the corresponding source as described in section 13. This license grants no trademark rights in the Line Call Club name or logo.

The [Supabase agent skills](.claude/skills/LICENSE) retain their MIT license. Dependencies retain their own licenses. The build uses [Hanken Grotesk](https://github.com/google/fonts/tree/main/ofl/hankengrotesk) under the SIL Open Font License and [Lucide](https://lucide.dev/license) icons under their respective licenses.
