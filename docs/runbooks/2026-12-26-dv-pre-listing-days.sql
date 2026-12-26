-- OWNER-RUN, POST-DEPLOY. Takes the 185 daily bars out that Alpaca served for DV from before its listing
-- on 2021-04-21, and keeps every one in public.market_candles_quarantine.
--
-- Run it only after market-data and data-quality run a release with `omitPreListingDays`
-- (services/market-data/src/pre-listing.ts). Under the release before it, the next walk or chart request
-- over those days stores them again. The release also has to hold #854: before it, `repair-quarantined`
-- takes the moved rows for broken ones and puts them back. Do not run it while the walks of
-- 2026-12-25-nyse-short-days-reread.sql are under way.
--
-- What happened: Alpaca serves DV from its own first session, 2020-07-27, at 36.90 with volume 0. The lake
-- stored the days on 2026-12-26 at 06:39 UTC. DV first traded on 2021-04-21, at 35. Its month of April 2021
-- was built from the same days earlier and opens at 36.90.
--
-- What it does, in one transaction: checks that DV is in exactly that state, moves the 185 days to the
-- quarantine table, sets the open of a week or month of the listing that opens at 36.90 to the first
-- day's 35 (the old bar goes to the quarantine table), and puts the series' `oldest_time` back to the
-- listing. The candle triggers queue the scanner rows. It touches no audit job and no walk position.
--
-- 1. Dry run (prints the counts, changes nothing):
--      ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q' < docs/runbooks/2026-12-26-dv-pre-listing-days.sql
-- 2. Apply:
--      ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q -v apply=1' < docs/runbooks/2026-12-26-dv-pre-listing-days.sql
-- A second run stops at the check. Undo: 2026-12-26-dv-pre-listing-days-undo.sql.
\set ON_ERROR_STOP on
-- Only `-v apply=1` commits. `:{?apply}` alone is true for any value, `apply=0` included.
\if :{?apply}
  select :'apply' = '1' as is_apply_confirmed \gset
\else
  \set is_apply_confirmed false
\endif
begin;
set local statement_timeout = '30s';
set local lock_timeout = '3s';
-- The lock every writer of weeks and months takes first (`lockPeriodSeries`).
select count(pg_advisory_xact_lock(hashtextextended(series, 0))) as locked_series
  from unnest(array['["stocks","DV","1M"]', '["stocks","DV","1w"]']) as series;

do $$
declare
  listing constant bigint := 1619011800000;
  found text;
begin
  select concat_ws(' ', count(*), min(time), max(time), min(low), max(high), max(volume),
                   string_agg(distinct source_provider, ','))
    into found
    from public.market_candles
   where venue = 'stocks' and symbol = 'DV' and interval = '1d' and time < listing;
  if found is distinct from '185 1595856600000 1618925400000 36.9 36.9 0 alpaca_sip' then
    raise exception 'Not the days this script is for: %', found;
  end if;
  select concat_ws(' ', open, high, low, close, volume) into found
    from public.market_candles
   where venue = 'stocks' and symbol = 'DV' and interval = '1d' and time = listing;
  if found is distinct from '35 38.28 33.04 36 10126634' then
    raise exception 'Not the first day this script is for: %', found;
  end if;
  -- An older week or month, or a confirmed start before the listing, would contradict it.
  if exists (
    select 1 from public.market_candles
     where venue = 'stocks' and symbol = 'DV'
       and ((interval = '1w' and time < 1618790400000) or (interval = '1M' and time < 1617235200000))
  ) or exists (
    select 1 from public.market_ingestion_state
     where venue = 'stocks' and symbol = 'DV' and interval = '1d' and history_start_time < listing
  ) then
    raise exception 'The lake holds something of DV from before its listing';
  end if;
  -- The undo reads the quarantine table, so a row kept there for another reason must not be replaced.
  if exists (
    select 1 from public.market_candles_quarantine
     where venue = 'stocks' and symbol = 'DV' and interval in ('1d', '1w', '1M') and time < 1619827200000
       and quarantine_reason not in ('before the listing, source alpaca_sip',
                                     'opened before the listing, source alpaca_sip')
  ) then
    raise exception 'The quarantine table already holds bars of DV';
  end if;
end $$;

create temporary table false_opens on commit drop as
select candle.* from public.market_candles as candle
 where venue = 'stocks' and symbol = 'DV' and open = 36.9 and source_provider = 'alpaca_sip'
   and ((interval = '1w' and time >= 1618790400000 and time < 1619395200000)
     or (interval = '1M' and time >= 1617235200000 and time < 1619827200000));

insert into public.market_candles_quarantine
  (venue, symbol, interval, time, open, high, low, close, volume, ingested_at, quarantine_reason)
select venue, symbol, interval, time, open, high, low, close, volume, ingested_at,
       'opened before the listing, source ' || source_provider
  from false_opens
on conflict (venue, symbol, interval, time) do update set
  open = excluded.open, high = excluded.high, low = excluded.low, close = excluded.close,
  volume = excluded.volume, ingested_at = excluded.ingested_at,
  quarantine_reason = excluded.quarantine_reason, quarantined_at = now(), repaired_at = null;

with corrected as (
  update public.market_candles as candle set open = 35
    from false_opens as wrong
   where candle.venue = 'stocks' and candle.symbol = 'DV'
     and candle.interval = wrong.interval and candle.time = wrong.time
  returning candle.interval, candle.open, candle.high, candle.low, candle.close
)
select 'corrected' as step, corrected.* from corrected order by interval;

with removed as (
  delete from public.market_candles
   where venue = 'stocks' and symbol = 'DV' and interval = '1d' and time < 1619011800000
  returning *
), kept as (
  insert into public.market_candles_quarantine
    (venue, symbol, interval, time, open, high, low, close, volume, ingested_at, quarantine_reason)
  select venue, symbol, interval, time, open, high, low, close, volume, ingested_at,
         'before the listing, source ' || source_provider
    from removed
  on conflict (venue, symbol, interval, time) do update set
    open = excluded.open, high = excluded.high, low = excluded.low, close = excluded.close,
    volume = excluded.volume, ingested_at = excluded.ingested_at,
    quarantine_reason = excluded.quarantine_reason, quarantined_at = now(), repaired_at = null
  returning 1
)
select 'moved' as step, (select count(*) from removed) as removed, count(*) as kept from kept;

with moved as (
  update public.market_ingestion_state set oldest_time = 1619011800000, updated_at = now()
   where venue = 'stocks' and symbol = 'DV' and interval = '1d' and oldest_time = 1595856600000
  returning 1
)
select 'oldest_time' as step, count(*) as series from moved;

select 'first bars' as step, first_bar.*
  from unnest(array['1d', '1w', '1M']) as series (interval)
 cross join lateral (
   select candle.interval, to_char(to_timestamp(time / 1000) at time zone 'America/New_York', 'YYYY-MM-DD') as day,
          open, high, low, close, volume
     from public.market_candles as candle
    where venue = 'stocks' and symbol = 'DV' and candle.interval = series.interval
    order by time limit 1) as first_bar;

\if :is_apply_confirmed
commit;
\echo Applied.
\else
rollback;
\echo Dry run, nothing changed.
\endif
