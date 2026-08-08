# Market Data Lake — Implementation Plan

## Goal

A separate, Dockerized **market-data service** ("the lake") that collects and stores
historical OHLCV candles in our self-hosted Supabase Postgres and serves them to the
app. The app (Next.js API routes + MCP candle path) asks the lake **first**; the lake
fetches **only the missing ranges** from Yahoo/Alpaca for stocks and indices and
persists everything it fetches, so the database grows into a full historical archive
over time. Crypto remains on the app's existing direct exchange routes.

## Architecture (decisions)

- **Service**: `services/market-data/` — standalone Node 22 + TypeScript project
  (own package-lock, not in pnpm workspace), zero HTTP framework (`node:http` + `pg`
  are the only runtime deps), tsc build for Docker, `--experimental-strip-types` for
  local dev/tests (same pattern as the app's tests).
- **Database**: existing self-hosted Supabase Postgres (`supabase-db` container,
  network `supabase_default`). Migrations
  `infra/supabase/migrations/006_market_data_candles.sql` and
  `007_market_data_backfill_progress.sql` are applied via the existing
  `supabase.sh migrate`. Service connects with its own small `pg.Pool` to
  `supabase-db:5432` (container) or `127.0.0.1:${POOLER_PROXY_PORT_SESSION}` (local).
- **Schema** (`public`, RLS-enabled, anon/authenticated revoked — same pattern as
  migrations 003/005):
  - `market_candles(venue, symbol, interval, time bigint ms, o/h/l/c/v, PK venue+symbol+interval+time)`
    — upsert `ON CONFLICT DO UPDATE` so restated tails self-repair.
  - `market_fetch_windows(...)` — provider-keyed log of certified effective
    upstream coverage; avoids re-hammering known-empty ranges without one
    provider suppressing another.
  - `market_ingestion_state(...)` — one provider-certified contiguous candle
    anchor, provider-tagged wall-clock tail provenance, and a bounded no-data
    retry marker for resumable backfill progress.
- **API contract** (drop-in for the stock route and Yahoo MCP path — same `?symbol&interval&limit&endTime`
  params, same oldest-first tuple array `[ms,o,h,l,c,v]`):
  - `GET /health`
  - `GET /candles?venue&symbol&interval&limit&endTime&startTime` → tuples +
    `X-Market-Data-Source: db|mixed|upstream` / `X-Market-Data-Bars` headers.
  - `POST /ingest` — bulk upsert for external/future producers; a successful
    nonempty payload clears a stale unsupported marker but never certifies its
    extrema as resumable anchor coverage. Backfill writes directly to Postgres.
- **Gap-fill logic** (`gapfill.ts`): read cache window → tail stale?
  (`min(intervalMs, 4h)`) → head short? → fetch missing head/tail upstream (skip if
  the configured provider has certified that range inside a cooldown) → upsert →
  update the ingestion anchor only across connected provider-certified coverage →
  re-read → return. Disjoint candle clusters stay cached without widening resumable
  progress. Boundary-based coverage (head/tail), never interior-density based, so
  stock weekends/holidays don't cause refetch loops.
- **Upstream adapters** ported from the app's proven stock code (explicit
  duplication boundary — the lake is independent): Yahoo chart
  (+60m→4h/8h/12h aggregation, retention/request-span caps) and Alpaca intraday
  (same env keys, US symbols only, Yahoo fallback).
- **App integration** (minimal, fallback-safe):
  - New `TEST/binance-chart-test/lib/market-data.ts` client (14s timeout, returns
    `null` on any failure).
  - `/api/stocks` + `lib/mcp/candles.ts` Yahoo path: try lake first, on `null` fall back to
    the **unchanged** existing upstream code. If the lake is down the app behaves
    exactly as today.
  - Browser code untouched (still calls `/api/*`).
- **DevOps**:
  - `services/market-data/Dockerfile` (node:22-bookworm-slim multi-stage, like root).
  - `services/market-data/docker-compose.yml` — joins external `supabase_default`
    network, publishes `127.0.0.1:8080`. Canonical, also used on the VM.
  - Root `docker-compose.yml` — `include:` the service file (fallback: inline block
    if compose is too old) so the local full stack gets `MARKET_DATA_URL=http://market-data:8080`.
  - VM deploy is automatic on merge to `main`: migrations → lake build/start and
    health check → app restart with `MARKET_DATA_URL`; manual Compose remains a
    fallback documented in the service README.
- **Backfill CLI** (`src/backfill.ts`): `--venue --symbols|--symbols-file
  --intervals --from --to --sleep-ms --max-windows`, walks five-year request
  windows backwards, refreshes the tail forward in bounded windows on reruns,
  and resumes via `market_ingestion_state`. NASDAQ Trader supplies the
  cross-exchange US universe.

## Checklist

- [x] 1. Migration `006_market_data_candles.sql` (3 tables, RLS, indexes;
      venue CHECK narrowed to `stocks`/`indices` per user decision)
- [x] 2. Service scaffold: package.json, tsconfig, Dockerfile, .dockerignore, compose
- [x] 3. `src/config.ts` + `src/db.ts` (pool, upsert, window reads, fetch log, state)
- [x] 4. Upstream adapter: stocks.ts only (yahoo+alpaca) — crypto de-scoped by user,
      Binance/Bybit stay direct in the app
- [x] 5. `src/gapfill.ts` coverage/gap-fill + unit tests
- [x] 6. `src/server.ts` + `src/index.ts` (health/candles/ingest)
- [x] 7. `src/backfill.ts` CLI
- [x] 8. App client `lib/market-data.ts` + patch `/api/stocks` route (lake-first +
      fallback) — only the one stocks route, crypto routes untouched
- [x] 9. MCP `lib/mcp/candles.ts` lake-first + fallback (Yahoo path)
- [x] 10. Root compose include + README + local-env helper script
- [x] 11. Local integration test: supabase start, migrate, curl miss→hit, backfill
        (AAPL 1d → 1980 IPO 11,514 rows; MSFT → 1986 10,187 rows)
- [x] 12. App e2e: Next app with `MARKET_DATA_URL`, chart renders AAPL full history
        from lake (Playwright)
- [x] 13. Update ARCHITECTURE.md + this file's review section, clean test artifacts

## Review

**Scope change mid-task:** user narrowed the lake to **stocks/indices only** —
crypto routes and MCP Binance/Bybit paths are untouched and still talk directly
to the exchanges.

**What shipped**

- Migration `006_market_data_candles.sql` applied to local Supabase
  (`market_candles`, `market_fetch_windows`, `market_ingestion_state`; RLS,
  service_role only).
- New service `services/market-data/` (Node 22 + TS; `node:http` + `pg` only).
  55 tests: 54 pass and the real-`flock` serialization test is expected-skipped
  on this macOS host; `tsc` build clean, Docker image builds and serves.
- App: `TEST/binance-chart-test/lib/market-data.ts` client, lake-first in
  `app/api/stocks/route.ts` and `lib/mcp/candles.ts` (Yahoo path), silent
  fallback to the unchanged upstream code on any lake failure.
- Root `docker-compose.yml` `include:`s the service compose file; app gets
  `MARKET_DATA_URL=http://market-data:8080`.

**Verification**

- Lake integration: first request `source: upstream`, repeat `source: db`
  (167ms); explicit-range MCP shape (252 bars for 2024), `^GSPC` 1w, 4h
  aggregation all OK. Backfill: AAPL 1d to 1980-12-12 IPO (11,514 rows), MSFT
  to 1986 (10,187 rows), resumable.
- App: `tsc --noEmit` clean, full `npm test` chain passed. Route on :3100 with
  `MARKET_DATA_URL` returns byte-identical data to the lake; with the lake
  killed the route still returns 200 via direct Yahoo (fallback verified).
- E2E (Playwright): `/?symbol=STOCK:AAPL` rendered the full AAPL daily chart
  back to 1980; all paginated `/api/stocks` requests were served by the lake
  (log: 14 requests, 14–305ms each). Gotcha found: on a *cleared* localStorage
  the app seeds the default layout and returns early, skipping the `?symbol=`
  override — reload once and it applies.

**Env note (local)**: Supabase pooler publishes host port 54320 and Supavisor
needs the tenant in the username — `local-env.sh` handles it
(`postgres.procharting-local@127.0.0.1:54320`). Containers use
`supabase-db:5432` directly.

**Deploy (VM)**: merge to `main` triggers the existing deployment workflow,
which migrates, builds/starts and health-checks the lake, then restarts the app
with `MARKET_DATA_URL`. The manual Compose command remains a recovery fallback.
Details are in `services/market-data/README.md`.

---

# Auto-deploy the lake on merge to main — Plan

## Goal

Merging the PR must deploy the market-data lake to the VM with zero manual
steps. The existing pipeline (`deploy-vm.yml` on push to `main` → self-hosted
runner → `scripts/deploy-vm.sh`) already applies Supabase migrations and
rebuilds the app, so the lake hooks into it.

## Checklist

- [x] 1. `deploy-vm.sh`: `deploy_market_data_service` — after migrations,
      `docker compose --env-file <runtime>/.env -f services/market-data/
      docker-compose.yml up -d --build` + `/health` wait. Non-fatal on failure
      (app falls back to direct upstreams); `PROCHARTS_MARKET_DATA_DEPLOY=off`
      opts out; skips cleanly when no Supabase runtime/docker.
- [x] 2. `deploy-vm.sh`: `ensure_market_data_url_env` — after `$ENV_FILE` is
      sourced, export `MARKET_DATA_URL=http://127.0.0.1:8080` when unset (admin
      value always wins) so this deploy's pm2 env carries it and `pm2 save`
      persists it; append to `/etc/procharts/app.env` only when writable. One
      port knob (`PROCHARTS_MARKET_DATA_PORT`) feeds both compose and the app.
- [x] 3. Tests: `bash -n` + harness running the verbatim extracted functions
      with stubbed docker/curl — 15/15 assertions (skip paths, idempotent
      export/append, non-writable env file, compose args, unhealthy-lake
      warning).
- [x] 4. Docs: `services/market-data/README.md` VM section, ARCHITECTURE.md
      DevOps bullet, this file.

## Review

`deploy-vm.yml` needed no changes — the workflow already runs
`scripts/deploy-vm.sh` on every push to `main`. Deploy order on the VM:
migrations → lake container up + health-checked → app rebuild/restart with
`MARKET_DATA_URL` in its environment. If the lake fails to build or never gets
healthy, the deploy logs a warning and continues; the app then behaves exactly
as before the lake existed. First live proof comes with the next merge to
`main` (watch the `Deploy VM` run log for "Market-data lake healthy").

