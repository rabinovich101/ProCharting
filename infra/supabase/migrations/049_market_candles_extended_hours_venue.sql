-- Admit `stocks_extended` into the candle lake: a US stock's extended-hours intraday series
-- (04:00-20:00 New York, pre-market + regular + post-market), stored apart from its regular-
-- session series in `stocks` because the two disagree on every bar that straddles the open.
--
-- Apply BEFORE deploying the market-data build that writes the venue: both CHECKs reject its rows
-- until this lands. market_candle_revisions widens with market_candles because
-- bump_market_candle_revisions (018) writes the venue there inside the candle write's own
-- statement, so a narrower list there rolls the candle write back.
--
-- The scanner queue triggers, the session census and breadth keep their own venue lists, so they
-- never see the new venue. The data-quality audit does, once 050 admits it to its jobs.
--
-- Unlike 026, the widening and the validation are separate transactions. ADD ... NOT VALID takes
-- ACCESS EXCLUSIVE for a catalog update only, under a lock timeout, so a busy lake fails the deploy
-- quickly instead of queueing every candle read and write behind it. VALIDATE then scans under
-- SHARE UPDATE EXCLUSIVE, which lets reads and writes continue. A replay finds both definitions
-- already widened and changes nothing; VALIDATE of a validated constraint does not scan. 026's own
-- guard (`like '%bonds%'`) keeps the widened definitions, so its replay leaves them alone too.

begin;
set local lock_timeout = '5s';

do $migration$
begin
  if not exists (
    select 1
      from pg_catalog.pg_constraint
     where conrelid = 'public.market_candles'::regclass
       and conname = 'market_candles_venue'
       and pg_catalog.pg_get_constraintdef(oid) like '%stocks_extended%'
  ) then
    alter table public.market_candles drop constraint if exists market_candles_venue;
    alter table public.market_candles
      add constraint market_candles_venue
      check (venue in ('stocks', 'indices', 'forex', 'commodities', 'bonds', 'stocks_extended'))
      not valid;
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_constraint
     where conrelid = 'public.market_candle_revisions'::regclass
       and conname = 'market_candle_revisions_venue'
       and pg_catalog.pg_get_constraintdef(oid) like '%stocks_extended%'
  ) then
    alter table public.market_candle_revisions drop constraint if exists market_candle_revisions_venue;
    alter table public.market_candle_revisions
      add constraint market_candle_revisions_venue
      check (venue in ('stocks', 'indices', 'forex', 'commodities', 'bonds', 'stocks_extended'))
      not valid;
  end if;
end
$migration$;

commit;

set lock_timeout = '5s';

alter table public.market_candles validate constraint market_candles_venue;
alter table public.market_candle_revisions validate constraint market_candle_revisions_venue;
