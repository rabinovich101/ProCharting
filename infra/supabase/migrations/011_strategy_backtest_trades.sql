-- Durable, paginated closed-trade ledger for strategy backtests. Each payload
-- belongs to one per-symbol result, so normal run-retention deletes
-- cascade through results without a separate cleanup path.

begin;

create table if not exists public.strategy_backtest_trades (
  run_id uuid not null,
  symbol text not null,
  trade_ordinal integer not null,
  trade jsonb not null,
  constraint strategy_backtest_trades_pk primary key (run_id, symbol, trade_ordinal),
  constraint strategy_backtest_trades_result_fk
    foreign key (run_id, symbol)
    references public.strategy_backtest_results(run_id, symbol)
    on delete cascade,
  constraint strategy_backtest_trades_ordinal check (trade_ordinal >= 0),
  constraint strategy_backtest_trades_payload check (jsonb_typeof(trade) = 'object')
);

comment on column public.strategy_backtest_trades.trade is
  'Compact serialized closed-trade payload produced by the strategy engine.';

alter table public.strategy_backtest_trades enable row level security;

revoke all on public.strategy_backtest_trades from public;
revoke all on public.strategy_backtest_trades from anon;
revoke all on public.strategy_backtest_trades from authenticated;

grant select, insert, update, delete on public.strategy_backtest_trades to service_role;

commit;
