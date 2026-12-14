# Go-live checklist

**Target** — Invite two or three captains with USTA 18 & Over teams. Start with email and one-tap player replies. Keep captain sign-in invite-only.

**Current step** — 1. Verify the deployed access controls before expanding the pilot.

Use this file across threads. Keep the section numbers stable. Check an item after verifying it in the environment named, and record the date and evidence in the handoff. Keep personal details, credentials, invitation links and incident reports out of this public repository.

## 1. Production access

- [x] Block Outbox tools in code for Vercel production, including direct requests to simulate replies, run jobs and load samples. Keep local testing available.
- [x] Require active captain or co-captain membership for team reads, exports and writes. Test deactivation while signed in and access to a second team.
- [x] Protect shared phone numbers, email addresses and delivery preferences during profile edits and roster imports.
- [x] Keep sign-in invite-only. Verify removal from the invite list takes effect for existing sessions and outstanding links.
- [x] Review [ADR 0010](decisions/0010-pilot-access.md) and remove the production Outbox flag.
- [ ] Confirm the release is live on the production domain.
- [ ] Verify the deployed revision and configuration. Confirm approved accounts can sign in and ordinary captains have no Outbox access before adding pilot captains.

## 2. Email delivery

- [ ] Use email when texting is unavailable, including for imports with both fields. Flag players with no usable address.
- [ ] Distinguish queued, simulated, failed and accepted messages. Never mark a failed lineup notice as sent. Provide a safe retry.
- [ ] Verify sender domain, Supabase custom SMTP and the sign-in callback with a controlled mailbox outside the Supabase project.
- [ ] Using controlled inboxes, test an ask, phone RSVP, reminder to a non-responder, lineup confirmation, change, dropout and captain alert. Check that links open on the correct host.

## 3. Data integrity

- [x] Make roster imports atomic on database errors and verify rollback.
- [ ] Make RSVP history and lineup publication atomic. Test rollback on partial failure.
- [ ] Reject stale lineup edits and concurrent publishes without losing confirmations.
- [ ] Deduplicate retries for asks, reminders and publication. See [ADR 0003](decisions/0003-background-jobs.md).
- [ ] Send schedule changes and cancellations to affected players and suppress obsolete reminders.

## 4. Operations

- [ ] Run scheduled work frequently enough for reminders and verify timing across daylight saving changes.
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
- 2026-12-14 — Step 1 implemented locally. PGlite tests use fictional teams and mocked authentication. All 129 tests passed along with lint, Next.js type generation, TypeScript and a production build. The production Outbox flag was removed for this release. Hosted verification is pending. Keep the invite list closed until email delivery is also verified.
