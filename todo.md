# TODO: Flexible long-range backtester history

Goal: remove the durable backtester’s 1,000-bar bottleneck, support practical
15,000+ bar runs up to the strategy engine’s existing 100,000-bar safety ceiling,
and prove that explicit UTC date ranges and the requested bar maximum select the
same deterministic candle window.

## Implementation checklist

- [x] 1. Trace the complete bar/date pipeline and establish the real constraints
  - Confirmed the UI sends paired inclusive From/Through dates as UTC-midnight
    `startTime` and exclusive-next-midnight `endTime` values.
  - Confirmed the worker freezes those dates, reads only cached candles through the
    cutoff, filters completed candles to `[startTime, endTime)`, and takes the latest
    `requestedBars` inside that range.
  - Located all three 1,000-bar enforcement points: the UI input, service validation,
    and `strategy_backtest_runs_bars` PostgreSQL constraint.
  - Confirmed the ProScript runtime already permits 100,000 candles and the database
    loader uses a bounded `LIMIT`, making 100,000 the smallest consistent existing
    system ceiling rather than a new arbitrary limit.

- [x] 2. Expand the durable contract without changing date-window semantics
  - Raise the UI and market-data service maximum from 1,000 to 100,000 bars.
  - Keep recommendations as lightweight defaults while allowing manual values such
    as 15,000, and retain integer/min/max validation at both boundaries.
  - Keep Bars as the trailing per-symbol maximum inside an optional UTC range so the
    range and count remain deterministic even when symbols have different cache depth.
  - Adjust user-facing copy so the larger ceiling and date/count relationship are
    clear in the editor and run summary.

- [x] 3. Migrate and guard the database contract
  - Add a forward-only migration replacing the 1,000-bar check with a validated
    2–100,000 constraint; do not rewrite historical migrations.
  - Extend readiness capability checks so an old database schema cannot accept a
    service binary that advertises large runs and then fail during insertion.
  - Add focused database/readiness coverage for the new migration capability.

- [x] 4. Add regression coverage for large and date-correlated windows
  - Verify service admission accepts 15,000 and 100,000 while rejecting 100,001.
  - Exercise a synthetic range longer than 15,000 candles and assert the result is
    exactly the latest 15,000 completed candles inside the inclusive UI date range,
    with no candle before From or after Through.
  - Verify the worker passes the expanded bounded limit into cached-history loading
    and persists accurate `barsUsed`, `historyStart`, and `historyEnd` values.
  - Cover the UI/API payload so 15,000 plus From/Through reaches the create endpoint
    without browser-native max validation or client gating.

- [x] 5. Update durable backtester documentation
  - Update `ARCHITECTURE.md` and the market-data service contract to record the
    100,000-bar ceiling, migration/readiness requirement, and exact date-window rule.
  - Keep unrelated architecture and historical implementation notes unchanged.

- [x] 6. Verify code quality and long-window behavior
  - Run focused market-data backtester/database tests, app tests, TypeScript, lint,
    and production builds in proportion to the changed surfaces.
  - Run at least one synthetic 100,000-candle engine/worker check and a real cached
    backtest over the longest practical period (15,000+ requested bars where data
    exists), accepting partial/error symbol outcomes while checking recorded bounds.
  - Test the actual Backtester page with browser automation and devtools/network
    inspection: enter 15,000+, submit paired dates, inspect the POST payload/response,
    wait for a terminal result where practical, and check console/network failures.

- [x] 7. Review and publish
  - Review the final diff for scope, update this checklist and the Review section,
    remove browser/test artifacts and stop temporary processes.
  - Commit the focused change, push the current branch, and leave the worktree clean.

## Review

- Raised the shared UI/MCP/service ceiling to `100000` while keeping the normal
  daily default at `1000`. The control now says **Max bars** and explains that
  the cap is applied inside the selected date range for each symbol.
- Added migration `015_strategy_backtest_large_bar_windows.sql` with the validated
  `strategy_backtest_runs_bars_v2` constraint. Readiness now fails closed until
  that versioned database contract is present.
- Preserved the deterministic UTC rule: From is inclusive midnight, Through is
  converted to exclusive next-day midnight, candles are filtered to
  `[startTime, endTime)`, and the latest requested bars inside that range execute.
- Added admission boundaries for `15000`, `100000`, and `100001`; a 15,000-candle
  worker run now also proves persisted `barsUsed`, `historyStart`, and `historyEnd`.
  A separate synthetic ProScript smoke executed all 100,000 candles successfully.
- Verification passed:
  - market-data: 168 tests, 167 passed, 1 host-only `flock` skip, 0 failed; build passed;
  - app unit/integration suite, root TypeScript, and root lint passed;
  - production Next build and documentation generation passed;
  - Backtester Chromium E2E: 32/32 passed after the final selector cleanup;
  - agent-browser/devtools accepted both 15,000 and 100,000 over
    `1970-01-01` through `2026-08-14`, and recorded `startTime = 0` plus exclusive
    `endTime = 2026-08-15T00:00:00.000Z` in each POST with no page errors.
- Production correctly required an authenticated account, so no unauthenticated
  live cached job was created. The local devtools POST used an intentionally fake
  session and ended at the expected 401 authentication boundary; service worker,
  selection, persistence, and browser request behavior were verified independently.
- Final diff review found no unrelated edits or remaining stale 1,000-bar contract
  text. Browser/test artifacts and temporary processes were removed before publish.
