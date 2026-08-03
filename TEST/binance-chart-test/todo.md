# Scanner indicator names, parameters, and ATR

Reference: `/Users/olegrabinovich/Desktop/Screen Recording 2026-08-02 at 20.24.07.mov` (TradingView Stock Screener, 1914 × 1000, 117.8 seconds).

## Reported problems

1. Technical filters expose hardcoded periods in their names (`RSI (14)`, three numbered SMA entries, and three numbered EMA entries).
2. Indicator editors do not let the user choose the calculation length and timeframe shown in the TradingView recording.
3. Average True Range is missing from Add filter.

## Root cause

- The UI catalog models each moving-average period as a separate field, so display names and data columns are coupled to fixed numbers.
- `ScannerFieldFilter` previously carried only a field, operator, and value, so selected indicator parameters could not survive API requests or saved presets.
- Stock rows contain only a small fixed set of daily TradingView technical columns. A custom length or timeframe therefore needs its corresponding TradingView scan column fetched on demand.
- ATR was absent from the shared filter-field list, TradingView base columns, row normalization, and the Technicals catalog.

## Visual and interaction target

- Add filter shows one entry per indicator using `Full Name (SHORT)` with no hardcoded period: `Simple Moving Average (SMA)`, `Exponential Moving Average (EMA)`, `Relative Strength Index (RSI)`, `Moving Average Convergence Divergence (MACD)`, and `Average True Range (ATR)`.
- Opening an indicator shows compact parameter controls above Condition, matching the recording's information order.
- Length defaults are SMA/EMA 20, RSI 14, and ATR 14. Indicators without a single length input (MACD/MACD Signal) show timeframe only.
- Timeframes match the recording: 1 minute, 5 minutes, 15 minutes, 30 minutes, 1 hour, 2 hours, 4 hours, 1 day, 1 week, and 1 month.
- Applied filter chips include the short indicator name, selected length when applicable, and selected timeframe so the active calculation is always visible.
- Existing numeric Condition and Value controls remain the manual-setup portion of the editor; this task does not add TradingView's separate preset-condition library or indicator-to-indicator comparisons.

## Implementation plan and checklist

### 1. Shared scanner model and query engine

- [x] Inspect the current scanner field model, API flow, provider cache, preset format, and tests.
- [x] Verify TradingView accepts parameterized SMA/EMA/RSI columns and timeframe suffixes.
- [x] Replace UI-facing fixed moving-average fields with canonical `sma` and `ema` fields while keeping legacy fields valid for old URLs, MCP callers, and presets.
- [x] Add typed indicator length/timeframe metadata, defaults, validation, TradingView column mapping, and row-value resolution.
- [x] Collect only non-base indicator columns required by active filters.
- [x] Add unit coverage for valid/invalid parameters, column mapping/collection, and parameterized filtering.

### 2. TradingView provider data

- [x] Add ATR to the daily stock scan and normalized `ScannerRow`.
- [x] Fetch requested custom technical columns in one slim secondary scan, cache by the sorted column set, and merge values into stock rows.
- [x] Bound and deduplicate dynamic technical requests, and surface a provider warning/error when required technical data is unavailable instead of returning a false empty scan.
- [x] Add normalization tests for ATR and slim technical payloads.

### 3. Scanner filter UI

- [x] Use one catalog entry per indicator and the required `Full Name (SHORT)` labels; remove every numbered indicator label from discoverable UI.
- [x] Add ATR to Technicals and to the quick filter rail.
- [x] Add Length and Timeframe editor state and accessible selectors, initialized from the active filter or indicator defaults.
- [x] Persist the selected parameters when Apply is pressed and restore them when the filter is edited or a preset is loaded.
- [x] Show selected parameters in active filter summaries.
- [x] Migrate legacy SMA/EMA preset fields to canonical fields without changing their saved period.
- [x] Keep the editor usable at desktop and mobile widths using the existing scanner design system.

### 4. Verification and documentation

- [x] Run scanner unit tests, TypeScript checking, and the focused Playwright scanner suite.
- [x] Verify with Playwright + DevTools: exact names, no numbered duplicates, ATR discovery, all length/timeframe selectors, request serialization, edit/restore behavior, mobile layout, and no console/network errors.
- [x] Capture the matching TradingView reference state and implementation state, complete `design-qa.md`, and resolve all P0/P1/P2 differences in the requested interaction.
- [x] Update `ARCHITECTURE.md` with the parameterized indicator query path and compatibility behavior.
- [x] Fill in the review below, remove temporary media/test artifacts, commit, push, and leave the worktree clean.

## Review

- Replaced numbered, discoverable SMA/EMA/RSI fields with singular canonical indicators labeled `Full Name (SHORT)` while retaining legacy field parsing and preset migration.
- Added TradingView-matched Length and Timeframe selectors, persisted the parameters through API requests and presets, restored them in the editor, and exposed them in active chip summaries.
- Added Average True Range and Average True Range Percent to the Technicals catalog and quick-filter surface. ATR uses TradingView's supported 14-period column; ATR percent is derived from ATR and price.
- Added on-demand TradingView technical-column fetching for custom periods/timeframes, normalized and merged by symbol. Requests are capped, cached in a bounded eight-entry LRU, and deduplicated while in flight.
- Required technical-data failures now surface through the scanner provider warning/502 boundary instead of silently returning zero results. Stock-only technical filters no longer fall through to indicator-less Yahoo, index, or crypto rows.
- Preserved separate moving-average periods from old saved screens as distinct canonical filter instances; HTTP and MCP normalization retain distinct calculations, collapse exact duplicates, and cap custom technical columns at seven without dropping built-in daily indicators.
- Verified all 580 supported indicator/timeframe column mappings against TradingView, then passed the scanner unit suite, full unit suite, TypeScript, production build, 9 focused Playwright scanner tests, live RSI + ATR provider requests, mobile layout, and in-app DevTools console inspection.
- Updated `ARCHITECTURE.md` and `design-qa.md`. No `.env` file was modified.
