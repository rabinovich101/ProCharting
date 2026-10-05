-- Dedicated read-only observability credentials, managed by the independent admin session.
-- The application uses the service role; ordinary Supabase users have no table access.
create table if not exists public.health_api_tokens (
  id uuid primary key,
  name text not null check (char_length(name) between 1 and 80),
  prefix text not null,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_used_at timestamptz,
  revoked_at timestamptz,
  check (expires_at > created_at)
);

alter table public.health_api_tokens enable row level security;
revoke all on table public.health_api_tokens from public, anon, authenticated, service_role;
grant select, insert, update on table public.health_api_tokens to service_role;

comment on table public.health_api_tokens is
  'Admin-managed health/log API credentials. Only SHA-256 token digests are stored; no account access or mutation scopes.';

notify pgrst, 'reload schema';