**Fix after first run:** the first attempt died at
`scripts/deploy-vm.sh:41: /etc/procharts/app.env: Permission denied` — the
runner has read-only access to that file and the initial version appended to it
unconditionally under `set -e`. `ensure_market_data_url_env` now *exports* the
var into the deploy shell (pm2 inherits it on every deploy; `pm2 save` keeps it
across reboots) and only appends to the file when it is writable, so read-only
`app.env` no longer blocks the deploy.

---

# Full US market backfill — Plan

## Goal

Load the full US stock universe into the lake on all 11 supported intervals
(1m 5m 15m 30m 1h 4h 8h 12h 1d 1w 1M), then let gap-fill keep it current.

## Decisions

- **Universe**: NASDAQ Trader `nasdaqtraded.txt` (all US exchanges, one file).
  Drop test issues and symbol syntax Yahoo cannot address, normalize
  `BRK.B`→`BRK-B`, deduplicate/sort, and keep ETFs and other accepted listed
  securities. Provider-unsupported instruments are reported during backfill.
- **Depth reality**: 1d/1w/1M go back decades; Yahoo caps 1h+aggregates at
  ~730d, 5m/15m/30m at 60d, and 1m at ~30d in seven-day pages. Optional Alpaca
  reaches back to 2020 for US intraday. The job fetches all provider-available
  depth selected by the operator.
- **Scale**: the 2026-08-07 snapshot has 12,690 symbols × 11 intervals =
  139,590 logical series before multi-window work. Yahoo-capped history is
  still hundreds of millions of rows; Alpaca can be billions. The VM runner
  requires explicit intraday acknowledgement and a provider-aware free-disk
  preflight.
- **Runner**: host-side script (repo checkout on the VM) loops intervals and
  calls `docker compose run --rm -v <symbols>:/symbols:ro market-data
  node dist/backfill.js --symbols-file=...`; it keeps the refreshed list in a
  runtime directory, builds the current image once, and aggregates failures.

## Checklist

- [x] 1. `backfill.ts`: `--symbols-file=<path>` (one per line, `#` comments),
      concise log for large lists
- [x] 2. `scripts/fetch-us-symbols.mjs` (importable parser) +
      `tests/us-symbols.test.mts` fixture test
- [x] 3. `scripts/backfill-us-market.sh` VM runner (fetch list → loop intervals,
      deepest first: 1d 1w 1M 1h 4h 8h 12h 30m 15m 5m 1m)
- [x] 4. Local live test: 3 symbols x all 11 intervals via --symbols-file
- [x] 5. Docs (README, ARCHITECTURE.md, this file) and operator safeguards
- [x] 6. Final audit hardening: migration 007 + forward/resumable tail paging,
      schema fail-fast, provider-tagged wall-clock tail cursors, expiring
      terminal-window caching, unsupported-series retry deadlines, strict
      options, transient catalog-download retries, and fatal container exits
- [x] 7. Final correctness and delivery
  - [x] Persist the actual upstream provider and only advance tail coverage across
        the effective range that provider served
  - [x] Reject malformed nonempty Yahoo/Alpaca payloads instead of caching them as
        authoritative no-data
  - [x] Reserve exit 10 for partial series failures; treat every other nonzero
        runner status as fatal
  - [x] Document retry/cache/provider-change behavior and all runner knobs
  - [x] Treat Alpaca page overshoot as truncated coverage after dedupe and limiting
  - [x] Resume through Yahoo retention-clamped empty suffixes and cache only the
        effective upstream coverage; do not mark a capped first pass unsupported
  - [x] Make on-demand gap-fill log only provider-certified coverage
  - [x] Fail closed on a Supabase-runtime-scoped runner lock and strictly validate
        `REFRESH`
  - [x] Prove the runner builds once, stops on build failure, and cannot hang tests
  - [x] Clean downloader temp files after atomic-write failures
  - [x] Unit-test success (`0`) and partial (`10`) CLI summary exit mapping
  - [x] Isolate fetch-window cooldown/exhaustion evidence by actual provider
  - [x] Cache unsupported-series markers only for canonical full-history probes,
        and bootstrap ingestion bounds from connected, provider-certified
        on-demand coverage
  - [x] Preserve one provider-certified contiguous ingestion anchor; cache disjoint
        candle clusters without widening that anchor
  - [x] Never resume from a provider tail cursor marked non-contiguous; retry from
        the newest certified candle instead
  - [x] Clear unsupported markers after a successful nonempty external `POST /ingest`
        without treating external candle extrema as certified anchor coverage
  - [x] Add focused regressions for provider isolation, disjoint coverage,
        non-contiguous tail recovery, and external ingest marker clearing
  - [x] Re-run final unit/build/format/shell/Compose/browser checks, commit, push,
        and confirm a clean worktree

## Review

- Fixed the interrupted Yahoo clamp: 1m retention is ~30 days while each
  request is limited to seven days. Live AAPL probes confirmed historical
  7-day pages succeed through days 28→21 and ranges older than 30 days return
  422. Yahoo's extra out-of-window current tick is now filtered.
- Backfill input validates/deduplicates symbols, reruns refresh the mutable tail
  forward in bounded windows before resuming older history, and interrupted
  one-window runs advance without leaving an interior gap. Provider-keyed
  window rows cache only certified effective coverage; retention-clamped Yahoo
  empty suffixes resume behind that range, and Alpaca overshoot cannot certify
  discarded bars. Provider-tagged wall-clock tail cursors persist empty/no-trade
  coverage without inventing candle bounds. A contiguous cursor remains part of
  the certified frontier, so a later nonempty page can advance through no-trade
  windows; non-contiguous cursors are provenance only and are never used to skip
  past `newest_time` on a later run. Only canonical default full-history exhaustion
  writes the 24-hour unsupported marker; bounded probes do not. On-demand gap-fill
  records the same provider coverage and only initializes or extends bounds when it
  connects to the certified anchor; disjoint clusters stay cached. Nonempty external
  ingest clears unsupported state without certifying external extrema. Database/schema
  problems are fatal; canonical empty payloads alone mean exhaustion, while malformed
  nonempty payloads fail the series. Transient connection, response-body, 429, and
  5xx failures use up to three attempts.
- The full-US runner uses Bash, requires a Supabase-runtime-scoped `flock`,
  strictly validates `REFRESH`, imports only Alpaca credentials from the app
  env, and cleans failed atomic-list temp files. It builds the current image
  once, remaps fatal build status 10 to 2, continues only when an interval
  backfill reports partial status 10, returns 10 if any remain, and immediately
  propagates every other nonzero status. Oversized `MIN_FREE_GB` values are
  rejected before multiplication, so Bash integer overflow cannot bypass the
  disk-capacity preflight.
- Verification: 55 tests (54 passed; the real-`flock` serialization test was
  expected-skipped because this macOS host lacks `flock`); TypeScript build;
  targeted Prettier; Bash/JavaScript syntax; migration 007 applied twice;
  current Docker image build; a real Postgres contiguous/non-contiguous cursor
  smoke; bounded Compose AAPL daily backfill (1 series, 0 failures, 1 row); fresh
  NASDAQ download (12,690 symbols); transient downloader retry; and an earlier
  local Postgres smoke test with
  GOOGL/AMZN/IWM × all 11 intervals. All 33 series completed with
  zero failures and zero empty series. The 1m bounds reached 2026-07-08
  (~8,500 bars each); daily bounds reached AMZN 1997, IWM 2000, GOOGL 2004.
- Browser/devtools verification: Playwright rendered NVDA daily history back to
  1999; all eight paginated `/api/stocks` calls returned 200, and lake logs show
  eight matching `/candles` 200s (4–316ms). Both HiDPI chart canvases, OHLC legend,
  volume, indicators, quote card, and full time axis rendered correctly. Devtools
  reported zero console warnings or errors. The browser tab, Next process, lake
  container, and temporary Compose network were removed afterward.

---

# Production data-volume migration — Plan

## Goal

Move the production Supabase runtime from the 30 GiB VM root filesystem to the
verified-empty 1,590 GiB disk without changing its application-facing path or
losing any stored market data. Keep independent physical and logical rollback
assets, and do not start the full-US backfill as part of the migration.

## Checklist

- [x] Identify the exact blank 1,590 GiB device and verify it has no filesystem,
      partition, mount, or existing data.
- [x] Create physical runtime, logical Postgres, and `/etc/fstab` rollback copies.
- [x] Partition and format the disk as ext4, mount it by UUID with `noatime`, and
      copy the runtime offline with a zero-difference verification pass.
- [x] Restart and validate all Supabase/lake containers, database records,
      transactional writes, lake endpoints, filesystem writes, boot persistence,
      and service health.
- [x] Render a production AAPL daily chart and inspect its stock requests, browser
      console, and page-error log.
- [x] Record the mounted volume and retained rollback assets in project docs.

## Review

- `/home/ooo/procharts-supabase/runtime` is now the unchanged runtime path on the
  dedicated ext4 filesystem. It has 1,588.42 GiB total and 1,572.42 GiB available.
- All 12 containers restarted successfully. Postgres preserved 153,643 candles,
  one ingestion-state row, and seven fetch-window rows; database and filesystem
  write tests passed, and the lake health and candle endpoints returned 200.
- Production browser QA rendered AAPL daily history back to 1984. All observed
  `/api/stocks` history requests returned 200, with no console or page errors.
- Retained rollback assets are
  `/home/ooo/procharts-supabase/runtime.root-backup-20260807T122515Z`,
  `/home/ooo/procharts-supabase-pre-storage-migration-20260807T122132Z.sql.gz`,
  and `/etc/fstab.procharts-before-storage-20260807T122515Z`.
- The 12,690-symbol production backfill was not launched; source selection remains
  a separate explicit operator decision.

---

# Production full-US backfill launch — Plan

## Goal

Launch the resumable 12,690-symbol backfill only on the production VM, using
Alpaca IEX for deeper intraday history and Yahoo for daily/weekly/monthly data
and automatic intraday fallback. Keep the live app responsive, preserve at least
the runner's 1,000 GiB start guard, and retain an auditable service log.

## Checklist

- [x] Confirm mixed-provider routing, interval order, resumability, locking, and
      fatal/partial exit behavior in the deployed runner.
- [x] Verify the production commit, Alpaca credential presence, free-space guard,
      container health, and absence of another backfill process.
- [x] Launch the runner as a production-only persistent service with
      `USE_ALPACA=1` and `ALLOW_LARGE_BACKFILL=1`.
- [x] Verify the refreshed universe, image build, first-interval progress,
      database growth, disk headroom, app health, and service journal.
- [x] Record the production unit and initial verification, then commit and push
      the documentation with a clean worktree.

