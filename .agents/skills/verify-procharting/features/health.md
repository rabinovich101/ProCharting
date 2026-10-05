# Admin service health and logs

## Entry points

- `/admin` -> actual admin form -> Admin sections -> **Health**.
- `/admin/health` lists every service and the combined logger.
- A service card or **Service** selector opens `/admin/health/[service]`.
- **All services** returns to the overview.
- `/admin/health/data` is private JSON and requires the independent admin session.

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
