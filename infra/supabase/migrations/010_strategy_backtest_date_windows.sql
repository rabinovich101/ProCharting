-- Optional UTC date window for durable strategy backtests. `start_time` is the
-- inclusive first UTC midnight and `end_before` is the exclusive midnight
-- after the selected Through date. `as_of` remains the independently frozen
-- completed-candle cutoff. Both null preserves legacy latest-N-bars behavior.

begin;

alter table public.strategy_backtest_runs
  add column if not exists start_time bigint,
  add column if not exists end_before bigint;

do $$
begin
  if not exists (
    select 1
      from pg_catalog.pg_constraint
     where conrelid = 'public.strategy_backtest_runs'::regclass
       and conname = 'strategy_backtest_runs_date_window'
  ) then
    alter table public.strategy_backtest_runs
      add constraint strategy_backtest_runs_date_window check (
        (start_time is null and end_before is null)
        or (
          start_time is not null
          and end_before is not null
          and start_time > 0
          and mod(start_time, 86400000) = 0
          and end_before > start_time
          and mod(end_before, 86400000) = 0
          and start_time < as_of
        )
      );
  end if;
end
$$;

commit;
