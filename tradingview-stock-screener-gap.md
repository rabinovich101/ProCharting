# ProCharting Scanner vs. TradingView Stock Screener — Filter Gap

Baseline audit: **2026-09-05**. Candlestick status updated **2026-09-25** after
[PR #498](https://github.com/rabinovich101/ProCharting/pull/498) shipped. This update changes
the candlestick row and its coverage counts; other filters have not been re-audited.

Two sources, both captured directly:

1. **TradingView's live "+ Add filter" dialog** on `tradingview.com/screener/` — the authoritative
   list of user-facing filters. **261 filters in 8 categories.**
2. **`scanner.tradingview.com/america/scan` and `/america/metainfo`** — the same unauthenticated
   endpoint `services/scanner/src/tradingview.ts` already POSTs every 60s. 3,777 API columns;
   every value quoted below was returned by a real request.

The companion file [`stock-screener-filters.md`](stock-screener-filters.md)
is a hand-written summary and is **not** authoritative — it invents rows TradingView does not have
(ISIN, Issuer, OBV, short interest, ex-dividend date) and omits whole families it does. Where the
two disagree, this file follows the dialog.

> **Catalog recorded in the baseline audit:** 102 field ids in `SCANNER_FILTER_FIELDS`
> ([query.ts:124](packages/scanner-core/src/query.ts:124)), of which **95 are visible** in
> `FILTER_CATALOG` across 13 groups
> ([scanner-config.ts:136](app/procharts/features/scanner/lib/scanner-config.ts:136)). The other 7
> are legacy aliases (`sma20`…`ema200`, `relativeVolume10d`) that still work in saved presets and
> table columns but no longer appear in **+ Add filter**. These catalog-wide counts are
> historical; the candlestick update below does not refresh them.

---

## Scorecard

Counted filter-for-filter against the baseline dialog, with the shipped candlestick filter
added on 2026-09-25. A TradingView filter with a parameter selector
("Performance %", "Average volume", "Volatility") counts as **one** row, matching how TV counts it.

| TradingView category | TV filters | We have | Missing | Coverage |
|---|---:|---:|---:|---:|
| Security info | 25 | 11 | 14 | 44% |
| Market data — regular hours | 23 | 17 | 6 | 74% |
| Market data — extended hours | 17 | 4 | 13 | 24% |
| Technicals | 39 | 16 | 23 | 41% |
| Financials — income statement | 22 | 4 | 18 | 18% |
| Financials — cash flow | 10 | 0 | 10 | 0% |
| Financials — balance sheet | 15 | 0 | 15 | 0% |
| Valuation | 24 | 9 | 15 | 38% |
| Growth | 9 | 4 | 5 | 44% |
| Margins | 69 | 10 | 59 | 14% |
| Dividends | 8 | 3 | 5 | 38% |
| **Total** | **261** | **78** | **183** | **30%** |

A 🟡 row counts as *have* (shipped but narrower); a 🟢 row counts as *missing* (derivable, but not
a filter today).

Plus **12 `ScannerRow` fields with no TradingView equivalent at all** — the four `sr*`/`trendline*`
pairs, `supertrend`, `macdDivergence`, and the four `percent*` distance-from-extreme readings. Those
are surplus, not coverage. See *Where we are ahead*, which also lists capabilities (cross-timeframe
targets, slope bands, the `outside` operator) that are not separate fields.

**The previous version of this file claimed "roughly 130 line items; we cover about 85, ~65%."
Both numbers were wrong.** The denominator was a summary, not the catalog, and the biggest
category in the product — Margins, at 69 filters — was scored as if it had 21.

---

## How to read the blocker marks

| Mark | Meaning | Cost |
|---|---|---|
| ✅ **Have** | Shipped. Our field id is named. | — |
| 🟡 **Partial** | Shipped but narrower. The narrowing is named. | Usually UI only |
| 🟢 **Derivable** | Inputs already on `ScannerRow` or in `scanner_metrics.values`. | Catalog entry + arithmetic |
| 🔵 **One column** | Returned by the `america/scan` POST we already make. `FUNDAMENTAL_COLUMNS` is just a list. | Widen the list + the jsonb map |
| 🟣 **Auth-gated** | The column exists but returns `null` on our anonymous request. | Needs a TradingView entitlement, or another provider |
| 🟠 **Snapshot math** | Genuinely not available upstream; must be computed from bars we store. | `metrics.ts` + an `algo_version` bump |

The baseline audit corrected the upstream availability classification for the oscillator family,
candlestick patterns, pivot points, 5Y/all-time performance and 90-day average volume: each
returned a real value on an anonymous POST, despite previously being marked 🟠 "needs a rebuild
window." Candlestick screening has since shipped using local OHLC detection and a snapshot
version refresh; the historical upstream probe below is not its runtime data source.

Verified in a single request against AAPL:

| Column | Value | Old mark |
|---|---|---|
| `Stoch.K` | 77.97 | 🟠 |
| `CCI20` | 103.82 | 🟠 |
| `W.R` | −43.24 | 🟠 |
| `ROC` | 3.10 | 🟠 |
| `AO` | 6.40 | 🟠 |
| `UO` | 53.79 | 🟠 |
| `MoneyFlow` | 65.58 | 🟠 |
| `Aroon.Up` | 92.86 | 🟠 |
| `ADX+DI` | 25.36 | 🟠 |
| `average_volume_90d_calc` | 52,996,982 | 🟠 |
| `Volatility.W` / `Volatility.M` | 2.75 / 2.08 | 🟠 |
| `Perf.5Y` / `Perf.All` | 106.47 / 249,198 | 🟠 "not free" |
| `Candle.Doji`, `Pivot.M.Classic.R1` | 0, 325.96 | 🟠 |
| `price_target_average` | 332.70 | 🔴 "not fetched" |
| `earnings_per_share_forecast_next_fq` | 1.98 | 🔴 "no estimates exist" |
| `continuous_dividend_growth` | 13 | 🔴 "needs history we don't persist" |
| `premarket_close` / `postmarket_close` | 328.30 / 320.01 | 🔵 ✓ |
| `is_primary` | `True` | 🔵 "verify the column name" |

Genuinely `null` on the anonymous tier (🟣, checked across NVDA/AAPL/GOOGL): `number_of_analysts`,
`eps_surprise_percent`, `revenue_surprise_percent`, `altman_z_score`, `piotroski_f_score`,
`graham_numbers`, `ncavps_ratio`, `earnings_per_share_forecast_fy`, `revenue_forecast_fy`.

---

## One structural fact (the other one was wrong)

**Every fundamental we hold is fixed TTM or FQ.** TradingView's period selector (TTM / quarterly /
semiannual / annual, IFRS/GAAP) has no analogue in our schema, row type or filter grammar. It
multiplies every row in Financials, Growth and Margins. This is the real structural gap.

