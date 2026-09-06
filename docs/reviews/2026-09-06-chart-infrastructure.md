# Chart loading infrastructure audit — 2026-09-06

Read-only production/Proxmox audit, sampled approximately 15:21–15:35 UTC. No service restarts, configuration writes, migrations, cache flushes, load tests, or production mutations were performed. SSH secrets were never printed.

## Findings that explain latency

1. **General web serving is fast; history requests have a long tail.** Direct app health took 3.63 ms; through Caddy 3.99 ms. Market-data health 8.09 ms; scanner health 1.61 ms. One fresh public HTTPS health request took 348 ms total (DNS 2 ms, TLS complete 142 ms, TTFB 342 ms). This does not support replacing Caddy or adopting Kubernetes as the immediate chart-speed fix.
2. **Database pool acquisition timeouts occurred during the observed slow stock-history burst.** Market-data logs at 14:20–14:28 UTC contain `timeout exceeded when trying to connect`. Backtest worker stack traces identify `pg-pool/index.js:45:11`, reached from `finalizeExpiredCancelledRuns` and `claimBacktestRun`. Logs label some failures as `upstream fetch failed`, but that label alone is not proof Yahoo HTTP caused the delay. Four or more worker iterations experienced the same pool timeout. Current market-data pool max is 4 and acquisition timeout is 5 seconds, shared by HTTP, background backtesting, screen requests, and ingestion.
3. **Indexed opening reads are fast in the current quiet/warm state.** The actual deployed `selectLatestCandles` was imported and its SQL intercepted for `EXPLAIN (ANALYZE, BUFFERS)` within a read-only transaction, using one extra database connection and a 3-second statement timeout. AAPL latest 520 daily rows: 0.503 ms execution; 1-minute rows: 1.168 ms; hourly rows: 3.544 ms. All use the primary-key backward index scan; intraday canonical filtering is included. Planning adds 0.49–0.70 ms. These are bounded warm measurements; PostgreSQL buffer misses can still hit the OS page cache. No caches were dropped, and these are not concurrency or cold-disk benchmarks.
4. **No nested connection checkout/self-starvation was found in the inspected claim or period-persistence paths.** Current task code and deployed c00cb7ce compiled code both claim fetch windows with a single atomic `pool.query` UPSERT. No connection remains checked out during external fetch. Weekly/monthly persistence checks out one client, passes that same client through advisory lock, validation, delete/upsert and commit, and releases in `finally`. Backtest selected-run admission follows the same single-client pattern. Pool starvation is observed; its exact concurrent blockers cannot be reconstructed from the retained log lines, so neither a connection leak nor backtest work alone is established.
5. **The durable database is on rotating storage, with small PostgreSQL cache settings, while scanner analytics share its resources.** This creates a clear risk for cold queries, writes, and concurrent foreground/background workloads. It does not explain all startup delay when the exact opening query finishes in milliseconds.

## Observed API latency and modes

Last 5,000 Caddy access records covered approximately 12:43–15:30 UTC. The stock sample contains 83 requests, including six 502 responses. Several worst requests are clustered around ANET at 14:22–14:24 UTC and may include synthetic/manual test traffic. Do not call this a representative real-user SLO. The table uses nearest-rank p95; for small groups p95 is the maximum.

| Interval | Limit | Mode            |   N | p50 ms |  p95 ms | Status          |
| -------- | ----: | --------------- | --: | -----: | ------: | --------------- |
| 1d       |   520 | confirm         |  11 |   52.2 | 14005.6 | 200: 11         |
| 1d       |  1000 | confirm         |   7 |   20.6 |   877.2 | 200: 7          |
| 1d       |   400 | partial         |   8 |   55.2 |  1505.9 | 200: 8          |
| 1d       |   400 | confirm         |   6 | 3805.7 | 12661.6 | 200: 6          |
| 1d       |   120 | default/history |  16 | 1912.4 | 14009.7 | 200: 14, 502: 2 |
| 1d       |   642 | confirm         |   3 |  700.1 |  7320.6 | 200: 3          |
| 1w       |   400 | confirm         |   7 |  203.1 | 10980.3 | 502: 1, 200: 6  |
| 1w       |   400 | partial         |   4 |   14.9 | 14006.7 | 502: 1, 200: 3  |
| 1d       |   300 | partial         |   3 |  933.3 |  1516.0 | 200: 3          |
| 1w       |   120 | default/history |  13 |  334.6 | 14009.7 | 502: 2, 200: 11 |
| 1d       |   640 | confirm         |   1 |   19.0 |    19.0 | 200: 1          |
| 1w       |   520 | confirm         |   2 |   25.7 |    34.9 | 200: 2          |
| 1w       |  1000 | confirm         |   2 |   64.8 |    92.3 | 200: 2          |

