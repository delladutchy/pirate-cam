-- Pirate View historical archive — OPTIONAL PostgreSQL backend (inactive). The primary archive is Cloudflare R2
-- (archive/cloudflare/); this schema stores exactly the same rows if a database backend is ever wanted.
-- Sizing note: at full detail the archive grows ≈ 0.9 GB/year (measured 2026-11-30), more than a 500 MB
-- Free database holds for a year — use it with retention, or on a paid plan, only after approval.
--
-- Design rules
--  * Append-only: every table rejects UPDATE and DELETE (trigger below), and the collector inserts with
--    "on conflict do nothing", so a historical forecast or measurement can never be rewritten.
--  * Each row keeps both when the thing was VALID/ISSUED and when we RETRIEVED it, plus a sha256 of
--    its canonical JSON so a copy can be checked against the original.
--  * Inputs are archived raw enough to recompute everything (raw spectral bands, model runs as sampled,
--    observed wind / water level), and the app's own issued forecast is stored with engine / config
--    versions, so a past forecast can be both read back exactly and re-run with newer engines.
--  * Access: Row Level Security on, no policies for anon/authenticated → only the service role used by
--    the collector (server-side, never in the browser) can read or write.

create table if not exists collections (            -- one row per collector run (health log)
  id            text primary key,                   -- 'YYYY-MM-DDTHH' UTC (idempotent per hour)
  started_at    timestamptz not null,
  finished_at   timestamptz not null,               -- the row is written once, at the end of the run
  status        text not null,                      -- 'ok' | 'partial' | 'failed'
  steps         jsonb not null,                     -- per-step { ok, rows, ms, error }
  app_version   jsonb not null                      -- engine / pipeline / config versions + config hash
);

create table if not exists nwps_runs (               -- NOAA NWPS PHI CG2 runs, sampled at the app's points
  run           text primary key,                   -- 'YYYYMMDDHH'
  ref_time      timestamptz not null,
  posted_at     timestamptz,                        -- GRIB Last-Modified on NOMADS = when it was available
  retrieved_at  timestamptz not null,
  data          text not null,                      -- canonical JSON { points: { spot: { hs, hsw, tp, dp } }, maxFh, ... } (text: compresses ~3×; cast ::jsonb to query)
  sha256        text not null
);

create table if not exists buoy_spectra (            -- NDBC directional spectra (raw bands + partitions)
  station       text not null,
  t             timestamptz not null,               -- record time
  retrieved_at  timestamptz not null,
  sep_freq      double precision,                   -- NDBC swell/wind-sea separation frequency, if published
  bands         text not null,                      -- canonical JSON [[f, df, e, a1, a2, r1, r2], ...] as published
  partitions    jsonb not null,                     -- api/buoy.js partitionSpectrum() output at retrieval
  method        text not null,                      -- partition method / version label
  sha256        text not null,
  primary key (station, t)
);

create table if not exists buoy_bulk (               -- NDBC realtime2 .txt rows (WVHT, DPD, APD, MWD, wind …)
  station       text not null,
  t             timestamptz not null,
  retrieved_at  timestamptz not null,
  row           jsonb not null,
  line          text,                               -- the raw line as NDBC published it
  primary key (station, t)
);

create table if not exists buoy_raw (                -- raw NDBC spectral-file lines (data_spec, swdir, swdir2, swr1, swr2)
  station       text not null,
  file          text not null,
  t             timestamptz not null,
  line          text not null,
  primary key (station, file, t)
);

create table if not exists inputs (                  -- every response the app consumed for an issued forecast (exact replay)
  issued_at     timestamptz not null,
  url           text not null,                      -- as the app asked (relative /api/… kept relative)
  status        int not null,
  type          text,
  bytes         int not null,
  sha256        text not null,
  body          text,                               -- null when identical to the previous body for this url ("same")
  same          boolean not null,
  primary key (issued_at, url)
);

create table if not exists collection_cursors (      -- de-duplication state after each run (the R2 backend keeps it in status/)
  id            text primary key,
  cursors       text not null
);
create or replace function archive_last_cursors() returns jsonb language sql stable as $$
  select jsonb_build_object('cursors', cursors) from collection_cursors order by id desc limit 1 $$;

create table if not exists coops_obs (               -- CO-OPS observations: wind (Lewes) and water level
  station       text not null,
  product       text not null,                      -- 'wind' | 'water_level' | 'air_temperature' | 'water_temperature' (6-min)
  t             timestamptz not null,
  retrieved_at  timestamptz not null,
  value         jsonb not null,                     -- as published (units noted in collections.app_version)
  primary key (station, product, t)
);