## Review

- Launched at 2026-08-07 15:53:38 IDT from production commit `9a72e2c` as
  `procharting-us-backfill-alpaca-yahoo.service`. The system unit runs as `ooo`,
  does not restart automatically, uses a 500 ms upstream delay and 1,000 GiB
  start guard, and keeps its durable log at
  `/home/ooo/procharts-supabase/runtime/backfill-runs/full-us-alpaca-yahoo-20260807.log`.
- The refreshed production universe contains 12,694 symbols. The current mixed
  mode routes all eight intraday intervals to Alpaca IEX first and uses Yahoo for
  daily/weekly/monthly history plus intraday fallback.
- Initial verification found the unit active with its exclusive lock held. It
  reached 101 daily symbols and 303,460 daily rows; the total candle count grew
  from 153,643 before launch to 380,385 while disk use remained 1% and the lake
  stayed healthy. Expected unsupported/incomplete symbols are isolated as
  per-series failures, so the interval continues and the final unit may report
  partial status `10` for an operator rerun.
- Chromium/CDP and Playwright both rendered the production AAPL daily chart
  during ingestion. More than five paginated AAPL history calls returned 200,
  with no AAPL request failures, same-origin console errors, or page errors.
- The transient service survives SSH logout but not a VM reboot. The stored
  ingestion state is resumable; after a reboot, launch a new unit. Avoid a normal
  production deploy while this run is active because deploy and backfill both
  build or consume the mutable `procharting-market-data:local` image tag.

---

# Scanner subject-specific filter menus — Plan

## Goal

Replace the scanner rail's generic placeholder experience with a field-specific
menu for each visible stock-screening subject. Preserve the existing validated
manual editor for custom values, but make the first click present only presets,
categories, rating choices, or date windows that make sense for that field.

## Checklist

- [x] Capture the current ProCharting filter drawer and inspect TradingView's
      Price, Change %, Market cap, P/E, EPS growth, Dividend yield, Sector,
      Analyst rating, Performance, Revenue growth, ROE, Beta, and earnings-date
      menus as behavioral references.
- [x] Add a small typed preset model for the requested numeric, percentage,
      categorical, rating, and date fields, including explicit timeframe or
      reporting-period context where the underlying scanner field is fixed.
- [x] Open rail fields on their searchable subject-specific choices while keeping
      Add filter and Manual setup available for arbitrary supported conditions.
- [x] Make every one-click choice apply a real `ScannerFieldFilter`, including a
      validated missing-value condition for the Analyst rating "No rating" choice.
- [x] Add focused engine and Playwright coverage for preset application,
      categorical menus, dynamic earnings windows, Manual setup, filter summaries,
      and saved request payloads.
- [x] Update `ARCHITECTURE.md` with the subject-specific menu boundary and the
      shared engine behavior discovered during this change.
- [x] Run scanner unit tests, typecheck/lint or formatting checks, Playwright and
      in-app browser/devtools visual QA at desktop and narrow widths, then remove
      temporary screenshots and stop local test processes.
- [x] Review the final diff, commit, push, and confirm the worktree is clean.

## Review

- The requested rail fields now open searchable, subject-specific TradingView-style
  choices: numeric/range presets for valuation and growth fields, sector and analyst
  categories, and relative earnings windows. Fixed-period fields state their 1-day,
  1-month, TTM/YoY, trailing-12-month, or 1-year context in the menu.
- One-click choices create normal validated scanner filters. Analyst “No rating” is
  limited to the analyst field, rating bands account for fractional recommendation
  scores, and date equality/ranges include the complete UTC calendar day. “Previous
  5 days” and “Next 5 days” each cover exactly five dates and exclude the separate
  current-day preset.
- Manual setup remains available for custom values. Contextual fields chosen through
  Add filter return directly to the catalog, while moving-average preset/manual
  navigation remains unchanged. The actual opener now exposes the filter dialog’s
  `aria-expanded`, `aria-controls`, and dialog relationship.
- Verification passed: scanner engine tests, test-app TypeScript, targeted ESLint,
  `git diff --check`, and all 19 scanner Playwright tests (including 390×844 layout,
  keyboard focus, saved payloads, and moving-average compatibility). A final live
  in-app browser/DevTools pass applied recent earnings `2026-08-02`–`2026-08-06`,
  received 200, and produced no console warnings or errors. Temporary browser/test
  processes and generated artifacts were removed.

---

# Scanner Market Cap and P/E sorting — Plan

## Goal

Allow scanner users to sort the complete filtered result set by Market Cap or P/E
from either table view where those columns appear, while keeping unavailable
fundamental values at the end of the results in both directions.

## Checklist

- [x] Extend the shared scanner sort-key contract with `marketCap` and `peRatio`.
- [x] Make numeric sorting deterministic for optional fundamental values and add
      focused engine regressions for ascending, descending, and missing values.
- [x] Enable the Market Cap and P/E header controls in the Custom and Valuation
      table views using the existing accessible sort interaction.
- [x] Update `ARCHITECTURE.md` with the newly supported scanner sort keys and
      missing-value behavior.
- [x] Run scanner tests, TypeScript/lint checks, and Playwright/devtools browser
      verification; remove generated test artifacts and stop test processes.
- [x] Review the diff, record results below, commit, push, and confirm a clean
      worktree.

## Review

- Added `marketCap` and `peRatio` to the validated shared sort contract and to
  the existing sortable headers in both Custom and Valuation views. Sorting
  remains server-side and therefore applies before pagination.
- Optional or non-finite fundamentals are placed after populated rows for both
  ascending and descending sorts; focused engine coverage proves both new keys,
  both directions, and the missing-value behavior.
- Verification passed: scanner engine tests, test-app TypeScript, targeted
  ESLint, and `git diff --check`. A live Playwright/devtools pass exercised all
  four sort directions, confirmed 200 responses carrying `sort=marketCap` and
  `sort=peRatio`, verified ordered rows and `aria-sort` in Custom and Valuation,
  and reported no browser warnings or errors. The local tab and dev server were
  closed, with no generated screenshots or test artifacts left behind.

---

# Multi-stock Strategy Lab backtesting — Plan

## Goal

Extend the existing deterministic, single-instrument Strategy Lab so a trader can
run the same ProScript strategy against selected stocks or the complete curated
24-stock catalog. Keep the current chart run backward-compatible, compare each
stock as an independent-capital simulation, and surface coverage and partial data
failures without implying that the rows form a tradeable pooled portfolio.

## Design direction

- **Subject / audience / job:** an algo trader checking whether one strategy is
  robust across instruments; the single job is to move from one chart result to
  a trustworthy cross-stock comparison without leaving the lab.
- **Visual system:** retain the existing terminal palette (`surface-0/1/2`,
  `accent`, `positive`, `negative`, and border tokens), UI face, and monospaced
  data face. Do not introduce a separate branded panel or decorative palette.
- **Layout:** add a compact universe control to the execution rail, an accessible
  stock checklist when Selected is active, and a dense comparison ledger beside
  the existing Overview / Trades drill-down. On narrow screens the existing
  Editor / Results switch remains the primary layout boundary.
- **Signature:** the cross-symbol robustness ledger is the memorable element:
  deterministic rows expose return, drawdown, trade quality, buy-and-hold excess,
  tested bars/range, and failures in one scan-friendly matrix.

## Checklist

- [x] Map the current Strategy Lab, deterministic engine, stock-candle transport,
      curated catalog, automated coverage, and deployment constraints with
      CodeGraph and focused source inspection.
- [x] Add a small testable batch orchestrator that normalizes/deduplicates symbols,
      freezes one run timestamp, filters completed candles, limits concurrency,
      supports cancellation, preserves catalog order, and isolates per-symbol
      data/engine failures.
- [x] Wire the chart page's existing provider-aware `/api/stocks` candle path into
      Strategy Lab without adding a duplicate backend route or changing secrets.
- [x] Add Current chart / Selected stocks / All 24 stocks controls, searchable
      accessible selection, progress/cancel behavior, honest empty/error states,
      summary metrics, and per-symbol drill-down into the existing overview and
      trade ledger.
- [x] Add focused unit tests for batch-of-one parity, stable ordering, bounded
      concurrency, shared completed-candle cutoff, deduplication, aggregation,
      cancellation, and mixed success/failure runs.
- [x] Extend Playwright coverage for selected/all runs, request payloads,
      comparison/drill-down behavior, partial failures, keyboard semantics, and
      the existing 390×844 no-overflow contract.
- [x] Update `ARCHITECTURE.md` with the batch boundary, curated “all” definition,
      data-window semantics, resource limits, and independent-capital caveat.
- [x] Run the strategy/unit suites, TypeScript, targeted lint/format checks, and
      `git diff --check`; fix every relevant failure at its root.
- [x] Run live Playwright plus browser/devtools QA at desktop and mobile widths,
      inspect requests/console/layout, then remove screenshots and stop temporary
      processes.
- [x] Review the final diff, complete the review below, commit, push, and confirm
      the worktree is clean.

## Review

- Strategy Lab now supports Current, Selected, and All 24 modes. Selected choices
  persist locally; All is explicitly the curated `STOCK_SEEDS` catalog rather than
  the 12,694-symbol production universe. Current mode keeps its existing chart-
  snapshot auto-run behavior.
- `lib/strategyBatch.ts` runs the unchanged deterministic engine once per stock
  with independent initial capital, one frozen timeframe/UTC cutoff, a 1,000-bar
  cap, stable catalog ordering, three-request maximum concurrency, partial-failure
  isolation, and cancellation. The comparison ledger exposes tested bars/ranges,
  return, buy-and-hold excess, drawdown, trades, win rate, and profit factor, then
  drills into the existing Overview and Trades views. Aggregate figures are not a
  pooled portfolio, and the UI discloses unequal available histories.
- The searchable modal selector is keyboard-contained, restores focus on every
  dismissal path, remains named on mobile, and fits inside 390×844. Result drill-
  down moves focus to Overview, Trades visibly names the active symbol, provider
  errors wrap for keyboard/touch users, and complete/partial/cancelled/error states
  are distinct. All-failed runs do not display invented zero-performance metrics.
- Existing `/api/stocks` transport and regular-session provider behavior are
  reused. Caller cancellation now propagates through the app route, lake client,
  market-data HTTP handler, gap-fill worker, and Alpaca/Yahoo requests without a
  retry or provider fallback; ordinary timeouts keep the existing fallback rules.
  No route, schema, credential, environment value, or deployment service was added.
