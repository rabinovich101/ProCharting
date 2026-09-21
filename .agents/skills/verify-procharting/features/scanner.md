# Scanner

Users filter markets, save a screen, reopen it, and export matching results.

## Sub-features

- `scanner-entry`: enter from the chart or directly and switch asset groups.
- `scanner-filter`: apply filters and inspect matching rows or the empty state.
- `scanner-presets`: save and reopen a named screen.
- `scanner-export`: download results as CSV or PDF and inspect the content.

## How to get to it (user POV)

- From `/`, choose the rail button `Screeners`.
- Open `/scanner` directly.
- Use `Saved scanner presets` to reopen a saved screen.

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
- **Save:** fill `Preset name`, click `Save`, and require `Preset saved locally`.
  Reload and select the saved name from `Saved scanner presets`; require the restored
  filters, asset group, and result-table choices, not only the success message.
- **Export:** use the CSV or PDF export control while waiting for the browser download.
  Read the selected case's exact current label and inspect the downloaded rows/content.
  Remove only the download created by this run after recording proof.
- **Proof:** capture entry point, filter action, rows or explicit empty/error state,
  reopened preset, and export content. Inspect browser Console and Network responses.

## Gotchas

- The scanner route requires an account; fixture session seeding is not login verification.
- Intercepted scanner results do not prove database coverage, scan workers, provider data,
  or a live export service. Those need separate service tests or an isolated test environment.
- A saved local preset is not proof of cross-device account synchronization.


## Continuous readiness and long lookbacks

The scanner maintains all eleven canonical lake intervals by default. Default trend lines and S/R Vol readiness are precomputed; 15,000-bar custom trend-line settings use registered snapshots instead of the capped request path. Pending initial sweeps remain visible, and an evaluated no-line/no-zone result is complete.

Run the existing Auto Trend Line and S/R Vol browser cases, including custom settings and saved presets. These use mocked scan responses: the service regression in `services/scanner/tests/scan.test.mts` separately proves a 240-candidate, 15,000-bar scan remains complete with a 200-candidate refinement budget. Follow [data-quality operations](data-quality.md) for real database repairs, queue lease protection, source-revision checks, issue recovery and DevTools proof.


## Background-work saturation

The fundamentals storage regression uses `SCANNER_FUNDAMENTALS_TEST_DATABASE_URL`
pointing at an empty disposable database. It applies the real install and upgrade
migrations, checks replay, and exercises full-table refreshes while preserving
per-symbol freshness, including provider omissions. The symbol primary key is the
only fundamentals index; fillfactor 50 reserves room for one replacement generation.
Production recovery additionally needs real scan timings and disk/database evidence;
mocked scanner rows cannot prove database contention cleared. In a disposable browser,
wait for completed scan responses before asserting rows: skeleton rows also use `tbody tr`.
Verify initial rows, AAPL search, and clearing search against the real service, with CDP
Runtime and Network evidence. Also check confirmed AAPL daily and MNST five-minute
candles through the active app, since those deployment gates share the database.
See `docs/verification/scanner-recovery.md` for the September 21 measurements.

The scanner service PostgreSQL API-pool regression uses `SCANNER_API_POOL_TEST_DATABASE_URL` pointing to an empty disposable `scanner_api_pool_test` database. It leases every background connection and confirms real HTTP health remains available through the reserved API pool. Leadership loss and missing required schema must still return HTTP 503. Set `SCANNER_API_BROWSER_TEST=1` with the web app’s Playwright installed for Chromium/CDP evidence. This complements the scanner UI fixtures; the mocked UI alone does not prove pool isolation.


## Support snapshot recovery under write pressure

For the reported case, use Distance to the support trend line, Near <= 1%, daily
and weekly, with pivot 8, lookback 15,000, 3 touches, 3 lines, ATR tolerance 0.4,
and lengths 0–15,000. Distinguish a successful empty result from “Scanner unavailable”.
Check the real service response and per-series completion marker; mocked browser
rows do not establish that the snapshot worker has completed. PostgreSQL regressions
cover unchanged snapshot writes and retries that preserve completed custom geometry
while continuing missing work.
