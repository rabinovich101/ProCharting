# ALAB daily change browser verification

Verified on 2026-09-23 with Playwright Chromium against the local Next.js app.

```sh
rtk pnpm --dir app/procharts exec playwright test tests/e2e/stock-daily-change.spec.ts --trace on
```

Result: **1 passed**, 7.9 seconds total; the test took 2.2 seconds.

Repeated after merging the latest `origin/main` drawing changes from PR #492 into the task branch (`b89899b`): **1 passed**, 9.4 seconds total; the test took 2.6 seconds. The unchanged spec passed every assertion, the weekly screenshot was inspected again, and the DevTools results below were unchanged.

## Checks

- Opened `/?symbol=STOCK:ALAB` in an authenticated test browser.
- The selected details displayed `363.46` and `+22.72 +6.67%`.
- Added ALAB with the watchlist's **Add symbol** dialog.
- Switched the chart from daily to weekly and back to daily through the timeframe menu.
- At each timeframe, the chart price and watchlist price remained `363.46`, the watchlist change remained `6.67%`, and the details remained `+22.72 +6.67%`.
- The weekly screenshot was inspected. Its OHLC legend showed the weekly candle's `+54.26 (+17.55%)`; the watchlist and details independently showed the daily `+22.72 +6.67%`.

## DevTools evidence

The test captured Chromium DevTools Protocol Runtime and Network events, plus browser console errors. Inspection of the attached `stock-daily-change-devtools.json` found:

| Check                            | Result                                        |
| -------------------------------- | --------------------------------------------- |
| Stock requests/responses         | 11 / 11                                       |
| Stock HTTP responses             | All 11 returned 200                           |
| Snapshot requests                | Observed `/api/stocks/snapshots?symbols=ALAB` |
| Daily and weekly candle requests | Both observed                                 |
| Runtime exceptions               | 0                                             |
| Console errors                   | 0                                             |
| Uncanceled request failures      | 0                                             |

## Fixtures and scope

Authentication and saved watchlists use the existing test account fixture. Stock candles, snapshots, identity, analytics, logos, and live transports are mocked. The snapshot fixture supplies the regular price of `363.46`, previous close of `340.74`, and the resulting daily change of `22.72` / `6.667840582262126%`. The browser clock advances from `2026-09-23T10:00:00Z`.

This test verifies that the chart, watchlist, and selected details render the supplied daily quote consistently across timeframes. It does not verify live provider data or exercise the upstream recovery from a null latest daily candle; route tests cover that recovery separately.

Two setup failures were resolved in the test fixture: the symbol option's accessible name excludes the company name, and freezing `Date.now()` prevented candle loading. The final fixture matches the option's company text and uses an advancing clock.

## Cleanup

The runner stopped its server and browser. Port 3100 was confirmed free. Task-created screenshots, trace archives, and test-results were removed after inspection. The pre-existing `.next-e2e` directory and its pre-existing paths were preserved; only paths added during this run were removed. The pre-existing `.next-e2e/types/**/*.ts` entry in `app/procharts/tsconfig.json` was preserved.