- Verification passed: full test-app unit chain, TypeScript, targeted ESLint and
  Prettier, `git diff --check`, market-data TypeScript build, and all 57 lake tests
  (56 passed, one expected `flock` skip on macOS). Six Strategy Lab Playwright
  scenarios passed, covering Current parity, selected drill-down/cutoff, All-24
  fan-out/partial failure, all-failure semantics, cancellation, and 390×844 layout.
- Final live in-app browser/DevTools QA ran real AAPL and MSFT daily requests with
  `limit=1000` and identical `endTime=1786117014375`; both returned 200 and 999
  completed bars. The exact ISO cutoff was visible, drill-down focus and Trades
  context were correct, mobile document width stayed 390px, Escape restored focus,
  and the console had no warnings or errors. Temporary browser, server, and
  Playwright artifacts were removed.

---

# Scanner continuous lazy loading — Plan

## Goal

Keep every matching scanner result in one continuously growing table instead of
splitting the universe across numbered pages. Fetch additional rows only as the
trader approaches the end of the current results so the initial scanner remains
responsive even for the full stock universe.

## Checklist

- [x] Trace the scanner client request/state/render flow, server pagination cap,
      existing Playwright mocks, and architecture documentation with CodeGraph
      and focused source inspection.
- [x] Replace numbered page navigation with offset-based 100-row batch loading
      that appends stable, de-duplicated rows and resets cleanly when filters,
      sorting, presets, or refresh state changes.
- [x] Add an intersection sentinel and compact progress/loading state so the next
      batch loads automatically on approach while initial, empty, and error states
      retain their existing behavior.
- [x] Add focused Playwright coverage proving that the first batch is requested at
      offset 0, scrolling requests the next offset, both batches remain in the same
      table, and numbered page controls are absent.
- [x] Update `ARCHITECTURE.md` to document the scanner's continuous client loading
      boundary while preserving server-side filtering and sorting before slicing.
- [x] Run scanner tests, TypeScript, targeted lint/format checks, and
      `git diff --check`; fix every relevant failure at its root.
- [x] Run live Playwright/in-app-browser and DevTools QA at desktop and mobile
      widths, inspect request offsets, console errors, and layout, then remove any
      generated artifacts and stop temporary processes.
- [x] Review the final diff, complete the review below, commit and push the scanner
      changes, and confirm the final worktree state.

## Review

- The scanner now requests server-sorted results in 100-row batches, appends each
  later offset into the existing table, and de-duplicates normalized row ids.
  Filter, sort, preset, reset, and refresh actions clear the accumulated rows and
  restart from offset zero.
- An intersection sentinel begins the next request near the result footer. The
  footer reports loaded/total progress, numbered previous/next controls are gone,
  and an incremental request failure keeps existing stocks visible with a retry.
- Focused Playwright coverage proves offsets 0, 100, and 200 grow one table from
  100 to 200 to all 205 mocked rows. The complete scanner file passes all 20
  desktop/mobile scenarios; the complete test-app unit chain, TypeScript,
  targeted ESLint/CSS formatting, and `git diff --check` also pass.
- Live in-app browser/DevTools verification loaded 100 of 11,343 real stock rows
  with `offset=0&limit=100`, then appended the next 100 with `offset=100` after
  scrolling. Desktop and 390×844 mobile layouts had no document overflow, the
  mobile table retained horizontal scrolling, and the console had no warnings or
  errors. Browser tabs, the dev server, Playwright output, and temporary review
  files were cleaned up.

---

# Dedicated advanced backtester with full US universe — Plan

## Goal

Restore the chart-docked Strategy Lab to its original single-symbol workflow and
move selected-symbol and full-universe execution into a dedicated `/backtester`
page reached through an **Advanced backtesting** link. The advanced page must use
the tracked NASDAQ Trader universe (currently 12,690 Yahoo-normalized US-listed
symbols) without retaining thousands of full candle/equity results or rendering
thousands of DOM rows.

## Architecture decisions

- The original Strategy Lab remains the fast chart-local editor/backtest view. It
  no longer owns universe selection, batch progress, or comparison tables.
- `/api/backtester/universe` proxies the market-data service's versioned repository
  snapshot from `services/market-data/symbols/us-stocks.txt`; the service image
  copies that snapshot beside its compiled worker. The API validates, deduplicates,
  and deterministically sorts the catalog and labels it precisely as US-listed
  symbols (the source also keeps ETFs and other Yahoo-compatible listed instruments).
- `/backtester` owns ProScript source, timeframe/bar inputs, selected/all scope,
  durable job progress/cancellation, aggregate metrics, and a bounded comparison
  table with chart links. Independent starting capital is used per symbol; this is
  a cross-sectional comparison, not a pooled portfolio.
- Selected and full-universe runs are frozen and persisted in Postgres. A
  market-data-side worker claims jobs with a lease, reads candle rows directly
  from the lake without request-time provider gap-fill/fallback, writes compact
  idempotent per-symbol results, survives restarts, and honors cancellation.
  Full-universe v1 is deliberately daily-only and one active job at a time.
- Successful rows retain scalar metrics, tested-range/coverage metadata, and
  failure classification only; candles, derived series, trades, equity curves,
  and compiled source are never persisted per row.
- The selector and comparison table have hard render caps (50 and 100 rows) with
  universe search and server result pagination, so the page's DOM and React work
  stay bounded at 12k+ symbols.
  The browser polls compact job state/results and may safely leave the page while
  the worker continues; Redis is not used because this deployment disables Redis
  persistence.

## Checklist

- [x] Trace the pre-multi-stock Strategy Lab, current batch/data path, full-US
      symbol snapshot, app navigation, deployment image, tests, and scaling risks
      with CodeGraph plus focused history/source inspection.
- [x] Restore the docked Strategy Lab component/CSS/call site to the original
      single-symbol behavior and add a clear Advanced backtesting link.
- [x] Add the validated full-US universe loader/API and package the snapshot in
      the market-data service image without changing `.env`.
- [x] Add durable backtest run/result migrations plus a cache-only worker/API with
      leases, restart recovery, idempotent rows, frozen inputs, progress polling,
      bounded concurrency, cancellation, and daily-only full-universe admission.
- [x] Share the exact ProScript engine with the worker and add compact execution
      while preserving existing metrics and compiling the strategy once per job.
- [x] Build the responsive `/backtester` page, full-universe selector, bounded
      server-paginated result table, progress/summary UI, and chart links.
- [x] Add parser/API, compact-batch, original-Strategy regression, dedicated-page,
      full-universe fixture, pagination, cancellation, accessibility, and mobile
      Playwright coverage.
- [x] Update `ARCHITECTURE.md` with the new route, universe source, browser-run
      lifecycle, quantitative semantics, safety limits, and persistence boundary.
- [x] Harden release-audit edges: allow valid one-character symbols, include the
      universe snapshot in non-Docker production builds, and preserve queue
      `Retry-After` guidance through the app proxy with focused regressions.
- [x] Run targeted and full unit tests, TypeScript, lint/format/diff checks, then
      live Playwright plus in-app-browser/DevTools QA at desktop and mobile sizes.
- [x] Remove generated browser/test artifacts, review only task-related changes,
      complete the review below, and report any unrelated dirty worktree files
      without modifying them.

## Review

- The chart-docked Strategy Lab is back to its original single-symbol editor,
  overview, and trade-ledger workflow. Its only batch-related addition is a clear
  **Advanced backtesting** link to the dedicated `/backtester` page.
- The advanced page runs selected universes of up to 500 symbols or the complete,
  validated 12,690-symbol bundled US-listed universe. Search and selection stay
  bounded in the browser, including valid one-character tickers, while result
  search/filtering and 100-row pagination remain server-side. Full-universe runs
  are daily-only, cache-only, capped at 1,000 completed bars per symbol, and
  require at least 90% cached-history coverage.
- Migration `008_strategy_backtests.sql` stores frozen runs, targets, compact
  per-symbol results, explicit profit-factor states, and aggregate summaries.
  The market-data worker adds transactional admission, request idempotency,
  fenced leases, stale-run recovery, cancellation, reload-safe progress, bounded
  queue capacity, and terminal-run retention cleanup without persisting candles,
  equity curves, or trades per symbol. App and worker execute the same shared
  ProScript engine, with independent starting capital per symbol rather than a
  pooled-portfolio claim. Local production builds and the service image both use
  the compiled universe snapshot; queue-capacity `Retry-After` headers survive the
  app proxy.
- Verification passed: the app unit suite; root TypeScript; market-data tests
  (76 passed, one expected macOS `flock` skip) and TypeScript build; MCP build;
  targeted ESLint/Prettier and `git diff --check`; eight Strategy Lab/backtester
  Playwright scenarios; root app and market-data Docker/Compose builds; migration
  apply/reapply plus concurrency and retention smoke tests. Live browser/DevTools
  QA completed a real cached AAPL run, restored it after reload, confirmed the
  12,690-symbol All scope, observed only 200/202 backtester responses with no
  console errors, and found no overflow at 390×844.
- `.env` was not changed. Task-created browser, Playwright, database-run, server,
  container, and temporary-image artifacts were removed; pre-existing artifacts
  and unrelated containers were left untouched.

---

# Advanced backtester light-default theme — Plan

## Goal

Make the dedicated `/backtester` workspace render with ProCharting's existing
light trading palette by default, without changing the chart workspace's saved
theme behavior or the restored single-symbol Strategy Lab.

## Design direction

- **Audience / job:** an algo trader reading dense strategy code, progress, and
  cross-symbol metrics for long sessions; the page should feel bright, precise,
  and low-glare rather than like a separate marketing surface.
- **Palette:** reuse the existing light terminal tokens: canvas `#f8f5fb`, paper
  `#ffffff`, quiet panel `#f0eef6`, ink `#1f1633`, violet action `#422082`, and
  accessible positive teal `#0f6f5d`. Preserve the existing negative/warning
  semantics and focus treatment with route-local contrast-safe tones.
- **Type / layout:** retain the product's Rubik UI face, monospaced market data,
  dense workbench structure, and bounded mobile layout. Theme only; no component
  rearrangement or new decorative treatment.
- **Signature:** keep the high-density result ledger as the visual anchor, using
  lavender surface separation instead of dark terminal contrast.

## Checklist

- [x] Inspect the backtester root, shared light tokens, chart theme boundary, and
      current Playwright coverage with CodeGraph and focused source inspection.
- [x] Mark `/backtester` as a light-themed terminal by default and make native
      controls use the light color scheme.
- [x] Add a focused regression proving the route exposes the light theme and its
      expected surface/text tokens without changing other page behavior.
- [x] Update `ARCHITECTURE.md` with the route-local theme ownership.
- [x] Harden the light route after visual audit: prevent dark viewport-canvas
      leakage, preserve theme cleanup on navigation, keep result-state contrast
      above WCAG AA, and assert the rendered background rather than tokens alone.
