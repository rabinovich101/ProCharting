# Server findings

The stock stream failures occurred with substantial VM CPU and memory headroom.
Increasing server size is not supported as the primary remedy by this run.
The strongest operational findings are repeated stream admission failures,
crypto asset-detail failures, and missing rejection-reason telemetry.

## Scope and resource observations

The sampler recorded 296 observations from 09:40:47 through 10:29:58 UTC on
12 September 2026. Two sequential collectors completed normally; they did not
overlap. The whole window includes harness pilots and shared-host background
work. Authoritative browser suites, isolated indicator runs, and API sweeps are
separately correlated in [server-summary.json](server-summary.json).

| Whole observation window                       | Result                                         |
| ---------------------------------------------- | ---------------------------------------------- |
| Host CPU, median / p95 / maximum               | 12.20% / 16.77% / 38.33% of three logical CPUs |
| I/O wait, median / p95 / maximum               | 1.14% / 10.82% / 17.18%                        |
| Available memory, minimum                      | 12,642 MiB                                     |
| Swap used                                      | 0 throughout                                   |
| PostgreSQL connections                         | 28–32                                          |
| PostgreSQL rollback / deadlock counter changes | 0 / 0                                          |

I/O wait had transient peaks and should be investigated with request/query
traces if storage-related latency persists. These observations do not establish
multi-user capacity. In particular, mixed/unique stock rendering measurements
must not be interpreted as healthy live-feed performance after their streams
failed to reconcile.

The isolated stock history sweep had 99/99 HTTP 200 responses; matched server
CPU had a 15.33% median and 19.16% maximum. The isolated crypto history sweep had
66/66 HTTP 200 responses; matched CPU had a 12.09% median and 16.80% maximum.
Those sweeps were sequential and separate from browser traffic.

## Failures visible at the edge

The final [edge audit](server-edge-audit.jsonl) covers 09:40:45–10:30:00 UTC.
All failures below occurred after the first authoritative browser scenario.
The same pseudonymous client generated these errors within the final snapshot;
neither client addresses nor request query strings were saved.

| Endpoint and UTC window                 | Observed failures                            |
| --------------------------------------- | -------------------------------------------- |
| `/api/stocks/stream`, 10:03:51–10:03:52 | 4 HTTP 429 during mixed-stock setup          |
| `/api/stocks/stream`, 10:08:09–10:08:16 | 11 HTTP 429 during unique-stock setup        |
| `/api/stocks/stream`, 10:16:50–10:16:56 | 26 HTTP 429 in the fresh-launch reproduction |
| `/api/asset-details`, 10:06:02–10:07:43 | 55 HTTP 502 during unique-crypto testing     |

The full edge window contains 427 `/api/stocks` history responses, all HTTP 200.
Container logs alone missed the HTTP rejections. The bounded
[lake log audit](server-log-audit.jsonl) found one separate upstream `1w` fetch
timeout at 10:02:28.362642385 UTC; its originating client/series is unresolved.
No raw server logs were saved.

## Admission and cancellation

The deployment configures `cf-connecting-ip` as its trusted client header.
Caddy listens on loopback and trusts private proxies; it does not explicitly
overwrite this header. Cloudflare supplies it on the intended tunnel path.
The application has Redis unconfigured and uses its process-local admission
state. Stock SSE admission permits six concurrent streams per address and
60 accepted opens per minute, with a 15-minute lease and 14-minute response
deadline. Unknown addresses bypass this particular limit; this was not an
accidental global `unknown` bucket.

Both admission limits return the same rejection and headers. Successful Caddy
stream entries often report zero duration: 35 of 40 successes in the final
window. There are zero completed-success entries in the minute preceding the
fresh-launch attempt, but this is **not** proof of zero accepted opens or zero
active leases. The edge logs cannot distinguish the six-lease ceiling from the
60-open window. Record rejection reason, active leases, accepted opens and
release reason before claiming that distinction.

Live Caddy sets `flush_interval -1`. Its documentation made cancellation a
reasonable hypothesis, but the actual v2.11.4 loopback test did not reproduce
retention. With and without negative flushing, backend cancellation was under
one millisecond both after an SSE event and before delayed headers. See the
[four-case result](server-caddy-disconnect-test.json). The fixture excludes
Cloudflare and Next.js. The unproven proxy change was withdrawn; there is no
infrastructure file diff and no production configuration change.

## Database work and next steps

Statement differences from 09:43:32 to 10:32:01 UTC show the scanner fundamentals
upsert affected 11,277 rows per call, ran 45 times, averaged 544.58 ms, and wrote
375.3 MB of temporary blocks. This bulk background job dominated the captured
statement execution total, but consumed only 24.5 seconds across the window.
It is a workload-isolation/efficiency lead, not a proven cause of chart errors.
Observed frequently used candle-read variants averaged 0.57 ms and 4.17 ms.
The top-120 statement snapshots can omit other/new queries.

Prioritize an observable, end-to-end stream lifecycle: batch subscription-set
changes, make disconnect/release behavior measurable, and honor retry timing
instead of repeated immediate opens after rejection. Reproduce this through
Cloudflare, Caddy and Next.js before changing lease limits or cancellation
behavior. Investigate the crypto asset-details route independently. Add bounded
request/query tracing and backend/provider timings before choosing caching,
worker isolation or database changes. The current single VM has no explicit
CPU/memory limits for the app, lake, scanner or database; only the Python runner
is bounded. Define workload budgets and validate concurrency in a separate
staging capacity test.
