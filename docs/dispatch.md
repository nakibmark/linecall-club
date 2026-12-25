# Sending what's due on time

Some messages have to go out at a set minute, and the scheduler runs only every 15 minutes, up to 15 minutes late. So the production database keeps time too: every minute it checks whether anything is due, and only then calls the app. [ADR 0014](decisions/0014-captain-alert-batching.md) explains the choice.

| What | Due when | Sent by |
| --- | --- | --- |
| Captain alerts about lineup spots | `spot_alert.due_at` has passed: 10 minutes after the first change, or 2 when a match starts within a day | `sendDueSpotAlerts` in `src/lib/spot-alerts.ts` |
| Scheduled broadcasts | `broadcast.status` is `scheduled` and `scheduled_for` has passed, or `retry_after` once a try has failed | `sendDueBroadcasts` in `src/lib/broadcast.ts` |
| Batched schedule-change notices | `schedule_notice.due_at` has passed (4 minutes after the last edit, capped at 10 from the first), or `retry_after` once a try has failed | `sendDueScheduleNotices` in `src/lib/schedule.ts` |

Two things call those functions:

- **The `dispatch-due` job in the production database**, every minute. If a row is due it calls `POST /api/dispatch`, which sends all three kinds. One failing doesn't hold up the others, and neither does one team, broadcast, or event.
- **The 15-minute scheduler** (`/api/cron`), as the backup. Self-hosted installs need only this. A more frequent cron there gives more punctual messages.

**A schedule update that reaches only some players** stays queued for the rest (`schedule_notice.owed_person_ids`; empty means everyone the change affects). A player is owed it only when every channel definitely refused, so an accepted, simulated or unconfirmed message is never sent again, and nobody goes back after a database error once sending has started. The run counts it as failed, and Schedule says how many players haven't been reached.

The notice keeps comparing with the oldest state any affected player still has, and `partly_told` records that others have heard something newer. A further change that players are told about then goes to everyone affected, including those who said No. Undoing it doesn't drop the notice: everyone hears that the event is still on, so nobody is left with a time or place that no longer holds. A cancellation or deletion describes the event as it stood just before. Nobody is asked to confirm a spot they've confirmed, because a new start time resets confirmations.

A lineup publish or resend carries a waiting change and takes those players off the notice. Notices sent right away (cancellations, and events within a day) aren't retried. After an edit the captain is told who was missed; after a deletion they aren't.

**A broadcast or schedule update that fails** is tried again after 2 minutes, then 4, 8 and so on up to 128: eight tries in about four hours. After that it stays unsent, Messages or Schedule says it couldn't be sent, and saving or sending it again starts over. Nobody gets a broadcast twice, because everyone is claimed before it goes out to them. That also means a later try doesn't reach anyone who was claimed just before a failure. The limit is `MAX_BROADCAST_ATTEMPTS` / `MAX_SCHEDULE_NOTICE_ATTEMPTS` in the app and the `8` in the job's SQL, so change them together.

Previews have no job. Captain alerts and schedule updates there go out from the Outbox's "Run it now" (or **Send now** on Schedule), and scheduled broadcasts wait.

**To add another kind**, give its table a column that says when a row is due, send it from `src/app/api/dispatch/route.ts` and from the scheduler, and add an `or exists (…)` to the job in `scripts/supabase-cron.sql`. After deploying, run the script again. The address and the secret stay the same.

## Setting up the job

Any order is safe, because the scheduler sends whatever the job doesn't. This one has the fewest steps:

1. **Deploy the app.** Its migrations create `spot_alert` and `schedule_notice` and add `broadcast.send_attempts` and `broadcast.retry_after`, which the job reads. Until step 3 the route refuses every call and the scheduler sends everything, up to about half an hour after it's due.
2. **Run [`scripts/supabase-cron.sql`](../scripts/supabase-cron.sql)** in the production project's SQL Editor, all of it at once. It enables `pg_cron` and `pg_net`, saves the address and a new random secret in Vault, and creates the job and a daily cleanup of `pg_cron`'s history. It can be run again at any time. Run before step 1, it stops with "Deploy the app first".
3. **Give the app the secret.** Read it with the query below, save it in Vercel as `DISPATCH_SECRET` for Production only, marked sensitive, and redeploy.

   ```sql
   select decrypted_secret from vault.decrypted_secrets where name = 'dispatch_secret';
   ```

