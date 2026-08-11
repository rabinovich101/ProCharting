-- Chart layouts become account-synced. The browser has always keyed layouts by its own
-- string id (`layout-default`, `layout-<epoch>`), while this table's primary key is a
-- uuid. Rewriting those local ids would break `DEFAULT_ACCOUNT_LAYOUT_ID`, which the app
-- uses as a load-time fallback, so the client key is stored alongside the uuid instead
-- and serves as the upsert conflict target.
alter table public.chart_layouts
  add column if not exists client_id text;

-- Soft delete. Without a tombstone, a layout deleted on one machine is resurrected the
-- next time another machine pushes the copy it still holds locally.
alter table public.chart_layouts
  add column if not exists deleted_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.chart_layouts'::regclass
      and conname = 'chart_layouts_client_id_length'
  ) then
    alter table public.chart_layouts
      add constraint chart_layouts_client_id_length
      check (client_id is null or char_length(client_id) between 1 and 200);
  end if;
end $$;

-- Deliberately NOT a partial index. `ON CONFLICT (user_id, client_id)` can only infer a
-- partial unique index when the statement carries a matching WHERE clause, which PostgREST
-- does not emit — the upsert would fail with 42P10. A plain unique index infers correctly,
-- and Postgres already treats NULLs as distinct, so rows predating this migration (which
-- have no client_id) never collide with each other.
create unique index if not exists chart_layouts_user_client_id_idx
  on public.chart_layouts (user_id, client_id);

-- Live layouts only; the app filters tombstones out of every sync read.
create index if not exists chart_layouts_user_live_updated_idx
  on public.chart_layouts (user_id, updated_at desc)
  where deleted_at is null;

-- Row Level Security, the owner-scoped select/insert/update/delete policies, and the
-- `updated_at` trigger from 001 already cover upserts and tombstone writes, and
-- `snapshot` is opaque jsonb, so no policy or trigger changes are required here.
