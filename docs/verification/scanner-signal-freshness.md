# Scanner strategy signal freshness

Checked on 2026-10-05 as the follow-up to the
[published Boris 50/150 comparison](boris-50-150-scanner-parity.md).

## Correction

Strategy filters now measure signal age against the scan time. Both daily and weekly filters
use the inclusive window `[scan time - N * 24 hours, scan time]`. A marker also cannot exceed
its row's snapshot timestamp. Invalid timestamps and future markers do not match.

The shared evaluator receives a single clock value for every filtering pass in a service scan.
The app executor captures its own request clock before loading providers and uses it for final
filtering. No request parameter can override this clock. Saved screens retain their day count;
each new request evaluates that count against the current time.

Snapshot caches contain marker timestamps, not date-window results. Filtering them again makes
events expire without a candle update, snapshot rebuild, new cache key, or symbol blacklist.
This change does not establish listing status or reject every stock with an old quote. A genuine
recent event can still match through a weekend or market holiday.

## Local verification

- Shared signal assertions cover daily/weekly windows, exact inclusive boundaries and the next
  millisecond, inactive rows, invalid/future markers, snapshot bounds, and recent events without
  a new quote. Bulk filtering and pagination use the injected clock.
- Scanner service: 78 tests pass. New daily/weekly cases retain cached rows while advancing the
  clock across the boundary, reject the expired event on a strict request, read the clock once
  per request, and require no signal recomputation.
- General scanner query assertions and 57 scanner tests pass; 18 export and 11 MCP tests pass.
- Scanner service, scanner-core and app TypeScript checks and scoped lint pass. Independent
  review found no actionable issues in timestamp validation, clock propagation or cache expiry.
- Eight Playwright strategy tests pass. Two new cases exercise the real Strategies UI using the
  shared evaluator over fixture timestamps: unfiltered TWTR/SIVB/AAPL/MSFT, 30 days yields AAPL,
  45 days yields AAPL/MSFT, and reopening the saved screen 31 days later yields AAPL again.
- CDP recorded four successful scanner responses per freshness case, with no console errors,
  runtime exceptions, HTTP failures, or transport failures. Four screenshots and two traces
  were inspected. Browser authentication, marker rows, indicator responses and account storage
  are fixtures; this does not prove real account synchronization or live marker computation.
- Browser outputs and the owned Next build directory were removed. Port 3100 is free, the app
  tsconfig is unchanged, and textual proof remains in `.cache/verification/scanner-signal-freshness/`.

## Production baseline and release checks

Before this follow-up, PR #585's VM deployment
[run 37342371088](https://github.com/rabinovich101/ProCharting/actions/runs/37342371088) failed in
the app build before rollout. Successful main CI did not establish deployment. At approximately
16:45 UTC, the app reported SHA `dfd311c872acafcac9f67e079f2645731418afec`; the scanner still ran
`6a1c5641bb49f7615ebd7075614bab56cb2b4c4f` and returned legacy `PSOK@` values.

The live daily 30-day scans still returned 584 buy matches (including TWTR's 2022-10-27 event)
and 3,921 sell matches (including SIVB's 2023-03-07 event). These are before-deployment counts,
not results from the corrected implementation.

Release verification must identify the running app and scanner versions, observe `PSOK2@`
recomputation, and check daily/weekly buy/sell coverage and recent results. The deployment and
live verification receipt is recorded on the delivery pull request and in the local textual
proof directory. Local tests alone do not establish successful rollout or a completed sweep.

## Deployment and worker follow-up

PR #587 merged as `a147b8c161361c9102a53558cf90167746733285` and its
[VM deployment](https://github.com/rabinovich101/ProCharting/actions/runs/37344719209) succeeded
at 17:07 UTC. The running app and scanner were verified on that revision. The later font-only
release `d12409e8` includes it. Normal daily/weekly scans registered both recalculation sweeps.
Recalculated daily HIMS, GNRC and CWCO markers matched the published source on both sides.

The full rebuild exposed a separate worker failure. With the default six connections, HTTP
reserves two and the worker leadership session occupies one. Four snapshot units each submit
several reads into the remaining three connections. Production had slow candle reads holding
all three while queued queries failed pg-pool's ten-second acquisition timeout. Its exact error
was `timeout exceeded when trying to connect`. This was confirmed against pg-pool's queue timer,
the live pool configuration and database activity. The first failed read also caused
`Promise.all` to reject while sibling SQL was still running.

The follow-up limits background query dispatch to the available connections using a FIFO and
waits for every started snapshot read to settle before releasing a failed unit. It retains the
existing connection budget, actual connection timeout, separate HTTP pool, and leadership slot.
It does not shorten the history required by other scanner metrics.

For verification, six existing unleased queue entries were moved ahead by changing only their
enqueue timestamps: TWTR/SIVB daily and ORCL/BITO/NVDA/IREN weekly. No candles, computed values,
leases, attempts or configuration were edited. Their next normal-worker attempts exposed the
same acquisition failure, so absence from scan results at that point was not counted as proof.
Final sample results and remaining coverage must be recorded after the worker fix deploys.

Worker verification: 42 focused admission, database-pool and snapshot-worker tests passed with
no skips, including a disposable PostgreSQL 17 instance. The saturation regression reserves a
leadership connection, shortens only the test pool's acquisition timer to 25 ms, and completes
four 75 ms queries without a queued query entering pg-pool early. API queries remain available.
The separate six-test PostgreSQL/CDP run passed; browser health statuses followed leadership
through 200/503/200 with no runtime exceptions while background connections were occupied.
Scanner TypeScript and scoped lint passed.

All eight strategy Playwright cases passed again after the worker correction. Daily/weekly
CDP fixtures each recorded five successful scanner responses and no console, runtime, HTTP or
transport failures. Screenshots were inspected. Independent review found no actionable issues.
These fixtures establish strategy UI behavior; the PostgreSQL tests establish query admission.
