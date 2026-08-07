# Market Data Lake — Implementation Plan

## Goal

A separate, Dockerized **market-data service** ("the lake") that collects and stores
historical OHLCV candles in our self-hosted Supabase Postgres and serves them to the
app. The app (Next.js API routes + MCP candle path) asks the lake **first**; the lake
fetches **only the missing ranges** from external APIs (Binance spot/futures/COIN-M,
Bybit spot/linear/inverse, Yahoo/Alpaca for stocks+indices) and persists everything it
fetches, so the database grows into a full historical archive over time.

## Architecture (decisions)

- **Service**: `services/market-data/` — standalone Node 22 + TypeScript project
  (own package-lock, not in pnpm workspace), zero HTTP framework (`node:http` + `pg`
  are the only runtime deps), tsc build for Docker, `--experimental-strip-types` for
  local dev/tests (same pattern as the app's tests).
- **Database**: existing self-hosted Supabase Postgres (`supabase-db` container,
  network `supabase_default`). New migration
  `infra/supabase/migrations/006_market_data_candles.sql` applied via the existing
  `supabase.sh migrate`. Service connects with its own small `pg.Pool` to
  `supabase-db:5432` (container) or `127.0.0.1:${POOLER_PROXY_PORT_SESSION}` (local).
- **Schema** (`public`, RLS-enabled, anon/authenticated revoked — same pattern as
  migrations 003/005):
  - `market_candles(venue, symbol, interval, time bigint ms, o/h/l/c/v, PK venue+symbol+interval+time)`
    — upsert `ON CONFLICT DO UPDATE` so restated tails self-repair.
  - `market_fetch_windows(...)` — logs every upstream fetch window; avoids
    re-hammering upstream for known-empty ranges (cooldown per range).
  - `market_ingestion_state(venue, symbol, interval, oldest_time, newest_time)` —
    resumable backfill progress.
- **API contract** (drop-in for the 6 existing routes — same `?symbol&interval&limit&endTime`
  params, same oldest-first tuple array `[ms,o,h,l,c,v]`):
  - `GET /health`
  - `GET /candles?venue&symbol&interval&limit&endTime&startTime` → tuples +
    `X-Market-Data-Source: db|mixed|upstream` / `X-Market-Data-Bars` headers.
  - `POST /ingest` — bulk upsert (used by the backfill CLI and future producers).
- **Gap-fill logic** (`gapfill.ts`): read cache window → tail stale?
  (`min(intervalMs, 4h)`) → head short? → fetch missing head/tail upstream (skip if
  `market_fetch_windows` has the same range inside a cooldown) → upsert → re-read →
  return. Boundary-based coverage (head/tail), never interior-density based, so stock
  weekends/holidays don't cause refetch loops.
- **Upstream adapters** ported from the app's proven code (explicit duplication
  boundary — the lake is independent): Binance klines ×3, Bybit kline (+category,
  interval map, reverse), Yahoo chart (+60m→4h/8h/12h aggregation, per-interval
  lookback caps), Alpaca intraday (same env keys, US symbols only, Yahoo fallback).
- **App integration** (minimal, fallback-safe):
  - New `TEST/binance-chart-test/lib/market-data.ts` client (2s timeout, returns
    `null` on any failure).
  - 6 candle routes + `lib/mcp/candles.ts`: try lake first, on `null` fall back to
    the **unchanged** existing upstream code. If the lake is down the app behaves
    exactly as today.
  - Browser code untouched (still calls `/api/*`).
- **DevOps**:
  - `services/market-data/Dockerfile` (node:22-bookworm-slim multi-stage, like root).
  - `services/market-data/docker-compose.yml` — joins external `supabase_default`
    network, publishes `127.0.0.1:8080`. Canonical, also used on the VM.
  - Root `docker-compose.yml` — `include:` the service file (fallback: inline block
    if compose is too old) so the local full stack gets `MARKET_DATA_URL=http://market-data:8080`.
  - VM: `docker compose -f services/market-data/docker-compose.yml up -d --build`
    next to the existing Supabase runtime; app env gets `MARKET_DATA_URL=http://127.0.0.1:8080`
    (documented; VM env file edit is a manual/deploy step).
- **Backfill CLI** (`src/backfill.ts`): `--venue --symbols|--catalog --intervals
  --from --sleep-ms`, walks 1000-bar windows backwards, resumable via
  `market_ingestion_state`, rate-limit friendly. Catalogs from Binance exchangeInfo /
  Bybit tickers; stocks need explicit `--symbols` (Yahoo has no free catalog).

## Checklist

- [x] 1. Migration `006_market_data_candles.sql` (3 tables, RLS, indexes;
      venue CHECK narrowed to `stocks`/`indices` per user decision)
- [x] 2. Service scaffold: package.json, tsconfig, Dockerfile, .dockerignore, compose
- [x] 3. `src/config.ts` + `src/db.ts` (pool, upsert, window reads, fetch log, state)
- [x] 4. Upstream adapter: stocks.ts only (yahoo+alpaca) — crypto de-scoped by user,
      Binance/Bybit stay direct in the app
- [x] 5. `src/gapfill.ts` coverage/gap-fill + unit tests (15/15 pass)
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
  15/15 unit tests pass, `tsc` build clean, Docker image builds and serves.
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

**Deploy (VM)**: `docker compose -f services/market-data/docker-compose.yml up -d --build`
next to the Supabase runtime, add `MARKET_DATA_URL=http://127.0.0.1:8080` to the
app env, restart app. Details in `services/market-data/README.md`.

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
