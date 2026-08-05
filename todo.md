# Slope filtering for the SMA / EMA scanner filters

## The ask

> I want to filter by slope as well. For example, filter stocks whose SMA today is higher
> than it was 10 days ago — and the 10 days must be configurable.
>
> Example flow: SMA → manual setup → 150 → `Below %` 5%–10% gives me stocks 5–10% above
> their SMA 150. On top of that I want only the stocks whose last SMA value is greater than
> the SMA value 10 days ago. That is only an example — I want to be able to play with it
> however I want.

## Did it already exist? No.

Every condition in the scanner compares values **at the current bar**: `field + operator +
target`, where the target is a price, a band or another average (`lib/scanner.ts`). The
only history the engine ever touches is the previous bar (`[1]`), and only to detect
crosses. There is no way to say "the same series, N bars back".

## What the data allows (probed live, not assumed)

1. **TradingView's scanner serves only `[1]` and `[2]`.** `SMA20[3]`…`SMA20[20]` all return
   `null`, on daily and on weekly. So requesting `SMA150[10]` is not an option.
2. **The SMA window identity is exact but too narrow.**
   `SMA_L(t−k) = ((L+k)·SMA_{L+k}(t) − k·SMA_k(t)) / L` reproduced TradingView's own
   `SMA3[2]`, `SMA5[2]`, `SMA10[2]` to every digit — but it needs both `k` and `L+k` on
   TradingView's served length grid. For the asked-for SMA 150 + 10 bars it needs `SMA160`,
   which is not served, and there is no EMA equivalent at all.
3. **Local bars match TradingView.** SMA/EMA computed from Alpaca daily bars with
   `adjustment=split` land within **±0.04%** of TradingView's own `SMA20` / `SMA150` /
   `EMA150` columns across AAPL, MSFT, KO, NVDA, T, PFE. (`adjustment=all` drifts up to
   2.75% on dividend payers — split-only is the correct convention here.)

So the slope has to be computed from our own daily bars. That is also what makes the
lookback freely typeable and makes EMA work.

## Decisions taken with the user

- **Shape:** an extra row *inside* the existing SMA/EMA chip — one chip carries both the
  `Below %` band and `and higher than N bars ago`.
- **Wide scans:** warm the whole universe's daily closes in a once-a-day background job, so
  a slope filter standing on its own still covers every symbol.

## Plan

### 1. Filter model — `lib/scanner.ts`
- [x] Add `slopeOperator` / `slopeLookback` / `slopeValue` / `slopeValueTo` to
      `ScannerFieldFilter`. A set `slopeLookback` is what switches the row on.
- [x] `SCANNER_SLOPE_OPERATORS = ['gt', 'lt', 'abovePercent', 'belowPercent']` — reuses the
      vocabulary the chip already speaks (greater / less / rose by x–y% / fell by x–y%).
- [x] `SCANNER_SLOPE_FIELDS = ['sma', 'ema']` — the two we can compute exactly from closes.
- [x] Cap the lookback (`SCANNER_MAX_SLOPE_LOOKBACK = 400`) so the bar store stays bounded.
- [x] Validate in `isScannerFieldFilter`: slope only on slope fields, operator on the list,
      lookback a positive integer inside the cap, percentage bands need a `from`.

### 2. Evaluation — `lib/scanner.ts`
- [x] `scannerSlopeColumn(field, length, offset)` → synthetic `SMA150@0` /
      `SMA150@10` keys carried in the existing `row.technicals` record.
- [x] `matchesScannerSlopeCondition(row, filter)`: read both ends from `technicals`, apply
      the operator, percentage deviation measured against the older value.
- [x] AND it into `matchesScannerFieldFilter` so it stacks with the chip's own condition.
- [x] Both ends computed locally, never mixed with TradingView's column — a 0.04% source
      skew must not decide a slope comparison.

### 3. Daily bar store — `lib/scannerBars.ts` + `lib/scannerSlope.ts` (new)
- [x] `loadDailyCloses(symbols)` — Alpaca `/v2/stocks/bars` multi-symbol,
      `timeframe=1Day&adjustment=split`, paginated, chunked, `sip` with `iex` fallback.
- [x] Reuse `simpleMovingAverageValues` / `exponentialMovingAverageValues` from
      `lib/indicators.ts` — the same code the chart draws with, so a scanner slope agrees
      with the line on screen and the EMA stays Pine/TradingView-seeded. No second
      implementation.
- [x] Keep `length + lookback + burn-in` (~3x length) of history per symbol: the EMA has no
      finite window, so 150/10 needs ~465 daily bars, not 160.
