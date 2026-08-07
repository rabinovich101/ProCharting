-- Full-universe strategy runs use the same validated interval set as selected
-- runs. The worker remains cache-only and enforces 90% requested-bar coverage
-- per symbol, so allowing additional intervals does not trigger upstream fanout
-- or silently compare materially shorter histories.

alter table public.strategy_backtest_runs
  drop constraint if exists strategy_backtest_runs_full_daily;
