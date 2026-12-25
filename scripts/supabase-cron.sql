-- Makes the production database call the app every minute that something is due
-- to go out: a captain alert about lineup spots, a scheduled broadcast, or a
-- batched schedule-change notice.
-- Paste all of it into the Supabase SQL Editor and run it there. It can be run
-- again at any time, and changes nothing that is already in place.
-- Read docs/dispatch.md first.
--
-- This isn't a migration: Drizzle owns the app's tables, and neither PGlite nor
-- the preview databases have these extensions.
-- test/supabase-cron.test.ts runs it against the app's schema.

do $$
begin
  if to_regclass('public.spot_alert') is null
     or to_regclass('public.schedule_notice') is null
     or (
    select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'broadcast' and column_name in ('send_attempts', 'retry_after')
  ) < 2 then
    raise exception 'Deploy the app first: the job reads public.spot_alert, public.schedule_notice and columns of public.broadcast that its migrations add.';
  end if;
end $$;

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

-- pg_net opens its schema to every role, and requests wait there with the
-- secret in them. What Supabase's own admin role granted can't be taken back
-- here, so this only warns, and the last query below shows what is left.
do $$
declare
  statement text;
begin
  foreach statement in array array[
    'revoke all on schema net from public, anon, authenticated',
    'revoke all on all tables in schema net from public, anon, authenticated',
    'revoke all on all functions in schema net from public, anon, authenticated'
  ] loop
    begin
      execute statement;
    exception when insufficient_privilege then
      raise warning 'Not allowed: %', statement;
    end;
  end loop;
  -- The job runs as whoever runs this script.
  if not has_schema_privilege('net', 'usage') then
    raise exception 'This role can no longer use pg_net, so its access was left as it was.';
  end if;
end $$;

-- The address to call, and a secret that is made here so nobody has to type it.
do $$
declare
  address constant text := 'https://linecall.club/api/dispatch';
  saved uuid := (select id from vault.secrets where name = 'dispatch_url');
begin
  if saved is null then
    perform vault.create_secret(address, 'dispatch_url', 'Where the dispatch-due job sends its request');
  else
    perform vault.update_secret(saved, address);
  end if;
  if not exists (select from vault.secrets where name = 'dispatch_secret') then
    perform vault.create_secret(
      replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
      'dispatch_secret',
      'The same value as DISPATCH_SECRET in the app'
    );
  end if;
end $$;

-- A job with the same name is replaced. The request goes out only when a row is
-- due, and if it fails the row is still due a minute later. The app claims rows
-- before it sends, so a call that times out here can't cause a second message.
-- A broadcast or schedule update that keeps failing waits longer each time, and
-- after 8 tries (MAX_BROADCAST_ATTEMPTS / MAX_SCHEDULE_NOTICE_ATTEMPTS in the
-- app) it's left for the captain.
-- Anything new that has to go out on time gets a line in the "where" below.
select cron.schedule('dispatch-due', '* * * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'dispatch_url'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'dispatch_secret')
    ),
    timeout_milliseconds := 30000
  )
  where exists (select from public.spot_alert where due_at <= now())
     or exists (select from public.broadcast where status = 'scheduled' and send_attempts < 8 and coalesce(retry_after, scheduled_for) <= now())
     or exists (select from public.schedule_notice where send_attempts < 8 and coalesce(retry_after, due_at) <= now())
$job$);

-- pg_cron keeps a row for every run, forever. Keep a week.
select cron.schedule('cron-history-cleanup', '15 8 * * *', $job$
  delete from cron.job_run_details where end_time < now() - interval '7 days'
$job$);

-- Whether the browser-facing roles can use anything set up here.
select role,
  has_schema_privilege(role, 'cron', 'usage') as cron,
  has_schema_privilege(role, 'vault', 'usage') as vault,
  has_schema_privilege(role, 'net', 'usage') as net,
  has_table_privilege(role, 'public.spot_alert', 'select') as spot_alert,
  has_table_privilege(role, 'public.broadcast', 'select') as broadcast,
  has_table_privilege(role, 'public.schedule_notice', 'select') as schedule_notice
from unnest(array['anon', 'authenticated']) as role;
