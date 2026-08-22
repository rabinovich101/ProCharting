-- Keep live-tail refresh ownership separate from durable provider fetch evidence.
-- All columns are nullable so this migration is non-destructive for existing rows.

alter table public.market_fetch_windows
  add column if not exists claim_token text,
  add column if not exists claim_bucket_start bigint,
  add column if not exists claim_expires_at timestamptz;

create index if not exists market_fetch_windows_active_claim_idx
  on public.market_fetch_windows (claim_expires_at)
  where claim_token is not null;

comment on column public.market_fetch_windows.claim_token is
  'Opaque owner token for an in-progress live-tail refresh; null when unclaimed.';
comment on column public.market_fetch_windows.claim_bucket_start is
  'Epoch-millisecond wall-clock bucket most recently claimed or completed.';
comment on column public.market_fetch_windows.claim_expires_at is
  'Database-clock lease expiry for the current claim; null when unclaimed.';

-- Release and completion use owner-conditional UPDATE statements. DELETE remains
-- intentionally ungranted so provider evidence cannot be removed by the service.
grant select, insert, update on public.market_fetch_windows to service_role;
