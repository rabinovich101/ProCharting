# Production OHLCV Repairs

Goal: close the production-audit findings without fabricating market data: reject malformed upstream candles, preserve and remove existing invalid rows before enforcing database invariants, re-fetch only trustworthy replacements, reconcile affected metadata, and reduce the server's root-disk/runtime risk.

## Repair checklist

- [x] Re-read the completed audit evidence and confirm the local worktree is clean.
- [x] Trace the provider, gap-fill, backfill, external-ingest, and PostgreSQL write paths.
- [x] Add one shared strict candle validator for finite values, positive OHLC, non-negative volume, and valid high/low envelopes.
- [x] Make provider fetch paths omit and log invalid bars with venue, symbol, interval, time, provider, and reason; make external ingest reject invalid input.
- [x] Keep a final invariant assertion inside `upsertCandles` so no caller can bypass validation.
- [x] Add focused unit/integration tests for valid zero-volume bars and every invalid-candle category.
- [x] Add an idempotent migration that quarantines invalid rows, removes them from the serving table, and installs equivalent PostgreSQL `CHECK` constraints.
- [x] Add a targeted repair command that re-fetches quarantined keys and restores only exact, valid provider bars, leaving unresolved keys as chart gaps.
- [x] Add a market-data container healthcheck and bounded Docker JSON-log retention.
- [x] Update the stale stock/index Playwright expectations for the current guest-tier UI and add an explicit six-field OHLCV contract assertion.
- [x] Connect to production through the configured SSH path without printing secrets or modifying `.env`.
- [ ] Back up/count the affected rows, deploy the migration and service, run the targeted re-fetch, and prove the serving table has zero invalid rows.
- [x] Recompute VSH `30m` bounds, create/reconcile LMT `1w` state if needed, and diagnose AAPL `1d` cursor provenance before changing it.
- [x] Inspect root-disk consumers and reclaim only unused Docker/cache/log data; configure durable retention and re-check free space.
- [x] Inspect the pooler listener/firewall and remote `TEST/` ownership; change them only when the safe intended state is provable.
- [ ] Resume the documented guarded multi-interval backfill only after integrity and disk safeguards pass, and record its durable status.
- [ ] Run the market-data tests/build, relevant app checks, Playwright, and browser DevTools verification.
- [x] Update `ARCHITECTURE.md` with the validated write boundary, quarantine/repair flow, and runtime safeguards.
- [ ] Complete the review below, commit, push, remove generated test artifacts, and confirm a clean worktree.

## Repair review

In progress.

---

# Production OHLCV Storage Audit

Goal: verify, without manually changing production data, that the deployed market-data lake follows the documented plan: PostgreSQL is on the dedicated data volume, every stored candle has time/open/high/low/close/volume, ingestion progress is coherent, and the service and application paths are healthy.

## Checklist

- [x] Read the local market-data architecture, schema, service contract, and deployment layout.
- [x] Confirm the intended durable record is `[time, open, high, low, close, volume]` for stock/index candles and that crypto remains direct-upstream by design.
- [x] Connect through the configured SSH jump host without exposing credentials.
- [x] Verify the dedicated database filesystem, bind mount, capacity, free space, and inode headroom.
- [x] Verify the market-data, PostgreSQL, Next.js, and tunnel processes and health endpoints.
- [x] Inspect the production candle schema, keys, constraints, RLS, grants, and ingestion metadata.
- [x] Measure candle rows, table size, series coverage, time coverage, and newest ingestion time.
- [x] Run bounded read-only integrity checks for OHLCV values, timestamps, keys, ingestion state, and fetch windows.
- [x] Sample cached and current stock/index endpoint rows and validate tuple shape and order.
- [x] Exercise the real production lake through the current app with browser network, console, and rendered-legend checks.
- [x] Run the market-data tests/build and the relevant Playwright stock/index flow.
- [x] Document the newly confirmed candle-validation boundary in `ARCHITECTURE.md`.
- [x] Record evidence, limitations, root causes, and the final pass/fail assessment below.
- [x] Commit and push the audit record, then confirm the local worktree is clean.

## Review

Audit date: 2026-08-11.

### Verdict

The core persistence and serving path passes: candles are durable PostgreSQL rows on the intended data disk, the schema contains complete OHLCV fields, and the lake/app/browser path is healthy. The deployment does **not** fully pass the plan because 61 stored candles violate OHLC price semantics, the multi-interval backfill is largely incomplete, the VM root filesystem is 92% full, and the existing stock-symbol Playwright suite is stale against the current guest-tier UI.

### Durable storage and schema

- PostgreSQL data is bind-mounted from `/home/ooo/procharts-supabase/runtime/volumes/db/data` to `/var/lib/postgresql/data` on `/dev/sdb1` (ext4, `rw,noatime`). It is not an in-memory cache or a directory of loose candle files.
- The dedicated disk is 1.6 TB with about 1.5 TB free; capacity and inode use are both about 1%.
- `market_candles` contains exactly 34,626,597 rows and uses about 5.7 GB including indexes.
- Every row has non-null `venue`, `symbol`, `interval`, `time`, `open`, `high`, `low`, `close`, `volume`, and `ingested_at`. The primary key is `(venue,symbol,interval,time)`; supported venues/intervals and positive timestamps are constrained.
- RLS is enabled on the candle, fetch-window, and ingestion-state tables; access is limited to PostgreSQL ownership and `service_role`.
- Crypto is intentionally outside this lake and still uses the direct Binance/Bybit paths.

