# Scanner vs TradingView Stock Screener: parity plan

Opened 2026-12-10. Owner request: the same screen (five indexes, market cap of 2.5B or more, sorted
by Chg %) shows different rows and values on `/scanner` and on TradingView's Stock Screener.
Planning and decisions are in the parent session; each task below runs in one Opus session.

## Measured baseline (2026-12-10, 20:08-20:18 UTC, 15:08-15:18 New York, market open)

Both sides were read in the same minute and compared symbol by symbol.

- Ours: `GET https://tradingvoo.com/api/scanner` with `assets=stocks`,
  `indexes=SP:SPX,NASDAQ:NDX,DJ:DJI,NASDAQ:IXIC,TVC:RUT`,
  `filters=[{"field":"marketCap","operator":"gte","value":"2500000000"}]`, paged by 100.
- TradingView: `POST https://scanner.tradingview.com/america/scan` (anonymous, 15 minutes delayed,
  `update_mode = delayed_streaming_900`), filter `market_cap_basic` above 2.5e9, columns `close`,
  `change`, `Perf.W`, `Perf.1M`, `change|1W`, `change|1M`, `volume`, `relative_volume_10d_calc`,
  `average_volume_10d_calc`, `average_volume_10d_calc[1]`, `market_cap_basic`,
  `price_earnings_ttm`, `earnings_per_share_diluted_ttm`, `sector`, `recommendation_mark`,
  `AnalystRating`, `indexes`, `type`. Index membership was applied from the `indexes` column.
- The owner's TradingView screen (signed in, real time) selects S&P 500, NASDAQ 100, Dow Jones
  Industrial Average, NASDAQ Composite and Russell 2000.

| # | Difference | Measured | Cause |
|---|---|---|---|
| 1 | Row count 975 vs 1,244 | With the same five indexes ours returns 1,206. 975 is S&P 500 + NASDAQ 100 + Dow + Russell 2000 plus one small index (Dow Transportation or Dow Composite give 975) | The owner's `/scanner` screen does not have NASDAQ Composite ticked. Not a code defect; the picker gets a test in Task B |
| 2 | 38 symbols missing (1,206 vs 1,244) | All 38 are depositary receipts (`type = dr`: ASML, ARM, PDD, JD, BIDU, NTES...). Their rows exist but have no market cap, sector or index membership | `fetchFundamentals` (`services/scanner/src/tradingview.ts`) asks for `type = stock` only |
| 3 | Price, Chg % and Vol differ, rows rank differently | Session bars in `scanner_session_bars` were 9 s old. Snapshot rows on today's session: 14,896, `updated_at` p10 16:27, p50 17:57, p90 19:45 UTC at 20:18 (SKYD last rebuilt 15:26). 9,142 recent rows were not on today's session yet. Our volume over TradingView's: median 0.61. Price: median 0.43% apart, p95 2.4%. Chg %: median 0.42 points apart, p95 2.25 | A row is rebuilt from its session bar by a paced queue (100 rows a minute, `SCANNER_SESSION_BARS_REFRESH_PER_CYCLE`), so a pass over the universe takes hours |
| 4 | Chg % 1W and Chg % 1M differ (AVGO: TradingView +2.42 / +0.17, ours -5.39 / +2.64) | TradingView's columns are `change|1W` and `change|1M`: the current weekly or monthly bar against the previous week's or month's close. Ours match `Perf.W` / `Perf.1M` (rolling 7 and 30 days) to within the staleness of row 3 | The Custom view (`scanner-config.ts`, `custom` columns) labels `performance1w` / `performance1m` as "Chg % 1W / 1M" |
| 5 | Rel vol differs with equal volume (GPI 2.65 vs 3.24) | `relative_volume_10d_calc` = `volume / average_volume_10d_calc[1]` exactly on 20,146 of 20,146 rows (the 10 sessions before today). Ours divides by the 10 sessions including today: median 5.7% off, p90 29% | `metrics.ts` `averageOfLast(volumes, 10)` includes the last bar |
| 6 | Analyst rating label (SKYD and AMBP: ours Buy, TradingView Neutral) | `recommendation_mark` runs 1 to 3. Over 20,416 rows: Strong buy [1, 1.25), Buy [1.25, 1.75), Neutral [1.75, 2.25), Sell [2.25, 2.75), Strong sell [2.75, 3]; no mark is "No rating" | `formatAnalystRating` (`app/procharts/lib/scannerTable.ts`) cuts at 1.5 / 2.5 / 3.5 / 4.5, a 1 to 5 scale. The filter presets, the tone and the "1-5" unit share the mistake |
| 7 | Number formats | Price: ours `251 USD`, `4.4992 USD`, `66.1374 USD`; TradingView `251.00`, `4.47`, `63.90` (two decimals at `pricescale` 100, four at 10000). EPS: ours four decimals, TradingView two. Sector: ours "Consumer Services", TradingView "Consumer services". Missing rating: TradingView prints "No rating" | `formatPrice` trims to at most 4 decimals; the `epsDiluted` column uses the price format; sector is printed as stored |
| 8 | 1M performance of SNDK and SITM (-89.7 vs -19.2, -69.0 vs -9.1) | The lake's daily bars before a recent split are still on the old price basis (SNDK 1,037 then 100.8; SITM 440.95 then 154.5). Ten listed symbols above 2B differ this way: SNDK, SITM, CTVA, SPCX, CLBK, LIFE, JAN, HZN, TXR, MSGR | The known open item in `todo.md` ("split-basis reconciliation"); the lake never rebases stored history after a split |

