# Health page: unavailable and degraded items (2026-12-09)

Scan of `https://tradingvoo.com/admin/health` at 13:30 UTC through the read-only health API, the
VM (`docker ps`, service `/status` and `/coverage`, read-only SQL) and the code. Planning and all
production reads stay in the parent session. One Opus session executes each task below and does
only what its brief says.

## What the page showed

26 services: 18 healthy, 4 degraded, 2 unavailable, 2 unconfigured. 12 operational checks: 9
healthy, 2 degraded, 1 unavailable. Notification delivery unconfigured. Three incidents
(`quality-auditors`, `quality-issues`, `scanner-coverage`) have been open since the checks were
added on 2026-10-05; none of the three has ever been healthy.

## Findings

| Item | Shown | Cause (evidence) | Kind |
| --- | --- | --- | --- |
| Supabase REST | degraded | `supabase-rest` runs with no Docker health check. `GET http://supabase-rest:3000/` answers 200 from the collector's network. | check gap |
| Edge functions | degraded | `supabase-edge-functions` runs with no Docker health check. `GET :9000/hello` answers 200. Only the upstream sample functions exist. | check gap |
| Supabase Analytics, log collector | unavailable | Upstream moved both to the optional `docker-compose.logs.yml`; the VM does not run it. | not deployed |
| Web clients, CI | degraded | `services/observability/src/server.mjs:183` sets `degraded` whenever any telemetry exists, fresh or not. Last events were 2 and 5 minutes old. | check bug |
| Mobile, MCP clients | unconfigured | No telemetry was ever sent. Mobile needs a released signed-in build; MCP needs `PROCHARTS_TELEMETRY_URL` and `PROCHARTS_TELEMETRY_TOKEN` in the MCP client's environment. | owner step |
| Alerts service | not listed | `alerts-alerts-1` runs healthy since #759 but is in neither `service-registry.json` nor the Compose allowlist in `sources.mjs`. | inventory gap |
| `quality-issues` | unavailable | The probe downloads `/issues?status=open` (200 rows). Twelve samples ranged 218,666 to 265,771 bytes against the probe's 262,144 cap. Under the cap the rule still reads "any open issue is degraded" with 22,262 open. | check bug |
| `quality-auditors`: quote auditor | degraded | `latestBatch` is overwritten by the one-symbol audit that follows every daily tail job, so one unquotable symbol reads as the auditor failing. Separately the 19-symbol sentinel batch itself failed whole twice in 45 minutes (`/api/stocks/snapshots` answered 502, upstream `network`). | check bug, plus a real intermittent fault |
| `quality-auditors`: sweeps | degraded | 22 of 22 sweeps are older than the 24 h figure the service calls `guaranteedWithinMs`. Measured oldest check: tail 76 h (`1d`; 52 to 58 h elsewhere), history 121 h (`1w`, `1M`; 88 to 119 h elsewhere), 3,350 audits an hour against 160,518 jobs. The queue heads are 52 h (tail) and 97 h (history) past due. The Alpaca Basic limit (200 calls a minute, shared with the lake and the nightly job) leaves no room to double it. New series wait in the same queue, so 488 are unchecked. | capacity against policy |
| `scanner-coverage`: sweeps | degraded | All five registered sets have `missing: 0`. The rule calls a set incomplete when `sweptAt` is older than 48 h; `scanner-engine.md` defines a defect as `missing` above zero on an old sweep. | check bug |
| `scanner-coverage`: stale | degraded | `oldestUpdate` is the minimum over every row; 996 daily rows belong to listings that stopped more than 14 days ago and never update. Intraday intervals hold about 200 charted series with no universe-wide producer. | check bug |
| `scanner-coverage`: 95% | degraded | 16,116 of 25,158 daily rows were at the 12-08 session, 7,634 at 12-07. Real: the nightly job was killed. On a good night 23,750 of 24,162 active rows (98.3%) reach the session, but the 996 inactive rows pull the all-rows figure to 94.4%. | real defect, plus a check bug |
| Nightly "Maintain Daily Market Data" | not on the page | Cron is 21:30 UTC; GitHub created the last 30 runs between 00:54 and 21:02 UTC the next day. A run takes 2 h 35 m and the VM reboots at 06:00 UTC, so a start after about 03:25 dies: 7 of the last 30 runs ended at 06:00:2x with the step cancelled (11-10, 11-17, 11-24 to 11-27, 12-09). Nothing retries. | real defect |
| `worker_failed` `service:maintenance:lake-consistency` | inside `quality-issues` | Open since 09-28, 942 occurrences, last at 06:05 today, five minutes after the reboot. The row records only `errorCategory: "Error"`. Cause not confirmed. | unconfirmed |
| Notification delivery | unconfigured | `OBSERVABILITY_ALERT_WEBHOOK_URL` and `OBSERVABILITY_ALERT_WEBHOOK_TOKEN` are not set for the Deploy VM workflow. | owner step |

## Target state per item

No threshold is loosened to make a card green. Each rule change below is tied to the documented
design or to a measured number, and each session writes the rule into the architecture doc.

- **REST, edge functions:** the collector probes a fixed URL from the registry when a running
  container defines no Docker health check. Healthy only if the probe answers 2xx.
- **Analytics, log collector:** `optional` in the registry. Absent reads `unconfigured`, "Optional
  component is not deployed on this host." Present, they follow the normal rules.
