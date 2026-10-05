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

## Harness

Run `tests/e2e/admin-health.spec.ts` with the existing Playwright config. Its real admin form
uses `test-admin` / `test-password` and the disposable admin credential file. It does not use
the Supabase `signInAsTestUser` helper. Read the spec's route fixtures before interpreting proof.

The unauthenticated and unconfigured tests reach the real local backend. Log interaction tests
intercept only the health snapshot endpoint with deterministic services and log entries. They
do not verify production Docker, systemd journals, proxy logs, or provider availability.

## Actions and assertions

| Feature ID | User action | Expected result / second observable view |
| --- | --- | --- |
| health-access | Open overview/detail/API without an admin session | Pages redirect to admin login; API returns JSON 401 with no logs |
| health-overview | Sign in and click Health | Service health appears; real local missing collector is unconfigured; no fabricated logs |
| health-service | Open a card, selector, or detail deep link | Service heading and scoped API query agree; All services restores overview |
| health-filters | Change Level, Time range, and Search logs | Requests carry selected filters and rendered rows match the returned result |
| health-context | Expand a log row | Context is readable as text, including service-instance diagnostics |
| health-export | Export visible logs | Downloaded JSON matches visible entries and excludes filtered-out entries |
| health-polling | Pause, advance time, Refresh, Resume | Automatic reads pause; manual refresh works; resumed polling updates |
| health-failure | Fail a refresh, then recover | Explicit stale/error notice; successful refresh clears it |
| health-session | Expire the admin session | Logs disappear and Sign in to admin preserves return path |
| health-layout | Open at desktop and 390px width | No document overflow; table scrolls within its own container |

Capture CDP Runtime exceptions, Console errors, Network failures, snapshot response statuses,
ARIA output, and desktop/mobile screenshots. Inspect gallery parity against
`design/gallery/components/admin-health.html`; admin is deliberately one fixed dark theme, so
changing the terminal theme does not recolor it. Preserve textual proof and remove raw images,
traces, downloads, and task-created Next output after inspection per the parent skill.

## Backend proof

- `node --experimental-strip-types --test app/procharts/tests/health-snapshot.test.mts`
- `node --test services/observability/tests/*.test.mjs`
- App TypeScript, scoped ESLint, design token parity, and the relevant deploy-script tests.
- Production verification requires a deployed collector and source mounts. Check actual source
  availability separately from browser fixture results. Never treat a green process health probe
  as proof that a real scan or backtest succeeded.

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
