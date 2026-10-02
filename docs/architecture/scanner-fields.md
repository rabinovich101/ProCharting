# Scanner fields and filters

The `/scanner` workbench from the app side: request path, paging, table views, presets, export,
the filter contract and each field family's rules. The engine behind stock and index scans is in
[scanner-engine.md](scanner-engine.md). Slope, Supertrend and VWAP fields are in
[indicators.md](indicators.md), S/R fields in [support-resistance.md](support-resistance.md), Auto
Trend Line fields in [auto-trend-lines.md](auto-trend-lines.md).

## Ownership and request path

- `/scanner` opens from the `rail-screener` widget-bar control and is kept apart from the chart so
  its table, filters, paging and presets add no work to chart panes. Stocks are the default group;
  stocks, indices, spot crypto and perpetual futures combine in one query. A row click opens `/`
  with the row id in `?symbol=`, applied to the first pane after saved-layout hydration.
- `features/scanner/components/ScannerClient.tsx` owns state, effects, auth, presets, filter
  editing, abort/reset and paging; header, notices, view bar and table are stateless siblings.
  `features/scanner/lib/scanner-config.ts` holds labels, the filter catalog, table views, presets
  and display helpers; `features/scanner/lib/scanner-client.ts` holds filter migration, search
  params and `SCANNER_PAGE_SIZE`; `features/scanner/services/scanner-client-service.ts` is the
  request/export transport. Earnings-date presets are computed only when their editor opens.
- Theme: `useChartTheme` (`features/chart/lib/use-chart-theme.ts`) reads `theme` from the
  `procharting.chartPresentation:v1` cache and listens to `storage`; the key lives in
  `chart-presentation-storage-key.ts` so `EmailConfirmationGuard` does not pull chart catalogues
  into every route. Server snapshot `DEFAULT_CHART_THEME` (light). `ScannerClient` passes the theme
  to `AuthGate` and sets `.chart-terminal` + `data-theme`; `.shell` undoes the terminal canvas
  layout so the document scrolls under the sticky topbar. `scanner.module.css` has no palette.
- The filter contract (`ScannerFieldFilter`, `isScannerFieldFilter`, `applyScannerQuery`,
  `matchesScannerFieldFilter`, `normalizeScannerSort`, length grids, sectors) is in
  `packages/scanner-core/src/query.ts`, re-exported by name from `app/procharts/lib/scanner.ts`.
  `matchesScannerFieldFilter` is the only evaluator: `applyScannerQuery` calls it (`scan_market`
  reaches it through `executeScannerQuery`), and the e2e route mocks call it directly.
- `app/procharts/app/api/scanner/route.ts` parses legacy price/change/traded-value ranges, the
  validated filter list, sort and paging, and returns `ScannerRow`s as `private, no-store`.
- `lib/scannerServer.ts` (`executeScannerQuery`) is the one executor for the JSON route, the export
  route and `scan_market` (`lib/mcp/tools.ts`). Stocks and indices go to the engine through
  `lib/scanner-service.ts` (needs `SCANNER_URL`, else 503) with `limit: 0`, meaning every match.
  Crypto loads in `lib/scannerProviders.ts` straight from Binance (spot, USD-M, COIN-M) and Bybit
  (spot, linear, inverse), never TradingView or the lake, cached 5 s (`CRYPTO_CACHE_MS`) in memory
  and Redis (`redisJsonCache`) with a stale in-process fallback. One global `applyScannerQuery`
  then re-applies every filter (the only filter crypto rows get), sorts and pages, since only a
  pass over both sides can decide order and page.
- Crypto keeps only USD-equivalent quotes (`USD`, `USDT`, `USDC`, `FDUSD`, `TUSD`, `DAI`;
  `isUsdEquivalentQuote` in `packages/scanner-core/src/query.ts`), so traded-value filters and
  ordering compare across venues without inferred FX conversion. The asset groups are
  `SCANNER_ASSET_GROUPS` (stocks, indices, spot, futures); forex, commodities, bonds, options,
  traditional futures and a licensed whole-market US universe would need new provider boundaries,
  not inferred rows.
