-- Raise the durable backtest ceiling to the ProScript runtime's existing
-- 100,000-candle safety limit. A versioned constraint name lets readiness reject
-- service/schema drift without depending on PostgreSQL's expression formatting.

alter table public.strategy_backtest_runs
  drop constraint if exists strategy_backtest_runs_bars;

alter table public.strategy_backtest_runs
  drop constraint if exists strategy_backtest_runs_bars_v2;

alter table public.strategy_backtest_runs
  add constraint strategy_backtest_runs_bars_v2
  check (requested_bars between 2 and 100000);
