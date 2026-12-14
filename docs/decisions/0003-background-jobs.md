# 0003. Durable background jobs on Postgres

Status: Accepted (Mark approved, 2026-12-10)

## Context
Reminders, SMS/email/push delivery, ingestion and optimization must survive restarts, retry, dedupe and be cancelled when a match moves. Today one Vercel cron per day runs everything inline (Hobby allows nothing finer than once a day for legacy cron; Vercel Schedules, in beta as of this review, allows every 15 minutes on Hobby and every minute on Pro). Vercel Queues exists with at-least-once delivery, delays up to 7 days and idempotency keys, but its message retention is 7 days at most, and it adds a second source of truth outside the database.

## Options
1. **Postgres `job` table + dispatcher** (transactional outbox). Jobs are inserted in the same transaction as the change that needs them. A frequently scheduled dispatcher claims due rows with `FOR UPDATE SKIP LOCKED`, runs handlers, and records attempts.
2. Vercel Queues or Workflow for execution, with Postgres as the record.
3. Inngest or Trigger.dev.
4. Keep the daily cron.

## Decision
Option 1 now. It has no new vendor, is testable on real Postgres, is trivially cross-language (Python can read and write the same documented table), and survives any hosting change. The dispatcher is invoked by Vercel Schedules (or Cron on Pro, every minute) and drains work in bounded batches. Revisit Queues only if throughput or latency requires push-based fan-out.

## Design
- `job`: `id`, `kind`, `payload jsonb`, `run_at`, `dedupe_key` (unique when active), `status` (`queued`, `running`, `succeeded`, `failed`, `cancelled`), `attempts`, `max_attempts`, `locked_until`, `last_error`, `subject_type/subject_id` (for invalidation), timestamps.
- At-least-once: handlers must be idempotent. External sends take an idempotency key (`delivery.dedupe_key`, unique) checked before and recorded with the provider id.
- Retry with exponential backoff and jitter; a visibility timeout (`locked_until`) recovers crashed runs.
- Invalidation: rescheduling/cancelling an event cancels `queued` jobs by `subject`; reminder handlers also re-check current event state when they run (as `sendReminders` already does).
- Observability: structured logs with job id; Sentry on final failure; an admin view of failed jobs.
- Python protocol, when needed: jobs of kind `intelligence.*` are claimed by the Python worker using the same SQL contract, documented in `docs/` at that time. No shared queue library across languages.

## Consequences
We own a small amount of scheduler code (~200 lines) and its tests. Latency is bounded by dispatcher frequency (15 min on Hobby, 1 min on Pro), which is fine for reminders; time-critical sends (lineup published) are enqueued and the dispatcher is also triggered immediately after the request commits, with the schedule as the safety net.
