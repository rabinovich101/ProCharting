-- Durable, cache-only strategy backtests. Runs freeze their strategy, time
-- window, universe version, and ordered target list before a worker claims
-- them. Compact per-symbol metrics make full-US runs resumable without storing
-- candles, indicator series, trades, or equity curves.

create table if not exists public.strategy_backtest_runs (
  id uuid primary key,
  scope text not null,
  status text not null default 'queued',
  strategy_source text not null,
  strategy_hash text not null,
  engine_version text not null,
  timeframe text not null,
  requested_bars integer not null,
  as_of bigint not null,
  universe_version text not null,
  target_count integer not null,
  completed_count integer not null default 0,
  succeeded_count integer not null default 0,
  failed_count integer not null default 0,
  summary jsonb,
  error text,
  cancel_requested_at timestamptz,
  lease_owner text,
  lease_expires_at timestamptz,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint strategy_backtest_runs_scope check (scope in ('selected', 'full')),
  constraint strategy_backtest_runs_status check (
    status in ('queued', 'running', 'completed', 'partial', 'cancelled', 'failed')
  ),
  constraint strategy_backtest_runs_timeframe check (
    timeframe in ('1m', '5m', '15m', '30m', '1h', '4h', '8h', '12h', '1d', '1w', '1M')
  ),
  constraint strategy_backtest_runs_full_daily check (scope <> 'full' or timeframe = '1d'),
  constraint strategy_backtest_runs_bars check (requested_bars between 2 and 1000),
  constraint strategy_backtest_runs_as_of check (as_of > 0),
  constraint strategy_backtest_runs_target_count check (target_count > 0),
  constraint strategy_backtest_runs_progress check (
    completed_count >= 0
    and succeeded_count >= 0
    and failed_count >= 0
    and succeeded_count + failed_count = completed_count
    and completed_count <= target_count
  )
);

-- A database constraint, rather than a process-local mutex, keeps this true
-- across multiple service replicas and stale-lease recovery.
create unique index if not exists strategy_backtest_one_active_full_idx
  on public.strategy_backtest_runs (scope)
  where scope = 'full' and status in ('queued', 'running');

create index if not exists strategy_backtest_claim_idx
  on public.strategy_backtest_runs (status, lease_expires_at, created_at);

-- Supports the worker's bounded terminal-run retention sweep. Active jobs have
-- no completed_at value and are never candidates for deletion.
create index if not exists strategy_backtest_retention_idx
  on public.strategy_backtest_runs (completed_at, id)
  where status in ('completed', 'partial', 'cancelled', 'failed');

create table if not exists public.strategy_backtest_targets (
  run_id uuid not null references public.strategy_backtest_runs(id) on delete cascade,
  ordinal integer not null,
  symbol text not null,
  constraint strategy_backtest_targets_pk primary key (run_id, symbol),
  constraint strategy_backtest_targets_order unique (run_id, ordinal),
  constraint strategy_backtest_targets_ordinal check (ordinal >= 0),
  constraint strategy_backtest_targets_symbol check (symbol ~ '^[A-Z0-9^][A-Z0-9.^-]{0,29}$')
);

create table if not exists public.strategy_backtest_results (
  run_id uuid not null,
  symbol text not null,
  status text not null,
  bars_used integer not null default 0,
  history_start bigint,
  history_end bigint,
  metrics jsonb,
  error text,
  created_at timestamptz not null default now(),
  constraint strategy_backtest_results_pk primary key (run_id, symbol),
  constraint strategy_backtest_results_target_fk
    foreign key (run_id, symbol)
    references public.strategy_backtest_targets(run_id, symbol)
    on delete cascade,
  constraint strategy_backtest_results_status check (status in ('success', 'error')),
  constraint strategy_backtest_results_bars check (bars_used >= 0),
  constraint strategy_backtest_results_shape check (
    (
      status = 'success'
      and metrics is not null
      and error is null
      and bars_used >= 2
      and history_start is not null
      and history_end is not null
    )
    or (
      status = 'error'
      and metrics is null
      and error is not null
    )
  )
);

alter table public.strategy_backtest_runs enable row level security;
alter table public.strategy_backtest_targets enable row level security;
alter table public.strategy_backtest_results enable row level security;

revoke all on public.strategy_backtest_runs from public;
revoke all on public.strategy_backtest_runs from anon;
revoke all on public.strategy_backtest_runs from authenticated;
revoke all on public.strategy_backtest_targets from public;
revoke all on public.strategy_backtest_targets from anon;
revoke all on public.strategy_backtest_targets from authenticated;
revoke all on public.strategy_backtest_results from public;
revoke all on public.strategy_backtest_results from anon;
revoke all on public.strategy_backtest_results from authenticated;

grant select, insert, update, delete on public.strategy_backtest_runs to service_role;
grant select, insert, update, delete on public.strategy_backtest_targets to service_role;
grant select, insert, update, delete on public.strategy_backtest_results to service_role;
