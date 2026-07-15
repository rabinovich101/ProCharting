create table if not exists public.scanner_presets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  definition jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint scanner_presets_name_not_blank check (length(trim(name)) > 0),
  constraint scanner_presets_name_length check (char_length(name) <= 80),
  constraint scanner_presets_definition_object check (jsonb_typeof(definition) = 'object')
);

create index if not exists scanner_presets_user_updated_idx
  on public.scanner_presets (user_id, updated_at desc);

create or replace function public.set_scanner_preset_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists set_scanner_presets_updated_at on public.scanner_presets;

create trigger set_scanner_presets_updated_at
before update on public.scanner_presets
for each row
execute function public.set_scanner_preset_updated_at();

alter table public.scanner_presets enable row level security;

grant select, insert, update, delete on public.scanner_presets to authenticated;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'scanner_presets'
      and policyname = 'scanner_presets_select_own'
  ) then
    create policy scanner_presets_select_own
      on public.scanner_presets
      for select
      to authenticated
      using ((select auth.uid()) = user_id);
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'scanner_presets'
      and policyname = 'scanner_presets_insert_own'
  ) then
    create policy scanner_presets_insert_own
      on public.scanner_presets
      for insert
      to authenticated
      with check ((select auth.uid()) = user_id);
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'scanner_presets'
      and policyname = 'scanner_presets_update_own'
  ) then
    create policy scanner_presets_update_own
      on public.scanner_presets
      for update
      to authenticated
      using ((select auth.uid()) = user_id)
      with check ((select auth.uid()) = user_id);
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'scanner_presets'
      and policyname = 'scanner_presets_delete_own'
  ) then
    create policy scanner_presets_delete_own
      on public.scanner_presets
      for delete
      to authenticated
      using ((select auth.uid()) = user_id);
  end if;
end $$;
