-- Admit `stocks_extended` (049) to data_quality_jobs. The candle audit is the lake's only path
-- that re-reads a stored row: without it, an extended-hours row the live path stored from Yahoo
-- (pre- and post-market volume 0, a bar Yahoo skipped) or on a pre-split basis stays as written.
-- Discovery gives the venue intraday jobs only, and only for series that already exist.
--
-- Apply BEFORE deploying the data-quality build whose discovery lists the venue: until this lands
-- the CHECK rejects its jobs, and one rejected row stops discovery for every symbol after it.
--
-- 037 declared the CHECK on the column, so Postgres named it (data_quality_jobs_venue_check). It
-- is found by its definition and replaced by a named one, NOT VALID under a lock timeout, then
-- validated in its own transaction, as 049 does. A replay finds the widened definition and
-- changes nothing; VALIDATE of a validated constraint does not scan.

begin;
set local lock_timeout = '5s';

do $migration$
declare
  narrower text;
begin
  if not exists (
    select 1
      from pg_catalog.pg_constraint
     where conrelid = 'public.data_quality_jobs'::regclass
       and contype = 'c'
       and pg_catalog.pg_get_constraintdef(oid) like '%stocks_extended%'
  ) then
    for narrower in
      select conname
        from pg_catalog.pg_constraint
       where conrelid = 'public.data_quality_jobs'::regclass
         and contype = 'c'
         and pg_catalog.pg_get_constraintdef(oid) like '%venue%'
    loop
      execute format('alter table public.data_quality_jobs drop constraint %I', narrower);
    end loop;
    alter table public.data_quality_jobs
      add constraint data_quality_jobs_venue
      check (venue in ('stocks', 'indices', 'forex', 'commodities', 'bonds', 'stocks_extended'))
      not valid;
  end if;
end
$migration$;

commit;

set lock_timeout = '5s';

alter table public.data_quality_jobs validate constraint data_quality_jobs_venue;
