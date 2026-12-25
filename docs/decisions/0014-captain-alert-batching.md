# 0014. One alert per captain, sent when the database says it's due

Status: Accepted (Mark approved, 2026-12-25)

## Context
Captains got a message for every change to a published spot, inside the request that made it. In production on 2026-12-25 one player switching between No and Yes three times sent a captain six emails in eight seconds.

Waiting and combining needs something to run a few minutes later. On Vercel Hobby the only schedule runs every 15 minutes with up to 15 more of jitter, so a 10-minute wait could take 40.

## Options for the trigger
1. **Supabase Cron.** `pg_cron` checks every minute whether anything is due, and only then has `pg_net` call the app.
2. **Vercel Queues.** Publish a delayed message with each change.
3. **One-time Vercel Schedules.** The same jitter on Hobby, and a limit on how many can be created.
4. **A timer in the app.** Lost whenever the function stops.
5. **Vercel Pro.** The schedule we have could run every minute, with a minute of jitter.

## Decision
**Option 1**, with the 15-minute scheduler as the backup. The `dispatch-due` job calls `POST /api/dispatch` with `DISPATCH_SECRET`. This is [ADR 0003](0003-background-jobs.md)'s shape: Postgres holds the work and a frequent dispatcher runs it. Here the dispatcher's clock is in the database too. It isn't the general job table, which is still planned.

**It isn't only for captain alerts.** The same job, route and secret send scheduled broadcasts, which used to go out up to half an hour late. Combining schedule edits, which comes next, will use them too: another kind of message adds a condition to the job's SQL and a call in the route, with nothing new to set up in Vercel.

**Why not Queues.** ADR 0003 leaves them for when throughput or latency needs push-based fan-out, and a wait of minutes needs neither. They would add a dependency, a second place that knows about pending work, and a message to publish after every commit, which a crash can skip. With a due row there is nothing to publish, and a failed call is repeated a minute later because the row is still due. Queues are also in beta.

**What it costs.** Two extensions, a secret, and setup outside Drizzle's migrations, because neither PGlite nor the preview databases have the extensions. It is one repeatable script with [instructions](../dispatch.md), and a test runs it against the real schema. `pg_net` is in beta and its functions may change. If it breaks, messages are late but not lost.

**If we move to Vercel Pro**, the existing schedule can run every minute and replace the job, the route and the secret. Nothing else changes, since every trigger calls the same two functions, `sendDueSpotAlerts` and `sendDueBroadcasts`.

### How it works
- **`spot_alert` has a row per match, player and captain**: what that captain was last told, and since when there may be news. It is written in the transaction that changes the spot, so a crash can't lose it. Foreign keys keep the match, player and captain on one team, and checks keep the times consistent. Rows are for the captains there are when the change happens, so someone who becomes a co-captain during the wait isn't added to that message.
- **The message is worked out when it's sent**, by comparing the lineup as it is with what each captain was last told. Someone who ends up where they started, was replaced, or whose match started or was cancelled isn't mentioned.
- **Claim, then send, as in [ADR 0013](0013-batched-team-email.md).** Rows come off the list before anything goes out, and go back only when every channel definitely refused. Each retry waits longer. A crash between the two loses that message, as it does for other team email.
- **One writer or sender per team at a time**, through an advisory lock. It is `pg_advisory_xact_lock`, which Postgres releases when the transaction ends, so it is safe through Supabase's transaction pooler (Supavisor), where a connection is ours for one transaction only. Don't replace it with the session kind, `pg_advisory_lock`: there it could stay held on a connection that has moved on to someone else. Locking the team's row instead could deadlock with a captain editing the player who is dropping out. A change that arrives during a send waits for the claim and lands in the next message.
- **The route is narrow.** `POST /api/dispatch` takes no input, sends only what is due and answers with counts. Each kind is sent on its own, so one failing doesn't hold up the other, and any failure makes the answer a 500, which the database keeps. A team's alerts that failed are still due a minute later. A broadcast that failed waits 2 minutes, then twice as long each time, and after eight tries it's left for the captain, so one that can't be sent doesn't call the app every minute forever. `/api/cron` can't be used, because its schedule trigger makes it private on Vercel. It has its own secret, `DISPATCH_SECRET`, because Postgres holds it and `pg_net` queues it in a table, and `CRON_SECRET` opens the whole scheduler.
- **A timeout is harmless.** `pg_net` stops listening after 30 seconds, but the app claims rows before it sends, so the next minute's call can't send them again.
- **Lineup changes go out at any hour**, as they did before. The 9:00 to 20:00 window is still only for the scheduler's own messages.

## Consequences
Captains hear about a dropout 10 to 11 minutes later instead of at once, or 2 to 3 minutes later on the last day. If the job stops, that grows to about half an hour and nothing says so, except the overdue count in the instructions.

Emails also offer buttons that open the lineup with a sub already in the spot. They need a signed-in captain and save nothing, so no new kind of login-free link is involved ([ADR 0006](0006-player-access-links.md)).