- A failed group becomes a warning while the others return; the engine's message is kept verbatim
  ("the snapshot does not maintain `RSI|5`" is actionable). A 202 from any lake group makes the
  whole response pending (`Retry-After: 2`), never a partial universe.
- Stock and index row ids are the lake key as stored (`STOCK:BRK.B`, `STOCK:AAC.U`, `INDEX:...`).
  Never turn `.` into `-`: Yahoo does not serve `AAC-U`, and `BRK.B` and `BRK-B` are separate rows
  the load-more dedupe would merge.
- The app and the scanner image validate queries with the same scanner-core lists, so ship them
  together. A newer app against an older scanner gets "not a valid scanner query" for new fields.
  A Sector `values` chip fails safe instead: an older service or tab treats it as inactive (empty
  `value`), and the updated app's final pass still filters the rows.

## Paging and sorting

- The browser loads 100-row offset batches (`SCANNER_PAGE_SIZE`): the first replaces the table, an
  intersection sentinel near the footer appends the rest (deduped by row id) up to the reported
  total. Filter, sort, saved-screen load, reset and refresh restart at offset 0.
- `ScannerSort` covers every numeric `ScannerRow` prop at compile time plus validated computed
  keys: non-default Change % (`change|<tf>`), Supertrend age (`STA`, `STA|<tf>`), S/R levels
  (`level:<filter identity>`) and S/R Vol strength (`levelStrength:<identity>`, see
  [support-resistance.md](support-resistance.md)). A computed sort uses its cell's resolver and
  needs its filter active, else `normalizeScannerSort` falls back to `quoteVolume desc`.
- Sorting covers the whole filtered set before paging; missing or non-finite values sort last in
  both directions.

## Table views

- Table views (Custom, Overview, Performance, Technicals, Extended hours, Valuation, Dividends,
  Profitability, Income statement) pick columns from the same paginated `ScannerRow`s, with no
  second query. Missing stock-only cells show an em dash.
- `logoid` becomes an SVG URL; Binance and Bybit rows resolve their base asset through the CoinCap
  icon rules chart search and watchlists use. `lib/assetIcons.ts` owns those rules and the
  two-character fallback kept under every image; renderers hide only an image that fails to load,
  so every row keeps an icon.
- The identity column is sticky; filters and table scroll independently on narrow screens.

## Presets

- Presets live in localStorage under `procharting.scannerPresets`
  (`features/scanner/lib/scanner-preset-storage.ts`), so they work when Supabase is absent or the
  user is signed out. Signed in, they are merged and upserted by id to `public.scanner_presets`
  (migration 004, owner-only RLS). Sync messages are revision-guarded; a sync failure never
  removes the local copy or blocks scanning.
- A selected screen stays attached (same id) while its markets, search, filters, sort, name, reset
  state or data view change, and Save updates that id. The definition holds filters and table-view
  id; pagination and dialogs stay transient.
- The JSON column also accepts the older filters-only shape, and a preset without a table-view id
  defaults to Custom, so the format needs no migration. Presets without `fieldFilters` migrate on
  load (`migrateScannerFilters`).

## CSV and PDF export

- `POST /api/scanner/export/:format` is account-authenticated. The browser sends its bearer
  session plus filters, sort, table view and a bounded column list, never rows. The route allows
  6 exports per user and 30 per IP per 5 minutes, and caps concurrency at one per user, three per
  IP, six globally and one PDF at a time.
- Exports run with `strictProviders` and `completeLocalSeries`: a failed group or an incomplete
  local series fails the export rather than writing a partial file. Local-series budgets belong to
  the engine. Cancellation propagates through every stage.
- Caps in `lib/scannerTable.ts`: CSV 50,000 rows / 2,000,000 cells, PDF 2,000 rows / 80,000 cells,
  so wide views lower the row cap. PDF rejects more than 16 columns (`SCANNER_PDF_MAX_COLUMNS`) so
  A4 landscape tables stay readable, and points to CSV. Nothing is silently truncated.
- `lib/scannerTable.ts` validates and formats columns and reconnects computed columns (S/R,
  Supertrend, `change|<tf>`) only to a matching active filter. CSV is UTF-8 and formula-hardened;
  PDF is a landscape multi-page PDFKit/DejaVu table, the backtester report stack. Both are
  `private, no-store` attachments.

