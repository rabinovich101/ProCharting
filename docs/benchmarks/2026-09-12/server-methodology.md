# Server monitoring: 12 September 2026

This is the server-side companion to the single-browser chart benchmark. It
observes the deployed application while the browser exercises chart layouts;
it does not generate a concurrent-user workload or change deployment settings.

## Collection

Run these from the repository root before starting the browser benchmark:

```sh
rtk proxy python3 scripts/benchmarks/server-monitor.py --mode discover --output docs/benchmarks/2026-09-12/server-discovery.jsonl
rtk proxy python3 scripts/benchmarks/server-monitor.py --mode details --output docs/benchmarks/2026-09-12/server-details.jsonl
rtk proxy python3 scripts/benchmarks/server-monitor.py --mode query-stats --output docs/benchmarks/2026-09-12/server-query-stats.jsonl
rtk proxy python3 scripts/benchmarks/server-monitor.py --mode sample --interval 10 --duration 2400 --output docs/benchmarks/2026-09-12/server-samples.jsonl
```

Run `query-stats` and `details` again at the end; their output files append
timestamped snapshots. Use a new date directory for the market-hours repeat.
Audit the bounded log window after collection with the actual start/end UTC:

```sh
rtk proxy python3 scripts/benchmarks/server-monitor.py --mode logs --since 2026-09-12T09:40:45Z --until 2026-09-12T10:30:00Z --output docs/benchmarks/2026-09-12/server-log-audit.jsonl
```

The audit rereads at most 20,000 lines per relevant container, emits only counts
and selected event categories/timestamps, and flags possible truncation. It
explicitly counts upstream-fetch failures as well as timeout and rate-limit
patterns. It does not expose raw log lines.

The duration is bounded to two hours, and the minimum sampling interval is five
seconds. Interrupting the local collector closes its SSH session. The collector
creates no files on the server and changes no server configuration.

After collection, produce the offline summary (safe to repeat while collecting):

```sh
rtk proxy python3 scripts/benchmarks/summarize-server-monitor.py docs/benchmarks/2026-09-12 --browser-file browser-candles.jsonl --browser-file browser-final.jsonl --isolated-browser-file browser-indicators.jsonl --isolated-browser-file browser-indicator-profile.jsonl
```

The summary groups server samples by the UTC span of each browser suite and
venue in `browser-candles.jsonl`. Pass `--browser-file <filename>` repeatedly to
include other authoritative runs, as above for the mixed/stock runs in
`browser-final.jsonl`. The initial `browser-results.jsonl` and
`browser-clean.jsonl` were tooling pilots and are excluded from browser suite
correlation. The overall server window still includes those pilots and other
shared-host work. It reports the actual matched sample count.
It does not infer per-pane server percentiles from eight-second browser samples
when the server cadence is ten seconds. Percentiles use the nearest-rank method.
The isolated indicator runs retain filename-qualified labels. If present,
`api-stocks.json` and `api-crypto.json` provide separate API observation windows
and HTTP status counts.

The protected Caddy access log required read-only `sudo` as the `caddy` user;
the supplied password was delivered through the existing SSH prompt channel.
No log permissions or server configuration changed. To repeat its safe audit:

```sh
rtk proxy python3 scripts/benchmarks/server-edge-log-reader.py --since 2026-09-12T09:40:45Z --until 2026-09-12T10:30:00Z --browser-file docs/benchmarks/2026-09-12/browser-candles.jsonl --browser-file docs/benchmarks/2026-09-12/browser-final.jsonl --output docs/benchmarks/2026-09-12/server-edge-audit.jsonl
```

That reader processes at most 16 MiB, removes queries/headers/addresses from
output, retains only known static API paths, and hashes the trusted client
address with a random HMAC key discarded after each snapshot. Compare anonymous
client labels only within one snapshot. Snapshots append; use the last record
for final counts. Success-stream access entries frequently reported zero
duration, so they cannot reliably establish stream start times, concurrent
leases, or accepted opens in the preceding minute. Nonzero stream durations
describe completed stream lifetime, not candle-delivery latency.

The script reads the existing SSH fields in `.env` locally. It supports the
existing `SSH_HOST=ssh <alias>` format and the `SSH_PASSPHARSE` spelling. Literal
unquoted password hashes are preserved. Credentials enter SSH through terminal
prompts, never command arguments or saved artifacts. Existing known-host
verification remains required. No `.env` edits are needed.

The Python standard library is sufficient. Syntax checks covered the local
program and every embedded remote program; a local parser check covered the
command-style host value, literal password hashes, and quoted spaces. Successful
live SSH discovery, sampling, health probes, and statement-statistics reads
provide the integration check.

## Measurements

