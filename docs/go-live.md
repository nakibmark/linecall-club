# Go-live checklist

**Target** — Invite two or three captains with USTA 18 & Over teams. Start with email and one-tap player replies. Keep captain sign-in invite-only.

**Current step** — 4. Operations. The 15-minute scheduler is live; next is alerting on errors, failed deliveries, missed jobs and backups.

Use this file across threads. Keep the section numbers stable. Check an item after verifying it in the environment named, and record the date and evidence in the handoff. Keep personal details, credentials, invitation links and incident reports out of this public repository.

## 1. Production access

- [x] Block Outbox tools in code for Vercel production, including direct requests to simulate replies, run jobs and load samples. Keep local testing available.
- [x] Require active captain or co-captain membership for team reads, exports and writes. Test deactivation while signed in and access to a second team.
- [x] Protect shared phone numbers, email addresses and delivery preferences during profile edits and roster imports.
- [x] Keep sign-in invite-only. Verify removal from the invite list takes effect for existing sessions and outstanding links.
- [x] Review [ADR 0010](decisions/0010-pilot-access.md) and remove the production Outbox flag.
- [x] Confirm the release is live on the production domain and the production Outbox flag is absent.
- [x] Sign in with a controlled, invited captain account. Confirm the correct team opens and Outbox access stays blocked before adding pilot captains.

## 2. Email delivery

- [x] Use email when texting is unavailable, including for imports with both fields. Flag players with no usable address.
- [x] Distinguish queued, simulated, failed and accepted messages. Never mark a failed lineup notice as sent. Provide a safe retry.
- [x] Verify sender domain, Supabase custom SMTP and the sign-in callback with a controlled mailbox outside the Supabase project.
- [x] Using controlled inboxes, test an ask, phone RSVP, reminder to a non-responder, lineup confirmation, change, dropout and captain alert. Check that links open on the correct host.

## 3. Data integrity

- [x] Make roster imports atomic on database errors and verify rollback.
- [x] Make RSVP history and lineup publication atomic. Test rollback on partial failure.
- [x] Reject stale lineup edits and concurrent publishes without losing confirmations.
- [x] Deduplicate retries for asks, reminders and publication. See [ADR 0003](decisions/0003-background-jobs.md).
- [x] Send schedule changes and cancellations to affected players and suppress obsolete reminders.

## 4. Operations

- [x] Run scheduled work frequently enough for reminders and verify timing across daylight saving changes.
- [ ] Alert on application errors, failed deliveries, missed scheduled jobs and backup failures.
- [x] Verify a manual encrypted backup and local application restore with each key (2026-12-14).
- [ ] Confirm a successful scheduled backup with a usable encrypted archive.
- [ ] Rehearse database and Auth recovery together on an isolated target. Verify sign-in and team access afterwards.

## 5. Pilot onboarding

- [ ] Publish privacy and usage terms, a support contact and a way to send feedback.
- [ ] Explain message preferences and opt-outs. Test that opt-outs are honored.
- [ ] Review sample data, recipients and pending sends before enabling real outreach.
- [ ] Have a captain follow a short guide to create a team, add players and schedule a match.
- [ ] Confirm the pilot group and fallback contact method. Review one full match cycle before expanding.

## Later

Revisit public registration after pilot feedback. Track SMS registration and consent separately. Native apps, push, scouting, optimization, additional formats, billing and the broader architecture migration can wait.

## Handoff