- [x] Run TypeScript, targeted lint/format/diff checks, and backtester Playwright;
      then inspect desktop and 390×844 layouts plus console/layout state in the
      live browser/DevTools workflow.
- [x] Remove generated artifacts, review the task-only diff, complete the review
      below, and prepare the branch for a task-scoped commit and push.

## Review

- `/backtester` now declares `data-theme="light"`, uses the shared pale-lavender
  and paper surfaces, and opts native inputs/selects into the light color scheme.
  Its own canvas is explicitly light instead of depending on the shared terminal's
  dark gradient being hidden by child panels.
- While the route is mounted, a document-level marker changes the root/body canvas
  and viewport chrome to the same light palette. Cleanup restores the previous
  marker on unmount, so the chart workspace keeps sole ownership of its persisted
  light/dark preference.
- Route-local result colors keep the financial semantics but deepen positive,
  negative, and warning tones for the dense 10px ledger. Their contrast remains
  at least 5.52:1 on both white and the light row-hover surface.
- Verification passed: root TypeScript, targeted ESLint and Prettier for the
  task-owned component/module/test files, `git diff --check`, and all seven
  advanced-backtester Playwright scenarios. The theme regression proves the
  rendered background has no dark image, checks the route and document canvases,
  validates the exact light/status tokens, and covers a scrolling 844×390 viewport.
- Live browser/DevTools review at 1440×900 and 390×844 confirmed the light editor,
  workbench, and symbol selector; the mobile document stayed 390px wide with no
  overflow, and the console contained no warnings or errors. The temporary tab,
  viewport override, mock service, dev server, and Playwright artifacts were
  removed.

---

# Advanced backtester symbol-selector discoverability — Plan

## Goal

Make selectable symbols visible as soon as **Choose symbols** opens. Keep the
50-row browser/render cap and live search across all 12,690 US-listed symbols,
but remove the misleading empty state that requires users to guess that typing is
mandatory.

## Checklist

- [x] Trace the selector open/search state, universe transport, 50-row cap, and
      existing Playwright mock coverage with CodeGraph.
- [x] Load the first 50 symbols for an empty query whenever the selector opens,
      while preserving request cancellation and the 250ms typed-search debounce.
- [x] Replace the empty-search instructions with clear browse/search status and
      an actionable true-empty state.
- [x] Add Playwright coverage proving symbols are immediately visible before the
      user types, then search and selection still work.
- [x] Update `ARCHITECTURE.md` with the browse-first selector contract.
- [x] Run TypeScript, targeted lint/format/diff checks, full backtester Playwright,
      and live desktop/mobile browser plus DevTools verification.
- [x] Remove generated artifacts, review the task-only diff, complete the review,
      and prepare a scoped commit and push.

## Review

- Opening **Choose symbols** now immediately requests and renders the first 50
  entries in the full 12,690-symbol US-listed universe. Typed searches retain the
  existing 250 ms debounce, aborted requests cannot replace newer results, and
  the browser still renders no more than 50 rows.
- Selector copy now describes browsing and searching, distinguishes loading,
  initial browse, filtered matches, selected-only mode, and a true service-empty
  state. Valid one-character symbols remain selectable.
- Verification passed: root TypeScript, targeted ESLint and Prettier,
  `git diff --check`, and all seven advanced-backtester Playwright scenarios,
  including the 390×844 mobile containment flow. The updated regression proves
  50 checkboxes and ticker `A` are present before typing, then confirms filtering
  and selection still work.
- Live in-app-browser QA against the real bundled universe observed the initial
  50-row response, ticker `A`, a one-result `MSFT` search, and successful
  selection. A fresh DevTools session contained no warnings or errors. Temporary
  tabs, servers, and Playwright output were removed; `.env` was not changed.

---

# Production advanced-backtester service recovery — Plan

## Goal

Restore the production `/backtester` universe so the page loads the complete
12,690-symbol US-listed catalog, opens the selector with stocks visible, and can
reach the durable backtest API without weakening its failure handling.

## Checklist

- [x] Reproduce the production failure through the public universe endpoint and
      browser DevTools, recording status/body without exposing credentials.
- [x] Verify the deployed app revision, `MARKET_DATA_URL` wiring, market-data
      container/process health, bundled universe asset, backtest routes, and
      migration state on the production VM using read-only checks first.
- [x] Fix the root cause at the smallest correct deployment/configuration/code
      boundary; do not change `.env` or add a frontend fallback that hides a
      service outage.
- [x] Add or update focused regression/deployment checks for the failure mode and
      update `ARCHITECTURE.md` if the production boundary changes or new behavior
      is discovered.
- [x] Run relevant unit/build/lint/format/diff checks plus Playwright coverage.
- [x] Validate production at desktop and 390×844: 12,690 total, 50 immediately
      visible symbols, filtering/selection, API responses, layout, and clean
      DevTools logs.
- [x] Harden the release gate so only an explicit opt-out can skip market data
      and the served universe must match the repository total, hash, and version.
- [x] Remove temporary artifacts/processes and complete the review below.
- [x] Commit and push the final hardening, run the production deployment, and
      confirm a clean worktree.

## Review

- Root cause: the production market-data container restarted 44 times because
  its Docker build omitted the repository-root `package.json`. Without the
  `"type": "module"` boundary, NodeNext emitted the shared ProScript module as
  CommonJS, and service startup failed while importing `compileProScript` as an
  ESM export. The app proxy consequently had no universe to return.
- The service image now copies the root manifest and smoke-imports the emitted
  ProScript module during the build. CI independently tests/builds the Node 22
  service and its production Docker image. Deployment now requires lake health,
  the exact repository universe snapshot, and that same snapshot through the app
  proxy; failures include Compose status and the last 120 service log lines.
  Missing prerequisites fail closed, while `PROCHARTS_MARKET_DATA_DEPLOY=off`
  explicitly bypasses both lake and proxy gates.
- Recovery deployment run `31207342681` published commit `9909143`. Production
  now serves universe `us-348ba01d570e8e70` with all 12,690 symbols. PM2 and the
  market-data container are running with zero restarts, database health is up,
  and recent service logs contain no fatal, syntax, or worker errors.
- Hardened deployment run `31208257082` then published commit `3e7e5d8` and
  passed the exact snapshot gates. Its final public probe returned HTTP 200 with
  total 12,690, hash `348ba01d570e8e708655bfd394250f8bf21b3ea7af8575724fb01875243e9f3f`,
  and version `us-348ba01d570e8e70`.
- Verification passed: 77 market-data tests (76 passed, one expected macOS
  `flock` skip), market-data TypeScript and Docker builds, in-image ProScript and
  universe smoke checks, the deployment harness, root TypeScript, and all seven
  backtester Playwright scenarios. Live desktop and 390×844 production QA showed
  `All 12,690`, 50 immediate selector rows including `A`, a one-result `MSFT`
  search, successful selection, HTTP 200 universe requests, and no horizontal
  overflow. In-app DevTools contained no warnings/errors; headless Chromium's
  only failed resources were unreachable Cloudflare/Google analytics scripts,
  not application assets or APIs.
- `.env` was not changed. The in-app QA tab, Playwright state, and temporary
  recovery Docker image were removed; the image is reproducibly rebuildable from
  the repository.

---

# Advanced backtester all-timeframe support — Plan

## Goal

Allow both selected-symbol and full **All 12,690** Advanced Backtesting runs on
every interval already supported by the market-data lake and shared ProScript
engine: `1m`, `5m`, `15m`, `30m`, `1h`, `4h`, `8h`, `12h`, `1d`, `1w`, and `1M`.
The durable worker remains cache-only, freezes one UTC cutoff per run, and never
fetches thousands of symbols from upstream while a backtest is running.

## Architecture decisions

- Use the existing canonical market-data `Interval` set end to end rather than
  creating a backtester-only timeframe vocabulary.
- Keep one active full-universe run, the 1,000-bar maximum, lease recovery,
  cancellation, compact per-symbol persistence, and server-paginated results.
- Keep the full-universe 90% requested-bar coverage requirement on every
  interval. Symbols without enough cached completed candles fail explicitly;
  shorter provider retention is not silently compared as equivalent history.
- Preserve completed-candle/lookahead protection for every interval, including
  calendar-month close handling for `1M` and the frozen `asOf` cutoff.
- Add a forward SQL migration that removes the deployed daily-only constraint;
  do not rewrite migration `008` or require manual production SQL.
- Keep the light responsive workbench and one timeframe control. Switching
  between Selected and All preserves the chosen interval instead of forcing `1d`.

## Checklist

- [x] Remove the full-universe `1d` restriction from service validation and add
      all-interval parser regressions while retaining invalid-timeframe rejection.
- [x] Add migration `009` to drop the deployed full-daily constraint idempotently
      and verify apply/reapply behavior.
- [x] Expand the Advanced Backtesting selector to all 11 intervals, preserve the
      choice across scope changes/restoration, and submit it unchanged for All.
- [x] Update the full-universe context copy to disclose cache-only execution and
      the 90% per-symbol coverage rule without implying equal provider depth.
- [x] Replace the daily-lock Playwright regression with all-timeframe selected and
      full-universe request coverage, including an intraday and monthly interval.
- [x] Add or strengthen worker/quant validation for completed bars and coverage on
      non-daily intervals where current tests do not already prove it.
- [x] Update `ARCHITECTURE.md` and market-data operator documentation for the new
      admission contract and data-depth caveat.
- [x] Run relevant service/app unit tests, TypeScript, lint/format, migration,
      Docker/build, and diff checks; fix every task-related failure at its cause.
- [x] Run Playwright plus live in-app browser/DevTools QA at desktop and 390×844,
      verify request payloads and console/network health, then remove artifacts.
- [x] Review the task-only diff, complete the review below, commit, push, deploy,
      verify production, and leave the worktree clean without changing `.env`.

## Review

- Selected and full-universe runs now share one 11-interval selector. Scope
  changes preserve the chosen interval, task requests carry it unchanged, and
  retention-aware bar recommendations remain editable without overwriting a
  trader-entered value.
- Migration `009` removes the original daily-only database constraint. Readiness
  fails closed while that constraint remains, and the durable worker keeps its
  cache-only 90% coverage rule on every interval.
- Completed-candle selection now filters every unsafe row. Epoch-bucketed
  `4h`/`8h`/`12h` aggregates receive an additional one-hour safety lag and two
  query guard rows, preventing constituent lookahead without shortening the
  requested executable window.
