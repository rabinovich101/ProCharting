# TODO: Compare ProCharting with `kernc/backtesting.py`

Goal: independently cross-check ProScript trade execution and headline metrics
against a pinned `backtesting.py` reference using identical deterministic OHLCV,
including a 100,000-bar run, without adding a Python dependency to production or
normal CI.

## Comparison checklist

- [x] 1. Establish the comparison boundary
  - Confirm the ProScript engine's next-open order timing, explicit reversal/exit
    behavior, fractional quantity calculation, commission/slippage application,
    end-of-data handling, and metric definitions.
  - Resolve the current `kernc/backtesting.py` default branch and inspect the
    matching broker/statistics semantics before choosing fixtures.
  - Compare only behavior that can be configured equivalently; record intentional
    differences instead of hiding them behind loose tolerances.

- [x] 2. Pin and isolate the reference runtime
  - Create a disposable virtual environment outside the repository.
  - Install and record the exact stable `backtesting` version and upstream commit
    used for the comparison.
  - Keep generated packages, caches, fixtures, and output outside the worktree and
    remove them when verification is complete.

- [x] 3. Build deterministic equivalent fixtures
  - Feed both engines identical strictly ascending OHLCV with the same timestamps.
  - Use explicit bar-number entry/exit rules so indicator implementations and
    warm-up policies cannot influence the result.
  - Align initial cash, fixed executable quantity, next-open fills, long/short
    direction, commission, exclusivity, hedging, and trade finalization; probe
    spread/slippage separately because the engines apply it at different events.
  - Include a compact ledger fixture plus a 15,000-bar and 100,000-bar scale case.

- [x] 4. Compare results at ledger and metric level
  - Compare entry/exit bar and timestamp, side, quantity, prices, gross/net P&L,
    commissions, holding duration, final equity, return, trade count, win rate,
    profit factor, and drawdown after normalizing naming/sign conventions.
  - Use exact equality for integer/time/count fields and only a documented
    floating-point tolerance for arithmetic results.
  - Investigate every mismatch to a root semantic or implementation cause.

- [x] 5. Preserve stable findings
  - Add the smallest useful ProScript regression assertion if the external result
    establishes a portable invariant; do not make the normal test suite depend on
    Python or `backtesting.py`.
  - Update `ARCHITECTURE.md` with the pinned comparison, confirmed parity surface,
    and intentional non-parity where that knowledge helps future maintainers.
  - Existing focused tests already lock next-open timing, cost accounting, and
    15,000-bar/date-window selection, so retain those instead of adding a duplicate
    Python-derived fixture.

- [x] 6. Verify and publish
  - Run the external comparison repeatedly from a clean disposable environment.
  - Run affected ProScript/market-data tests, TypeScript, lint, production build,
    and the required Backtester Playwright check.
  - Review the final diff, remove temporary artifacts/processes, commit, push, and
    leave the branch/worktree clean and synchronized.

## Review

- Pinned the oracle to `backtesting==0.6.6`, tag commit
  `9c2b8e1c99f3a860883222ba8d6d5b5cac3a932d`, in a disposable `/tmp` virtual
  environment. Current upstream master has identical broker/statistics semantics.
- Passed exact long and short commission oracles. Both engines produced next-open
  fills at bars 2 and 5, quantity 90, and final equity of $10,881.10 (long) and
  $10,882.90 (short). Ledger fields, complete per-bar equity curves, normalized
  drawdown, returns, trade counts, and UTC timestamps matched within `1e-8`
  absolute / `1e-10` relative tolerance.
- Passed a 15,000-daily-bar comparison from 1980-01-01 through 2021-01-24 and a
  100,000-hourly-bar comparison from 2000-01-01 through 2011-05-29 15:00 UTC.
  Each reported first/last timestamp and each entry/exit timestamp mapped exactly
  to the corresponding input bar; both scale cases ended at $12,250 equity.
- Confirmed intentional non-parity: ProScript slippage is adverse on entry and
  exit while reference spread affects entry only; reference exposure includes the
  exit bar; relative sizing, end-of-data liquidation, drawdown sign, profit-factor
  weighting, and undefined-value representation also differ by design.
- Verification passed: ProScript strategy tests; all 168 market-data checks (167
  passed, one host-only `flock` skip); TypeScript; ESLint; package build; Next.js
  production build; the focused Playwright 15,000-bar dated-submit flow; and an
  independent browser/devtools check showing a valid `100000` value with
  `max=100000`, correlated reciprocal UTC date bounds, and no page errors.
- Removed the reference virtual environment, scripts, browser session, Playwright
  result, and development server. No Python package or generated oracle artifact
  remains in the repository.
