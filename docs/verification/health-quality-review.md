# Health and logger quality review

Reviewed on October 5, 2026 against `df5eeee0` and the authenticated production
page at `/admin/health`. The page is useful for inspecting VM services and recent
logs, but it does not cover the whole project. A live credential-redaction defect
and unreliable severity classification need attention before relying on its logs
for incident investigation or export.

During review, `75d0901d` added health API tokens and private MCP access. The changed
redactor and new read endpoints were inspected separately: the findings remain
valid. When deployed, authenticated health-token readers can also receive the
unredacted context through `/api/observability` and MCP `get_health_logs`. This
additional exposure is established by source inspection; those token endpoints
were not exercised against production in this review.

## Production observations

At approximately 19:09 Asia/Jerusalem, the dashboard showed 22 services: 17
healthy, 3 degraded, 2 unavailable, and none unconfigured. Redis, Supabase REST,
and Edge functions were degraded. Supabase Analytics and the Supabase Vector
collector were unavailable. These are the dashboard's reported states, not an
independent finding that each affected service is broken: Redis reported missing
host readiness information, while REST and Edge functions lacked a passing
container readiness check.

The overview reached its 500-entry limit. On the Cloudflare Tunnel detail page,
62 displayed messages containing `ERR` were classified as `info`. Selecting
Error produced `No matching logs`. Browser console inspection returned no errors
or warnings during these interactions.

One journal context contained the Cloudflare Tunnel credential in `_CMDLINE`.
The credential is intentionally omitted from this review. No production log
export was downloaded, no credential was exercised, and no production service
configuration was changed.

## Findings

| Priority | Finding                                                               | Evidence and effect                                                                                                                                                                                                                                                                                                                                                                                            | Recommended change                                                                                                                                                                 |
| -------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1       | Command-line credentials are exposed in log context                   | [`redaction.mjs`](../../services/observability/src/redaction.mjs) omits `_CMDLINE` from sensitive fields and its credential regex requires `:` or `=`. `--token value` survives normalization. This was observed live and reproduced with a synthetic token. Context is sent to the browser and included by the export function.                                                                               | Allowlist useful journal fields, omit command-line/environment metadata, cover whitespace credential forms with regression tests, and rotate the exposed tunnel token.             |
| P2       | Error and warning filters miss real events                            | [`normalizeLog`](../../services/observability/src/snapshot.mjs) gives journal `PRIORITY=6` precedence over application `ERR` messages. Docker stream metadata is discarded; the market-data `console.warn` message `invalid provider candle omitted` normalizes to `unknown`. The live Error-filter check confirmed the tunnel case.                                                                           | Parse supported application severity explicitly and adopt structured levels at service logging boundaries. Do not treat every stderr entry as an error.                            |
| P2       | Handled application failures lack structured cause logs               | [`instrumentation.ts`](../../app/procharts/instrumentation.ts) emits startup and Next request-error events. The catch in [`/api/scanner`](../../app/procharts/app/api/scanner/route.ts) returns 502 without logging; handled failures do not reach the unhandled-error hook. Access logs can show the status but lose the cause.                                                                               | Log unexpected failures and degraded fallbacks at their handling boundary, with safe route/event fields and correlation IDs. Keep normal pending/cancelled work out of error logs. |
| P2       | Concurrent reads can empty logs and report a false collector outage   | [`server.mjs`](../../services/observability/src/server.mjs) permits one collection globally and returns 429 on overlap. [`getHealthSnapshot`](../../app/procharts/features/health/server/health-snapshot.ts) converts that response into an unavailable collector with empty logs. A local integration reproduction used the real modules: the second call returned zero logs while the first later succeeded. | Coalesce or queue bounded snapshot work and represent busy/stale results without discarding the last valid snapshot. Propagate cancellation where supported.                       |
| P2       | Green app, proxy, and tunnel cards do not establish product readiness | [`probes.mjs`](../../services/observability/src/probes.mjs) targets `/api/health`, which checks process/release liveness. It does not use the existing [`/api/ready`](../../app/procharts/app/api/ready/route.ts) dependency checks or execute product operations.                                                                                                                                             | Show liveness, dependency readiness, and functional checks separately. Start with app readiness and representative scanner/candle operations.                                      |
| P2       | Partial log loss is labeled Available                                 | [`collectSnapshot`](../../services/observability/src/snapshot.mjs) reports `available` when any source is readable. A two-instance reproduction with one failed log read stayed healthy/available. The partial warning is only in source detail, which the dashboard can leave collapsed.                                                                                                                      | Add a visible partial-coverage state, with per-instance failure information.                                                                                                       |
| P2       | Collector failure changes the apparent deployment inventory           | The collector defines 22 services, but the fallback defines 11. Eleven Supabase components disappear; their detail pages can claim the service is not in the deployment. This also occurred in the concurrency reproduction.                                                                                                                                                                                   | Share the service inventory and keep unavailable or unknown services visible during collector failure.                                                                             |