Slow examples: ANET daily historical limit 120 with endTime in 2024 took 14.010 seconds and returned 502; ANET weekly historical limit 120 with endTime in 2019 took 14.003–14.010 seconds and returned 502; ANET daily confirm 400 reached 12.662 seconds but returned 200; HPQ daily confirm 520 reached 14.006 seconds but returned 200. Daily partial 400 median is 55 ms versus confirm 400 3.806 seconds, supporting fast cached paint followed by confirmation. Weekly partial 400 had one 14-second failure, so partial mode cannot eliminate empty-cache/contended backend cases.

Other retained Caddy groups: `/api/binance` n=13 median 338 ms and maximum 434 ms, all 200; `/api/scanner` n=19 median 9.925 seconds, maximum 20.011 seconds and six 502s; `/api/health` n=10 median 5.8 ms and homepage n=16 median 25.3 ms. Long `/api/stocks/stream` durations describe persistent SSE lifetimes, not request latency.

## Operational topology and capacity

- Public path: Cloudflare edge/Tunnel → loopback Caddy:3000 → Docker blue/green app slot. Active app was `procharts-app-blue`, port3001, image a8874a9d, healthy, zero restarts. Scanner same release; market-data/python runner were c00cb7ce, healthy. PM2 service still exists but the serving app is Docker.
- App → market-data/scanner uses private Docker network; both data services connect directly to `supabase-db:5432`, avoiding the public network and Supavisor on this path. Supabase services are colocated. API and their workers share the same service process/VM; Kubernetes manifests separate API/worker deployments but are not the active environment.
- VM102: 3 vCPU, 16,000 MB assigned, QEMU/KVM, CPU model x86-64-v2-AES. Available memory about 12.6 GiB, zero swap use, no memory pressure. Four-second sample showed roughly73–92% CPU idle. This is a quiet snapshot, not peak capacity proof.
- Hypervisor: Intel Core i7-8750H (6 physical cores/12 logical threads), 32 GiB RAM, approximately 6.5 GiB available and no swap. No current CPU/memory pressure. Host hardware is shared and has no multi-host failover.
- VM root: 32 GiB capacity disk, 47% filesystem used. PostgreSQL and Supabase durable data live on the separate 1.59 TiB disk, also backed by Seagate ST2000LX001 SSHD. The 50 GiB NVMe-backed virtual disk currently holds a 24 GiB container-runtime LV, mounted under Docker/containerd; about 26 GiB guest LVM space remains unallocated.
- Host NVMe is a 256 GB Samsung drive. `local-lvm` thin pool is 84.42% used, approximately 24.4 GiB available. HDD VM storage is 95.27% allocated. Guest free extents do not imply host thin-pool capacity. Do not move the entire 1.59 TiB data volume or expand guest disks without a host-capacity plan.
- VM cumulative iostat since boot: database disk read await 10.69 ms, write await 103.55 ms; NVMe runtime disk 0.27 ms and 2.13 ms respectively. Current two-second disk sample was idle; cumulative averages are not application query latency or current saturation.
- CI builds are already isolated onto VM104 (`procharts-ci`), with production VM102 used for deployment and scheduled market-data maintenance. This is an appropriate boundary. Both still share the physical host/storage.
- API containers have no explicit memory/CPU limits. The Python sandbox has 128 MiB/0.5 CPU limits. Adding arbitrary tight limits could make latency worse; prioritize measured request/worker budgets and isolation.
- App `REDIS_URL` is empty and no Redis service is active. Its L1 process caches still operate. Historical candles are intentionally excluded from Redis; enabling Redis may help shared reference/quote caches when scaling but is not the current first-bars solution.

## PostgreSQL evidence

Database size approximately 7.1 GB. `market_candles` total 5.8 GB (heap 3.4 GB, indexes 2.4 GB), planner-estimated 34.9M rows. `pg_stat_user_tables.n_live_tup` was much smaller after runtime/statistics changes and must not be treated as actual row count. `scanner_fundamentals` total~492 MB for roughly12–13k estimated live rows; no invasive bloat scan was run.