- **Web clients, CI:** fresh telemetry is `healthy`, aged telemetry `degraded`, none `unconfigured`.
- **Alerts:** a 27th service, listed after data-quality.
- **`quality-issues`:** reads the per-kind counts `/status` already returns. Degraded when a
  service-level kind is open (`worker_failed`, `financials_worker_stale`,
  `financials_source_degraded`); the open data-issue total is reported, not judged. It will read
  degraded while the lake-consistency issue is open, which is true.
- **`quality-auditors`:** judges the sentinel batch, and judges sweeps and first-check waits
  against targets the service reports per mode (96 h tail, 7 d history, both environment-tunable). These sit about 25% and 40% above today's oldest check: they report a slowdown from the measured baseline, not daily verification of every series.
- **`scanner-coverage`:** daily rows are judged against the newest session at least 100 rows
  share, over active rows; a session younger than 20 h may still be settling, so rows at the
  previous session count until then. Old versions fail on every interval. Staleness reads the
  newest write of the three universe-wide intervals. Sweeps follow the documented `missing` rule.
  Today this rule reads degraded at 66.7%, which is the nightly job's failure.
- **Nightly job:** a first-attempt failure is rerun once, so a reboot kill restarts at about 06:03.

## Tasks

Opus 5.5 for all four. Effort is set per task.

### 1. Health collector rules and inventory: effort high

`services/observability`, the app's health fallback test, `docs/architecture/observability.md`.

- [ ] Registry: `alerts` entry; `readinessUrl` on REST and edge functions; `optional` on analytics
  and the log collector. `alerts` in the Compose project allowlist.
- [ ] Readiness probe for a running container with no Docker health check; URL host must be one
  of the definition's container names.
- [ ] Optional absent service and its log source read `unconfigured`.
- [ ] Logical services: `healthy` when telemetry is fresh.
- [ ] `assessScannerCoverage`, `assessQualityStatus`, `assessQualityIssues` rewritten to the
  target rules, each accepting the payload before and after tasks 2 and 3.
- [ ] Tests for both payload generations; app fallback count 26 to 27; docs; health feature map.

### 2. Scanner `/coverage` payload: effort medium

`services/scanner`, `docs/architecture/scanner-engine.md`.

- [ ] `coverage[].inactive`: rows more than `SCANNER_INACTIVE_AFTER_MS` before the interval's `asOf`.
- [ ] `dailySessions`: the three newest `1d` `as_of` values that at least
  `SCANNER_STALLED_SESSION_MIN_ROWS` rows share, newest first.
- [ ] Bounded like the other coverage reads. No migration, no algo-version bump.

### 3. Data-quality `/status` payload: effort medium

`services/data-quality`, its README and `docs/architecture/market-data-lake.md`.

- [ ] `verification.quotes.sentinelBatch` and `sentinelCompletedAt`, written only by the sentinel run.
- [ ] `verification.sweepWithinMs.{tail,history}` from two new settings (96 h, 7 d).
- [ ] `coverage[].oldest_check_age_seconds` and `coverage[].unchecked_wait_seconds`.
- [ ] `worker_failed` log line carries a bounded, redacted error message, so the
  lake-consistency failure can be read after the next reboot.

### 4. Nightly job rerun: effort medium

`.github/workflows`, `docs/architecture/deploy-and-infra.md`.

- [ ] New workflow: when "Maintain Daily Market Data" completes with `failure` on attempt 1, rerun
  its failed jobs once.
- [ ] Written answer, no code change: does a run that starts while the US session is open store
  the forming daily bar?

## Order and deploys

Tasks 2, 3 and 4 touch separate files and run in parallel with task 1; task 1 accepts both payload
shapes, so merge order does not matter. Sessions stop at a green PR. The parent session merges
one PR at a time and waits for its deploy to finish before the next: every merge deploys through
the `procharts-vm-deploy` group, the nightly job holds that group for about 2.5 hours, and a
pending run in the group is cancelled when another queues behind it. The parent checks the
production page after each deploy and does not dispatch a catch-up nightly run while merges are
in flight.

## Expected page after all four deploy

- Healthy: REST, edge functions, CI, alerts (new). Web clients: healthy while a browser has
  reported in the last 15 minutes, degraded otherwise.
- Unconfigured: analytics, log collector, mobile, MCP clients, notification delivery.
- `quality-auditors`: healthy while the sentinel batch passes and the sweeps stay inside 96 h and
  7 d. A failed sentinel batch (two of nine in the sampled 45 minutes) turns it degraded for up to
  five minutes.
- `quality-issues`: degraded while a `worker_failed` issue is open. All 15 on record were raised
  at the 06:00 UTC reboot; the lake-consistency one stays open for hours, until a full pass ends.
- `scanner-coverage`: degraded from 20 h after a session opens (about 10:30 UTC) until the nightly
  run for it has completed. Four of the seven December runs finished after that hour, so this
  check stays red on most mornings until the nightly trigger is moved.

## Open after this work

- [ ] Nightly trigger: GitHub's schedule starts the job 3.5 to 23.5 hours late. A rerun covers the
  reboot kill, not the late start. Owner decision: start it from the VM, or keep GitHub's schedule.
- [ ] `/api/stocks/snapshots` answers 502 with upstream `network` errors a few times an hour.
- [ ] `service:maintenance:lake-consistency`: read the new log line after the next 06:00 UTC reboot.
- [ ] Owner steps: alert webhook URL and token for Deploy VM; MCP telemetry variables.
- [ ] Owner decision: audit sweep targets of 96 h and 7 d, or 24 h with about three times the
  provider throughput.
- [ ] `FUNCTIONS_VERIFY_JWT` is `false` and `/functions/v1/*` is public; only the sample `hello`
  function is deployed.