Already equal: market cap and P/E (p99 within 0.15%), EPS and the analyst mark (identical on every
row), sector values, and the 1-day change definition.

Not reachable: the anonymous TradingView feed our service reads is 15 minutes delayed, and the
owner's signed-in TradingView is real time. During the session prices will differ by up to 15
minutes of movement after every task here is done. After the close they agree.

## Decisions

- **Fresh quotes are overlaid when base rows are read, not by rebuilding rows faster.** A saturated
  snapshot worker rebuilds 240-360 rows a minute, so no queue budget reaches one minute. The
  session bar is already fetched every 60 s. Bar-derived columns come from the bar at read time;
  RSI, the moving averages and every other indicator stay on the paced rebuild.
- **The overlay follows `sessionBarFoldsOver`.** A stored lake candle for the session still wins.
- **No `SCANNER_ALGO_VERSION` bump in this plan.** Chg % 1W / 1M are computed at read time from the
  1w / 1M snapshot rows, which already store the previous bar's close. Rel vol needs one additive
  key (`average_volume_10d_calc` in `previous_values`); the reader falls back to the old value
  while a row lacks it, and every active daily row is rebuilt within one session.
- **Chg % 1W / 1M become new row fields.** `performance1w` / `performance1m` keep their meaning and
  stay in the Performance view under "Perf %".
- **Depositary receipts join the fundamentals fetch.** Funds stay out until a primary-listing rule
  exists (`todo.md` open item "Scanner: primary-listing rule and non-ETF funds").
- **Analyst rating uses TradingView's five bands on the 1 to 3 scale** in the label, the tone, the
  filter presets and the unit; saved screens that hold the old preset bounds are migrated.
- **Split-basis repair is run by the parent session** for the listed symbols, dry run first, after
  the owner approves the production write. The automatic rebase stays the open `todo.md` item.

## Tasks

Each session works in its own worktree, opens its own pull requests and merges them when CI is
green. No session reads or writes production. Questions go to the parent session.

### Task A: scanner service values (Opus, high) - one session, three pull requests in order

- [x] A1 `changePercent1w` / `changePercent1m`: read the 1w and 1M rows' reference close in
  `loadScannerBaseRows`, compute at read time, add to `ScannerRow`, sort keys and filter fields,
  point the Custom view's "Chg % 1W / 1M" columns at them. Shipped with the reference from the
  daily tail instead (parent decision): #800.
- [x] A2 Rel vol on TradingView's definition: write `average_volume_10d_calc` into
  `previous_values`, compute `relativeVolume10d` from it at read time with the old value as the
  fallback. #805.
- [x] A3 Session-bar overlay at base-row read: price, open, high, low, volume, quote volume,
  change, Chg %, gap, change from open, volume change, Rel vol, Chg % 1W / 1M and the rolling
  performance columns, applied before filters and sorts; base-row cache moves when bars move.
  The pull request after #805.
- [x] Tests, `docs/architecture/scanner-engine.md` and `scanner-fields.md`, feature map.

### Task B: scanner table display (Opus, medium) - one session, one pull request

- [ ] Analyst rating bands: label, tone, filter presets, unit, saved-screen migration, "No rating".
- [ ] Price and EPS decimals, sector sentence case.
- [ ] Index picker test: the five indexes of the owner's TradingView screen reach the request.
- [ ] Playwright and Selenium comparison against the owner's TradingView screenshot.

### Task C: depositary receipts (Opus, medium) - one session, one pull request

- [ ] Widen the fundamentals fetch to `stock` and `dr`, keep `range` above `totalCount`, bump
  `FUNDAMENTALS_SOURCE_VERSION`, measure the row and WAL growth, tests and docs.

### Parent session

- [ ] Start A, B and C; answer their questions.
- [ ] After the close, rerun the comparison: what still differs is definitional.
- [ ] After each deploy, rerun the comparison on production during a session.
- [ ] Split-basis repair for the listed symbols (dry run, then the write) once the owner approves.
- [ ] Final comparison table in the review below.

## Review

Pending: the final comparison table, written by the parent session.

### Task A (2026-12-11)

- #800 Chg % 1W / 1M. The daily snapshot stores `previous_week_close` and `previous_month_close`
  (the last close before the bar's week or month in the exchange calendar). The row computes
  `price / reference - 1`. There is no 1w/1M join, and the snapshot holds at most one session of
  gap until the next daily write. There is no version bump. Rows gain the keys at their next daily
  write, so the columns are empty for a row until then (deploy note in `scanner-engine.md`).
- #805 Rel vol. It is `volume / average_volume_10d_calc[1]`, the key written into `previous_values`,
  with the stored `relative_volume_10d_calc` as the fallback. The base row, its technical column
  and every timeframe-suffixed column use it. There is no version bump.
- A3 session-bar overlay. Each stock scan reads the folding `scanner_session_bars` rows, using the
  pacer's predicate. The scan holds them for 15 s, shares one read in flight and memoises the
  overlaid rows by base and bars. It lays them over the base rows before filters and sorts. A
  failed read logs and answers with the stored rows, not overlaid.
  `SCANNER_SESSION_BAR_OVERLAY_ENABLED=0` turns it off.
  The fold statement takes 156-171 ms warm and 243 ms cold, for 20k bars over 7.2M candles on
  local PostgreSQL 15. That is a best case: production's cold `market_candles` reads are slower.
- Left on the old definition:
  - `relative_volume_10d_calc[1]`, which no row stores.
  - The generated `relative_volume` column of migration 019, which no query reads.
  - The Change % filter at timeframe 1W, which reads the weekly row's own `change` and is not
    overlaid.
