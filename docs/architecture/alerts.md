# Alerts service (`services/alerts`)

Server-side evaluation of every account chart alert it can read, chart open or not, and the
email sender. Deployed on
VM 102 by `scripts/deploy-alerts.sh`; setup and checks: `docs/runbooks/alerts-email.md`. The browser runtime and
account sync are in [chart-controls.md](chart-controls.md#chart-alerts); the tables are in
[accounts-and-auth.md](accounts-and-auth.md#schema-and-rls).

## Process

- One leader at a time: `ScannerWorkerLeader` (`services/scanner/src/leader-lock.ts`) with the
  alerts' own advisory lock keys (`PRCH`, `ALRT`). A follower serves health only. When the lock
  session is lost the process exits, and the container restart queues it for the lock again.
- Every `ALERTS_POLL_MS` (15 s) the leader evaluates, then sends.
- `GET /live`, `GET /health` (a leader must have finished a pass recently), `GET /status`, on
  port 8097 (`127.0.0.1:8097` on the VM; observability's container uses 8096 internally).

## Evaluation (`src/evaluate.ts`, `src/sources.ts`, `src/venues.ts`)

- Reads every live, unpaused alert, email on or off. The claim queues an email only for an alert
  with email on and not unsubscribed; an open tab of the account announces a trigger the service
  records (toast, sound, browser notification) after its next pull, and posts no webhook
  ([chart-controls.md](chart-controls.md#chart-alerts)).
- Only price (`price.close`), volume (`volume`) and drawn lines, by
  `canEmailChartAlertConditions` in `chart-alerts.ts`, which the app uses too
  (`features/chart/lib/chart-alert-email.ts`: the dialog's Send email row, and the Alerts list,
  which shows an alert this service evaluates as *Active* while no chart of it is open): an alert
  that reads an indicator line, as a source or as a comparator, is skipped whole. Ratio
  expressions and market breadth series are skipped.
- Drawn lines (`src/bar-history.ts`, plan `docs/plans/line-alerts.md`): a line's price on a bar
  depends on how many bars lie between its points, and on a stock nights and weekends are not
  bars. For each series a line alert reads, the service keeps the bar times from the line's
  oldest point to now in memory: loaded by paging the same candle route back with `endTime`
  (1,000 bars a page, at most 20,000 bars a series; an older point is extrapolated at the
  measured spacing, as the chart does before its loaded bars), then advanced by each pass's
  two-bar read. A read that no longer overlaps the history (the service missed bars) drops it, and
  the next pass loads it again. The line's price on the newest bar comes from
  `getChartAlertLineValueAtBar`, the function the chart uses. A restart pages again. A pass only adds
  bars, so one deleted from the lake is counted until a restart. Refresh the app's snapshot of the
  series before it ([stock route](chart-data-loading.md#stock-current-tail-route-apistocks)), or the
  restart loads the deleted bars again.
- In the chart an alert is on a drawing when it has the drawing's id and the drawing is on the
  price pane of the alert's symbol (`getAlertDrawings` in `drawing-alert-lines.ts`): only then does
  the alert follow its edits, light its alarm button and go when the user deletes it. An older
  version can give the id to a line of another symbol or of an indicator; the alert then keeps the
  line it has.
- Candles come from the app's own candle routes at `ALERTS_APP_URL`, as the chart requests them
  (`venues.ts` copies `symbol-venue.ts`'s route table, which imports `@/` aliases). One request
  per distinct series per pass, `limit=2`, at most `ALERTS_MAX_SERIES` series. A lake series
  counts only with `X-Candle-Confirmed: true`; crypto unless it says `false`.
- The rules are the browser's: `app/procharts/features/chart/lib/chart-alerts.ts`, imported by
  relative path, so that file may import only files of its own folder, by relative path
  (`chart-alert-lines.ts`, `bar-index.ts`, `timeframes.ts`), and each one is copied in the
  Dockerfile. The previous value is what this process saw on its last pass. The first pass of an
  alert version (after a start or an edit) only records its values and fires nothing, not even a
  Greater Than that already holds: a crossing during downtime is not sent, and a browser that
  saves a version it already fired (an imported alert, or one fired while the account could not
  be reached) raises the account's trigger state (`raise_chart_alert_trigger_state`, migration
  059) in the request right after that save, well before the second pass. A save whose raise
  fails stays unfired in the account until the next pull retries the raise (todo.md, Open items).
  A pass without a fresh bar keeps the previous value.
- Weekly schedules use the alert's stored `time_zone`.
- Triggers go through `claim_chart_alert_trigger` with no user id (logged as `server`), the same
  function the browser calls, so a trigger is recorded once whoever sees it first.

## Sending (`src/sender.ts`, `src/email.ts`)

- Pending outbox rows older than `ALERTS_EMAIL_MAX_AGE_MS` (1 h) become `skipped` / `expired`
  every pass, so a backlog is never sent late.
- Due rows are leased (moved 5 min ahead under `FOR UPDATE SKIP LOCKED`) and handled outside any
  transaction. Skipped: no confirmed address (`auth.users.email_confirmed_at`), or the alert was
  unsubscribed. Capped: 30 sent per user in an hour or 200 in a day.
- The email is rendered once and stored on the row; Resend gets
  `Idempotency-Key: alert-event/<event id>` (kept 24 h, replayed only for an identical request),
  `List-Unsubscribe` and `List-Unsubscribe-Post`. 409, 429, 5xx and network failures retry after
  1, 2, 5 and 10 minutes, then `failed`; any other 4xx fails at once.
- The unsubscribe link is `<PROCHARTS_PUBLIC_ORIGIN>/api/alerts/unsubscribe?alert=<id>&token=<t>`,
  with `t` the base64url HMAC-SHA256 of `chart-alert-unsubscribe:<alert id>` under
  `ALERTS_UNSUBSCRIBE_SECRET`. The app checks it in `/api/alerts/unsubscribe`
  (`app/procharts/lib/chart-alert-unsubscribe.ts`); one token value is pinned in both test
  suites.
- Without `ALERTS_RESEND_API_KEY` and a 32-character `ALERTS_UNSUBSCRIBE_SECRET` nothing is sent.

## Deploy

- `.github/workflows/deploy-vm.yml` builds and pushes `procharting-alerts:sha-<commit>` with the
  other images. `scripts/deploy-vm.sh` runs `scripts/deploy-alerts.sh` after data-quality: pull,
  `compose up --wait` (`services/alerts/docker-compose.yml`, on the Supabase network, database
  password from the Supabase runtime `.env`), `/health`. A failure is reported and never fails or
  rolls back a release, so a rollback to a release older than the service leaves its container
  running. `PROCHARTS_ALERTS_DEPLOY=off` skips it.
- Secrets come from `app.env`, which the deploy exports: `ALERTS_RESEND_API_KEY` and
  `ALERTS_UNSUBSCRIBE_SECRET` (the app's unsubscribe route reads the same one).
- `ALERTS_APP_URL` defaults to the public origin: Caddy listens on loopback only and the app
  slots change container names. Each pass makes one request per distinct series.
- Kubernetes: not covered. `infra/kubernetes` has no alerts manifest; that path has never been
  applied.

## Build and tests

- The Docker build copies `chart-alerts.ts`, `chart-alert-lines.ts`, `bar-index.ts`,
  `timeframes.ts` and `lib/market-breadth.ts` without
  `app/procharts/package.json`, so they compile as ES modules under the root manifest; the build
  imports the compiled files to prove it.
- `tests/units.test.mts`; `tests/lines.test.mts` (history paging, cap, gaps, a line priced on
  paged bars equals the whole series, a full pass that fires a line alert); the app's
  `test:chart-alert-line-matrix` also runs `AlertEvaluator` over every line-alert combination;
  `tests/postgres.test.mts` runs migrations 055 and 059 on PostgreSQL 15
  (`ALERTS_TEST_DATABASE_URL`): an alert with email off is claimed with no email queued, and an
  imported Once alert that already fired is raised before the second pass and never claimed. CI
  job `alerts`.
