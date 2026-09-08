# Late stock deployment failure and recovery — 2026-09-08

## Observed failure

[Deploy VM run 34246635362](https://github.com/rabinovich101/ProCharting/actions/runs/34246635362)
released `5c05affd35a9dc561cf8a1d689306cbfdb5e435f`, the merge of PR #381.
That row-epoch candidate had been explicitly documented as blocked because its
legacy-history transition was not safe for scanner and backtest consumers.
Resolving its Git conflicts did not remove those release blockers.

The user supplied the deployment output. Migration 030 applied; the pre-market
phase reran earlier migrations, including migration 021, which enqueued 13,076
scanner series. The new app passed three readiness samples and initial confirmed
stock reads. Caddy switched to the green app, the public cutover check passed,
and the previous blue app was stopped after 90 seconds.

Only afterward did the final public probes repeatedly fail for MNST five-minute
and AAPL daily candles. The run ended unsuccessfully while the new release stayed
live. The app readiness response reported market-data unreachable by timeout,
although Docker still marked the lake healthy. The lake log showed repeated 502
candle responses, often taking about 5–9 seconds, and `pg-pool` connection-acquisition
timeouts in candle and backtest work. Scanner health/fundamentals/snapshot work
also reported connection-acquisition timeouts.

A later live AAPL body request returned HTTP 200 in 5.77 seconds; a separate
header probe also confirmed a fresh response. Thus the observations did not show
that every request remained permanently blocked. It was an
unstable failed rollout. The supplied log does not establish whether database
locks, expensive queries, CPU/disk pressure, or a leaked transaction caused the
pool waits. A short read-only SSH attempt timed out; live PostgreSQL wait/lock
telemetry from the failing release was not captured. Do not describe the evidence
as a proven connection leak or a PostgreSQL connection-limit failure.

## Emergency recovery

[Rollback run 34248958263](https://github.com/rabinovich101/ProCharting/actions/runs/34248958263)
succeeded using the existing immutable image tag for
`2a7e94652a85ec57a5b47f628ea56ec037dc271f`. Public health confirmed that exact SHA.
No `.env` edits or manual production data rewrites were performed. Real
Playwright/CDP checks at 16:12:47–16:13:14 UTC confirmed the exact release before
and after fresh MNST/AAPL/MSFT charts and an MSFT reload. All four loaded 300
daily candles, reached Feed live, returned REST/SSE 200, and had finite, ordered
REST data with no console/runtime/stock-request errors. Fresh charts rendered in
1.38–1.57 seconds; reload took 527 ms. Screenshots were inspected and isolated
contexts closed. [Compact recovery evidence](stock-deployment-recovery-2026-09-08/emergency-rollback-results.json).

The source fix reverts PR #381's runtime to that proven release. Applied
migration 030 remains in migration history: the old runtime ignores the extra
epoch columns and no schema/data rollback is attempted. Original MNST split
price discontinuities remain unresolved; this recovery does not certify them.

## Deployment lifecycle correction

The previous app and its exact pre-cutover Caddy configuration must remain
available through the drain period and final consecutive public checks. A failed
stock read must trigger failback before the previous app is retired or successful
release state is written.

Because the lake and scanner are shared services updated before app cutover,
app-only failback is insufficient. Capture the actual live release tag before
any shared-service replacement. On subsequent deployment failure, restore that
release's app and service images through the existing rollback path. Recovery
must disable migrations and must not recursively invoke itself if it fails.
The original deployment still returns failure so recovery cannot hide it.

These changes provide bounded binary/service recovery; they do not make
incompatible or destructive database migrations reversible. The existing
requirement for schema compatibility with the previous app remains in force.

## Validation

The complete deployment shell suite passes the observed initial-success/late-failure
sequence, failure before app launch after shared replacement, post-service
migration failure, SIGTERM with preserved exit 143, unsuccessful one-attempt
recovery, invalid live release tags, and invalid probe counts before mutation.
Related scanner rollout-order, Caddy setup/routing, and Supabase migration suites
passed. Syntax and whitespace checks passed. Independent review covered actual
prior-tag selection, retained app/config, service restoration, migration and
recursion guards, and failure status. Hard-kill recovery cannot be guaranteed.

An independent local PostgreSQL stress check used 550,000 legacy candles,
market-data pool size 4, real candle revision/scanner queue/period triggers, and
100 parallel bounded writes plus canonical reads. Ten-bar tasks finished in 187 ms;
500-bar tasks (50,000 audited replacements) finished in 2.288 seconds, with zero
failures and all four connections returned idle. Source tracing also found no
nested pool acquisition while the stock transaction holds its client. These
checks did not reproduce the production failure; they do not model the 13,076-row
scanner requeue, production proxy/pool settings, or host CPU/disk load.

Before any future row-epoch release, measure shared-load behavior against the
same legacy data with scanner workers active, pool wait counts, PostgreSQL wait
events/blockers, and per-query timing. Existing epoch tags left by the interrupted
deployment cannot be blindly trusted after an old runtime has written those rows.
The candidate's scanner/backtest coverage transition remains a release blocker.

Source delivery and final deployment status are recorded in the task checklist.

## Delivery

The documentation conflicts in PR #382 were resolved against current main, and
the source/runtime recovery was included in that same PR to prevent a
documentation-only merge from redeploying the failed candidate. Local checks and
independent review are complete; GitHub confirms the branch is mergeable.
The emergency rollback is verified above. Final source-release CI and deployment
results are tracked on [PR #382](https://github.com/rabinovich101/ProCharting/pull/382).
