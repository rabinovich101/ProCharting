-- A revision number per joined scanner source, so the base-row cache identity no longer scans
-- tables for `max(fetched_at)` (database audit 2026-12, plan target 3: fingerprint query).
--
-- `readWatermark` in services/scanner/src/scan.ts ran `count(*)` and `max(fetched_at)` over
-- `scanner_fundamentals` and `symbol_directory` on every scan. `fetched_at` has no index on either
-- table, and one on `scanner_fundamentals` would make every content update non-HOT (039 removed
-- four indexes to avoid that), so each read was a sequential scan of both heaps: about 52,000
-- block reads per call on 2026-12-08.
--
-- Statement-level triggers bump a row here in the writer's own transaction instead, and the
-- scanner reads the two rows by primary key. A revision moves on every statement that inserted or
-- deleted a row, and on every update that moved some row's `fetched_at`: every event that moved
-- `(max(fetched_at), count(*))`. An update that leaves `fetched_at` alone (the omission mark on
-- fundamentals, the classification pass on the directory) moves nothing, as before. TRUNCATE fires
-- none of these triggers; no writer truncates either table.
--
-- Replay-safe: `create table if not exists`, seed rows `on conflict do nothing` (a replay keeps
-- the stored revisions), `create or replace function`, and triggers guarded by the catalog, so a
-- replay does not take the tables' SHARE ROW EXCLUSIVE lock again. One transaction: a lock that
-- is not granted within 5 s rolls the whole file back.

begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table if not exists public.scanner_source_revisions (
  source text primary key,
  revision bigint not null default 0,
  updated_at timestamptz not null default clock_timestamp(),
  constraint scanner_source_revisions_source
    check (source in ('scanner_fundamentals', 'symbol_directory'))
);
insert into public.scanner_source_revisions (source)
values ('scanner_fundamentals'), ('symbol_directory')
on conflict (source) do nothing;

comment on table public.scanner_source_revisions is
  'Moves with every write that changes scanner_fundamentals or symbol_directory as the scanner base rows see them. See docs/architecture/scanner-engine.md.';

-- Insert and delete: any affected row moves the revision. The upsert recreates a missing row.
create or replace function public.bump_scanner_source_revision() returns trigger
language plpgsql as $$
begin
  if exists (select 1 from changed_rows) then
    insert into public.scanner_source_revisions as stored (source, revision)
    values (tg_table_name::text, 1)
    on conflict (source) do update
      set revision = stored.revision + 1, updated_at = clock_timestamp();
  end if;
  return null;
end $$;

-- Update: only a row whose `fetched_at` moved. That is what `max(fetched_at)` saw, so an
-- omission mark (`unconfirmed_since`) and a classification update still move nothing.
create or replace function public.bump_scanner_source_revision_on_refetch() returns trigger
language plpgsql as $$
begin
  if exists (select 1 from new_rows
              join old_rows on old_rows.symbol = new_rows.symbol
             where new_rows.fetched_at is distinct from old_rows.fetched_at) then
    insert into public.scanner_source_revisions as stored (source, revision)
    values (tg_table_name::text, 1)
    on conflict (source) do update
      set revision = stored.revision + 1, updated_at = clock_timestamp();
  end if;
  return null;
end $$;

-- A transition table allows one event per trigger, hence three triggers per table.
do $$
declare target text;
begin
  foreach target in array array['scanner_fundamentals', 'symbol_directory'] loop
    if not exists (select 1 from pg_catalog.pg_trigger
                    where tgrelid = ('public.' || target)::regclass
                      and tgname = target || '_revision_insert' and not tgisinternal) then
      execute format(
        'create trigger %I after insert on public.%I referencing new table as changed_rows
           for each statement execute function public.bump_scanner_source_revision()',
        target || '_revision_insert', target);
    end if;
    if not exists (select 1 from pg_catalog.pg_trigger
                    where tgrelid = ('public.' || target)::regclass
                      and tgname = target || '_revision_delete' and not tgisinternal) then
      execute format(
        'create trigger %I after delete on public.%I referencing old table as changed_rows
           for each statement execute function public.bump_scanner_source_revision()',
        target || '_revision_delete', target);
    end if;
    if not exists (select 1 from pg_catalog.pg_trigger
                    where tgrelid = ('public.' || target)::regclass
                      and tgname = target || '_revision_update' and not tgisinternal) then
      execute format(
        'create trigger %I after update on public.%I
           referencing old table as old_rows new table as new_rows
           for each statement execute function public.bump_scanner_source_revision_on_refetch()',
        target || '_revision_update', target);
    end if;
  end loop;
end $$;

alter table public.scanner_source_revisions enable row level security;
revoke all on public.scanner_source_revisions from public;
revoke all on public.scanner_source_revisions from anon;
revoke all on public.scanner_source_revisions from authenticated;
grant select, insert, update on public.scanner_source_revisions to service_role;

commit;
