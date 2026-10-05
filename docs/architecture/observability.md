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

## Verification

The [health feature map](../../.agents/skills/verify-procharting/features/health.md) records
routes, actions, fixtures, and expected states. `tests/health-snapshot.test.mts` covers the app
contract, limits, fallback probes, and structured redaction. Collector tests exercise its
source restrictions, decoding, normalization, and transport. `admin-health.spec.ts` drives real
admin login and validates both unconfigured operation and fixture-driven log interactions.
Browser fixtures prove presentation; they do not prove that production host sources are mounted.
