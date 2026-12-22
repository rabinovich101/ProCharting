# Scanner

Users filter markets, save a screen, reopen it, and export matching results.

## Sub-features

- `scanner-entry`: enter from the chart or directly and switch asset groups.
- `scanner-filter`: apply filters and inspect matching rows or the empty state.
- `scanner-support-calculations`: distinguish pending support geometry from completed empty scans and service failures.
- `scanner-candlestick`: search all 44 candlestick patterns, choose an interval and match any selected pattern.
- `scanner-sector`: tick several of the 21 sectors in one Sector chip and match any of them.
- `scanner-listing-type`: tick countries and listing types (depositary receipt, dual-listed, US
  listing only) and see the matched value in a column.
- `scanner-fundamental-fields`: per-share, earnings yield, float, volume change and cash-flow filters.
- `scanner-extended-hours`: the 17 pre- and post-market filters and TradingView's Extended hours
  column set.
- `scanner-strategies`: screen stocks by a Community strategy's buy or sell marker.
- `scanner-vwap`: screen price against an anchored VWAP or its bands with the chart study's
  Anchor Period, Bands Calculation Mode and multiplier.
- `scanner-bollinger`: screen a Bollinger Bands plot against price, a value or another band, in
  TradingView's popup layout.
- `scanner-performance`: the Performance view's 1W/1M/3M/6M/YTD/1Y columns and their filters.
- `scanner-period-change`: the Custom view's Chg % 1W / 1M columns are TradingView's `change|1W` /
  `change|1M` (`changePercent1w` / `changePercent1m`): sortable; filterable through the API and MCP only.
- `scanner-price-range`: screen a consolidation, "the last N days/weeks/months stayed within X%",
  with a Price range chip, and sort by its band.
- `scanner-session-bars`: during and after the US session a stock nobody charts scans on today's
  15-minute delayed bar, not the previous close.
- `scanner-inactive-listings`: a stock whose last bar is more than 14 days before the session most
  rows share (a delisting, a stopped OTC name) answers no scan, so a delisted take-private no
  longer reads as a Price range consolidation.
- `scanner-cold-start`: after a restart (the 06:00 UTC daily reboot, a deploy), the first scan
  waits for `scanner_metrics`, `scanner_fundamentals` and `symbol_directory` to be read into memory
  in file order, then for its identity and base-row reads. A stocks scan then waits at most 3 s for
  the first session-bar read; past that it answers from the stored rows with the warning "Session
  prices are still loading, so some prices, changes and volumes may be out of date." An export
  waits for the read.
  - Before 2026-12-16 the cold metrics read alone took 875 s. On 2026-12-19 the identity,
    fundamentals and session-bar reads still took 52 s, 177 s and 424 s, and every scan in that
    time was abandoned.
  - Proof:
    - The scanner log line `[scanner] base-row prewarm: <blocks> blocks in <ms> ms` (health API,
      `service=scanner`).
    - The probe lines of the **Scanner availability** runs from 06:03 to 06:28 UTC. A run that
      fails before 08:12 local still passes (deploy-and-infra.md, "Scanner availability
      monitoring"), so read its job summary, not its result.
    - Each read's `max_exec_time` in `pg_stat_statements` (deploy-and-infra.md, "VM 102 daily
      reboot").
  - Locally: `services/scanner` `npm test` (`scan.test.mts`), and
    `tests/metrics-prewarm-postgres.test.mts` with `SCANNER_PREWARM_TEST_DATABASE_URL`.
  - The 3 s bound on a real service: start the local scanner (workers off) on a database with every
    migration, hold `lock table public.scanner_session_bars in access exclusive mode` in another
    session, and `POST /scan` with `strict` false and true. Expect about 3 s, stored prices and the
    warning for `strict: false`, and a wait for the lock with overlaid prices for `strict: true`.
  - A web check proves none of it: the app shows the service's warnings as they come.
- `scanner-table-format`: Price, EPS dil TTM, Sector and Analyst rating cells print as
  TradingView's Stock Screener does.
- `scanner-presets`: save and reopen a named screen; a saved condition the scanner cannot read
  is dropped on load and named in the preset status.
- `scanner-request-validation`: `/api/scanner`, its export and the scanner service answer 400
  with a reason for a value the scan cannot read, instead of widening or emptying the scan.
- `scanner-export`: download results as CSV or PDF and inspect the content.
- `scanner-phone-table`: at <=720px the frozen Symbol column is 194px (330px on desktop), and after
  the table scrolls sideways every header title stays above its column and the symbol cells stay
  at the left edge.
- `scanner-pinned-header`: deep in the list the column titles stay under the topbar (64px, 48px at
  <=720px), each over its column after the rows scroll sideways; a swipe on the titles moves the
  rows; paging still asks for each next 100 rows once.
- `scanner-mcp`: discover fields and submit the same scanner filter settings through MCP.

## Phone table

- **Run:** `rtk pnpm --dir app/procharts exec playwright test tests/e2e/scanner.spec.ts -g "keeps scanner controls and results usable on mobile|frozen Symbol column"`.
- The check is `readFrozenSymbolColumn` in `scanner.spec.ts`: header and body widths of column 0
  (194 at 390px, 330 at 1280px), both offsets 0 after setting the table viewport's `scrollLeft`,
  and `elementFromPoint` at the centre of every visible header cell returning that header.
  `toBeVisible` passes on a covered header, so do not use it for this.
- The WebKit-only half of the old bug (the body symbol cell scrolling away after about 63px) only
  shows in WebKit; CI runs Chromium, so check it with a throwaway spec that sets
  `browserName: 'webkit'` and the iPhone 13 descriptor.

## Pinned header

- **Run:** `rtk pnpm --dir app/procharts exec playwright test tests/e2e/scanner.spec.ts -g "continuously appends|pins the column titles|frozen Symbol column|usable on mobile"`.
- The check is `readPinnedHeader` in `scanner.spec.ts`. It scrolls the page 1500px past the
  results panel's top and the rows sideways (0, 200, end), then expects the header's top at the
  topbar's bottom (64 at 1280px, 48 at 390px), the header and rows at one `scrollLeft`, every
  title's left edge and width within 0.5px of the first row under it, and `elementFromPoint` at
  every visible title returning that title. The paging test keeps exact request offsets
  (`[0, 100]`, then `[0, 100, 200]`) across these scrolls.
- The header is a separate table above `.tableViewport`; the rows' table holds an `aria-hidden`
  sizer copy of the titles. Select header cells from the first table in
  `section[aria-label="Scanner results"]` and body cells from the second; `getByRole('columnheader')`
  already ignores the sizer.
- WebKit: run the same tests from throwaway copies of the spec, one with the iPhone 13 descriptor
  and `browserName: 'webkit'`, one with Desktop Safari. Delete them afterwards.

## How to get to it (user POV)

- From `/`, choose the rail button `Screeners`.
- Open `/scanner` directly.
- Use `Saved scanner presets` to reopen a saved screen.
- Choose the first-lane control `Strategies`, or `Add filter` → `Strategies · Stocks`.

## Driving it with Playwright

Preconditions: the scanner suite supplies a local account and intercepted scanner/service
responses. Read its fixtures and selected cases before running a focused subset.

- **Run:** `rtk pnpm --dir app/procharts exec playwright test tests/e2e/scanner.spec.ts --trace on`.
- **Entry:** click `Screeners` from the chart; require `/scanner` and the asset controls
  `Stocks`, `Spot crypto`, `Indices`, and `Perpetual futures`. Also exercise direct entry
  if route loading or authentication changed.
- **Filter:** click `Add filter`, then `Change %` in the dialog `Filters`. In the dialog
  `Change % filter`, choose `Manual setup`, enter `2`, and click `Apply`. Verify the
  sent filter and resulting visible rows using the existing suite's assertions.
- **Change % / Gap % timeframe:** both editors show a `Timeframe` select (`1D` default).
  Choosing `1W` sends `timeframe:'1W'`; `1D` sends no timeframe. The chip reads
  `Chg % 1W …` / `Gap % 1W …`, and the custom view gains a sortable `change|1W` / `gap|1W`
  column while the chip is active. Gap % has no presets, so its editor opens on Condition and
  Value. Cases: `scanner.spec.ts -g "on a non-default timeframe"`.
- **Chg % 1W / 1M:** in the Custom view, clicking the `Chg % 1W` or `Chg % 1M` header sends
  `sort: 'changePercent1w'` / `'changePercent1m'`. Each is the price against the close of the
  previous completed week or month, as TradingView's columns of that name (not the rolling
  `Perf.W` / `Perf.1M` of the Performance view). Values: `services/scanner/tests/period-change.test.mts`
  (AVGO on 2026-12-10: +2.40 and +0.15 at 324.79).
- **Rel vol:** TradingView's `relative_volume_10d_calc`, the bar's volume over the mean of the 10
  bars before it. `services/scanner/tests/rows.test.mts` and `metrics.test.mts` (GPI on
  2026-12-10: 469,862 over 143,057 = 3.28; the old mean, which included the bar, gave 2.65).
- **Typed values:** in `Market capitalization filter` → `Manual setup`, type `1C`. Require
  `aria-invalid="true"` on `Value`, the alert `Value must be a number.`, a disabled `Apply`,
  and the typed text kept. Typing `1000000000` and pressing Tab must read `1B`;
  `4000000000000` must read `4T`. Between with To `5C` must show `To must be a number.`. Filling
  To with `5000000000000` and dispatching Apply's click with no blur (a real click blurs first)
  must still give the chip `Mkt cap 4T–5T`. On a moving-average `Above %` band, `5%` in From %
  and `1O` in To % are refused, and an empty To % stays valid. A Price value of `1000` stays
  `1000` after blur. Cases:
  `scanner.spec.ts -g "refuses a value|refuses an unreadable|keeps a price as typed"`. A
  strategy-signal editor disables Apply for day count `0` or
  `Choose a strategy`; see `scanner-proscript-signals.spec.ts`, first test.
