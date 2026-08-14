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

## Accuracy recheck

- [x] Reconfirm which fields are legitimately comparable and which require an
  explicit semantic normalization.
- [x] Run a fresh 15,000-bar, hundreds-of-trades comparison from byte-identical
  OHLCV and report maximum error by field instead of only final values.
- [x] Repeat the compact exact-ledger and 100,000-bar scale oracles to ensure the
  earlier result is reproducible.
- [x] Re-run the Backtester dated-bar Playwright flow and inspect browser/devtools
  errors at the 100,000-bar input ceiling.
- [x] Record the measured accuracy, clean disposable artifacts, commit, push, and
  leave the worktree synchronized.

### Accuracy recheck results

- The repeated 750-trade oracle had zero mismatches across side, entry/exit bar,
  UTC timestamp, holding period, and the 376-win / 144-loss / 230-flat outcome
  counts. Maximum errors were `1.42e-14` for prices, `1.53e-8` for fractional
  quantity, `$3.53e-7` per-trade net P&L, and `$5.42e-5` over every point of the
  15,000-bar equity curve (`2.53e-9` relative).
- Final equity was `21381.94668696481` versus `21381.94663284001`; return differed
  by `5.42e-7` percentage points, max drawdown by `2.53e-11` percentage points,
  and P&L-normalized profit factor by `5.73e-9`.
- An independent commission-bearing 12-trade audit had zero discrete mismatches,
  `$9.09e-12` maximum per-trade net-P&L error, `5.82e-11` maximum equity-curve
  error, and `2.91e-11` final-equity error.
- The exact long/short commission fixtures still had zero full-equity-curve error.
  The repeated 100,000-hourly-bar fixture had `1.82e-12` maximum equity error.
- The dated 15,000-bar Playwright submission passed again. Browser/devtools showed
  `100000` as a valid value with `max=100000`, retained the 1980-01-01 through
  2021-01-24 range with reciprocal date constraints, and reported no page errors.
- ProScript tests, TypeScript, ESLint, and diff validation passed. Both disposable
  Python environments, the browser session, Playwright output, and development
  server were removed before publication.

## Completed-results presentation

Goal: use the pinned `backtesting.py` result report as an information-hierarchy
reference so a completed ProCharting run answers outcome, benchmark, risk, and
trade-quality questions in that order, without copying its visual design or
claiming portfolio metrics that ProCharting does not calculate.

- [x] 1. Audit the existing completed-run experience
  - Capture the current Overview and Symbols result states in the in-app browser.
  - Inventory the summary, per-symbol benchmark, risk, trade-quality, run-window,
    and ledger values already returned by the API.
  - Record hierarchy, scanning, responsive, and accessibility issues before
    choosing the smallest UI change.

- [x] 2. Align the result hierarchy with the reference vocabulary
  - Lead with the run outcome and capital-weighted return.
  - Keep buy-and-hold/excess return at the per-symbol level where it is actually
    calculated, and make that benchmark relationship easy to find.
  - Present drawdown as single-symbol risk, and trade count/win rate/profit factor
    as trade quality; do not imply annualized, combined-equity, Sharpe, exposure,
    or other metrics absent from the ProCharting result model.
  - Keep run identity, engine, timeframe, bar cap, and actual UTC window as
    supporting context after the decision metrics.

- [x] 3. Implement the focused result-presentation change
  - Reuse the existing Backtester components, metric ledger, styles, and language
    rather than introducing a new visual system.
  - Preserve legacy/partial-run fallbacks and accessible names for unavailable
    values.
  - Keep Symbols and Trades as the detailed benchmark and execution ledgers.

- [x] 4. Protect behavior and document the architecture
  - Add or update focused automated coverage for the completed-result hierarchy,
    benchmark labels, date/bar context, and unavailable/legacy states.
  - Update `ARCHITECTURE.md` with the presentation boundary between aggregate
    summary metrics and per-symbol benchmark/risk values.

- [x] 5. Verify and publish
  - Run focused tests, TypeScript, lint, and the production build.
  - Re-test a completed long-window result in the in-app browser with Playwright,
    inspect desktop/mobile layout and browser/devtools errors, and compare the
    finished screen against the captured before state.
  - Remove browser artifacts/processes, review the diff, commit, push, and leave
    the branch/worktree clean and synchronized.

### Completed-results review

- Reordered the completed Overview around Outcome, Universe outcome & risk,
  Trade quality, Long vs short performance, and supporting Run & data window
  context, using `backtesting.py` as a question-order reference without claiming
  metrics ProCharting does not calculate.
- Kept requested dates/bar caps separate from each symbol's actual UTC history.
  Intraday endpoints include UTC time, and the 390px Symbols ledger preserves
  Bars used plus Actual history through internal scrolling without document
  overflow.
- A modern all-failed run now keeps coverage while marking performance
  unavailable; it no longer renders empty-set zeroes as measured results or calls
  the run legacy. Compact directional P&L uses four significant digits and exposes
  the exact two-decimal amount to assistive technology and hover users.
- Verification passed: the focused browser sweeps; all 35 Backtester
  Playwright tests, including the 15,000-bar dated run and new intraday/mobile and
  incomplete-statistics/all-failed cases; TypeScript; ESLint; the Next.js
  production build; and diff validation. The final in-app-browser DevTools log
  contained no warnings or errors.
- The external `backtesting.py==0.6.6` numerical oracle was not rerun because this
  follow-up changes presentation only; its recorded 15,000/100,000-bar parity and
  quantified tolerances remain unchanged.
