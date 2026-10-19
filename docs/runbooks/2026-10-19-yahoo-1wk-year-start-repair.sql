-- POST-DEPLOY PROPOSAL for the Yahoo 1wk year-start grid fix. Run only after market-data and
-- data-quality run a release with both #654 (1wk `period1` on a UTC Monday) and the year-start
-- listing regrid (`readYearStartListingWeek`). Before that, a restarted cycle writes the same Jan 1
-- grid again.
--
-- Yahoo keys every row of a 1wk response at Jan 1's weekday when its grid starts between Jan 1 and
-- the day before the year's first Monday (UTC): a `period1` there, `period1=0` (1970-01-01, a
-- Thursday), or a listing whose first trade is in that week. Each row holds the 7 days from that
-- weekday, and the lake stored them over the Monday rows. Measured 2026-10-19 (todo.md):
--   - History audits since 10-17 started their first window at 2016-01-01..03 (3,942.4 days back,
--     which stops at 2026-10-20 09:36Z). Of 150 sampled stocks first stored before 2016-01-04,
--     31 hold 15,080 Friday rows: 2016-01-08..2020-07-24 with a SIP rebuild after that, through
--     2026 without one (OTC names, ^GSPC). That is about 2,100 series and 1M rows. A window that
--     ends unresolved logs no fetch window (TSLA, UBS, VZ, WMT), so only 3,573 are logged.
--     The epoch and listing windows recur every cycle until deploy.
--   - 28 stocks, ^GSPC and the bonds ^FVX, ^IRX and ^TNX hold 144 Thursday rows from 1970-01-01
--     to 1972-10; ^N225 holds Tokyo Thursday rows over the same years.
--   - No SIP rebuild covers the other venues, so their 2016 rows run through 2026: ^GSPC 559,
--     RB=F 559 and DX-Y.NYB 562 Friday rows.
--   - 93 listings whose first trade is in a year-start week (ABBV, ^DJI, the January ETFs, and
--     names whose Yahoo history starts 1980-01-02 such as LUV, PEG, UNP) hold 23,715 rows on the
--     Jan 1 grid.
--
-- Pass A, step 1, sets the 1w history job of every series these can reach to cursor
-- 2026-10-13T00:00Z (1791849600000) at the head of the due queue (next_check_at = epoch).
--   - planCandleAuditWindow then audits 2015-12-27T14:24Z..2026-10-13 first (512 weeks x 1.1 =
--     340,623,360,000 ms; any cursor after 2026-10-13T14:36Z starts after 2015-12-28).
--   - That one window refetches every 2016-class week through the fixed request. Each Monday row
--     deletes the stale row of its UTC week (db.ts), the two boundary weeks of 2015-12-28 and
--     2016-01-04 included. A post-2016 year-start listing gets its listing week from its daily
--     bars. Weeks after 2026-10-13 belong to the tail audit.
--   - The window writes even when it ends unresolved: only a concurrent change rolls back. About
--     2,270 of these jobs (TSLA, UBS, VZ, WMT among them) are unresolved on one row and retry the
--     same window. With cursor = null, a retry after 2026-10-20 would start after 2016-01-04 and
--     miss the boundary weeks.
--   - The rest of the cycle walks back at the backlog's pace, about one window per series every
--     five days. It writes only data_quality_jobs, never a job another worker holds. The set
--     includes series the windows reached harmlessly (listed after 2016-01-04).
--
-- Pass A, step 2, deletes the 32 Thursday rows keyed 1970-01-01 at New York midnight (05:00Z: 28
-- stocks and ^GSPC) or Chicago midnight (06:00Z: ^FVX, ^IRX, ^TNX). Their Monday week starts
-- 1969-12-29, a key the lake cannot hold (`time > 0`), so no refetch replaces them. Each holds
-- 1970-01-01..07, which no calendar week is. ^N225's Tokyo Thursday rows need no delete: each lies
-- in the UTC week of a Monday-in-Tokyo row the refetch writes.
--
-- Pass B (`-v deep=1`) moves the 1970 class and the pre-2016 year-start listings straight to the
-- window holding their damage, unless their job has walked past it. It moves a job only after
-- pass A's window has run for it (`next_check_at` is no longer the epoch; every completed run,
-- failed ones included, reschedules it): many of these series also hold 2016-class rows that only
-- pass A's window heals. At about 5,000 1w history checks a day, pass A takes 2-3 days to drain,
-- so run pass B after pass A, and rerun it until it moves 0 jobs.
--   - 1970 class: cursor 1973-01-01, which audits 1 ms..1973-01-01.
--   - Listings: a window that starts a week before the stored Jan 1 key, so the regrid and the
--     listing-week fold run.
--   - A stuck job never walks that far: 7 of the 33 (AA, BA, CNP, ^GSPC, JNJ, XOM, XRX) and 8 of
--     the 61 listings (AVHNF, CGLD, CHUC, CLTFF, LUV, SURRY, UNP, VWAGY) were unresolved on
--     2026-10-19.
--
-- Dry run (prints the counts, rolls back), then apply:
--   ssh procharts 'cd /home/ooo/procharts-supabase/runtime && docker compose exec -T db psql -U postgres -d postgres -q' < docs/runbooks/2026-10-19-yahoo-1wk-year-start-repair.sql
--   ssh procharts 'cd /home/ooo/procharts-supabase/runtime && docker compose exec -T db psql -U postgres -d postgres -q -v apply=1' < docs/runbooks/2026-10-19-yahoo-1wk-year-start-repair.sql
-- Pass B: the same two commands with `-v deep=1` added. It also prints how many deep-class jobs
-- still wait for pass A.
-- Expected 2026-10-19 12:00Z: pass A resets 13,538 jobs (13,493 stocks, 11 indices, 9 bonds, 18
-- commodities, 7 forex) and deletes 32 rows (28 stocks, 1 index, 3 bonds); pass B moves at most
-- 94 jobs (88 stocks, 3 indices, 3 bonds) over its reruns.
-- Re-run docs/runbooks/yahoo-1wk-year-start-census.sql after pass B's windows have run, and again
-- when the cycles finish.
\set ON_ERROR_STOP on
begin;
set local statement_timeout = '110s';
set local lock_timeout = '3s';