## Index selection

- `features/scanner/components/ScannerIndexSelector.tsx` is the picker. `SCANNER_INDEXES` in
  `packages/scanner-core/src/indexes.ts` (re-exported by `lib/scannerIndexes.ts`) is the ordered
  `exchange:symbol` catalog with labels, type guard and logo paths. Logos are vendored under
  `public/scanner-indexes` and served locally, so the picker does not depend on the upstream logo
  host at runtime.
- Membership is TradingView's `indexes` column on the fundamentals fetch, normalized by each
  constituent's `proname` into `ScannerIndexId` (`services/scanner/src/tradingview.ts`).
- Several indexes are an OR union. An index filter narrows the query to stocks and returns nothing
  when stocks are not selected. Membership filters before sort and paging and is stripped from
  returned rows. Saved-filter migration dedupes index ids and drops only unknown or retired ones,
  so the rest of an older preset stays usable.

## Filter builder

- The Add filter catalog is the only creation path; starter rail chips route into their preset menu
  or the shared editor. The applied lane holds committed filters only, one edit and one remove
  control per filter identity; removing a chip refocuses Add filter.
- Catalog: common market, price, change, volume and traded-value fields work across asset groups;
  stock-only metrics are grouped and marked `Stocks`. `normalizeScannerFieldFilters` validates up to
  100 structured filters and applies numeric/date comparison and range operators or text
  equality/contains operators after normalization. A row missing a selected optional metric is
  excluded; missing fundamentals are never zero. Earnings epochs are normalized to ms and edited
  with date inputs.
- `parseScannerNumber` is the one numeric boundary: decimal, scientific, case-insensitive
  `K`/`M`/`B`/`T` (e.g. `1.5B`) and comma grouping, on legacy ranges and both sides of every
  structured range; date and text filters keep their own parsing. Editors use text inputs so
  suffixes survive in chips and presets.
- The builder is a fixed overlay owned by `ScannerClient`: a 340 px by 560 px shell clamped into a
  20 px (desktop) or 12 px (compact) viewport gutter, below the opener or above when that side has
  more room, shrinking for short viewports and on-screen keyboards. Content scrolls inside it,
  never the document. Geometry lives in refs and follows resize, ancestor scroll and panel resize
  without re-rendering the table. Escape restores focus to the opener, or to Add filter.
- `positionFilterDialog` skips a detached trigger (`isConnected`), so an open menu stays put when
  its chip remounts or is removed instead of reading a zero rect.
- Numeric inputs keep `Enter value` and get a trailing unit from `scanner-config.ts`: `%`, `USD`,
  units/shares, `x` for ratios, `0–100` for ADX/DMI, `1–5` for analyst rating. The indicator unit
  map is exhaustive over `ScannerIndicatorField`, so a new indicator needs a unit. The K/M/B/T
  hint (`COMPACT_NUMBER_HINT_FIELDS`) is only for traded/financial totals, share counts and
  employee counts. Both are presentational.
- Curated subjects (price, daily change, market cap, P/E, diluted-EPS growth, dividend yield,
  1-month performance, revenue growth, ROE, 1-year beta) offer preset bands and name their
  reporting period in the header. Analyst rating maps named bands to the numeric score and emits a
  `missing` condition for `No rating`. Earnings choices become date-equality or whole-day ranges;
  the evaluator extends a date to the end of its UTC day because timestamps keep the release time.
  Each choice is a normal `ScannerFieldFilter`, so URL, presets, API, MCP and evaluator share it.

## Technical indicator fields

- Canonical fields carry parameters rather than encoding them in the name: `sma`, `smaCross`,
  `ema`, `emaCross`, `hma`, `vwma`, `vwap`, `bollingerBands`, `donchianChannels`,
  `keltnerChannels`, `ichimokuCloud`, `psar`, `rsi`, `macd`, `adx`, `atr`, `atrPercent`,
  `relativeVolume` and the oscillators below, with optional `length`, `timeframe`, `length2` (slow
  average of a cross) and `line` (plot of a multi-line overlay). `vwap` adds `vwapOptions`.