**The previous version also claimed ETFs have no scanner row. That is false.**
[`loadScannerBaseRows`](services/scanner/src/rows.ts:144) drives off `public.scanner_metrics` with a
**`left join`** to `scanner_fundamentals` — fundamentals are not the universe. `name` falls back to
the ticker ([rows.ts:225](services/scanner/src/rows.ts:225)), so a null-fundamentals row survives.
`SPY`, `QQQ` and `VOO` are all in `services/market-data/symbols/us-stocks.txt` (12,691 lines).
ETFs **do** get rows with full technicals; what they lack is identity and fundamentals
(sector, industry, market cap, icon), because `scanner_fundamentals` hard-filters `type='stock'`
([tradingview.ts:203](services/scanner/src/tradingview.ts:203)). That is a join/fetch fix, not a
universe rebuild.

---

## 1. Security info — 11 of 25

| TradingView filter | Status | Ours / blocker |
|---|---|---|
| Analyst rating | ✅ | `analystRating`, 1–5 from `recommendation_mark`, plus `missing` ("No rating") |
| CFI classification | 🔵 | Not fetched |
| Country of highest income | 🔵 | Not fetched |
| Country or region of registration | ✅ | `country` — `is` / `isNot` / `contains` |
| Exchange | ✅ | `market` (label reads "Market" — a naming mismatch worth fixing) |
| Exchange market | 🔵 | Likely `submarket` on the scan response — mapping unverified, confirm before adding |
| Free float | ✅ | `floatShares` |
| Free float % | 🟢 | `floatShares / sharesOutstanding`, both stored. Also `float_shares_percent` upstream. |
| Index | 🟡 | 50 indexes via `ScannerIndexSelector` ([indexes.ts](packages/scanner-core/src/indexes.ts)), OR-union. A **universe selector, not a filter** — no "not in the S&P 500", and selecting one forces `assetGroups: ['stocks']`. |
| Industry | 🟡 | `industry`, free text. No enum list to pick from. |
| IPO deal amount | 🔵 | `ipo_deal_amount` |
| IPO offer date | 🔵 | 23-field IPO block upstream, incl. `ipo_blank_check_flag` (SPAC screening) |
| IPO offer price | 🔵 | `ipo_offer_price` |
| Number of shareholders | 🔵 | `number_of_shareholders` — AAPL 22,429 |
| Offer price performance % | 🔵 | |
| Primary listing | 🔵 | `is_primary` — confirmed `True` for AAPL |
| Recent earnings date | ✅ | `earningsDate` — indexed bigint, with generated date presets |
| Sector | 🟡 | `sector`, 21 one-tap presets (`SECTOR_OPTIONS`). Single-value `is` only — **TV is multi-select.** |
| Sharia-compliant | 🔵 | `is_shariah_compliant` |
| Symbol currency | ✅ | `currency` |
| Symbol type | 🔵 | Gated behind the `type='stock'` fundamentals filter |
| Target price | 🔵 | `price_target_average` / `_1y` / `_high` / `_low` / `_median` — **5 columns, all live** |
| Target price performance % | 🔵 | `price_target_1y_delta` |
| Total common shares outstanding | ✅ | `sharesOutstanding` |
| Upcoming earnings date | ✅ | `earningsNextDate` |

> **Not TradingView filters, despite the summary file listing them:** ISIN, Issuer,
> Symbol/Name/Description (that is search, not a filter), Type specs.

---

## 2. Market data — 21 of 40

### Regular hours — 17 of 23

