-- One atomic snapshot preserves list ordering, sections and active selection across clients.
create table if not exists public.user_watchlists (
  user_id uuid primary key references auth.users(id) on delete cascade,
  lists jsonb not null default '[]'::jsonb,
  active_id text,
  updated_at timestamptz not null default now(),
  constraint user_watchlists_lists_array check (jsonb_typeof(lists) = 'array')
);

create or replace function public.set_user_watchlists_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists set_user_watchlists_updated_at on public.user_watchlists;
create trigger set_user_watchlists_updated_at
before update on public.user_watchlists
for each row execute function public.set_user_watchlists_updated_at();

alter table public.user_watchlists enable row level security;
grant select, insert, update, delete on public.user_watchlists to authenticated;

drop policy if exists user_watchlists_select_own on public.user_watchlists;
create policy user_watchlists_select_own on public.user_watchlists
for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists user_watchlists_insert_own on public.user_watchlists;
create policy user_watchlists_insert_own on public.user_watchlists
for insert to authenticated with check ((select auth.uid()) = user_id);

drop policy if exists user_watchlists_update_own on public.user_watchlists;
create policy user_watchlists_update_own on public.user_watchlists
for update to authenticated using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

drop policy if exists user_watchlists_delete_own on public.user_watchlists;
create policy user_watchlists_delete_own on public.user_watchlists
for delete to authenticated using ((select auth.uid()) = user_id);
