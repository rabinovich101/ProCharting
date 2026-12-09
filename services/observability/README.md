# Health and project logs

The admin Health page reads this internal collector through the authenticated Next.js server.
The browser never receives the collector token or reaches the Docker socket.

## Sources and health checks

The fixed inventory covers the web app, market-data, scanner, data-quality, chart alerts,
Python runner, Redis, Supabase containers, Caddy, Cloudflare Tunnel, and this collector. Missing
or stopped services remain visible. Docker readiness checks determine service health; running
without a readiness check is degraded. A registry `readinessUrl` (Supabase REST and edge functions)
replaces the missing Docker check with one GET to the service's own container name. An `optional`
service that is not deployed (Supabase analytics and Vector) is unconfigured. App containers also
receive a bounded `/api/health` request.
Redis receives a PING, authenticated when `REDIS_URL` carries credentials. Caddy and cloudflared share an end-to-end public
`/api/health` probe: it proves the tunnel/proxy/app path, and cannot attribute a failure to one
host process.

Logs come from retained Docker stdout/stderr, Caddy's access file, and the host's persistent
and runtime systemd journals for `caddy.service` and `cloudflared.service`. Redis runs as the
`redis` Compose project (`infra/redis`); its `redis-server.service` journal is read only when no
Redis container exists. Supabase components have individual sources. Docker containers are
selected by fixed production names or the allowlisted repository Compose projects and services.
Unrelated containers, arbitrary files, arbitrary journal units, and arbitrary HTTP targets cannot
be selected through the API.

The durable archive retains collected history across container replacement, capped at 24 hours
and 1,000 entries / 1 MiB per service. It cannot recover logs deleted before collection. Source
reads are bounded to 300 lines and 256 KiB per instance or journal directory. Search applies to
the retained archive before the 500-entry / 1.5 MB response limit. Time windows are 15 minutes,
1 hour, 6 hours, and 24 hours. Collection runs independently of reads; concurrent readers share
the latest snapshot. Four services collect in parallel within a 10-second collection deadline.
An oversized Docker response retries smaller tails (300, 150, 75, 25, then 1 line), each capped
at 256 KiB, to retain the newest events. A single oversized final entry is truncated.
Journal reads request only allowlisted fields, newest first, and retain complete rows when a
byte limit or the two-second deadline interrupts output. Persistent and runtime results are
deduplicated and merged by timestamp. Missing optional directories do not produce false partial
states; failed reads of existing directories do. An oversized first row is a failed read.

Structured browser, signed-in mobile, configured standalone MCP, and CI outcome events reach
the same archive through authenticated telemetry ingestion. They do not forward arbitrary
browser/native console output, complete CI job logs, or local development terminals. Native
telemetry currently captures render/native-handler errors and heartbeats, without a separate
Promise-rejection listener. Kubernetes has no collector integration. Discarded container logs
cannot be recovered. The app's structured server logger and existing service output are
collected without registering each new logger in the API. JSON fields and
common plaintext credential patterns are redacted before search and before response serialization.
Request bodies, headers, SQL, session identifiers and email fields are excluded. Producers must
still avoid writing sensitive data: pattern redaction cannot identify every possible secret.

REST `/api/observability`, private health MCP, and the admin viewer read the same retained
entries. Severity filters can hide legacy lines whose level is `unknown`; stderr alone is not
an error level because several services also write informational output there. Use `level=all`
and filter by service when checking coverage; inspect source availability and truncation as
well as the returned rows. A successful request does not prove that every source is reporting.

## Deployment

`deploy-vm.yml` builds `procharting-observability:sha-<commit>`. `deploy-vm.sh` invokes
`scripts/deploy-observability.sh`, health-gates a candidate, attaches its `observability` alias to
the Supabase network, and retires the previous collector. A running collector with the release's
image signature and the same rendered env, run options and network is kept when it is healthy and
active, because a swap drops telemetry events for a few seconds. An unsuccessful update keeps the
old collector and does not interrupt product recovery. `PROCHARTS_OBSERVABILITY_DEPLOY=off`
disables collector updates.

The app uses `OBSERVABILITY_URL=http://observability:8096`. Both sides accept a server-only
`OBSERVABILITY_TOKEN` override of at least 32 characters. Without it, the deployment derives
SHA-256 of `procharts-observability:` followed by the trimmed existing `PROCHARTS_ADMIN_PASSWORD`.
Only the derived token is passed to the collector. No `.env` file is modified. Restart/deploy both
sides after rotating that source credential. The token is sent in
`x-procharts-observability-token`; every snapshot requires it. `/health` exposes process status
and whether the collector is the active writer, nothing else. The collector has no publicly
published port.

The container is read-only, capability-free, resource-limited, and has no application database
credentials. It receives the existing Redis URL for PING, the deployment's public origin, and
read-only mounts for the Docker socket, Caddy logs and available journal directories. It runs
as root to read the daemon-owned socket and journal files; Caddy's group is added explicitly.
The Docker socket remains a privileged host trust boundary even when mounted `:ro`. Only this
small collector receives it. Its transport permits GET requests for container inventory,
inspections and bounded logs; it has no command, exec, restart, write or generic proxy endpoint.

For local Compose, export a 32-character `OBSERVABILITY_TOKEN` and
`OBSERVABILITY_URL=http://observability:8096`, then run `docker compose --profile observability up`.
The root stack includes this optional profile and passes the token and URL to the app.
Host journal/Caddy mounts are production-specific and optional; missing sources are reported.
The production Kubernetes path has no collector integration yet and reports log collection as
unconfigured until an equivalent restricted collector is deployed there.

## Verify and diagnose

Run `node --test services/observability/tests/*.test.mjs` from the repository root. Tests cover
authentication, write rejection, concurrency, redaction, Docker allowlists, filters, framing,
readiness distinctions, a missing runtime, and search/truncation behavior.

If the page reports unavailable logs, check the collector's container health and mounts first.
401 indicates the app and collector have different tokens; redeploy after checking the intended
server configuration. Stale snapshots remain explicitly marked while refreshing. Event-ingestion
quotas can return 429. Unavailable journal sources can
mean the host does not persist that journal or the directory was absent at deployment. Empty
available sources mean no entries in the selected retained tail; they do not prove a service was
silent outside that tail. Never copy secrets or unredacted raw logs into an issue report.