| TradingView filter | Status | Ours / blocker |
|---|---|---|
| Average volume | ✅ | `averageVolume10d`, `averageVolume30d`. TV's selector also offers 90d — `average_volume_90d_calc` is 🔵. |
| Beta | ✅ | `beta1y` |
| Change from open % | ✅ | `changeFromOpenPercent` |
| Change from open | 🟢 | `values.close − values.open`, both stored |
| Gap % | ✅ | `gapPercent` |
| High / Low / Open | ✅ | `high`, `low`, `open` (session) |
| Last trade time | 🔵 | Not fetched |
| New high | ✅ | `newHigh` — 5 windows (52W / 1M / 3M / 6M / All). Whether TV's own filter exposes the same set is unverified. |
| New low | ✅ | `newLow` — same |
| Performance % | ✅ | Six fields for TV's one parameterized filter: `performance1w/1m/3m/6m/1y`, `performanceYtd`. TV's selector also reaches 5Y and All — `Perf.5Y` / `Perf.All` are 🔵. |
| Price | ✅ | `price` |
| Price × average volume | 🔵 | |
| Price × volume (turnover) | ✅ | `quoteVolume` (generated column `close * volume`) — also the default sort |
| Price change % | ✅ | `changePercent` — **the only non-indicator field with a timeframe selector** (all 10 TFs) |
| Price change | ✅ | `change` |
| Relative volume | ✅ | `relativeVolume` (timeframed) + legacy `relativeVolume10d` |
| Relative volume at time | 🔵 | Intraday-anchored variant. Not fetched. |
| Volatility | 🟡 | `volatility` is 1-day only (`Volatility.D`). `Volatility.W` / `.M` are 🔵. |
| Volume | ✅ | `volume` |
| Volume change / Volume change % | 🟢 | `previous_values.volume` is already stored alongside every metric |

> **Not TradingView filters:** 52-week high/low as a value, all-time high/low as a value, distance
> from 52-week high/low, number of trades, short interest, days to cover. The previous version
> listed all of these as gaps — including a Tier 1 item to expose `High.52W`/`Low.All` as
> filterable levels. **TradingView has no such filter.** Our `percentOfHigh` family is surplus, not
> catch-up.

### Extended hours — 4 of 17

TradingView ships a full extended-hours OHLC. We have change % and volume only.

| TradingView filter | Status |
|---|---|
| Pre-market change % · Pre-market volume | ✅ `premarketChangePercent`, `premarketVolume` |
| Post-market change % · Post-market volume | ✅ `postmarketChangePercent`, `postmarketVolume` |
| Pre-market price / open / high / low / change / change from open / change from open % / gap % | 🔵 ×8 — `premarket_close` confirmed live (AAPL 328.30) |
| Post-market price / open / high / low / change | 🔵 ×5 — `postmarket_close` confirmed live (AAPL 320.01) |

> **Do not source these from the lake.** `market_candles` deliberately excludes extended-hours
> prints — every candle fetch sets `includePrePost=false`
> ([stocks.ts:1117](services/market-data/src/upstream/stocks.ts:1117)), Alpaca's calendar strips
> pre/post rows, and migration `025` retroactively deleted live-quote rows that had leaked in. The
> chart's `session-chart.ts` path does fetch pre/post, but it is a live quote with a 9s cache and is
> never persisted — useless for a 12,690-symbol scan. **All 13 come from the scan response.**

---

## 3. Technicals — 16 of 39

Our timeframe and length coverage on what we *do* have is broader than TradingView's:
**10 timeframes** (1 / 5 / 15 / 30 / 60 / 120 / 240 / 1D / 1W / 1M), **31 moving-average lengths**,
**11 RSI lengths**, and any indicator comparable against any of **18 target series** — including
cross-timeframe.

