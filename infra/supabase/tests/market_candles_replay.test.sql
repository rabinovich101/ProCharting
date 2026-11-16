\set ON_ERROR_STOP on

-- A pre-market-data file runs again after an edit of it or of an earlier file, after a failed
-- attempt, and in a forced deploy. A replay must not read market_candles in full, and must leave its
-- rows, constraints and seeds as they were.
-- Run this integration fixture in a fresh disposable PostgreSQL database.
set client_min_messages = warning;

do $roles$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role;
  end if;
end
$roles$;

-- First install, with the rows the one-time cleanups exist for.
\ir ../migrations/006_market_data_candles.sql
insert into public.market_candles (venue, symbol, interval, time, open, high, low, close, volume)
values ('stocks', 'BAD', '1d', 1700000000000, 10, 9, 11, 10, 100);
\ir ../migrations/007_market_data_backfill_progress.sql
\ir ../migrations/013_market_candles_integrity.sql
\ir ../migrations/016_market_fetch_window_claims.sql
\ir ../migrations/017_market_candle_provenance.sql
-- Two rows for the week of Monday 2023-11-13: the period open and a live-quote key.
insert into public.market_candles (venue, symbol, interval, time, open, high, low, close, volume)
values
  ('stocks', 'DUP', '1w', 1699833600000, 10, 12, 9, 11, 100),
  ('stocks', 'DUP', '1w', 1700000000000, 10, 12, 9, 11, 100);
\ir ../migrations/018_market_candle_revisions.sql
\ir ../migrations/019_scanner_metrics.sql
\ir ../migrations/021_scanner_refresh_queue.sql
\ir ../migrations/023_market_candles_period_dedupe.sql
\ir ../migrations/024_market_candles_period_unique.sql
\ir ../migrations/026_multi_asset_venues.sql
\ir ../migrations/037_data_quality.sql
\ir ../migrations/040_market_breadth.sql
\ir ../migrations/049_market_candles_extended_hours_venue.sql
\ir ../migrations/050_data_quality_extended_hours_venue.sql
\ir ../migrations/051_scanner_metrics_two_hour_interval.sql

do $first_install$
begin
  if exists (select 1 from public.market_candles where symbol = 'BAD')
    or not exists (select 1 from public.market_candles_quarantine where symbol = 'BAD') then
    raise exception 'First install did not quarantine the invalid row';
  end if;
  if (select count(*) from public.market_candles where symbol = 'DUP') <> 1 then
    raise exception 'First install did not collapse the duplicate weekly row';
  end if;
  -- DUP predates 018, 021 and 037, so only their seeds can have recorded it.
  if not exists (
    select 1 from public.market_candle_revisions where venue = 'stocks' and interval = '1w'
  ) or not exists (
    select 1 from public.scanner_refresh_queue
     where venue = 'stocks' and symbol = 'DUP' and interval = '1w'
  ) or not exists (
    select 1 from public.market_series_revisions
     where venue = 'stocks' and symbol = 'DUP' and interval = '1w' and revision = 0
  ) then
    raise exception 'First install did not seed the series already in the lake';
  end if;
end
$first_install$;