- Values are keyed by TradingView column names (`SMA50|60`, `RSI21|1W`, `[1]` for the previous
  bar). Daily base columns ride every row (`BASE_INDICATOR_COLUMN_PROPS`); the rest come from
  `loadScannerTechnicals` (`services/scanner/src/rows.ts`) into `row.technicals` before filtering,
  at most `SCANNER_MAX_DYNAMIC_INDICATOR_COLUMNS` (16) per query. They are stock/index only:
  crypto-only scans cannot resolve them and nothing substitutes an approximation.
- The 16-column cap is a flat allowance because a cross against another average costs four
  columns (both sides, current and previous bar). Built-in daily columns do not count, so presets
  with other moving-average periods stay valid. Exact duplicate calculations collapse; inactive
  filters request no data. The MCP `scan_market` path shares the validation and dynamic-column
  collection. A failed engine call surfaces as a warning or a 502 (`ScannerDataError` in
  `lib/scannerServer.ts`), never as rows missing the requested values.
- Length grids (`SCANNER_INDICATOR_LENGTHS`) mirror what TradingView serves so keys compare with a
  TradingView scan: SMA/EMA `2 3 5 6 7 8 9 10 12 13 14 15 20 21 25 26 30 34 40 50 55 60 75 89 100
  120 144 150 200 250 300` on every timeframe, Hull `9 20 200`, Bollinger 20 and 50, RSI `2 3 4 5
  7 9 10 14 20 21 30`, ATR 14. VWMA, VWAP, Donchian 20, Keltner, Ichimoku, PSAR and ADX have no
  length. The same constant feeds the `<select>`, `isScannerFieldFilter`, `scan_market` and the
  snapshot worker (`services/scanner/src/metrics.ts`), which computes every listed length. A new
  length is an additive key and needs a `SCANNER_ALGO_VERSION` bump.
- Editor catalog: one `Full Name (SHORT)` entry per indicator. Length offers the grid above where
  one exists; every editor offers the ten `SCANNER_INDICATOR_TIMEFRAMES` (1m, 5m, 15m, 30m, 1h, 2h,
  4h, 1D, 1W, 1M; default 1D), and chips show length and timeframe. SMA Cross and EMA Cross expose
  fast, slow, timeframe and direction, default 9/21 (`SCANNER_CROSS_DEFAULT_SLOW_LENGTH`). Legacy
  `sma20/50/200` and `ema20/50/200` fields migrate without changing period.
- Keys are TradingView's verbatim, and the bare key is not always the filter default.
  `SCANNER_INDICATOR_BARE_COLUMN_LENGTH` records which parameter set an unsuffixed column means;
  `indicatorParameterSuffix` flattens other sets into the key. `Stoch.K` is 14,3,3 while the
  filter defaults to 14,1,3 (`Stoch.K_14_1_3`); RSI 14 is bare `RSI`; Bollinger 50 adds `_50`
  before history or timeframe. `scripts/verify-oscillator-parity.mts` depends on this.
- ADX is the `ADX` key (optional timeframe), computed by the worker at the fixed
  `SCANNER_DMI_LENGTH` (14), independent of the chart's DMI settings. ATR is the 14-period
  column; ATR % is `ATR / price × 100`. Relative Volume is the fixed 10-session
  `relative_volume_10d_calc` with a timeframe only; legacy `relativeVolume10d` stays valid at the
  API/MCP boundary and migrates to daily Relative Volume when a saved UI preset loads.
- Change % takes a timeframe: daily reads `changePercent`, other intervals `change|<tf>`. An
  active non-default chip adds a `change|<tf>` column to the custom view, sortable and exportable
  only while the filter is active.
- SMA Cross and EMA Cross fire on the latest bar only, from current and `[1]` values of both
  averages: Crossed up when fast minus slow goes from zero or below to above zero, Crossed down
  the reverse. This matches the chart's `ma-cross` / `ema-cross` markers; the chart id stays
  `ma-cross` for saved layouts while its label says SMA Cross.

### Comparable indicators and targets

