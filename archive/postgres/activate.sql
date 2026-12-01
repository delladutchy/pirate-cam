-- OPTIONAL PostgreSQL backend (inactive; the primary archive is Cloudflare R2) — scheduling.
-- Run ONLY if this backend is ever approved, after schema.sql.
-- Free: pg_cron and pg_net are Supabase extensions. The secret lives in Supabase Vault, never in SQL text.
--   1) In the dashboard: Vault → new secret named 'pv_archive_key' = the same value as Vercel ARCHIVE_SECRET.
--   2) Run this file. 3) Check after an hour: select * from archive_health; select * from cron.job_run_details order by start_time desc limit 5;
create extension if not exists pg_net;
create extension if not exists pg_cron;

-- hourly at :07 (NWPS posts ~4 h after its cycle; NDBC posts ~10 min after the hour)
select cron.schedule('pv-archive-hourly', '7 * * * *', $$
  select net.http_post(
    url := 'https://pirate-cam-4c4g.vercel.app/api/archive?backend=postgres',
    headers := jsonb_build_object('x-archive-key', (select decrypted_secret from vault.decrypted_secrets where name = 'pv_archive_key'), 'content-type', 'application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000)
$$);

-- keep pg_net's response log small (it is not part of the archive)
select cron.schedule('pv-archive-netlog-trim', '17 3 * * *', $$ delete from net._http_response where created < now() - interval '3 days' $$);

-- A second scheduler is not needed: each run reads measurements back to the last stored record
-- (catch-up), so a missed hour is filled by the next run. Issued forecasts cannot be back-filled.
