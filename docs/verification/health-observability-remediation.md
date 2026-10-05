# Health and logging remediation

Date: 2026-10-05. Follow-up to [the quality review](health-quality-review.md).

## Changes

- Removed command-line/environment journal metadata and strengthened shared redaction, including
  whitespace/quoted credentials, authorization text, sensitive object keys and archive re-reads.
  The app redacts collector entries again before admin/API/MCP delivery.
- Application error severity takes precedence over journal transport priority. Partial source
  failures remain visible. Shared inventory preserves all 26 sources through collector outages.
- Collection runs independently of reads; overlapping requests share work and old snapshots are
  explicitly stale. Same-filter app fallbacks preserve prior logs, changed filters clear them,
  and stale collector archive responses can still deliver newly ingested events.
- Durable per-service history, operational checks, persistent incident episodes, notification
  status and browser/mobile/MCP/CI event ingestion now have concrete implementations. Dashboard,
  API and private MCP expose the resulting evidence and its limits.
- Handled API failures and degraded scanner/asset-detail responses report safe diagnostic causes
  and server-generated correlation IDs. Client events contain safe categories and route templates.

## Verification

Gallery reviewed at 1440px and 390px under both theme selections. Existing admin tokens/styles
remain unchanged. Operational and incident tables scroll inside their own regions.

Fifty-four collector tests cover redaction, severity, coalescing, stale responses, archive persistence,
search ordering, per-service quotas, bounded ingress, safe deployment activation and notification
retry limits. Operational tests cover malformed and stale upstream data, functional samples,
read-only backtest diagnostics and host thresholds. App tests cover response validation, fallback
inventory, rolling-deployment redaction, token authorization and real MCP protocol interactions.

Twelve health browser scenarios pass: seven admin-health, four API-token/MCP access and one runtime-telemetry scenario. Chromium DevTools capture covers: actual login and
local fallback, fixture filters including real timestamp selection, scoped services/checks/incidents,
partial sources, export, pause/resume, stale data and session expiry. No runtime exceptions or
unexpected request failures; HTTP 401/503 are deliberate fixtures. The telemetry fixture records cancelled intercepted 204 keepalive requests separately; no noncancelled request failures or runtime exceptions occurred. Deployment results are recorded below when complete.

Thirty-three health/telemetry tests, 87 market-data tests, the production Next build, TypeScript, focused ESLint, design token parity and VM deploy regressions pass. Separate tests cover configurable cadence and native AbortController compatibility. A CI mobile failure exposed duplicate sibling keys introduced by the telemetry mount. Prefixing the
telemetry key preserves account remount behavior and fixes the React identity collision. All 40
mobile-web Playwright scenarios now pass locally; the two affected scenarios have no console
errors or failing HTTP responses in their traces. Screenshots were inspected and raw artifacts removed.
Native validation uses an 836-module iOS Metro bundle, actual React Native AbortController tests and type/lint checks; XcodeBuildMCP is not
available in this session, so no installed-device run is claimed. Browser and service fixtures do
not establish production provider or native runtime health.

## Configuration and remaining boundaries

GitHub telemetry endpoint and a dedicated ingestion secret were configured privately. No secret
value, operator-owned environment file or AGENTS.md was modified or committed. Native telemetry
requires a released updated app; standalone MCP clients opt in with their ingestion configuration.
Those surfaces remain explicitly unconfigured until they send events.

Log history is capped at 24 hours, 1,000 entries / 1 MiB per service. Per-collection source tails
are capped at 300 lines / 256 KiB. Bursts, rotation and collector downtime can create gaps. Incidents
retain at most 200 episodes for 30 days. Stock/SPY samples are representative checks, not proof of
every symbol and asset class. Host disk status covers the archive filesystem, and CPU reports load
pressure rather than utilization. Full console/device/CI logs and distributed tracing are not
collected by the closed telemetry schema.

The exposed Cloudflare Tunnel token requires provider-side rotation. Redaction prevents further
disclosure through the health surfaces; it cannot revoke a credential already exposed. No authorized
Cloudflare management credential is present. The user was asked for provider access or rotation without placing credentials in chat. Optional incident webhook delivery remains unconfigured until
an operator supplies a destination and separate authentication token.

## Release evidence

Independent review covered redaction and ingestion boundaries, scoped stale responses, safe cause
reporting, native transport compatibility and journal crash ordering. The final review found no
remaining code blocker. Real hardened Docker Node 22 verification passed unauthorized/passive
rejection, activation, durable ingestion, redaction, restart and old-writer/replacement handover.
Linux Docker capacity testing retained 26 MiB across 26 services with 263.6 MiB peak RSS under
a 512 MiB container cap, 160 MiB Node heap and half a CPU. Event-write regression proves 100
ingestions leave the checkpoint unchanged until compaction. All owned Docker fixtures were removed.
CI, merge and deployment receipts are tracked by the implementation pull request; production
observations are separate from the fixture and local-container evidence above.


### Production release

[PR 589](https://github.com/rabinovich101/ProCharting/pull/589) passed all CI checks and merged as `a41be6b4`. [VM deployment 37351269780](https://github.com/rabinovich101/ProCharting/actions/runs/37351269780) succeeded. Live verification confirms 26 services and sources, 12 operational checks, advancing collection/check timestamps, active archive ownership, enforced retention bounds, and authenticated snapshot access. Redaction probes passed with zero exposed command-metadata fields and zero additional redaction candidates in the bounded sample. This does not establish absence across all historical logs.

Real production login, service navigation, changed log filters, empty results, pause/resume, and the 390px layout passed. DevTools recorded zero Console errors or runtime exceptions. Three edge 503 responses were `Prefetch` requests with `Sec-Purpose: prefetch`; navigations and health-data reads succeeded. External Google/Cloudflare analytics DNS lookups failed in the test environment, and superseded navigation/fetch requests were cancelled. Browser telemetry arrived in the collector.

The first workflow reporter run failed before execution because the organization rejects tag-based action references. The follow-up pins checkout and setup-node to the same complete commit hashes used by CI. Its post-merge delivery receipt remains tracked in the follow-up PR. Operational degradation and missing-source states remain visible; they are not reported as healthy merely because the monitoring UI works.

### Journal follow-up

The live journal probe found a second release issue: requesting 300 complete journal records exceeded the 256 KiB buffer, discarded output, and selected older records after the time cutoff. A source-field allowlist and newest-first traversal returned 300 recent Cloudflare records in 94 ms. The reader now retains complete records when a byte limit or two-second deadline interrupts output, merges journal directories by timestamp, and distinguishes absent optional directories from failed existing sources. Nine additional regressions cover these cases, including oversized first records; all 63 collector tests pass. Post-deployment receipts remain tracked in the follow-up PR.
