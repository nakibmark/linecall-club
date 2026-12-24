# 0013. Team email in one request

Status: Proposed (2026-12-23). Mark approved batch sending with the double-send protection kept. The retry, idempotency-key and partial-failure choices below are for review.

## Context
Team sends made one Resend request per player, one after another, while the captain waited: 57 to 123 ms each in production, so over a second for 14 players. That pace is also about 11 requests per second, and Resend allows 10 per team by default. A 429 was recorded as a permanent failure. None had been seen yet.

## Options
1. **Parallel single sends.** Faster, but runs straight into the rate limit.
2. **Resend's batch endpoint.** Up to 100 different emails in one request.
3. **The job table from [ADR 0003](0003-background-jobs.md).** Still the plan for sends that must survive a crash, but it doesn't reduce the number of requests.

## Decision
Option 2, through one shared delivery path (`notifyAll` and `notifyOnChannels` in `src/lib/messaging/notify.ts`) that every team send uses. A single recipient still uses the single-email endpoint. Texts still go out one by one.

- **Claim the whole group, then send.** Each caller claims all its recipients in one statement. Rows another run is claiming at that moment are skipped, not waited for, so overlapping groups can't deadlock. A claim is given back only for a recipient whose message was definitely refused on every channel.
- **One bad address doesn't stop the others.** We ask for `x-batch-validation: permissive`, so Resend sends the valid emails and lists the refused ones by position. Resend's SDK and CLI document this header; its REST reference doesn't. If it were ignored, one bad address would block the whole team's email until a captain fixed it, but nobody would get a message twice.
- **Unclear answers stay unconfirmed.** A timeout (30 seconds), a 5xx, a 409 or receipts that can't be matched to people make everyone affected `unknown`, and nothing resends them.
- **A 429 is repeated up to three times**, after the wait in `retry-after` (or `ratelimit-reset`). A wait over 5 seconds or a used-up quota fails at once.
- **The idempotency key covers those repeats only.** It is random for each request, and a repeat sends the same key and body. Resend would also accept a replay after a timeout, but only within 24 hours and with an identical body, and we don't keep the body because it holds private links. Replaying unclear sends belongs with the job table, if we want it.

## Consequences
A 14-player email send makes one request instead of 14. A crash or timeout now affects the whole group rather than one player: a crash between claim and send leaves everyone claimed but not messaged, as it did for one player before. For requests, the next reminder covers that. For lineup notices and broadcasts, a captain has to notice. The job table remains the fix.