create table if not exists forecasts (               -- what Pirate View itself forecast, as issued
  spot_id       text not null,
  issued_at     timestamptz not null,               -- the hour the collector built it
  computed_at   timestamptz,                        -- the exact frozen "now" the app ran with
  retrieved_at  timestamptz not null,
  versions      jsonb not null,                     -- skim / sports / waves pipeline / config + hash
  inputs        jsonb not null,                     -- which model run, newest buoy record, NWS grid time, ...
  hours         text not null,                      -- canonical JSON { columns, rows }: "now" + every hour of the timeline (≈ 6 days)
  sha256        text not null,
  primary key (spot_id, issued_at)
);

create table if not exists observations (            -- calibration observations (?calibrate panel), immutable
  id            text primary key,                   -- the record's own id (client generated)
  spot_id       text not null,
  observed_at   timestamptz not null,
  received_at   timestamptz not null,
  record        jsonb not null,                     -- engine/rescore.js observationRecord (schema 2)
  sha256        text not null
);

create table if not exists nws_grid (               -- NWS gridpoint forecast (wind, gusts, direction, rain, thunder, sky, temp, waves)
  grid_id       text not null,                      -- e.g. 'PHI/62,19'
  slot          timestamptz not null,               -- 3-hour slot of the collection (≤ 1 snapshot per slot)
  update_time   timestamptz,                        -- NWS properties.updateTime (when NWS issued it)
  retrieved_at  timestamptz not null,
  data          text not null,                      -- canonical JSON { field: [[startISO, hours, value], ...] } (as published, 0–7 days)
  sha256        text not null,
  primary key (grid_id, slot)
);

create table if not exists tide_predictions (       -- NOAA CO-OPS high/low predictions (MLLW, ft), once a day per station
  station       text not null,
  day           date not null,
  retrieved_at  timestamptz not null,
  data          text not null,                      -- canonical JSON as published (predictions[])
  primary key (station, day)
);

create table if not exists reforecasts (            -- the same issue time re-run later with other engines / flags
  spot_id       text not null,
  issued_at     timestamptz not null,
  versions_hash text not null,                      -- sha256 of versions + features
  computed_at   timestamptz not null,
  kind          text not null,                      -- 'reconstructed' (from archived inputs) — never mixed with 'issued'
  versions      jsonb not null,
  hours         text not null,
  sha256        text not null,
  primary key (spot_id, issued_at, versions_hash)
);

create index if not exists forecasts_issued on forecasts (issued_at);
create index if not exists buoy_spectra_t on buoy_spectra (t);

-- append-only enforcement
-- Administrative recovery (never available to ingestion):
--   Ingestion runs as service_role (PostgREST) and can only INSERT. A correction or removal is possible
--   only for a member of archive_admin (the project owner `postgres`, i.e. the SQL editor), only inside
--   a transaction that sets BOTH pirate.archive_admin = 'on' and a written reason, and every changed
--   row is copied to admin_audit first. See the activation guide for the exact procedure.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'archive_admin') then create role archive_admin nologin; end if;
  grant archive_admin to current_user;
end $$;

create table if not exists admin_audit (
  id         bigserial primary key,
  at         timestamptz not null default now(),
  actor      text not null default current_user,
  op         text not null,
  tbl        text not null,
  reason     text not null,
  old_row    jsonb
);
alter table admin_audit enable row level security;
do $$ begin if exists (select 1 from pg_roles where rolname = 'service_role') then revoke all on admin_audit from service_role; revoke all on sequence admin_audit_id_seq from service_role; end if; end $$;

