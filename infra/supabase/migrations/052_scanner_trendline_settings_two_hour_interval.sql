-- Admit the derived `2h` interval into the Auto Trend Line settings registry, so a two-hour set is
-- registered, swept and maintained on the `2h` rows (051) instead of sharing the `1h` set of the
-- same geometry. A `2h` sweep still queues the `1h` source series: the queue never holds `2h`.
--
-- Same shape as 051: the guard matches the quoted token, because a bare `%2h%` matches `'12h'`.

begin;
set local lock_timeout = '5s';

do $migration$
begin
  if not exists (
    select 1
      from pg_catalog.pg_constraint
     where conrelid = 'public.scanner_trendline_settings'::regclass
       and conname = 'scanner_trendline_settings_interval'
       and pg_catalog.pg_get_constraintdef(oid) like '%''2h''%'
  ) then
    alter table public.scanner_trendline_settings
      drop constraint if exists scanner_trendline_settings_interval;
    alter table public.scanner_trendline_settings
      add constraint scanner_trendline_settings_interval
      check (interval in ('1m', '5m', '15m', '30m', '1h', '2h', '4h', '8h', '12h', '1d', '1w', '1M'))
      not valid;
  end if;
end
$migration$;

commit;

set lock_timeout = '5s';

alter table public.scanner_trendline_settings validate constraint scanner_trendline_settings_interval;
