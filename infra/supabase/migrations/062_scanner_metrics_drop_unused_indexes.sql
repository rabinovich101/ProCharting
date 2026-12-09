-- Drops four scanner_metrics indexes from 019 that no statement in the repository uses (database
-- audit, 2026-12). Production showed idx_scan = 0 for all four on 2026-12-09, about 41 MB together.
--
-- Scans filter and sort by change, price, relative volume and RSI in process over the cached base
-- rows. change_percent, relative_volume and rsi appear in no query; close appears only in selects,
-- writes and row(...) is distinct from row(...) comparisons, never in a predicate or an ordering.
-- Every snapshot update still inserted into all four.
--
-- The generated columns stay. The primary key, scanner_metrics_traded_idx,
-- scanner_metrics_coverage_idx and scanner_metrics_watermark_idx are in use and stay.
--
-- No explicit transaction: `drop index concurrently` cannot run inside one. Each statement is
-- idempotent. A replay of 019 (an edit of 019 or of an earlier file) recreates the four with plain
-- `create index`, which on this table takes minutes and blocks snapshot writes while it runs; this
-- file then drops them again.
set lock_timeout = '5s';
drop index concurrently if exists public.scanner_metrics_change_idx;
drop index concurrently if exists public.scanner_metrics_close_idx;
drop index concurrently if exists public.scanner_metrics_relative_volume_idx;
drop index concurrently if exists public.scanner_metrics_rsi_idx;
