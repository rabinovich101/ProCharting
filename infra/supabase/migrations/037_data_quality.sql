-- Durable, resumable provider comparison and scanner readiness supervision.
begin;

alter table public.scanner_metrics add column if not exists source_revision bigint not null default 0;

-- One compact revision per series also inventories externally ingested assets.
create table if not exists public.market_series_revisions (
  venue text not null,
  symbol text not null,
  interval text not null,
  revision bigint not null default 1,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (venue, symbol, interval)
);

create or replace function public.record_market_series_revision() returns trigger language plpgsql as $$
begin
  insert into public.market_series_revisions (venue,symbol,interval,changed_from)
  select venue,symbol,interval,
         case when venue = 'stocks' and interval = '1d' then min(time) end
    from changed_rows group by venue,symbol,interval
  on conflict (venue,symbol,interval) do update set
    revision = public.market_series_revisions.revision + 1, updated_at = clock_timestamp(),
    changed_from = least(public.market_series_revisions.changed_from, excluded.changed_from);
  return null;
end;
$$;
drop trigger if exists market_series_revision_insert on public.market_candles;
create trigger market_series_revision_insert after insert on public.market_candles
  referencing new table as changed_rows for each statement execute function public.record_market_series_revision();
drop trigger if exists market_series_revision_update on public.market_candles;
create trigger market_series_revision_update after update on public.market_candles
  referencing new table as changed_rows for each statement execute function public.record_market_series_revision();
drop trigger if exists market_series_revision_delete on public.market_candles;
create trigger market_series_revision_delete after delete on public.market_candles
  referencing old table as changed_rows for each statement execute function public.record_market_series_revision();
-- Earliest stocks/1d candle time changed since the market-breadth worker last took this series.
-- It follows the trigger DDL so the migration locks market_candles before this table, the order
-- candle writers take them in; the function above resolves the column only when it runs.
alter table public.market_series_revisions add column if not exists changed_from bigint;

-- The trigger DDL holds the candle write lock through this inventory and commit.
-- Walk the primary key once per series instead of scanning every historical bar.
with recursive series as (
  (select venue, symbol, interval from public.market_candles
    order by venue, symbol, interval limit 1)
  union all
  select following.* from series previous cross join lateral (
    select venue, symbol, interval from public.market_candles
    where (venue,symbol,interval) > (previous.venue,previous.symbol,previous.interval)
    order by venue,symbol,interval limit 1
  ) following
)
-- Revision 0 is also what an absent row reads as, and what every snapshot predating this
-- migration carries in source_revision. Seeding 1 would restate the entire scanner universe.
-- It runs only while the table is empty: after the first run the triggers above record every new
-- series, and a replay's walk of a cold lake took minutes on 2026-09-26.
insert into public.market_series_revisions (venue,symbol,interval,revision,updated_at)
select venue,symbol,interval,0,to_timestamp(0) from series
 where not exists (select 1 from public.market_series_revisions)
on conflict do nothing;
-- `on conflict do nothing` deliberately leaves an already-migrated database alone. Restating its
-- rows to 0 would not repair them: the snapshot worker copies `revision` into
-- `scanner_metrics.source_revision`, and a rebuild is not a candle write, so a series the first
-- wave already repaired sits at 1/1 with `updated_at` still at the sentinel. Moving it to 0 makes
-- a converged row stale again and re-fires the restatement this seed exists to avoid.

create table if not exists public.data_quality_jobs (
  venue text not null check (venue in ('stocks','indices','forex','commodities','bonds')),
  symbol text not null,
  interval text not null check (interval in ('1m','5m','15m','30m','1h','4h','8h','12h','1d','1w','1M')),
  mode text not null check (mode in ('tail','history')),
  cursor bigint,
  next_check_at timestamptz not null default now(),
  checked_at timestamptz,
  status text not null default 'pending',
  attempts integer not null default 0,
  lease_token uuid,
  locked_until timestamptz,
  priority_until timestamptz,
  result jsonb not null default '{}',
  primary key (venue, symbol, interval, mode)
);
create index if not exists data_quality_jobs_due_idx
  on public.data_quality_jobs (mode, next_check_at);
create index if not exists data_quality_jobs_priority_idx
  on public.data_quality_jobs (mode, priority_until) where priority_until is not null;
create index if not exists market_fetch_windows_live_claim_idx
  on public.market_fetch_windows (claim_bucket_start) where claim_bucket_start is not null;
-- The scanner audit's partial pass selects series by recency. Without this the recency test is a
-- filter applied after the primary-key scan, so every tick walks the whole key range to fill one
-- page regardless of how little actually changed.
create index if not exists market_series_revisions_updated_idx
  on public.market_series_revisions (updated_at);

create table if not exists public.data_quality_issues (
  issue_key text primary key,
  source text not null check (source in ('candles','scanner','service')),
  kind text not null,
  venue text,
  symbol text,
  interval text,
  status text not null check (status in ('open','resolved')),
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  resolved_at timestamptz,
  occurrences bigint not null default 1,
  details jsonb not null default '{}',
  notified_at timestamptz,
  notification_token uuid,
  notification_locked_until timestamptz
);
create index if not exists data_quality_issues_open_idx
  on public.data_quality_issues (last_seen_at desc) where status = 'open';

create table if not exists public.data_quality_events (
  id bigint generated always as identity primary key,
  issue_key text not null,
  event text not null,
  occurred_at timestamptz not null default now(),
  details jsonb not null default '{}'
);
create index if not exists data_quality_events_time_idx
  on public.data_quality_events (occurred_at desc);

create table if not exists public.data_quality_leases (
  name text primary key,
  locked_until timestamptz not null
);

create table if not exists public.data_quality_github_issues (
  repository text not null,
  group_key text not null,
  issue_number integer not null,
  fingerprint text not null,
  status text not null check (status in ('open','closed')),
  synced_at timestamptz not null default now(),
  primary key (repository, group_key)
);

alter table public.data_quality_jobs enable row level security;
alter table public.data_quality_issues enable row level security;
alter table public.data_quality_events enable row level security;
alter table public.data_quality_leases enable row level security;
alter table public.data_quality_github_issues enable row level security;
alter table public.market_series_revisions enable row level security;
revoke all on public.data_quality_jobs, public.data_quality_issues,
  public.data_quality_events, public.data_quality_leases, public.data_quality_github_issues,
  public.market_series_revisions from public, anon, authenticated;
grant select, insert, update, delete on public.data_quality_jobs, public.data_quality_issues,
  public.data_quality_events, public.data_quality_leases, public.data_quality_github_issues,
  public.market_series_revisions to service_role;
grant usage on sequence public.data_quality_events_id_seq to service_role;

commit;
