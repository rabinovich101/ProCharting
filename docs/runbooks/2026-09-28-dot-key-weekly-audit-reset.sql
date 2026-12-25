-- POST-DEPLOY PROPOSAL for PR #544. Run only after the release containing #544 is live on the
-- data-quality service; before that a restarted cycle would re-certify the dot spelling as empty.
--
-- The 60 dot-form keys below (production CSV of 2026-09-28: bucket A class shares, the fresh .U
-- units, AIIA.U) already had their most recent 1w history window certified empty under the dot
-- spelling, and their history cursors are mid-cycle, about a decade back. Left alone, the fix
-- would fill the last ~4 weeks (tail) and then walk further back, leaving the recent decade empty
-- for days to weeks while the scanner computes weekly metrics across the hole.
--
-- This restarts those 1w/1M history cycles from now (cursor = null) and moves both their tail and
-- history jobs to the head of the due queue (next_check_at = epoch). It writes only
-- data_quality_jobs, only for these keys, never a job another worker holds.
--
-- Dry run (prints the counts, rolls back):
--   ssh procharts 'cd /home/ooo/procharts-supabase/runtime && docker compose exec -T db psql -U postgres -d postgres -q' < docs/runbooks/2026-09-28-dot-key-weekly-audit-reset.sql
-- Apply (same counts, commits):
--   ssh procharts 'cd /home/ooo/procharts-supabase/runtime && docker compose exec -T db psql -U postgres -d postgres -q -v apply=1' < docs/runbooks/2026-09-28-dot-key-weekly-audit-reset.sql
\set ON_ERROR_STOP on
-- Only `-v apply=1` commits. `:{?apply}` alone is true for any value, `apply=0` included.
\if :{?apply}
  select :'apply' = '1' as is_apply_confirmed \gset
\else
  \set is_apply_confirmed false
\endif
begin;
set local statement_timeout = '30s';
set local lock_timeout = '3s';

-- reset:begin
with dot_keys(symbol) as (
  values
    ('AAC.U'),
    ('AGM.A'),
    ('AIIA.U'),
    ('AKO.A'),
    ('AKO.B'),
    ('ALUB.U'),
    ('BCSS.U'),
    ('BF.A'),
    ('BF.B'),
    ('BH.A'),
    ('BIII.U'),
    ('BIO.B'),
    ('BRK.A'),
    ('BRK.B'),
    ('BWIV.U'),
    ('CIG.C'),
    ('CRD.A'),
    ('CRD.B'),
    ('DGAC.U'),
    ('ETSS.U'),
    ('EVAC.U'),
    ('FCRS.U'),
    ('FTRA.U'),
    ('GEF.B'),
    ('GLED.U'),
    ('GTN.A'),
    ('HEI.A'),
    ('HVT.A'),
    ('HYAC.U'),
    ('IRAB.U'),
    ('JENA.U'),
    ('KCA.U'),
    ('KCAC.U'),
    ('KRSP.U'),
    ('LEGO.U'),
    ('LEN.B'),
    ('MKC.V'),
    ('MOG.A'),
    ('MOG.B'),
    ('MTNE.U'),
    ('MZYX.U'),
    ('NWAX.U'),
    ('OCAC.U'),
    ('OTAI.U'),
    ('PBR.A'),
    ('PLUN.U'),
    ('PNAQ.U'),
    ('QRED.U'),
    ('SAMO.U'),
    ('SBXD.U'),
    ('SOUL.U'),
    ('TAP.A'),
    ('TRAD.U'),
    ('UAC.U'),
    ('UHAL.B'),
    ('VACI.U'),
    ('VII.U'),
    ('WENC.U'),
    ('WSO.B'),
    ('XFLH.U')
),
reset as (
  update public.data_quality_jobs as job
     set cursor = case when job.mode = 'history' then null else job.cursor end,
         next_check_at = to_timestamp(0)
    from dot_keys
   where job.venue = 'stocks'
     and job.symbol = dot_keys.symbol
     and job.interval in ('1w', '1M')
     and (job.locked_until is null or job.locked_until <= now())
  returning job.mode, job.interval
)
select mode, interval, count(*) as jobs from reset group by 1, 2 order by 1, 2;
-- reset:end

\if :is_apply_confirmed
commit;
\else
rollback;
\endif