- The five moving averages, Bollinger, Donchian, Keltner, Ichimoku and PSAR can compare against a
  target: `value`, `open`/`high`/`low`/`price`, or any indicator in `SCANNER_FILTER_TARGETS`, with
  `targetLength` and `targetLine` (`BB.upper/basis/lower`, `DonchCh20.Upper/Middle/Lower`,
  `KltChnl.upper/basis/lower`, `Ichimoku.CLine/BLine/Lead1/Lead2`) independent of the source's
  `line`. `scannerFilterTargetsFor` serves the panel and validation; `SCANNER_FIELD_TARGETS`
  narrows each oscillator (RSI, MACD, ATR %, CCI, Stochastic, Stoch RSI, MFI) to `value` or itself.
- Operators (`SCANNER_MOVING_AVERAGE_OPERATORS`): `gt/gte/lt/lte/eq/between`, `outside`,
  `crosses`, `crossesUp`, `crossesDown`, `abovePercent`, `belowPercent`. ATR % is the exception:
  only `gt/lt/between/outside/eq` (`SCANNER_ATR_PERCENT_OPERATORS`). `scannerFilterOperatorsFor`
  feeds both the panel and validation. Crosses read `[1]` on both sides and fire only on the sign
  change. Percent conditions use `(source − target) / |target| × 100` between a required `value`
  and optional `valueTo` (empty means "or more"), typed freely, and need a non-`value` target
  (a percent deviation from a fixed number is just `between`). Default-timeframe price targets
  read the row; other timeframes and `[1]` cost a column.
- UI: moving averages open on TradingView's sixteen presets (comparison averages are the nearest
  standard lengths other than the one edited), with `Manual setup` for raw controls; editing
  reopens the view that made the chip. Above % / Below % show a typed `From %` / `To %` pair.
  VWMA lists only the ten price-relative presets. VWAP has eight presets
  (`scanner-vwap-editor.ts`), then Manual setup with a Plot select and settings disclosure.
  Bollinger keeps length, Plot and timeframe above its presets. Donchian, Keltner, Ichimoku and
  PSAR open in the manual editor because the TradingView reference has no presets for them.
- Stochastic offers `5,3,3`, `6,3,3`, `8,3,3`, `14,1,3` (default), `14,3,3` and `%K`/`%D`;
  Stochastic RSI is fixed `3,3,14,14` with `K`/`D`; Money Flow is fixed 14, one line. Their
  targets are a value or the indicator itself (another plot only for Stochastic and Stoch RSI;
  MFI has no `SCANNER_TARGET_LINES` entry), with the reference's eight- and six-rule presets.
- CCI is fixed 20, one line, presets at ±100 and zero rather than 20/80, because CCI has no
  ceiling. DMI is fixed 14 with `Positive` / `Negative` (`ADX+DI`, `ADX-DI`) and is the only
  oscillator whose targets include another indicator (`Average directional index`), so
  `DMI positive ≥ ADX` is expressible. `SCANNER_CCI_LENGTH` and `SCANNER_DMI_LENGTH` feed
  `SCANNER_TARGET_LENGTHS`, the panel's `INDICATOR_FIXED_PARAMETERS` and `metrics.ts`; one
  `calculateDmiSeries` call writes `ADX`, `ADX+DI` and `ADX-DI` together.

## Fundamentals-backed fields

- None of these fields adds a metric key or needs a `SCANNER_ALGO_VERSION` bump. The fetched ones
  ride the 60 s fundamentals fetch: `FUNDAMENTAL_COLUMNS` (73) is in
  `services/scanner/src/tradingview.ts`; `FUNDAMENTALS_SOURCE_VERSION` is
  `tradingview-fundamentals-v4` in `fundamentals-worker.ts`.