- The narrow workbench now constrains its grid column with `minmax(0, 1fr)` and
  wraps the full-universe coverage note. At 390×844 all major regions, Run, and
  Restore stay inside the viewport.
- Verification passed: migration apply/reapply plus transactional all-interval
  inserts, 80 market-data tests (79 passed and one expected macOS `flock` skip),
  market-data TypeScript/build and production Docker build, app TypeScript,
  targeted lint/format, optimized Next production build, and all eight
  backtester Playwright scenarios. Live desktop/mobile QA confirmed all 11
  options, recommendation and scope persistence, full-run disclosure, request
  behavior, and zero application console errors; only the isolated Docker
  browser's unreachable Google Analytics request failed.
- `.env` was not changed. Temporary browser state, servers, Playwright artifacts,
  and the one-off validation image were removed.

---

# Advanced backtester trade-quality Overview — Plan

## Goal

Turn the `/backtester` Overview into a complete, non-duplicated trading-performance
scorecard. New runs must report Net Profit, trade counts/outcomes, winner/loser
quality, per-trade return distribution, Profit Factor, Expectancy, Average R,
streaks, holding period, and reconciled long-versus-short performance for selected
or full-universe runs. Older completed runs must stay readable and show unavailable
new statistics as `—`, never fabricated zeroes.

## Design direction

- **Subject / audience / job:** a dense research ledger for a quant or discretionary
  trader whose single job is to judge strategy quality at a glance.
- **Palette:** retain the route's existing paper system—canvas `#f8f5fb`, paper
  `#ffffff`, accent `#422082`, positive `#0f6f5d`, negative `#ad285b`, and warning
  `#7a5a00`—rather than introducing unrelated dashboard-card colors.
- **Type:** retain the existing UI face for headings/labels and tabular monospace
  face for values. Exact labels may wrap; values remain tabular and scannable.
- **Layout:** keep the run-progress strip, remove its four duplicate ledger tiles,
  then use separate Performance, Trade profile, Long vs short, and Universe
  distribution ledgers. At 390 px, scalar metrics stay two columns and the semantic
  direction table stays within the viewport.
- **Signature:** a neutral two-row LONG/SHORT comparison tape that reconciles Net
  P&L and trade counts instead of treating short trades as visually negative.
- **Self-critique:** avoid a generic wall of KPI cards. Hairline ledger groups encode
  the real statistical levels (run, pooled trades, direction, universe), with no
  decorative motion or duplicate labels.

## Quant / persistence contract

- All pooled trade statistics include closed trades from successful symbols only;
  failed symbols never enter a numerator or denominator. Independently allocated
  initial capital remains in the run-level Net Profit percentage denominator.
- Winners have `netPnl > 0`, losers `< 0`, and flat trades count in Total trades but
  neither outcome count. Expectancy is total net P&L divided by all closed trades.
- Average and holding metrics merge sufficient sums and counts, never averages of
  per-symbol averages. Run streaks are the longest per-symbol streak because
  independent symbol timelines have no meaningful combined order.
- Average R uses net P&L divided by the valid frozen initial protective risk amount;
  ineligible trades are excluded and the eligible count remains visible.
- Persist a small deterministic centroid sketch for trade-return quantiles. The
  run-wide median is exact while uncompressed and visibly estimated after
  compression; never substitute a median of medians. Strip the internal sketch
  from public result payloads and finalized per-symbol JSON.
- Add metrics/summary schema versions inside existing JSONB. No SQL migration is
  needed. Mixed legacy/new resumed runs fail closed for enhanced aggregates, while
  legacy-derivable Net Profit/trade/win/loss/Expectancy values remain valid.

## Checklist

- [x] Extend the shared ProScript trade/metrics contract with holding duration,
      frozen initial risk/R, compact return-quantile statistics, extrema, streaks,
      return sums, and long/short sufficient statistics.
- [x] Extend durable metric normalization and run summarization with every requested
      field, nullable legacy handling, overall/directional Profit Factor states,
      cross-field reconciliation, and internal-sketch removal on finalization/API
      reads without changing the database schema or execution version.
- [x] Expand the frontend summary parser for camel/snake payloads, nullable counts,
      nested direction performance, finite/infinite/undefined ratios, and schema
      compatibility.
- [x] Rebuild Overview into non-duplicated Performance, Trade profile, Direction,
      and Universe groups; add explicit unavailable/infinite accessibility labels
      and quant disclosures.
- [x] Add engine, serializer/aggregator, legacy/mixed-version, direction/R/median,
      API-normalization-through-E2E, duplicate-label, and 390 px containment tests.
- [x] Update `ARCHITECTURE.md` and market-data operator documentation with formulas,
      approximation/eligibility rules, JSON schema evolution, and legacy behavior.
- [x] Harden every terminal path to remove aggregation internals atomically, reject
      corrupt v2 sufficient statistics, prove tighter/zero/non-adverse initial-risk
      handling, and align legacy documentation with the derivable v1 metrics.
- [x] Run service/app tests, TypeScript, lint, format, optimized builds, Docker,
      migration/readiness checks, and `git diff --check`; fix root causes.
- [x] Run Playwright plus live desktop/mobile DevTools QA, clean all artifacts and
      temporary processes, complete the review, commit, push, deploy, and verify
      production without changing `.env`.

## Review

- The Overview is now a non-duplicated research ledger with Performance, Trade
  profile, Long vs short performance, and Universe distribution sections. It
  reports every requested metric while the existing progress strip retains only
  run state/counts. The old capital-weighted, combined win-rate, and combined-PF
  tiles no longer duplicate the new scorecard.
- ProScript metrics schema v2 carries pooled sufficient statistics rather than
  averages of per-symbol averages. Flat trades remain in Total trades but not
  wins/losses and reset streaks; failed symbols never enter pooled statistics;
  Average R includes only trades with positive frozen entry risk; and long/short
  trade counts and P&L reconcile with the overall result. The deterministic
  33-centroid median sketch is marked `≈` after compression and is stripped from
  every terminal result path and every public response.
- Legacy and mixed-version runs retain v1-derivable Net Profit, counts, win rate,
  Profit Factor, winner/loser money, and Expectancy. V2-dependent return
  distribution, extrema, R, streak, holding-period, and directional values fail
  closed as `—`. Corrupt v2 sketches, negative side gross totals, and inconsistent
  cross-fields also fail closed instead of being normalized into plausible data.
- Validation passed on the rebased release tree: 87 market-data tests (86 passed,
  one expected macOS `flock` skip), affected app strategy suites, market-data and
  app TypeScript, targeted frontend ESLint and Prettier, optimized Next and Docker
  builds, the deployment harness, and `git diff --check`. All 11 backtester
  Playwright scenarios passed, including API normalization, duplicate-label,
  legacy, all-timeframe, accessibility, and 390 px containment coverage.
- Deployment run `31247245358` published feature commit `17480a9` successfully.
  Production serves universe `us-348ba01d570e8e70` with 12,690 symbols. Fresh AAPL
  run `39f8521d-18b8-4222-875d-2b4bfe217c57` completed on 1,000 daily bars with
  summary schema v2, 37 trades, reconciled long/short counts of 19/18, all requested
  labels exactly once, and no internal sketch in either result API. Live 1280 px
  and 390×844 QA showed the light theme, contained metric/table layouts, and an
  empty warning/error log.
- `.env` was not changed. The temporary production tab, viewport override, local
  Playwright result marker, test servers, screenshots, and Docker QA images were
  removed or reset.

---

# Advanced backtester date-window controls — Plan

## Goal

Let a trader choose an optional UTC **From** date and an inclusive UTC **Through**
date for selected-symbol or full-universe `/backtester` runs. The durable run must
freeze and restore that exact window, execute only completed cached candles inside
it on all 11 intervals, preserve the 1,000-bar safety cap, and never admit a future
or inverted range.

## Design direction

- **Subject / audience / job:** a quant research workbench for a trader who needs
  to reproduce a strategy over a named historical regime without translating
  calendar dates into epoch cutoffs.
- **Palette:** preserve the route's paper ledger (`#f8f5fb`, `#ffffff`, `#422082`,
  positive `#0f6f5d`, negative `#ad285b`, warning `#7a5a00`). Date selection is
  execution context, not a new colored dashboard state.
- **Type:** retain the UI face for labels and the tabular monospace face for date
  values, matching timeframe, bars, and run metadata.
- **Layout:** add one compact two-cell UTC date tape to the execution rail:
  `[ From yyyy-mm-dd ][ Through yyyy-mm-dd ]`. On narrow screens the tape occupies
  a complete row while the existing scope/timeframe/bar controls remain usable.
- **Signature:** use an inclusive **Through** label and a visible `UTC` marker so
  the control reads like a frozen research interval rather than two generic form
  fields.
- **Self-critique:** native date inputs are intentionally used for accessibility
  and platform familiarity. The distinctive choice is the restrained paired
  ledger treatment and precise inclusive/UTC language, not decorative calendar
  chrome or motion that would compete with the dense terminal.

## Architecture decisions

- Preserve `as_of` as the exclusive completed-candle cutoff. A chosen Through date
  maps to the next UTC midnight, clamped to the current instant for today; this
  includes that calendar day without including an unfinished bar.
- Add nullable `start_time bigint` through forward migration `010`. Null preserves
  every legacy run's existing latest-N-bars behavior. Non-null start time is
  inclusive on candle open time and must be positive and strictly earlier than
  `as_of`.
- Keep `requested_bars` as the maximum completed candles per symbol inside the
  window. Long ranges use the latest N bars and disclose actual history bounds;
  the UI calls this out rather than silently implying unbounded execution.
- Full-universe coverage remains 90%, but for an explicit window its denominator
  is the smaller of requested bars and a deterministic US-session/calendar bar
  estimate for the interval. Short windows therefore do not incorrectly require
  900 daily candles, while sparse/late-listed symbols still fail explicitly.
- Date fields participate in request-id idempotency, durable resources, restore,
  cancellation, lease recovery, and readiness. The cache-only/no-upstream rule and
  `BACKTEST_ENGINE_VERSION` stay unchanged.

## Checklist

- [x] Trace the existing UI → proxy → durable request → worker flow and record the
      date semantics/design decisions above before editing.
- [x] Add idempotent migration `010` for nullable `start_time`, its cross-field
      constraint, and readiness validation without rewriting older migrations.
- [x] Extend service request/resource/row mapping, validation, SQL insertion, and
      request-id equality so legacy null starts and frozen date windows are safe.
- [x] Filter completed candles by inclusive start plus frozen cutoff; make
      full-universe 90% coverage range-aware across all 11 intervals while keeping
      the bars cap and cache-only execution.