| TradingView filter | Status | Ours / blocker |
|---|---|---|
| Average directional index | ✅ | `adx` (14/14) |
| Average true range | ✅ | `atr` |
| Average true range % | ✅ | `atrPercent` |
| Bollinger Bands | ✅ | `bollingerBands`, lengths 20 and 50 |
| Donchian channels | ✅ | `donchianChannels` (20) |
| Exponential moving average | ✅ | `ema` / `emaCross` — 31 lengths × 10 TFs |
| Hull moving average | ✅ | `hma` (9 / 20 / 200) |
| Ichimoku cloud | ✅ | `ichimokuCloud` — `conversion` / `base` / `lead1` / `lead2` |
| Keltner channels | ✅ | `keltnerChannels` |
| MACD | 🟡 | `macd`, lines `level` and `signal`. **`MACD.hist` is computed and stored** ([metrics.ts:388](services/scanner/src/metrics.ts:388)) but `INDICATOR_LINE_COLUMNS.macd` maps only two lines ([query.ts:558](packages/scanner-core/src/query.ts:558)) — 🟢, one map entry. |
| Parabolic SAR | ✅ | `psar` |
| Relative strength index | ✅ | `rsi` — 11 lengths, 10 TFs, constant-cross and series-target |
| Simple moving average | ✅ | `sma` / `smaCross`, plus `slopeOperator` + `slopeLookback` (1–400 bars) |
| Volume-weighted average price | ✅ | `vwap` — 10 timeframes, comparable against any target series |
| Volume-weighted moving average | ✅ | `vwma` (20) |
| Aroon | 🔵 | `Aroon.Up` / `Aroon.Down` |
| Average daily range | 🔵 | Neither previous document mentioned this filter |
| Average daily range % | 🔵 | Same — and it is a staple of momentum screening |
| Awesome oscillator | 🔵 | `AO` |
| Bull bear power | 🔵 | `BBPower` — neither previous document mentioned it |
| Candlestick pattern | 🟡 | `candlestickPattern` — all 44 recorded patterns and 10 interval choices shipped. Local OHLC detection; 2h/4h require verified US stock session metadata. See scope below. |
| Chaikin money flow | 🔵 | `ChaikinMoneyFlow` |
| Commodity channel index | 🔵 | `CCI20` |
| Directional movement index | 🔵 | `ADX+DI` / `ADX-DI` |
| Momentum | 🔵 | `Mom` |
| Money flow index | 🔵 | `MoneyFlow` |
| Moving averages rating | 🔵 | `Recommend.MA` — AAPL 0.80 |
| Oscillators rating | 🔵 | `Recommend.Other` — AAPL −0.09 |
| Pivot points Camarilla / Classic / DeMark / Fibonacci / Woodie | 🔵 ×5 | `Pivot.M.*` — 310 columns. Not to be confused with our `srResistanceDistance`, which uses **swing pivots**. Different tool. |
| Rate of change | 🔵 | `ROC` |
| Stochastic | 🔵 | `Stoch.K` / `Stoch.D` |
| Stochastic RSI | 🔵 | `Stoch.RSI.K` / `.D` |
| Technical rating | 🔵 | `Recommend.All` — AAPL 0.35 |
| Ultimate oscillator | 🔵 | `UO` |
| Williams percent range | 🔵 | `W.R` |

### Candlestick pattern — shipped 2026-09-25

The searchable checklist contains all **44 patterns** in the recorded TradingView Stock
Screener, with candle diagrams, immediate multi-selection, Select all/Clear all, and saved-preset
support. It offers **1m, 5m, 15m, 30m, 1h, 2h, 4h, 1D, 1W, and 1M**. Selections match with OR
within one checklist; separate filters, including different candlestick timeframes, combine
with AND. Empty selections are inactive.

The local detector follows TradingView's published **All Candlestick Patterns v37.0** source,
including SMA50 trend and EMA14 body defaults. Snapshots store `Candle.*` flags and a
`Candle.Ready` marker; selected pattern columns use a separate bounded collector outside the
16-column numeric-indicator budget. Missing snapshots produce incomplete-coverage warnings;
strict scans, including exports, reject incomplete coverage. Short history omits patterns
whose required operands are unavailable.

Native intervals use the maintained stock/indices candle lake. **2h and 4h** are derived from
hourly bars anchored at **09:30 America/New_York**, with daylight-saving changes, current
forming candles, and short final session buckets handled. These derived intervals require a
confirmed US exchange in `symbol_directory`; foreign or unknown listings and indices without
exchange-session metadata report incomplete coverage. Spot crypto and perpetual futures use
a ticker-only provider and do not support candlestick screening; interactive scans disclose
the limitation and strict requests reject those asset groups.

TradingView's screener backend is unpublished. The matching catalog and published detector
rules do not guarantee identical live results across feeds, adjustments, sessions, and
available history. The exact catalog and sources are in
[`docs/tradingview-candlestick-reference.md`](docs/tradingview-candlestick-reference.md);
the implementation is documented in [`ARCHITECTURE.md`](ARCHITECTURE.md).

> **Not TradingView filters:** On-Balance Volume, Accumulation/Distribution, Volume Oscillator,
> Chaikin Oscillator, Connors RSI, Supertrend, BB-inside-KC squeeze, "MA cross" as a standalone
> filter. The previous version listed the first five as 🟠 gaps requiring a rebuild. They are not
> gaps at all — TradingView does not offer them, and **we already have Supertrend and the squeeze.**

---

## 4. Financials — 4 of 47

**The weakest area, and weak in two dimensions at once.**

**Dimension 1 — no period selector.** Every fundamental we hold is a single fixed TTM or FQ column
in `scanner_fundamentals.values`. 🟠 structural.

**Dimension 2 — we hold ratios, not statements.** 37 numeric fundamentals; the balance sheet and
cash flow contribute **zero line items** between them.

TradingView also weaves **estimates inline** into this category — there is no separate "Forecasts"
filter group. `_estimate` variants exist for cost of sales, DPS, EPS, EBITDA, EBIT, gross profit,
net income, R&D, revenue, SG&A, capex, all three cash-flow lines, FCF, cash and short-term
investments, total assets and total debt.

### Income statement — 4 of 22

✅ `epsDiluted` · `grossProfit` · `netIncome` · `totalRevenue`

🔵 Basic EPS · EPS reported · EBITDA · EBIT · Operating income · Net income from continuing
operations · Net revenue · Net revenue after provision · R&D — plus 9 `_estimate` variants
(cost of sales, DPS, EPS, EBITDA, EBIT, gross profit, net income, R&D, revenue, SG&A).

