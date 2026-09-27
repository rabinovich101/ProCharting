# Watchlists

Users add and remove symbols in the chart's right panel and expect list contents and
panel layout to remain after a reload.

## Sub-features

- `watchlist-add`: add symbols without changing the charted market.
- `watchlist-duplicate`: prevent adding a listed symbol twice.
- `watchlist-remove`: remove a symbol from its row.
- `watchlist-persistence`: retain symbols, collapse state, width, and split after reload.
- `watchlist-daily-change`: use the official previous regular-session close, including when daily candles are incomplete.
- `watchlist-symbol-details`: the details widget under the list. Stocks, crypto spot and crypto
  futures add a key-stats band from `/api/asset-details`; indices, forex, commodities, bonds,
  breadth and expressions stop after `Market data` and never request that route. A day range
  or volume Yahoo does not publish prints `—`; forex has no volume row.

## How to get to it (user POV)

- Open `/` and use the watchlist in the right panel.
- Choose `Add symbol`; to remove a symbol, hover its row and use its remove control.
- Collapse a section or drag a panel divider to change the panel layout.

## Driving it with Playwright

Preconditions: the existing suites use `signInAsTestUser` and saved-watchlist fixtures.
Symbol-add tests use the bundled catalog and stub remote search responses.

- **Run:** `rtk pnpm --dir app/procharts exec playwright test tests/e2e/watchlist-add-symbol.spec.ts tests/e2e/watchlist-layout-persistence.spec.ts --trace on`.
- **Add:** click the button `Add symbol`, fill `Search symbols` with `MSFT`, and click
  the matching `.symbol-search-result`. Require a visible `.wb-row-name` of `MSFT`,
  one stored `STOCK:MSFT`, and an unchanged `Symbol search` button on the chart.
- **Duplicate:** search for `MSFT` again. The existing row is marked current; choosing it
  must leave only one stored occurrence.
- **Reload:** close the dialog with Escape and reload. Require the same single MSFT row.
- **Remove:** hover the MSFT row, click `Remove MSFT from Watchlist`, and require both
  the row and its stored symbol to disappear while the chart selection remains unchanged.
- **Layout:** click `.wb-section-row`, or drag `.wb-resizer` / `.wb-widgethandle` using
  their measured bounding boxes. Reload and verify collapse state or retained geometry.
- **Proof:** capture the action, visible rows, unchanged chart, and post-reload result.
  Use the suite's `watchlistSymbols` read as corroborating storage evidence.

## Daily stock percentage

Run `rtk pnpm --dir app/procharts exec playwright test tests/e2e/stock-daily-change.spec.ts --trace on`.
The authenticated fixture opens ALAB, adds it through **Add symbol**, and switches
daily to weekly and back. Require the watchlist and selected details to keep
`363.46`, `+22.72`, and `6.67%` while the weekly legend reports its separate weekly
move. Inspect the attached CDP Runtime/Network diagnostics and weekly screenshot,
then clean the generated screenshot and trace. Quotes and candles are mocked;
`tests/stock-snapshots.test.mts` verifies the actual route against null, missing,
and complete provider rows, premarket placeholders, exchange dates, and overnight
futures. Live provider evidence is recorded in `docs/verification/alab-quote-audit.md`.

## Symbol details

Run `rtk pnpm --dir app/procharts exec playwright test tests/e2e/stock-symbols.spec.ts -g "details|index" --trace on`.
The signed-in fixture covers the stock, crypto, futures and index panels, and deep-links
`BOND:^TNX`, `FOREX:EURUSD=X` and `COMMODITY:GC=F`. For those three, require `.wb-details-sector`
to read `Bonds · Rates` / `Forex · Spot` / `Commodities · Futures`, `.wb-details-stats-title`
to be exactly `Market data`, and zero `/api/asset-details` requests for their venues. Count the
requests: the suite's asset-details mock answers any unknown venue with the crypto fixture, so a
DOM-only check can pass while the chart still polls. Unit coverage is `test:asset-details`
(`hasAssetDetails` over every venue, and the route's 400 for venues without a provider).
The Market data rows come from `/api/stocks/snapshots`, not from this widget's details source;
see "Unpublished day range" below for the yields' `0`/`0` range.

The same test stubs `/api/stocks/snapshots` per symbol with the route's null shape and requires
the `Market data` rows exactly: `^TNX` reads `Day high —`, `Day low —`, `Volume —`; `EURUSD=X`
has a real range and **no** volume row; `GC=F` keeps `Volume 137.07 K`. It waits for
`.wb-details-price` first, because a dash printed before the quote lands would pass a
dash-only check. The stub proves only the client side. The route's side is
`npm run test:stock-snapshots` (Yahoo placeholder zeros become null; `^IRX`'s real 0, `CL=F`'s
negative print, an equity's 0 volume and `^GSPC`'s aggregate volume survive). For live proof,
curl the local route with `symbols=%5ETNX,EURUSD%3DX,%5EGSPC,%5EVIX,ZN%3DF`: expect `null` range
and volume for `^TNX`, `null` volume for `EURUSD=X` and `^VIX`, and real figures for `^GSPC`
and `ZN=F`. The advanced view (Vol sort, Download CSV) must group and blank the null volumes, not
print `NaN`.

## Gotchas

- **Missing previous-session candle regression:** run `rtk pnpm --dir app/procharts exec playwright test tests/e2e/watchlist-previous-close.spec.ts --trace on`. The fixture obtains tickers from the actual snapshot route with mocked Yahoo hourly metadata and incomplete daily rows. Verify ALAB, MSFT, and MCD watchlist prices and signed changes, including uncharted rows, selected-symbol details, and timeframe changes. Inspect CDP Console/Network diagnostics and screenshots, then clean generated artifacts. Live comparisons and feed-delay limits are recorded in `docs/verification/watchlist-percentage-audit.md`.
- Snapshot baselines come from hourly `meta.previousClose`, never the request-window `chartPreviousClose` or an older valid daily candle. Missing daily evidence yields an undated baseline; missing official quote metadata leaves that symbol unavailable or on its existing cached quote.
- **Unpublished day range:** Yahoo sends a `0`/`0` day range for the Treasury yields (`BOND:^TNX`, `^TYX`, `^FVX`, `^IRX`). The snapshot route returns `highPrice: null, lowPrice: null` when a key is absent or a positive last price lies outside the range (a real `0`, such as `^IRX` at a 0 print, is kept), and the details panel's Market data band must print `Day high —` and `Day low —`, never `0.000` or the last price. `test:stock-snapshots` covers the route. For the panel, open `/?symbol=BOND:%5ETNX` signed in with `signInAsTestUser` against the unmocked snapshot route and compare `.wb-details-stat-row` with `INDEX:^GSPC`, which keeps a real range. Its volume is null too and prints `Volume —` (see "Symbol details" above).

- `Add symbol` and `Symbol search` share a dialog but have different user outcomes.
- Remove controls appear on hover; assert their accessibility label after hovering.
- Browser-local persistence does not prove another device receives the update. For sync
  changes also inspect `watchlist-account-sync.spec.ts` and report its mocked boundary.
