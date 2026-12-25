-- READ-ONLY census of the `legacy` bars of stocks, `30m` to `12h`, at times the regular session has no
-- bar for. See "Known gaps" in docs/architecture/market-data-lake.md.
--
--   ssh -o BatchMode=yes procharts 'docker exec -i supabase-db psql -U postgres -d postgres -X -q -f -' \
--     < docs/runbooks/stock-off-grid-legacy-bars-census.sql > stock-off-grid-census.csv
--
-- It stops at once during US market hours and the nightly sweep (21:30 to 00:10 UTC). Every candle is
-- read by primary key, five series a statement; part 1 prints the plan of that statement. On 2026-12-23
-- a count over 191 whole `30m` series took 60 s.
--
-- On 2026-12-25 its statement was run for the 20 series that hold such bars, not for all of about 1,080: an index-only read of
-- market_candles_venue_interval_time_idx found them by their times first, in two and a half minutes.
-- 2026-12-25-off-grid-legacy-bars-quarantine.sql takes the bars out.
--
-- The regular grid, as `aggregateSessionBoundCandles` in services/market-data/src/upstream/stocks.ts keys
-- it: `30m` and `1h` count from 09:30 New York, `4h` to `12h` from midnight UTC, and a bar must share
-- time with 09:30 to 16:00 on a weekday. Bars after an early close count as on the grid: they belong to
-- 2026-12-23-early-close-bars-quarantine.sql.
--
-- Columns of part 3, one line per series that holds a `legacy` bar or any bar off the grid:
--   removable      `legacy` bars off the grid on a day with an `alpaca_sip` bar on it in the same series
--   removable_flat those of them with one price and no volume, the kind migration 025 can put back
--   scanner_tail   those of them among the newest bars the scanner reads (4,004 of `1h`, 1,000 of others)
--   first, last, clock_times   when the removable ones start, New York
--   kept           `legacy` bars off the grid on any other day: nothing would replace them
--   last_written   newest ingested_at of a `legacy` bar off the grid. `legacy` is the column's default, so
--                  a recent date means something still writes such bars without naming a source.
--   other_sources  bars off the grid from another source
--   legacy_on_grid `legacy` bars at regular times, which the history walks replace
set default_transaction_read_only = on;
set statement_timeout = '60s';
set lock_timeout = '3s';
set enable_seqscan = off;
set plan_cache_mode = force_custom_plan;
\set ON_ERROR_STOP on
\pset format csv
\pset pager off

select (extract(isodow from now() at time zone 'America/New_York') < 6
        and (now() at time zone 'America/New_York')::time between '09:30' and '16:00')
    or (now() at time zone 'UTC')::time not between '00:10' and '21:30' as is_busy \gset
\if :is_busy
\echo 'Not now: US market hours or the nightly sweep. Nothing was read.'
\quit
\endif

\set new_york 'to_timestamp(time / 1000) at time zone ''America/New_York'''
\set on_grid '(time % length_ms = phase_ms and extract(isodow from new_york) < 6 and new_york < new_york::date + time ''16:00'' and new_york + length_ms * interval ''1 ms'' > new_york::date + time ''09:30'')'
\set lengths '(values (''30m'', 1800000, 0), (''1h'', 3600000, 1800000), (''4h'', 14400000, 0), (''8h'', 28800000, 0), (''12h'', 43200000, 0)) as grid(interval, length_ms, phase_ms)'