-- 049: an extended-hours bar is admitted, its revision is recorded, and the scanner never queues it
-- (the queue's CHECK would refuse the whole write if a trigger tried).
insert into public.market_candles (venue, symbol, interval, time, open, high, low, close, volume)
values ('stocks_extended', 'EXT', '1h', 1700038800000, 10, 11, 9, 10.5, 0);

do $extended_venue$
begin
  if not exists (
    select 1 from public.market_candle_revisions
     where venue = 'stocks_extended' and interval = '1h'
  ) then
    raise exception 'The revision trigger did not record the extended-hours venue';
  end if;
  if exists (select 1 from public.scanner_refresh_queue where venue = 'stocks_extended') then
    raise exception 'An extended-hours bar was queued for the scanner';
  end if;
  if exists (
    select 1 from pg_catalog.pg_constraint
     where conrelid in ('public.market_candles'::regclass,
                        'public.market_candle_revisions'::regclass)
       and contype = 'c' and not convalidated
  ) then
    raise exception 'First install left a candle constraint unvalidated';
  end if;
end
$extended_venue$;

-- 050: the audit takes jobs for the extended-hours venue under one named, validated venue CHECK.
insert into public.data_quality_jobs (venue, symbol, interval, mode)
values ('stocks_extended', 'EXT', '1h', 'tail');

do $extended_audit$
begin
  if (
    select array_agg(conname::text order by conname) from pg_catalog.pg_constraint
     where conrelid = 'public.data_quality_jobs'::regclass and contype = 'c'
       and pg_catalog.pg_get_constraintdef(oid) like '%venue%' and convalidated
  ) is distinct from array['data_quality_jobs_venue'] then
    raise exception 'First install did not leave one validated venue CHECK on data_quality_jobs';
  end if;
end
$extended_audit$;

-- A lake large enough that the planner walks the primary key instead of reading the heap.
insert into public.market_candles (venue, symbol, interval, time, open, high, low, close, volume)
select 'stocks', 'S' || lpad(symbol_number::text, 3, '0'), '1d',
       1600000000000 + day_number * 86400000::bigint, 100, 102, 98, 101, 1000
  from generate_series(1, 60) as symbol_number, generate_series(1, 400) as day_number;
insert into public.market_candles (venue, symbol, interval, time, open, high, low, close, volume)
select 'indices', '^I' || index_number, '1d',
       1600000000000 + day_number * 86400000::bigint, 100, 102, 98, 101, 0
  from generate_series(1, 3) as index_number, generate_series(1, 400) as day_number;
-- Real prints 026 admits: WTI settled below zero on 2020-04-20, and a T-bill yield printed zero.
insert into public.market_candles (venue, symbol, interval, time, open, high, low, close, volume)
values
  ('commodities', 'CL=F', '1d', 1587355200000, 17.73, 17.85, -40.32, -37.63, 247947),
  ('bonds', '^IRX', '1d', 1584331200000, 0.01, 0.02, 0, 0, 0);

-- The seeds run on a first install only: the scanner has written a snapshot, the queue is drained,
-- and one revision row is gone. A replay must leave all three as they are.
insert into public.scanner_metrics (
  venue, symbol, interval, as_of, algo_version, candle_revision, bars, open, high, low, close
) values ('stocks', 'S001', '1d', 1634560000000, 'test', 1, 400, 100, 102, 98, 101);
delete from public.scanner_refresh_queue;
delete from public.market_candle_revisions where venue = 'indices' and interval = '1d';

analyze public.market_candles;

create temporary table replay_baseline as
select (select count(*) from public.market_candles) as candles,
       (select count(*) from public.market_candles_quarantine) as quarantined,
       (select array_agg(oid order by conname) from pg_catalog.pg_constraint
         where conrelid in ('public.market_candles'::regclass,
                            'public.market_candle_revisions'::regclass)) as constraint_oids,
       (select array_agg(oid order by conname) from pg_catalog.pg_constraint
         where conrelid = 'public.data_quality_jobs'::regclass) as job_constraint_oids;

do $flush$ begin perform pg_stat_force_next_flush(); end $flush$;
create temporary table replay_scans as
select seq_scan, seq_tup_read, idx_scan
  from pg_catalog.pg_stat_user_tables
 where relid = 'public.market_candles'::regclass;

-- The replay a deploy runs after any migration changes.
\ir ../migrations/006_market_data_candles.sql
\ir ../migrations/007_market_data_backfill_progress.sql
\ir ../migrations/013_market_candles_integrity.sql
\ir ../migrations/016_market_fetch_window_claims.sql
\ir ../migrations/017_market_candle_provenance.sql
\ir ../migrations/018_market_candle_revisions.sql
\ir ../migrations/019_scanner_metrics.sql
\ir ../migrations/021_scanner_refresh_queue.sql
\ir ../migrations/023_market_candles_period_dedupe.sql
\ir ../migrations/024_market_candles_period_unique.sql
\ir ../migrations/026_multi_asset_venues.sql
\ir ../migrations/037_data_quality.sql
\ir ../migrations/040_market_breadth.sql
\ir ../migrations/049_market_candles_extended_hours_venue.sql
\ir ../migrations/050_data_quality_extended_hours_venue.sql
\ir ../migrations/051_scanner_metrics_two_hour_interval.sql

do $flush$ begin perform pg_stat_force_next_flush(); end $flush$;

do $replay$
declare
  scans_before bigint;
  rows_read_before bigint;
  probes_before bigint;
  scans_after bigint;
  rows_read_after bigint;
  probes_after bigint;
begin
  select seq_scan, seq_tup_read, idx_scan into scans_before, rows_read_before, probes_before
    from replay_scans;
  select seq_scan, seq_tup_read, idx_scan into scans_after, rows_read_after, probes_after
    from pg_catalog.pg_stat_user_tables
   where relid = 'public.market_candles'::regclass;
  if scans_after <> scans_before or rows_read_after <> rows_read_before then
    raise exception 'Replay read market_candles sequentially: % scans, % rows',
      scans_after - scans_before, rows_read_after - rows_read_before;
  end if;
  -- A walk of the primary key is no cheaper on a cold production cache: 18 minutes on 2026-09-26.
  if probes_after <> probes_before then
    raise exception 'Replay read market_candles through an index: % scans',
      probes_after - probes_before;
  end if;

  if (select count(*) from public.market_candles) <> (select candles from replay_baseline)
    or (select count(*) from public.market_candles_quarantine)
      <> (select quarantined from replay_baseline) then
    raise exception 'Replay changed stored or quarantined candles';
  end if;
  if not exists (select 1 from public.market_candles where symbol = 'CL=F' and low = -40.32)
    or not exists (select 1 from public.market_candles where symbol = '^IRX' and close = 0) then
    raise exception 'Replay deleted a valid negative or zero print';
  end if;

  if (select array_agg(oid order by conname) from pg_catalog.pg_constraint
       where conrelid in ('public.market_candles'::regclass,
                          'public.market_candle_revisions'::regclass))
     is distinct from (select constraint_oids from replay_baseline) then
    raise exception 'Replay dropped and re-created a candle constraint';
  end if;
  if (select array_agg(oid order by conname) from pg_catalog.pg_constraint
       where conrelid = 'public.data_quality_jobs'::regclass)
     is distinct from (select job_constraint_oids from replay_baseline)
    or not exists (select 1 from public.data_quality_jobs where venue = 'stocks_extended') then
    raise exception 'Replay re-created the audit jobs CHECK or lost an extended-hours job';
  end if;
  if exists (
    select 1 from pg_catalog.pg_constraint
     where conrelid in ('public.market_candles'::regclass,
                        'public.market_candle_revisions'::regclass)
       and contype = 'c' and not convalidated
  ) then
    raise exception 'Replay left a candle constraint unvalidated';
  end if;

  -- The next write to indices/1d records it again; the scanner's own sweep queues series
  -- without a snapshot.
  if exists (
    select 1 from public.market_candle_revisions where venue = 'indices' and interval = '1d'
  ) or exists (select 1 from public.scanner_refresh_queue) then
    raise exception 'Replay seeded again';
  end if;
end
$replay$;

\echo 'market_candles replay test passed'