The Response value on each card is collection duration, including log reads, not
application request latency. It should be labeled accordingly or replaced with
a separately measured probe duration.

## Coverage

| Area               | Present                                                                                       | Missing or limited                                                                                                                                                                     |
| ------------------ | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| VM inventory       | Five application services, Redis, 13 Supabase components, Caddy, Cloudflare Tunnel, collector | Inventory is fixed; missing, disabled, and optional components are not distinguished consistently.                                                                                     |
| Operational checks | Docker health state, app/public liveness, optional authenticated Redis PING                   | Application dependency readiness, data freshness, scanner coverage, audit backlog, stuck backtests, host disk/memory/CPU.                                                              |
| Runtime logging    | Allowlisted Docker tails, Caddy access log, fixed systemd journals; JSON and legacy text      | Consistent structured events, trustworthy levels, request/trace correlation, complete handled-error coverage.                                                                          |
| Retention          | Up to 300 lines and 256 KiB per source; 500 displayed entries                                 | No durable archive or complete 24-hour search. Filtering happens after bounded source reads; older matches may already be excluded. Container replacement and rotation remove history. |
| Product surfaces   | VM services supporting web and hosted MCP                                                     | Browser errors, chart/stream behavior, native mobile, client-side stdio MCP, GitHub Actions and deployment outcomes are outside this viewer.                                           |
| Incident response  | Manual refresh, polling, filters, context, visible-result export                              | Dashboard alerting and incident history. The separate scanner availability monitor is not integrated into these cards.                                                                 |

Useful existing inputs include scanner `/coverage` and data-quality `/status`,
`/issues`, and `/metrics`. None is incorporated into this dashboard's health
assessment. A running data-quality process can also answer `/health` while its
auditor is disabled.

## Verification and limits

- Existing health backend tests: 7 passed. Collector/deployment tests: 15 passed.
- Existing admin-health Playwright suite: 6 passed, including real local admin
  login/access protection, local missing-collector behavior, filters, context,
  export, polling, recovery, session expiry, and desktop/390px layout.
- Playwright DevTools evidence showed no runtime exceptions, failed requests, or
  unexpected console errors. The recovery test deliberately returned 503 and 401.
- Interactive log/service responses in that suite are fixtures. Those passes do
  not establish live provider health or production ingestion completeness.
- The reported test runs used `df5eeee0`; they do not cover the new token-management
  workflow in `75d0901d`. The original collector defects were rechecked against
  the new revision, including a synthetic command-line-token reproduction.
- Separate local reproductions confirmed command-line redaction bypass, incorrect
  severity, concurrent-read fallback, and partial-source presentation.
- Live browser checks established the displayed service counts, actual tunnel
  severity mismatch, Error-filter result, and credential exposure. No live fault
  injection, export download, token rotation, or service changes were performed.
- This review changes documentation only. Raw test screenshots, traces, downloads,
  and generated Next.js output are removed after inspection; sanitized textual
  proof remains under `.cache/verification/health-quality-review`.

Fix credential exposure first, then severity and handled-error coverage, then
collector concurrency and readiness reporting. These are recommendations; this
review does not claim the defects are fixed.


## Remediation follow-up

The follow-up implementation is documented in
[health-observability-remediation.md](health-observability-remediation.md). The findings and live
observations above describe the pre-fix deployment; they are retained as evidence, not current
claims about the repaired collector. Token rotation requires separate provider access.