- Per-share and cash-flow: earnings yield, book value / revenue / free cash flow per share, free
  float %, five TTM cash-flow lines. Capex is `neg_capital_expenditures_ttm`, the positive figure
  TradingView shows. They are fetched, not derived, because ratio arithmetic gives fiscal-year
  figures or drops loss-makers; free float is fetched to keep one data path. They are filter-only
  (TradingView's Cash flow and Per share column sets are the natural home).
- `loadScannerBaseRows` derives, on the default 1D row only (TradingView's default resolution for
  these fields), change from open (close − open) and volume change / volume change % from the
  `scanner_metrics` row's stored bars and `previous_values.volume`, projected as `previous_volume`
  by the SQL the full and delta reads share. Zero previous volume has no %.
- Two untyped lists must agree: the column→prop map in `tradingview.ts` and `FUNDAMENTAL_FIELDS`
  in `rows.ts`. A prop missing from either is stored but never screened, and nothing checks
  `SCANNER_NUMERIC_FILTER_FIELDS` at compile time. `services/scanner/tests/rows.test.mts` runs the
  extended-hours columns through the normalizer and `loadScannerBaseRows`;
  `app/procharts/tests/scanner.test.mts` checks they get the numeric operators.
- A fully populated row holds 61 numeric values. `fundamentals-storage-postgres.test.mts` builds
  its fixture from `FUNDAMENTAL_COLUMNS` and requires a HOT-update ratio above 0.9. About 17 more
  full-width props fit under the ~2 KB TOAST threshold.

## Extended-hours price fields

- Thirteen filters complete TradingView's Extended hours category: eight `premarket_*` columns
  (close, open, high, low, change_abs, change_from_open, change_from_open_abs, gap) and five
  `postmarket_*` (close, open, high, low, change_abs). Props are `premarket*` / `postmarket*`
  twins of the regular-session `price` / `change` / `changePercent` / `gapPercent` names.
- They come only from the scan response (the extended-hours carve-out in `tradingview.ts`),
  because `market_candles` excludes pre/post prints (`includePrePost=false`).
- Pre-market values exist for a minority of stocks and freeze at the open. Post-market values,
  change % and volume included, are null for every stock during the regular session, as on
  TradingView. A null is an absent key, so those filters then match nothing; they never read 0.
- UI: TradingView's titles. The four percent chips (pre-market change %, change from open %, gap
  %, post-market change %) open on the Change % bands. The Extended hours view is TradingView's
  13 columns in order with short titles, all sortable, including volume change %. The export
  allowlist includes `gapPercent`, `volumeChangePercent`, `premarketGapPercent`, `premarketPrice`
  and `postmarketPrice`; the view exports 14 columns with Name. Open, high, low and the change
  values are filter-only.

## Candlestick patterns

- `packages/scanner-core/src/candlestick-patterns.ts` owns the 44-pattern catalog, TradingView
  column names and OHLC recognition, following TradingView's All Candlestick Patterns v37.0 with
  its SMA50 trend and EMA14 body defaults. Comparison operands round to nine decimals; arithmetic
  stays full precision. Sources: `docs/tradingview-candlestick-reference.md`,
  `docs/verification/candlestick-tradingview-audit.md` and `candlestick-tradingview-fix.md`.
- Matching TradingView's unpublished screener is not claimed: provider prices and session
  boundaries differ, and weekly/monthly prices and anchors stay distinct even where flags match.
