-- A split changes the basis of the entire symbol, not just the recent candle tail.
create table if not exists public.stock_adjustment_state (
  symbol text primary key,
  signature text,
  split_events jsonb not null default '[]'::jsonb,
  epoch bigint not null default 0 check (epoch >= 0),
  checked_at timestamptz,
  pending boolean not null default false,
  lease_token text,
  lease_expires_at timestamptz
);

create table if not exists public.stock_adjustment_audit (
  id bigint generated always as identity primary key,
  symbol text not null,
  epoch bigint not null,
  interval text not null,
  signature text not null,
  replacements jsonb not null,
  repaired_at timestamptz not null default clock_timestamp()
);

alter table public.stock_adjustment_state enable row level security;
alter table public.stock_adjustment_audit enable row level security;
revoke all on public.stock_adjustment_state from anon, authenticated;
revoke all on public.stock_adjustment_audit from anon, authenticated;
grant all on public.stock_adjustment_state to service_role;
grant all on public.stock_adjustment_audit to service_role;
grant usage, select on sequence public.stock_adjustment_audit_id_seq to service_role;
