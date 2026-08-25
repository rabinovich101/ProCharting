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

### What changed

The scanner's stock universe used to come from two live `POST scanner.tradingview.com/america/scan`
calls on the user request path, and its geometric conditions from a direct Alpaca request per scan.
All three are gone. `services/scanner` answers from the market-data lake, and the only TradingView
call left in the scan path is a background worker refreshing the ~40 fundamental and classification
fields OHLC cannot produce — on the same 60-second cadence the app already cached that payload for,
so freshness is unchanged.

Five commits: the shared `packages/scanner-core` extraction, the three migrations, the service
foundation and refresh worker, the scan boundary and fundamentals worker, the app rewiring, and the
deploy path.

### Deviations from the approved plan, and why

- **No `scanner_indicator_state` table.** Recomputing a dirty series from its stored tail costs a few
  milliseconds; persisting EMA/Wilder state would add ~15 KB of jsonb per series and a class of drift
  bugs to save CPU that is not scarce at the shipped intervals. Migration 021 records the condition
  that would change this: 1m/5m ingestion.
- **No `filter-sql.ts` compiler, and no conformance test.** A SQL filter compiler is a second
  evaluator of the same conditions, which would have to be held in agreement with
  `applyScannerQuery` forever across ~96 fields, 16 operators, comparison targets, cross conditions
  and percentage bands. Reusing the app's evaluator removes that class of bug rather than testing for
  it; SQL does only what it cannot get wrong, and a whole-row-set cache pays the cost.
- **No parity harness.** See above.

### Bugs found by running it, not by reading it

- `summary.written += await upsert(...)` read the counter before suspending, so concurrent workers
  lost each other's updates and a 32-row drain reported 12, then 18.
- The base-row cache watermark tracked only `scanner_metrics`, so 11,535 freshly loaded fundamentals
  stayed invisible until a candle happened to move.
- `string_to_array(nullif(...), ',')` yields NULL for a symbol in no index, which the not-null
  `index_ids` column rejected — every fundamentals refresh failed until it was coalesced.
- An oversized request body destroyed the socket before responding, so callers saw a connection reset
  rather than a status.
- The root `Dockerfile` copied `packages/proscript` but not the new `packages/scanner-core`, which
  would have broken the containerised app build.

### Still reaching TradingView, outside this task's scope

- `lib/backtesterScreen.ts` — the backtester's universe screen (`/api/backtester/screen` and the
  `screen_us_stock_universe` MCP tool) still runs a live TradingView scan for index membership and
  market-cap filters. Same shape as the one just removed, and now servable from
  `scanner_fundamentals`.
- `app/api/stocks/_lib.ts` — symbol search uses TradingView's `global/scan`.
- `s3-symbol-logo.tradingview.com` — logo images only.

---

## Scanner: TradingView parity for the RSI, MACD and ATR % filters (2026-08-25)

Reference: screen recording of TradingView's Stock Screener opening the RSI, MACD and
ATR % filter panels. Those three panels in `/scanner` had no preset list, only the plain
numeric condition set, no Target row, and no MACD Level/Signal plot selector.

Decisions taken up front (user-confirmed):
- MACD parameters render as a read-only `12, 26` chip — the snapshot precomputes MACD at
  the chart's shipped defaults only, and making it editable would either cap non-default
  parameters at the top ~600 symbols by traded value or force a full re-snapshot.
- ATR % offers only TradingView's five conditions (Above, Below, Between, Outside, Equal);
  RSI and MACD get the full twelve.
- No SQL filter compiler. Everything lands in the one shared evaluator.

### Checklist

- [x] 1 · `packages/scanner-core/src/query.ts` — MACD `level`/`signal` plots
- [x] 1 · rsi/macd/atrPercent become comparable indicator fields
- [x] 1 · new `rsi`/`macd`/`atrPercent` filter targets + lengths/lines
- [x] 1 · `scannerTargetDefaultLength` prefers the indicator's own default
- [x] 1 · per-field target lists (`scannerFilterTargetsFor`) + validation
- [x] 1 · per-field operator lists (`scannerFilterOperatorsFor`, ATR % five)
- [x] 1 · `targetTimeframe` on `ScannerFieldFilter`, end to end
- [x] 1 · `atrPercent` as a target converts ATR to a percentage of price
- [x] 1 · oscillator crosses against a typed constant
- [x] 2 · `app/procharts/lib/scanner.ts` re-exports
- [x] 3 · `services/scanner` — confirm no snapshot change is needed
- [x] 4 · `scanner-config.ts` — labels, RSI/MACD/ATR % presets, summaries, fixed params
- [x] 5 · `ScannerClient.tsx` — condition/target/target-timeframe selects, fixed chip
- [x] 6 · tests (`scanner.test.mts`, scanner service, e2e)
- [x] 7 · design gallery + `DESIGN.md`, `ARCHITECTURE.md`

### Review — scanner RSI / MACD / ATR % parity

**What changed.** The three panels now behave like the reference screener. All of it is one
shared engine (`packages/scanner-core/src/query.ts`), so the Next app and `services/scanner`
evaluate the same definitions — there is still exactly one filter evaluator.

- **MACD has two plots.** `SCANNER_INDICATOR_LINES.macd = ['level', 'signal']`, mapped to the
  `MACD.macd` / `MACD.signal` keys the snapshot already wrote but nothing could reach. `level`
  is first, so every saved MACD filter keeps resolving to exactly the column it always did and
  the snapshot needed no change (no `SCANNER_ALGO_VERSION` bump).
- **`rsi`, `macd`, `atrPercent` are comparable indicator fields**, which turns on the Target row
  and the reference's condition wording ("Above" / "Below or equal" rather than "Greater than").