- [x] Add accessible From/Through UTC controls, client validation, restore and
      request mapping, precise context copy, and visible period metadata without
      regressing the light terminal or 390 px containment.
- [x] Add service, idempotency, worker, interval-boundary, migration/readiness,
      API-normalization, restore, request-payload, validation, and responsive
      Playwright regressions.
- [x] Update `ARCHITECTURE.md`, market-data operator docs, and this review with the
      date-window, bars-cap, coverage, legacy, and completed-candle contracts.
- [x] Run affected and full unit suites, TypeScript, targeted lint/format, migration
      apply/reapply, optimized builds, Docker/deployment harness, and diff checks;
      fix every task-related failure at its cause.
- [x] Run all backtester Playwright scenarios and live desktop/mobile DevTools QA,
      clean artifacts, review/commit/push, deploy, verify a fresh production dated
      AAPL run, and leave `.env` untouched and the worktree clean.

## Review

- The complete UI → proxy → durable queue → worker path now carries an optional
  paired UTC window. Blank dates retain latest-N behavior; a Through date maps to
  the following exclusive midnight; today remains bounded by the independently
  frozen `as_of`; and request-id retries compare both persisted boundaries.
- The worker executes only completed cached rows inside the window and then applies
  the Bars cap. Daily, weekly, monthly, and derived-hour completion boundaries are
  tested explicitly; dated weekly/monthly duplicates are canonicalized; legacy
  null-window completion behavior is unchanged.
- Full-universe admission uses the scheduled-session estimate only as a minimum
  total-row floor. Every completed stored provider row still executes, including
  off-session data, and the UI/Guide/docs disclose provider/session and present-day
  universe limitations rather than implying normalized history.
- Local validation is green: 98 market-data tests passed with one expected macOS
  `flock` skip; the service TypeScript/Docker builds, full app tests, root typecheck,
  targeted ESLint/format, optimized Next build, migration apply/reapply, database
  constraint probes, and all 12 backtester Playwright scenarios passed.
- Live desktop and 390×844 QA completed a real AAPL daily run over Jan 2–10, 2024.
  It persisted the inclusive dates, reported seven exact cached bars, showed the
  requested Overview metadata, stayed within the mobile viewport in the light
  theme, and produced no new browser warning/error logs.
- PR `#125` merged implementation commit `2ed18f5`; deployment run `31249973624`
  completed successfully. Fresh production run
  `c25d19b6-4184-4e1c-bd2f-b821a65c87c3` executed AAPL on seven daily bars from
  Jan 2 through Jan 10, 2024, and persisted both UTC dates plus the 1,000 Bars cap.
  Production remained light and horizontally contained at 390×844, with no browser
  warnings or errors.
- `.env` was not modified. Temporary servers, browser tabs/overrides, Playwright
  output, QA containers, and disposable validation images were removed.

---

# Advanced backtester live run statistics — Plan

## Goal

Restore the operational statistics a trader needs while a backtest is still
processing: Processed, Progress percentage, Successful, and Failed. The figures
must update with the existing run poll, remain visible from every results tab,
and coexist with the completed trade-quality Overview without duplicating its
strategy metrics.

## Design and architecture decisions

- Keep the existing light quant-ledger visual system and two-pixel progress rail.
  Add one compact four-cell statistics tape directly below the execution rail
  whenever a run exists, so starting on the Symbols tab never hides live progress.
- Read all four values directly from the durable run resource already refreshed by
  the two-second poll. No backend, persistence, or market-data contract changes are
  needed.
- Keep the tape for queued, running, cancelling, and terminal states so the final
  operational outcome does not disappear. Preserve the progressbar's accessible
  count announcement and give the visible percentage its own exact label.
- Remove the equivalent processed/success/failed prose from Overview while keeping
  run state, remaining work, elapsed time, and ETA there. The trade-quality
  scorecard remains unchanged.
- On narrow viewports, keep a two-by-two tabular tape inside 390 px without
  horizontal overflow.

## Checklist

- [x] Trace the polling, progress calculations, current header/Overview rendering,
      removed statistics, responsive styles, and existing test surface.
- [x] Implement the always-visible four-metric live statistics tape and remove
      duplicate Overview count prose.
- [x] Add targeted Playwright coverage for initial and polled values, percentage,
      failures, accessibility, terminal persistence, and 390 px containment.
- [x] Update `ARCHITECTURE.md` with the restored presentation contract.
- [x] Run targeted/full tests, typecheck, lint/format, optimized build, and
      `git diff --check`; fix task-related failures at their cause.
- [x] Validate desktop and 390 px behavior with Playwright plus in-app
      browser/DevTools, then remove generated artifacts and temporary processes.
- [x] Review the task-only diff, complete the review below, commit, push, verify
      deployment as applicable, and leave the worktree clean without changing
      `.env`.

## Review

- Restored Processed, Progress, Successful, and Failed as one always-visible
  operational tape driven directly by the existing durable run snapshot. It is
  visible while the automatically selected Symbols tab is open, updates on every
  poll, and remains after completed, partial, cancelled, or failed runs.
- The existing progressbar and two-second polling path remain unchanged. Overview
  now keeps only state, remaining work, elapsed time, and ETA before the canonical
  trade-quality scorecard, so the operational counts are not duplicated.
- Added a controlled polling regression that proves initial values, a running
  6,345 / 12,690 snapshot with 6,300 successes and 45 failures, the exact 50.0%
  calculation, accessible progressbar values, a terminal partial snapshot, and
  390 px containment. Existing completed-scorecard coverage now requires every
  operational label exactly once.
- Validation passed: the full app unit suite, root package/app TypeScript,
  targeted ESLint and Prettier, optimized Next production build,
  `git diff --check`, and all 13 backtester Playwright scenarios. The focused
  live-progress test also passed again after its final initial-state assertions.
- In-app browser/DevTools QA on the production build showed a four-column 1280 px
  tape and a contained two-by-two 390×844 tape. While Running it displayed 6,345
  processed, 50.0%, 6,300 successful, and 45 failed; the partial terminal state
  retained 12,690, 100.0%, 12,600, and 90. Overview exposed each operational label
  once, document overflow stayed false, and DevTools contained no warnings or
  errors.
- `.env` was not modified. The browser tab and viewport override were finalized,
  the temporary local API stub and production server were stopped, and Playwright
  output was removed.

---

# Dedicated backtester Trades tab — Plan

## Goal

Add a **Trades** tab to the dedicated `/backtester` page that presents the same
closed-trade ledger as the chart's regular Strategy Lab, while remaining bounded
and useful for selected-symbol and full-universe runs.

## Design and architecture decisions

- **Subject / audience / job:** a research ledger for a trader who needs to audit
  the actual fills behind aggregate backtest statistics. Preserve the route's
  existing light paper ledger, UI/monospace type pairing, violet tab accent,
  green/red P&L semantics, and compact density rather than introducing a new
  dashboard style.
- **Layout:** insert Trades between Symbols and Language guide. Reuse the regular
  Strategy Lab columns, add Symbol because a dedicated run can span many targets,
  and keep the table horizontally scrollable at narrow widths. A symbol search
  and Previous/Next paging rail bound both payload and rendering cost.
- **Signature:** each row reads as a cross-symbol execution blotter—Symbol and
  per-symbol trade number lead into Side, Entry/Exit, quantity, prices, fees,
  net P&L, and exit reason. This is the one necessary distinction from the
  single-symbol Strategy Lab ledger.
- **Self-critique:** copying trades into the existing Symbols response would make
  full-universe pages unbounded, while recomputing them on every tab visit would
  violate the durable-run model. Persist one compact JSON trade payload per
  indexed `(run, symbol, trade ordinal)` row and expose a separate paginated
  endpoint. This adds one table and one route but keeps every request bounded and
  lets run-retention cascades clean the data automatically.
- New runs execute the existing full ProScript result once per symbol, normalize
  the same metrics as today, and atomically persist its closed trades with the
  result. Legacy runs naturally return an empty ledger; no statistics are
  fabricated and no strategy is rerun on read.
- Forward migration `011` adds `strategy_backtest_trades` with service-role-only
  access and cascading ownership through the existing result row. Readiness checks
  the new relation so incompatible deployments fail before accepting durable jobs.

## Checklist

- [x] Add the forward trade-ledger migration, readiness check, durable trade types,
      atomic worker persistence, and paginated service query/API route.
- [x] Add the Next proxy and defensive frontend API normalization for paginated
      trade rows.
- [x] Add the accessible Trades tab, live refresh, symbol search, paging, ledger
      table, P&L/side styling, and precise running/empty/error states.
- [x] Add focused service, worker, API, migration/readiness, and Playwright
      regressions, including legacy-empty, multi-symbol, pagination, polling, and
      390 px containment behavior.
- [x] Update `ARCHITECTURE.md` with the durable trade-ledger and endpoint contract.
- [x] Run affected/full unit suites, TypeScript, lint/format, optimized builds,
      migration checks, and `git diff --check`; fix task-related failures at their
      cause.
- [x] Validate desktop and 390 px behavior with Playwright plus DevTools, remove
      generated artifacts/processes, complete the review below, commit, push, and
      leave the worktree clean without changing `.env`.

## Review

- Added a normalized `strategy_backtest_trades` relation, live-schema readiness
  check, atomic lease-fenced result/trade persistence, one-snapshot paginated
  service query, HTTP route, Next proxy, and defensive browser normalization.
- Added the dedicated Trades tab with the regular Strategy Lab ledger columns plus
  Symbol, bounded 100-row paging, server-side symbol search, active-run refresh,
  truthful legacy/empty/error/loading states, and contained mobile scrolling.
- Independent review found and fixed tab-away busy-state retention, split-snapshot
  count/page reads, misleading legacy copy, and missing direct proxy coverage.
- Verification passed: 100 market-data tests (99 passed, one expected macOS
  `flock` skip), market-data build, the complete app unit suite, root/app
  TypeScript, targeted ESLint and Prettier, optimized Next build, and all 20
  dedicated-backtester Playwright tests.
- Migration `011` applied idempotently twice. A rolled-back live PostgreSQL probe
  verified multi-trade success, error/no-trade writes, stale leases, duplicate
  retries, trade-failure rollback, result/run cascades, RLS, and role grants.
- Production browser/DevTools QA verified desktop paging/search and a 390 px
  viewport with no document overflow, a horizontally scrollable 770 px ledger,
  HTTP 200 from the real Next Trades proxy, and zero console warnings/errors.
  Temporary QA services, tabs, viewport override, and Playwright artifacts were
  removed; `.env` was not modified.

---

# Dedicated backtester report export - Plan

## Goal