| Cadence    | Source                                                            | Recorded information                                                                                                             |
| ---------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Start/end  | `docker ps` and selected `docker inspect` fields                  | Release image, uptime, health, restart count, resource limits; whether Redis/lake/scanner configuration is present               |
| Start/end  | Four loopback health/readiness GET requests                       | Status, release/algorithm version, one observed duration per endpoint                                                            |
| 10 seconds | `/proc/stat`, `/proc/meminfo`, load average                       | Host CPU utilization, I/O wait, steal, available RAM, swap                                                                       |
| 10 seconds | `docker stats --no-stream`                                        | Container CPU, memory, process count, network and block-I/O counters                                                             |
| 10 seconds | `ss -Htan`, aggregated before output                              | Connection state/count for application, lake, scanner, PostgreSQL, and Redis ports                                               |
| 30 seconds | PostgreSQL statistics views                                       | Aggregate transactions, buffer reads/hits, row operations, temporary bytes, deadlocks, connections and wait categories           |
| 30 seconds | Bounded application/lake/scanner log windows                      | Counts of error, warning, timeout, rate-limit and provider/cache mentions; recognizable HTTP statuses and structured event names |
| Start/end  | Top 120 `pg_stat_statements` entries by cumulative execution time | Normalized query ID, relation names, call/time/block counters; no SQL text or literal values                                     |

Host CPU is a percentage of all three logical CPUs. Docker CPU is expressed per
logical CPU: 100% is one core, and 300% would consume this entire host. Docker
memory is the CLI's working-set-style metric; it is not directly equivalent to
process RSS or total memory accounting.

Records use server UTC. Browser records use UTC on the local machine; the two
clocks agreed when checked. Each sample timestamp is emitted after collection,
and `collection_ms` describes that collection window. The CPU value is averaged
between `/proc/stat` reads. Short spikes can fall between Docker samples.
Thirty-second log/statistics windows can cross browser scenario boundaries.
TCP counts describe the host network namespace and include proxy connections;
they omit connections confined to container namespaces. They are not a count
of SSE subscriptions. PostgreSQL connection totals come from its own views.

## Initial observed deployment

- Ubuntu 24.04.4 LTS; three logical CPUs; 15.25 GiB RAM; 3.07 GiB swap.
- App health and readiness reported release
  `0dd93dc0ac1bfeb40c6aaf53227a3687b8e0eb2a`.
- The healthy market-data lake and Python runner used release
  `d7d13b3e88fd45b104fd8a165bede13dd62f97af`; the scanner used
  `2a7e94652a85ec57a5b47f628ea56ec037dc271f` and algorithm `scanner-v7`.
- The app had Redis unconfigured and lake/scanner URLs configured.
- App, lake, scanner and PostgreSQL had no explicit Docker CPU/memory limits.
  The Python runner was limited to 0.5 CPU and 128 MiB.
- At discovery, the scanner had one historical restart and auth had two.
  These counts predate the benchmark and are not benchmark failures.

## Interpretation limits

This measures one browser on a shared production VM. Other users, scheduled
scanner work, deployment activity, health checks and this collector can affect
the same counters. There is no per-browser trace ID connecting a request to a
database query. A concurrent increase is evidence for investigation, not causal
attribution by itself.

The collector adds work: Docker's one-shot statistics collection takes roughly
two seconds elapsed per sample, and PostgreSQL receives two small metadata
queries every thirty seconds. Its overhead is not independently calibrated.
No caches are cleared, no database contents are scanned, no query plan is
executed, and no services are restarted.

Database and statement counters are cumulative. Use differences between
timestamped snapshots; never attribute historical totals to this session.
Statement snapshots include only the top 120 entries, so their differences may
omit less expensive/new entries. PostgreSQL buffer reads are not necessarily
physical disk reads because the OS can cache those blocks. A buffer hit ratio
alone cannot establish a storage bottleneck.

Empty container-error summaries do not prove error-free requests: those logs
missed the HTTP 429/502 responses later found in Caddy's access log. The edge
audit supplies per-route status and duration distributions; it still cannot
identify the precise admission-rejection reason or provide reliable provider/
cache hit counters. No Redis metrics were available because the app did not
configure Redis. Health durations are individual observations, not percentiles.

Market closure means stock history/loading/layout interactions are meaningful,
but active stock streaming and market-open demand require a future repeat.

## Caddy cancellation characterization and cleanup

`scripts/tests/caddy-sse-cancellation.test.mjs` compares the production negative
flush setting with automatic SSE flushing on loopback, using a quiet streaming
body and a two-second delayed-header response. Run it with a matching Caddy
binary as its first argument and an optional JSON output path as its second.
The official v2.11.4 macOS ARM64 binary was verified against its published
SHA-512 checksum; provenance is in `server-caddy-binary.json`.

All four cases canceled promptly. The negative-flush retention hypothesis was
not reproduced, including before headers. The production template was restored
unchanged. This fixture excludes Cloudflare and Next.js, so it does not settle
the complete deployed cancellation path. The temporary binary, archive, test
servers, configurations and logs were removed. Both remote samplers ended
normally, the second at 10:30:06 UTC; all collector SSH sessions closed.
