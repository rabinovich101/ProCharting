-- The scanner reads `scanner_metrics` into memory in file order before its first base-row read
-- after a start (`prewarmScannerMetrics`, services/scanner/src/rows.ts). After the 06:00 UTC reboot
-- on 2026-12-16 that first read took 875 s, almost all of it single-block TOAST reads from the cold
-- data disk, and every scan waited on it.
--
-- Supabase lets the `postgres` role create this extension (`supautils.privileged_extensions`).
-- It goes in `extensions`, not `public`, so PostgREST does not offer `pg_prewarm` as an RPC. A stock
-- PostgreSQL has no `extensions` schema, hence the first statement.
create schema if not exists extensions;
create extension if not exists pg_prewarm with schema extensions;
