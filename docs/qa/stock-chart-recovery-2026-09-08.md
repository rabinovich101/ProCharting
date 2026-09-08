# Stock chart availability incident — 2026-09-08

**Row-epoch candidate status: BLOCKED, unmerged, and not release-ready.** The
production recovery evidence below concerns the rollback runtime, not this
prototype.

## Impact and recovery

PR #378 (`f02ad114` merge) deployed at approximately 14:07 UTC. Existing stock
charts could remain blank with adjustment-pending responses or time out after
roughly 14 seconds. Crypto charts remained available. AAPL, MSFT, and MNST failed
live confirmed candle requests; UBER, which has no split events, returned data.
The live AAPL page displayed “Stock history is being adjusted. Retry shortly.”
while `/api/ready` reported every service healthy.

The production release was rolled back using the existing Deploy VM workflow
[run 34237853376](https://github.com/rabinovich101/ProCharting/actions/runs/34237853376)
to `c0bebb6475013e82b6761fdf7b8f1f9867f8c0f8`. Cutover completed at approximately
14:23:25 UTC and the workflow succeeded. The in-progress theme-only deployment
[run 34237251103](https://github.com/rabinovich101/ProCharting/actions/runs/34237251103)
was cancelled because it contained the same faulty data path. Its source changes
remain on main and are included in the corrective branch.

After rollback, real Playwright reads rendered MNST, NVDA, and MSFT with 300 daily
candles each. Existing MNST mixed-basis historical prices remain an outstanding
data-quality issue on the rolled-back release; recovery is not a claim that those
prices were repaired in production. An existing browser tab may need a refresh to
load the restored application bundle.

## Cause and missed coverage

The initial adjustment baseline interpreted any historical split as requiring a
complete repair of every stored interval before any chart could read candles.
This affected ordinarily healthy split stocks as well as MNST. Large historical
ranges, missing provider keys, or an unavailable old intraday interval could block
an unrelated daily chart. Normal chart deadlines were shorter than that repair.

The previous PostgreSQL regression seeded one small daily series. The live MNST
simulation also used only captured daily rows. Neither represented a cold rollout
against a database with old history in multiple intervals. The deployment gate
checked service/schema readiness and the backtester universe, but never attempted
to load actual stock candles.

## Blocked row-epoch prototype

The isolated `codex/restore-stock-chart-loading` candidate uses nullable candle
row epochs plus epoch-scoped fetch-window and ingestion evidence. A compact symbol
metadata check establishes the current basis within a total three-second budget,
including retries. It no longer repairs every stored interval before returning a
chart. The normal bounded request fetch, audited persistence, and canonical
reread replace only the required ranges. Epoch/cache and stale-writer barriers
remain in place; publishing metadata alone does not certify old NULL rows.

Established same-epoch database rows remain readable as degraded when initial or
later metadata checks fail. Writes remain guarded. A changed epoch or known
pending state cannot use this fallback. Empty degraded historical pages become
retryable gateway 502 responses without adjustment-pending headers, so metadata
outages cannot silently exhaust chart pagination.

The VM candidate/public cutover checks require actual AAPL daily and MNST
five-minute responses with `X-Candle-Confirmed: true` and nonempty finite candle
arrays. Pending errors, empty arrays, error JSON, and stale HTTP 200 responses
marked unconfirmed/degraded fail the gate even when `/api/ready` is healthy.
Shell regressions cover those failures, and real production probes passed on the
restored runtime. These gates do not resolve the candidate blockers below.

## Rollout blockers

- Raw scanner readers (`selectCandleTails`, `selectSupportResistanceCandleTails`,
  `selectCandleExtremes`, and `selectDailyExtremeWindows`) still bypass candle
  epochs and can mix an obsolete prefix with a newly fetched tail.
- Existing `scanner_metrics` has no epoch transition policy. Metadata publication
  alone does not enqueue a candle-triggered rebuild; filtering future reads is
  insufficient to establish the correctness of already stored metrics.
- Lake batch routes, ProScript screens, and backtests use filtered readers but do
  not initialize/refill every symbol. Legacy NULL rows become unavailable until
  verified replacements exist. Coverage must be measured for the configured
  universe, required intervals, and actual backtest/history depths.
- A recent-tail collector cannot restore deep backtest ranges, all intervals, or
  all-time extrema. A representative migration must prove coverage and read
  latency before and after partial refreshes and metadata outages.
- No browser/DevTools verification has been performed on this candidate. Keep it
  unmerged and undeployed until the migration/consumer issues and real browser
  checks are complete.

## Production rollback validation

- The production rollback succeeded and public readiness was healthy on `c0bebb`.
- Real production Playwright checks: fresh MNST/NVDA/MSFT charts rendered 300 daily
  candles in 1.2–1.4 seconds; all reached Feed live, REST/SSE returned 200, and CDP
  recorded no runtime exceptions, console errors, or failed stock requests.
  Reused-page navigation and an MSFT reload passed. MSFT one-hour API returned 200
  in 0.787 seconds; intraday UI is gated for signed-out visitors.
- [Compact browser evidence](stock-chart-recovery-2026-09-08/browser-recovery.json)
  is retained. These checks confirm rollback availability only. MNST's original
  mixed-basis history remains unresolved on that runtime.

## Candidate validation and limits

- Candidate regression suite: **325 total, 323 passed, 2 skipped**. The optional
  manual `ADJUSTMENT_REPAIR_TEST_DATABASE_URL` suite and host `flock` case were
  skipped; the new `STOCK_ADJUSTMENT_TEST_DATABASE_URL` PostgreSQL suite ran.
- **28 gateway route tests passed**, including empty degraded historical retries,
  readable nonempty degraded history, and authoritative verified empty windows.
- Service **`npm run build` passed**.
- Core lint passed with **zero errors/warnings** for `db.ts`, `gapfill.ts`,
  `stock-adjustments.ts`, `stock-adjustment-types.ts`, and
  `repair-candle-adjustments.ts`; gateway route lint also passed. Backfill/server
  retain **12 baseline errors**: four non-null assertions and eight
  unsafe/misused-promise findings. There were no new lint findings. The gateway
  test file is excluded by the existing typed-lint tsconfig; its tests ran.
- `scripts/tests/deploy-vm.test.sh` passed with the stock-read gates; whitespace
  checks passed.
- **No candidate browser verification.** Production rollback screenshots and CDP
  results must not be presented as evidence that this row-epoch candidate works
  in a migrated production dataset.

No `.env` edits or manual production database rewrites were performed. The
rollback used existing immutable images and retained data. This prototype remains
separate, blocked, and unmerged; it is not a completed fix for the original MNST
history issue.

## Safe source recovery and candidate merge reconciliation

Production recovery PR #380 passed CI and deployed successfully through
[run 34242852811](https://github.com/rabinovich101/ProCharting/actions/runs/34242852811).
Public health and final Playwright/CDP verification confirmed the exact release
`2a7e94652a85ec57a5b47f628ea56ec037dc271f`. Fresh MNST/NVDA/MSFT each loaded 300
daily candles and reached Feed live without browser or stock-request errors.
MSFT reload included 120 extra older candles. The evidence preserves the initial
incorrect exact-300 assertion and its explicit review against the captured
network/canvas and finite, ordered API rows.
[Source recovery evidence](stock-chart-recovery-2026-09-08/browser-source-recovery.json).

This candidate now incorporates that mainline recovery in its commit history
while retaining its complete, blocked adjustment implementation. The merge must
not silently delete unchanged epoch dependencies from the original feature.
PR #381 remains a draft; resolving its Git conflicts does not resolve the
scanner/backtest rollout blockers described above. No candidate code was deployed.

Merge verification: the market-data build and 93 focused gateway/cache/adjustment
tests passed. Independent comparison against pre-merge `5990eec` found no
app/service/package implementation changes, and all required epoch dependencies
remain present. The conflict resolution adds current main to the candidate
history; it does not approve a candidate release.
