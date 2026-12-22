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
result as stale only for the same filters; filter changes clear obsolete rows and session expiry clears the snapshot. Search, severity, service, and time range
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
It provides health and bounded snapshot reads, authenticated event ingestion, and a private deployment activation endpoint. The Next.js app has no Docker socket, host
log mount, command execution, or user-selected upstream URL. The collector holds the host's Docker
trust boundary: a read-only socket mount does not itself make the Docker API read-only. Its code
uses fixed GET operations and rejects arbitrary selectors.

The server calls `OBSERVABILITY_URL` with `x-procharts-observability-token`. An explicit
`OBSERVABILITY_TOKEN` overrides the default derived from the existing environment-managed admin
password with SHA-256 and the `procharts-observability:` domain separator. Deployment passes
the derived value to the collector. Rotating that password requires redeploying the collector.
The saved app environment file is not modified by this feature.

Health reports distinguish healthy, degraded, unavailable, and unconfigured. A running process
without a readiness check is degraded. `service-registry.json` is the shared inventory for the
collector and the app fallback: 23 VM services plus browser, mobile, client MCP and CI telemetry.
The VM services include `alerts`, the chart alert evaluation and email worker: Compose project
`alerts`, service `alerts`, which defines a Docker health check.

A Compose one-off container (`docker compose run`, label `com.docker.compose.oneoff=True`) is a
job, not an instance: `matchesService` refuses it, so it adds neither health nor logs to its
service. The nightly daily-bar refresh runs one in the `market-data` project for about 2.5 hours;
it inherits the service's health check without running the server, and Docker marks it unhealthy.
Before 2026-12-10 that turned the Market data card degraded ("A running instance failed its
readiness check.") for the length of every refresh. The job's output is in its workflow run log.

Three registry keys change how a service is judged:

- **`readinessUrl`.** For an image that defines no Docker health check, the collector sends one
  GET to this URL when every matching container was inspected and is running. A 2xx answer within
  three seconds is healthy ("Readiness probe answered; the container defines no Docker health
  check."); anything else is degraded ("Process is running; its readiness probe failed.").
  `serviceReadinessUrl` (`src/probes.mjs`) accepts only `http:` with no credentials, query or
  hash, to a hostname in the service's own `names`. A container with a Docker health check keeps
  Docker's verdict and is not probed. Two services carry one, both answering 200 on the VM's
  `supabase_default` network on 2026-12-09: Supabase REST (`http://supabase-rest:3000/`) and edge
  functions (`http://supabase-edge-functions:9000/hello`). `hello` is the upstream sample function
  with `VERIFY_JWT` false; removing it from the functions volume turns the edge-functions card
  degraded.
- **`optional`.** Upstream Supabase moved analytics (`supabase-analytics`) and the log collector
  (`supabase-vector`) to an optional compose file, and the VM does not run them. When Docker
  answers and no container matches, the service and its log source are unconfigured: "Optional
  component is not deployed on this host." Without Docker both stay unavailable.
- **`logical`.** Web clients, mobile clients, MCP clients and CI have no process to inspect. Each is
  unconfigured until its first telemetry event, healthy while the newest event is at most
  `staleMinutes` old (15 by default, 2,880 for CI) and degraded after that. The detail and the log
  source status (`available`, `stale`, `unconfigured`) say which.

Redis is the `redis` Compose project (`infra/redis`): its container supplies readiness and logs, and
a PING to `REDIS_URL` decides its status. Its `redis-server.service` journal is read only when no
Redis container exists, for a Redis on the host.
Cards label time spent gathering status and logs as Collection. Operational probe latency is
reported with each check. The collector refreshes logs every 15 seconds and operational checks
every 60 seconds; concurrent readers share collection and filters read the retained archive.
The independent scanner availability monitor continues to exercise the public scanner.

If the collector is absent, unreachable, or returns an invalid or oversized snapshot, the app
preserves all 27 service definitions, reports stale collection and separately probes configured app dependencies. The responding app process is degraded until readiness is known. A missing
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

The API has no per-logger allowlist: new server logger calls within an allowlisted process
flow through its existing Docker source. REST, private health MCP and the admin viewer share
the same archive and filters. Archive redaction treats the normalized envelope and its context
as separate roots, as the app response boundary already does. This preserves the logger's
bounded nested diagnostic causes without increasing the generic redaction depth limit, and
applies during append, journal replay and checkpoint reload.

Coverage is not complete project-wide logging. Arbitrary browser/native console messages,
local terminals, full CI job logs and Kubernetes pod logs are outside this collector. Browser
telemetry includes unhandled rejections; native telemetry currently has render/native error
handlers and heartbeats but no separate Promise-rejection listener. Mobile requires a signed-in
updated app, and standalone MCP requires explicit telemetry configuration. A registered logical
source with no received events is unconfigured. Legacy lines without a recognized severity stay
`unknown` even on stderr; use `level=all` when auditing coverage. Filtering by service avoids
busy sources consuming the shared 500-result response limit, but cannot recover trimmed history.

## Durable collection and incidents

The collector volume stores redacted logs, last snapshot, incident episodes and notification
state across container replacement. Event ingestion uses a fsynced, bounded 4 MiB journal and
sequence checkpoints; background collection compacts it into the atomic snapshot. A 202 event
response follows durable append, without rewriting the full archive for each event. Each service retains at most 1,000 entries / 1 MiB for up
to 24 hours. Search and severity/time filters run before the 500-result display limit. Each
source read is bounded to 300 lines / 256 KiB: high-volume bursts or collector downtime can
leave gaps. The page exposes limits, oldest record, last collection, truncation and source
availability; this is bounded operational history, not a complete audit trail.

Docker, journal and access-file reads report available, partial or unavailable independently.
Partial reads include failed instance details. Application severity overrides journal transport
priority. Journal queries request only allowlisted fields and read newest entries first. Complete rows survive byte limits and the two-second source deadline; interrupted reads remain partial and truncated. Results from persistent and runtime journals are deduplicated and ordered by timestamp before the 300-row limit. An absent optional directory does not make a readable directory partial, while errors from existing directories remain visible. Command-line and environment metadata are excluded at journal output and normalization.
Shared redaction applies on ingestion and archive reads; the app applies it again before
admin/API/MCP responses, including during a rolling deployment with an older collector.

`diagnostics.mjs` checks application `/api/ready`, a public 20-row stock scan, scanner interval
and indicator coverage/freshness, a read-only SPY candle sample, data-quality status/issues/metrics,
backtest queue/progress and host memory/load/disk. Market-data exposes authenticated, aggregate
`GET /operations/backtests`, using a read-only database transaction with a 1.5-second statement
deadline. Worker progress records successful polling and lease renewal. Host load is pressure,
not CPU utilization; representative SPY/stock checks do not prove every symbol or market.

Thresholds are explicit. The stock scan accepts 1-100 priced stock rows, since the app clamps
`limit` to 20-100. The SPY sample allows seven calendar days for market closures. Backtest progress honors poll/lease cadence; queue age uses at
least ten minutes. Host memory/disk usage degrades at 90%; five-minute load degrades above 1.5 per
CPU. Disk coverage is the archive volume filesystem, not every mounted disk.

`scanner-coverage` (`assessScannerCoverage`, scanner `/coverage?venue=stocks`) is degraded when
any of these holds. The detail is one sentence, for example "1d: 98.3% of 24162 active rows at the
latest settled session (95% required); 0 intervals on an old version; 0 stale universe intervals;
0 incomplete sweeps."

- **Behind.** Below 95% of the `1d` rows at the latest settled session. When the scanner reports
  `dailySessions` (up to three newest `1d` `as_of` values shared by at least 100 rows, newest
  first) and a per-row `inactive` count, the base is the active rows (`symbols - inactive`). A
  newest session at most 20 hours old may still be open or settling, so the session before it
  counts too: `current = newest + previous`; after 20 hours `current = newest`. The ratio is
  capped at 1. No session or no active row is behind. An older scanner without those fields is
  judged by `atAsOf / symbols`, and the detail says `rows` instead of `active rows`. On 2026-12-09
  13:30 UTC the newest session was 23 hours old and held 16,116 of 24,162 active rows: 66.7%.
- **Old version.** Any interval with `staleVersion > 0`.
- **Stale.** `1d`, `1w` or `1M` with `newestUpdate` more than 48 hours old or more than a minute
  ahead. Data-quality seeds exactly these intervals for every catalogue symbol
  (`CATALOGUE_SEEDED_INTERVALS` in `services/data-quality/src/config.ts`); other intervals hold
  only charted series, whose rows wait for a chart read. `oldestUpdate` is not read.
- **Incomplete sweep.** A `trendlines`, `volumeZones` or `indicatorSignals` row that is unreadable,
  has no symbols, has a `sweptAt` more than a minute ahead, or owes symbols (`missing > 0`) with no
  sweep in the last 48 hours. A row with `missing` 0 is complete whatever its `sweptAt`, the rule
  in [scanner-engine.md](scanner-engine.md).

A malformed row or session list (more than three sessions, `asOf` not strictly descending or
ahead, a non-count, `inactive` above `symbols`) is degraded as invalid data.

`quality-auditors` (`assessQualityStatus`, data-quality `/status`):

- **Sweeps.** A coverage row's limit is `verification.sweepWithinMs[row.mode]` when that is a
  positive number, else `verification.guaranteedWithinMs` (required). A row that reports
  `oldest_check_age_seconds` is outside policy when that age exceeds the limit, or when series
  await a first check (`unchecked > 0`) and `unchecked_wait_seconds` is null or exceeds the limit.
  An older row is outside policy when any series is unchecked or `sweep_age_seconds` is null or
  above `guaranteedWithinMs`.
- **Scanner auditor.** Its last audit is within the larger of 15 minutes and three scanner
  cadences.
- **Quote sentinel.** When `verification.quotes` has `sentinelBatch`, that batch and
  `sentinelCompletedAt` must be within the larger of 15 minutes and three sentinel cadences, with
  at least one quote checked and none mismatched or unavailable. An older payload applies the same
  clauses to `latestBatch` and `lastCompletedAt`, and the detail says "quote auditor".

`quality-issues` ("Data-quality service issues", `assessQualityIssues`) reads the per-kind counts
in `/status`. The open-issue list (`/issues?status=open`) was 218-266 KB on 2026-12-09, across the
probe's 262,144-byte cap. Disabled auditing is unconfigured; more than 500 count rows or a
malformed row is invalid. Open issues of the service-level kinds `worker_failed`,
`financials_worker_stale` and `financials_source_degraded` degrade the check, naming each kind
and count. Every other kind is a data finding that the auditor tracks and repairs: the detail
counts them and they do not degrade the check. A failed per-symbol quote audit also opens a
`worker_failed` issue (key `service:quote-worker:<symbol>`, `services/data-quality/src/worker.ts`)
and counts like any other. Production history to 2026-12-09 holds five, all resolved, all at the
daily 06:00 UTC VM reboot.

`quality-stored-basis` ("Stored price history against the providers", `assessStoredBasis`) reads
the same `/status`: the open `stored_basis_*` counts and `verification.storedBasis`, the
stored-basis probe's state ([market-data-lake.md](market-data-lake.md#candle-audits)).

- Disabled auditing, a probe switched off (`DATA_QUALITY_BASIS_PROBE_ENABLED=0`) or a data-quality
  build from before the probe is unconfigured.
- Any open `stored_basis_unrepaired` issue degrades it: the auditor rewrote the series and it is
  still off the providers' prices, so it needs the owner (`docs/runbooks/data-quality.md`, "Stored
  basis"). Open `stored_basis_mismatch` and `stored_basis_disputed` issues are counted in the
  detail and do not degrade it: the auditor is rewriting the first, and it kept the stored prices of
  the second, which are one provider's, because the providers disagree and neither is proven.
- A probe that has completed no stock for 6 hours degrades it, counted from
  `verification.storedBasis.lastCompletedAt`, or from `worker.startedAt` until the first one
  completes. Production completes 10 a minute at most. The detail names the stock its pass over
  every stock reached last (`passSymbol`).
- Issue counts that are not counts, or a missing worker start time, are degraded as invalid.

The scanner's financials worker reaches these checks only through data-quality:

- **The audit.** `financials_worker_stale` (`services/data-quality/src/scanner-audit.ts`) reads
  `financials_worker_heartbeat`. It opens an issue when the last beat is more than 10 minutes old.
  `financials_worker_stale` is a service-level kind: an open one degrades `quality-issues`.
- **Silent cases.** The audit is silent when the heartbeat row is missing (the worker was never
  enabled) or the table is missing (migration 044 not applied).
- **The quote, Yahoo and fund sources.** `financials_source_degraded` (the same file) reads
  `financials_source_status`, one row per source (migration 045; the two fund rows,
  `tradingview-fund` and `tradingview-fund-series`, with 046), and opens one issue per source
  (key `scanner:financials-source:<source>`) when, in this order:
  1. its `reason` is `protocol`: a quote answer broke the protocol, or the session canary found the
     requested fields missing everywhere. It opens at once, with repair `quote_protocol_review`;
  2. it is `enabled` or `paused`, its `failures` (failures in a row, reset by a success) is at
     least 3, and its last failure is within 24 hours and newer than its last success. One failure
     after a quiet spell, a failed first-ever request or a failed daily request does not open it.
     A new leader keeps the count only while the stored pause runs. Repair `source_outage_review`;
  3. its `beat_at` is more than 10 minutes old while the worker's heartbeat is fresh: a worker
     from before the sources (a rollback) or a status write that keeps failing. Repair
     `source_status_writer`.

  It is silent when the table is missing (045 not applied), a row is missing, or the source is
  `disabled` (its switch is `0`).
- **A missing migration.** Neither the collector nor the scanner's `/health` reads the financials
  tables. A missing migration 044 shows only as `financials worker iteration failed` in the scanner
  log. A missing 045 shows only as the worker's `migration 045 is not applied` line, once per
  10-minute probe.
- **No automatic repair.** The issues' `repair` details (`financials_worker_restart` and the three
  above) name the operator's action. Data-quality does not restart the worker or touch the sources
  ([financials.md](financials.md#operations)).

Three distinct bad observations open an incident; two healthy observations resolve it.
Unconfigured checks cannot recover an open incident. Recurrence creates a new episode; up to
200 episodes persist for 30 days. Viewer refreshes do not advance incident counters. The page
and private MCP expose checks, episodes, collection freshness and notification configuration.
Optional HTTPS webhook delivery requires `OBSERVABILITY_ALERT_WEBHOOK_URL` and a separate
`OBSERVABILITY_ALERT_WEBHOOK_TOKEN` of at least 32 characters. Without a destination, the page
explicitly reports notification delivery unconfigured; incidents still persist.

A deployment that swaps the collector starts a passive candidate, verifies it, stops the prior
archive writer, then authenticates `POST /activate`. The candidate reloads durable state before
writing. Persisted instance identity allows the active collector to resume after a restart.
Archive and host metric mounts are narrow; the app retains no Docker or host filesystem access. No
environment file is rewritten.

A Deploy VM run keeps the running collector when nothing it runs has changed.
`deploy-observability.sh` reuses `procharts-observability` when all of these hold:

- Its image has the release image's layers and config. This is deploy-vm.sh's release signature;
  every commit's image has a new ID, so the ID itself is not compared.
- Its `procharts.observability.config` label equals the SHA-256 of the network name, the
  `docker run` options and mounts, and the rendered env file's content. The label is a digest of
  values `docker inspect` already shows in the container's env.
- It is running, healthy and attached to that network, and `/health` reports `active: true`.

The deploy log then prints "Observability image and runtime configuration unchanged; reusing
healthy collector." `PROCHARTS_FORCE_DEPLOY=1` always swaps. A collector started before this check
existed has no label, so the first deploy with it swaps once.

Any other run swaps the collector, and the swap leaves a gap in event ingestion. The candidate
joins the `observability` network alias before the prior writer stops. From then until
activation, `/events` is either refused or answers 503 "Collector not active", so `/api/telemetry`
answers 503. Measured from code, the gap is about 1.5 s when the old collector is idle and up to
about 16 s when it is mid-collection. On 2026-10-19 it included 10:02:05Z. Browser, mobile and MCP
events sent during the gap are dropped; the CI reporter retries.

## Application and client instrumentation

The application logger captures startup, unhandled Next failures, handled API 5xx responses and
explicit scanner/asset-detail fallback causes with safe error categories. A lake candle read that
returns no candles (`lib/market-data.ts` `fetchLakeCandlesResult`) logs `lake_candles_failed` with
`venue`, `symbol`, `interval`, `limit`, `endTime`, `startTime`, `refreshTail`, `upstreamStatus`
and `lakeError`. A lake 4xx is `error` (the app sent something the lake does not accept), a 5xx,
timeout or transport failure is `warn`, and a caller's own abort is not logged. It is throttled to
one line per series and cause per 10 minutes because the SSE relay re-reads each series every 10 s.
Find it with
`service=app&query=lake_candles_failed`. `/api/stocks/snapshots` counts every symbol it could not
quote into one `stock_snapshot_failures` warn line per process and 15-minute window
(`app/api/stocks/snapshot-failures.ts`). The line carries `responses` (status counts),
`failedSymbols` and up to 10 `samples` per reason (`not_found`, `no_quote_baseline`,
`upstream_error`), and `upstreamErrors` (`timeout`, `network`, `http_<status>`, `other`; a
`network` failure whose undici cause carries a known transport code reads `network:<code>`, e.g.
`network:UND_ERR_CONNECT_TIMEOUT`, from the `NETWORK_CODES` allowlist in
`lib/server-error-diagnostics.ts`). A failure counts only after the route's one retry. A line
per symbol would overflow the 1,000-entry archive, because the data-quality auditor alone asks
for about a thousand unquotable symbols a day. Those symbols answer 404, so they never produce
`api_response_failed`. Find it with `service=app&query=stock_snapshot_failures`. Middleware generates
request IDs and forwards them to downstream scanner calls. Log callers retain route templates,
status and permitted diagnostic codes, never request bodies, headers, identities or query values.

`/api/telemetry` accepts a closed, size-bounded event schema. Browser errors, unhandled rejections,
React error boundaries and periodic heartbeats use same-origin ingress; cross-origin browser
writes are rejected. Native mobile reports its boundary/native-handler errors and heartbeat
with a verified Supabase bearer. Client MCP and CI need a dedicated ingestion bearer, using
`OBSERVABILITY_INGEST_TOKEN` or SHA-256 of `procharts-telemetry:` plus the trimmed admin password.
This domain differs from the collector token. Health-read tokens cannot ingest events. The app
forwards accepted events server-side to authenticated collector `/events`; clients never obtain
the collector credential. Both ingress and collector enforce size and rate limits.

Mobile and browser events contain categories and route templates, not raw messages/stacks.
Native capture preserves the prior fatal handler. Stdio MCP sends optional heartbeat and failed
tool outcomes over HTTPS while stdout remains JSON-RPC only. Set `PROCHARTS_TELEMETRY_URL` and
`PROCHARTS_TELEMETRY_TOKEN` in the MCP client's environment to opt in. CI's workflow completion
reporter uses the same-named repository variable and secret, reporting workflow/deployment
outcomes without job-log contents. The reporter's job runs on `procharts-ci` (VM 104) and checks
out trusted default-branch code. It skips a Scanner availability run that concluded `success` or
`cancelled`, so the five-minute monitor does not queue a second job per tick on the one runner while
healthy (deploy-and-infra.md, "Scanner availability monitoring").
`scripts/report-observability.mjs` handles failures as follows:

- It retries a 5xx or a network failure after 5, 10 and 20 s. That covers the collector gap and
  brief edge errors, but not a VM reboot.
- The worst case is 4 attempts of 10 s plus 35 s of waits, about 75 s, inside the job's
  `timeout-minutes: 2`.
- A 3xx or 4xx fails at once, since these are configuration errors. A 429 also fails at once,
  because its 60 s `retry-after` exceeds the job's limit.
- The failure line names the HTTP status or the network error code. It never prints fetch's own
  message, which can contain the header value.
- Delivery is at least once: a retry after a slow store can archive the same run twice.

These sources describe received events, not the health of all clients. No event means
unconfigured; aged events mean stale. Native capture requires an updated installed build,
client MCP requires explicit configuration, and CI requires its repository configuration.
Arbitrary browser console output, native device logs, complete CI job logs and distributed traces
are outside this bounded event collection. The original [quality review](../verification/health-quality-review.md)
remains historical evidence; remediation proof is recorded separately.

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
