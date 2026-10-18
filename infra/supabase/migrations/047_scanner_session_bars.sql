-- The forming daily bar of every US listing the scanner holds, 15 minutes delayed, from the
-- TradingView scan the scanner's leader already polls. It lets /scanner show today's session for
-- stocks nobody charts, whose lake series end at the previous close until the nightly sweep.
--
-- It is not lake data. The scanner appends a bar to a daily read only while the lake holds the
-- provider's previous session and nothing on or after the bar's New York date
-- (`sessionBarFoldsOver` in packages/scanner-core), so any stored row for that session wins, a series
-- that stopped days ago never takes one, and a bar older than four days is ignored. Nothing here is
-- ever written to market_candles. Design: docs/reviews/2026-10-18-scanner-intraday-forming-bar.md.
--
-- One row per symbol, rewritten only when the bar changes. During a session most rows change every
-- minute, so pages keep room for a new generation (HOT updates) and the table has no secondary
-- index, as scanner_fundamentals (039).
--
-- Replay-safe: `create table if not exists`, and the grants below are idempotent.

create table if not exists public.scanner_session_bars (
  symbol text not null,
  -- The session's 09:30 New York open in epoch milliseconds, the key the lake uses for that day.
  time bigint not null,
  -- The provider's daily bar before it, same keying: the session the stored series must hold.
  previous_time bigint not null,
  open double precision not null,
  high double precision not null,
  low double precision not null,
  close double precision not null,
  volume double precision not null,
  fetched_at timestamptz not null default now(),

  constraint scanner_session_bars_pk primary key (symbol),
  constraint scanner_session_bars_times check (previous_time > 0 and previous_time < time),
  constraint scanner_session_bars_prices check (
    open > 0 and high > 0 and low > 0 and close > 0
    and high >= greatest(open, close, low) and low <= least(open, close, high)
  ),
  constraint scanner_session_bars_volume check (volume >= 0)
) with (fillfactor = 50);

comment on table public.scanner_session_bars is
  'Delayed forming daily bars for the scanner; never lake data. See docs/architecture/scanner-engine.md.';

alter table public.scanner_session_bars enable row level security;

revoke all on public.scanner_session_bars from public;
revoke all on public.scanner_session_bars from anon;
revoke all on public.scanner_session_bars from authenticated;

grant select, insert, update, delete on public.scanner_session_bars to service_role;
