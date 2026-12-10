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

- [x] Registry: `alerts` entry; `readinessUrl` on REST and edge functions; `optional` on analytics
  and the log collector. `alerts` in the Compose project allowlist.
- [x] Readiness probe for a running container with no Docker health check; URL host must be one
  of the definition's container names.
- [x] Optional absent service and its log source read `unconfigured`.
- [x] Logical services: `healthy` when telemetry is fresh.
- [x] `assessScannerCoverage`, `assessQualityStatus`, `assessQualityIssues` rewritten to the
  target rules, each accepting the payload before and after tasks 2 and 3.
- [x] Tests for both payload generations; app fallback count 26 to 27; docs; health feature map.

### 2. Scanner `/coverage` payload: effort medium

`services/scanner`, `docs/architecture/scanner-engine.md`.

- [x] `coverage[].inactive`: rows more than `SCANNER_INACTIVE_AFTER_MS` before the interval's `asOf`.
- [x] `dailySessions`: the three newest `1d` `as_of` values that at least
  `SCANNER_STALLED_SESSION_MIN_ROWS` rows share, newest first.
- [x] Bounded like the other coverage reads. No migration, no algo-version bump.

### 3. Data-quality `/status` payload: effort medium

`services/data-quality`, its README and `docs/architecture/market-data-lake.md`.

- [x] `verification.quotes.sentinelBatch` and `sentinelCompletedAt`, written only by the sentinel run.
- [x] `verification.sweepWithinMs.{tail,history}` from two new settings (96 h, 7 d).
- [x] `coverage[].oldest_check_age_seconds` and `coverage[].unchecked_wait_seconds`.
- [x] `worker_failed` log line carries a bounded, redacted error message, so the
  lake-consistency failure can be read after the next reboot.

### 4. Nightly job rerun: effort medium

`.github/workflows`, `docs/architecture/deploy-and-infra.md`.

- [x] New workflow: when "Maintain Daily Market Data" completes with `failure` on attempt 1, rerun
  its failed jobs once.
- [x] Written answer, no code change: does a run that starts while the US session is open store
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

## Outcomes (2026-12-10)

Merged and deployed: #781 (scanner `/coverage`), #783 (data-quality `/status`), #784 (collector
rules and inventory), #785 (nightly rerun), #786 (snapshots: bounded Yahoo attempts, official
daily close), #787 (VM 104 dispatch timer and session guard), #796 (one-off job containers).
#790 was folded into #786. #791 was a duplicate of #781, re-opened from its squash-merged branch,
and was closed.

| Item | 12-09 13:30 UTC | 12-10 02:49 UTC | Note |
| --- | --- | --- | --- |
| Services | 18 healthy, 4 degraded, 2 unavailable, 2 unconfigured (26) | 22 healthy, 1 degraded, 4 unconfigured (27) | degraded: Web clients |
| Checks | 9 healthy, 2 degraded, 1 unavailable | 11 healthy, 1 degraded | degraded: `scanner-coverage` |
| REST, edge functions | degraded | healthy | readiness probe |
| Analytics, log collector | unavailable | unconfigured | not deployed on this host |
| CI | degraded | healthy | fresh telemetry |
| Web clients | degraded | degraded while no browser is open | see Decisions |
| Alerts | not listed | healthy | 27th service |
| `quality-issues` | unavailable | healthy | degraded after 23:20 UTC, healthy by 00:34 UTC, see Verified |
| `quality-auditors` | degraded | healthy since 12-09 21:22 UTC | sentinel batch 19 of 19 |
| `scanner-coverage` | degraded | degraded, 77.3% and rising | see Scanner coverage |
| Market data | healthy | healthy | degraded during each refresh until #796, see One-off job containers |

### Verified in production

