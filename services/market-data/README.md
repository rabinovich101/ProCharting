# ProCharting Market Data Lake

A self-hosted candle archive for stocks and indices. It stores every OHLCV bar
it has ever fetched in the self-hosted Supabase Postgres and serves them to the
ProCharting app. The app asks the lake **first**; the lake fetches **only the
missing ranges** from upstream providers (Alpaca → Yahoo fallback) and persists
everything, so the archive grows with every request. Crypto venues are out of
scope for now — they keep flowing through the existing proxy routes.

## Flow

```text
browser ──► Next /api/stocks ──► market-data lake ──► Supabase Postgres (cached bars)
                   │                    │
                   │                    └─► Alpaca / Yahoo (missing head/tail only)
                   └─► (fallback, lake down) Alpaca / Yahoo direct — pre-lake path
MCP backtest_proscript (yahoo) ─ same lake-first contract
```

The lake answers with the exact contract the app's candle routes already use:
`GET ?symbol&interval&limit&endTime` → oldest-first `[ms, open, high, low, close, volume]`
tuples. App integration is a few lines in `app/api/stocks/route.ts` and
`lib/mcp/candles.ts` (`TEST/binance-chart-test/lib/market-data.ts`); every caller
falls back to the direct upstream path when the lake is down or unconfigured.

## API

- `GET /health` → `{ "ok": true, "db": "up" }`
- `GET /candles?venue=stocks|indices&symbol=AAPL&interval=1d&limit=1000&endTime=<ms>&startTime=<ms>`
  → tuple array + `X-Market-Data-Source: db|mixed|upstream`, `X-Market-Data-Bars` headers.
  `startTime` is optional; without it you get the latest `limit` bars at or before `endTime`.
- `POST /ingest` — `{ "venue", "symbol", "interval", "candles": [[ms,o,h,l,c,v], ...] }`
  bulk upsert (max 50k rows). Used by the backfill CLI and future producers.

## How gap-filling works

For each request the lake reads its cache window, plans missing ranges
(boundary-based: stale **tail** older than `min(interval, TAIL_STALE_CAP_MS)`,
short **head** vs. `limit`/`startTime`), fetches those ranges upstream, upserts
them, and re-reads. Interior gaps (weekends, holidays) never trigger refetches.
`market_fetch_windows` records every upstream window; an identical window is
never refetched inside `FETCH_WINDOW_COOLDOWN_MS`, so closed sessions and
known-empty ranges can't cause request loops. Restated/forming tail bars
self-repair via `ON CONFLICT DO UPDATE`.

## Database

Schema lives with the other app migrations:
`infra/supabase/migrations/006_market_data_candles.sql`
(`market_candles`, `market_fetch_windows`, `market_ingestion_state`; RLS on,
anon/authenticated revoked). Apply it with the existing tooling:

```sh
sh infra/supabase/scripts/supabase.sh migrate
```

## Run locally

Prereqs: the Supabase stack is installed and running
(`sh infra/supabase/scripts/supabase.sh start`).

```sh
eval "$(sh services/market-data/scripts/local-env.sh)"   # exports POSTGRES_PASSWORD + DATABASE_URL

# Option A — Docker (joins the supabase_default network):
docker compose -f services/market-data/docker-compose.yml up -d --build

# Option B — bare metal dev loop (no build step, Node ≥ 22.7):
cd services/market-data && npm install && npm run dev
```

The service listens on `127.0.0.1:8080`. Point the app at it:

```sh
# TEST/binance-chart-test/.env.local
MARKET_DATA_URL=http://127.0.0.1:8080
```

The root `docker-compose.yml` `include:`s this service, so the full stack
(app + redis + market-data) also comes up with `docker compose up` from the
repo root (app gets `MARKET_DATA_URL=http://market-data:8080` automatically).

## Backfill (collect as much history as possible)

```sh
eval "$(sh services/market-data/scripts/local-env.sh)"
cd services/market-data

# bare metal:
npm run backfill -- --symbols=AAPL,MSFT,^GSPC --intervals=1d,1w
npm run backfill -- --symbols=AAPL --intervals=1h --from=2022-01-01

# or in the container:
docker compose -f docker-compose.yml run --rm market-data \
  node dist/backfill.js --symbols=AAPL,MSFT --intervals=1d
```

Walks backwards from `--to` (now) until upstream is exhausted or `--from` is
reached; resumable via `market_ingestion_state`. Yahoo caps intraday history
(1m→7d, 5m/15m/30m→60d, 1h+→730d); daily/weekly/monthly go back decades.
`--sleep-ms` (default 250) throttles between windows; `--max-windows` (default
50) bounds one run.

## Configuration

| Var | Default | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | — (required) | Postgres connection (Supabase `postgres` db) |
| `PORT` | `8080` | HTTP listen port |
| `DB_POOL_MAX` | `4` | pg pool size |
| `FETCH_TIMEOUT_MS` | `12000` | upstream fetch timeout |
| `TAIL_STALE_CAP_MS` | `14400000` (4h) | tail staleness cap: `min(interval, cap)` |
| `FETCH_WINDOW_COOLDOWN_MS` | `3600000` (1h) | identical-window refetch cooldown |
| `MAX_LIMIT` | `5000` | `limit` ceiling (mirrors the app route) |
| `ALPACA_API_KEY` / `ALPACA_SECRET_KEY` | — | optional; enables Alpaca for US intraday (same names the app uses) |

## VM deployment

Automatic: merging to `main` triggers the `Deploy VM` workflow
(`.github/workflows/deploy-vm.yml` → `scripts/deploy-vm.sh`), which runs the
Supabase migrations, then builds/starts the lake container next to the Supabase
runtime (`docker compose --env-file <runtime>/.env up -d --build`), exports
`MARKET_DATA_URL=http://127.0.0.1:8080` into the app process environment on
every deploy (persisted across reboots via `pm2 save`; also appended to
`/etc/procharts/app.env` when that file is writable — an admin-set value
always wins), and rebuilds/restarts the app. A lake
failure never blocks the app deploy — the app falls back to direct upstreams.
Set `PROCHARTS_MARKET_DATA_DEPLOY=off` on the runner to skip the lake entirely;
`PROCHARTS_MARKET_DATA_PORT` changes the port on both sides.

Manual equivalent on the VM, in the repo checkout:

```sh
docker compose --env-file /home/ooo/procharts-supabase/runtime/.env \
  -f services/market-data/docker-compose.yml up -d --build
```

The port is bound to localhost only; the app reaches it over the loopback
interface. No auth token is needed as long as the port stays unpublished —
keep it that way.

## Tests

```sh
cd services/market-data
npm test          # unit: gap-fill planning, yahoo/alpaca parsing, aggregation
npm run build     # typecheck + emit dist/
```
