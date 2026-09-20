# Chart and symbol selection

Users open a market chart directly or choose a symbol, and the chart, URL, and title
must continue to describe the selected market as saved layouts and data arrive.

## Sub-features

- `chart-direct`: open the default chart at `/`.
- `chart-deep-link`: retain the requested symbol when an account layout restores.
- `chart-search`: select a symbol through the search dialog and update the URL.
- `chart-feed`: show partial candles, confirmation, and recoverable data errors honestly.
- `chart-stale`: mark a pane whose feed has stopped vouching for it while its newest bar's
  interval has closed, and clear the mark when the feed resumes.

## How to get to it (user POV)

- Open `/` or a link such as `/?symbol=STOCK:AMTC`.
- Choose the toolbar button `Symbol search` and enter a market symbol.

## Driving it with Playwright

Preconditions: let Playwright own the server. The existing deep-link suite seeds an
account and mocks candles, saved layouts, quotes, and live transports.

- **Run:** `rtk pnpm --dir app/procharts exec playwright test tests/e2e/deep-link-symbol.spec.ts tests/e2e/stock-symbols.spec.ts --trace on`.
- **Deep link:** visit `/?symbol=STOCK:AMTC`; require the `Symbol search` button to
  contain `AMTC` after layout restore. With the suite's empty candle response, require
  `.state-panel strong` to read `No candles returned`; the URL still names `STOCK:AMTC`.
- **Search:** click the `Symbol search` button, fill the textbox `Search symbols` with
  `BTCUSDT`, and click the matching option. Require the button and URL to identify BTC.
- **Feed:** follow the suite's partial/confirmation case. Require the OHLC legend,
  disappearance of `.chart-overlay`, and the status `Feed live` after confirmation.
- **Stale:** run `tests/e2e/pane-stale.spec.ts`. It installs Playwright's fake clock before
  boot, stubs `/api/stocks` with a two-day-old daily tail and `x-candle-confirmed: true`, and
  pushes relay `status` events into the mocked EventSource. Require the legend chip
  `role=status` reading `Stale` only after a `degraded` status (or `live` with
  `tailState: fresh-unverified`) has been held past `page.clock.fastForward(61000)`, and gone
  again after a `live` status; a `live` feed, a forming tail, a `deferred` tail, a tail older
  than a week, a placed replay cursor, and a ratio expression must all stay unmarked.
- **Proof:** compare the requested symbol, rendered selection, URL, and post-restore state.
  Inspect failed requests and Console errors; record intentionally injected failures.

## Gotchas

- Signed-out charts restrict account-only timeframes and indicators. Use the account fixture
  only when that is a precondition; use auth specs when account entry is the feature.
- Fixture data proves UI transitions, not live prices, streaming health, or provider accuracy.
- Do not use store setters as a substitute for choosing a symbol in the UI.