- **Preset after Manual setup:** in `Relative Strength Index (RSI) filter` → `Manual setup`, set
  `Target` to `rsi`, click `Back to preset conditions`, and tap `Above 70`. The sent filter must
  be `{field:'rsi', operator:'gt', value:'70', length:'14', timeframe:'1D'}` with no `target`, and
  the chip must read `RSI 14 1D above 70`. On SMA, a `Target timeframe` of `1W` left in Manual
  setup must not reach `Crosses up SMA, 200`, which keeps its own `target:'sma'` and
  `targetLength:'200'`. Case: `scanner.spec.ts -g "a one-tap preset drops the target"`.
- **Save:** fill `Preset name`, click `Save`, and require `Preset saved locally`.
  Reload and select the saved name from `Saved scanner presets`; require the restored
  filters, asset group, and result-table choices, not only the success message.
- **Range target:** with Between or Outside, an average's Target offers only Value (a series
  target with a range is a filter the route refuses). Case: `-g "offers only a typed Value
  target"`.
- **Unreadable saved condition:** the case `loads a saved screen without a condition the scanner
  cannot read, and names it` seeds a local preset holding `Mkt cap > "1C"` beside `Price >= 5`.
  Selecting it must send only the Price filter and show
  `Removed a condition the scanner cannot read: Mkt cap "1C".` in the preset status.
