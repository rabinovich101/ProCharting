# Scanner readiness

- [x] Inspect the snapshot registry, queue leases, and the 15,000-bar fallback.
- [x] Audit missing/stale snapshots and default/registered trendline and S/R Vol markers.
- [x] Queue repairs without resetting pending work or active leases.
- [x] Precompute default geometries and support the editor's 15,000-bar trendline request.
- [x] Test readiness drift, null geometry, queue safety, and the long-lookback scan path.

## Review

The scanner now maintains all canonical lake intervals by default and supports a 15,000-bar
trendline geometry plus its 100-bar ATR warmup through the existing snapshot queue. Default
trendlines are computed before the first scan. Default S/R Vol calculations have a completion
marker, including valid calculations that find no zone. One-bar intraday histories stay honest
without inventing indicators.

The auditor reads indexed inventory pages, checks snapshots and geometry readiness, and inserts
only missing queue entries. A queued repair remains an open issue until a later audit observes
healthy data. Non-scanner venues are excluded. Source revisions captured before candle reads
detect historical rewrites even when the latest candle is unchanged or a rewrite races snapshot
completion. Scanner health requires the migration-037 revision table and snapshot column.

Validation: all scanner suites ran with PostgreSQL enabled (264 tests passed, none skipped).
Eight auditor unit tests and its separate live PostgreSQL-17 integration test passed.
The integration test exercised actual snapshot upserts and auditor SQL, preserved an active
lease/generation/attempt count, detected a lost historical-rewrite queue entry, and checked
migration readiness. The 15,000-bar regression returned all 240 candidates with a request budget
of 200. Scanner and data-quality TypeScript builds passed. Browser/DevTools verification and
architecture/feature-map documentation are coordinated by the parent task.

Final review corrected fundamentals freshness checks to include only currently listed symbols
already covered by the fundamentals provider. Retired rows cannot produce permanent incidents,
and directory-only ETFs do not require unsupported fundamentals. The PostgreSQL regression
proves both exclusions and still reports a currently listed stock with stale fundamentals.

No browser artifacts were created by this subtask. The temporary PostgreSQL container remains
available for the parent task's integration checks and final cleanup.