- Snapshots (#786): `/api/stocks/snapshots?symbols=MU,AAPL,SPY` returns MU `previousClose` 665.15
  with the 12-08 session's `previousCloseTime`. The sentinel batch has been 19 of 19 since the
  deploy, apart from one 18 of 19 batch at 21:15:38 UTC during a blue-green swap.
- Nightly run 48407709152 (dispatched 12-09 21:19 UTC, the first run with #787): the guard job ran
  on the VM and logged "Refreshing up to now."; the refresh took 2 h 34 m; 12,779 of 12,904 stock
  series completed and 125 answered "No candles available in the current tail window", the same
  count as the runs of 12-05 and 12-08.
- Guard skip: run 48437703677 (dispatched 12-10 00:13 UTC, after the tick) refreshed in full in
  2 h 32 m. Run 48459491501, dispatched at 02:48 UTC, ended 27 seconds after it started: the guard
  logged "Skipping the refresh. Run 48437703677 (workflow_dispatch) already refreshed since
  2026-12-09T21:30:00.000Z." and the refresh job was skipped.
- `worker_failed` carries its message (#783): `maintenance:retention` failed at 12-09 23:20:14 UTC
  with `57014`, "canceling statement due to statement timeout" (the service's 45 s limit), while
  the refresh was writing. `quality-issues` read degraded after it and healthy again by 00:34 UTC,
  once the next hourly pass had resolved the issue. No change: one timeout under the nightly write load, cleared
  by the worker's own retry.

### Scanner coverage

The nightly job refreshes 12,904 listed symbols. The scanner holds 24,200 active daily rows; the
other 11,300 are mostly OTC listings, and three steps carry them:

1. The data-quality session census suspects a series that lacks a bar at a time at least half of
   the busiest time's symbols hold (`SESSION_PEAK_FRACTION` 0.5 in `session-coverage.ts`) and
   promotes its tail audit. The nightly job's 12,800 bars are 55% of a full session, so a session
   qualifies only once the nightly job has written it.
2. Promoted tail audits write the OTC bars at 1,100 to 1,300 an hour: the 12-04 session between
   08:00 and 18:00 UTC on 12-05, the 12-07 session between 10:00 and 16:00 UTC on 12-08.
3. During the next session the scanner folds its delayed session bar over a series whose stored
   tail is the previous session.

The 12-08 session's nightly run was killed by the 06:00 UTC reboot. The session never reached half
of the peak, the census promoted 3 to 25 series a pass (logs of 18:05 to 23:35 UTC on 12-09)
instead of 326, and the audit wrote 250 to 650 bars an hour for it. About 8,300 OTC rows then stayed at 12-07: with no stored 12-08 bar the
12-09 session bar cannot fold. After run 48407709152 ended at 00:03 UTC the census found 500
candidates and promoted 326 a pass. Measured on the scanner's `/coverage` (rows at 12-09, 12-08,
12-07):

| UTC | 12-09 | 12-08 | 12-07 | Check |
| --- | --- | --- | --- | --- |
| 12-09 21:22 | | | | 41.7% |
| 00:05 | 13,474 | 1,979 | 8,348 | 63.9% |
| 00:27 | 13,694 | 2,306 | 7,801 | 66.1% |
| 01:38 | 14,194 | 3,274 | 6,334 | 72.2% |
| 02:48 | 14,733 | 3,973 | 5,097 | 77.3% |

About 1,200 rows an hour leave 12-07. The check counts the 12-08 rows until 10:30 UTC and only the
12-09 rows after it: the figure drops to about 61% at 10:30 UTC (14,733 of 24,201 on the 02:48
numbers) before it climbs again, and can stay degraded through 12-10.

Until the audit has written both sessions for those rows the check reads degraded, which is true.
Nothing is changed in the rule or the census. The cause is the missed nightly run, which #785
(rerun) and #787 (21:30 UTC dispatch) address.

### One-off job containers

At 00:16 UTC the Market data card read degraded, "A running instance failed its readiness check."
The refresh runs `docker compose run` in the `market-data` project; its container inherits the
service's health check without running the server and is `unhealthy` for the whole run. The
collector counted it as an instance, so the card was degraded for 2.5 hours of every night. #796
makes `matchesService` refuse a container labelled `com.docker.compose.oneoff=True`. It deployed
at 02:54 UTC, after the night's last refresh, and the running collector's `sources.mjs` holds the
rule. The card itself is checked during the next refresh, after the 12-10 21:30 UTC tick.

### Decisions

- Web clients: no change. The card is healthy while any browser tab has reported in the last 15
  minutes, including the health page itself, and degraded when nobody has the app open. Logical
  services raise no incident and no alert.
- Audit sweep targets stay at 96 h (tail) and 7 d (history), the measured baseline plus 25% and
  40%. A 24 h target needs about three times the provider throughput, which the Alpaca Basic plan
  (200 calls a minute) does not have.
- The guard counts a run only when it was created at or after the 21:30 UTC tick. Run 48407709152
  was dispatched by hand at 21:19 UTC, so the next run that night refreshed in full again.
- The census threshold has a margin of five points (55% against 50%). If the OTC share of the
  universe grows by a tenth, a session stops qualifying after a normal nightly run and the OTC
  half falls back to the ordinary rotation. Recorded here; not changed.

## Open after this work

- [x] Nightly trigger: #787 adds the 21:30 UTC dispatch from VM 104 and the session guard. The
  timer is not installed yet (owner step below); until then GitHub's late schedule is the only
  automatic trigger and each run warns "No workflow_dispatch run since tick".
- [x] `/api/stocks/snapshots` 502 with upstream `network` errors: #786.
- [ ] `service:maintenance:lake-consistency`: read the `errorMessage` of its `worker_failed` log
  line after the next 06:00 UTC reboot.
- [ ] #796 in production: during the next refresh a `market-data-market-data-run-<id>` container
  exists and the Market data card stays healthy.
- [ ] `scanner-coverage` back at 95%: read the check after the audit has written the 12-08 and
  12-09 sessions for the OTC rows.
- [ ] Owner steps: install the VM 104 dispatch token (`infra/github-runner/README.md`, "Workflow
  dispatch timers", "Install (owner)"); `OBSERVABILITY_ALERT_WEBHOOK_URL` and
  `OBSERVABILITY_ALERT_WEBHOOK_TOKEN` for Deploy VM; `PROCHARTS_TELEMETRY_URL` and
  `PROCHARTS_TELEMETRY_TOKEN` in the MCP client's environment; `PROCHARTS_HEALTH_URL` in the
  workstation `.env` still names the old domain; it should be
  `https://tradingvoo.com/api/observability`.
- [ ] `FUNCTIONS_VERIFY_JWT` is `false` and `/functions/v1/*` is public; only the sample `hello`
  function is deployed. Not a health page item.