`earnings_per_share_forecast_next_fq` returned **1.98** for AAPL, so the estimate family is live on
the anonymous tier. `eps_surprise_percent` and `revenue_surprise_percent` are 🟣.

### Cash flow — 0 of 10

Capex · CFF · CFI · CFO · Free cash flow — each with an `_estimate` twin. **All 🔵.**
Confirmed live for AAPL: CFO 146.7B, FCF 136.7B, capex −10.0B.

We hold only `priceToFreeCashFlow`.

### Balance sheet — 0 of 15

Cash and equivalents · Cash and short-term investments (+ estimate) · Goodwill (net) · Long-term
debt · Net debt · Short-term debt · Total assets (+ estimate) · Total current assets · Total
current liabilities · Total debt (+ estimate) · Total equity · Total liabilities. **All 🔵.**
Confirmed live for AAPL: total assets 383.3B, cash 34.6B, total liabilities 275.7B, equity 107.5B.

We hold only their derivatives: `debtToEquity`, `currentRatio`, `quickRatio`, `priceToBook`.

> `FUNDAMENTAL_SPECS` at [indicators.ts:3117](app/procharts/lib/indicators.ts:3117) declares **26**
> chart fundamental indicators — operating income, EBITDA, total assets/liabilities/equity/debt,
> cash, FCF, CFO, capex — with `formula: 'fundamental'`. **They have no data source and no
> consumer; they render nothing.** One widened column list fills the scanner gap and those at once.

---

## 5. Valuation — 9 of 24

| TradingView filter | Status | Ours / blocker |
|---|---|---|
| Enterprise value | ✅ | `enterpriseValue` |
| EV to EBITDA ratio | ✅ | `evToEbitda` |
| EV to revenue ratio | ✅ | `evToRevenue` |
| Market capitalization | ✅ | `marketCap` (+ Mega/Large/Mid/Small/Micro/Nano presets) |
| Price to book ratio | ✅ | `priceToBook` |
| Price to earnings ratio | ✅ | `peRatio` |
| Price to free cash flow ratio | ✅ | `priceToFreeCashFlow` |
| Price to sales ratio | ✅ | `priceToSales` |
| **Price to earning to growth (PEG)** | ✅ | `pegRatio` from `price_earnings_growth_ttm`, with TradingView's seven preset bands. **Not** `peRatio / epsGrowth` — that denominator is a different growth series and drifts ~1–3% (see [`stock-screener-filters.md`](stock-screener-filters.md)). |
| Earnings yield % | 🟢 | `1 / peRatio` |
| EV to EBIT ratio | 🔵 | |
| EV to free cash flow | 🔵 | |
| EV to gross profit ratio | 🔵 | |
| Market capitalization performance % | 🔵 | `Perf.5Y.MarketCap` and siblings |
| Price to cash flow ratio | 🔵 | |
| Price to cash ratio | 🔵 | |
| Price to net working capital | 🔵 | |
| EV/EBITDA fwd · EV/EBIT fwd · EV/revenue fwd · P/B fwd · P/E fwd · P/E fwd Non-GAAP · P/S fwd | 🔵 ×7 | Forward multiples ride the same estimates family as §4. The previous version marked all of these 🔴 "no estimates data exists." |

---

## 6. Growth — 4 of 9

TradingView offers each line as Quarterly QoQ, Quarterly YoY, Annual YoY and TTM YoY.
**We have TTM YoY only** — every `*_yoy_growth_ttm` column. The variant axis needs the same period
grammar §4 lacks.

| TradingView filter | Status | Ours |
|---|---|---|
| Earnings per share diluted growth % | ✅ | `epsGrowth` |
| Gross profit growth % | ✅ | `grossProfitGrowth` |
| Net income growth % | ✅ | `netIncomeGrowth` |
| Revenue growth % | ✅ | `revenueGrowth` |
| Capital expenditures growth % | 🔵 | |
| EBITDA growth % | 🔵 | |
| Free cash flow growth % | 🔵 | |
| Total assets growth % | 🔵 | |
| Total debt growth % | 🔵 | Neither previous document listed this |

> **Not TradingView filters:** equity growth, dividend-per-share growth (it lives under Dividends),
> EPS-estimate growth.

---

## 7. Margins — 10 of 69

**The most understated category in the previous version, by a factor of three.** It was scored as
21 items. TradingView ships **69**, and it is the largest group in the product.

✅ `currentRatio` · `debtToEquity` · `employees` (= TV "Number of employees") · `grossMargin` ·
`netMargin` · `operatingMargin` · `quickRatio` · `roa` · `roe` · `roic`

🟢 **Book value per share** (`price / priceToBook`) · **Revenue per share** (`price / priceToSales`) ·
**Free cash flow per share** (`price / priceToFreeCashFlow`)

🔵 — everything else. Grouped:

- **Per-share family (11):** capex · cash · EBIT · EBITDA · net current asset value · operating
  cash flow · tangible book value · total debt · working capital per share, book value per share
  estimate
- **Per-employee family (8):** EBITDA · FCF · net income · operating income · R&D · revenue ·
  total assets · total debt per employee
- **Quality scores (5):** Altman Z-score 🟣 · Piotroski F-score 🟣 · Zmijewski score ·
  Sloan ratio % · Sustainable growth rate