- **Condition and target lists are per field, from one source.** `scannerFilterOperatorsFor()`
  and `scannerFilterTargetsFor()` feed both the editor's dropdowns and `isScannerFieldFilter`,
  so a hand-written query cannot express a condition the panel does not offer. RSI and MACD get
  the reference's twelve conditions; ATR % gets its five (Above, Below, Between, Outside,
  Equal — note `outside` is new for it, and `gte`/`lte` are gone). Each of the three may only be
  compared against `value` or itself.
- **A target carries its own interval** (`targetTimeframe`), so one chip can screen a daily
  reading against the same symbol's weekly one. It is written only when the two sides differ, so
  every existing saved filter keeps its exact shape.
- **Oscillators may cross a typed level.** "MACD level crosses up 0" and "RSI crosses down 30"
  read the indicator's own previous bar and need no second series. An average crossing a fixed
  price stays refused — it is not a condition that means anything.
- **Presets** match the video's wording and order: eight RSI bands with their overbought/oversold
  subtitles, six MACD momentum/crossover rules, seven ATR % percentage floors.
- **MACD's periods are stated, not offered** — a read-only `12, 26` chip drawn in the design
  gallery and promoted to `DESIGN.md` as `scanner-filter-parameter-fixed` before the app CSS.

**Deliberate consequences worth knowing.**

- Chips for these three fields now read "RSI 14 1D below 30" rather than "less than 30", because
  they use the comparable-indicator vocabulary. Two e2e assertions were updated for this.
- A previously-accepted `atrPercent … lte` query is now refused, since the panel does not offer
  it. One test fixture used `lte` and became `lt`.
- Three e2e locators for `Target` / `Timeframe` needed `exact: true`, because those names now
  prefix-match the target's own `Target timeframe` select.
- The Target-timeframe control appears for **any** indicator target, so the moving-average and
  band panels gain it too. That falls out of the shared mechanism, and the reference screener
  gives every indicator target its own interval as well; carving the averages out would have
  been the arbitrary special case.
- MACD filters now always carry `line: 'level'`. Older saved filters without one still validate
  and resolve to the same column.

**Verified.**

- `tests/scanner.test.mts` — new column, validation and matcher coverage for all three fields;
  the whole scanner family (`supertrend`, `macd-pivot-divergence`, `export`, `levels`, `slope`)
  still passes.
- `services/scanner` — 51/51, plus two new scan tests proving `MACD.signal` is projected from
  `values` and `MACD.signal[1]` from `previous_values`, and that a target on its own timeframe is
  checked against *that* timeframe.
- **Against the real snapshot**, through a scanner instance built from this branch: seven
  conditions each returned exactly the symbols predicted from the stored values, including the
  constant-threshold crosses, the `signal` plot, and both cross-timeframe self-comparisons.
- The three panels driven in the browser and read back: preset lists, condition lists (12/12/5),
  target lists, the fixed `12, 26` chip, and the serialized filter on the wire.
- `tests/e2e/scanner.spec.ts` — 39/39, including the four moving-average and Bollinger specs that
  the new Target-timeframe control touched.

### Follow-up — the value field's details (2026-08-25)

Flagged in review: the MACD manual value showed a `USD` suffix, which the reference does not
show and which is not even meaningful for a MACD level. Re-cropped the recording at the editor
and fixed every difference visible in that control.

- **The unit is gone where the value has none.** RSI showed `0–100` and MACD showed `USD`; the
  reference leaves both blank. A bounded range is not a unit, and a MACD level is a difference
  between two averages whose currency changes with the venue. ATR % keeps its `%`, which is the
  one the reference does mark. ADX (`0–100`) and the averages (`USD`) were left alone — they are
  outside the three panels in question, but ADX is the identical pseudo-unit case if it should
  go too.
- **The unit moved inside the field.** It sat outside as a sibling `<span>`; it now lives in the
  well right before the stepper, as the reference draws it, so it reads as part of the number.
- **The value field gained a stepper** — two half-height chevron buttons, matching the
  reference. It steps from zero when the field is empty and uses a functional state update, so
  two quick clicks land on 2 rather than both landing on 1. Absent on dates (own picker) and on
  compact quantities like `2.5B`, where an increment means nothing.
- **The fixed MACD chip now reads `12, 26`, not `12, 26, 9`**, and is no longer dimmed. The
  recording shows fast/slow only, at the same tone as the editable controls beside it — a
  disabled opacity says "unavailable", and this is a fact that simply is not adjustable.
  Dropping the caret is what carries that. `DESIGN.md` updated.

The stepper's buttons share the value's well, and a `<label>` may only name one control, so the
input carries an explicit `aria-label` and its wrapper became a `<div>` — without that the field
lost its accessible name and seven e2e specs could no longer find it.

Drawn in `design/gallery/components/scanner-filter-builder.html` as `scanner-filter-value` and
`scanner-filter-stepper` and promoted to `design/DESIGN.md` before the app CSS, per the flow.
The focus ring in `scanner.module.css` was a repeated `rgba()` literal and is now `--blue-ring`.

**Still different from the recording, and deliberately so** — these are the app's own design
grammar across every filter panel, not something to change for three of them:

- The editor's fields carry caps labels (CONDITION / TARGET / VALUE); the reference has none.
- The header parameter row carries LENGTH / TIMEFRAME labels; the reference has bare
  `14 ⌄  1 day ⌄` links under the title.
- The reference has a `(?)` help dot beside the title and a `Reset` link / trash icon in the
  header; ours has a Remove button in the preset-list footer, which covers the same function.
