# Admin service health and logs

## Entry points

- `/admin` -> actual admin form -> Admin sections -> **Health**.
- `/admin/health` lists every service and the combined logger.
- A service card or **Service** selector opens `/admin/health/[service]`.
- **All services** returns to the overview.
- `/admin/health/data` is private JSON and requires the independent admin session.
- **API tokens** on the overview or a service page opens `/admin/health/tokens`.
- `/admin/health/tokens/data` manages tokens with an independent admin session.
- Bearer-only `GET /api/observability` and Streamable HTTP `/api/observability/mcp` expose read-only health data.
- **Operational checks** separates application readiness, sampled reads, audit coverage, workers,
  and host capacity from the service process cards. **Incident history** retains recurring episodes.

## Harness

Run `tests/e2e/admin-health.spec.ts` with the existing Playwright config. Its real admin form
uses `test-admin` / `test-password` and the disposable admin credential file. It does not use
the Supabase `signInAsTestUser` helper. Read the spec's route fixtures before interpreting proof.

The unauthenticated and unconfigured tests reach the real local backend. Log interaction tests
intercept the health snapshot endpoint with deterministic services, checks, incidents, partial
sources and archive metadata. All health cases stub analytics and `/api/telemetry` (204); the
separate runtime telemetry suite below verifies the browser reporter. These fixtures do not
verify production Docker, systemd journals, proxy logs, alert delivery or provider availability.

## Actions and assertions

| Feature ID | User action | Expected result / second observable view |
| --- | --- | --- |
| health-access | Open overview/detail/API without an admin session | Pages redirect to admin login; API returns JSON 401 with no logs |
| health-overview | Sign in and click Health | Service health appears with all 27 registry services, including the Alerts card ("Chart alert evaluation and email"); missing collector is unconfigured; local app process is degraded without readiness evidence; no fabricated logs |
| health-service | Open every card, selector, or detail deep link | Service heading, scoped count summary, operational checks, incidents, source details and API query agree; All services restores overview |
| health-filters | Change Level, Time range, and Search logs | Requests carry selected filters; a 30-minute-old fixture appears for Last hour and disappears for Last 15 minutes |
| health-operations | Open overview and Scanner detail | Checks show status/detail/time; incident history shows open/resolved episodes; detail shows only scanner checks/incidents |
| health-retention | Expand Log sources and retention | A partial source stays partial; archive entry/byte/time limits and collection timestamp are visible |
| health-context | Expand a log row | Context is readable as text, including service-instance diagnostics |
| health-export | Export visible logs | Downloaded JSON matches visible entries and excludes filtered-out entries |
| health-polling | Pause, advance time, Refresh, Resume | Automatic reads pause; manual refresh works; resumed polling updates |
| health-failure | Fail a refresh, then recover | A stale fallback without an archive retains same-filter entries and last-success time; a stale response with an archive displays newly ingested errors; a changed filter clears old entries for both stale fallback and HTTP 503; successful refresh clears the notice |
| health-session | Expire the admin session | Logs disappear and Sign in to admin preserves return path |
| health-layout | Open at desktop and 390px width | No document overflow; logs, operational checks and incident tables each scroll within their own container |

Capture CDP Runtime exceptions, Console errors, Network failures, snapshot response statuses,
ARIA output, and desktop/mobile screenshots. Inspect gallery parity against
`design/gallery/components/admin-health.html`; admin is deliberately one fixed dark theme, so
changing the terminal theme does not recolor it. Preserve textual proof and remove raw images,
traces, downloads, and task-created Next output after inspection per the parent skill.

## Backend proof

- `node --experimental-strip-types --test app/procharts/tests/health-snapshot.test.mts`
- `node --test services/observability/tests/*.test.mjs`
- Collector deploys: `tests/deploy.test.mjs` runs `scripts/deploy-observability.sh` against a fake
  `docker`. An unchanged, healthy, active collector is reused; a changed env value, image, health,
  network attachment, passive state or `PROCHARTS_FORCE_DEPLOY=1` swaps it. In production, a Deploy
  VM run that changes nothing in the collector prints "Observability image and runtime
  configuration unchanged; reusing healthy collector."
- Logger coverage regressions must preserve safe nested diagnostic causes through normalization,
  archive append/replay/reload, collector HTTP reads, and app snapshot redaction. Exercise the
  current application and data-quality JSON envelopes and confirm private fields remain redacted.
- For a deployed coverage audit, compare the running Docker inventory with the shared registry,
  then query each relevant service with `level=all`. Record source status, logical-source last
  event times, archive limits and truncation; a mixed 500-row result does not prove every source
  has entries. Check configuration separately for mobile/MCP; CI forwards outcomes, not job logs.
- Redis on the VM is the `redis` Compose project (`infra/redis`). Through `PROCHARTS_HEALTH_URL`
  with `service=redis`:
  - Expect `healthy` and "Redis answered PING".
  - Expect log entries from the `redis-redis-1` instance.
  - "Host service readiness is not available from the container" means no Redis container
    matched, as before Redis ran on the VM.
  - `unavailable` means the collector's `REDIS_URL` did not answer.
- `node --experimental-strip-types --test services/market-data/tests/backtest-health.test.mts services/market-data/tests/backtests.test.mts services/market-data/tests/server.test.mts`
- `node --experimental-strip-types --test services/data-quality/tests/status-schema.test.mts`
- Collector status rules (`collector.test.mjs`, `reliability.test.mjs`): a registry `readinessUrl`
  is probed only for running containers without a Docker health check, and rejected unless it is
  plain HTTP to the service's own name; an `optional` service with no container is unconfigured
  while Docker answers; logical services are unconfigured, healthy on fresh telemetry and degraded
  when stale; `alerts` matches Compose project and service `alerts`; a Compose one-off container
  (`docker compose run`, label `com.docker.compose.oneoff=True`, such as the nightly refresh job in
  the `market-data` project) matches no service, so the Market data card stays healthy during a
  refresh.
