# Scanner recovery — September 21, 2026

## Failure and cause

The signed-in production scanner remained on “Loading market data” for an unfiltered
Stocks scan. A direct scanner service request failed after 10 seconds; database
base-row queries ran for 73–89 seconds and later requests timed out acquiring pool
connections. PostgreSQL was waiting for disk/WAL writes, not a blocking SQL lock.

Production PostgreSQL is on a rotating Seagate disk. Samples showed 100% disk
utilization, 268–694 ms write waits and 54–65% CPU I/O wait. Space and SMART checks did
not show an exhausted filesystem or a current disk fault.

The fundamentals refresh was the dominant measured writer: 6.64 GB WAL across 246
calls, about 71% of global WAL. Its 13,556-row table occupied 604 MB of heap, with
roughly 477,000 dead tuples. Recent refreshes took 46–139 seconds. A provider
comparison found 94.23% unchanged content, but every returned symbol still requires
an accurate verification timestamp. Replacing per-symbol freshness with a global
successful-run timestamp would incorrectly freshen omitted symbols.

The four secondary fundamentals indexes have no repository SQL consumers. Reads
join by symbol; filtering and sorting happen in `scanner-core`. Removing these
indexes and reserving heap space reduces refresh writes without changing the scan
or freshness contract. The investigation does not establish that the recent
data-quality change was the sole source of disk pressure.

## PostgreSQL experiment

An isolated PostgreSQL 17 database ran the real `upsertFundamentals` function over
1,000 representative rows, with five committed full-table refreshes per scenario.
Measurements exclude fixture setup and use the WAL position and PostgreSQL HOT
update counters. Every returned symbol's freshness timestamp advanced.

| Workload                                           | Original WAL | New layout WAL | Reduction |
| -------------------------------------------------- | -----------: | -------------: | --------: |
| 6% change unindexed values; all timestamps advance |     6.016 MB |       0.756 MB |     87.4% |
| Every market-cap value changes                     |     6.124 MB |       1.313 MB |     78.6% |

The new layout achieved 5,000/5,000 HOT updates in both scenarios. Heap size stayed
at 1.368 MB and the primary index at 49 KB. Fillfactor 70 achieved about 80% HOT
updates and allowed heap growth; fillfactor 50 held one full replacement generation.
These are local workload measurements, not a production latency claim.

## Verification

- Baseline scanner service suites: 72 passed, one PostgreSQL test initially skipped.
  The real database API-pool test was then enabled and passed.
- Playwright: scanner rail entry and structured, legacy and HTML error cases passed
  (four cases). Fixtures provide authentication and scanner responses.
- Chromium DevTools Protocol: the pool-isolation check held four background
  connections and observed HTTP 200, 503, 200 across leadership transitions, with
  zero runtime exceptions.
- Browser traces contained no page errors. Account-fixture HTTP 401 responses and
  missing external symbol-logo HTTP 404 responses were recorded separately.

- Final focused scanner tests, the scanner TypeScript build and migration-runner shell
  tests passed. The new PostgreSQL migration/freshness regression and scoped ESLint
  check passed. The existing CI YAML already fails the repository-wide formatter;
  no unrelated formatting was changed.

The user-supplied deployment log for `d3d971b` shows that traffic was never switched:
scanner and market-data dependency checks timed out, then real AAPL/MNST candle
checks failed on both the proposed release and rollback. A green `/api/ready` was
not sufficient evidence of usable candle reads. Recovery verification therefore
includes real scanner and candle requests.

Production repair completed at 14:06 UTC on September 21. The final checksum matched
exactly across 13,401 rows, including every field and freshness timestamp:
`3000c70aa2cc5017ee4a85f496e00630`. Total fundamentals storage fell from about
651 MB to 33,751,040 bytes; after recurring refreshes it remained 33,800,192 bytes.

Three actual fundamentals refreshes completed in 21.70, 15.82 and 5.41 seconds.
The last refreshed 11,344 rows with 100% HOT updates. Warm scanner requests returned
HTTP 200 with 20 rows in 3.66, 3.64 and 2.49 seconds. AAPL daily and MNST five-minute
requests through the active app returned valid confirmed candles. Both original
scanner and data-quality containers were running and healthy at 14:09:58 UTC.
Autovacuum was restored to its original unset option; only fillfactor 50 remained.
A final disk sample showed 38 ms write waits and 71% utilization, down from the
incident samples; these are short observations, not a sustained capacity guarantee.

## Live browser verification

Playwright opened `/scanner` in a disposable Chromium account fixture, connected
through the local Next.js API and an owned SSH tunnel to the production scanner.
Scanner rows were not mocked. The initial scan returned 100 rows from 13,141 symbols
in 6.10 seconds. Searching AAPL returned exactly one visible Apple row in 4.76
seconds; clearing search restored 100 rows in 4.59 seconds. All three responses
were HTTP 200. Screenshots showed the populated table, AAPL result and restored
table. Chromium DevTools and the inspected trace recorded no runtime exceptions.

The local fixture returned an expected saved-preset storage 401 and two indicator
catalog 503 responses because those separate local services were not configured.
This check proves live scanner loading and symbol search, not login, account sync
or indicator catalog availability. Four existing mocked Playwright cases separately
cover rail entry and scanner error rendering. Raw screenshots and traces were
removed after inspection; their result is preserved here.

## Recovery procedure

After automated deployment finished, the bounded maintenance stopped the exact
original scanner and data-quality containers. Lingering client backends were
terminated only after matching their stopped container IP, PID and backend start.
Ordinary fundamentals autovacuum was cancelled using the database superuser,
excluding wraparound vacuum. Autovacuum was temporarily disabled on this table.

Migration 039 used a 5-second lock timeout and 30-second statement timeout.
`VACUUM (FULL, ANALYZE) public.scanner_fundamentals` used a 5-second lock timeout
and 180-second statement timeout; it completed in 50.7 seconds. The original
autovacuum option was restored before restarting both original containers.
Content and freshness checksums matched before and after the rewrite.

Earlier lock-timeout attempts rolled back safely and restored the scanner.
The final coordinated pause prevented a new data-quality reader from blocking
the exclusive table lock. No unrelated backends or tables were changed.

The heap rewrite is deliberately absent from migrations: deployments replay a
migration phase when its fingerprint changes. Configuration and instruction files
were not modified during this recovery.