prepare off_grid(text, text[]) as
with bars as (
  select candle.*, grid.*, :new_york as new_york
    from :lengths
   cross join unnest($2) as series(series_symbol)
   cross join lateral (
     select symbol, time, source_provider, ingested_at,
            volume = 0 and open = high and open = low and open = close as is_flat
       from public.market_candles
      where venue = 'stocks' and symbol = series.series_symbol and interval = $1
   ) as candle
   where grid.interval = $1
), placed as (
  select *, :on_grid as on_grid, row_number() over (partition by symbol order by time desc) as place
    from bars
), judged as (
  select *,
         source_provider = 'legacy' and not on_grid as is_stray,
         bool_or(on_grid and source_provider = 'alpaca_sip')
           over (partition by symbol, new_york::date) as has_sip
    from placed
)
select interval, symbol, count(*) as bars,
       count(*) filter (where is_stray and has_sip) as removable,
       count(*) filter (where is_stray and has_sip and is_flat) as removable_flat,
       count(*) filter (where is_stray and has_sip
         and place <= case interval when '1h' then 4004 else 1000 end) as scanner_tail,
       min(new_york) filter (where is_stray and has_sip) as first,
       max(new_york) filter (where is_stray and has_sip) as last,
       string_agg(distinct to_char(new_york, 'HH24:MI'), ' ') filter (where is_stray and has_sip) as clock_times,
       count(*) filter (where is_stray and not has_sip) as kept,
       max(ingested_at) filter (where is_stray) as last_written,
       count(*) filter (where not on_grid and source_provider <> 'legacy') as other_sources,
       count(*) filter (where on_grid and source_provider = 'legacy') as legacy_on_grid
  from judged
 group by interval, symbol
having bool_or(source_provider = 'legacy' or not on_grid)
 order by symbol;

\echo '# 1. Plan of one read. It must read market_candles through market_candles_pk, not "Seq Scan".'
explain (costs off) execute off_grid('1h', array['LMT', 'VSH']);

\echo '# 2. Series of stocks in the lake.'
select interval, count(*) as series
  from public.market_series_revisions
 where venue = 'stocks' and interval in ('30m', '1h', '4h', '8h', '12h')
 group by interval order by interval;

\echo '# 3. Series with legacy bars, or with bars off the grid.'
\echo 'interval,symbol,bars,removable,removable_flat,scanner_tail,first,last,clock_times,kept,last_written,other_sources,legacy_on_grid'
\pset tuples_only on
select format('execute off_grid(%L, %L)', interval, array_agg(symbol order by symbol))
  from (
    select interval, symbol, (row_number() over (partition by interval order by symbol) - 1) / 5 as batch
      from public.market_series_revisions
     where venue = 'stocks' and interval in ('30m', '1h', '4h', '8h', '12h')
  ) as numbered
 group by interval, batch order by interval, batch
\gexec
\pset tuples_only off

-- 025 runs again when its own file changes or a deploy is forced; it is the only file of its phase.
\echo '# 4. Copies migration 025 holds of bars off the grid. Run again, it puts poll_cluster back, and'
\echo '#    rechecked while the series has a bar with a range at the same minute of the hour.'
with copies as (
  select audit.*, grid.length_ms, grid.phase_ms, :new_york as new_york
    from public.market_candles_intraday_quote_audit as audit
    join :lengths on grid.interval = audit.interval
   where audit.venue = 'stocks'
)
select interval, symbol, source_provider, count(*) as copies,
       count(*) filter (where artifact_reason = 'poll_cluster'
         and time % interval_ms = any(canonical_phases)) as poll_cluster,
       count(*) filter (where phase_recheck_required) as rechecked
  from copies
 where not :on_grid
 group by interval, symbol, source_provider order by interval, symbol, source_provider;

\echo '# 5. History walks of the stocks reported on 2026-12-23. The cursor is how far back a walk is.'
select symbol, interval, status, attempts, to_timestamp(cursor / 1000) as cursor, checked_at,
       coalesce(priority_until > now(), false) as is_prioritized
  from public.data_quality_jobs
 where venue = 'stocks' and symbol in ('LMT', 'SMCI', 'VSH') and mode = 'history'
   and interval in ('30m', '1h', '4h', '8h', '12h')
 order by symbol, interval;

\echo '# 6. Live alerts on a drawn line. The service counts the bars between the points of the line.'
select definition ->> 'symbol' as symbol, definition ->> 'interval' as interval, count(*) as alerts
  from public.chart_alerts
 where deleted_at is null and not paused and definition ->> 'symbol' like 'STOCK:%'
   and definition ->> 'interval' in ('30m', '1h', '4h', '8h', '12h')
   and definition @? '$.conditions[*].** ? (@.kind == "drawing")'
 group by 1, 2 order by 1, 2;