Add CSV and PDF download actions to the dedicated `/backtester` results pane for
every terminal run that processed at least one symbol, including completed runs
and stopped/cancelled runs with partial data.

## Design and architecture decisions

- **Subject / audience / job:** this is a research handoff for a trader who needs
  to take a durable backtest snapshot out of the application. Keep the existing
  light quant-ledger visual language, UI/monospace type roles, square compact
  controls, and violet interaction accent. Reuse existing tokens and button
  grammar; no new palette, font, decorative motif, or design-system primitive is
  warranted for two utility actions.
- **Placement and signature:** place direct `CSV` and `PDF` actions at the right
  edge of the result-tab rail, making the report formats read like compact ledger
  output stamps instead of a generic floating download card. Collapse cleanly on
  the existing mobile results pane without changing the tab order or hiding the
  format names behind icons.
- **Eligibility:** the backend has no literal paused status. Treat a report as
  exportable when its run is terminal and `completed > 0`; this covers completed,
  partial, cancelled, and failed-after-progress outcomes while preventing empty
  queued/running/zero-row downloads.
- **Scalability and completeness:** generate both formats in the market-data
  service from deterministic PostgreSQL keyset batches rather than assembling
  report pages in browser memory. Terminal rows are immutable, and releasing the
  shared-pool connection between batches prevents slow downloads from starving
  workers or normal APIs. Stream each response through the existing Next proxy,
  propagate disconnect cancellation, validate final row counts, and keep memory
  bounded for full-universe reports with millions of stored trades.
- **CSV contract:** emit one standards-compliant UTF-8 CSV with a stable union
  schema and explicit `record_type` rows for report metadata, summary metrics,
  per-symbol results, and closed trades. This preserves one-file semantics while
  remaining parseable without section-specific header changes; quote spreadsheet
  formula prefixes as plain data and escape commas, quotes, and newlines. Preserve
  Unicode text and identify legacy runs whose aggregate trade count predates
  detailed ledger storage.
- **PDF contract:** stream a paginated landscape report with embedded DejaVu fonts,
  run metadata/error, summary metrics, every symbol result, repeated table headers,
  page numbers, and generation timestamp. Keep it human-readable and bounded by
  reporting the stored-trade count/status plus a clear pointer to CSV for the full
  ledger rather than attempting to print millions of trades.
- **Interaction and failure:** use compact buttons that run a lightweight,
  structured preflight before triggering the direct same-origin download, so the
  browser owns normal download progress and filenames without buffering the file.
  Keep both formats keyboard accessible, announce the requested download politely,
  and surface readiness/service failures in the results pane.
- **Scope:** add one export surface to the existing market-data API and a streaming
  Next proxy route; reuse durable result/trade tables without changing the schema,
  retention model, `.env`, or run lifecycle.

## Checklist

- [x] Trace terminal-state rules, durable result/trade storage, UI placement,
      responsive behavior, proxy conventions, and the export test surface; reject
      the initial unbounded browser-assembly design during independent review.
- [x] Add keyset-backed CSV/PDF stream builders with safe filenames, complete CSV
      data, Unicode fonts, legacy-ledger disclosure, and bounded PDF content.
- [x] Add the guarded market-data export API and streaming HTTP route with
      disconnect cancellation and download/cache headers.
- [x] Add a genuinely streaming Next proxy route that preserves download headers
      and allows long report generation without buffering the response.
- [x] Replace client-side builders with accessible direct CSV/PDF actions using the
      exact terminal-with-data eligibility rule and contained mobile layout.
- [x] Add focused service, route/proxy, and Playwright regressions for completed and
      stopped reports, zero-data/active suppression, multi-page PDF, complete CSV,
      escaping/Unicode, headers, streaming behavior, and error contracts.
- [x] Update `ARCHITECTURE.md` with the server-streaming export and report-format
      contract.
- [x] Run affected/full tests, TypeScript, lint/format, optimized build, dependency
      audit, and `git diff --check`; fix task-related failures at their cause.
- [x] Validate desktop and 390 px behavior with Playwright plus in-app
      browser/DevTools, render and inspect a generated PDF, then remove generated
      downloads, PDF PNGs, screenshots, test output, and temporary processes.
- [x] Review the task-only diff, complete the review below, commit, push, verify
      deployment as applicable, and leave the worktree clean without changing
      `.env` or `AGENTS.md`.

## Review

- Added guarded CSV/PDF export endpoints for any non-active run with processed
  data. The project has no literal paused lifecycle state, so stopped work is
  represented by cancelled/partial terminal runs; those remain exportable while
  queued, running, and terminal zero-data runs do not expose an export.
- Reports stream from the market-data service through the Next route without
  browser/proxy buffering. PostgreSQL result and trade reads use deterministic
  1,000-row keyset batches and release pooled connections between chunks. Streams
  stop on disconnect and verify final row counts so incomplete persistence cannot
  be presented as a complete report.
- CSV provides the full machine-readable record set: report metadata, summary,
  every symbol result, and every stored trade. It preserves Unicode and neutralizes
  spreadsheet formulas, including control-whitespace-prefixed payloads. PDF embeds
  DejaVu fonts and produces a paginated landscape report containing metadata,
  summary, run error, ledger status/count, and every symbol result; it points to CSV
  for the potentially millions-row trade ledger.
- Added compact, keyboard-accessible CSV/PDF controls to the result-tab rail. A
  structured preflight surfaces readiness/service errors before the same-origin
  download starts, while the browser retains native streaming progress and the
  server-provided filename. The controls remain contained at 390 px. Independent
  review also found and fixed a stalled-body edge case: preflight retains a bounded
  full-response timeout, while only the actual file transfer switches to the
  header-only streaming timeout.
- Verification passed: 114 market-data tests (113 passed plus the expected macOS
  `flock` skip), the complete app unit suite, market-data and optimized Next builds,
  root/app TypeScript, targeted ESLint and Prettier, and the full dedicated-
  backtester Playwright spec. The market-data production audit found zero
  vulnerabilities; the app audit's five findings are pre-existing and unrelated to
  the export dependencies.
- A generated five-page PDF was rendered and inspected page by page; Unicode,
  metadata, repeated headers, ledger disclosure, empty-value wording, and page
  numbers were correct. Final review additionally bounded newline-heavy run errors
  so PDFKit cannot create pages outside the report's header/footer counter. Browser/
  DevTools QA verified desktop and 390 px containment,
  successful preflight/download flow and filename, live-region feedback, no document
  overflow, and an empty console. Temporary services, downloads, render images, and
  QA artifacts were removed. `.env` and `AGENTS.md` were not modified.

# Free tier: signed-out 1D chart + drawing, everything else behind sign-in

## Checklist

- [x] Design first: `.pc-menu-item.is-locked` + `.pc-btn-toolbar.is-locked` added to
      `design/gallery/components/menus.html`, new `design/gallery/components/auth-gate.html`,
      registered in `gallery/index.html`, specs promoted into `design/DESIGN.md`
      (§ Menus → `menu-item -locked`, § Auth gate).
- [x] Shared auth modules: `lib/auth/supabaseBrowserClient.ts` (singleton),
      `lib/auth/authProviders.ts`, `lib/auth/useSupabaseAuthUser.ts`,
      `components/auth/AuthDialog.tsx`, `components/auth/AuthGate.tsx`.
- [x] Accounts are OAuth-only (Google + GitHub). Removed the email/password form, the
      password-security module and its generator from the product.
- [x] Drawing tools free for signed-out visitors: ~56 `isAuthenticated` guards removed from
      `app/page.tsx` (rail, tool selection, keyboard shortcuts, pointer/hover, canvas
      rendering, data attributes); `isAuthenticatedRef`/`wasAuthenticatedRef` and the
      sign-out teardown effect deleted.
- [x] Timeframe locked to `1d` for guests: `MenuOption.locked` + `onLockedSelect` on
      `ToolbarDropdown`, guard inside `updateActiveTimeframe`, `authResolved`-gated
      normalization effect.
- [x] Indicators dropdown gated (`locked`/`onLocked` props, plus guards in `addIndicator`
      and `openToolbarMenu`).
- [x] Widget bar gated: all three rail pages, all six rail extras, the collapse toggle;
      the bar is forced closed for guests.
- [x] `/scanner` and `/backtester` wrapped in `AuthGate`; scanner's duplicate Supabase
      factory replaced with the shared singleton.
- [x] Docs: `ARCHITECTURE.md § Access Tiers`.
- [x] Verified in the browser signed out and signed in; `next build`, `tsc`, unit suite,
      colour grep gate.

## Review

Changed `TEST/binance-chart-test/app/page.tsx`, `app/globals.css`, `app/scanner/page.tsx`,
`app/backtester/BacktesterClient.tsx`, five new files under `lib/auth/` and
`components/auth/`, and the `design/` layer.

The auth boundary was inverted relative to a public landing experience: drawing was the one
thing hidden from signed-out visitors, while indicators, every timeframe, the whole widget
bar and both secondary pages were wide open. It now reads: **the daily chart of any symbol
plus drawing is free; an account unlocks everything else.**

Three gate mechanisms, all ending at one OAuth dialog: `openAuthPanel(mode, label)` for
imperative paths, a `locked` option/prop for controls that should stay visible (dimmed copy
+ lock glyph, still clickable — locked is deliberately *not* disabled, since the click is
what opens the dialog), and `AuthGate` for whole routes. Route middleware could not be used
because the Supabase session lives in `localStorage`, not cookies.

The one subtle correctness point is `authResolved`. Presentation keys off `isAuthenticated`
directly, but any *state normalization* (snapping panes back to 1D, resetting indicators to
the defaults, closing the widget bar) waits for the session to resolve — otherwise a
signed-in reload would clobber the restored layout during the pre-session tick. That
normalization is view-only, so `procharting.chartLayouts` survives a sign-out untouched;
verified by signing out with a 5m/3-indicator layout and confirming localStorage still held
5m and 3 indicators while the screen showed 1D and 2.

Verification: signed out — 1D chart renders, drawing rail present, a trendline drawn and
still there after reload, locked intervals prompt "Sign up to use other timeframes",
Indicators and all six widget-bar rail entries prompt with their own labels, `/scanner` and
`/backtester` show the blurred wall and open the dialog in place. Signed in (local Supabase
test user) — no locks, saved 5m/3-indicator layout restored, both pages render unwrapped.
`next build`, `tsc --noEmit`, the unit suite and the no-new-hardcoded-colours grep gate all
pass; console clean.

Note: `next dev --turbopack` fails to resolve `lib/strategy.ts`'s
`../../../packages/proscript/src/index.ts`. That is pre-existing and unrelated — the webpack
dev server and `next build` both resolve it fine, and verification was done on webpack dev.
