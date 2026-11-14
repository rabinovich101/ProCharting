-- Admit the derived `2h` interval into the scanner snapshot.
--
-- The lake stores no two-hour candles. The scanner derives a `2h` row from a US stock's `1h` series,
-- regrouped into bars anchored at the 09:30 New York open (09:30, 11:30, 13:30 and a short 15:30
-- bar), and the `1h` refresh job writes it beside the `1h` row. The refresh queue and the candle
-- tables never hold `2h`, so their CHECKs keep their lists.
--
-- Apply BEFORE deploying the scanner build that writes `2h` rows: it upserts the `1h` and `2h` rows
-- in one statement, so a narrower CHECK would roll back the `1h` rows as well.
--
-- Same shape as 049: ADD ... NOT VALID under a lock timeout, then VALIDATE in its own statement,
-- which scans under SHARE UPDATE EXCLUSIVE and lets reads and writes continue. The guard matches
-- the quoted token: a bare `%2h%` already matches `'12h'` and would skip the widening forever.

begin;
set local lock_timeout = '5s';

do $migration$
begin
  if not exists (
    select 1
      from pg_catalog.pg_constraint
     where conrelid = 'public.scanner_metrics'::regclass
       and conname = 'scanner_metrics_interval'
       and pg_catalog.pg_get_constraintdef(oid) like '%''2h''%'
  ) then
    alter table public.scanner_metrics drop constraint if exists scanner_metrics_interval;
    alter table public.scanner_metrics
      add constraint scanner_metrics_interval
      check (interval in ('1m', '5m', '15m', '30m', '1h', '2h', '4h', '8h', '12h', '1d', '1w', '1M'))
      not valid;
  end if;
end
$migration$;

commit;

set lock_timeout = '5s';

alter table public.scanner_metrics validate constraint scanner_metrics_interval;