- `quality-stored-basis` (`assessStoredBasis`) is degraded while a `stored_basis_unrepaired`
  issue is open or the stored-basis probe has completed no stock for 6 hours, and unconfigured
  against a data-quality build without the probe. Series being rewritten or disputed are only counted
  in its detail, beside the stock the pass reached; `diagnostics.test.mjs` covers each state.
- Operational check rules (`diagnostics.test.mjs`) run each of `scanner-coverage`,
  `quality-auditors` and `quality-issues` against the payload before and after the scanner and
  data-quality fields of 2026-12-09 (`dailySessions`, `inactive`, `sweepWithinMs`,
  `sentinelBatch`, `oldest_check_age_seconds`), including the production numbers of that day.
  These fixtures do not prove what the deployed services return.
- Collector diagnostic tests exercise a real loopback HTTP server for streaming byte overflow,
  stalled response deadlines and redirect rejection. Backtest health tests exercise the real
  private HTTP route with a fake database: auth happens before reads, the transaction is read-only,
  the statement timeout is 1.5 seconds, errors roll back, and idle worker progress advances only
  after a successful database poll. These do not prove production queue state.
- Freshness respects configured cadence: scanner auditors use `max(15 minutes, 3 × scannerCadenceMs)`;
  backtest worker progress uses `max(2 minutes, 3 × pollMs, 2 × leaseMs)`; queued-run age uses
  `max(10 minutes, 3 × pollMs)` when the endpoint includes the worker cadence. Regression fixtures
  cover a healthy hourly scanner auditor and a slow-poll/long-lease worker as well as overdue cases.
- App TypeScript, scoped ESLint, design token parity, and the relevant deploy-script tests.
- Production verification requires a deployed collector and source mounts. Check actual source
  availability separately from browser fixture results. Never treat a green process health probe
  as proof that a real scan or backtest succeeded.

## Runtime telemetry

Run `tests/e2e/runtime-telemetry.spec.ts` alongside the health suite. It loads the real admin
page with analytics stubbed and collector ingestion mocked to 204, observes the startup
heartbeat, dispatches synthetic browser error and unhandled-rejection events, and verifies
that aborts are ignored, events contain only source/category/route template, raw error text,
email and query parameters are absent, and a storm stops at 12 requests. CDP Network plus
browser Console/Runtime observations must be clean. The screenshot-free textual proof is
`.cache/verification/service-health/runtime-telemetry.json`.

The browser fixture proves reporting and local bounds. Ingress unit tests separately prove
source restrictions, origin/authentication, body limits and forwarding. Native mobile,
standalone MCP and GitHub workflow event delivery require their own execution evidence;
browser success does not establish those paths.

## Health API tokens

Run `playwright test --config playwright.health-tokens.config.ts` from `app/procharts`.
The default config excludes this fixture-dependent suite; the dedicated config explicitly
enables it. This extends the same real admin-login harness with a loopback-only PostgREST fixture on
port 3101. Browser UI, admin cookies, secret generation/digests, API authorization, MCP
protocol and collector fallback execute in the real app. Database persistence is simulated
by the fixture; `scripts/tests/supabase-migrations.test.sh` separately verifies migration
043 and RLS/grants against real PostgreSQL. Neither proves deployed collector coverage.

| Feature ID | User action | Expected result / second observable view |
| --- | --- | --- |
| health-token-access | Open token page/management/API/MCP without authorization | Admin page redirects; management and reads return 401, with no token or log data |
| health-token-create | Open API tokens, name token, select expiry, Generate token | Secret appears once; copied .env has URL/token; list and fixture storage contain only metadata/digest |
| health-token-persist | Dismiss secret and reload | Token metadata persists; secret is absent; last use updates after bearer read |
| health-token-read | Use generated bearer with API and MCP SDK | Snapshot, initialization, discovery and both read tools succeed; admin cookie alone grants no API access |
| health-token-scope | Attempt management with token, invalid filters or cross-origin mutation | Writes require independent admin session/origin; invalid reads return bounded errors |
| health-token-expiry | Use expired token | API and MCP return 401; UI shows Expired |
| health-token-revoke | Cancel then confirm a named token's revocation | Cancel preserves Active; confirm persists Revoked on reload; subsequent API/MCP reads return 401 |
| health-token-failure | Fail storage, refresh after recovery, then expire the admin cookie | Storage 503 disables generation; recovery reloads the list; management 401 clears secrets and offers sign-in with the token-page return path |
| health-token-layout | View desktop and 390px page and token table | No document overflow; table scrolls within its region; gallery/app styles match |

Capture secret-free CDP console/runtime/network diagnostics and snapshots only after the
one-time secret is dismissed. Do not record real tokens in traces, logs, screenshots or
committed evidence. Tests use disposable credentials; remove all generated raw artifacts
after inspection. Gallery: `design/gallery/components/admin-health-tokens.html`.

`test:health` also runs token storage/CSRF, API admission and MCP protocol/body-limit tests.
Collector tests include bare health-token redaction.


## Host journal collection

Use `services/observability/tests/journal-source.test.mjs` for newest-first field selection, bounded streaming, subprocess exit/timeout/abort behavior, optional journal directories, and cross-directory ordering. Run the full collector suite after source-reader changes. Live verification must compare sanitized host/collector row counts and timestamps, then confirm current rows appear in the retained snapshot with application severity and redacted metadata. A successful empty journal read does not prove the host has no logs; compare the retained source tail before accepting that result. Never print raw journal records or credentials.
