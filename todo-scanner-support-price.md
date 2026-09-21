# Scanner support indicators

- [x] Trace support-distance scans, snapshot readiness and data-quality repair integration.
- [x] Reproduce the cause with a focused regression or production evidence.
- [x] Apply the smallest fix for the confirmed cause.
- [x] Run relevant service tests and coordinate browser/DevTools verification.
- [x] Review changes and report remaining deployment observations.

## Review

Baseline scanner service suite: 257 passed, eight PostgreSQL integration cases skipped because disposable database URLs were not configured. No failures.

Five targeted Playwright cases passed: trend-line distance/crossing, support side selection, manual support input, custom settings and saved preset restore, and inheriting chart geometry. The custom preset case enabled CDP Runtime and Log and reported no unexpected runtime errors. Trace inspection confirmed successful filtered scanner responses and no page errors. The expected fixtures returned account preset 401s and a missing-logo 404; market rows and authentication were mocked, so these checks do not establish production data freshness. One manual-input test ends after request validation and cancels that final request during teardown.

Inspected the three generated editor screenshots. Removed task-created screenshots, traces, test-results and .next-e2e; port 3100 is free and tsconfig.json was unchanged.

Read-path finding: scanner price comes from the daily scanner snapshot close. Support distances use that price and snapshot geometry. Data-quality can verify this against the stored daily candle while both remain behind the live quote; production observations are needed to distinguish missing indicator coverage from stale market history.

Production investigation confirmed the user's exact support query timed out after 25 seconds. Scanner writes and other database operations waited on WAL storage; META's daily snapshot and custom marker were stale. Two avoidable sources of scanner writes were fixed: identical snapshot upserts now preserve the tuple and updated_at, and trend-line sweep retries queue only snapshots missing a claimed marker or holding an outdated algorithm/source revision. A completed calculation without a support line remains complete. Active leases and retry state are preserved; a request raised during a lease still advances its generation stamp.

Validation after the changes: 77 scanner unit/service cases passed, both focused PostgreSQL regressions passed against the task's disposable PostgreSQL 15 databases, and scanner TypeScript checking passed. The PostgreSQL tests verify unchanged tuple/watermark preservation, all twelve semantic fields causing writes, watermark advancement for real changes, mixed insert/no-op batches, completed and no-line markers skipped on retry, multiple claimed geometries, stale source/version repair, and active lease preservation. CI creates a separate database and supplies SCANNER_SNAPSHOT_TEST_DATABASE_URL for the new persistence regression.

The upsert guard prevents a full tuple/JSON/index rewrite; PostgreSQL can still record a conflict row lock, so this is not a claim of zero WAL. Root owns deployment and production storage recovery; earlier browser proof uses mocked scanner rows and does not establish recovery of production latency.