- **Deep value (3):** Graham's number 🟣 · Net current asset value per share · Tobin's Q
- **Margins (4):** EBITDA margin % · Free cash flow margin % · Pretax margin % (+ the three we have)
- **Returns (7):** Return on capital employed · common equity · equity adjusted to book value ·
  tangible assets · tangible equity · total capital · (ROA/ROE/ROIC already ✅)
- **Leverage & coverage (12):** assets-to-equity · cash ratio · cash-to-debt · debt-to-assets ·
  debt-to-EBITDA · debt-to-revenue · effective interest rate on debt · EBITDA interest coverage ·
  EBITDA-less-capex interest coverage · equity-to-assets · interest coverage · net debt to EBITDA ·
  total debt to capital
- **Turnover (4):** asset · fixed assets · inventory · total receivables turnover
- **Buybacks (2):** Buyback yield % (AAPL 1.76) · Shares buyback ratio %
- **Expense ratios (2):** R&D ratio · SG&A ratio
- **Coverage (1):** Cash dividend coverage ratio

---

## 8. Dividends — 3 of 8

| TradingView filter | Status | Ours / blocker |
|---|---|---|
| Dividend payout ratio % | ✅ | `payoutRatio` (TTM) |
| Dividends per share | ✅ | `dividendPerShare` (FQ) |
| Dividend yield % (indicated) | ✅ | `dividendYield` from `dividends_yield_current` |
| Dividend yield % | 🔵 | The TTM figure is a separate TV filter from the indicated one |
| Continuous dividend growth | 🔵 | `continuous_dividend_growth` — **AAPL returned 13.** The previous version marked this 🔴 "needs a dividend history we do not persist." |
| Continuous dividend payout | 🔵 | `continuous_dividend_payout` |
| Dividends per share growth % | 🔵 | `dps_common_stock_prim_issue_yoy_growth` |
| Total cash dividends paid | 🔵 | |

> **Not TradingView filters:** ex-dividend date, pay date, dividend frequency, special dividend.
> The previous version spent a paragraph on how to build a `market_dividends` table from the
> `events=div,splits` payload Yahoo already returns and `parseYahooCandles`
> ([stocks.ts:878](services/market-data/src/upstream/stocks.ts:878)) discards. That observation is
> still true and still worth acting on **for the chart** — but it closes no screener gap.

---

## Page mechanics (not filters, same page)

Verified in `ScannerViewBar.tsx`, `ScannerHeader.tsx`, `ScannerIndexSelector.tsx`, `scannerServer.ts`.

| TradingView control | Status | Ours |
|---|---|---|
| Market / country selector | 🟠 | **US-only.** The scan endpoint is `america/scan`; venues are `stocks` / `indices`. Country exists only as a free-text filter. |
| Multi-market selection | 🟠 | Same |
| Watchlist as universe | 🟠 | **No watchlist selector anywhere in the scanner** — zero hits across `features/scanner`, `packages/scanner-core`, `services/scanner`. (Watchlists exist elsewhere in the product; they are not wired here.) |
| Index as universe | ✅ | 50 indexes, OR-union. Selecting one forces `assetGroups: ['stocks']`. |
| Primary listing toggle | 🔵 | `is_primary` — confirmed live |
| Financials currency conversion | 🟠 | Everything is USD |
| Auto-refresh (10s / 1m / off) | 🟠 | Manual refresh only — no `setInterval` / `autoRefresh` / `refetchInterval` anywhere in `features/scanner` |
| Table view vs Chart view | 🟡 | Table only. The second view-mode button in `ScannerViewBar` does not switch to a chart — it calls `onChangeTableView('performance')`. |
| Show logos | ✅ | `icon_url` |
| Show description / type / currency toggles | 🟡 | Currency is stored; the display toggles do not exist |
| Hide filter bar | 🟠 | |
| Saved screens | ✅ | localStorage + `public.scanner_presets`, `MAX_SCANNER_PRESETS = 20` |
| **Popular screens gallery** | 🟠 | We have per-field one-tap presets (`STATIC_FILTER_PRESET_SETS`) and user-saved screens, but **no named gallery** — no "Top gainers", "Unusual volume", "Overbought", "Pre-market gappers". Most are already expressible with shipped fields. **Packaging only, and the cheapest visible win here.** |

### Column sets

Ours (9): Custom · Overview · Performance · Technicals · Extended hours · Valuation · Dividends ·
Profitability · Income statement.

TradingView's 12: Overview · Performance · Technicals · Extended hours · Forecasts · Valuation ·
Dividends · Profitability · Income statement · Balance sheet · Cash flow · Per share.

Missing: **Forecasts · Balance sheet · Cash flow · Per share** — all four blocked by the same
column list, not by the table layer.

### Operator gaps

