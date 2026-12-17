# Scanner fields and filters

The `/scanner` workbench from the app side: request path, paging, table views, presets, export,
the filter contract and each field family's rules. The engine behind stock and index scans is in
[scanner-engine.md](scanner-engine.md). Slope, Supertrend and VWAP fields are in
[indicators.md](indicators.md), S/R fields in [support-resistance.md](support-resistance.md), Auto
Trend Line fields in [auto-trend-lines.md](auto-trend-lines.md).

## Ownership and request path

- `/scanner` opens from the `rail-screener` widget-bar control and is kept apart from the chart so
  it adds no work to chart panes. Stocks are the default group; stocks, indices, spot crypto and
  perpetual futures combine in one query. A row click opens `/?symbol=<row id>`, applied to the
  first pane after saved-layout hydration.
- In `features/scanner/`: `components/ScannerClient.tsx` owns state, auth, presets, filter editing
  and paging (header, notices, view bar and table are stateless); `lib/scanner-config.ts` the
  filter catalog, table views and presets; `lib/scanner-client.ts` filter migration and search
  params; `services/scanner-client-service.ts` the request/export transport.
- The theme comes from the chart's presentation cache through `useChartTheme` (light on the
  server). `ScannerClient` sets `.chart-terminal` + `data-theme`; `.shell` undoes the terminal
  canvas layout so the document scrolls under the sticky topbar; `scanner.module.css` has no
  palette. The storage key lives in `chart-presentation-storage-key.ts` so
  `EmailConfirmationGuard` does not pull chart catalogues into every route.
- The filter contract lives in `packages/scanner-core/src/query.ts`, re-exported from
  `app/procharts/lib/scanner.ts`. `matchesScannerFieldFilter` is the only evaluator:
  `applyScannerQuery` and the e2e route mocks both call it.
- `lib/scannerServer.ts` (`executeScannerQuery`) is the one executor for the JSON route
  (`app/api/scanner/route.ts`, `private, no-store`, still accepting legacy price, change and
  traded-value ranges, refused with a 400 when not a number), the export route and `scan_market`. Stocks and indices go to the engine via
  `lib/scanner-service.ts` (needs `SCANNER_URL`, else 503) with `limit: 0` (every match). Crypto
  comes from Binance and Bybit in `lib/scannerProviders.ts`, never TradingView or the lake, cached
  5 s in memory and Redis; a failed provider falls back to a stale in-process copy when one exists.
  One global `applyScannerQuery` then re-applies every filter (the only filter crypto rows get),
  sorts and pages, since only a pass over both sides can order and page them.
- Crypto keeps only USD-equivalent quotes (`isUsdEquivalentQuote`), so traded value compares across
  venues without FX. Other asset classes and a licensed whole-market US stock universe need new
  provider boundaries, not inferred rows.
- A failed group becomes a warning (engine message verbatim); a 202 from any lake group makes the
  whole response pending (`Retry-After: 2`), never a partial universe.
- Stock and index row ids are the lake key as stored (`STOCK:BRK.B`). Never turn `.` into `-`:
  Yahoo does not serve `AAC-U`, and the load-more dedupe would merge `BRK.B` and `BRK-B`.