- **Export:** use the CSV or PDF export control while waiting for the browser download.
  Read the selected case's exact current label and inspect the downloaded rows/content.
  Remove only the download created by this run after recording proof.
  `scanner.spec.ts -g "downloads the current scanner result set"` mocks
  `/api/scanner/export/**`, so it proves the posted payload and download only. The server's
  query building is proven by `test:scanner-export` ("evaluates an index-restricted export
  against that index only"): it calls the real export `POST` with a stubbed Supabase user and
  scanner service and requires an S&P 500 (`SP:SPX`) screen to send `indexIds` to `/scan` and
  leave a non-member row out of the CSV.
- **Proof:** capture entry point, filter action, rows or explicit empty/error state,
  reopened preset, and export content. Inspect browser Console and Network responses.

## Request validation

`scanner-request-validation`. Every browser suite mocks `/api/scanner`, so none of them reaches
the route. Each scanner spec's mock first runs the route's parser
(`tests/e2e/support/scanner-request-validation.ts`) and answers its 400, so a UI flow that sends
a refused condition fails the suite. Prove the route itself with:

- `node --experimental-strip-types tests/scanner.test.mts` (from `app/procharts`): each refused
  case and its message (an unreadable value, a Between or Outside with an unreadable or missing
  To, an unreadable percentage To, a bad date, malformed `filters` JSON, an unknown operator,
  `minPrice=5C`), the accepted shapes beside them, and the preset repair.
- `node --experimental-strip-types --test tests/scanner-failure-logging.test.mts`: the route
  answers 400 `private, no-store` without calling the engine or logging a failure.
- `npx -y tsx --test tests/scanner-filter-presets.test.mts`: every built-in filter preset passes.
- `node --experimental-strip-types --test tests/scanner-export-route.test.mts` (in
  `test:scanner-export`): the export route answers 400 before the export quota and the scan; curl
  cannot reach it without an account.
- `services/scanner/tests/server.test.mts`: `POST /scan` answers 400 with the same messages.
- `test:mcp-scanner`: `scan_market` throws the same messages before any scan.
- Against `next dev`, `curl -G /api/scanner --data-urlencode
  'filters=[{"field":"marketCap","operator":"gt","value":"1C"}]'` returns 400 `INVALID_INPUT`
  with `filters[0] has no active condition: value "1C" is not a number.` A readable query passes
  validation and reaches the engine (503 locally when `SCANNER_URL` is unset).

## Candlestick pattern checklist

Run `rtk pnpm --dir app/procharts exec playwright test tests/e2e/scanner-candlestick.spec.ts --trace on`.
The suite supplies a local account and three mocked quote rows with explicit daily and
weekly pattern results, then uses the real field-filter evaluator for the response.
Account preset REST requests return a successful empty fixture list; reloading the saved
screen proves local persistence, not account synchronization.
It proves UI/filter wiring and persistence, not live pattern calculations or provider coverage.
The scanner-core detector tests cover the OHLC calculations separately.

Service tests also verify session-aligned 2-hour/4-hour stock aggregation and
snapshot column projection. These pattern intervals use the hourly source with
the US regular-session anchor. Indices without session metadata and the ticker-only
crypto providers disclose unsupported coverage; strict exports reject it.

Open `Add filter` → `Candlestick pattern`. The dialog `Candlestick pattern filter`
contains 44 named checkboxes, `Search candlestick patterns`, `Candlestick pattern interval`
(default `1 day`), and a fixed `Select all` button. Checking a row applies immediately
while keeping the menu open. Search retains hidden selections. Multiple patterns within
one interval use OR; separate interval chips combine with AND. `Select all` includes
hidden rows, changes to `Clear all`, and clearing the last selection removes the condition.

The list reads its ticks and interval from the live chip. The suite seeds local presets and
proves:

- Ticking a pattern or changing the interval keeps the chip in its lane position. The open
  menu does not move while ticking, after the interval change replaces the chip, or after
  `Clear candlestick patterns` removes it. A cleared list keeps its interval.
- A saved screen loaded while the list is open shows that screen's ticks, and the next tick
  carries none of the previous screen's patterns.
- Loading a screen with no chip on the list's interval leaves the list empty. Changing that
  list's interval does not clear the loaded chip on the new interval.
- Clicking a second pattern chip while the list is open shows that chip's interval and ticks.

Verify Hammer - Bullish and Engulfing - Bearish return the union of matching fixtures,
switch to weekly, save/reload the selected patterns and interval, then clear all. Check
the 390px viewport and independent daily/weekly chips. The browser test attaches CDP
Runtime exceptions, console errors and scanner Network response statuses, and captures
the app checklist. The design gallery `scanner-candlestick-patterns.html` supplies dark
and light token states; the app scanner renders them in the chart's theme (see Theme below).

### Pattern calculations and repaired source data

The detector follows Pine's nine-decimal comparison operands while keeping
arithmetic at full precision. Run the candlestick detector and timeframe suites
alongside the UI proof:

```sh
rtk proxy node --experimental-strip-types --test services/scanner/tests/candlestick-patterns.test.mts services/scanner/tests/candlestick-timeframes.test.mts
```

`scanner-v11` pattern reads must reject older `Candle.*` snapshots until refreshed;
other compatible indicator fields remain available. The rows and PostgreSQL
snapshot-persistence suites cover this distinction. For a real comparison, record
the symbol, interval, provider OHLC and candle timestamp with TradingView's named
flag from the same response. Separate actual `/api/scanner` results from running
the detector locally on captured candles.

Yahoo terminal-quote regressions use provider-declared regular-session ends,
including historical sessions after the current session metadata has rolled over.
Test genuine zero-volume bars and outside-session markers separately. The
`@procharting/market-data` `repair-terminal-quotes` command defaults to a dry run;
`--apply` requires a new `--audit-file=PATH`. Its tests cover authoritative calendar
boundaries, exact tuple/ingestion guards, audit persistence, and conditional deletion
in PostgreSQL, including `extra_float_digits=0` with binary `float8send` decoding.
Existing scanner tests separately cover trigger-driven refreshes.
A successful parser replay does not prove existing stored tails were
repaired. After an authorized repair and snapshot refresh, repeat the live scanner
queries and verify complete coverage before treating an absent result as false.

Text search can include unrelated symbols whose pattern snapshots are still
rebuilding. For a targeted negative result, use the supported `SYMBOL full company
name` query and first verify that the unfiltered response contains exactly the
intended stock. Require one candidate, one evaluation, and complete coverage from
the filtered response. Preserve the original incomplete response as unknown.

See [the saved comparison and fix proof](../../../../docs/verification/candlestick-tradingview-fix.md).
Keep any diagnostic removal of a captured marker explicitly separate from live
results; never alter live bars in the verification script to force a match.

## Price range

`scanner-price-range`: `Add filter` → `Performance · Stocks` → `Price range` (a catalog search
for "consolidation" finds it).

- **Run:** `rtk pnpm --dir app/procharts exec playwright test tests/e2e/scanner.spec.ts -g "Price range"`.
  The mocked AAPL row has a 50-week band of 220 over 160 (37.5%), NVIDIA 300 over 160.
- The dialog `Price range filter` opens on Period `1` `Months`, Condition `At most`, no Direction,
  Apply disabled. `50` `Weeks`, `40` sends
  `{ field: 'priceRangePercent', operator: 'lte', value: '40', length: '50W' }`; the chip reads
  `Price range · 50 weeks · ≤40%`, Apple stays and NVIDIA goes.
- The column header `Price range 50 weeks` shows `+37.50%` and its sort sends
  `sort=priceRange|50W`.
- Choosing the row again adds a second chip; a reversed Between shows
  `Enter nonnegative percentages, with the lower bound first.` and keeps Apply disabled.
- Reopening a chip shows its own window; Remove keeps the other chip.
- **Units:** `test:scanner` (`tests/scanner-price-range.test.mts`: formula, both-sides rule,
  validation, identity, sort, editor drafts and chip text), `test:scanner-export` (the
  `priceRange|<window>` export column), `test:mcp-scanner` (capabilities, sort pattern, the band in
  `scan_market` rows), and in `services/scanner` the custom-window enrichment and the
  custom-window chip beside a pending trend-line sweep (`scan.test.mts`).
- **Cold custom windows (New high, New low and Price range alike):**
  - **Pending answer.** A custom-window read that outlasts the scan's 8 s pending budget answers 202
    (`Price high/low data (30D) is being calculated for N candidates. Retrying shortly.`) instead
    of reaching the app's 20 s timeout. The exception is a request with more windows than the
    cache holds (over 100,000, more than four custom periods over the whole universe). It waits for
    its read as before, and over 20 s it still answers 503.
  - **Grid.** It keeps its loading rows and polls until the shared read lands.
  - **Export.** An export with any price high/low chip polls GET until the read lands, then sends
    one POST. The export route waits out any remaining 202 within that POST.
  - **e2e:** `scanner.spec.ts -g "prewarm with GET polls"` (a custom 50-week window and the 52-week
    preset) expects `GET 1`, `GET 2` (both 202), `GET 3`, `POST`. `test:scanner-export`
    (`scanner-export-route.test.mts`) pins the route's wait: one admission, two scans, 200.
  - **Service proof:**
    - `custom-price-extremes`, with the long-read cases at a pool of 2 (production) and 3:
      - pending answer; a poll joining the running read and re-reading only moved windows;
      - a poll during a long read re-reading none of its landed rounds;
      - a narrow scan served at once from landed rounds, reading a late-round window itself one
        batch behind the round in flight, and surviving the long read's failure;
      - a poll waiting on rounds, not windows, and leaving no waiter after its 202;
      - a hold renewed by a later pending answer, and a held window read again once five minutes
        old;
      - an oversized request waiting; one pool connection left free; rounds cached before a
        failure; a failure nobody waits on logged.
      - at a pool of 2: a short read taking the slot ahead of a long read's next round; a read
        nobody wants stopping before its next round, and one still polled going on; a scan whose
        client left holding nothing; a long read's own poll staying wide after other reads take
        over some of its windows; a batch leaving out windows another read landed.
    - `scan.test.mts`: the budget is shared with custom SNR levels.
    - `price-extremes-postgres`: the history probe is a backward index scan under a `Limit`. Where
      no stored candle reaches a window's opening, the read adds one primary-key lookup of the
      listing-inception marker (`market_ingestion_state`) per window and, only where the marker
      could prove a listing after the opening, one forward index entry for the series' first
      stored candle ("the first-candle probe reads one index entry, and not for a deep series").
      That needs a `first_trade_time` that is null or not negative, and either a `first_trade_time`
      later than one day before the opening or a `history_start_time` after the opening. A series
      listed in 1995 is classified incomplete without reading its first candle. Where the first
      candle was read, one forward index probe each reads the first weekly and monthly bars with
      volume before it, gated the same way. Only these local plans pin the shapes; there is no
      production measurement yet.
  - **Live:**
    `GET /api/scanner?assets=stocks&filters=[{"field":"percentOffHigh","operator":"lte","value":"50","length":"37D"}]`,
    with a period nobody has used, answers 200, or 202 and then 200 on a poll. The scanner log has
    no `abandoned` line for it.
  - **Presets.** Precomputed windows (1M, 3M, 6M, 52W, All) do not read candle ranges per scan. A
    row the snapshot left without a 1M, 3M, 6M or 52W window's levels costs the history probe and,
    where no stored candle reaches the opening, the newest-candle probe, the marker lookup and at
    most one first-candle read. `All` has no opening instant, so a row without All-time levels is
    never asked (see All-time levels below).
- **Young listings (New high, New low and Price range alike):**
  - **Rule.** For a custom window, or a 1M, 3M, 6M or 52W preset the snapshot left without levels,
    a series with no stored daily candle at or before the window's opening is left out, never
    "incomplete", only when it is current (its newest stored candle is the row's own bar, or a
    session bar folds over it) and its stored daily history reaches inception by the lake's
    [listing-inception marker](../../../../docs/architecture/market-data-lake.md#listing-inception-marker):
    its first stored candle equals `history_start_time`, or lies within one day (inclusive) either
    side of `first_trade_time`, and no weekly or monthly bar with volume traded before it (a weekly
    bar keyed seven days or more before it, or a monthly bar from an earlier month; see the
    contract).
  - **Notice.** `N of M candidates listed after the 30D window opened, so these conditions cannot
    match them.` (quiet notice box, no `Incomplete results` bar, footer `All results loaded`), and
    a CSV/PDF export or `scan_market` of the screen succeeds.
  - **Incomplete.** Every other series without a candle at the opening shows `Price high/low data
    (…) is unavailable …`, and strict calls answer 503 with that sentence only: a long-listed
    series the lake never deepened, one with no marker, one whose only marker is a stale
    `history_start_time` (no longer the first stored candle), a listing whose weekly or monthly
    bars traded before its daily history starts (HYPAF, SHLFF), a listing from before 1970
    (negative `first_trade_time`, even with a verified history start), and a stale or absent
    series. A row more than 14 days behind the session never gets here
    ([Inactive listings](#inactive-listings)). A marker
    change reaches a cached window after the cache's 30 s TTL, or up to 5 minutes while a pending
    scan holds it for its polls.
  - **Service proof** (`services/scanner` tests):
    - `listing-inception`: the reader contract (a day either side of the first trade, a verified
      start only while it is the first stored candle, never before 1970 or without a marker), and
      older weekly or monthly trades defeating both markers (SGTSF, HYPAF, JXADF, IHRPF, SHLFF,
      Tokyo and Auckland Monday candles, Tokyo's 1 February, Yahoo's year-start week grid) but never
      a bar from the candle's own week or month (AAPL, ^KS11, ^HSI, BTC-USD, a US month's last
      session, a Thursday-keyed grid week), and ^SPX staying before 1970.
    - `custom-price-extremes`: "a listing younger than a custom window is excluded, not
      incomplete", "a current series the lake has not proven to start at its listing stays
      incomplete".
    - `scan` (strict): "a listing younger than the window never refuses a strict export",
      "a long-listed series the lake never deepened refuses a strict export".
    - `price-extremes-postgres`: "only a series the lake proves listed inside the window is young;
      the rest stay incomplete", "a weekly or monthly trade a period before the first daily candle
      keeps the series incomplete" (a placeholder bar with no volume does not).
    - `session-bars-postgres`: "a listing younger than the window is current only while the bar
      folds".
  - **Live.** Needs a scanner service over a database holding one listing younger than the window
    whose `1d` `market_ingestion_state` row carries a marker that proves inception (migration 053);
    without one, the listing reads as incomplete. Read-only production baseline, 2026-11-15 10:20Z:
    1,640 of 24,637 stock 1d series and 0 of 12 index series had a marker. Of 3,135 scanner 1d rows
    with no 52W reading, 217 were marked and 152 of those reach inception. Of the 65 that do not,
    about 45 are long-listed symbols stored only from Nov 2026 (VRTC, LOGQ, MSHE) and about 15 are
    young listings whose Yahoo first-trade date is days to weeks after the first bar Yahoo serves.
  - **Sparse listings.** A series that reaches the window but holds no stored candle inside it, on a
    row built from a session bar that folds over its newest candle (a listing that last traded
    before the window opened), reads the bar as the whole window: the bar's high and low, complete.
    Production had nine on 2026-11-15 (AHCTS, AHSRS, AOTTS, DPFD, IEMIF, ISPFF, ISXAF, NXRA, SSGUF);
    until 2026-11-16 each made every universe-wide strict 30D export refuse. Proof: `session-bars`
    "a window the listing did not trade in is the folded bar alone" (also a gap, history-only,
    stored-session and expired-bar case) and `session-bars-postgres` "a window the listing did not
    trade in is the bar alone". Live: a strict 30D `POST /scan` over a listing whose last trade is
    before the window and whose bar continues it answers 200 with the bar's levels, the same as its
    1M preset; point the bar's `previous_time` at a session the lake lacks and it answers 503.
  - **Not covered.** No measured case backs the contract's after-side tolerance (a first stored
    candle a day after Yahoo's claim). The S/R levels'
    `history_complete` rule (`selectSupportResistanceCandleTails`) does not read the marker: it
    treats stored daily history as complete.
- **All-time levels (`High.All`/`Low.All`):** the snapshot writes them only for a daily series whose
  stored history reaches inception. The daily row's `FROMLISTING` says whether it does: 1 when it
  does, 0 when the lake has not proven it yet, -1 when it never can, because the listing predates
  the lake's first storable candle (a negative `first_trade_time`, before 1970). A weekly or monthly
  bar with volume that traded before the first daily bar keeps it at 0, for good once the walk
  verified the start (169 of 14,510 rows at 1 on 2026-11-17, all with a verified start), so those
  rows stay incomplete for All-time chips and a strict All-time scan refuses while one is a
  candidate. `FROMLISTING` is in `BASE_TECHNICAL_COLUMNS`, so every base row carries it. The scan
  never asks the lake about `All`, so a row without All-time levels is incomplete for an All-time
  chip, and a strict scan refuses, unless the row is at -1.
  - **Pre-1970 listings.** A row at `FROMLISTING` -1 can never gain All-time levels, so it leaves
    the coverage count and is disclosed once, never refused: `N of M candidates listed before 1970,
    earlier than the lake stores, so these conditions cannot match them.` Its M is every
    candidate; the incomplete warning's M leaves these rows out. A strict `New high All` does not
    refuse because of IBM, KO or ^GSPC once their markers carry the negative `first_trade_time`;
    without a marker such a row reads 0 and stays incomplete. Whether pre-1970 listings should
    instead get levels from the lake's history since 1970 is an open question with the owner.
  - **Marker refresh.** Migration 054's trigger `market_ingestion_state_inception_scanner_enqueue`
    queues only the symbol's 1d snapshot refresh when a stock's or index's daily `first_trade_time`
    or `history_start_time` changes, and resets a claim's lease as the candle triggers (021) do.
    Queuing one row means it cannot wait on the scanner's batch delete in a lock cycle. A marker
    write changes no candle, so the candle triggers do not queue it. The snapshot worker queues the
    1w and 1M rows: for a daily unit it reads each symbol's stored `FROMLISTING` before the
    recompute (`selectStoredFromListing`) and, when the new answer differs from the stored one or
    none is stored, queues that symbol's 1w and 1M series that have a `market_ingestion_state` row
    (`enqueueListingDependents`). That also covers a deeper daily history from candle writes, which
    changes no marker. The stored row's VWAP wait marks count too: a walk that verifies a start
    older weekly or monthly trades disprove keeps `FROMLISTING` at 0 and drops only the marks.
  - **Rebuild.** `Price high/low data is still being calculated for N symbols.` counts only rows
    whose extremes are withheld (versions outside `SCANNER_ACCURATE_EXTREME_VERSIONS`), so the
    `scanner-v14` rebuild does not make a strict scan with a preset chip refuse. `scanner-v13` rows
    keep serving their levels, All-time ones possibly from a shallow history, until recomputed.
    This is deliberate: withholding them would make strict All scans refuse for the whole rebuild.
  - **Service proof:** `snapshot-worker` ("a daily history the lake has not proven to start at the
    listing has no All-time levels", with `FROMLISTING` 0, and -1 for a pre-1970 listing; "a daily
    answer that moves re-queues the weekly and monthly rows that follow it"; "weekly or monthly
    trades a period before the first daily bar undo the proof of the listing", "only series a
    marker proves are probed for older weekly or monthly trades", "a weekly row follows the same
    proof, so an older monthly trade leaves its Century open", "a listing before 1970 stays -1
    whatever its weekly or monthly bars, and is never probed", "a daily row whose wait marks move
    re-queues its weekly and monthly rows, though its answer stays"),
    `custom-price-extremes` ("All-time levels a listing older than the lake can never have are
    disclosed, not awaited"), `scan` ("an additive rebuild keeps serving preset extremes to a strict
    scan"), and `SCANNER_INCEPTION_REFRESH_TEST_DATABASE_URL=… npm test`, which runs
    `inception-refresh-postgres.test.mts` on an empty database: a new first trade queues the daily
    snapshot alone, for stocks and indices; a verified history start queues only when the start
    moves; candle bookkeeping, other intervals and other venues queue nothing; a claimed series is
    raised again, as a new candle raises it; the worker's marker and stored-`FROMLISTING` reads and
    its weekly and monthly queueing run against the real tables (the stored answer includes whether
    the row's VWAP waits on lake history); the period-bar probe returns only weekly and monthly bars
    with volume before its bound; a replay keeps the same trigger.
    CI's scanner job runs this suite, and because the scanner's Postgres suites apply real
    migration files, a change under `infra/supabase/migrations/` also starts that job.

## Two-hour timeframe

To reach it, set any chip's timeframe to `2 hours` (`|120`): an indicator, its target, Change % or
Gap %, Supertrend (including All timeframes), MACD Divergence, VWAP, Auto Trend Lines or S/R
Breaks.

A 2h value is a verified US listing's hourly bars regrouped at the 09:30 New York open (09:30,
11:30, 13:30, 15:30). Snapshot conditions read it from the derived `2h` row. S/R Breaks, and trend
lines past the snapshot cap, regroup hourly lake bars per scan in `refine.ts`. Non-US listings
and indices have none.

- **Units:** `services/scanner` `npm test`.
  - `snapshot-worker.test.mts`: the `2h` row equals the metrics of independently grouped
    two-hour bars, with the source's stamps; non-US, off-grid and index series get no row; a 2h
    trend-line set widens the hourly read.
  - `rows.test.mts`: `RSI|120` reads `2h`, never `1h`.
  - `scan.test.mts`: index and pending notices, strict refusals.
  - `refine.test.mts`: 2h S/R Breaks from hourly bars.
  - `trendline-settings.test.mts`: a 2h sweep queues `1h`.
- **Postgres:** `SCANNER_TWO_HOUR_TEST_DATABASE_URL=… npm test` runs
  `two-hour-rows-postgres.test.mts`. It checks:
  - migrations 051/052 and their replay;
  - the queue still refusing `2h`;
  - the pending predicate's missing and stale cases, and orphan `2h` rows queued for removal
    but not counted;
  - the 2h trend-line sweep queueing `1h`.

  `infra/supabase/tests/market_candles_replay.test.sql` includes 051.
- **Live, read-only:** on production, `GET /api/scanner?assets=stocks&limit=20` with
  `filters=[{"field":"rsi","operator":"gt","value":"0","length":"14","timeframe":"120"}]` and the
  same with `"60"`.
  - Before this change, `RSI|120` equalled `RSI|60` on every row (2026-11-13: AAPL 59.18 on both;
    independently grouped 2h bars give about 59.90).
  - After the deploy, they differ wherever a `2h` row exists.
  - The total matches the 1h total (about 215 stocks hold an hourly series), less any non-US
    listing.
- **Notices:** `assets=indices` with a 2h chip warns `Session-aligned 2-hour values are
  unavailable for indices. Choose stocks or another timeframe.` Right after a deploy, while
  leader activation fills the rows, a scan that reads the `2h` rows warns `2-hour values are still
  being calculated for N symbols…`. Strict exports and MCP `scan_market` refuse both. A 2h
  S/R Breaks chip never shows the pending notice.
- **Not covered:** the chart has no 2h timeframe, so no in-app value can be compared. A stock with
  no hourly series has no 2h value, the same as on 1h, and nothing says so.

## Sector checklist

Run `rtk pnpm --dir app/procharts exec playwright test tests/e2e/scanner-sector.spec.ts --trace on`.
The suite uses the same account, preset and response fixtures as the candlestick suite. It
has four mocked quote rows: three in title-case sectors and one ETF with no sector. The
real field-filter evaluator answers each request.

What it covers:

- A sector name finds `Sector` in the `Filters` catalog search.
- The dialog `Sector filter` has `Search sectors`, 21 named checkboxes in TradingView's order,
  and a fixed `Select all` button.
- Each tick sends `{ field: 'sector', operator: 'is', value: '', values: [...] }` in list order
  and keeps the menu open.
- The rows returned are the union of the ticked sectors.
- The chip reads `Sector is Finance` for one sector and `Sector · 2 sectors` for two, with
  the names in the chip's `title`.
- A saved preset reloads with its ticks.
- `Select all` gives `Sector · 21 sectors` and still hides the row without a sector.
- `Clear all`, or unticking the last box, removes the chip.
- An old single-value chip, seeded as a local preset, opens with its sector ticked and is
  replaced in place.
- A free-text `is not` chip opens in the manual Condition/Value editor instead of an empty
  checklist.
- Ticking keeps the chip in its lane position, and the open menu does not move while ticking
  or after the last tick removes the chip.
- A saved screen loaded while the list is open shows that screen's ticks.
- The checklist fits a 390px viewport.

The mock skips the validator, so validation is proven elsewhere:

- `node --experimental-strip-types --test app/procharts/tests/scanner-sector.test.mts`
  covers the accepted and refused shapes, case-insensitive matching, and URL and preset
  round trips.
- `services/scanner/tests/scan.test.mts` and `server.test.mts` cover the service: the union
  and the 400 for a malformed list.

The design gallery `scanner-sector-checklist.html` supplies the dark and light states.
MCP sends the same list; see [MCP](#mcp).

## Country and Listing type checklists

Run `rtk pnpm --dir app/procharts exec playwright test tests/e2e/scanner-listing-type.spec.ts --trace on`.
The suite uses the Sector suite's account, preset and response fixtures. It has six mocked rows:
a dual-listed Israeli share, an Israeli share listed in the US only, an Israeli and a Taiwanese
depositary receipt, a US company and an ETF with neither a country nor a listing type.

What it covers:

- A country name finds `Country` in the `Filters` catalog search; `adr` finds `Listing type`.
- The dialog `Country filter` has `Search countries` and one checkbox per name in
  `SCANNER_COUNTRIES`, in order. The dialog `Listing type filter` has `Depositary receipt`,
  `Dual-listed` and `US listing only`.
- Each tick sends `{ field, operator: 'is', value: '', values: [...] }` in list order.
- `Country is Israel` plus `Listing type is Dual-listed` leaves the one dual-listed Israeli share;
  ticking `Depositary receipt` as well adds the Israeli receipt and the chip reads
  `Listing type · 2 types` with the names in its `title`.
- An applied chip adds its `Country` or `Listing type` column to the Custom view, and removing
  the chip removes the column. The Overview view always shows both.
- `Select all` then unticking `United States` sends every other country in one chip.
- All three listing types ticked still hide the ETF.
- A saved free-text `is not United States` chip keeps screening and opens in the manual
  Condition/Value editor; a saved `is Israel` opens with Israel ticked.

Proven elsewhere:

- `node --experimental-strip-types --test app/procharts/tests/scanner-listing-type.test.mts`
  covers matching, the combined filters, every country at once, and URL and preset round trips.
- `services/scanner/tests/home-listings.test.mts` covers the dual-listing rule (home-country or
  primary listing, never a mirror venue); `symbol-directory-worker.test.mts` and
  `symbol-directory-postgres.test.mts` cover the fetch, the failed-fetch path and the stored
  columns; `rows.test.mts` and `base-rows-identity-postgres.test.mts` cover the row's listing type
  on both read paths.
- `tests/mcp-scanner.test.mts`: the MCP tools neither describe nor accept `listingType`.

Real page: with a local scanner service whose directory worker has run against TradingView,
`Country is Israel` plus `Listing type is Dual-listed` returned 49 rows on 2026-12-17 (TEVA, ESLT,
TSEM, NVMI, CAMT, ICL and the OTC ordinaries such as BLMIF), and neither CHKP nor NICE. Production
shows a listing type only after the first directory refresh on the deployed build.

## Strategies

`scanner-strategies`: a strategy is a Community script (chart → Indicators → Community) that draws
a `triangle_up` (buy) or `triangle_down` (sell) `plotshape` marker. Plot-only scripts are not listed.

- **Run:** `rtk pnpm --dir app/procharts exec playwright test tests/e2e/scanner-proscript-signals.spec.ts --trace on`.
  The suite mocks `/api/indicators` with two strategies and one plot-only study and returns empty
  scan rows for picker/request/repair cases. Freshness cases pass fixture marker timestamps through
  the real shared evaluator with a fixed scan clock. The Boris fixture is the published source
  with fingerprint `f18a3415af9b`; these browser tests do not calculate live strategy markers.
- **Add filter:** the `Strategies · Stocks` group lists `Boris Roitbreg 50/150` and
  `Community momentum`, not `EMA ribbon`. A title search and the word `strategy` reach the rows.
  A row opens the dialog `Strategy signal filter` with `Community strategy` set to that row.
- **Strategies control:** click `Strategies` (`aria-expanded="true"`), require the dialog
  `Strategies` with the one group, search `roit`, pick the strategy, `Back to strategies` returns to
  the list, then Sell, 1 week, 45 days, Apply. Require the chip
  `Boris Roitbreg 50/150 1W · Sell signal · last 45 days`, the `/api/scanner` `filters` payload with
  the id, the 12-character source hash and `withinDays: "45"`, and the check on the applied row.
- **States:** a 503 from `/api/indicators` shows `Community strategies are unavailable. Reload the
page to try again.`; a search with no match shows `No strategies match your search.`
- **Saved screens:** a chip whose study was deleted, or rewritten to plot only, is dropped and the
  other filters stay; an edited study's chip gets the new hash.
- **Signal freshness:** daily and weekly cases keep a recent AAPL event, exclude TWTR's 2022 buy
  and SIVB's 2023 sell, and show a 40-day MSFT event only after changing the window to 45 days.
  Save and reopen the screen after advancing the fixture clock 31 days: unchanged marker values
  expire against the new scan time. Capture CDP diagnostics and the actual request/result sets.
- **Service:** `services/scanner/tests/proscript-signals.test.mts` covers the marker contract,
  published Boris buy/sell events, ATR history sensitivity, and parity with one indicator run
  on the same 1,500-bar window. No second shifted run may suppress an emitted marker.
  `app/procharts/tests/scanner-proscript-signals.test.mts`, `services/scanner/tests/scan.test.mts`,
  and `services/scanner/tests/proscript-signals-postgres.test.mts` cover readiness migration:
  legacy `PSOK@` values cannot answer a scan; `PSOK2@` becomes ready after recomputation.
  The core and service tests also cover inclusive elapsed-day boundaries, invalid/future markers,
  weekends, and signal expiration while snapshot caches remain unchanged.
- **Live comparison:** fetch the published source and daily/weekly candles ending at the
  scanner row's `asOf`; compare its latest `triangle_up` / `triangle_down` timestamps with the
  row's `PSSB@` / `PSSS@` values. Use the same 1,500-bar cap. Check coverage separately: matching
  a few symbols does not establish universe-wide correctness. A buy means an event within the
  requested elapsed-day window, not a currently true setup or an open position. The window ends
  at the current scan timestamp on both daily and weekly filters. Verify historical TWTR/SIVB
  events are absent, recent events remain, and readiness coverage completes after deployment.
- **Theme and width:** check the control and panel in dark and light and at 390px; the gallery
  reference is `design/gallery/components/scanner-filter-builder.html#strategies`.

## Per-share, cash-flow and volume-change filters

`scanner-fundamental-fields`: Free float %, Change from open, Volume change / Volume change %,
Earnings yield %, Book value / Revenue / Free cash flow per share, and the five cash-flow lines.

- **Run:** `rtk pnpm --dir app/procharts exec playwright test tests/e2e/scanner-per-share-cash-flow.spec.ts --trace on`.
  Four mocked rows carry TradingView's own values (AAPL, NVDA, JPM, Ford) and go through the real
  field-filter evaluator. It checks the dialog names and the `Cash flow · Stocks 5` and
  `Per share · Stocks 3` groups, the Earnings yield chip (`Trailing 12 months`, six bands),
  a negative yield for Ford, `Free cash flow` < `130B` in compact USD, which Ford (no data) must not match,
  Volume change % on the Change % bands, and a negative Change from open.
- **Service:** `services/scanner/tests/tradingview.test.mts` (column mapping) and
  `rows.test.mts` (close − open, volume against `previous_volume`, no percentage on a zero
  previous volume). The fundamentals storage regression builds its fixture from
  `FUNDAMENTAL_COLUMNS`, so it runs at production row width.
- **Live parity:** run the local scanner service (see [data-quality operations](data-quality.md)
  and `services/scanner/scripts/local-env.sh`), let one fundamentals refresh land at
  `tradingview-fundamentals-v3` or later (v4 since 2026-10-01), then compare `POST /scan` rows and filter result sets with
  `america/scan` for the same symbols. For the derived fields, compare against TradingView's
  `change_from_open_abs[1]` / `volume_change[1]` when the lake's last bar is the previous session.
  Yahoo volumes differ slightly from TradingView's, so volume change % can differ in the second
  decimal.

## Extended hours

`scanner-extended-hours`: `Add filter` → `Extended hours · Stocks 17`, and the `Extended hours`
table tab. Thirteen price filters joined the four shipped ones on 2026-10-01: Pre-market price,
open, high, low, change, change from open, change from open % and gap %, and Post-market price,
open, high, low and change.

- **Run:** `rtk pnpm --dir app/procharts exec playwright test tests/e2e/scanner-extended-hours.spec.ts --trace on`.
  - **Fixture.** Mocked rows carry real `america/scan` pre-market values from 2026-10-01 14:22Z
    (AAPL, NVDA, MSFT, Ford, PLTR). JPM has no extended-hours data. NVDA has illustrative
    post-market values, because the live post-market columns were null at capture. Rows go
    through the real field-filter evaluator.
  - **Catalog.** The group heading and all 13 TradingView names (exact match), the `USD` / `%`
    units, and no compact hint.
  - **Presets.** Pre-market gap % and Pre-market change % open on the twelve Change % bands.
  - **Missing is not zero.** These cases fail if a missing value reads as 0:
    - the Pre-market gap % `0% to 5%` band includes 0, yet keeps only NVDA and PLTR, so JPM drops;
    - Post-market price less than 1000 keeps only NVDA.

    Gap % less than 0 (AAPL, MSFT, Ford) cannot tell a missing value from 0.
  - **Table.** The Extended hours tab has exactly TradingView's 13 headers in order (Symbol,
    Pre-mkt price, Pre-mkt chg %, Pre-mkt gap %, Pre-mkt vol, Price, Chg %, Gap %, Vol, Vol chg %,
    Post-mkt price, Post-mkt chg %, Post-mkt vol), with "—" where a stock has no value.
- **Unit:** `test:scanner` checks that all 13 fields get the numeric operators (no compile-time
  check covers `SCANNER_NUMERIC_FILTER_FIELDS`) and that a missing gap is not read as 0.
  `test:scanner-export` checks that the view exports all 14 columns, Name included, in the table's
  formats and under the PDF cap.
- **Service:** `tradingview.test.mts` maps real AAPL values. `rows.test.mts` pushes every
  `premarket_*` / `postmarket_*` column through the normalizer and `loadScannerBaseRows`, so a prop
  missing from either hand-kept list fails.
- **Live parity:** start the local scanner as in the section above and wait for a run at
  `tradingview-fundamentals-v5` in `scanner_fundamentals_runs`. Then compare `POST /scan` with
  `america/scan` fetched at the same moment. Pre-market values are frozen from the open, so the
  comparison is exact during the session. On 2026-10-01: 424 of 424 values equal, and every filter
  and sort result set equal. Post-market columns are null for every stock during the regular
  session (on TradingView too), so check post-market only between 16:00 and 20:00 ET.

## VWAP

`scanner-vwap`: `Add filter` → `Volume-Weighted Average Price (VWAP)`. The filter screens the VWAP,
its Upper Band or its Lower Band on (H + L + C)/3 with the chart study's anchor and band settings.
Snapshot keys: bare `VWAP` (Session), `VWAP.sd`, `VWAP@<W|M|Q|Y|10Y|100Y|E>`, `VWAP.sd@<…>`,
plus the `VWAPOK` readiness marker (`scanner-v12`) and the wait marks `VWAPWAIT` (Session) and
`VWAPWAIT@<…>` (`scanner-v14`): 1 where a bar's value waits on lake history, in `values` for the
latest bar and in `previous_values` for the bar before it (see the completeness rule under
Service tests).

- **Run:** `rtk pnpm --dir app/procharts exec playwright test tests/e2e/scanner.spec.ts -g "VWAP" --trace on`.
  Two cases. The AAPL mock row carries `VWAP: 205`, `VWAP@Y: 190` and `VWAP.sd@Y: 5`, and the real
  field-filter evaluator answers the request, so the Year upper band at ×2 is 200, under AAPL's
  210 close, and NVIDIA drops out. It proves UI wiring, the request payload and persistence, not
  snapshot values.
- **Drive:** the dialog `Volume-Weighted Average Price (VWAP) filter` opens on eight presets in
  this order: `Price above VWAP`, `Price below VWAP`, `Price crosses up VWAP`,
  `Price crosses down VWAP`, `Price above Upper Band`, `Price below Lower Band`,
  `Price crosses up Upper Band`, `Price crosses down Lower Band`. The line
  `Session anchor · bands at 1 standard deviation` states what a tap applies, and only the
  `Timeframe` select (`1D`) shows. `Manual setup` adds `Plot`, `Condition` and `Target`. Choose
  Plot `upper`, Condition `lt`, Target `price`, open the `VWAP settings` summary (badge
  `Defaults`), require the note `Source (H + L + C)/3` and disabled `dividends`/`splits` options
  in `Anchor Period`, choose `year` (badge `Custom`), and set `Bands Multiplier` to 2. Apply.
- **Require:**
  - The `/api/scanner` `filters` payload
    `{field: 'vwap', operator: 'lt', value: '', line: 'upper', timeframe: '1D', target: 'price', vwapOptions: {anchor: 'year', bandsMode: 'stdev', bandMultiplier: 2}}`.
  - The chip `VWAP Year upper ×2 1D below price`, and AAPL without NVIDIA in the results.
  - After Save, reload and reselect, the chip reopens on `Price above Upper Band` with
    `Year anchor · bands at 2 standard deviations`; Manual setup shows Plot `upper`, Anchor
    Period `year` and multiplier `2`; `Reset defaults` returns to `session` and `Defaults`.
- **States:**
  - Multiplier `-1` shows the alert `Bands Multiplier: enter 0 or more.` and disables Apply;
    `0.3` is valid (0.5 is only the stepper's increment).
  - The plot line under the condition reads, for example,
    `Upper Band is VWAP plus 2 standard deviations, anchored at the first bar of each year.`
  - Earnings is offered only while `Stocks` is a selected asset group.
  - A chip saved before the settings existed (`{field: 'vwap', operator: 'lt', value: '', target: 'price', timeframe: '1D'}`)
    is sent unchanged, with no `vwapOptions`, reads `VWAP Session 1D below price` and reopens on
    `Price above VWAP`.
  - A new filter opens on the chart's VWAP settings (`lib/chart-vwap-settings.ts`, this
    browser's layout cache); with no VWAP on the chart it opens on the defaults.
  - Service warnings shown above the results: `Anchored VWAP values are being calculated for N of M candidates…`
    while the v12 rebuild runs (strict exports refuse), and one
    `VWAP <Anchor> <tf> has no value for N of M candidates: …` per chip for computed rows with no
    value and no wait mark (for example a zero-volume period, a weekly or monthly read cut by its
    limit, intraday retention, or no known earnings date); Earnings on indices has its own
    sentence.
  - A computed row (`VWAPOK` 1) whose chip value is missing while its wait mark is set waits on the
    lake, on every timeframe; for a cross, so does a row whose previous-bar value is missing while
    the previous-bar mark is set. It is incomplete, not "cannot match", and the scan warns
    `Anchored VWAP values need daily history the lake does not hold yet for N of M candidates.
    Results are incomplete.` Strict exports and MCP `scan_market` refuse.
- **Service tests:**
  - `rtk proxy node --experimental-strip-types --test services/scanner/tests/vwap-snapshot.test.mts services/scanner/tests/snapshot-worker.test.mts services/scanner/tests/scan.test.mts services/scanner/tests/snapshot-keys.test.mts`:
    key writing, honest absence on every tail length, the Earnings report bar on daily, weekly
    and monthly bars, the completeness rule and wait marks below, readiness warnings and the pinned
    key set (with `FROMLISTING`). `vwap-snapshot.test.mts` also checks the chart engine and the
    writer restart Earnings on the same weekly and monthly bar.
  - The completeness rule: a tail counts as the whole history, so its first bar opens every VWAP
    period (`isCompleteVwapHistory`), only when it is everything stored and the daily series reaches
    inception (which older weekly or monthly trades disprove). Everything stored is
    `isWholeStoredVwapHistory`: always on 1d; on 1w/1M a tail shorter than its read limit whose
    first bar falls in the first daily bar's week or month (a series that starts before the daily
    one, as ^GSPC's 1w does on the local lake, does not count); never on intraday, which the
    provider's retention cuts. Where the tail is everything stored and only the inception proof is
    missing (`markHistoryWaits`), the snapshot marks the latest bar, and the bar before it, wherever
    that bar's period opens at or before the first bar. Earnings marks only the latest bar, and only
    when its release is on or before the first bar. Intraday rows and a weekly or monthly read cut
    by its limit get no marks. Cases: in `vwap-snapshot.test.mts`, "a tail the lake can still extend
    marks the bars whose period its first bar cuts"; in `snapshot-worker.test.mts`, "a daily history
    the lake has not proven to start at the listing has no All-time levels", "a weekly tail is the
    whole history only while the daily one reaches the listing"; in `scan.test.mts`, "a computed row
    whose anchor waits on lake history is incomplete, not unmatched", "a cross waits on lake history
    when the bar before has no value".
  - Migration 054 re-queues a series' 1d snapshot when its marker changes, and the snapshot worker
    re-queues its 1w and 1M snapshots when the daily `FROMLISTING` answer moves (in
    `snapshot-worker.test.mts`: "a daily answer that moves re-queues the weekly and monthly rows
    that follow it"); their Postgres test is under All-time levels in [Price range](#price-range).
  - `rtk pnpm --dir app/procharts run test:scanner-vwap` (query validation, identity, band
    evaluation) and `rtk pnpm --dir app/procharts run test:scanner-vwap-mcp` (`scan_market`
    passes `vwapOptions` and rejects bad ones).
  - `services/data-quality` `scanner-audit` tests count `VWAPOK` as a readiness marker.
- **Live parity:** run the local scanner service (see [data-quality operations](data-quality.md)),
  let the snapshot worker rebuild rows to `scanner-v14` or later, then compare `POST /scan` result
  sets with values recomputed from the lake's candles. A daily row from before `scanner-v14` may
  hold Decade, Century or Year values accumulated from a shallow series' first stored bar, which are
  wrong. Decade and Century depend on how far the lake's daily history reaches and on the marker: on
  a daily row, a calendar period that opens at or before the first stored bar has a value only when
  the history reaches inception (`FROMLISTING` 1). At 0 or -1 that bar carries its `VWAPWAIT@<…>`
  mark and a chip on it waits on the lake. A -1 row is marked too: a deeper history, back to 1970 at
  most, can still reach a Decade or Century opening. It is not marked once the walk verified that
  Yahoo's daily endpoint has nothing before its first stored bar (`history_start_time`), because no
  daily history will arrive: a pre-1970 listing, or one whose weekly or monthly bars trade earlier
  (snapshot-worker: "weekly or monthly trades a period before the first daily bar undo the proof of
  the listing"). The local lake starts most daily series in 2021.
- **Theme and width:** check the dialog in dark and light and at 390px; the gallery reference is
  `design/gallery/components/scanner-vwap-editor.html`.

## Bollinger Bands

`scanner-bollinger`: `Add filter` → `Bollinger Bands`. The dialog `Bollinger Bands filter` follows
TradingView's popup (spec `scanner-bollinger-editor`, gallery
`design/gallery/components/scanner-bollinger-editor.html`).

- **Run:** `rtk pnpm --dir app/procharts exec playwright test tests/e2e/scanner.spec.ts -g "Bollinger Bands comparison" --trace on`.
- **Drive:** the one-tap list shows ten presets; `Upper crosses down Price` reads
  `Overbought re-entry` and `Lower crosses up Price` reads `Oversold re-entry`. The group
  `Indicator parameters` under the title holds exactly two comboboxes, `Length` and `Timeframe`,
  shown as words with a caret ("20 ⌄ 1 day ⌄"). There is no `Plot` combobox in the list.
  `Manual setup` opens on `Plot` `basis`, `Condition` `gte`, `Target` `value` and an empty `Value`
  with placeholder `Enter value`, stacked without visible captions (the captions are the controls'
  accessible names). An Above % condition puts the target row before `From percent` / `To percent`.
  A saved chip reopens on its own plot.
- **Theme:** check dark and light; the header is 63px with the title at y15 and the parameters at
  y36, the rows 34px on a 44px pitch.

## Performance

`scanner-performance`: the Performance table view (`1W`, `1M`, `3M`, `6M`, `YTD`, `1Y`) and the
six `performance*` filters read `Perf.*` from the daily snapshot row. Since `scanner-v13` they match
TradingView: last close against the open of the last bar dated on or before the last bar's New
York date minus 7/30/90/180/365 days; YTD against the open of the year's first bar.

- **Service tests:** `rtk proxy node --experimental-strip-types --test services/scanner/tests/metrics.test.mts`
  pins CRWV's six TradingView values from real lake bars and the winter/summer 13:30Z/14:30Z
  stamp case.
- **Live parity:** backfill daily bars for a symbol list with `services/market-data/src/backfill.ts`,
  run the local scanner service (see `services/scanner/scripts/local-env.sh`), wait for the daily
  rows to carry the current version, then compare `POST /scan` `performance*` fields with the
  same `Perf.*` columns from `america/scan`. Expect about 0.01 points: the lake rounds
  split-adjusted prices to two decimals (XLE's 2025-09-25 open is 45.17 against 45.165).
  A listing younger than the window has no value here; TradingView shows since-inception.
- **UI:** sign in with the fixture session, open `/scanner`, choose the `Performance` tab, search
  `CRWV`, and read the row (2026-09-25 close: `+9.72%`, `+0.81%`, `-7.97%`, `+11.71%`, `+18.48%`,
  `-32.66%`).

## Depositary receipts

Fundamentals cover `type` `stock` and `dr` since `tradingview-fundamentals-v5` (2026-12-10). Check:
the five indexes SP:SPX, NASDAQ:NDX, DJ:DJI, NASDAQ:IXIC, TVC:RUT with market cap of 2.5B or more
include ASML, ARM and PDD, with a market cap and a sector, and the count equals TradingView's Stock
Screener for the same screen (1,244 on 2026-12-10). Anonymous `GET /api/scanner?assets=stocks&query=ASML`
shows `marketCap` and `sector` once the fundamentals refresh has run on the deployed build.
Unit: `tradingview.test.mts` (request body, receipt row, duplicate ticker).

## Session bars

`scanner-session-bars`: a daily stock row whose lake series holds the previous session but not
today's is built on TradingView's delayed bar for today (`scanner_session_bars`,
`docs/architecture/scanner-engine.md#session-bars`). Price, change and every indicator then come
from that bar; a stored row for the session always wins. Between rebuilds every `stocks` scan lays
the folding bar over the row's quote columns (price, volume, Chg %, Rel vol, Chg % 1W / 1M,
`Perf.*`) before filtering and sorting.

- **Overlay tests:** `services/scanner/tests/session-bar-overlay.test.mts` (both cases, the
  unchanged row, no mutation), the scan case in `scan.test.mts` (a filter, a sort and a strict scan
  read the overlaid price; `SCANNER_SESSION_BAR_OVERLAY_ENABLED=0` answers from the held rows), the
  refresh cases there (past the 15 s hold a scan answers from the held bars during a slow refresh
  and sees the new bars once it lands; past 60 s it waits; a failed refresh keeps the held bars and
  logs once), and `session-bars-postgres.test.mts` (`selectFoldingSessionBars` returns what `sessionBarFoldsOver`
  folds). Live: compare `GET /api/scanner` price and volume for a few symbols with TradingView's
  delayed scan; they should agree to within the last minute's movement. Repeated identical calls a
  few seconds apart should not alternate between a fast answer and one about 0.8 s slower.

- **Service tests:** `rtk proxy node --experimental-strip-types --test services/scanner/tests/session-bars.test.mts services/scanner/tests/snapshot-worker.test.mts`
  (predicate, normalizer, worker cycle, tail and custom-window folds, All-time high). With
  `SCANNER_SESSION_BARS_TEST_DATABASE_URL` on an empty database,
  `services/scanner/tests/session-bars-postgres.test.mts` runs migration 047 and proves the
  pacer's candidates: a lake row for the session, a row already built from the bar, an expired
  bar, a series missing the previous session and a queued series are all left out.
  `services/data-quality` `scanner-audit` tests prove a folded row is not re-queued.
- **Live:** backfill a few symbols with `services/market-data/src/backfill.ts --to=<the day of the
  newest TradingView bar>` so the lake ends one session before it, run the local scanner
  (`services/scanner/scripts/local-env.sh`) on a New York weekday between 09:30 and 16:30 (the
  worker asks TradingView only then; at other times seed `scanner_session_bars` once from
  `fetchSessionBars` and `upsertSessionBars` in a throwaway script), and after one 60 s cycle compare
  `scanner_metrics.as_of`/`close` and `values->>'change'` with `america/scan`'s `time`, `close` and
  `change`; they match exactly. A series that ends earlier keeps its stored tail. Then backfill the
  missing session: the row moves to the lake's candle and the queue stays empty on later cycles.
- **UI:** `/scanner` shows the same rows; the mocked browser suites do not exercise this path.

## Inactive listings

`scanner-inactive-listings`: every scan answers from the snapshot without the rows whose `as_of` is
more than 14 days before the session most rows share, unless 100 rows share that `as_of` (a
stalled refresh) (`docs/architecture/scanner-engine.md#inactive-listings`). Such a row is left out
of the rows, `total` and `coverage.universe`, gets no custom-window read and never makes a strict
call refuse. A listing that trades again returns with its next snapshot.

- **Service tests:** `rtk proxy node --experimental-strip-types --test services/scanner/tests/scan.test.mts`
  (the cutoff and its boundary, the session against rows running ahead, the clock clamp, a held row
  aging out through a delta patch, a strict custom-window scan that no longer reads the row, a
  catch-up after a stall, the rebuilding notice).
- **Local service on production rows:** start Postgres 15 with its data on tmpfs, apply
  `infra/supabase/migrations/*.sql` (only `002_user_profiles` fails without Supabase auth), and
  copy production's `scanner_metrics` (`interval = '1d'`, stocks and indices),
  `scanner_fundamentals`, `symbol_directory` and the newest `scanner_fundamentals_runs` with
  read-only `copy ... to stdout`. Run main and the branch side by side with every
  `SCANNER_*_WORKER_ENABLED=0` and `POST /scan` the same bodies to both; ask twice after a change to
  the copy, since the first answer may come from rows held up to 60 s. On 2026-11-17:
  - The unfiltered stocks scan went from 24,547 to 23,790 rows (757 rows more than 14 days behind,
    oldest 2021-02-26, to none, oldest 2026-11-02).
  - Price range 1M at most 10% went from 10,135 to 9,780 matches, and ALXN, CERN, ABMD, FLIR, CTXS,
    PXD, EA, WBS and APGE left. AAPL, SPY, TSLA, XOM, BRK-B and the Friday-dated ITGR, MSGS and NWE
    stayed.
  - Stall check: with the S-Z rows of the session moved 21 days back (3,743 rows), the branch still
    returned 23,790 rows with SPY, TSLA and XOM; without the 100-row rule it returned 19,920.
  - Strict scans need the lake's candles, which this copy lacks.
- **Live:** `GET /api/scanner?assets=stocks&limit=20&filters=[{"field":"priceRangePercent","operator":"lte","value":"10","length":"1M"}]`
  (no sign-in), paged with `offset`, lists none of those nine, and `query=ALXN` returns no row.

## Theme

`scanner-theme`: `/scanner` opens in the theme the chart at `/` opens in, read from the
`procharting.chartPresentation:v1` cache the chart writes when its layout is saved.
A theme toggled on the chart but not saved is not persisted, so neither page reopens in it.

- **Run:** `rtk pnpm --dir app/procharts exec playwright test tests/e2e/scanner.spec.ts -g "chart theme" --trace on`.
  It seeds a dark presentation, requires `main[data-theme="dark"]` on `rgb(31, 22, 51)` with a lime
  Save button, scrolls the document to prove the topbar stays sticky, then writes a light
  presentation from a second tab and requires the open page to repaint white.
- **User flow:** on `/`, open Settings → Canvas → Dark, Save the layout, choose `Screeners`, and
  require the dark scanner. Check the signed-out gate (`Sign in to use the Screener`) in the same
  theme and `/backtester` still light.
- The light theme keeps `main` at `rgb(255, 255, 255)`, which the older light-theme cases assert.

## MCP

`scanner-mcp`: connect through `/api/mcp` or the local stdio bundle, call
`get_scanner_capabilities`, then submit `scan_market`. This is a protocol boundary;
the scanner browser fixtures and rendered guide do not prove MCP behavior.

- **Run:** `rtk pnpm --dir app/procharts run test:mcp-scanner` for capability metadata,
  strict argument validation and handler response wiring; retain `test:scanner-vwap-mcp`
  for the existing VWAP contract. Build and smoke both transports for registration.
- **Discovery:** confirm the tool is listed on both transports. Request the complete catalog
  and a `fields: ['vwap']` subset; check actual field IDs, operator/timeframe choices,
  configurable settings and dynamic sort definitions. Reject unknown field IDs.
- **Query parity:** send index restrictions and filters that exercise `minStrength`,
  `trendlineOptions`, `volumeZoneOptions`, `vwapOptions`, `targetTimeframe`, a sector
  `values` list, and published indicator identity/signal-window metadata. The executor must
  receive those settings intact. The sector field's capabilities list the names under
  `sectors`, never `values`, and a `values` entry outside `sectors` is rejected.
  An invalid or inactive filter must return an error instead of widening the scan; the messages
  are the HTTP scanner's (`scannerFieldFilterError`).
  Require the 20-filter/100-row limits and index-membership union's effective stocks universe.
- **Results:** require normalized `appliedQuery`, `nextOffset` on a non-final page, and
  `localSeries` when the executor supplies it. Preserve warnings. Exercise dynamic filter
  sorting and the existing compact row shape.
- **Coverage:** retain the strict executor's incomplete-calculation failure. A mocked scan
  response proves argument/response wiring only; historical patterns, long custom lookbacks,
  anchored VWAP availability and live provider coverage require their existing service proofs.
- **Documentation:** follow [the documentation map](documentation.md) for the catalog-first
  workflow, Year VWAP JSON example and desktop/mobile rendering. Keep its Console and Network
  evidence separate from protocol test results.

## Gotchas

- The scanner route requires an account; fixture session seeding is not login verification.
- Intercepted scanner results do not prove database coverage, scan workers, provider data,
  or a live export service. Those need separate service tests or an isolated test environment.
- A saved local preset is not proof of cross-device account synchronization.


## Row chart ids for dot-form keys

A stock or index row opens `/?symbol=` with its lake key as stored: `STOCK:BRK.B`, `STOCK:AAC.U`,
`STOCK:F5SIE.DE`. `BRK-B` is a separate lake key with its own row and id.

- **Run:** `rtk proxy node --experimental-strip-types --test services/scanner/tests/rows.test.mts`
  ("each row reaches the chart by its own lake key, dots included").
- `tests/e2e/scanner.spec.ts` intercepts the scanner route with its own rows, so it never runs the
  service's id builder. For the destination, deep-link `/?symbol=STOCK:AAC.U` and require the
  `Symbol search` button to read `AAC.U` and `.wb-details-price` to show a quote (see the
  watchlists map, "Dot-form class shares and units").

## Continuous readiness and long lookbacks

The scanner maintains all eleven canonical lake intervals by default. Default trend lines and S/R Vol readiness are precomputed; 15,000-bar custom trend-line settings use registered snapshots instead of the capped request path. Pending initial sweeps remain visible, and an evaluated no-line/no-zone result is complete.

Run the existing Auto Trend Line and S/R Vol browser cases, including custom settings and saved presets. These use mocked scan responses: the service regression in `services/scanner/tests/scan.test.mts` separately proves a 240-candidate, 15,000-bar scan remains complete with a 200-candidate refinement budget. Follow [data-quality operations](data-quality.md) for real database repairs, queue lease protection, source-revision checks, issue recovery and DevTools proof.


## Background-work saturation

The fundamentals storage regression uses `SCANNER_FUNDAMENTALS_TEST_DATABASE_URL`
pointing at an empty disposable database. It applies the real install and upgrade
migrations, checks replay, and exercises full-table refreshes while preserving
per-symbol freshness, including provider omissions. It runs `refreshFundamentals` against
the real table: a page short of the provider's `totalCount` keeps an omitted symbol and marks
its `unconfirmed_since`, and a complete one deletes it even when nothing changed. It also checks
that an identical refresh leaves every row's `(ctid, xmin, xmax)` untouched, and that a replay of
migration 042 waits for no lock a running scan holds. The symbol primary key is the only
fundamentals index; fillfactor 50 reserves room for one replacement generation.
`tests/base-rows-identity-postgres.test.mts` (`SCANNER_IDENTITY_TEST_DATABASE_URL`) checks which
writes move the base-row cache identity, with the real queue trigger.
Since 2026-10-02 the refresh writes only changed rows, so an old `fetched_at` is normal and is no
longer a prune check. After a deploy, check the run history and the omission mark instead:
`select id, status, rows_fetched, rows_written from public.scanner_fundamentals_runs order by id
desc limit 10` (about 11.4k fetched; written is what changed) and
`select count(*) from public.scanner_fundamentals where unconfirmed_since is not null`, which should
be 0 after a complete refresh. A non-zero count that persists means the prune keeps being skipped;
the scanner logs a line only when a run removes symbols.
A pruned symbol keeps its scanner row with `market: ''`. No market condition (`is`, `is not`,
`contains`) matches it; `app/procharts/tests/scanner.test.mts` checks this, and a `Market is not
OTC` screen must not grow after the prune. Funds and depositary receipts take their market from
`symbol_directory.exchange`, so `Market is not OTC` includes exchange-listed ETFs and excludes OTC
funds. `tests/symbol-directory-postgres.test.mts` runs the real base-row query for this.
Production recovery additionally needs real scan timings and disk/database evidence;
mocked scanner rows cannot prove database contention cleared. In a disposable browser,
wait for completed scan responses before asserting rows: skeleton rows also use `tbody tr`.
Verify initial rows, AAPL search, and clearing search against the real service, with CDP
Runtime and Network evidence. Also check confirmed AAPL daily and MNST five-minute
candles through the active app, since those deployment gates share the database.
See `docs/verification/scanner-recovery.md` for the September 21 measurements.

The scanner service PostgreSQL API-pool regression uses `SCANNER_API_POOL_TEST_DATABASE_URL` pointing to an empty disposable `scanner_api_pool_test` database. It leases every background connection and confirms real HTTP health remains available through its own health connection. Leadership loss and missing required schema must still return HTTP 503. A second case reproduces the 2026-10-06 reboot outage: a lock on `scanner_metrics` holds both API connections with a cold-read stand-in and an abandoned `/coverage`. `/health` must still answer 200, the coverage read must give its connection back after its statement timeout with no later read started, and the cold read must not be cancelled. Set `SCANNER_API_BROWSER_TEST=1` with the web app’s Playwright installed for Chromium/CDP evidence. This complements the scanner UI fixtures; the mocked UI alone does not prove pool isolation.


## Support snapshot recovery under write pressure

For strategy rebuilds, check background query admission as well as HTTP isolation. With
`DB_POOL_MAX=7`, `/health` owns one connection, HTTP requests two and background work four,
including the leadership client. Slow history reads must queue in the background FIFO before pg-pool instead of failing its
connection-acquisition timeout. Run the database-pool regressions against an empty disposable
PostgreSQL database; verify permits recover after SQL failure and the leadership slot stays free.
Snapshot-worker tests must keep a failed unit claimed until all sibling reads settle.

After deployment, inspect actual `PSOK2@` readiness and queue errors, then compare daily/weekly
marker timestamps to the published source. A row absent while its strategy is still pending is
not proof of correct signal exclusion. Verify TWTR/SIVB only after their snapshots are ready.
The eight strategy Playwright cases cover the UI and shared evaluator; they do not prove worker
throughput or complete production coverage.

Open `/scanner` directly or from the chart's `Screeners` button. For Auto Trend Lines,
choose `Add filter` → `Distance to support/resistance (Auto Trend Lines) %`, select Side
`Support`, and choose `Near line within 1%`. For S/R Vol, choose `Add filter` →
`Distance to support (S/R Vol) %` → `Near the zone within 1%`.

Run the support diagnostics cases:

```sh
rtk pnpm --dir app/procharts exec playwright test tests/e2e/scanner.spec.ts -g "missing calculations from completed empty results" --trace on
```

These cases apply each support filter through its editor, then use `Refresh scanner` to
move from an empty incomplete response with a calculation warning to a completed empty
response and finally an HTTP 503. The incomplete response must show its candidate counts
and warning; the completed response must clear that warning; the 503 must show `Scanner
unavailable` instead of the normal empty state. Each test attaches CDP Runtime exceptions,
console errors, network failures and scanner response statuses/filter payloads as JSON,
and fails on unexpected diagnostics. The account and responses are fixtures, with truly
empty rows; they prove notices and error presentation, not live snapshot readiness.

For the reported case, use Distance to the support trend line, Near <= 1%, daily
and weekly, with pivot 8, lookback 15,000, 3 touches, 3 lines, ATR tolerance 0.4,
and lengths 0–15,000. Distinguish a successful empty result from “Scanner unavailable”.
Check the real service response and per-series completion marker; mocked browser
rows do not establish that the snapshot worker has completed. PostgreSQL regressions
cover unchanged snapshot writes and retries that preserve completed custom geometry
while continuing missing work.


## CPU-heavy snapshot calculations

The snapshot worker computes each symbol on a worker-thread pool
(`SCANNER_SNAPSHOT_CPU_WORKERS`, default 1). This has no UI of its own; scan rows
must stay identical, and the proof is service-side.

- `cd services/scanner && node --experimental-strip-types --test
  tests/snapshot-calculation-pool.test.mts tests/snapshot-worker.test.mts
  tests/snapshot-keys.test.mts tests/worker-lifecycle.test.mts`. These cover
  pool-versus-inline equality (daily with zones, trend lines and a study; hourly
  US session; weekly complete VWAP; 15,100-bar trend lines), New York dating of a
  round-the-clock 4h stock row, HTTP answering while a thread is busy, bounded
  admission, thread crash and replacement, a missing worker entry, a pool started
  under `--input-type` or a V8 heap flag, cancellation on stop (drain and
  `SnapshotWorker.stop()`: stop note, no candle read after stop, no thread left
  running), the all-failed back-off, and the key list built from
  `calculateSnapshotMetrics`.
- After `npm run build`, run one calculation through
  `dist/services/scanner/src/snapshot-calculation-pool.js`. The image build does
  the same after `tsc`; its log line reads `snapshot calculation worker ok`.
- Live, after a deploy that re-queues the universe (migration 021 re-seed or an
  algo bump): time `/health` during the drain, check the scanner log for
  `Scanner leader heartbeat timed out` / `worker leadership failed` and for
  repeated `snapshot drain: ... failed` lines, confirm `scanner_metrics.updated_at`
  advances, and keep `gate_scanner_scan` under its 12 s budget
  (`PROCHARTS_SCANNER_PROBE_BUDGET_SECONDS`). Every job failing points at the
  worker entry, not at the database. Then re-run the recorded daily and weekly
  near-support scan through the `/scanner` UI and record response time, row
  count, coverage warnings and pending calculations. The baseline before the
  pool, on release 8370fa8 after the WAL move, was a 502 after 21.4 s. Do not
  land a probe spec for this (the Codex `scanner-live-quality.spec.ts` stays
  out). If it still times out, compare scanner CPU and heartbeat failures with
  Postgres wait events before blaming storage again.

Support scan service diagnostics: run `rtk proxy node --experimental-strip-types --test
services/scanner/tests/scan.test.mts services/scanner/tests/server.test.mts
services/scanner/tests/support-distance-diagnostics.test.mts`. A 16-request burst must share one
watermark read; client cancellation must release admission before the shared read returns; a failed
read must allow the next request to retry. Inspect `scanner-support-distance` JSON events for zero
matches or missing calculations, and `scanner-support-distance-failed` for request failures.
Weekly symbols without a maintained series belong in `unmaintainedCount`, not `missingCount`.
Expected HTTP 202 progress is not a failure. Default `SRVZOK=1` with neither zone must suppress legacy
per-tier fallback; a genuinely older row may retain that fallback.

## Table cell format

`scanner-table-format`. Unit: `rtk pnpm --dir app/procharts run test:scanner-filter-presets`
(`tests/scanner-table-display.test.mts`). E2E:
`rtk pnpm --dir app/procharts exec playwright test tests/e2e/scanner.spec.ts -g "five indexes|old 1 to 5 bounds|missing-rating"`.

- Analyst rating label and tone at 1, 1.2499, 1.25, 1.7499, 1.75, 2.2499, 2.25, 2.7499, 2.75,
  3 and missing: Strong buy / Buy (positive), Neutral (flat), Sell / Strong sell (negative), and
  `No rating` for a stock with no mark. The five presets tile the scale through the real evaluator.
- A local preset saved with the old Buy bounds (`1.5000000000000002`–`2.5`) loads as the chip
  `Analyst rating Buy` and sends `1.25`–`1.7499999999999998`.
- Ticking S&P 500, NASDAQ 100, Dow Jones Industrial Average, NASDAQ Composite and Russell 2000
  sends `indexes=SP:SPX,NASDAQ:NDX,DJ:DJI,NASDAQ:IXIC,TVC:RUT` (catalogue order); a saved screen
  reloads with all five ticked.
- Real page: a stock price reads `251.00 USD`, EPS `-0.27 USD`, Sector `Consumer services`. CSV
  keeps the stored sector text.
- A negative Chg %, Change or EPS cell reads `−2.08%`, `−0.36 USD`, `−5.41 USD` (U+2212); the
  CSV of the same row reads `-2.08%` and is not formula-escaped.