## Checking it

Call the app once by hand. With nothing due this sends nothing:

```sql
select net.http_post(
  url := (select decrypted_secret from vault.decrypted_secrets where name = 'dispatch_url'),
  headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' ||
    (select decrypted_secret from vault.decrypted_secrets where name = 'dispatch_secret')),
  timeout_milliseconds := 30000
);
```

A few seconds later, look at the answers. `pg_net` keeps them for six hours.

```sql
select created, status_code, content, timed_out, error_msg from net._http_response order by created desc limit 5;
```

| Answer | Meaning |
| --- | --- |
| 200 `{"spotAlerts":0,"broadcasts":0,"scheduleNotices":0,"failed":{"spotAlerts":0,"broadcasts":0,"scheduleNotices":0}}` | It works, and nothing was due. The first three count captains told, broadcasts sent, and schedule updates sent |
| 500 with a number above 0 in `failed` | That many teams' captain alerts, broadcasts, or schedule updates failed. The app's logs say which and why. Everything else that was due was still sent |
| 500 with a `null` in `failed` | That kind failed as a whole, and the logs say why. The others were still tried |
| 401 | `DISPATCH_SECRET` is missing or different, or the app hasn't been redeployed since it was set |
| 404 | This version of the app isn't deployed |
| `timed_out` | The app took over 30 seconds. It may still have sent. Nothing is sent twice, and anything left is picked up a minute later |

The job itself, and anything that is overdue:

```sql
select j.jobname, r.status, r.return_message, r.start_time
from cron.job_run_details r join cron.job j using (jobid) order by r.start_time desc limit 5;

select
  (select count(*) from public.spot_alert where due_at < now() - interval '5 minutes') as spot_alerts,
  (select count(*) from public.broadcast where status = 'scheduled' and scheduled_for < now() - interval '5 minutes') as broadcasts,
  (select count(*) from public.schedule_notice where send_attempts < 8 and coalesce(retry_after, due_at) < now() - interval '5 minutes') as schedule_notices;
```

A broadcast that keeps failing stays in that count until a captain saves, sends or deletes it. A schedule update drops out once it reaches 8 tries and stays visible on the Schedule page until a captain saves again or clicks **Send now**.

A run that "succeeded" only means the SQL ran. Whether the app answered is in `net._http_response`.

## Who can reach it

`cron`, `vault`, `spot_alert`, `broadcast` and `schedule_notice` give `anon` and `authenticated` nothing. `pg_net` is different: it opens its own schema, `net`, to every role when it's installed. The script takes that back where it's allowed to, and its last query shows what is left. All twelve values should be `false`.

If `net` still shows `true`, Supabase's own admin role made the grant and only it can remove it. Those two roles can't log in to the database and work only through the Data API, so check that **Project Settings → Data API → Exposed schemas** doesn't list `net`, `cron` or `vault`. With that, they can't reach any of it.

A request waits in `net.http_request_queue` with the secret in it until it's sent, where any role that can log in to the database may be able to read it. That's why the secret is the job's own and not `CRON_SECRET`: all it opens is a route that sends messages that were due anyway.

## Changing the secret

Run this, then repeat step 3. Calls are refused until the app has the new one, and the scheduler covers that time.

```sql
select vault.update_secret(
  (select id from vault.secrets where name = 'dispatch_secret'),
  replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
);
```

## Turning it off

Everything keeps going out through the scheduler, only later.

```sql
select cron.unschedule('dispatch-due');
```

To remove everything the script set up, once nothing else uses these extensions:

```sql
select cron.unschedule('cron-history-cleanup');
delete from vault.secrets where name in ('dispatch_url', 'dispatch_secret');
drop extension pg_net;
drop extension pg_cron; -- deletes every job
```

Then delete `DISPATCH_SECRET` in Vercel. After restoring the database into a new production project, run the script there and copy its new secret.

**Restoring a production backup into a staging or other non-production project copies `cron.job` and `vault.secrets` too**, so that project would start calling the production app. Run `select cron.unschedule('dispatch-due');` there right away.