\if :{?deep}
-- deep:begin
with deep as (
  select venue, symbol,
         case when oldest_time < 365 * 86400000::bigint then 94694400000
              else oldest_time + 340623360000 - 7 * 86400000 end as cursor_at
    from public.market_ingestion_state
   where interval = '1w' and venue in ('stocks', 'indices', 'bonds', 'commodities', 'forex')
     and (oldest_time < 365 * 86400000::bigint
       or (oldest_time < 1451883600000
           and to_char(timezone('America/New_York', to_timestamp(oldest_time / 1000.0)), 'MM-DD HH24:MI') = '01-01 00:00'
           and extract(dow from timezone('America/New_York', to_timestamp(oldest_time / 1000.0))) <> 1))
),
moved as (
  update public.data_quality_jobs as job
     set cursor = deep.cursor_at,
         next_check_at = to_timestamp(0)
    from deep
   where job.venue = deep.venue
     and job.symbol = deep.symbol
     and job.interval = '1w'
     and job.mode = 'history'
     and (job.cursor is null or job.cursor > deep.cursor_at)
     and job.next_check_at <> to_timestamp(0)
     and (job.locked_until is null or job.locked_until <= now())
  returning job.venue
)
select 'deep' as step, venue, count(*) as rows from moved group by 1, 2 order by 2;
with deep as (
  select venue, symbol,
         case when oldest_time < 365 * 86400000::bigint then 94694400000
              else oldest_time + 340623360000 - 7 * 86400000 end as cursor_at
    from public.market_ingestion_state
   where interval = '1w' and venue in ('stocks', 'indices', 'bonds', 'commodities', 'forex')
     and (oldest_time < 365 * 86400000::bigint
       or (oldest_time < 1451883600000
           and to_char(timezone('America/New_York', to_timestamp(oldest_time / 1000.0)), 'MM-DD HH24:MI') = '01-01 00:00'
           and extract(dow from timezone('America/New_York', to_timestamp(oldest_time / 1000.0))) <> 1))
)
select 'waiting for pass A' as step, count(*) as rows
  from public.data_quality_jobs as job
  join deep on deep.venue = job.venue and deep.symbol = job.symbol
 where job.interval = '1w' and job.mode = 'history' and job.next_check_at = to_timestamp(0)
   and (job.cursor is null or job.cursor > deep.cursor_at);
-- deep:end
\else
-- reset:begin
with affected as (
  -- Stored history before 2016-01-04: a 2016-01-01..03 or epoch `period1` reached it. A sample of
  -- 200 series first stored later found no off-grid row.
  select venue, symbol from public.market_ingestion_state
   where interval = '1w' and venue in ('stocks', 'indices', 'bonds', 'commodities', 'forex') and oldest_time < 1451883600000
  union
  -- A logged Yahoo 1w request whose start was at the epoch or in a year-start partial week (UTC).
  select distinct venue, symbol from public.market_fetch_windows
   where interval = '1w' and provider = 'yahoo' and venue in ('stocks', 'indices', 'bonds', 'commodities', 'forex')
     and (window_start <= 1000
       or (extract(month from timezone('UTC', to_timestamp(window_start / 1000.0))) = 1
           and extract(day from timezone('UTC', to_timestamp(window_start / 1000.0)))
             < 1 + ((8 - extract(dow from make_date(
                 extract(year from timezone('UTC', to_timestamp(window_start / 1000.0)))::int, 1, 1))::int) % 7)))
  union
  -- A series first stored at a Jan 1 key that is not a Monday: a listing in a year-start week.
  select venue, symbol from public.market_ingestion_state
   where interval = '1w' and venue in ('stocks', 'indices', 'bonds', 'commodities', 'forex')
     and to_char(timezone('America/New_York', to_timestamp(oldest_time / 1000.0)), 'MM-DD HH24:MI') = '01-01 00:00'
     and extract(dow from timezone('America/New_York', to_timestamp(oldest_time / 1000.0))) <> 1
),
reset as (
  update public.data_quality_jobs as job
     set cursor = 1791849600000,
         next_check_at = to_timestamp(0)
    from affected
   where job.venue = affected.venue
     and job.symbol = affected.symbol
     and job.interval = '1w'
     and job.mode = 'history'
     and (job.locked_until is null or job.locked_until <= now())
  returning job.venue
)
select 'reset' as step, venue, count(*) as rows from reset group by 1, 2 order by 2;
-- reset:end

-- delete:begin
with deleted as (
  delete from public.market_candles as candle
   using public.market_ingestion_state as state
   where state.interval = '1w'
     and state.venue in ('stocks', 'indices', 'bonds', 'commodities', 'forex')
     and state.oldest_time in (18000000, 21600000)
     and candle.venue = state.venue
     and candle.symbol = state.symbol
     and candle.interval = '1w'
     and candle.time = state.oldest_time
     and candle.source_provider = 'yahoo'
  returning candle.venue
)
select 'delete' as step, venue, count(*) as rows from deleted group by 1, 2 order by 2;
-- delete:end
\endif

\if :{?apply}
commit;
\else
rollback;
\endif
