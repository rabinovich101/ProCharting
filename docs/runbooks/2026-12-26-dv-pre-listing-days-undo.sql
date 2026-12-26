-- OWNER-RUN. Undoes 2026-12-26-dv-pre-listing-days.sql: puts DV's 185 days, the opens it corrected and
-- the series' `oldest_time` back from public.market_candles_quarantine.
--
-- 1. Dry run (prints the counts, changes nothing):
--      ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q' < docs/runbooks/2026-12-26-dv-pre-listing-days-undo.sql
-- 2. Apply:
--      ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q -v apply=1' < docs/runbooks/2026-12-26-dv-pre-listing-days-undo.sql
-- A second run stops at the check.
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
  kept bigint;
begin
  select count(*) into kept from public.market_candles_quarantine
   where venue = 'stocks' and symbol = 'DV' and interval = '1d'
     and quarantine_reason = 'before the listing, source alpaca_sip';
  if kept <> 185 then
    raise exception 'The quarantine table holds % of the 185 days', kept;
  end if;
end $$;

with restored as (
  insert into public.market_candles
    (venue, symbol, interval, time, open, high, low, close, volume, ingested_at, source_provider)
  select venue, symbol, interval, time, open, high, low, close, volume, ingested_at,
         split_part(quarantine_reason, 'source ', 2)
    from public.market_candles_quarantine
   where venue = 'stocks' and symbol = 'DV' and interval = '1d'
     and quarantine_reason = 'before the listing, source alpaca_sip'
  on conflict (venue, symbol, interval, time) do nothing
  returning 1
)
select 'restored' as step, count(*) as days from restored;

-- Only a bar that is still the corrected one.
with reopened as (
  update public.market_candles as candle set open = kept.open
    from public.market_candles_quarantine as kept
   where kept.venue = 'stocks' and kept.symbol = 'DV'
     and kept.quarantine_reason = 'opened before the listing, source alpaca_sip'
     and candle.venue = kept.venue and candle.symbol = kept.symbol
     and candle.interval = kept.interval and candle.time = kept.time
     and candle.open = 35 and candle.high = kept.high and candle.low = kept.low
     and candle.close = kept.close and candle.volume = kept.volume
  returning candle.interval, candle.open
)
select 'reopened' as step, reopened.* from reopened order by interval;

with moved as (
  update public.market_ingestion_state set oldest_time = 1595856600000, updated_at = now()
   where venue = 'stocks' and symbol = 'DV' and interval = '1d' and oldest_time = 1619011800000
  returning 1
)
select 'oldest_time' as step, count(*) as series from moved;

delete from public.market_candles_quarantine
 where venue = 'stocks' and symbol = 'DV'
   and quarantine_reason in ('before the listing, source alpaca_sip',
                             'opened before the listing, source alpaca_sip');

\if :is_apply_confirmed
commit;
\echo Applied.
\else
rollback;
\echo Dry run, nothing changed.
\endif
