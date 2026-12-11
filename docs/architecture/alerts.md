# Alerts service (`services/alerts`)

Server-side evaluation of chart alerts that have email on, and the email sender. Deployed on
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

- Reads live, unpaused alerts with `email_enabled` and no `email_unsubscribed_at`.
- Only price (`price.close`) and volume (`volume`), by `canEmailChartAlertConditions` in
  `chart-alerts.ts`, which the dialog uses too: an alert that reads an indicator line, as a
  source or as a comparator, is skipped whole. Ratio expressions and market breadth series are
  skipped.
- Candles come from the app's own candle routes at `ALERTS_APP_URL`, as the chart requests them
  (`venues.ts` copies `symbol-venue.ts`'s route table, which imports `@/` aliases). One request
  per distinct series per pass, `limit=2`, at most `ALERTS_MAX_SERIES` series. A lake series
  counts only with `X-Candle-Confirmed: true`; crypto unless it says `false`.
- The rules are the browser's: `app/procharts/features/chart/lib/chart-alerts.ts`, imported by
  relative path, so that file may import only files of its own folder, by relative path
  (`chart-alert-lines.ts`, `bar-index.ts`), and each one is copied in the Dockerfile. The previous value is what this process
  saw on its last pass, so the first pass after a start or an edit cannot cross; a crossing
  during downtime is not sent. A pass without a fresh bar keeps the previous value.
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

- The Docker build copies `chart-alerts.ts`, `chart-alert-lines.ts`, `bar-index.ts` and
  `lib/market-breadth.ts` without
  `app/procharts/package.json`, so they compile as ES modules under the root manifest; the build
  imports the compiled files to prove it.
- `tests/units.test.mts`; `tests/postgres.test.mts` runs migration 055 on PostgreSQL 15
  (`ALERTS_TEST_DATABASE_URL`). CI job `alerts`.