- 2026-12-14 — Baseline reviewed at `65effd9`. The hosted app deploys from `nakibmark/linecall-club`. Manual restore drills covered application data only. Production email delivery and scheduled recovery evidence remain open.
- 2026-12-14 — Step 1 implemented locally. PGlite tests use fictional teams and mocked authentication. All 129 tests passed along with lint, Next.js type generation, TypeScript and a production build. The production Outbox flag was removed for this release.
- 2026-12-14 — [PR #4](https://github.com/nakibmark/linecall-club/pull/4) merged after all checks passed. Vercel served `7b49a8d` on `linecall.club`. Signed-out checks returned HTTP 200 for the sign-in page and 404 for the Outbox. A live captain session and inbox delivery remain unverified.
- 2026-12-14 — Live captain sign-in verified on `linecall.club` with a controlled invited mailbox and a blank name field: the link arrived, the team list opened, and `/dev/outbox` returned 404 while signed in. The account's team list shows two same-named teams with sample data; review them before outreach (step 5).
- 2026-12-14 — Step 2 delivery fixes implemented on branch `email-delivery` (not yet merged): channel choice follows connected providers, so players with both fields get email while texting is off and unreachable players are flagged; provider responses without a receipt, 5xx and network errors are recorded as unconfirmed and never resent automatically; lineup publication commits the lineup and a per-player notice queue in one transaction, rejects a concurrent publish, records failed notices and offers a one-claim resend for failed ones. The sign-in form now asks for email only. 142 tests, lint, TypeScript and a production build passed. Migration `0006_lineup_notices` adds the `lineup_notice` table.
- 2026-12-14 — Removed the two duplicate sample teams ("FV:ACES:Moir/Ha", non-demo) and their 26 fictional players from production in one transaction after confirming no real sends. The 9 demo sandbox teams remain. The captain account now has no teams.
- 2026-12-14 — [PR #5](https://github.com/nakibmark/linecall-club/pull/5) merged and deployed (`967121d`); migration `0006` applied in production.
- 2026-12-14 — Step 2 verified on `linecall.club` with a test team ("ZZ Delivery Test") whose players use plus-addressed aliases of the owner's mailbox. Supabase sign-in mail goes through Resend from `login@mail.linecall.club` (custom SMTP). Asks, web RSVPs, a reminder to the one non-responder, lineup assignments, info notices, a confirmation, a dropout with captain alert, and a republish (assignment + removal) all arrived from `team@mail.linecall.club` with links on `linecall.club`. Imports with phone and email defaulted to email; the phone-only player was flagged, skipped by asks, and recorded as a failed lineup notice with a resend prompt. Follow-ups: the captain's name defaults to the email prefix since the sign-in name field was removed; reminders still offer and count players with no usable address; the lineup response page keeps "you're playing D1" after "Can't make it"; the RSVP page says answers can change "until the lineup is set" after publication.
- 2026-12-14 — Step 2 follow-ups fixed on branch `delivery-followups`: signed-in people with an email-derived name are asked for their name on the team list; reminders skip players with no usable address and link to their contact details; the lineup page reads "you're out of D1" after a dropout; the RSVP page no longer says answers lock when the lineup is set. Open gap for step 3: a player who re-confirms after dropping out is not announced to the captain.
- 2026-12-14 — Step 3 schedule changes & cancellations implemented (`src/lib/schedule.ts`, `test/schedule.test.ts`): rescheduling, location/end-time updates, cancellations, reopenings and deletions of upcoming events now notify affected active players with delivery summaries; reschedules and cancellations delete obsolete `availability_request` rows, unschedule pending RSVP broadcasts, reset captain alerts, revoke stale match-scoped lineup tokens, skip pending/failed lineup notices, reset confirmed slots to pending on time changes, and reject late web/SMS answers on cancelled events.
- 2026-12-14 — Step 3 concurrent lineup edits, atomic RSVP history, and re-confirm alerts implemented (`drizzle/0008_lineup_revisions.sql`, `src/lib/lineup-service.ts`, `src/lib/availability.ts`, `test/concurrency.test.ts`): added `revision` optimistic concurrency tokens to `lineup` and `lineup_draft`, serialized match-scoped lineup edits/publishes/confirmations/RSVPs on `match FOR UPDATE`, validated lineups inside the publish transaction, wrapped `recordResponse` and `setSlotConfirmation` in single transactions with trigger-verified rollbacks, and alerted captains/co-captains when a dropped-out player re-confirms.
- 2026-12-14 — Step 3 retry deduplication implemented on branch `retry-dedup` (`src/lib/availability.ts`, `test/retry-dedup.test.ts`): asks, scheduled reminders, Remind now and captain alerts now claim their row before sending (insert-on-conflict for asks, compare-and-set on `availability_request` for reminders, `captain_alerted_at IS NULL` for alerts) and release the claim when no channel worked, so overlapping scheduler runs and double-submits send once. Remind now skips players asked or nudged in the last 10 minutes. Lineup publication and resends were already claim-protected; tests now cover double-tapped Resend. A crash between claim and send leaves a player marked asked without a message (the next reminder recovers it); the `job` table and dispatcher from ADR 0003 remain open under step 4. Not yet covered: double-tapped broadcast nudges (`pingNonResponders`). No migration. 214 tests, lint and TypeScript passed.
- 2026-12-14 — Step 4 scheduler frequency implemented on branch `schedule-15min` (stacked on `retry-dedup`): `vercel.json` replaces the daily cron with a `scheduler` Vercel Schedule every 15 minutes (private function target: `src/app/api/cron/route.ts` declares the `schedule/v1beta` trigger and handles runs with `@vercel/schedules`, so the route has no public URL; its POST refuses requests off Vercel because `handleSchedule` only checks forgeable headers, and a `CRON_SECRET` GET remains for self-hosted installs; `crons` removed so it can't run twice). Automated asks, reminders and captain alerts now wait for a 9:00–20:00 window in each team's time zone (`SEND_WINDOW` in `src/lib/availability.ts`); scheduled broadcasts go out when due; the local Outbox "run scheduler" tool ignores the window. `test/scheduler.test.ts` runs the scheduler every 15 minutes through both 2027 DST changes and checks asks, reminders and alerts land at 9:00 local (one UTC hour apart across each change). 221 tests, lint, TypeScript and a production build passed. Still to verify in production after merge: the Schedules tab shows `scheduler` active with successful runs, the cron entry is gone, and a public POST to `/api/cron` doesn't reach the handler; then check the item.
- 2026-12-15 — [PR #17](https://github.com/nakibmark/linecall-club/pull/17) merged and deployed to production (`1287a21`). The `scheduler` Vercel Schedule is active in production (every 15 minutes, private function `api/cron`); `https://linecall.club/api/cron` returns 404 to public GET and POST. First scheduled run at 03:49 UTC and a manual invoke at 03:52 UTC both succeeded (about 0.5 s); each logged `teams: 9, outsideWindow: 9` with nothing sent, as expected at 22:49 Eastern. Daylight saving timing is covered by `test/scheduler.test.ts`. Note: scheduled runs execute in `sfo1`; check database latency if run times grow.
- 2026-12-15 — Safe event deletes on branch `claude/project-thread-dfsigk`: migration `0010_match_keep_history` adds a `BEFORE DELETE` trigger on `match` that refuses deleting events with answers, a saved or published lineup, or results while still letting a team delete cascade (the demo wipe); `deleteEvent` translates `restrict_violation` into a user error telling the captain to cancel instead, and the schedule edit panel hides the delete button when history already exists. Tests in `test/schedule.test.ts`. 229 tests, lint, TypeScript and a production build passed.
- 2026-12-23 — Outreach controls implemented on branch `outreach-controls` ([ADR 0012](decisions/0012-player-outreach.md), migration `0015_outreach_controls`): automatic requests and reminders stay off for each real team until a captain reviews the first ones and turns them on (demo teams stay on); team email replies go to the team's captains; every team email has a stop link and one-click unsubscribe, opted-out players are listed at the top of the Roster and on Overview, and opt-outs are honored by requests, reminders, lineups and messages. Tests in `test/outreach.test.ts`. Still to verify in production before checking the step 5 opt-out item: a reply reaches the captain, and stop and restart work from a real inbox.
- 2026-12-23 — Team email batching implemented on branch `claude/batch-team-email-029b02` ([ADR 0013](decisions/0013-batched-team-email.md), no migration): requests, reminders, Remind now, messages, lineup notices, schedule changes and captain alerts send all their emails in one Resend request, with recipients claimed as a group first. A 429 is repeated up to three times instead of failing at once. Tests in `test/email-batch.test.ts` use a mocked Resend. Still to verify in production: a real batch is accepted, and each email keeps its own reply-to and unsubscribe headers.
- 2026-12-25 — Combined captain alerts about lineup spots implemented on branch `feat/batch-captain-alerts` ([ADR 0014](decisions/0014-captain-alert-batching.md), migrations `0017` and `0018`): one message per captain after 10 minutes, or 2 within a day of a match, with a button for each suitable sub. The job that sends them on time also sends scheduled broadcasts. Not yet done: its [production setup](dispatch.md). Then verify in production that a dropout reaches a captain about 10 minutes later, that a quick No and Yes sends nothing, and that a scheduled message goes out within a minute or two of its time.