### Data integrity

One exact scan of all 34,626,597 rows found zero NULLs, non-finite numbers, negative volumes, invalid venues/intervals, non-positive timestamps, timestamps more than one day in the future, or future ingestion timestamps. The primary key prevents duplicate series timestamps.

It did find 61 unique invalid candles across 26 stock symbols:

- 34 rows contain at least one non-positive OHLC price.
- 16 rows have a high below `greatest(open, close, low)`.
- 12 rows have a low above `least(open, close, high)`.
- One row overlaps two categories; 60 rows are daily and one is PLTR hourly.
- The largest concentrations are ATLX (15), RCAT (9), RDIB (7), and SHEL (4).
- Patterns include all-zero/zero-low sparse-security bars, tiny floating-point envelope inversions, and several material upstream envelope errors. All were written during the August 7–8 bulk backfill.

The immediate root cause is confirmed: provider/backfill values are checked for finiteness, but the write path and database do not enforce positive OHLC values, high/low envelopes, or non-negative volume. That lets malformed upstream rows reach the upsert. Whether each bad row originated in the provider payload or normalization remains unproven.

The global minimum timestamp is a valid LMT weekly candle at `1970-01-01T05:00:00Z`, not timestamp corruption. Its OHLCV is `1.802147 / 2.147239 / 1.802147 / 2.147239 / 705138`.

### Backfill and metadata coverage

- There are 12,507 ingestion states for 12,495 symbols. Production is broadly populated only for stock daily data: 12,494 stock `1d` states plus one index `1d` state.
- Non-daily coverage is only 12 states total: four `30m`, two `1h`, two `4h`, one `12h`, and three `1w`. There are no states for `1m`, `5m`, `15m`, `8h`, or `1M`.
- The documented 12,690-symbol × 11-interval run represents 139,590 logical stock series, so the full multi-interval archive has not been completed.
- All 135 states with null bounds are also the 135 states without candles, consistent with unavailable/unsupported markers. No partial-null, reversed, invalid-provider, or future-updated states were found.
- All 12,964 fetch-window rows pass venue, interval, provider, range, count, and timestamp validation.
- VSH `30m` has an older disjoint candle cluster than its certified state anchor; that is allowed by the documented contiguous-anchor design. AAPL `1d` has a contiguous tail cursor behind `newest_time`, and LMT `1w` appears to have candles without a state; both merit follow-up but did not break serving.

### Runtime and end-to-end verification

- All 12 expected containers are running. Supabase PostgreSQL is healthy with zero restarts; market-data is running with zero restarts, serves `GET /health` as HTTP 200 with `{"ok":true,"db":"up"}`, and logs show successful requests with the worker enabled.
- The Next.js app listens on localhost:3000 and returns HTTP 200; the Cloudflare tunnel is active.
- A cached historical AAPL request returned `X-Market-Data-Source: db`; current AAPL and index tails returned `mixed`/`upstream`, matching the planned database-first gap-fill behavior.
- Direct lake and browser-side validation both returned six finite numeric `[ms,o,h,l,c,v]` fields in strict oldest-first order with valid sampled OHLC envelopes and non-negative volume.
- The browser rendered live AAPL values (`O 307.75`, `H 309.97`, `L 305.67`, `C 306.27`, `Vol 7.34M`), every observed `/api/stocks` request returned HTTP 200, and DevTools reported no page errors.
- These GET checks use the lake's normal contract, which may persist a missing/stale tail by design; no manual SQL writes or service/container changes were made.

### Verification results

- Market-data tests: 121 passed, zero failed, one macOS-only `flock` test skipped.
- Market-data TypeScript build: passed.
- Existing `stock-symbols.spec.ts` Playwright run: six failed. The loaded chart and OHLCV path worked, but assertions still expect the pre-guest-tier DOM (joined legend text, unrestricted `30m` selection, and old details visibility). This is a test-maintenance failure separate from production candle storage.
- A current-browser CDP smoke test against the tunneled production lake passed tuple, ordering, rendered legend, HTTP status, console, and page-error checks.
- Generated Playwright traces/results, the temporary browser session, local dev server, and SSH tunnel were removed/stopped after verification.

### Operational warnings and recommended follow-up

1. Free or relocate root-disk usage urgently: `/` is 92% full with only about 2.3 GB free, and Docker's root directory is on that filesystem even though PostgreSQL data is not.
2. Quarantine/correct the 61 bad candles, add semantic validation before upsert, and add database constraints after cleanup.
3. Decide which remaining intervals should be backfilled, then resume the guarded multi-interval runner with its disk/provider limits.
4. Update the stale stock/index Playwright assertions for the guest-tier UI and add a production-contract OHLCV smoke test.
5. Review the AAPL/LMT state observations, the VM's untracked `TEST/` directory, and firewall exposure for the Supabase pooler (it listens on all interfaces; firewall reachability was not tested).

No production repair or cleanup was performed because this task authorized an audit, not data mutation.
