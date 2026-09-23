# Opening-bell candle recovery browser proof

Verified 2026-09-23 with Playwright Chromium against the local Next.js app on port 3100.

## Checklist

- [x] Read the verification skill and chart feature map; preserve the existing configuration and build artifacts.
- [x] Exercise the actual market-data provider recovery with an impossible MCD daily row.
- [x] Compare daily, weekly and minute chart prices with the same symbol's watchlist and details.
- [x] Check that current canonical stream rows reach the selected chart while history confirmation waits.
- [x] Inspect screenshots and CDP Runtime/Network evidence, then remove the run's raw artifacts.

## Command and result

```sh
rtk pnpm --dir app/procharts exec playwright test tests/e2e/opening-bell-freshness.spec.ts tests/e2e/weekly-price.spec.ts --trace on
```

Final run: **5 passed in 20.6 seconds**. The first MCD run found a test expectation rounding mismatch: JavaScript `toFixed(2)` produced `243.47` for `243.475`, while the app displays `243.48`. The display assertion was corrected; no app rounding behavior changed.

## MCD recovery and timeframe comparison

`opening-bell-freshness.spec.ts` calls the real `fetchStockCandlesWithProvider` in the Playwright worker. It freezes the provider clock at 2026-09-23 13:32 UTC and intercepts Yahoo fetches with fixture responses. The initial daily tail has `O 250.67999 H 250.32 L 242.52 C 243.475`, an impossible open above the high. The test requires the provider to request that session's minute bars and replace the daily tail with `O 249.81 H 250.32 L 242.52 C 243.475 V 330000`. It requires a non-degraded result and the provider request sequence `1d`, recovery `1m`, `1wk`, `1m`.

The worker restores `fetch` and `Date.now` before driving the browser. The browser's `/api/stocks` fixture serves the resulting provider rows. Account session, account layouts, snapshot quote, symbol search, profile, indicators, transports, analytics and logo requests are mocked. Historical candles are synthetic; these are bounded recovery/rendering checks, not proof of live Yahoo availability or the production storage path.

The user actions open `/?symbol=STOCK:MCD`, add MCD to the watchlist through the symbol picker, and select `1D → 1W → 1m → 1D`. At every selection the assertions require:

- The correct symbol and timeframe on the chart canvas.
- Current canvas price `243.475`; OHLC close, watchlist price and selected-symbol details displaying `243.48`.
- The expected candle count and the newest candle inside the visible horizontal viewport.
- The current price inside the chart's vertical viewport, with no empty-candle message.

The screenshot was inspected: the recovered daily candle is visible with `O 249.81 H 250.32 L 242.52 C 243.48`, volume `330K`, and watchlist/details price `243.48`.

CDP recorded **13 market requests and 13 responses**, all HTTP 200. Requests include daily, weekly and minute candles plus the MCD snapshot. Runtime exceptions, console errors and non-canceled request failures were all empty.

## Active chart during history confirmation

The existing `weekly-price.spec.ts` case holds META's full-history confirmation requests and its initial weekly response. It sends canonical daily/weekly stream rows at `712.81`, then requires the current candle and price to be visible before either pending confirmation finishes. An older weekly bootstrap at `680` must not roll back the price. The feed remains unconfirmed until history confirmation is released; after release it becomes live while retaining `712.81`.

Its CDP attachment recorded **7 candle requests and 6 responses** at attachment time, with no Runtime exceptions or console errors. The deliberate pending requests are asserted before release. The final weekly screenshot was inspected and showed `712.81` in the legend and price axis with the current candle visible.

The remaining three existing tests pass for APP, AAPL and BTCUSDT daily/weekly switching; APP/AAPL also exercise closed EventSource replacement and the resumed canonical update. Their screenshots were inspected. Those existing cases allow some unrelated snapshot requests through, so their watchlist/details are not a price-consistency proof; that comparison is covered by the isolated MCD case above.

## Cleanup and limits

Playwright stopped its own server and browsers. Port 3100 was confirmed free. The run-created `app/procharts/test-results` directory, five screenshots, trace archives and temporary configuration copy were removed after inspection. `app/procharts/tsconfig.json` matches its pre-run copy. The pre-existing `.next-e2e` and `public/_pagefind` directories were preserved.

These checks prove recovery output reaches the chart and that selected panes can update during held history confirmation. They do not test a new client-side mismatch detector, global loading scheduler, live provider coverage, deployment, or production database repair.
