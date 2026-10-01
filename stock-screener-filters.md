# TradingView Stock Screener — Filter Options Reference

Source: [TradingView Stock Screener](https://www.tradingview.com/screener/) and official help articles  
Last reviewed: September 2026

Candlestick pattern options and ProCharting support were verified on 2026-09-25
against the supplied recording, TradingView's official catalog, and the merged
[implementation (#498)](https://github.com/rabinovich101/ProCharting/pull/498).
Other sections retain their earlier reference scope; this update is not a full catalog audit.

## ProCharting status (2026-10-01)

This file describes TradingView. ProCharting's coverage is tracked in
[`tradingview-stock-screener-gap.md`](tradingview-stock-screener-gap.md), which counts against
TradingView's live **+ Add filter** dialog: **109 of 261 filters**.

| TradingView category | Have | Missing |
|---|---:|---:|
| Security info | 12 | 13 |
| Market data (regular + extended hours) | 37 | 3 |
| Technicals | 21 | 18 |
| Financials (income statement, cash flow, balance sheet) | 9 | 38 |
| Valuation | 10 | 14 |
| Growth | 4 | 5 |
| Margins | 13 | 56 |
| Dividends | 3 | 5 |

132 of the 152 missing filters are columns the scanner could fetch from TradingView on its
existing 60s request; 16 must be computed from its own candles (15 technicals and Relative volume
at time). See the gap doc's
*The gap today* for the full split and *Ready to build next* for verified next steps.

Some rows in this file are not TradingView filters: ISIN, Issuer, Symbol/Name/Description (that
is search), OBV, Accumulation/Distribution, Volume Oscillator, Chaikin Oscillator, Connors RSI,
short interest, days to cover, ex-dividend date, pay date, dividend frequency, special dividend.

This file lists the **filter groups and options** available on the **Stocks** scanner / screener page.  
Add a filter with the **+** button (or `Shift + F`). Many filters also appear as default chips on the top bar.

> TradingView exposes **hundreds of metrics**. The same field can often be used as a **filter** and as a **table column**. Technical indicators can be customized (length, timeframe, source, condition). Fundamental fields often have period selectors: **TTM, quarterly, semiannual, annual** (IFRS/GAAP).

---

## How filters work on the page

### Top bar (always present)

| Control | What it does |
|---|---|
| **Market** (e.g. US) | Region / country. Multi-select is available. Optional **Primary listing** (crown) to hide secondary listings. |
| **Watchlist** | Limit scan to a saved or flagged watchlist. |
| **Index** | Limit to constituents of an index (S&P 500, Nasdaq 100, Russell 2000, DAX, etc.). |
| **+ Add filter** | Opens the full catalog, grouped by category. Search by name. |
| Filter chips | Click a chip to set operator and value (Over / Under / Between / Equal / Not empty, presets, or Manual setup). |

### Operators (typical)

- Greater / Greater or equal  
- Less / Less or equal  
- Equal / Not equal  
- Between / Not between  
- In list / Not in list (enums: sector, exchange, rating…)  
- Empty / Not empty  
- Crosses / Crosses above / Crosses below (technicals)  
- Has / Has none of (multi-value fields such as type specs)

### Default chips on the Stocks page

These are shown by default and can be removed or customized:

- Price  
- Chg %  
- Mkt cap  
- P/E  
- EPS dil growth  
- Div yield %  
- Sector  
- Analyst rating  
- Perf %  
- Revenue growth  
- PEG  
- ROE  
- Beta  
- Recent earnings date  
- Upcoming earnings date  

---

## 1. Security info

Key listing and identity fields.

| Filter | Notes |
|---|---|
| Symbol / Name / Description | Text match |
| Type | Stock, fund, etc. |
| Type specs | Common, preferred, ADR / depositary receipt, REIT, ETF (usually excluded on stock screener), etc. |
| Primary listing | Yes / No |
| Country | Listing / issuer country |
| Market | Regional market group |
| Exchange | NYSE, NASDAQ, AMEX, LSE, TASE, etc. |
| Sector | Electronic technology, Finance, Health technology, Retail trade, … |
| Industry | Finer industry than sector |
| Index membership | S&P 500, Nasdaq 100, Dow 30, Russell 2000, etc. |
| Issuer | Parent / issuer name |
| Currency | Trading currency |
| ISIN | Column more often than filter |
| Target price | Analyst consensus target |
| Target price performance % | Distance from current price to target |
| Analyst rating | Strong buy / Buy / Neutral / Sell / Strong sell |
| Number of analysts | Coverage count |
| IPO date | Listing / IPO date |
| Shariah compliant | Where available |

---

## 2. Market data

Price, volume, liquidity, risk, and session metrics.

### Price and range

- Price (last / close)  
- Open, High, Low  
- VWAP  
- Change (absolute)  
- Change %  
- Change from open (abs / %)  
- Gap % / Gap up / Gap down (abs / %)  
- 52-week high / 52-week low  
- Distance from 52-week high / low (%)  
- All-time high / all-time low  
- High.All / Low.All  

### Volume and activity

- Volume  
- Average volume (various lookbacks, e.g. 10d / 30d / 90d)  
- Relative volume (e.g. Rel Vol 10d)  
- Volume change (abs / %)  
- Turnover / Value traded (price × volume)  
- Number of trades (where available)  

### Extended hours

- Premarket price  
- Premarket change (abs / %)  
- Premarket change from open  
- Premarket volume  
- Post-market price  
- Post-market change (abs / %)  
- Post-market volume  

#### Extended hours — verified 2026-10-01

TradingView has 17 extended-hours filters, all under Market data. Names are the Add filter titles
from its screener bundle (`tableColumnTitleMap` and the English i18n chunk); preset bands come from
its `filter-presets-stock-merged` data. TradingView has no post-market gap and no post-market
change from open.

| TradingView filter | API column | Unit | Presets | ProCharting field |
|---|---|---|---|---|
| Pre-market price | `premarket_close` | price | — | `premarketPrice` |
| Pre-market open | `premarket_open` | price | — | `premarketOpen` |
| Pre-market high | `premarket_high` | price | — | `premarketHigh` |
| Pre-market low | `premarket_low` | price | — | `premarketLow` |
| Pre-market change % | `premarket_change` | % | Change % bands | `premarketChangePercent` |
| Pre-market change | `premarket_change_abs` | price | — | `premarketChange` |
| Pre-market change from open % | `premarket_change_from_open` | % | Change % bands | `premarketChangeFromOpenPercent` |
| Pre-market change from open | `premarket_change_from_open_abs` | price | — | `premarketChangeFromOpen` |
| Pre-market gap % | `premarket_gap` | % | Change % bands | `premarketGapPercent` |
| Pre-market volume | `premarket_volume` | volume | — | `premarketVolume` |
| Post-market price | `postmarket_close` | price | — | `postmarketPrice` |
| Post-market open | `postmarket_open` | price | — | `postmarketOpen` |
| Post-market high | `postmarket_high` | price | — | `postmarketHigh` |
| Post-market low | `postmarket_low` | price | — | `postmarketLow` |
| Post-market change % | `postmarket_change` | % | Change % bands | `postmarketChangePercent` |
| Post-market change | `postmarket_change_abs` | price | — | `postmarketChange` |
| Post-market volume | `postmarket_volume` | volume | — | `postmarketVolume` |

"Change % bands" are the twelve Change % presets, Exceptional up (above 30%) to Extreme down
(below −30%). TradingView's price-like chips also offer crosses and comparisons against another
extended-hours field; ProCharting's take a number only.

On `america/scan` at 10:19–10:22 ET the pre-market columns were filled for 3,315 of 11,669 stocks
and frozen from the open. Every post-market column was null for every stock. TradingView's own
Extended hours view showed "—" in those cells. The pre-market base is the last session's close:
`close[1]`, or `close` for a stock with no print yet that day. Against that base, change, change %
and gap % agree to 1e-13.

**ProCharting:** all 17 are filterable and sortable. `FUNDAMENTALS_SOURCE_VERSION` is
`tradingview-fundamentals-v4`; no `SCANNER_ALGO_VERSION` bump. The Extended hours column set is
TradingView's 13 columns in its order with its short titles. The seven extended-hours fields in it
show and export. The other ten (pre- and post-market open, high, low and change, and pre-market
change from open in price and %) are filter-only. On a live local scan all 424
pre-market values (53 stocks × 8 fields) equalled `america/scan` at the same moment. Filter result
sets and the sort by gap % matched too. Across the stored universe, 26,168 populated values matched
and no value was wrong.

### Risk / stats

- Beta  
- Volatility (various windows)  
- Average true range (ATR)  
- Shares outstanding / float  
- Float %  
- Short interest / Days to cover (where available)  

---

## 3. Technicals

Studies, signals, oscillators, bands, volume studies, and candlestick patterns.  
Many support **timeframe** (1m, 5m, 15m, 30m, 1h, 2h, 4h, 1D, 1W, 1M) and **Manual setup**.

### Moving averages and crossovers

- SMA (common lengths: 5, 10, 20, 30, 50, 100, 200)  
- EMA (same common lengths)  
- Price vs SMA / EMA (above / below)  
- MA cross (e.g. SMA 50 crosses SMA 200 — golden/death cross)  
- EMA / SMA slope or rising/falling (where exposed)  
- Hull MA, VWMA, and other built-in MAs when listed  

### Oscillators

- RSI  
- Stochastic  
- Stochastic RSI  
- CCI  
- Momentum  
- Williams %R  
- Ultimate Oscillator  
- Awesome Oscillator  
- ROC (Rate of Change)  
- Connors RSI (if listed)  

### MACD and trend tools

- MACD line  
- MACD signal  
- MACD histogram  
- MACD cross (line vs signal)  
- ADX / +DI / −DI  
- Aroon Up / Aroon Down  
- Parabolic SAR  
- Ichimoku (Tenkan, Kijun, Cloud, Span A/B)  
- Supertrend (if listed)  

### Volatility bands

- Bollinger Bands (upper / basis / lower, %B, bandwidth)  
- Keltner Channels (upper / basis / lower)  
- Donchian Channels  
- Squeeze setups (BB inside KC — via custom conditions)  

### Volume indicators

- On-Balance Volume (OBV)  
- Money Flow Index (MFI)  
- Chaikin Money Flow / Chaikin Oscillator  
- Accumulation / Distribution  
- Volume Oscillator  
- VWAP (also under market data)  

### Ratings and patterns

- Technical Rating (aggregate: Strong buy → Strong sell)  
- Oscillators rating  
- Moving averages rating  
- [Candlestick pattern](#candlestick-pattern) — all 44 options below
- Pivot points (Classic / Fibonacci / Camarilla / Woodie — S/R levels)  

### Candlestick pattern

One filter contains the following **44 options**, using the exact recorded menu labels:

- Abandoned Baby - Bearish
- Abandoned Baby - Bullish
- Dark Cloud Cover - Bearish
- Doji
- Doji Star - Bearish
- Doji Star - Bullish
- Downside Tasuki Gap - Bearish
- Dragonfly Doji - Bullish
- Engulfing - Bearish
- Engulfing - Bullish
- Evening Doji Star - Bearish
- Evening Star - Bearish
- Falling Three Methods - Bearish
- Falling Window - Bearish
- Gravestone Doji - Bearish
- Hammer - Bullish
- Hanging Man - Bearish
- Harami - Bearish
- Harami - Bullish
- Harami Cross - Bearish
- Harami Cross - Bullish
- Inverted Hammer - Bullish
- Kicking - Bearish
- Kicking - Bullish
- Long Lower Shadow - Bullish
- Long Upper Shadow - Bearish
- Marubozu Black - Bearish
- Marubozu White - Bullish
- Morning Doji Star - Bullish
- Morning Star - Bullish
- On Neck - Bearish
- Piercing - Bullish
- Rising Three Methods - Bullish
- Rising Window - Bullish
- Shooting Star - Bearish
- Spinning Top Black
- Spinning Top White
- Three Black Crows - Bearish
- Three White Soldiers - Bullish
- Tri-Star - Bearish
- Tri-Star - Bullish
- Tweezer Bottom - Bullish
- Tweezer Top - Bearish
- Upside Tasuki Gap - Bullish

**Intervals:** 1 minute, 5 minutes, 15 minutes, 30 minutes, 1 hour, 2 hours,
4 hours, 1 day (default), 1 week, and 1 month.

**ProCharting behavior:** Open `Add filter` → `Candlestick pattern`. Search narrows
the visible checklist while retaining selections. Checking a pattern filters
immediately and keeps the menu open. Selections within one interval use OR;
separate interval chips use AND. `Select all` selects all 44 options, including
hidden search results, and becomes `Clear all`. Clearing the last selection
removes the condition. Saved presets retain the patterns and interval.

Detection runs locally on scanner OHLC snapshots using TradingView's published
All Candlestick Patterns v37.0 defaults (EMA14 candle body and SMA50 trend).
The 2-hour and 4-hour series use the US regular-session anchor and require a
verified US exchange listing. These two intervals are unavailable for indices
and foreign/unknown stock sessions. Other maintained intervals support stocks
and indices. Spot crypto and perpetual futures use ticker-only feeds and cannot
evaluate these patterns. Missing coverage is disclosed; strict exports and MCP
scans reject incomplete results. Data feeds, sessions, and available history can
produce different live matches from TradingView.

Sources: [TradingView's official 44-pattern catalog](https://www.tradingview.com/support/solutions/43000752737-candlestick-pattern-in-screener/)
and the [recording/source inventory](docs/tradingview-candlestick-reference.md).
See the [gap document](tradingview-stock-screener-gap.md) for remaining scanner work.

---

## 4. Financials (statements)

P&L, balance sheet, cash flow, and per-share lines.  
Pick a **period**: TTM, quarterly, semiannual, annual.

### Income statement

- Revenue / Total revenue  
- Cost of goods / Cost of revenue  
- Gross profit  
- Operating income / EBIT  
- EBITDA  
- Pretax income  
- Net income  
- Diluted EPS / Basic EPS  
- Research & development  
- SG&A  
- Interest expense  
- Unusual items  

### Balance sheet

- Total assets  
- Current assets  
- Cash and equivalents  
- Total receivables / Inventory  
- Total liabilities  
- Current liabilities  
- Total debt / Long-term debt / Short-term debt  
- Total equity / Shareholders’ equity  
- Retained earnings  
- Goodwill / Intangibles  

### Cash flow

- Operating cash flow  
- Investing cash flow  
- Financing cash flow  
- Free cash flow (FCF)  
- Capital expenditures (Capex)  
- Dividends paid  
- Share issuance / repurchase  
- Depreciation & amortization  
- Change in working capital  

### Per share

- EPS (diluted / basic)  
- Book value per share  
- Tangible book value per share  
- Revenue per share  
- FCF per share  
- Cash per share  
- Dividend per share  

---

## 5. Dividends

| Filter | Notes |
|---|---|
| Dividend yield % (TTM / current / indicated / forward) | Income screen |
| Dividend per share | Amount |
| Payout ratio | Sustainability |
| Dividend frequency | Annual / quarterly / monthly / special |
| Ex-dividend date | Date filter |
| Pay date | Date filter |
| Consecutive years of dividends / growth | Streak |
| Dividend growth (annual YoY, multi-year) | DPS growth |
| Special dividend | Yes / amount / date |
| Cash dividend coverage | Coverage of DPS by earnings or FCF |

---

## 6. Valuation

Relative multiples and size.

- Market capitalization  
- Enterprise value (EV)  
- Price / Earnings (P/E) — TTM, forward  
- Price / Sales (P/S)  
- Price / Book (P/B)  
- Price / Cash  
- Price / FCF  
- Price / Tangible book  
- **Price to earning to growth (PEG)** — ✅ shipped in ProCharting as `pegRatio`  
- EV / EBITDA  
- EV / EBIT  
- EV / Sales  
- EV / FCF  
- Earnings yield  
- FCF yield  
- Forward P/E, forward EV/EBITDA, forward EV/Sales, forward P/S, forward P/B  
- Price to target (see Security info)  

### Price to earning to growth (PEG) — verified 2026-09-14

Captured from the live **+ Add filter** dialog and chip on `tradingview.com/screener/`, and from
`scanner.tradingview.com/america/scan`.

| TradingView | Value |
|---|---|
| Category | Valuation |
| Filter name | Price to earning to growth |
| Chip label | PEG |
| Chip context | Trailing 12 months |
| API column | `price_earnings_growth_ttm` |
| Column set | Valuation, labelled **PEG** / **TTM**, directly after P/E |

Chip presets, in order: **Above 3** (Extremely high) · **2 to 3** (Very high) · **1.5 to 2** (High) ·
**1 to 1.5** (Moderate) · **0.5 to 1** (Low) · **0 to 0.5** (Very low) · **Below 0** (Negative),
then Manual setup.

> It is **not** `peRatio / epsGrowth`. TradingView's denominator is a different growth series, and
> the stored PEG does not move with the live P/E: AAPL 1.1681 against 38.33 / 32.61 = 1.1755,
> NVDA 0.2205 against 26.85 / 125.15 = 0.2146. ProCharting fetches the column itself, so the two
> agree to the digit — NVDA 0.22, AAPL 1.17, MSFT 0.88, GOOGL 0.15, MU 0.03.

**ProCharting:** `pegRatio` — filterable, sortable, exportable, in the Valuation catalog group and
the Valuation column set, with the seven presets above.
`FUNDAMENTALS_SOURCE_VERSION` moved to `tradingview-fundamentals-v2`; the value lands for the whole
universe on the next fundamentals refresh, with no `SCANNER_ALGO_VERSION` bump.

### Per share, earnings yield, float, volume change and cash flow — verified 2026-09-26

Names are the live **+ Add filter** dialog's; periods and preset bands come from TradingView's
screener bundle. Only the Earnings yield chip was opened live (an anonymous session is cut off by
an upgrade prompt after that).

| TradingView filter | Category | API column | ProCharting field |
|---|---|---|---|
| Free float % | Security info | `float_shares_percent_current` | `floatSharesPercent` |
| Change from open | Market data (regular hours) | `change_from_open_abs` = close − open | `changeFromOpen` (derived) |
| Volume change % | Market data (regular hours) | `volume_change`, 1D | `volumeChangePercent` (derived) |
| Volume change | Market data (regular hours) | `volume_change_abs`, 1D | `volumeChange` (derived) |
| Earnings yield % | Valuation | `earnings_yield` (TTM) | `earningsYield` |
| Book value per share | Margins | `book_value_per_share_fq` | `bookValuePerShare` |
| Revenue per share | Margins | `revenue_per_share_ttm` | `revenuePerShare` |
| Free cash flow per share | Margins | `free_cash_flow_per_share_ttm` | `freeCashFlowPerShare` |
| Cash flow from operating activities | Cash flow | `cash_f_operating_activities_ttm` | `operatingCashFlow` |
| Cash flow from investing activities | Cash flow | `cash_f_investing_activities_ttm` | `investingCashFlow` |
| Cash flow from financing activities | Cash flow | `cash_f_financing_activities_ttm` | `financingCashFlow` |
| Free cash flow | Cash flow | `free_cash_flow_ttm` | `freeCashFlow` |
| Capital expenditures | Cash flow | `neg_capital_expenditures_ttm` (positive) | `capitalExpenditures` |

Earnings yield % chip, subtitled **Trailing 12 months**: **20% and above** (Exceptional) ·
**6.67% to 20%** (Very high) · **4% to 6.67%** (High) · **2.86% to 4%** (Moderate) ·
**2% to 2.86%** (Low) · **0% to 2%** (Very low), then Manual setup. Volume change % uses the same
twelve bands and descriptions as Change %. The other eleven open on Manual setup: TradingView has
no presets for the per-share, float and cash-flow filters, and ProCharting's Change sibling ships
without the four unlabelled Change from open bands.

> Four of these were once listed as derivable. `price / priceToBook` and `price / priceToSales`
> return fiscal-year figures (AAPL 4.99 and 27.74 against TradingView's 7.36 FQ and 31.73 TTM),
> `1 / peRatio` drops every loss-maker (TradingView's P/E is null there; Ford's yield is −13.62),
> and `price / priceToFreeCashFlow` loses negative free cash flow. The columns are fetched.

**ProCharting:** filterable and sortable, no table column yet. `FUNDAMENTALS_SOURCE_VERSION` is
`tradingview-fundamentals-v3`. The three derived fields read the stored bar pair at base-row
assembly and need no `SCANNER_ALGO_VERSION` bump. On a live local scan the fetched values matched
`america/scan` on 100 of 100 cells and 11 filter result sets matched TradingView's own values.

---

## 7. Growth

Rates of change. Typical variants: **Quarterly QoQ**, **Quarterly YoY**, **Annual YoY**, **TTM YoY**.

- Revenue growth  
- Gross profit growth  
- EBITDA growth  
- Operating income growth  
- Net income growth  
- Diluted EPS growth  
- Free cash flow growth  
- Total assets growth  
- Equity growth  
- Dividend per share growth  
- Capex growth  
- EPS estimates / next-year growth (also under Forecasts)  

---

## 8. Margins and ratios (profitability & leverage)

### Margins

- Gross margin  
- Operating margin  
- Pretax margin  
- Net margin / Profit margin  
- EBITDA margin  
- FCF margin  

### Returns

- ROE (Return on equity)  
- ROA (Return on assets)  
- ROIC (Return on invested capital)  
- ROCE  
- Return on tangible equity  

### Leverage and liquidity

- Current ratio  
- Quick ratio  
- Cash ratio  
- Debt / Equity  
- Debt / Assets  
- Net debt / EBITDA  
- Interest coverage  
- Asset turnover  
- Inventory turnover  
- Receivables turnover  

---

## 9. Forecasts / estimates

Forward-looking consensus data.

- EPS estimate (current / next quarter, current / next year)  
- EPS surprise (last report)  
- Revenue estimate  
- Revenue surprise  
- Forward P/E, PEG, EV/EBITDA, EV/Sales  
- Number of estimates  
- Estimate revision (up / down)  
- Long-term growth estimate  
- Analyst rating / target (overlaps Security info)  
- Recent earnings date  
- Upcoming earnings date  

---

## 10. Performance

Multi-horizon returns (also usable as filters).

- Performance: 1 day, 1 week, 1 month, 3 month, 6 month, YTD, 1 year, 5 year, all-time  
- Performance vs sector / vs index (where listed)  
- Relative strength vs benchmark (if exposed)  

---

## Popular screens (preset filter packs)

Opened from **All stocks → Open screen…**. That dialog was not checked. TradingView's public
market-movers pages list **32 screens** besides All stocks (read from
`/markets/stocks-usa/market-movers-*` on 2026-09-26):

| Group | Screens |
|---|---|
| Price moves | Top gainers, Biggest losers, Best performing, Most volatile |
| Activity | Most active, Unusual volume |
| Extremes | All-time high, All-time low, 52-week high, 52-week low |
| Technicals | Overbought, Oversold |
| Size and price | Large-cap, Small-cap, Most expensive, Penny stocks, Pink sheet stocks |
| Fundamentals | High dividend, High beta, Largest employers, Highest revenue, Highest net income, Highest cash, Highest revenue per employee, Highest profit per employee |
| Pre-market | Pre-market gainers, Pre-market losers, Pre-market gappers, Most active pre-market |
| After hours | After-hours gainers, After-hours losers, Most active after hours |

"Undervalued", "High growth", "Volume leaders" and "Strong buy / Strong sell" are not on the list.

ProCharting has no gallery yet. Against shipped fields:
- **Can be built exactly:** 23 of the 32.
- **Approximate:**
  - High dividend: TradingView sorts by forward yield; ours is TTM.
  - Highest revenue and Highest net income: our values are fiscal-year.
- **Has its field, not re-checked:** Pre-market gappers (`premarketGapPercent` since 2026-10-01).
- **Blocked on a missing field:**
  - Highest cash: needs the balance sheet.
  - The two per-employee screens: need the per-employee family.
- **Not checked:** Penny stocks (sorted by price, ascending) and Pink sheet stocks (sorted by
  market cap). Their filters could not be read.

You can save your own screen after setting filters.

---

## Column sets (not filters, but on the same page)

Switch these tabs under the filter bar. Each set is a preset of columns; you can still add any field as a filter.

1. **Overview** — price, change, volume, rel vol, mkt cap, P/E, EPS, growth, yield, sector, rating  
2. **Performance** — multi-horizon returns  
3. **Technicals** — ratings, oscillators, MAs, signals  
4. **Extended hours** — pre/post market  
5. **Forecasts** — estimates and forward ratios  
6. **Valuation** — multiples and size  
7. **Dividends** — yield, payout, dates, growth  
8. **Profitability** — margins and returns  
9. **Income statement**  
10. **Balance sheet**  
11. **Cash flow**  
12. **Per share**  

Also: **Table view** vs **Chart view**, auto-refresh (10s / 1m / off), financials currency (USD, EUR, ILS, …).

---

## Settings that affect what you see

- **Primary listing** on/off  
- **Multi-market** selection  
- **Watchlist** or **Index** as universe  
- **Financials currency** conversion  
- **Show logos / description / type / currency**  
- Hide filter bar for more table space  

---

## Notes and limits

- Not every field exists for every country or small listing; empty values can be filtered with **Not empty**.  
- Technical parameters (RSI length, MA period, BB/KC lengths, timeframe) are under **Manual setup** on the chip.  
- The **Pine Screener** is a separate product: it filters by plots/alerts of a Pine script over a watchlist or index, not by this fundamental catalog.  
- Official category list from TradingView help: Security info, Market data, Technicals, Financials, Dividends, Valuation, Growth, Margins and ratios.

For the live catalog, open [tradingview.com/screener](https://www.tradingview.com/screener/), click **+**, and search. New metrics are added periodically (growth pack, extra ratios, target price, ISIN, capex growth, etc.).
