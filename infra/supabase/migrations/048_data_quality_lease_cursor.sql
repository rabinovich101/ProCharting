-- Where an interrupted data-quality maintenance pass resumes.
--
-- The lake consistency sweep (services/data-quality/src/lake-consistency.ts) walks every stock
-- series in symbol order and takes about three hours. It restarted from the first symbol whenever a
-- pass was cut short (the VM's daily 05:00Z reboot, a statement timeout on a cold cache), so the end
-- of the alphabet was rarely checked: on 2026-10-18 the last check of W-Z was 2026-10-13, and SPY's
-- 2026-02-02 SIP bad print sat in a report nobody acted on. The sweep now records the last symbol of
-- each finished batch here and clears it when the pass completes.
--
-- Nullable with no default, so adding it changes only the catalog. Guarded by the catalog rather
-- than `add column if not exists`, which takes an ACCESS EXCLUSIVE lock before it checks, on every
-- replay.

begin;
set local lock_timeout = '5s';

do $$
begin
  if not exists (
    select 1 from pg_attribute
     where attrelid = 'public.data_quality_leases'::regclass
       and attname = 'cursor' and not attisdropped
  ) then
    alter table public.data_quality_leases add column cursor text;

    comment on column public.data_quality_leases.cursor is
      'Last key a maintenance pass finished; the next claim resumes after it. Null when no pass is unfinished.';
  end if;
end $$;

commit;