| TradingView operator | Status | Ours |
|---|---|---|
| Greater / Less / Equal / Between | ✅ | `gt` `gte` `lt` `lte` `eq` `between` — plus `outside`, which TV lacks |
| Not between | 🟡 | `outside` is the same thing, differently named |
| Not equal | 🟡 | `isNot` for text; no numeric `neq` |
| **In list / Not in list** | 🟠 | **Missing.** Sector, industry, country and market are single-value `is`. Sector's 21 options are one-tap presets, not a multi-select. "Technology **or** Health" needs two scans today. |
| Empty / Not empty | 🟡 | `missing` exists but is hard-restricted to `analystRating` ([query.ts:2217](packages/scanner-core/src/query.ts:2217)). TV allows it on any field, which matters because coverage is uneven. |
| Crosses / above / below | ✅ | **Richer**: `crosses`, `crossesUp`, `crossesDown`, `abovePercent`, `belowPercent`, against 18 target series and across timeframes |

---

## Where we are ahead of TradingView

Listed so that nobody "closes a gap" by removing something TradingView never had. All 12 confirmed
absent from the live filter dialog.

- **S/R Breaks distance** — `srResistanceDistance` / `srSupportDistance` as a signed % of price,
  with tunable pivot Left/Right bars, on any of 10 timeframes.
- **S/R Vol distance** — `srVolumeResistanceDistance` / `srVolumeSupportDistance`, volume-scored levels.
- **Auto Trend Line distance** — `trendlineResistanceDistance` / `trendlineSupportDistance`, and
  they take `crossesUp` / `crossesDown`, so "broke the weekly downtrend line this bar" is one chip.
- **Supertrend with `trendAge`** — the exact candle count since the flip, so "first bar of a fresh
  daily flip" is expressible. Plus `allTimeframes`. **TradingView has no Supertrend filter.**
- **MACD pivot divergence** — `macdDivergence` as a precomputed `buy` / `sell` signal.
- **New-high / new-low with 5 windows** — 52W / 1M / 3M / 6M / All Time, plus four distinct %
  readings inside the window (`percentOfHigh`, `percentOffHigh`, `percentAboveLow`, `percentOfLow`).
  **TradingView has "New high"/"New low" but no distance-from-extreme filter at all.**
- **Cross-timeframe comparison** — any indicator measured against any of 18 target series on a
  *different* timeframe (`targetTimeframe`).
- **Moving-average slope bands** — `slopeOperator` + `slopeLookback` up to 400 bars: "SMA 150 sits
  5–10% under price *and* is higher than 10 bars ago" is one chip.
- **BB-inside-KC squeeze** — already expressible: `bollingerBands` `line: upper` `lt`
  `target: keltnerChannels` `targetLine: upper`. Worth shipping as a named preset.
- **Timeframed `changePercent`** — TradingView's Chg % is the session; ours takes all 10 timeframes.
- **Crypto in the same scanner** — Binance and Bybit spot, USD-M, COIN-M, Linear, Inverse alongside
  stocks and indices.
- **`outside` operator** — TradingView has no "not between".

---

## Ranked shortlist

### Tier 1 — 🟢 already on the row (catalog entry + arithmetic)

1. ~~**PEG**~~ — **done 2026-09-14.** Not derivable after all: shipped as `pegRatio` by fetching
   TradingView's own `price_earnings_growth_ttm`, one column wider on `FUNDAMENTAL_COLUMNS`.
2. **Earnings yield %** — `1 / peRatio`
3. **Book value per share** — `price / priceToBook`
4. **Revenue per share** — `price / priceToSales`
5. **Free cash flow per share** — `price / priceToFreeCashFlow`
6. **Free float %** — `floatShares / sharesOutstanding`
7. **MACD histogram** — add `hist: 'MACD.hist'` to `INDICATOR_LINE_COLUMNS.macd`
   ([query.ts:558](packages/scanner-core/src/query.ts:558)); the value is already stored.
8. **Volume change and Volume change %** — `previous_values.volume` is already there.
9. **Change from open (absolute)** — `values.close − values.open`.
10. **A "popular screens" gallery** — Top gainers / losers, Volume leaders, Unusual volume,
    Overbought / Oversold, Pre-market gappers, High dividend, Undervalued, High growth. Every one is
    already expressible with shipped fields. Packaging, and the most visible item in this document.
11. **Ship the BB-inside-KC squeeze as a named preset.**

### Tier 2 — 🔵 widen `FUNDAMENTAL_COLUMNS`

One request, one worker, no new dependency, **no `algo_version` bump**
([tradingview.ts](services/scanner/src/tradingview.ts)). This tier is now the bulk of the gap —
roughly **150 of the 183 missing filters**. Batch by column budget, not by theme.

12. **The oscillator family** — `Stoch.K/D`, `Stoch.RSI.K/D`, `CCI20`, `W.R`, `Mom`, `ROC`, `AO`,
    `UO`, `MoneyFlow`, `ChaikinMoneyFlow`, `Aroon.Up/Down`, `ADX+DI`/`ADX-DI`, `BBPower`.
    **Nine TradingView filters closed by ~16 strings.**
13. **The three ratings** — `Recommend.All`, `Recommend.MA`, `Recommend.Other`.
14. **Extended-hours OHLC** — 13 filters; `premarket_close` / `postmarket_close` confirmed live.
15. **Balance sheet (15) and cash flow (10)** — unblocks two whole column sets, and
    `FUNDAMENTAL_SPECS` on the chart side at the same time.
16. **Income statement remainder** — EBITDA, operating income, basic EPS, R&D. Unblocks EBITDA
    margin, EV/EBIT, net-debt/EBITDA, ROCE.