Settings: `shared_buffers=128MiB`, `effective_cache_size=128MiB`, `work_mem=4MiB`, `effective_io_concurrency=1`, `random_page_cost=4`, `max_connections=100`, `track_io_timing=off`. `statement_timeout=0`. Database global hit ratio 71.67%; cumulative temp bytes 36.2 GB. `pg_stat_database.stats_reset` was null, so its interval is unspecified and those are historical totals. PostgreSQL uptime begins 05:00 UTC today. `pg_stat_statements` explicitly reports reset 2026-09-04T07:01:58Z.

Historical statements since that reset:

| Work                                                            | Calls | Mean execution | Evidence                                                                            |
| --------------------------------------------------------------- | ----: | -------------: | ----------------------------------------------------------------------------------- |
| Scanner all-history high/low per symbol batch                   |   657 |        4.264 s | ~1.30M shared block reads; services/scanner/src/db.ts:240                           |
| Scanner fundamentals bulk upsert                                | ~3108 |         879 ms | 3,159,888 temporary blocks written (~25.9 GB); db.ts:493                            |
| Scanner latest-candle lateral batches                           |  6911 |         307 ms | ~39.8M rows returned over sampled history                                           |
| Scanner initial refresh queue seeding from full candle universe |     7 |       19.012 s | ~3.06M shared block reads; full `GROUP BY venue,symbol,interval` across candle lake |
| Period candle acceptance validation                             |  3115 |         1.3 ms | Low mean does not support declaring this an inherently slow query                   |
| Period shifted-key deletion                                     |  3115 |         1.2 ms | Likewise small measured average                                                     |

No indexes, statistics, caches, or PostgreSQL settings were changed. Exact historical lock holders and pool waiting counts were not recorded; request/SQL timing correlation is currently insufficient to attribute each timeout.

## Minimal recommendations, ordered

1. Complete the frontend improvements described in the accompanying loading review: start first candle acquisition before expensive hydration and defer nonessential UI modules. Preserve fast cached initial paint and background authoritative confirmation.
2. Add market-data pool telemetry (`totalCount`, `idleCount`, `waitingCount`), acquisition time, query duration and request phase timing; classify DB acquisition failures separately from provider HTTP failures. This is needed to identify whether burst timeouts are pool queueing, connection setup, lock waits, I/O stalls, or upstream delay. Do not merely raise all timeouts.
3. Bound/deduplicate foreground refreshes and isolate background work from interactive request capacity. A dedicated worker process/pool with a small concurrency budget is simpler than immediately adopting Kubernetes. Avoid increasing max 4 blindly; more simultaneous HDD writes can worsen latency. Budget all pools against PostgreSQL 100-connection limit and preserve rollout overlap headroom.
4. Tune PostgreSQL deliberately for the 16 GiB VM, starting with a reviewed memory budget (for example 2 GiB shared buffers and 8 GiB effective cache estimate, then measure; these are proposals, not benchmarked optimal values). Keep global `work_mem` conservative because it multiplies by operators/connections; target larger worker session/transaction budgets only where spill evidence justifies them. Enable bounded observability before/alongside changes. Shared-buffer changes require a planned PostgreSQL restart.
5. Prioritize NVMe capacity for PostgreSQL hot tables/WAL, after backup/recovery and host thin-pool headroom are verified. Expanding physical NVMe capacity is a better prerequisite than consuming the last ~24 GiB of a shared thin pool. Separate hot database state from bulk uploads/backups; do not move the whole large capacity volume to current NVMe.
6. Reduce repeated scanner all-history aggregates and full-lake seed scans; retain/incrementally update sufficient extrema/universe state where correctness permits, and schedule expensive rebuilds away from interactive traffic. Review fundamentals upsert payload/batching and transaction-specific memory using the observed spill, without claiming unmeasured bloat is proven.
7. Retain private service hops, health-gated blue/green releases and isolated CI. Kubernetes can later provide availability and controlled API/worker scaling, but will not itself fix cold browser work, provider latency, small pools or HDD reads. Additional replicas multiply workers/pools unless roles are explicit.

References: `ARCHITECTURE.md:5135` storage topology; `infra/github-runner/README.md`; `infra/proxy/Caddyfile.tmpl`; `services/market-data/src/config.ts:10`; `services/market-data/src/db.ts:81`, `:333`, `:479`, `:803`; `services/market-data/src/index.ts:25`; `services/market-data/src/backtests.ts:866`; `services/scanner/src/db.ts:240`, `:493`. Paths are relative to the repository root.
