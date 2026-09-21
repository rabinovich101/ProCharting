# Live price and scanner diagnosis

- [x] Read project guidelines and the data-quality verification map.
- [x] Inspect current production deployment health and bounded logs.
- [x] Compare META candle freshness and response time.
- [x] Inspect scanner support indicator readiness and backlog.
- [x] Record evidence and operational limitations for implementation agents.
- [x] Apply the root-reviewed, tested WAL configuration through the existing database administrator and verify a fresh connection.
- [x] Compare immediate post-change scanner and storage behavior.
- [ ] Confirm eventual scanner recovery; immediate probes remain unavailable.

## Review

Initial read-only observations on 2026-09-21, approximately 15:27–15:37 UTC, from the production VM. An explicitly root-authorized online PostgreSQL configuration adjustment followed at approximately 15:42 UTC, after isolated regression testing. No service was restarted, no explicit checkpoint was forced, and no environment file was edited. A normal `/scan` request may perform its existing settings registration. All SQL used bounded targeted queries or PostgreSQL statistics with a seven-second statement timeout.

### User-visible behavior

- Loopback application `/api/stocks?symbol=META&interval=1w&limit=5000&partial=true` did not return headers before a ten-second client timeout.
- A later weekly request with `limit=300&partial=true` returned 300 candles in 1.53 seconds, close `712.809997558594`, but response headers remained `x-candle-cache: stale`, `x-candle-confirmed: false`, `x-market-data-refresh: degraded`, and age 429,760 ms.
- A later daily request with `limit=300&partial=true` returned 300 candles in 1.53 seconds. The latest daily candle started at `1789997400000` and closed at `712.844970703125`.
- The user's exact scanner geometry—pivot 8, lookback 15,000, minimum touches 3, 3 lines per side, ATR tolerance 0.4, minimum length 0, maximum length 15,000—and support distance near 1% on daily candles produced no HTTP response within 25.03 seconds through loopback scanner port 8090. This reproduces an unavailable scanner rather than an empty valid result.
- META's daily scanner snapshot was still dated 2026-09-17 13:30 UTC, close `682.309997558594`, updated 2026-09-21 10:28 UTC, scanner-v9, source revision 1. Its default `ATLOK` and older custom settings markers existed; the user's `ATLOK@8:15000:3:3:0.4:0:15000` marker was missing.
- Data-quality reported that exact missing META marker from 15:02:45 through at least 15:27:21 UTC, across 20 observations. The corresponding scanner settings registry was already marked swept at 15:19 UTC.

### Shared database bottleneck

- PostgreSQL active requests waited on `LWLock/WALWrite` or `IO/WALSync`, including scanner snapshot inserts, market fetch-window and ingestion-state writes, data-quality leases/jobs/issues, fundamentals completion, and autovacuum. An observed oldest WAL waiter had waited about 6m41s. This was not a conventional row-lock blocking chain.
- VM CPU was mostly idle or in IO wait; sampled IO wait was 69–71%, with app, scanner, and market-data process CPU low.
- PostgreSQL data lives on `/dev/sdb1`, a rotational 1.6 TB ext4 filesystem mounted at `/home/ooo/procharts-supabase/runtime`. It had about 9.3 GB used and 1.6 TB free, so capacity was not the issue.
- `iostat` showed the database disk at 100% utilization. One sample completed one flush in 1,404 ms; another showed 47 writes/second, 2.6 MB/second, average write latency 1,012 ms. The separate nonrotational `/dev/sdc` Docker/containerd disk had roughly 1–6 ms writes/flushes.
- PostgreSQL settings were defaults or conservative Supabase settings: WAL compression off, checkpoint timeout 5 minutes, max WAL size 1 GB, min WAL size 80 MB, completion target 0.5, WAL buffers 4 MB.
- Since stats reset 05:02 UTC, PostgreSQL reported roughly 11.94 GB WAL and 1.39 million full-page images. Checkpoint counters: 98 timed, 1 requested; 13,251,288 ms checkpoint write time; 16,135,971 ms checkpoint sync time; 120,426 checkpoint buffers; 452,069 background-cleaned buffers; 3,623,150 backend-written buffers. These counters demonstrate substantial storage pressure; they are cumulative rather than instantaneous rates.
- Targeted table statistics showed 3,648,191 scanner-fundamentals updates, 682,325 symbol-directory updates, 3,352,119 data-quality-job deletes, 43,628 scanner-metrics updates (zero HOT updates), and 89,271 scanner-refresh-queue updates (zero HOT updates). These are cumulative; they do not prove the current release still produces each historical write pattern.

### Worker effects

- All three deployed images (application, scanner, and data-quality) were already `sha-8370fa8e5c2c720bbb70d1d6ef4ecf8ccef12f59`, including the prior fundamentals optimization.
- Scanner health reported database up, leadership acquired, scanner-v9, all 11 maintained intervals. Nevertheless, logs showed `timeout exceeded when trying to connect`, snapshot drains with 50–100 failures, and a scanner leader heartbeat timeout after 3,000 ms.
- Daily scanner refresh backlog: 9,944 entries, 727 with errors, maximum 3 attempts. Weekly backlog: 593 entries. Errors sampled from daily jobs were connection-pool timeouts. META daily and weekly were queued with zero attempts when last observed.
- Data-quality health was alive and progressing, but its current worker had 514 completed and 182 failed jobs. Daily/weekly/monthly history each had 22,500 unchecked series out of 22,705. Pending totals were approximately 68,040 history and 66,234 tail jobs.
- Data-quality had repeated discovery, retention, and session-census maintenance failures. Its safe logs classified these only as `Error`; a tail audit failure took 32,744 ms. Concurrent PostgreSQL WAL waits provide operational context, but the redacted log alone does not identify each error's exact cause.

### Implication

The live database cannot flush writes promptly enough for quote/candle persistence, scanner refresh, and data-quality repair workloads. Data-quality process liveness does not imply its initial catalogue sweep or scanner marker repair is complete. The chart also needs a responsive read path while repair work proceeds. Implementation agents received the evidence; storage/WAL configuration and chart/scanner code changes are owned by the root task and scanner agent.

### Authorized online PostgreSQL adjustment

The root task regression-tested and authorized the tracked `infra/supabase/scripts/market-data-wal.sql`. PostgreSQL 15.8 had no command-line overrides for its five settings. The application `postgres` role correctly rejected ALTER SYSTEM before changing anything; the existing `supabase_admin` role was confirmed as the cluster superuser and used for the administrative operation. No privilege was granted.

The script sets WAL compression on, checkpoint timeout 15 minutes, completion target 0.9, max WAL size 2 GB, and min WAL size 256 MB, then reloads configuration. The SSH wrapper reached its 35-second timeout during slow filesystem flushes, so no blind retry was made. Fresh `pg_file_settings` and `pg_settings` reads subsequently established that all five changes completed successfully and the script's reload took effect. All reported `pending_restart = false`; `fsync` and `full_page_writes` remain on. Previous values are recorded above for rollback.

Immediate post-change verification has **not established recovery**. Exact daily and weekly support-distance scans both timed out after 22.05 seconds. PostgreSQL still had 13 WALWrite waiters, the oldest around 7m45s. The database disk remained at 100% utilization with one observed flush taking 1,516 ms; the separate root disk also showed 1.2–2.2-second writes. These observations indicate persistent storage latency even after reducing future WAL/checkpoint pressure.
