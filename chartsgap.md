# ProCharting vs. TradingView statistical symbols — chart gap

Audit date: **2026-09-26**. This file lists TradingView's market-statistics symbols (breadth,
exchange internals, sentiment) that ProCharting does not chart yet, grouped by how much work each
group needs, so they can be built one session at a time.

Sources: TradingView symbol pages found through web search (the build sandbox cannot open
tradingview.com), and Barchart's breadth code list. TradingView's `INDEX:` breadth symbols use
Barchart's codes. A row marked **unverified** was not confirmed against a live TradingView or
provider response in this audit.

---

## Shipped on 2026-09-26

54 symbols: the share of constituents above their 5/20/50/100/150/200-day simple moving average
(`FD`, `TW`, `FI`, `OH`, `OF`, `TH`) for nine indexes. They chart as `INDEX:S5FI` and so on, and
are listed under Indices in Symbol search, below real indices that match a query the same way.

| Prefix | Index | Constituent list | Names | Shipped |
|---|---|---|---:|---|
| `S5` | S&P 500 | `SYML:SP;SPX` (used by the backtester) | ~503 | PR #511 |
| `S4` | S&P 400 | `SYML:SP;MID` (matches TradingView's `SP:MID` components page) | ~400 | PR #511 |
| `S6` | S&P 600 | `SYML:SP;SP600` **unverified** | ~600 | PR #511 |
| `ND` | Nasdaq 100 | `SYML:NASDAQ;NDX` (used by the backtester) | ~101 | group 1 |
| `S1` | S&P 100 | `SYML:SP;OEX` **unverified**; TradingView has an `SP:OEX` components page | ~101 | group 1 |
| `DI` | Dow Industrials | `SYML:DJ;DJI` **unverified** here; third-party scanner clients report 30 rows | 30 | group 1 |
| `DT` | Dow Transports | `SYML:DJ;DJT` **unverified** | 20 | group 1 |
| `DU` | Dow Utilities | `SYML:DJ;DJU` **unverified** | 15 | group 1 |
| `DC` | Dow Composite | `SYML:DJ;DJA` **unverified** | 65 | group 1 |

TradingView names the families with Barchart's labels: "Nasdaq 100", "S&P 100", "Dow Indu",
"Dow Tran", "Dow Util" and "Dow Comp" followed by "Stocks Above N-Day Average". Search also
matches each index's full name, so "Dow Jones" and "Industrial" find the Dow rows. `DTOF` and
`DCOF` were not found on TradingView (Barchart lists them); they are kept so every family has all
six periods. The four Dow averages and the Nasdaq 100 are in TradingView's screener index list
(`packages/scanner-core/src/indexes.ts`), so TradingView tracks their members; the S&P 100 is not.

| Piece | Where |
|---|---|
| Symbol catalog and `INDEX:` parsing | `app/procharts/lib/market-breadth.ts` |
| Chart venue `breadth` → `/api/breadth` | `app/procharts/features/chart/lib/symbol-venue.ts` |
| Route: constituents, Redis cache, lake call | `app/procharts/app/api/breadth/route.ts` |
| Constituent lists (TradingView symbolsets) | `app/procharts/lib/backtesterScreen.ts` |
| SQL over stored daily candles, coverage rule, weekly/monthly roll-up | `services/market-data/src/breadth.ts` (`POST /breadth`) |

Method: a price is above its N-day SMA when it exceeds the mean of the N − 1 closes before it,
which is the same test as comparing it with an SMA that includes it. Close is the share of
constituents that closed above; open, high and low use the session's open, high and low against
the same threshold.

### Known differences from TradingView

| Difference | Detail |
|---|---|
| Constituents | Today's list, applied to all history (survivorship bias). |
| High and low | The share of constituents whose session high (low) cleared their average. That bounds the intraday reading; TradingView's bar holds the actual intraday extremes of the live reading. |
| Timeframes | 1D, 1W, 1M only. Other timeframes show "… is built from daily closes and charts on 1D, 1W and 1M only." |
| Newest session | Shown only once 95% of the constituents counted over the previous 20 sessions have stored it. Below 20 names that is every name: Dow Utilities (15) waits for all 15 tails, because one missing name moves the reading 6.7 points; Dow Transports (20) and Industrials (30) tolerate one. For Dow Utilities a historical day missing one member's row is also left out of the daily series; larger indexes keep it with one fewer name counted. There is no live stream; a chart refetches on reload and the route caches the latest window for 60 seconds. |
| Unverified lists | The symbolsets marked **unverified** above were not requested from the sandbox. If one is wrong, that family's charts show "… constituents are unavailable right now." |
| Quote | No last price or change in the watchlist or the details panel; those rows show dashes. |
| `DCTH` | Also a listed stock (Delcath Systems). A bare `DCTH` in an uploaded watchlist resolves to the stock; breadth needs `INDEX:DCTH`. In Symbol search the stock lists first once the directory answers, but Enter pressed before that (120 ms debounce plus the lookup) charts `INDEX:DCTH`, the same way a local crypto match wins before the directory today. |
| Other entry points | MCP `get_candles`, bar-replay sub-bar reads and ratio expressions (`INDEX:S5FI/INDEX:S4FI`) do not accept breadth symbols. |

Measured read cost on a local PostgreSQL with 600 constituents × 2,800 daily rows, data in memory:
1D/400 bars/50-day 0.9 s, 1D/1,000 bars/200-day 1.7 s, 1W/400 bars 2.8 s, 1M/300 bars 3.8 s.
Production storage is slower, and cost grows linearly with constituent count.

---

## Gap by build cost

### 1. Same pipeline, another constituent list — small

Each family needs a `MarketBreadthUniverseId`, a TradingView symbolset and a catalog prefix; the
SQL and chart venue are reused. All six periods apply to each family. `ND`, `S1`, `DI`, `DT`, `DU`
and `DC` shipped (see above); the rest need group 1b first.

| Prefix | Index | TradingView example | Symbolset | Names | Note |
|---|---|---|---|---:|---|
| `R2` | Russell 2000 | `INDEX:R2FI` (verified) | `SYML:TVC;RUT` (used by the backtester) | ~2,000 | ~3.3× the S&P 600 cost per read. Build group 1b first. |
| `R1` | Russell 1000 | Barchart list | `SYML:TVC;RUI` **unverified** | ~1,000 | |
| `R3` | Russell 3000 | Barchart list | `SYML:TVC;RUA` (used by the backtester) | ~3,000 | At the service's 3,000-symbol limit. Needs group 1b. |
| `MM` | All US stocks | `INDEX:MMTH` "Percent of Stocks Above 200-Day Average" (verified) | none; the universe definition is **unverified** | 5,000+ | Needs group 1b and a decision on which exchanges and security types count. |

**1b. Precomputed breadth table — medium.** Before the Russell and `MM` families, compute each
universe's daily session counts in a background worker and store them, so a chart read is one
indexed range scan instead of an aggregation over thousands of series. The market-data service
already owns the candles, so the worker belongs there.

### 2. Exchange statistics from stored daily candles — medium

These count the whole exchange, not an index. The daily versions can be derived from the lake's
daily candles plus the exchange field in `symbol_directory`. Counts will differ from
exchange-published figures, because exchanges count every issue (ETFs, preferreds, warrants) and
the lake holds only the symbols it ingests.

| TradingView symbol | Meaning | Derivation |
|---|---|---|
| `USI:ADVN.NY`, `USI:DECL.NY` (verified), unchanged and Nasdaq variants | NYSE advancing / declining issues | Count of closes above / below the previous close. |
| `USI:UVOL`, `USI:DVOL` (verified) | Up / down volume | Summed volume of advancing / declining issues. |
| `USI:TRIN` (verified) | Arms index | (advancers / decliners) / (up volume / down volume). |
| `INDEX:HIGN` (NYSE new highs), `INDEX:MALN` (NYSE 52-week lows), `INDEX:MAHN` (verified) | New 52-week highs / lows | Count of sessions whose high (low) is the highest (lowest) of 252 sessions. |
| A/D line, McClellan oscillator and summation | Built from advancers and decliners | Indicators on top of the two series above, once they exist. |

Same recommendation as 1b: a per-session table filled by a worker, one row per exchange and statistic.

### 3. Intraday internals — not buildable on current data

| TradingView symbol | Why not |
|---|---|
| `USI:TICK`, `USI:TICK.US` (verified), Nasdaq TICK | Needs each trade's up/down tick across the exchange, from a consolidated real-time feed. |
| Intraday advancers, decliners and TRIN | Needs minute bars for the whole universe; the lake stores intraday rows only for symbols someone charted. |

### 4. Sentiment series with no provider in the stack

| TradingView symbol | Meaning |
|---|---|
| `USI:PCC` (verified) | CBOE put/call ratio, equities + indices |
| `USI:PCCE` (verified) | CBOE put/call ratio, equities |
| `USI:PC` (verified) | Put/call ratio |

These need a CBOE (or vendor) data source and a new ingestion path. Not a charting change.

### 5. Volatility indexes Yahoo may already serve — catalog rows only

`^VIX` is already in `INDEX_SEEDS` (`app/procharts/lib/marketCatalog.ts`). Candidates:
`^VIX9D`, `^VIX3M`, `^VVIX`, `^SKEW`, `^VXN`, `^RVX`, `^OVX`, `^GVZ`. All **unverified**: Yahoo was
unreachable from the sandbox. If Yahoo serves them, each needs one `INDEX_SEEDS` row and nothing else.

---

## Follow-ups for the shipped symbols

In order:

1. Confirm in production that each **unverified** symbolset returns its index: open `INDEX:S6FI`,
   `INDEX:S1FI`, `INDEX:DIFI`, `INDEX:DTFI`, `INDEX:DUFI` and `INDEX:DCFI` and compare the
   `X-Breadth-Constituents` header with the member count. For the Dow averages the scanner already
   stores membership: `select count(*) from public.scanner_fundamentals where 'DJ:DJU' = any(index_ids)`
   should give 15 (30 for `DJ:DJI`, 20 for `DJ:DJT`, 65 for `DJ:DJA`). The fundamentals refresh
   never deletes a symbol the provider stops returning, so add
   `and fetched_at > now() - interval '1 day'` to leave out former members that were delisted.
2. Show the last value and change for breadth symbols in the watchlist and the details panel,
   computed from the pane's last two bars.
3. Refetch `/api/breadth` on a timer while a breadth pane is open during market hours.
4. Point-in-time constituents, to remove the survivorship bias in history.
5. Accept breadth symbols in MCP `get_candles` and as ratio-expression legs.

## Suggested session split

| Session | Scope |
|---|---|
| A | Done: `ND`, `S1`, `DI`, `DT`, `DU`, `DC` shipped; symbolsets still to confirm in production (follow-up 1). |
| B | Group 1b (precompute table), then `R1`, `R2`, `R3`, `MM`. |
| C | Group 2 exchange statistics, using the same kind of table. |
| D | Group 5, after verifying the Yahoo symbols; then follow-ups 2 and 3. |

## Sources

- [INDEX:S5FI](https://www.tradingview.com/symbols/INDEX-S5FI/), [INDEX:S4FI](https://www.tradingview.com/symbols/INDEX-S4FI/), [INDEX:S5FD](https://www.tradingview.com/symbols/INDEX-S5FD/), [INDEX:S5OF](https://www.tradingview.com/symbols/INDEX-S5OF/), [INDEX:MMFI](https://www.tradingview.com/symbols/INDEX-MMFI/), [INDEX:MMTH](https://www.tradingview.com/symbols/INDEX-MMTH/), [INDEX:NDFI](https://www.tradingview.com/symbols/INDEX-NDFI/), [INDEX:R2FI](https://www.tradingview.com/symbols/INDEX-R2FI/), [INDEX:DITH](https://www.tradingview.com/symbols/INDEX-DITH/)
- [INDEX:NDTH](https://www.tradingview.com/symbols/INDEX-NDTH/ideas/), [INDEX:S1TH](https://www.tradingview.com/symbols/INDEX-S1TH/ideas/), [INDEX:DIFD](https://www.tradingview.com/symbols/INDEX-DIFD/), [INDEX:DUTW](https://www.tradingview.com/symbols/INDEX-DUTW/minds/), [INDEX:DCFD](https://www.tradingview.com/symbols/INDEX-DCFD/minds/)
- [SP:MID components](https://www.tradingview.com/symbols/SP-MID/components/), [SP:SP600](https://www.tradingview.com/symbols/SP-SP600/technicals/), [SP:OEX components](https://www.tradingview.com/symbols/SP-OEX/components/), [DJ:DJI components](https://www.tradingview.com/symbols/DJ-DJI/components/)
- [USI:ADVN.NY](https://www.tradingview.com/symbols/USI-ADVN.NY/), [USI:TICK.US](https://www.tradingview.com/symbols/USI-TICK.US/), [INDEX:HIGN](https://www.tradingview.com/symbols/INDEX-HIGN/), [INDEX:MALN](https://www.tradingview.com/symbols/INDEX-MALN/), [INDEX:MAHN](https://www.tradingview.com/symbols/INDEX-MAHN/)
- [USI:PCC](https://www.tradingview.com/symbols/USI-PCC/), [USI:PCCE](https://www.tradingview.com/symbols/USI-PCCE/)
- Barchart breadth code list, as mirrored in [hudak/market_sample INDEX.txt](https://github.com/hudak/market_sample/blob/master/INDEX.txt)