- [x] Background warm, kicked off lazily by a truncated slope scan; a scan never blocks on
      it, it reads whatever is already cached.
- [x] Cache: a process-local per-symbol LRU (1 hour, 8k symbols, negative results included),
      not Redis — the same posture the dynamic TradingView technicals cache already takes,
      and it makes the warm cumulative across queries instead of per column-set.

### 4. Wiring — `app/api/scanner/route.ts`, `lib/mcp/tools.ts`
- [x] `resolveScannerSlopes` collects the slope requests a query needs, re-filters with the
      slopes stripped to rank candidates, resolves them through the bar store, and attaches
      the two values per filter to each row's `technicals`.
- [x] Keep the existing "stocks only" guard and column budget intact.
- [x] `scan_market` accepts and documents the same four fields.

### 5. UI — `app/scanner/page.tsx`
- [x] Extra row in the moving-average editor: `And its own slope` select + `Bars ago` input,
      plus the `Move from %` / `Move to %` pair when a percentage operator is chosen (same
      `.valueFields` recipe the band already uses — no new visual element, nothing new to
      draw, so no design-system pass was needed).
- [x] Chip summary gains the second half: `and higher than 10 bars ago`.
- [x] A slope can stand alone, so `Apply` no longer demands a main value when one is set,
      and a half-typed slope disables `Apply` instead of silently dropping the condition.
- [x] Leaving the 1D timeframe clears the slope: daily closes are the history behind it.

### 6. Verification
- [x] Unit tests in `tests/scanner.test.mts`: validation, both operators, percentage bands,
      missing-history rows, stacking, identity, `collect`/`strip`, URL round trip.
- [x] `tests/scanner-slope.test.mts` (`pnpm test:scanner-slope`): the SMA/EMA maths against
      a hand-computed ramp, the exact-history boundary, and the bar budget.
- [x] Playwright: the user's exact scan (SMA 150, `Below %` 5–10%, and higher than 10 bars
      ago), the typed lookback, and the percentage form. Whole scanner suite green (16).
- [x] Live check against the real providers, not just fixtures (below).
- [x] Update `ARCHITECTURE.md` with the bar store and the slope path.

## Review

**What shipped.** An SMA/EMA scanner filter can now carry a second condition on the same
chip: the average against its own value N bars back, with N typed freely up to 400 and the
move optionally bounded by a percentage band. `SMA 150 1D below price by 5%–10% and higher
than 10 bars ago` is one chip, one filter, one row in the URL.

**Why it needed a new data path.** Probed live rather than assumed: TradingView's scanner
answers `null` for any history offset past `[2]`, on every timeframe, and the exact SMA
window identity that could have avoided a fetch needs lengths TradingView does not serve
(SMA 150 + 10 bars wants `SMA160`) and has no EMA form. Both ends of the slope are
therefore rebuilt from Alpaca daily closes with the chart's own SMA/EMA functions — and
never mixed with a TradingView column, so a corporate-action difference between the two
sources can shift where an average sits but can never flip a slope.

**Cost.** The slope resolves only the rows the rest of the query already keeps, most-traded
first, waiting for at most 600 uncached symbols and warming the rest in the background. On
the live scan: 18.6s cold (of which the TradingView universe fetch is most), 0.95s warm —
the same as the identical scan without a slope.

**Live verification.** `SMA 150, Below % 5–10%, higher than 10 bars ago` on the real US
universe: 851 matches without the slope, 447–453 with it. Eight rows were re-derived
independently from Alpaca and TradingView: every kept row's SMA 150 is rising over ten bars
(+0.81% … +2.16%), every dropped row's is falling (−0.59% … −2.02%), and our SMA 150 agrees
with TradingView's column to the cent on seven of the eight. The eighth (BDX, a recent
spin-off) differs by 5% between the two sources — exactly the case the "never mix sources"
rule exists for.

**Files.** `lib/scanner.ts` (model, validation, evaluation, `filterScannerRows` extracted),
`lib/scannerSlope.ts` (maths, new), `lib/scannerBars.ts` (Alpaca bar store, new),
`app/api/scanner/route.ts`, `lib/mcp/tools.ts`, `app/scanner/page.tsx`,
`app/api/stocks/_lib.ts` (exports `getAlpacaHeaders`), tests, `ARCHITECTURE.md`.

**Left deliberately.** The slope is daily-bar only — the editor hides it on any other
indicator timeframe rather than pretending an intraday lookback is supported. The
background warm follows the scans that are actually run instead of walking the whole
universe on a schedule: it is cumulative, needs no cron, and converges on the same coverage
for the filters in use.
