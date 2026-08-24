# Local scanner microservice (`services/scanner`)

## Context

The `/scanner` workbench sources its entire US stock universe from two
`POST https://scanner.tradingview.com/america/scan` calls that run on the user request path
(`app/procharts/lib/scannerProviders.ts`). This task moves every price/volume/technical field
onto the local Postgres candle lake behind a new `services/scanner` microservice. TradingView
survives only as a scheduled background fundamentals snapshot — never on a user request.

Approved decisions:

| Decision | Choice |
|---|---|
| Fundamentals (~40 fields) | Keep TradingView, moved off the request path into a scheduled snapshot |
| Universe | US stocks + indices. Crypto keeps its existing direct Binance/Bybit path |
| Compute model | Precomputed `scanner_metrics` snapshot + incremental indicator state |
| Placement | New `services/scanner` container reading the same Postgres |

## Checklist

### Phase 0 — `packages/scanner-core`
- [x] `src/fields.ts` — field/operator/target/timeframe catalog moved out of `lib/scanner.ts`, re-exported so no app call site changes
- [x] `src/indicators.ts` — pure `seed()`/`step()` indicator set extracted from `lib/indicators.ts`
- [x] Move the pure geometry modules (levels, trendlines, supertrend, slope, macd pivot divergence)
- [x] `src/version.ts` — `SCANNER_ALGO_VERSION`

### Phase 1 — Schema
- [x] `019_scanner_metrics.sql`
- [x] `020_scanner_fundamentals.sql`
- [x] `021_scanner_refresh_queue.sql` (+ enqueue triggers). **Deviation:** no `scanner_indicator_state`
      table. Recomputing a dirty series from its stored tail costs a few ms, and the shipped
      intervals produce at most a few hundred thousand recomputations a day; persisting EMA/Wilder
      state would add ~15 KB of jsonb per series and a class of drift bugs to save CPU that is not
      scarce. Revisit when 1m/5m ingestion ships.

### Phase 2 — `services/scanner`
- [x] `src/config.ts`, `src/db.ts`, `src/server.ts`, `src/index.ts`
- [x] ~~`src/filter-sql.ts` — filters → parameterized WHERE/ORDER BY/keyset~~ **Deviation:** not
      built. A SQL filter compiler is a second evaluator of the same conditions and would have to be
      held in agreement with `applyScannerQuery` forever across ~96 fields, 16 operators, comparison
      targets, cross conditions and percentage bands. The service supplies rows in the shape the app
      already reads and reuses that one evaluator; SQL does only what it cannot get wrong (select,
      join, project named keys), and a whole-row-set cache pays the cost the compiler would have
      saved. This also removes the need for the planned conformance test.
- [x] `src/scan.ts` — `POST /scan`
- [x] `src/refine.ts` — second-stage parameterized/geometric conditions
- [x] `src/snapshot-worker.ts` — `SKIP LOCKED` queue drain (full-tail recompute, not incremental
      state; see the Phase 1 deviation)
- [x] `src/fundamentals-worker.ts` — the only TradingView caller
- [x] `Dockerfile`, `docker-compose.yml`, `README.md`, tests

### Phase 3 — App wiring
- [x] `lib/scanner-service.ts` client
- [x] `lib/scannerServer.ts` delegates stock queries
- [x] `lib/scannerProviders.ts` — drop the TradingView technicals path
- [x] `lib/scannerBars.ts` — drop the direct-Alpaca path
- [x] Routes and scanner UI unchanged

### Phase 4 — Deploy
- [x] compose include + `scanner_compose()` in `scripts/deploy-vm.sh`
- [x] `SCANNER_URL`, worker enable flag

### Verification
- [x] `node --test` in `services/scanner` — 49 pass (metrics vs the shared core, column round-trip,
      cache invalidation, paging, worker claim/release, HTTP boundary)
- [x] ~~Conformance: `filterScannerRows` and the SQL compiler agree on the same symbol set~~ — moot,
      there is only one evaluator
- [ ] Parity harness vs the current TradingView path (rank correlation + tolerance)
- [x] `services/market-data` tests still green
- [ ] Playwright `scanner.spec.ts` green against the known baseline
- [ ] `docker compose up`, exercise `/scanner`, screenshot

## Review

_(filled in as work completes)_
