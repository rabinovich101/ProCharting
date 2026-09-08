# Stock chart availability incident — 2026-09-08

## Impact and recovery

PR #378 (`f02ad114`) deployed at approximately 14:07 UTC. AAPL, MSFT, and
MNST confirmed candle requests failed around the gateway's 14-second deadline.
The live AAPL page showed “Stock history is being adjusted. Retry shortly.”
Crypto remained available; UBER, which has no splits, eventually returned data.
`/api/ready` reported all services healthy despite these failed stock reads.

The existing Deploy VM [rollback run 34237853376](https://github.com/rabinovich101/ProCharting/actions/runs/34237853376)
restored `c0bebb6475013e82b6761fdf7b8f1f9867f8c0f8`; cutover completed around
14:23:25 UTC and the workflow succeeded. The in-progress theme deployment
[34237251103](https://github.com/rabinovich101/ProCharting/actions/runs/34237251103)
was cancelled because it included the same faulty stock implementation.

Real Playwright sessions after rollback rendered 300 daily candles each for MNST,
NVDA, and MSFT in 1.2–1.4 seconds and reached Feed live. REST/SSE requests returned
200, with no CDP runtime exceptions, console errors, or failed stock requests.
Reused-page navigation and MSFT reload also passed. A direct MSFT one-hour request
returned 200 in 0.787 seconds; intraday UI requires a signed-in account.
[Compact browser evidence](stock-chart-recovery-2026-09-08/browser-recovery.json).

The original MNST split discontinuity remains visible on the restored release.
Restored loading is not a claim that historical prices have been repaired. Tabs
with the failed release's bundle may require one refresh.

## Cause and missed coverage

The first adjustment baseline required complete repair of every stored interval
for any stock with a past split. An unavailable old minute range could block an
unrelated daily chart. Large histories could take minutes, far beyond the chart
request deadline; unavailable provider timestamps could prevent completion.

The earlier PostgreSQL and MNST provider checks used small daily-only histories.
They missed realistic pre-existing daily plus minute history during initial
rollout. Deployment checked service/schema health and backtester universe, but
did not request an actual stock candle series.

## Safe source recovery

The recovery branch reverts PR #378's stock runtime and tests to the exact
`c0bebb` baseline. The user's later layout-theme fix remains intact. Applied
migration 029 stays in migration history; the restored runtime ignores its
unused metadata, avoiding a destructive schema rollback. Original MNST QA data
is retained with a superseded deployment assessment.

Candidate and public deployment gates now require confirmed AAPL daily and MNST
five-minute responses with nonempty arrays of finite OHLCV values and
`X-Candle-Confirmed: true`. Pending HTTP errors, stale display-only snapshots,
empty arrays, and error JSON fail the gate. These checks run before app
traffic moves and after cutover. The lake is a shared service replaced earlier
in deployment: the new probes detect bad reads but do not provide an automatic
backend rollback or make incompatible service changes safe.

## Replacement candidate is not approved for release

`codex/restore-stock-chart-loading` contains an isolated, unmerged prototype:
metadata checks have a three-second total deadline, bounded fetched rows receive
adjustment epochs, and stale writes, cooldowns, and fetch claims are isolated.
Its real-PostgreSQL tests exercise cold daily loading with unavailable old minute
history, late metadata outages, and interrupted initial baselines.

That design would invalidate legacy stock rows for batch/backtest reads before
background coverage is rebuilt. Scanner SQL also reads the raw lake, so partial
refills could mix epochs. A tail-only refresh of roughly 500 calendar days cannot
certify long-history scanner/SNR/backtest coverage. These are release blockers;
the candidate must not be merged or deployed until its rollout and all shared
readers are corrected and verified. Candidate test passes do not establish that
it is safe to deploy.

## Validation

- Recovery market-data build passed; 300 service tests passed, one existing
  host-dependent flock test skipped.
- Complete deployment shell suite passed, including actual-stock gate failures.
- Independent comparison against `c0bebb` confirmed that app/services/packages
  differ only in the two previously approved layout-theme CSS removals.
- Gateway, SSE, snapshot, response-authority, preflight, and release-contract
  checks: 77 tests passed. The test command points `NODE_PATH` at Next's bundled
  dependencies so its existing `client-only` import resolves in standalone Node.
- Candidate service: 323 passed, two skipped; the new PostgreSQL recovery suite
  ran, but the separate manual repair PostgreSQL integration was not enabled.
- No `.env` edits or manual production database rewrites. Task-owned PostgreSQL
  and browser artifacts are cleaned after validation; compact evidence remains.
