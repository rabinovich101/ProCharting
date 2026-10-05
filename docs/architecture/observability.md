# Service health and logs

## Admin surface

`/admin/health` lists service health and recent runtime logs. `/admin/health/[service]` opens
the same controls scoped to a service. `features/health` owns the types, client polling,
service cards, log table, query validation, and server collector client. The routes remain
thin composition and authentication boundaries, consistent with the feature-based app layout.

Pages use `requireAdminPageSession`; `/admin/health/data` independently verifies the HTTP-only
admin session and returns JSON 401 without a valid session. Responses are private and uncached.
Collector credentials and addresses never enter client props. The existing admin navigation
links to Health. The admin-specific design and gallery define the appearance.

The client refreshes every ten seconds while visible. Pause stops polling; manual refresh and
filter changes still fetch. Superseded requests are aborted. A failed refresh labels the previous
result as stale; session expiry hides its contents. Search, severity, service, and time range
filter retained entries. Expand a row to inspect context; export downloads the visible result.

## Read-only access tokens

The **API tokens** link on the health overview and service pages opens
`/admin/health/tokens`. An admin names a token, chooses 30, 90 or 365 days, copies its
secret once, and can revoke it immediately. The list shows its public prefix, creation,
expiry, last use and revocation state. Secrets stay in component memory until dismissed
or the page is left; they are never placed in URLs or browser storage.

`/admin/health/tokens/data` independently verifies the admin session for listing,
creation and revocation. Mutations require same-origin JSON, a one-KiB body limit and
a five-second body deadline. A health token cannot access this endpoint or other admin
operations. Management is rate-limited to 60 requests per minute by trusted client address.

`lib/health-token-store.ts` stores metadata and a SHA-256 digest in
`public.health_api_tokens` (migration `043_health_api_tokens.sql`). Each secret contains
a UUID and 32 cryptographically random bytes. The service role alone has table access;
RLS grants no ordinary account access. Authorization performs a conditional database
update against the digest, expiry and revocation state on every request, recording last
use without caching permission decisions. Database failure denies access with HTTP 503.
This survives app restarts and blue-green releases; no Redis or filesystem fallback stores
credentials. Deployments must apply migration 043 before the new app serves tokens.

`GET /api/observability` accepts `Authorization: Bearer <token>` and returns the same
bounded, redacted `HealthSnapshot` as the admin viewer. It supports `service`, `level`,
`since` and `query`; `since` is minutes and accepts `15`, `60`, `360`, or `1440`.
No cookie or query-string credential grants API access. Missing, invalid, expired and
revoked tokens return 401; invalid filters return 400. Responses are private and uncached.
Admission limits requests before database authentication (120/minute per trusted address)
and after authentication (60/minute per token). Deployments without a trusted client
address use one shared pre-authentication bucket, matching the existing admission policy.

`/api/observability/mcp` is a separate stateless Streamable HTTP endpoint exposing only
`get_health_status` and `get_health_logs`. Every request, including discovery and
initialization, needs the bearer token. JSON-RPC bodies have a 16-KiB limit and a
five-second read deadline. The public `/api/mcp` and market-data stdio server do not
gain these private tools. See [MCP transport details](mcp-server.md#private-health-mcp)
and the [connection guide](../runbooks/health-api-access.md).

## Collection boundary

`services/observability` is a private, authenticated collector for the VM deployment. It reads
allowlisted project Docker containers, Caddy access logs, and fixed host systemd journals.
It provides only health and bounded snapshot reads. The Next.js app has no Docker socket, host
log mount, command execution, or user-selected upstream URL. The collector holds the host's Docker
trust boundary: a read-only socket mount does not itself make the Docker API read-only. Its code
uses fixed GET operations and rejects arbitrary selectors.

The server calls `OBSERVABILITY_URL` with `x-procharts-observability-token`. An explicit
`OBSERVABILITY_TOKEN` overrides the default derived from the existing environment-managed admin
password with SHA-256 and the `procharts-observability:` domain separator. Deployment passes
the derived value to the collector. Rotating that password requires redeploying the collector.
The saved app environment file is not modified by this feature.

Health reports distinguish healthy, degraded, unavailable, and unconfigured. A running process
without a readiness check is degraded rather than assumed healthy. Health probes establish
service readiness at the time checked; they do not prove market-data coverage or scan latency.
The independent scanner availability monitor still exercises a real scan.

If the collector is absent, unreachable, or returns an invalid or oversized snapshot, the app
reports the log-source failure and separately probes configured app dependencies. A missing
source produces no invented log entries. Collector requests have a twelve-second deadline and
a two-MiB response ceiling; fallback probes have independent three-second deadlines.

## Log contract and retention

The normalized viewer entry contains an ID, timestamp, service, optional instance, severity,
message, and optional context. Structured JSON and legacy text are supported. Unknown severity
remains unknown. Query ranges are 15 minutes, one hour, six hours, and 24 hours; a requested range
does not guarantee that the source retained that much history. Results and source reads are
bounded, and the response explicitly marks truncation.

`lib/project-logger.ts` emits JSON with `time`, `service`, `level`, `event`, `message`, and
`context`. It shares credential-redaction rules with the collector. `instrumentation.ts` logs
Node runtime startup and Next.js request errors using route templates, without request headers,
bodies, raw query strings, or account-specific paths. Existing service logging remains readable
without rewriting unrelated call sites. Redaction covers common sensitive keys, bearer/basic
credentials, token forms, credentials in URLs, email addresses, and URL queries; callers must
still avoid logging private payloads or arbitrary secrets.

Storage remains with Docker rotation, the Caddy log files, and the host journal. This is a viewer
of retained runtime logs, not an unlimited archive. Removing a container can remove its history;
rotated files and expired journal records are not guaranteed. Browser console output, native
device logs, and GitHub Actions job logs are outside this VM collector. The standalone stdio MCP
process runs on its client's machine; hosted MCP and backtest worker logs appear under their
owning app and market-data services.

## Coverage limits

The [quality review](../verification/health-quality-review.md) distinguishes VM
process health from product readiness. App and public-path probes
use `/api/health`; they do not consume `/api/ready`, scanner coverage, or data-quality
status and issue metrics. Card response times include collection work and log reads.
The application logger currently emits startup and unhandled Next request errors;
handled route failures need explicit logging to retain their causes.

The review records unresolved redaction, severity, concurrent-read, partial-source,
and fallback-inventory defects with reproductions. In particular, journal command-line
metadata is not safely redacted and must not be treated as safe for export. These are
current limitations, not completed remediation.
The token-authenticated API and private MCP share the same snapshot and log context;
their read-only authorization does not add a second redaction boundary.

## Verification

The [health feature map](../../.agents/skills/verify-procharting/features/health.md) records
routes, actions, fixtures, and expected states. `tests/health-snapshot.test.mts` covers the app
contract, limits, fallback probes, and structured redaction. Collector tests exercise its
source restrictions, decoding, normalization, and transport. `admin-health.spec.ts` drives real
admin login and validates both unconfigured operation and fixture-driven log interactions.
Browser fixtures prove presentation; they do not prove that production host sources are mounted.

Token-specific checks run through `test:health`: digest-only storage, expiry, cross-instance
revocation, management request validation, API admission and the real MCP SDK protocol.
`playwright.health-tokens.config.ts` runs the real admin/API/MCP routes against an isolated
PostgREST fixture; production database grants and RLS have a separate PostgreSQL migration
test in `infra/supabase/tests/043_health_api_tokens.test.sql`. Bare health-token secrets
are covered by the shared collector/logger redaction test.