create or replace function archive_no_rewrite() returns trigger language plpgsql as $$
declare why text := nullif(current_setting('pirate.archive_admin_reason', true), '');
begin
  if current_setting('pirate.archive_admin', true) = 'on' and why is not null and pg_has_role(current_user, 'archive_admin', 'member') then
    insert into admin_audit (op, tbl, reason, old_row) values (tg_op, tg_table_name, why, case when tg_level = 'ROW' then to_jsonb(old) end);
    if tg_level = 'STATEMENT' then return null; end if;
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  raise exception 'archive tables are append-only (% on %)', tg_op, tg_table_name;
end $$;
do $$ declare t text; begin
  foreach t in array array['collections','nwps_runs','buoy_spectra','buoy_bulk','buoy_raw','inputs','collection_cursors','coops_obs','forecasts','observations','nws_grid','tide_predictions','reforecasts','admin_audit'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop trigger if exists no_rewrite on %I', t);
    execute format('create trigger no_rewrite before update or delete on %I for each row execute function archive_no_rewrite()', t);
    -- TRUNCATE bypasses row triggers: block it too
    execute format('drop trigger if exists no_truncate on %I', t);
    execute format('create trigger no_truncate before truncate on %I for each statement execute function archive_no_rewrite()', t);
    -- no access for the public API roles (Supabase anon / authenticated); the service role bypasses RLS
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on %I from anon, authenticated', t); end if;
  end loop; end $$;

-- Scheduling (optional, inside the database — free on Supabase): call the Vercel collector hourly.
--   create extension if not exists pg_net; create extension if not exists pg_cron;
--   select cron.schedule('pv-archive', '7 * * * *', $$ select net.http_post(
--     url := 'https://<site>/api/archive?backend=postgres', headers := jsonb_build_object('x-archive-key', '<secret from Vault>'),
--     timeout_milliseconds := 60000) $$);

-- Missing-data detection (read by the collector's health check and by hand) -------------------------
-- hours in the last 14 days with no successful collection, no buoy spectrum or a missing spot forecast
create or replace view archive_gaps with (security_invoker = true) as
with hours as (select generate_series(date_trunc('hour', now() - interval '14 days'), date_trunc('hour', now() - interval '1 hour'), interval '1 hour') as h)
select h,
  not exists (select 1 from collections c where c.id = to_char(h at time zone 'UTC', 'YYYY-MM-DD"T"HH24') and c.status in ('ok','partial')) as no_collection,
  not exists (select 1 from buoy_spectra b where b.station = '44084' and b.t >= h and b.t < h + interval '1 hour') as no_spectrum,
  (select count(*) from forecasts f where f.issued_at = h) as forecasts
from hours order by h;

create or replace view archive_health with (security_invoker = true) as
select (select max(finished_at) from collections where status = 'ok') as last_ok,
       (select max(finished_at) from collections) as last_any,
       (select count(*) from collections where started_at > now() - interval '24 hours' and status = 'ok') as ok_24h,
       (select count(*) from collections where started_at > now() - interval '24 hours' and status <> 'ok') as failed_or_partial_24h,
       (select max(t) from buoy_spectra) as newest_spectrum,
       (select max(run) from nwps_runs) as newest_run,
       pg_size_pretty(pg_database_size(current_database())) as database_size;

-- Storage monitoring: thresholds at 70 / 85 / 95 % of the Free-plan database allowance (500 MB,
-- counted conservatively as 500·10⁶ bytes). The collector reads this every run, stores it in the run log
-- and, at 95 %, stops taking the largest optional snapshots (NWS grid) until space is made. Nothing is
-- ever upgraded automatically.
create or replace function archive_storage(allowance_bytes bigint default 500000000) returns jsonb
language sql security definer set search_path = public as $$
  select jsonb_build_object('bytes', s, 'allowance', allowance_bytes, 'pct', round(100.0 * s / allowance_bytes, 1),
    'level', case when s >= 0.95 * allowance_bytes then 'critical95' when s >= 0.85 * allowance_bytes then 'warn85' when s >= 0.70 * allowance_bytes then 'warn70' else 'ok' end)
  from (select pg_database_size(current_database()) as s) x $$;
revoke all on function archive_storage(bigint) from public;
do $$ begin if exists (select 1 from pg_roles where rolname = 'service_role') then grant execute on function archive_storage(bigint) to service_role; end if; end $$;

-- measured growth (not estimates): database size recorded by each run, per day
create or replace view archive_storage_trend with (security_invoker = true) as
select date_trunc('day', started_at) as day, max((steps -> 'storage' ->> 'bytes')::bigint) as bytes,
       max((steps -> 'storage' ->> 'bytes')::bigint) - lag(max((steps -> 'storage' ->> 'bytes')::bigint)) over (order by date_trunc('day', started_at)) as growth_bytes
from collections where steps ? 'storage' group by 1 order by 1;

-- views run with the caller's rights (security_invoker) and are closed to the public API roles
do $$ begin if exists (select 1 from pg_roles where rolname = 'anon') then
  revoke all on archive_gaps, archive_health, archive_storage_trend, admin_audit from anon, authenticated; end if; end $$;
