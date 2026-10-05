\set ON_ERROR_STOP on

begin;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
end;
$$;
alter role service_role bypassrls;
grant usage on schema public to anon, authenticated, service_role;
-- Supabase grants broad table privileges by default; the migration must narrow them.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;

\ir ../migrations/043_health_api_tokens.sql
-- A second application must be harmless, including its grants and schema notification.
\ir ../migrations/043_health_api_tokens.sql

do $$
begin
  if not (select relrowsecurity from pg_class where oid = 'public.health_api_tokens'::regclass) then
    raise exception 'Health tokens must have RLS enabled';
  end if;
  if has_table_privilege('anon', 'public.health_api_tokens', 'SELECT')
    or has_table_privilege('authenticated', 'public.health_api_tokens', 'SELECT') then
    raise exception 'Ordinary users must have no token table read grant';
  end if;
  if has_table_privilege('service_role', 'public.health_api_tokens', 'DELETE') then
    raise exception 'The runtime service must revoke tokens, not delete their metadata';
  end if;
end;
$$;

set local role service_role;
insert into public.health_api_tokens (id, name, prefix, token_hash, created_at, expires_at)
values
  ('10000000-0000-4000-8000-000000000000', 'Read-only client', 'pch_10000000', repeat('a', 64), now(), now() + interval '30 days'),
  ('20000000-0000-4000-8000-000000000000', 'Expired client', 'pch_20000000', repeat('b', 64), now() - interval '2 days', now() - interval '1 day');

do $$
declare
  affected_rows integer;
begin
  if (select count(*) from public.health_api_tokens) <> 2 then
    raise exception 'Service role must read persisted metadata';
  end if;

  update public.health_api_tokens set last_used_at = now()
    where id = '10000000-0000-4000-8000-000000000000'
      and token_hash = repeat('a', 64) and revoked_at is null and expires_at > now();
  get diagnostics affected_rows = row_count;
  if affected_rows <> 1 then raise exception 'Valid token must authenticate'; end if;

  update public.health_api_tokens set last_used_at = now()
    where id = '10000000-0000-4000-8000-000000000000'
      and token_hash = repeat('c', 64) and revoked_at is null and expires_at > now();
  get diagnostics affected_rows = row_count;
  if affected_rows <> 0 then raise exception 'Wrong digest must not authenticate'; end if;

  update public.health_api_tokens set last_used_at = now()
    where id = '20000000-0000-4000-8000-000000000000'
      and token_hash = repeat('b', 64) and revoked_at is null and expires_at > now();
  get diagnostics affected_rows = row_count;
  if affected_rows <> 0 then raise exception 'Expired token must not authenticate'; end if;

  update public.health_api_tokens set revoked_at = now()
    where id = '10000000-0000-4000-8000-000000000000';
  update public.health_api_tokens set last_used_at = now()
    where id = '10000000-0000-4000-8000-000000000000'
      and token_hash = repeat('a', 64) and revoked_at is null and expires_at > now();
  get diagnostics affected_rows = row_count;
  if affected_rows <> 0 then raise exception 'Revoked token must not authenticate'; end if;
end;
$$;

reset role;
set local role anon;
do $$
begin
  begin
    perform id from public.health_api_tokens;
    raise exception 'Anonymous table reads must be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.health_api_tokens set revoked_at = null;
    raise exception 'Anonymous table writes must be denied';
  exception when insufficient_privilege then null;
  end;
end;
$$;

reset role;
set local role authenticated;
do $$
begin
  begin
    perform id from public.health_api_tokens;
    raise exception 'Account user table reads must be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.health_api_tokens set revoked_at = null;
    raise exception 'Account user table writes must be denied';
  exception when insufficient_privilege then null;
  end;
end;
$$;

reset role;
-- RLS still denies access if a future grant accidentally restores SELECT.
grant select on public.health_api_tokens to anon, authenticated;
set local role anon;
do $$
begin
  if exists (select 1 from public.health_api_tokens) then
    raise exception 'RLS must deny anonymous token rows';
  end if;
end;
$$;
reset role;
set local role authenticated;
do $$
begin
  if exists (select 1 from public.health_api_tokens) then
    raise exception 'RLS must deny account user token rows';
  end if;
end;
$$;
reset role;

rollback;
\echo 'Health token migration, grants, RLS, expiry and revocation verified.'