17. **The Margins long tail (59 filters)** — per-share, per-employee, turnover, coverage, buyback.
    Largest single win by count in the whole document.
18. **`Perf.5Y` / `Perf.All`, `Volatility.W/.M`, `average_volume_90d_calc`** — three filters the
    previous version priced as a rebuild.
19. **Price targets (5) + target performance**, **primary listing**, **symbol type**,
    **number of shareholders**, **Sharia**, **exchange market**, **IPO block**.
20. **Dividend continuity** — `continuous_dividend_growth`, `continuous_dividend_payout`, DPS growth.
21. **Forward multiples and estimates** — the `_estimate` family in Financials and the 7 forward
    ratios in Valuation.
22. **Pivot points** — 310 columns; gate behind the
    dynamic-column budget (`SCANNER_MAX_DYNAMIC_INDICATOR_COLUMNS = 16`) rather than the base scan.

### Tier 3 — 🟣 entitlement-gated

23. **`number_of_analysts`, EPS/revenue surprise, Altman Z, Piotroski F, Graham's number, NCAVPS,
    `*_forecast_fy`.** The columns exist and are named; they return `null` on our anonymous request.
    Needs a TradingView entitlement or a second provider — decide which before building around them.

### Tier 4 — structural

24. **`in list` / `not in list` operators** and a general `Empty / Not empty`. Pure query-layer work,
    no data, and it fixes the most common real complaint (sector multi-select).
25. **Give ETFs their identity row** — lift the `type='stock'` filter in `scanner_fundamentals` or
    join `symbol_directory`. SPY already has a scanner row with technicals; it has no sector,
    industry, market cap or icon.
26. **Watchlist as a scan universe.**
27. **Auto-refresh**, **hide filter bar**, **display toggles**.
28. **A fundamentals period selector** (TTM / Q / SA / annual). Schema, row type and filter grammar
    all need a period axis. The largest single piece of work here, and it multiplies §4, §6 and §7.
29. **Non-US markets** — `america/scan` is hardcoded; the lake universe is `us-stocks.txt`.

---

## Sources

**TradingView (captured live, 2026-09-05):**

- The **+ Add filter** dialog on `tradingview.com/screener/` — 261 filters, 8 categories, enumerated
  category by category. This is the authoritative catalog.
- `scanner.tradingview.com/america/metainfo` — 3,777 API columns.
- `scanner.tradingview.com/america/scan` — every column value quoted above, verified against
  AAPL / NVDA / GOOGL.

**Ours (baseline audit references and counts):**

- `packages/scanner-core/src/query.ts` — `SCANNER_FILTER_FIELDS` (102), `SCANNER_FILTER_OPERATORS`
  (16), `ScannerRow`, `matchesScannerFieldFilter`, `INDICATOR_LINE_COLUMNS`,
  `SCANNER_FILTER_TARGETS` (18), `SCANNER_INDICATOR_TIMEFRAMES` (10)
- `app/procharts/features/scanner/lib/scanner-config.ts` — `FILTER_CATALOG` (95 fields, 13 groups),
  `TABLE_VIEWS`, `STATIC_FILTER_PRESET_SETS`, `SECTOR_OPTIONS` (21)
- `app/procharts/features/scanner/components/ScannerViewBar.tsx`, `ScannerIndexSelector.tsx`
- `services/scanner/src/tradingview.ts` — `FUNDAMENTAL_COLUMNS` (49), the one upstream call
- `services/scanner/src/metrics.ts` — `computeSeriesMetrics`, `PERFORMANCE_WINDOWS`, `EXTREME_PERIODS`
- `services/scanner/src/rows.ts`, `refine.ts`, `db.ts` — tiering, `BASE_TECHNICAL_COLUMNS`,
  `loadScannerBaseRows`, `selectCandleExtremes`
- `services/market-data/src/upstream/stocks.ts` — `includePrePost=false`, the discarded `events=div,splits`
- `services/market-data/symbols/us-stocks.txt` — 12,691 symbols, SPY/QQQ/VOO included
- `infra/supabase/migrations/019_scanner_metrics.sql`, `020_scanner_fundamentals.sql`,
  `022`/`027_symbol_directory*.sql`
- `packages/scanner-core/src/indexes.ts` — the 50 index ids

**Candlestick update (2026-09-25):**

- [PR #498](https://github.com/rabinovich101/ProCharting/pull/498) — shipped catalog, checklist,
  local detection, interval handling, presets, and coverage reporting.
- [`docs/tradingview-candlestick-reference.md`](docs/tradingview-candlestick-reference.md) —
  recorded 44-pattern catalog, ten interval choices, official documentation and Pine v37.0 source.
- [`packages/scanner-core/src/candlestick-patterns.ts`](packages/scanner-core/src/candlestick-patterns.ts)
  and [`packages/scanner-core/src/query.ts`](packages/scanner-core/src/query.ts) — detection and
  selection semantics.
- [`services/scanner/src/candlestick-timeframes.ts`](services/scanner/src/candlestick-timeframes.ts)
  and [`ARCHITECTURE.md`](ARCHITECTURE.md) — derived US-session intervals and coverage limitations.
