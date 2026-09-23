# Opening-bell candle recovery browser proof

Verified 2026-09-23 with Playwright Chromium against the local Next.js app on port 3100.

## Checklist

- [x] Read the verification skill and chart feature map; preserve the existing configuration and build artifacts.
- [x] Exercise the shared market-data provider recovery with impossible daily rows for MCD, AAPL and NVDA.
- [x] Compare daily, weekly and minute chart prices with the same symbol's watchlist and details.
- [x] Check that current canonical stream rows reach the selected chart while history confirmation waits.
- [x] Inspect screenshots and CDP Runtime/Network evidence, then remove the run's raw artifacts.

## Command and result

```sh
rtk pnpm --dir app/procharts exec playwright test tests/e2e/opening-bell-freshness.spec.ts --trace on
```

Final multi-symbol run: **3 passed in 13.2 seconds** for MCD, AAPL and NVDA. An earlier combined run of the MCD case and `weekly-price.spec.ts` passed all **5 tests in 20.6 seconds**; its held-history and stream-reconnection coverage is recorded below.

## Shared stock recovery and timeframe comparison

`opening-bell-freshness.spec.ts` calls the real `fetchStockCandlesWithProvider` in the Playwright worker for MCD, AAPL and NVDA. Every provider URL must target the case's symbol. It freezes the provider clock at 2026-09-23 13:32 UTC and intercepts Yahoo fetches with the same fixture responses for each stock. The initial daily tail has `O 250.67999 H 250.32 L 242.52 C 243.475`, an impossible open above the high. Each case requires the provider to request that session's minute bars and replace the daily tail with `O 249.81 H 250.32 L 242.52 C 243.475 V 330000`. It requires a non-degraded result and the provider request sequence `1d`, recovery `1m`, `1wk`, `1m`.

The worker restores `fetch` and `Date.now` before driving the browser. The browser's `/api/stocks` fixture serves the resulting provider rows. Account session, account layouts, snapshot quote, symbol search, profile, indicators, transports, analytics and logo requests are mocked. Historical candles are synthetic; these are bounded recovery/rendering checks, not proof of live Yahoo availability or the production storage path.

For each stock, the user actions open its `/?symbol=STOCK:<symbol>` deep link, add that symbol to the watchlist through the symbol picker, and select `1D → 1W → 1m → 1D`. The test verifies the URL, selected details symbol and company name; every browser candle request must carry the case's symbol. At every timeframe selection the assertions require:

- The correct symbol and timeframe on the chart canvas.
- Current canvas price `243.475`; OHLC close, watchlist price and selected-symbol details displaying `243.48`.
- The expected candle count and the newest candle inside the visible horizontal viewport.
- The current price inside the chart's vertical viewport, with no empty-candle message.

All three screenshots were inspected: each case has its own stock selected in the toolbar, chart, watchlist and details. The recovered daily candle is visible with `O 249.81 H 250.32 L 242.52 C 243.48`, volume `330K`, and watchlist/details price `243.48`.

For **each** of MCD, AAPL and NVDA, CDP recorded **13 market requests and 13 responses**, all HTTP 200. Requests include daily, weekly and minute candles plus that stock's snapshot. Runtime exceptions, console errors and non-canceled request failures were empty in all three cases.

## Active chart during history confirmation

The existing `weekly-price.spec.ts` case holds META's full-history confirmation requests and its initial weekly response. It sends canonical daily/weekly stream rows at `712.81`, then requires the current candle and price to be visible before either pending confirmation finishes. An older weekly bootstrap at `680` must not roll back the price. The feed remains unconfirmed until history confirmation is released; after release it becomes live while retaining `712.81`.

Its CDP attachment recorded **7 candle requests and 6 responses** at attachment time, with no Runtime exceptions or console errors. The deliberate pending requests are asserted before release. The final weekly screenshot was inspected and showed `712.81` in the legend and price axis with the current candle visible.

The remaining three existing tests passed for APP, AAPL and BTCUSDT daily/weekly switching; APP/AAPL also exercise closed EventSource replacement and the resumed canonical update. Their screenshots were inspected. Those existing cases allow some unrelated snapshot requests through, so their watchlist/details are not a price-consistency proof; that comparison is covered by the isolated three-stock cases above.

## Cleanup and limits

Playwright stopped its own server and browsers after each run. Port 3100 was confirmed free. The run-created `app/procharts/test-results` directory, screenshots, trace archives and temporary configuration copies were removed after inspection, including all three screenshots from the final multi-symbol run. `app/procharts/tsconfig.json` matches its pre-run copy. The pre-existing `.next-e2e` and `public/_pagefind` directories were preserved.

These checks cover the shared recovery path for three stocks and show that its output reaches the selected chart. The earlier stream checks show that selected panes can update during held history confirmation. The prices are controlled fixtures, not live quotes for these companies; this is not a live audit of every catalogued equity. The checks do not test a new client-side mismatch detector, global loading scheduler, live provider coverage, deployment, or production database repair.
