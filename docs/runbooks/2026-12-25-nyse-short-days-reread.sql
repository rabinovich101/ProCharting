-- OWNER-RUN. Puts the daily, weekly and monthly history walks of NYSE stocks first, so that the lake reads
-- five days again whose daily bars hold only part of the trading. It works on the release that is live now.
-- DONE: ran on production on 2026-12-26 at 00:13 UTC, for 2,184 stocks. The days were done after 8.5 hours, weeks and
-- months after 17.7. Of the 7,665 short bars (269 of them of stocks without Yahoo data) 7,100 hold more volume now.
--
-- What happened: Alpaca lacked most trades of NYSE stocks on 2021-04-19, 2021-10-25, 2022-01-24, 2022-01-26
-- and 2022-03-08. On three of the days its daily bars held little more than the opening and closing prints,
-- and the lake stored what it got: 7,396 bars of 1,988 stocks. Alpaca completed the days between the end of
-- November and 2026-12-24. The daily walks compared them last around 2026-09-30 and would have been back there
-- between the end of January and the end of February. See "Days Alpaca completed later" in
-- docs/architecture/market-data-lake.md.
--
-- What it does: takes the stocks the directory lists on the NYSE and the 204 below, which were affected and
-- are listed elsewhere or nowhere today, where the daily series reaches back to 2022-03-08.
--   1d       starts over, with priority for 12 hours. Its third step reads the five days.
--   1w, 1M   start over at the head of the ordinary queue, so after those 12 hours. One step reads all of them.
-- It writes only data_quality_jobs. The audits write the bars as they always do. It leaves alone
--   - a job a worker holds at that moment,
--   - a walk that has priority already, because it is new or repairs a price: it reads the five days by itself.
--     So a second run within the 12 hours does not start the daily walks again,
--   - a weekly or monthly walk that has never run: it starts from today anyway, and the health page would count
--     its wait from 1970.
--
-- Cost: about 2,200 stocks. At the 875 history steps an hour of 2026-12-25 the days are right after about 8
-- hours (6,600 steps), the weeks and months after about 17 (4,400 more). In a local run a stock took 7
-- requests for bars to Alpaca, as many to Yahoo and 5 for the calendar, so about 20 a minute of the 200 the key
-- allows. The walks of other stocks wait that long. Best on a weekend: the nightly sweep and the live charts
-- need the same requests. A stock that stopped trading before October 2024 (TWTR, FRC, PXD) follows about ten
-- days later: the first step finds nothing, and that ends the priority.
--
-- The daily walks lose their place. Before the run most stood between 1972 and 1981, near the end of their
-- first way back, and all start again from the day of the run. What was left comes about two months later: the
-- years before May 1977 of up to 119 stocks (WMT, F, AXP). So keep a copy of the job rows from before the run.
-- With it the places can be put back.
--
-- 1. Dry run (prints the counts, changes nothing). Only apply=1 commits: with any other value it is a dry run too.
--      ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q' < docs/runbooks/2026-12-25-nyse-short-days-reread.sql
-- 2. Apply:
--      ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q -v apply=1' < docs/runbooks/2026-12-25-nyse-short-days-reread.sql
-- 3. Progress, and the check afterwards: nyse-short-days-census.sql in this folder.
\set ON_ERROR_STOP on
-- The value is compared as text. :{?apply} alone is true for apply=0 as well.
\if :{?apply}
\else
\set apply 0
\endif
select :'apply' = '1' as is_apply \gset
begin;
set local statement_timeout = '60s';
set local lock_timeout = '3s';

create temporary table short_day_stocks on commit drop as
select listed.symbol
  from (select symbol from public.symbol_directory where exchange = 'NYSE'
        union
        select regexp_split_to_table('
    ABBNY ACA ACH ACII AEFC AES AEVA AFGB AFGC AFGD AFGE AGQI AHT AIZN ALVO AMRX APRZ AQNB ARI ATC ATCH
    ATKR ATTO ATTOF AVB AZREF BBLNF BEPC BIOTW BIPC BIPH BKH BKR BNH BNJ BNT BODI BQ BTA BZH CABO CAE CAI
    CAJPY CAS CBZ CCC CCO CCZ CFR CHMI CIR CLIM CMSC CNDA COE COO CORBF CPB CPSR CRY CSAN CTEX CUBB CULP
    DASH DBRG DDS DDT DPZ DRAY DRH DSPC DTB DTG DTW DUKB DV EGHT ELME ENFY EQR ET EVNT EVRG FACT FBDC FBYD
    FCT FFIU FLOW FMAC FRC FRCB FSLY FTAI GBNY GETY GFAIW GGM GM GPACW GPJA HAPN HBI HCXY HFBL HLT HLX
    HOVNP HTO HYB HYLN HZO IAE IFMK IHD INT ITGR KKRS KMB KTF LCAP LCR LEG LIN LPA LUMN LVWR LXFR LXP MGR
    MGRB MGRD MHLA MIC MN MXL MYND NBST NINE NRUC NXDR OFED OGN OPAD OUST PCI PCPC PGRW PLTR POW PXD QBTS
    QS RAMP RAND RBOT RDIB RGS RGTI RMAX ROP SAIC SAIL SDSTW SEE SFBC SHOP SHUS SICP SITC SIX SLMBP SOFO
    SOJC SONX SPAQ SQZB SREA SST STEM SUN TBB TBJL TRI TWO TWTR UNMA USAC USDP USX UTZ UZD UZE UZF VAL VELO
    VHC VNCE WBS WMT YLDE ZYME
  ', '\s+')) as listed
  join public.market_ingestion_state as series
    on series.venue = 'stocks' and series.symbol = listed.symbol and series.interval = '1d'
   and series.oldest_time < 1646784000000;

with restarted as (
  update public.data_quality_jobs as job
     set cursor = null,
         attempts = 0,
         next_check_at = case when job.interval = '1d' then now() else to_timestamp(0) end,
         priority_until = case when job.interval = '1d' then now() + interval '12 hours' end
    from short_day_stocks as stock
   where job.venue = 'stocks'
     and job.symbol = stock.symbol
     and job.interval in ('1d', '1w', '1M')
     and job.mode = 'history'
     and (job.locked_until is null or job.locked_until <= now())
     and (job.priority_until is null or job.priority_until <= now())
     and (job.interval = '1d' or job.checked_at is not null)
  returning job.interval
)
select interval, count(*) as restarted_walks, (select count(*) from short_day_stocks) as stocks
  from restarted group by interval order by interval;

\if :is_apply
commit;
\echo 'Applied.'
\else
rollback;
\echo 'Dry run, nothing changed. Only -v apply=1 commits.'
\endif
