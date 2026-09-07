\set ON_ERROR_STOP on

-- Run with psql -f after migration 028 as the database administrator.
-- Every synthetic user, profile trigger side effect, and watchlist is rolled back.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '15s';

select set_config('procharting_test.owner_id', gen_random_uuid()::text, true),
       set_config('procharting_test.other_id', gen_random_uuid()::text, true),
       set_config('procharting_test.empty_id', gen_random_uuid()::text, true);

insert into auth.users (
  id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
)
select id, 'authenticated', 'authenticated',
       'watchlist-rls-' || id::text || '@example.invalid',
       '{"provider":"email","providers":["email"]}'::jsonb,
       '{"display_name":"Transactional watchlist RLS test"}'::jsonb,
       now(), now()
from (
  values (current_setting('procharting_test.owner_id')::uuid),
         (current_setting('procharting_test.other_id')::uuid),
         (current_setting('procharting_test.empty_id')::uuid)
) as fixture(id);

-- Another owner's row exists; the third owner has no row, avoiding uniqueness
-- failures that could otherwise conceal a broken cross-owner INSERT policy.
insert into public.user_watchlists (user_id, lists, active_id)
values (current_setting('procharting_test.other_id')::uuid, '[]'::jsonb, 'other-owner');

select set_config('request.jwt.claim.sub', current_setting('procharting_test.owner_id'), true),
       set_config('request.jwt.claim.role', 'authenticated', true),
       set_config(
         'request.jwt.claims',
         jsonb_build_object(
           'sub', current_setting('procharting_test.owner_id'),
           'role', 'authenticated'
         )::text,
         true
       );
set local role authenticated;

do $owner_access$
declare
  owner_id uuid := current_setting('procharting_test.owner_id')::uuid;
  other_id uuid := current_setting('procharting_test.other_id')::uuid;
  empty_id uuid := current_setting('procharting_test.empty_id')::uuid;
  affected integer;
  denied boolean;
begin
  if auth.uid() is distinct from owner_id then
    raise exception 'Authenticated test identity was not installed';
  end if;

  insert into public.user_watchlists (user_id, lists, active_id)
  values (owner_id, '[]'::jsonb, 'owner-insert');
  if not exists (
    select 1 from public.user_watchlists
    where user_id = owner_id and active_id = 'owner-insert' and lists = '[]'::jsonb
  ) then
    raise exception 'Owner cannot read the row it inserted';
  end if;

  update public.user_watchlists set active_id = 'owner-update' where user_id = owner_id;
  get diagnostics affected = row_count;
  if affected <> 1 or not exists (
    select 1 from public.user_watchlists where user_id = owner_id and active_id = 'owner-update'
  ) then
    raise exception 'Owner cannot update its watchlist';
  end if;

  if exists (select 1 from public.user_watchlists where user_id = other_id) then
    raise exception 'Authenticated owner can read another account watchlist';
  end if;

  update public.user_watchlists set active_id = 'cross-owner-write' where user_id = other_id;
  get diagnostics affected = row_count;
  if affected <> 0 then
    raise exception 'Authenticated owner can update another account watchlist';
  end if;

  delete from public.user_watchlists where user_id = other_id;
  get diagnostics affected = row_count;
  if affected <> 0 then
    raise exception 'Authenticated owner can delete another account watchlist';
  end if;

  denied := false;
  begin
    insert into public.user_watchlists (user_id, lists) values (empty_id, '[]'::jsonb);
  exception when insufficient_privilege then
    denied := true;
  end;
  if not denied then
    raise exception 'Authenticated owner can insert a watchlist for another account';
  end if;

  denied := false;
  begin
    update public.user_watchlists set user_id = empty_id where user_id = owner_id;
  exception when insufficient_privilege then
    denied := true;
  end;
  if not denied then
    raise exception 'Authenticated owner can transfer a watchlist to another account';
  end if;

  delete from public.user_watchlists where user_id = owner_id;
  get diagnostics affected = row_count;
  if affected <> 1 then
    raise exception 'Owner cannot delete its watchlist';
  end if;
  insert into public.user_watchlists (user_id, lists, active_id)
  values (owner_id, '[]'::jsonb, 'owner-restored');
end;
$owner_access$;

reset role;
select set_config('request.jwt.claim.sub', '', true),
       set_config('request.jwt.claim.role', 'anon', true),
       set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;

do $anonymous_access$
declare
  visible_rows bigint := 0;
begin
  if auth.uid() is not null then
    raise exception 'Anonymous test unexpectedly has a user identity';
  end if;
  begin
    select count(*) into visible_rows from public.user_watchlists;
  exception when insufficient_privilege then
    -- Either no SELECT grant or RLS with zero visible rows is acceptable.
    visible_rows := 0;
  end;
  if visible_rows <> 0 then
    raise exception 'Anonymous callers can read account watchlists';
  end if;
end;
$anonymous_access$;

reset role;
do $unchanged_other_owner$
begin
  if not exists (
    select 1 from public.user_watchlists
    where user_id = current_setting('procharting_test.other_id')::uuid
      and active_id = 'other-owner'
  ) then
    raise exception 'Cross-owner operations modified the other account';
  end if;
  if exists (
    select 1 from public.user_watchlists
    where user_id = current_setting('procharting_test.empty_id')::uuid
  ) then
    raise exception 'Cross-owner operations created an unauthorized row';
  end if;
end;
$unchanged_other_owner$;

rollback;
\echo 'user_watchlists RLS smoke test passed; all fixture data rolled back.'