- Pattern inputs exclude Yahoo's terminal session-end quote rows: ingestion drops them and
  `repair-terminal-quotes` removes stored ones
  ([market-data-lake.md](market-data-lake.md#yahoo-intraday-live-quotes)).
- Filter: `field: candlestickPattern`, `operator: is`, empty `value`, a validated `patterns`
  array and one of the ten indicator timeframes. Patterns OR within a checklist; timeframe chips
  AND; empty is inactive; checklist filters dedupe by timeframe. Candlestick columns have their
  own collector outside the 16-column indicator budget.
- The snapshot worker writes `Candle.*` and `Candle.Ready` per series. Readers serve `Candle.*`
  only from `SCANNER_ACCURATE_CANDLESTICK_VERSIONS` (scanner-v11 on); older rows still serve other
  filters. A scan loads only the selected keys and the marker, filters the whole universe before
  paging, and discloses missing snapshots; strict scans refuse incomplete results. Short history
  omits patterns it cannot evaluate while the marker records that evaluation ran.
- 2-hour and 4-hour keys (`Candle.*|120`, `Candle.*|240`) are derived in the hourly snapshot for
  stocks with a confirmed US exchange in `symbol_directory` (batched lookup), anchored at 09:30
  America/New_York through DST, including the forming candle and short final bucket
  (`services/scanner/src/candlestick-timeframes.ts`). `parseTechnicalColumn` (`rows.ts`) routes
  only `Candle.`-prefixed keys at `120`/`240` to the `1h` row, under the suffixed key, so they stay
  distinct from hourly values; every other `|240` column reads the native UTC-aligned 4h interval.
  Indices have no exchange session metadata, so they disclose these two intervals as unavailable
  instead of substituting hourly values.
- With a candlestick filter, crypto groups are not evaluated (a warning says so), and a strict
  export including them fails with 422.
- `ScannerCandlestickEditor` is mounted without a key, so the same instance stays up when a saved
  screen loads or another pattern chip is clicked while the list is open. It therefore reads ticks
  and interval from the live chip each render (`candlestickPattern:<interval>` identity); keying
  it or moving ticks into state brings back stale ticks. Local state holds only the interval of a
  list with no chip, and the next tick opens its chip on that interval. `ScannerClient` rewrites
  the lane in place: the result takes the edited chip's slot (an interval change replaces any chip
  already there); a chip is appended only when the edited one is absent; an empty list whose chip
  is missing returns early, so an interval change after loading a screen cannot clear its chip.
- UI: searchable checklist, Select all footer, candle glyphs, interval menu. Spec in
  `design/DESIGN.md`, gallery `design/gallery/components/scanner-candlestick-patterns.html`.

## Sector checklist

- Sector is a checklist of TradingView's 21 US sectors (`SCANNER_SECTORS` in
  `packages/scanner-core/src/query.ts`, aliased `SECTOR_OPTIONS` in `scanner-config.ts`; kept in
  scanner-core so `lib/mcp` does not import from `features/`), stored as one chip
  `{ field: 'sector', operator: 'is', value: '', values: [...] }`. A row matches when its sector
  equals any value ignoring case (picker "Technology services", rows "Technology Services").
- `isScannerFieldFilter` allows `values` only on `SCANNER_MULTI_VALUE_FIELDS` (sector), with `is`,
  an empty `value` and no other keys: non-empty, at most 80 characters, unique ignoring case, at
  most 64. Names are not checked against the list (they are the provider's vocabulary, and a
  rejected filter drops its whole saved preset). `isScannerFieldFilterActive` treats an empty list
  as inactive. `matchesScannerFieldFilter` lowercases the list once per filter in a `WeakMap`,
  because a scan asks once per row per pre-pass. No SQL, cache key or version change.
- MCP: `MCP_SCANNER_FILTER_PROPERTIES.values` (`lib/mcp/scanner-schema.ts`) advertises the
  `SCANNER_SECTORS` enum. The MCP server does not enforce its schema, so `parseMcpScannerFilters`
  (`lib/mcp/scanner-input.ts`) rejects names outside the list (trimmed, case-insensitive);
  "Financials" would otherwise read as "no stocks match". `get_scanner_capabilities` lists names
  under `sectors`, because `values` on other fields lists allowed `value` strings.
- The chip identity is `sector`; a single-value chip `{ operator: 'is', value: 'Finance' }`
  validates, matches and opens in the checklist with that sector ticked. `isSectorChecklistFilter`
  sends chips no box can show (free-text `isNot` / `contains`, or `is` with an unlisted sector) to
  the manual is / is not / contains editor, since the first tick would silently replace them.
- `features/scanner/components/scanner-sector-editor.tsx` reuses the candlestick checklist classes
  without interval row or glyphs. Ticks apply at once in list order. They are read from the live
  chip each render, so a saved screen loaded while the list is open shows its own sectors, and
  replace the chip in place, so the menu anchored to it does not move along the lane. Clearing the
  last tick removes the chip. The chip reads `Sector is Finance` or `Sector · 3 sectors` (names in
  the tooltip). All 21 ticked still excludes rows without a sector, so the chip never says All.
- Spec `scanner-sector-checklist` in `design/DESIGN.md`; gallery
  `design/gallery/components/scanner-sector-checklist.html`.
