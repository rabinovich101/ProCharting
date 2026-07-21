create extension if not exists pgcrypto;

create table if not exists public.proscript_indicators (
  id uuid primary key default gen_random_uuid(),
  creator_user_id uuid references auth.users(id) on delete set null,
  title text not null,
  source text not null,
  source_hash text generated always as (encode(digest(source, 'sha256'), 'hex')) stored,
  pane text not null,
  schema_version integer not null default 1,
  created_at timestamptz not null default now(),
  constraint proscript_indicators_title_not_blank check (length(trim(title)) > 0),
  constraint proscript_indicators_title_length check (char_length(title) <= 80),
  constraint proscript_indicators_source_not_blank check (length(trim(source)) > 0),
  constraint proscript_indicators_source_length check (char_length(source) <= 20000),
  constraint proscript_indicators_source_hash_format check (source_hash ~ '^[a-f0-9]{64}$'),
  constraint proscript_indicators_source_unique unique (source_hash),
  constraint proscript_indicators_pane check (pane in ('price', 'oscillator')),
  constraint proscript_indicators_schema_version check (schema_version = 1)
);

create index if not exists proscript_indicators_created_idx
  on public.proscript_indicators (created_at desc);

alter table public.proscript_indicators enable row level security;

revoke all on public.proscript_indicators from public;
revoke all on public.proscript_indicators from anon;
revoke all on public.proscript_indicators from authenticated;
grant select, insert on public.proscript_indicators to service_role;