- The app and the scanner image validate with the same scanner-core lists, so ship them together;
  an older scanner rejects new fields as "not a valid scanner query". A Sector `values` chip fails
  safe (inactive on an older service or tab; the app's final pass still filters).

## Paging, sorting and table views

- The browser loads 100-row offset batches; an intersection sentinel appends the rest, deduped by
  row id. Filter, sort, saved-screen load, reset and refresh restart at offset 0.
- `ScannerSort` covers every numeric `ScannerRow` prop plus validated computed keys (non-default
  Change % and Gap %, Supertrend age, S/R level and strength, Price range per window). A computed
  sort needs its filter active, else
  `normalizeScannerSort` falls back to `quoteVolume desc`. Sorting covers the whole filtered set
  before paging; missing or non-finite values sort last in both directions.
- Table views (`scanner-config.ts`) pick columns from the same rows, with no second query; missing
  stock-only cells show an em dash. `lib/assetIcons.ts` owns the icon rules chart search and
  watchlists share (CoinCap for Binance and Bybit base assets) and the two-character fallback kept
  under every image; renderers hide only an image that fails to load, so every row keeps an icon.
- Chg % 1W and Chg % 1M (`changePercent1w`, `changePercent1m`) are TradingView's `change|1W` and
  `change|1M`: `(price / reference - 1) × 100`, where the reference is the close of the last
  completed week or month before the one the row's bar falls in, by the venue's calendar (New
  York). The daily row stores the reference (`previous_week_close`, `previous_month_close`: the
  close of the last daily bar before the last bar's week or month, `previousPeriodCloses` in
  `metrics.ts`, daily rows only) and `rows.ts` computes the percentage at read time. A row
  written before those keys has no value until its next daily write.
  - The `1w` / `1M` snapshot rows are not used: a stock's period candles are written by chart
    reads and the candle audit, not the nightly daily sweep, so the previous week's close there
    can be a mid-week close, and joining them added about 1.5 s to a full base-row read (25,000
    synthetic rows, 2026-12-10).
  - The Custom view's "Chg % 1W / 1M" columns show and sort them. The API and MCP accept them as
    numeric filter fields; the filter picker has no entry, because its Change % with Timeframe
    1W reads the weekly row's own `change`, a different number under the same label.
  - `performance1w` and `performance1m` keep their meaning (`Perf.W` / `Perf.1M`, the rolling 7
    and 30 days) under "Perf %" in the Performance view.
- During and after a US session a stock's quote columns (price, open, high, low, volume, change,
  Chg %, gap, change from open, volume change, volatility, Rel vol, Chg % 1W / 1M, `Perf.*`) come
  from its 15-minute delayed session bar on every scan, before filters and sorts; indicators stay
  on the paced rebuild ([scanner-engine.md](scanner-engine.md#session-bars), "Overlay at read
  time").
- The Symbol column is frozen (`position: sticky; left: 0`) and must stay a real table cell, with
  its flex layout on the inner `.symbolCellContent`. A `display: flex` `<td>` stops sizing the
  column, so the table's spare width flows into it and the sticky header covers the titles that
  scroll under it, and in WebKit its sticky box is confined to an anonymous wrapper cell and
  scrolls away. `--scanner-symbol-column-width` (330px, 194px at <=720px as on TradingView's
  phone screener) sizes the header, the body cells and the wrapper together.
- The column titles are a header-only table in `.tableHead`, above the rows' `.tableViewport`
  and sticky at `--scanner-topbar-height` (64px, 48px at <=720px; the topbar's own height).
  `.tableViewport` scrolls only sideways and the document scrolls the rows, so a header row inside
  it had nothing to stick to and left with the first rows. A bounded, vertically scrolling
  viewport (TradingView's way) was rejected: inside this scrolling page it is a nested scroller
  that keeps the filters on screen while the rows move, and it would need a new root for the
  paging observer. The rows' table keeps a zero-height `aria-hidden`, `inert` sizer copy of the
  title row (`.tableSizer`), so the content-sized columns still count every title.
  `hooks/use-detached-table-header.ts` copies each sizer cell's width onto the header's `<col>`s
  (`table-layout: fixed`) from a `ResizeObserver`, before paint, and keeps the two containers
  scrolled sideways in step: the one the reader scrolls leads, and the position it writes into
  the other is ignored as an echo. Paging is untouched: `loadMoreRef` is still in the footer and
  its `IntersectionObserver` still watches the document.

## Cell formats

`formatScannerTableValue` (`lib/scannerTable.ts`) is shared by the table, CSV and PDF;
`formatScannerTableCell` adds display-only rewording for the table. Both follow TradingView's
Stock Screener (checked against its anonymous screen, 2026-12-10):

- **Price** (`price` format: price, open, high, low, SMA/EMA, pre- and post-market price): a
  `stocks` row prints exactly two decimals from 1 up and four below 1, grouped (`251.00 USD`,
  `1,261.58 USD`, `0.5000 USD`), TradingView's `pricescale` for US listings. Other asset groups
  keep the trimmed rule (two decimals from 100, four from 1, eight below).
- **Per share** (`perShare` format: EPS dil TTM, Dividend/share): two decimals with the currency.
  `signDisplay: 'negative'` keeps a tiny loss from printing `-0.00`. Book value, revenue and free
  cash flow per share are filters only, not table columns.
- **Analyst rating**: the stored value is TradingView's `recommendation_mark`, on a 1 to 3 scale.
  Labels: Strong buy below 1.25, Buy from 1.25, Neutral from 1.75, Sell from 2.25, Strong sell
  from 2.75 (lower bounds inclusive). Tone (`getScannerTableValueTone`) is positive below 1.75,
  negative from 2.25. A stock row with no mark prints `No rating`; other asset groups print the dash.
- **Sector**: the provider stores title case (`Health Technology`); the table cell prints sentence
  case (`Health technology`, `Non-energy minerals`), checked against all 21 provider sectors. CSV,
  PDF, the API, filters and the stored value keep the provider's text.
- A negative figure in every numeric format prints U+2212 (`MINUS_SIGN` from
  `lib/financial-number-format.ts`), as TradingView and the app's financials and watchlist tables
  do; the table and the PDF (DejaVu Sans has the glyph) show it. CSV converts it back to a
  hyphen-minus in `csvCellValue`, so a spreadsheet reads a number and the numeric guard regex in
  `scannerReport.server.ts` still matches. Sorting, filtering and the API use the raw numbers;
  nothing parses a formatted cell back.

## Presets

- Presets live in localStorage under `procharting.scannerPresets`
  (`features/scanner/lib/scanner-preset-storage.ts`), so they work signed out or without Supabase.
  Signed in, they are merged and upserted by id to `public.scanner_presets` (migration 004,
  owner-only RLS). Sync is revision-guarded; a sync failure never removes the local copy.
- A selected screen keeps its id while edited, and Save updates that id. The definition holds
  filters and table-view id; pagination and dialogs stay transient.
- The older filters-only shape still loads (no table view means Custom), so the format needs no
  migration; presets without `fieldFilters` migrate on load (`migrateScannerFilters`).
- `migrateScannerFilters` also moves an Analyst rating chip saved with one of the old 1 to 5
  preset bounds (`lte 1.5`, `between 1.5000000000000002 and 2.5`, `between 2.5000000000000004 and
  3.4999999999999996`, `between 3.5 and 4.499999999999999`, `gte 4.5`) to the band of the same
  name. A hand-typed bound is left alone.
- A saved condition the request boundary refuses (see Filter builder) is dropped on load by
  `dropUnreadableScannerFilters` (`features/scanner/lib/scanner-unreadable-filters.ts`), and the
  preset status names it (`Removed a condition the scanner cannot read: Mkt cap "1C".`). Kept as an
  inactive chip, it would fail every scan of the screen with a 400. Unreadable legacy min/max
  strings are blanked the same way. Storage is untouched until the next Save. The storage guards
  (`isScannerFilterState`, `isScannerFieldFilter`) stay shape-only: refusing there would delete
  the whole preset.

## CSV and PDF export

- `POST /api/scanner/export/:format` is account-authenticated. The browser sends filters, sort,
  table view and a bounded column list, never rows. Limits: 6 exports per user and 30 per IP per
  5 minutes; concurrency one per user, three per IP, six globally, one PDF at a time.
- The route's `filterSearchParams` turns the posted `ScannerFilterState` into the same search
  params `createScannerSearchParams` sends to `GET /api/scanner`, `indexes` included, and parses
  them with `parseScannerSearchParams`. The two serializers must carry the same keys: without
  `indexes`, an S&P 500 screen exports from the whole stock universe (extra rows, or the 413 row
  limit).
- Exports run with `strictProviders` and `completeLocalSeries`: a failed group or incomplete local
  series (budgets belong to the engine) fails the export, never a partial file. A permanent gap is
  not incomplete: a listing the lake proves younger than a price-extreme window, or one listed
  before 1970 under an All-time chip, is left out and the export succeeds (see Price extremes
  below).
- `lib/scannerTable.ts` owns the column allowlist, formatting and caps: CSV 50,000 rows / 2,000,000
  cells, PDF 2,000 rows / 80,000 cells and at most 16 columns so A4 landscape stays readable (then
  it points to CSV). Nothing is silently truncated. Computed columns export only with a matching
  active filter. CSV is formula-hardened; PDF uses the backtester's PDFKit stack. Both are
  `private, no-store`, and cancellation propagates through every stage.

## Index selection

- `features/scanner/components/ScannerIndexSelector.tsx` is the picker; `SCANNER_INDEXES` in
  `packages/scanner-core/src/indexes.ts` is the catalog. Logos are vendored under
  `public/scanner-indexes`, so the picker does not depend on the upstream logo host at runtime.
  Membership is TradingView's `indexes` column on the fundamentals fetch.
- Several indexes are an OR union. An index filter narrows the query to stocks (nothing when
  stocks are not selected), filters before sort and paging, and is stripped from returned rows.
  Migration drops only unknown or retired index ids, so the rest of an older preset stays usable.

## Filter builder

- The Add filter catalog is the only creation path; the applied lane holds committed filters
  only, one chip per filter identity. `normalizeScannerFieldFilters` validates up to 100 filters.
  A row missing a selected optional metric is excluded; missing fundamentals are never zero.
- `parseScannerNumber` is the one numeric boundary (decimal, scientific, `K`/`M`/`B`/`T`, comma
  grouping); date and text filters keep their own parsing. A suffix shifts the decimal exponent
  rather than multiplying a float, so `32.093K` is exactly 32093. Editors use text inputs. The unit
  map in `scanner-config.ts` is exhaustive over `ScannerIndicatorField`, so a new indicator needs a
  unit.
- The manual editor checks its typed bounds with that parser before Apply
  (`features/scanner/lib/scanner-value-error.ts`, run by both the Apply gate and
  `applyFieldFilter`). Without this, the engine treats an unparsable Value as an inactive filter
  that matches every row, and a Between with an unparsable To matches none. Empty bounds keep their
  older required checks; SNR keeps its own stricter gate. A strategy-signal filter disables Apply
  until a strategy and a valid day count are set.
- Every request boundary refuses the same conditions with a reason, since a hand-made URL, an MCP
  call or a preset saved before the editor gate can still carry them. An Outside with an
  unreadable To would pass every row, and a percentage band's unreadable To reads as open-ended.
  `scannerFieldFilterError` checks one filter and `scannerFilterStateError` a state (legacy min/max
  strings, then each filter), both in `packages/scanner-core/src/query.ts`. `/api/scanner`
  (`parseScannerSearchParams` throws `ScannerQueryError`, the route answers 400), the export route
  and the scanner service's `POST /scan` answer 400; `scan_market` throws the same message. The URL
  parser also refuses malformed `filters` JSON and any filter failing `isScannerFieldFilter`
  (unknown field or operator, a parameter the panel never offers) rather than dropping it. It still
  drops, silently, duplicates and filters past the dynamic-column budget; only `scan_market`
  refuses those.
- `compactScannerNumber` is the parser's exact inverse for totals. On `isCompactQuantityField`
  fields, the ones carrying the K/M/B/T hint, the editor rewrites a plain number of at least 1,000
  on blur and again on Apply (`1000000000` becomes `1B`). It leaves the text unchanged unless the
  compact form parses back to the same number.
- A one-tap preset (`applyFilterPreset`) passes its own bounds and its own target, target length,
  target plot and target timeframe to `applyFieldFilter`, which otherwise falls back to the
  editor's state. Without that, a To or a target left in Manual setup carries onto the next
  preset: Target RSI turns RSI `Above 70` into RSI 14 above RSI 14, which the server accepts and
  which matches no row.
- The builder is a fixed overlay whose content scrolls inside it, never the document. Geometry
  lives in refs, so repositioning never re-renders the table. `positionFilterDialog` skips a
  detached trigger (`isConnected`) instead of reading a zero rect. Escape returns focus to the
  opener or Add filter; removing a chip refocuses Add filter.
- Analyst rating presets are TradingView's five bands on the 1 to 3 mark (`lte 1.2499999999999998`,
  `between 1.25 and 1.7499999999999998`, ... `gte 2.75`). Each upper bound is the double just
  below the next band's lower bound, so no mark falls in a gap or matches two presets; the manual
  editor's unit reads `1–3`.
- Analyst rating emits a `missing` condition for `No rating`. The evaluator extends an earnings
  date to the end of its UTC day because timestamps keep the release time. Every preset choice is
  a normal `ScannerFieldFilter`, so URL, presets, API, MCP and evaluator share it.

## Technical indicator fields

- Indicator fields carry parameters (`length`, `timeframe`, `length2`, `line`), and values are
  keyed by TradingView column names (`SMA50|60`, `[1]` for the previous bar). Daily base columns
  ride every row; the rest come from `loadScannerTechnicals` (`services/scanner/src/rows.ts`), at
  most 16 per query (`SCANNER_MAX_DYNAMIC_INDICATOR_COLUMNS`). The cap is flat because a cross
  costs four columns. Built-in daily columns do not count, so presets with other moving-average
  periods stay valid; exact duplicates count once, inactive filters cost nothing, and `scan_market`
  shares the validation and the cap. They are stock/index only; nothing approximates them for
  crypto. A failed engine call is a warning or a 502 (`ScannerDataError`), never rows missing values.
- Length grids (`SCANNER_INDICATOR_LENGTHS`) mirror what TradingView serves and feed the editor,
  validation, `scan_market` and the snapshot worker (`services/scanner/src/metrics.ts`). A new
  length is an additive key and needs a `SCANNER_ALGO_VERSION` bump.
- Editors offer the ten `SCANNER_INDICATOR_TIMEFRAMES` (default 1D); SMA/EMA Cross default to 9/21.
- Bollinger Bands is the one indicator whose editor follows TradingView's popup
  (`isBollingerLayout` in `ScannerClient.tsx`, spec `scanner-bollinger-editor`): Length and
  Timeframe sit under the dialog title, the one-tap list has no Plot, and Manual setup stacks Plot,
  Condition, Target and Value without visible captions. A new condition opens on Basis; a saved chip
  without a `line` still reads the default plot, Upper.
- "2 hours" (`|120`) means a verified US listing's hourly bars regrouped at the 09:30 New York
  open, the way TradingView draws them. "Verified" means a `symbol_directory` exchange in the US
  list, with the bars on that grid.
  - Snapshot conditions read the derived `2h` rows: values, targets, `[1]` crosses, Change/Gap %,
    Supertrend, MACD divergence, VWAP and snapshot trend lines.
  - S/R Breaks, and trend lines past the snapshot cap or the registry, regroup hourly lake bars per
    scan (`refine.ts`).
  - Indices and other stocks with an hourly series (non-US listings, off-grid hours) have no 2h
    value. An index scan with a 2h condition warns, and strict scans refuse it. A plain value chip
    does not disclose such a stock, as on 1h.

  Details: scanner-engine.md § Refresh queue and snapshot worker.
  Legacy `sma20/50/200` and `ema20/50/200` migrate without changing period. ATR % is
  `ATR / price × 100`. Relative Volume is a fixed 10-session value with only a timeframe:
  TradingView's `relative_volume_10d_calc`, the bar's volume over the mean of the 10 bars before
  it (`previous_values.average_volume_10d_calc`, read as `average_volume_10d_calc[1]`). `rows.ts`
  divides when rows are read, for the base row's `relativeVolume10d` and technical column and for
  a timeframe-suffixed column; a row written before that key keeps its stored value, whose mean
  includes the bar (5.7 % off at the median on 2026-12-10). `relative_volume_10d_calc[1]` is not
  stored on any row. Legacy
  `relativeVolume10d` stays valid at the API/MCP boundary and becomes daily Relative Volume when a
  saved UI preset loads.
- The bare TradingView key is not always the filter default. `SCANNER_INDICATOR_BARE_COLUMN_LENGTH`
  records what an unsuffixed column means and `indicatorParameterSuffix` flattens other sets into
  the key: `Stoch.K` is 14,3,3 while the filter defaults to `Stoch.K_14_1_3`.
  `scripts/verify-oscillator-parity.mts` depends on this.
- ADX uses the fixed `SCANNER_DMI_LENGTH` (14), independent of the chart's DMI settings; it and
  `SCANNER_CCI_LENGTH` are the one source for the panel and `metrics.ts`. Change % and Gap % on
  another timeframe read `change|<tf>` and `gap|<tf>` (`SCANNER_TIMEFRAME_PERCENT_FIELDS`), sortable
  and exportable only while their filter is active. The snapshot writes `change` and `gap` on every
  interval it maintains, so neither needs an algo bump; 1D keeps the row's own value.
- SMA/EMA Cross fire on the latest bar only: Crossed up when fast minus slow goes from ≤ 0 to > 0,
  Crossed down the reverse, matching the chart's `ma-cross` / `ema-cross` markers. The SMA marker
  keeps the id `ma-cross` for saved layouts while its label says SMA Cross.
- Moving averages and channel overlays compare against `value`, a price field or any indicator in
  `SCANNER_FILTER_TARGETS`; `SCANNER_FIELD_TARGETS` narrows oscillators to `value` or themselves,
  and DMI is the only oscillator that can target another indicator (ADX). `scannerFilterTargetsFor`
  and `scannerFilterOperatorsFor` feed the panel and validation; ATR % has fewer operators.
- Percent conditions use `(source − target) / |target| × 100`, need a non-`value` target, and an
  empty `valueTo` means "or more". Off-default timeframes and `[1]` targets cost a column.
- Donchian, Keltner, Ichimoku and PSAR open in `Manual setup` because the TradingView reference
  has no presets for them; CCI presets sit at ±100 and zero because CCI has no ceiling.

## Fundamentals-backed fields

- None of these fields adds a metric key or needs a `SCANNER_ALGO_VERSION` bump. Fetched ones ride
  the 60 s fundamentals fetch (`FUNDAMENTAL_COLUMNS` in `services/scanner/src/tradingview.ts`).
- Per-share and cash-flow fields are fetched, not derived, because ratio arithmetic gives
  fiscal-year figures or drops loss-makers; they are filter-only (no table column or export). Capex
  is `neg_capital_expenditures_ttm`, the positive figure TradingView shows. Change from open and
  volume change are derived on the 1D row only.
- Two untyped lists must agree: the column→prop map in `tradingview.ts` and `FUNDAMENTAL_FIELDS`
  in `rows.ts`. A prop missing from either is stored but never screened, and nothing checks
  `SCANNER_NUMERIC_FILTER_FIELDS` at compile time; `services/scanner/tests/rows.test.mts` and
  `app/procharts/tests/scanner.test.mts` cover only the extended-hours columns.
  `fundamentals-storage-postgres.test.mts` requires a HOT-update ratio above 0.9; about 17 more
  full-width props fit under the ~2 KB TOAST threshold.

## Extended-hours price fields

- Thirteen `premarket_*` / `postmarket_*` filters come only from the scan response, because
  `market_candles` excludes pre/post prints. The Extended hours view is TradingView's 13 columns;
  open, high, low and the change values are filter-only, absent from the view and its export.
- Pre-market values exist for a minority of stocks and freeze at the open. Post-market values are
  null for every stock during the regular session, as on TradingView; a null is an absent key, so
  those filters match nothing.

## Price extremes and Price range

- New high, New low and Price range are the catalog's price-extreme rows (Performance · Stocks).
  Their window is a calendar period, never the scan's timeframe: `52W`, `1M`, `3M`, `6M`, `All`
  (precomputed on the daily row) or a count with `D`/`W`/`M`/`Y` (read per scan); a chip naming
  none reads `52W`. Engine side: [scanner-engine.md](scanner-engine.md#price-extremes-and-performance-columns).
- A listing younger than the window has no reading for it. It never matches and is not "incomplete":
  the scan leaves it out of `localSeries`, says so in a notice ("N of M candidates listed after the
  30D window opened, so these conditions cannot match them."), and an export or `scan_market`
  succeeds without it. A series counts as young only when it has no stored daily candle at or before
  the window's opening, is current (its newest stored candle is the row's own bar, or a session bar
  folds over it), and its stored daily history reaches inception by the lake's [listing inception
  marker](market-data-lake.md#listing-inception-marker): its first stored candle equals
  `history_start_time`, or lies within a day of `first_trade_time` either side, and no weekly or
  monthly bar with volume traded before it. A listing from before 1970 never reaches it. Every other
  series without a reading is incomplete, and those strict calls refuse it: one whose latest daily
  bar is stale or missing, one not computed yet, a long-listed series the lake never deepened, one
  with no marker or a stale `history_start_time`, one whose weekly or monthly bars trade before its
  daily history, and a pre-1970 listing.
- The snapshot writes the `All` levels only for a daily series that reaches inception, so never for
  a pre-1970 listing. The daily row's `FROMLISTING`, a base column every scan row carries
  (`BASE_TECHNICAL_COLUMNS`), holds the answer: 1 when its stored history reaches inception, 0 when
  the lake has not proven it yet, -1 when it never can, because `first_trade_time` is before 1970
  and the lake stores no earlier candle. An All-time chip treats a -1 row (IBM, KO, ^GSPC) as a
  permanent gap, not an incomplete one: the scan leaves it out of `localSeries`, says so once ("N
  of M candidates listed before 1970, earlier than the lake stores, so these conditions cannot
  match them."), and strict calls succeed without it. Any other row without the levels is
  incomplete for an All-time chip, never young, and those strict calls refuse it. Whether a
  pre-1970 listing should instead get levels from the lake's history since 1970 is an open product
  question for the owner.
- `priceRangePercent` is the consolidation screen: (window high − window low) / window low × 100,
  from the daily wicks, the current daily candle included, with the six numeric conditions. The
  window rides in `length`; `timeframe`, `line`, `length2` and targets are refused, as are negative
  bounds and a reversed Between. It covers stocks and indices; crypto rows never carry the levels.
- The Price range row opens `scanner-price-range-editor.tsx` directly (no one-tap list): Period →
  Condition → Percentage, the Custom extreme editor without Direction, opening on 1 month and At
  most. The row adds a chip each time rather than reopening one, and the period is part of the chip
  identity, so two windows screen together. Chips read `Price range · 30 days · ≤10%`.
- Each window with an applied chip adds a Custom-view column keyed `priceRange|<window>`
  (`scannerPriceRangeColumn`), which is also its sort key and export column. Like every computed
  column it needs its chip: `isScannerSort` and `parseScannerExportColumns` accept the key only
  while an active Price range chip names that window, since a custom window's levels are loaded
  only for a scan that asks for them. `scan_market` accepts the same sort key and reports the band
  under it in each row.

## Candlestick patterns

- `packages/scanner-core/src/candlestick-patterns.ts` owns the 44-pattern catalog and recognition,
  following TradingView's All Candlestick Patterns v37.0
  (`docs/tradingview-candlestick-reference.md`; `docs/verification/candlestick-tradingview-audit.md`
  and `candlestick-tradingview-fix.md`). Matching TradingView's unpublished screener is not
  claimed: provider prices and session boundaries differ, and weekly/monthly prices and anchors
  differ even where flags match.
- Pattern inputs exclude Yahoo's terminal session-end quote rows; `repair-terminal-quotes` removes
  stored ones ([market-data-lake.md](market-data-lake.md#yahoo-intraday-live-quotes)).
- Filter: `field: candlestickPattern`, `operator: is`, empty `value`, a `patterns` array and one
  timeframe. Patterns OR within a checklist, timeframe chips AND, an empty list is inactive.
  Candlestick columns sit outside the 16-column indicator budget.
- The snapshot worker writes `Candle.*` and a `Candle.Ready` marker per series, so short history
  (patterns omitted) reads as evaluated rather than missing. Readers serve `Candle.*` only from
  `SCANNER_ACCURATE_CANDLESTICK_VERSIONS`; older rows still serve other filters. Scans disclose
  missing snapshots and strict scans refuse incomplete results. With a candlestick filter, crypto
  groups are not evaluated (a warning says so) and a strict export including them fails with 422.
- 2h/4h `Candle.*` keys exist only for stocks with a confirmed US exchange, anchored at 09:30 New
  York (`services/scanner/src/candlestick-timeframes.ts`) and read from the `1h` row. Every other
  `|120` column reads the `2h` row, which uses the same grid. Every other `|240` column is the
  UTC-aligned native 4h interval, so the two bucket differently. Indices lack exchange session
  metadata, so they disclose these two intervals as unavailable.
- `ScannerCandlestickEditor` is mounted without a key and reads ticks from the live chip each
  render; keying it or moving ticks into state brings back stale ticks. `ScannerClient` rewrites
  the lane in place, and an empty list whose chip is missing returns early, so an interval change
  after loading a screen cannot clear its chip. Spec in `design/DESIGN.md`, gallery
  `design/gallery/components/scanner-candlestick-patterns.html`.

## Sector checklist

- Sector is a checklist of TradingView's 21 US sectors (`SCANNER_SECTORS` in
  `packages/scanner-core/src/query.ts`, so `lib/mcp` does not import from `features/`), stored as
  one chip with a `values` list, accepted only on a checklist field with `is` and an empty `value`:
  at most 128, each at most 80 characters, unique ignoring case. Rows match any value ignoring case; an
  empty list is inactive. No SQL, cache or version change.
- Names are not checked against the list: they are the provider's vocabulary, and a rejected
  filter drops its whole saved preset. The MCP schema advertises the `SCANNER_SECTORS` enum but the
  server does not enforce it, so `parseMcpScannerFilters` (`lib/mcp/scanner-input.ts`) rejects
  unlisted names, which would otherwise return no matches instead of an error.
  `get_scanner_capabilities` lists them under `sectors`, since `values` on other fields lists
  allowed `value` strings.
- A single-value `{ is, value: 'Finance' }` chip still validates and opens ticked;
  `isChecklistFilter` sends chips no box can show to the manual editor, since the first tick
  would silently replace them. The editor (`scanner-checklist-editor.tsx`, shared with Country and
  Listing type through `CHECKLIST_FILTER_SPECS`) reads ticks from the live chip each render and
  replaces the chip in place, so its anchored menu does not move along the lane. All 21 ticked
  still excludes rows without a sector. Spec in `design/DESIGN.md`, gallery
  `design/gallery/components/scanner-sector-checklist.html`.

## Country and Listing type

- Both are checklists with the Sector chip's `values` shape (`SCANNER_MULTI_VALUE_FIELDS`). The
  `values` bound is 128 so every country can be ticked at once: "all but the United States" is
  Select all, then one untick.
- **Country** is the company's home country (TradingView's country of registration), not where the
  row trades: every stock row is a US listing. Rows come from `SCANNER_COUNTRIES`
  (`features/scanner/lib/scanner-countries.ts`), the 74 names the provider had on 2026-12-17. The
  scan matches a name whether or not it is listed, so a new country is missing from the checklist
  only until that list is refreshed. A free-text `is not` / `contains` chip saved earlier still
  works and opens in the manual editor.
- **Listing type** (`listingType`, `SCANNER_LISTING_TYPES`) is `Depositary receipt`, `Dual-listed`
  or `US listing only`, read from `symbol_directory`
  ([scanner-engine.md](scanner-engine.md#home-listings)). A fund, a symbol outside the directory
  and a share no listing pass has checked have none and match no value. "A foreign company that
  also trades at home" is `Dual-listed` plus `Depositary receipt` (NICE is a receipt, TSEM a
  dual-listed share).
- An applied Country or Listing type chip adds its text column to the Custom view; the Overview
  view always has both. Both keys are in the export allowlist (`lib/scannerTable.ts`).
- Listing type is on screen only. It is derived from TradingView's listing table, which is licensed
  for display, so `MCP_SCANNER_FILTER_FIELDS` (`lib/mcp/scanner-schema.ts`) leaves it out of the
  tool schemas and `get_scanner_capabilities`, and `parseMcpScannerFilters` rejects it. The tools
  also keep Country to a single `value`: a `values` list is refused on any field but sector.
