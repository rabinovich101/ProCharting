# Scanner API connection isolation

- [x] Confirm scanner workers and advisory leadership share the request connection pool.
- [x] Split the existing total connection budget between API and background work.
- [x] Route workers and leadership to the background pool and close both pools on shutdown.
- [x] Verify exhausted background connections cannot block real HTTP readiness.
- [x] Preserve database and leadership failures and verify with Playwright/CDP.

## Review

`DB_POOL_MAX` remains the total connection limit per scanner process. The default six slots are
split into two API slots and four background slots, including the lifetime advisory-lock client.
Worker-enabled processes require at least three slots; a three-slot budget reserves one for the
API and two for background work. API-only replicas retain the entire budget in one pool.

HTTP handlers use the API pool. Snapshot, fundamentals, directory, classification, and advisory
leadership use the background pool. Shutdown closes both distinct pools, or closes the single
shared pool once for an API-only replica. Readiness still queries the real database and checks
worker leadership.

Four focused tests passed, including a live PostgreSQL HTTP regression with all four background
connections occupied and another background query queued. `/health` returned 200 without releasing
those connections, returned 503 for missing leadership or a missing required database column, and
returned 200 after recovery. Optional Playwright verification against the same fixture recorded
CDP network statuses 200/503/200 and zero runtime exceptions while background work stayed blocked.
Fixture tables, browser, HTTP server, and both pools were cleaned up. No screenshots or traces
were created. Parent work owns full-suite verification, documentation, CI, and deployment.
