-- The fundamentals refresh writes only rows whose content changed. Before this, every one-minute
-- refresh rewrote all ~11,400 rows with `fetched_at = now()`. On 2026-10-02 that was 1.55M updates
-- in under a day and an 823 MB heap for 11,400 rows, and the restamp invalidated the scanner's
-- base-row cache on every refresh.
--
-- Confirmation that an unchanged row is still current moves to the run level: every row the newest
-- succeeded run in `scanner_fundamentals_runs` returned is current as of that run's `started_at`.
-- A run that returns fewer symbols than the table holds either deletes the rest (a complete run of
-- at least SCANNER_FUNDAMENTALS_MIN_PRUNE_ROWS) or marks them here, so an omitted symbol is never
-- counted as confirmed by a run that did not return it.
--
-- Both columns are nullable with no default, so adding them changes only the catalog: no table
-- rewrite, safe on the bloated heap.
--
-- Guarded by the catalog rather than `add column if not exists`. That form takes an ACCESS
-- EXCLUSIVE lock before it checks, and the runner replays this file on every deploy that changes
-- any migration. Each replay would then queue behind the running scans and block every new one
-- while it waited.
--
-- The first application still needs that lock once, and it runs while the previous release is
-- live: its leader rewrites this table every minute, and its scans read it for seconds at a time
-- (a 4.6 s mean on the bloated heap). A single 5-second attempt can fail the deploy, as lock
-- timeouts did during the 2026-09-21 recovery. So the DDL retries in 2-second attempts, up to 60
-- of them with a second's pause between. Each failed attempt rolls back its subtransaction, which
-- releases any lock it took, so a scan never waits more than about 2 seconds behind it.

begin;
set local lock_timeout = '2s';
set local statement_timeout = '240s';

do $$
declare
  attempt integer := 0;
begin
  loop
    attempt := attempt + 1;
    begin
      if not exists (
        select 1 from pg_attribute
         where attrelid = 'public.scanner_fundamentals'::regclass
           and attname = 'unconfirmed_since' and not attisdropped
      ) then
        alter table public.scanner_fundamentals add column unconfirmed_since timestamptz;

        comment on column public.scanner_fundamentals.fetched_at is
          'When the stored content was fetched. A refresh that returns identical content leaves the row and this stamp untouched; confirmation is the newest succeeded scanner_fundamentals_runs row that recorded rows_fetched.';
        comment on column public.scanner_fundamentals.unconfirmed_since is
          'Null while the newest succeeded refresh returned this symbol. Otherwise its last confirmation: the newest succeeded refresh, or its fetched_at if later, at the time a refresh that could not prune first left it out. Cleared when the symbol returns.';
      end if;

      if not exists (
        select 1 from pg_attribute
         where attrelid = 'public.scanner_fundamentals_runs'::regclass
           and attname = 'rows_fetched' and not attisdropped
      ) then
        alter table public.scanner_fundamentals_runs add column rows_fetched integer;

        comment on column public.scanner_fundamentals_runs.rows_written is
          'Rows inserted or changed by this run. Unchanged rows are not written.';
        comment on column public.scanner_fundamentals_runs.rows_fetched is
          'Rows the provider returned. Null for runs before migration 042 and for failed fetches.';
      end if;
      exit;
    exception when lock_not_available then
      if attempt >= 60 then
        raise;
      end if;
      perform pg_sleep(1);
    end;
  end loop;
end $$;

commit;
