# Plan: chart alerts by email

Status: A, B, C and E merged and deployed; the alerts service runs without the owner's two secrets, so it sends nothing yet; D (unsubscribe and dialog) in review; F not started. Written 2026-12-07.

Goal: a chart alert with **Send email** on reaches the account's email address when it triggers,
whether or not a chart tab is open.

## Where things stand

- Alerts live in the browser's `localStorage`, keyed by user id
  (`features/chart/lib/use-chart-alerts.ts`, `CHART_ALERTS_STORAGE_KEY`). They need a signed-in
  account but are never written to the database.
- They are evaluated in the open chart tab. `chart-workspace.tsx` (`chartAlertSnapshots`) builds
  one snapshot per pane: `current` is the newest bar's close and volume, `previous` is the bar
  before it, plus every visible indicator line. Evaluation runs on every pane update.
- Delivery today: toast, sound, browser notification and an HTTPS webhook, all sent from the tab.
  `email` and `alternativeEmail` are stored flags with no delivery
  (`use-chart-alerts.ts:830`); the dialog shows them as unavailable
  (`chart-alert-dialog.tsx:1239`).
- The evaluation rules in `features/chart/lib/chart-alerts.ts` are pure functions with one type
  import (`evaluateChartAlert`, `shouldTriggerChartAlert`, `isWithinChartAlertSchedule`,
  `isChartAlertExpired`), so a Node service can import them by relative path, as
  `services/data-quality` imports `services/market-data`.
- Production auth mail already goes out through Resend from a verified `@tradingvoo.com` sender
  (`docs/architecture/accounts-and-auth.md`). That Resend key lives only in the Supabase runtime
  `.env` and must stay there.

## Decisions

1. **The evaluator is a new service, `services/alerts`.** Not the Next app: both blue-green slots
   serve during a drain and would both send. Not the scanner: its availability is gated and alerts
   should not share its failure modes. It runs one leader at a time (a session-held
   `pg_advisory_lock` with its own key pair, as `services/scanner/src/leader-lock.ts` does), modelled on `services/data-quality` for layout,
   config, logging and deploy.
2. **Phase 1 evaluates price and volume only.** An alert stores an indicator source as a
   definition id, a label hash and a line index. The indicator's inputs live in the chart layout
   and are computed in the browser, so the server cannot compute them. Indicator conditions with
   email on stay browser-only in phase 1, and the dialog says so. The server skips the whole alert
   when any condition's source, or any `kind: 'source'` comparator, is an indicator line; it never
   evaluates a partial set of conditions. Phase 2 stores the indicator definition and inputs on
   the alert.
3. **Venues in phase 1:** lake venues (stocks, indices, forex, commodities, bonds) through the
   market-data service's `GET /candles` with the last two bars and `refreshTail=true`, and Binance
   and Bybit through their public kline REST endpoints (the URLs `lib/crypto-klines-upstream.ts`
   uses). Other `/api/crypto` venues come later. The server polls each distinct
   `(venue, symbol, interval)` once per cycle (15 s), so a crossing that starts and reverses inside
   one cycle is missed. The browser sees ticks and can still catch it.
   - It evaluates a lake series only on a fresh, confirmed answer, the same rule the browser
     applies through `canEvaluateCandleAlerts`. A degraded or partial answer skips the cycle for
     that series and keeps its `previous` values.
   - A series nobody charts still costs one `refreshTail` read, and possibly one provider call, per
     cycle. The worker caps distinct lake series per cycle (start at 200) and logs when the cap
     drops a series. This is the same load the SSE relay adds for one open chart.
4. **The database owns trigger state.** Browser and server both evaluate, but neither writes
   `trigger_count` or `last_triggered_at` directly. Both call one SQL function,
   `claim_chart_alert_trigger(alert_id, alert_name, condition_summary, message)`. It applies the `once`
   rule and the 60 s `every-time` throttle in one conditional `UPDATE ... RETURNING` and inserts an
   event row when it wins (built in migration 055; see workstream A). The browser shows its toast only for a claim it won, or for an event it
   reads back. One trigger is one event row, whoever saw it first.
   - Editing an alert's evaluation settings resets its trigger state today
     (`haveEvaluationSettingsChanged` in `updateAlert`). In the database a `before update` trigger
     on `chart_alerts` applies the same rule.
   - The limits the browser enforces today, 100 alerts per user and 500 log entries, now also
     bound the worker's load, so the database enforces them: an insert trigger for alerts and
     pruning of the oldest events.
5. **Email goes through an outbox.** A won claim on an alert with email on also inserts an outbox
   row in the same transaction. The sender renders the email once and stores it on the row. It
   sends each row through Resend with `Idempotency-Key: alert-event/<event id>`. Resend keeps a key
   for 24 hours, replays only an identical request, and answers 409 to a reuse with a different
   body. Storing the rendered email keeps every retry identical, so a restart or the 08:00 VM
   reboot cannot double-send a row it already handed over. Retries stop well inside the 24 hours
   (5 attempts over about an hour), and the row is then `failed`.
6. **No catch-up after downtime.** On start the worker seeds `previous` from the last two bars and
   evaluates forward. A crossing that happened while it was down is not sent. A level condition
   (`greater-than`, `inside-channel`) fires on the first poll if it still holds.
7. **The schedule needs a stored time zone.** `startMinute` and `endMinute` are browser-local and
   `isWithinChartAlertSchedule` reads the process's zone, which is UTC on the server. The alert
   stores the browser's IANA zone, and the function takes it as a parameter. `end-of-day` expiry
   is already an absolute `expiresAt`.
8. **Webhooks stay in the browser.** If the server fetched user-supplied URLs, that would be an
   SSRF path, and nobody asked for it.
9. **Recipient:** the account's email from `auth.users`, used only when `email_confirmed_at` is
   set. Accounts are email/password or Google/GitHub (`AuthDialog.tsx` calls `signUp` and
   `signInWithPassword`; `docs/architecture/accounts-and-auth.md`, Sign-up, login and recovery),
   and GoTrue confirms email signups. The alternative email needs its own confirmation link before
   anything is sent to it, so it waits until phase 3.
10. **Abuse limits:** at most 30 alert emails per user per hour and 200 per day, counted in the
    outbox. Rows over the cap are marked `capped` and the alert log says so. Every email carries a
    signed one-click `List-Unsubscribe` (RFC 8058) for that alert. Unsubscribe sets a
    server-owned `email_unsubscribed_at` column that owners cannot write and the sender checks
    before every send. It does not flip `notifications.email`, because sync is last-write-wins on
    `updatedAt` and a stale tab would turn it back on. Turning email on again in the dialog clears
    the column (the same trigger). The
    message (up to 10,000 characters) is HTML-escaped and cut to 2,000 characters in the email,
    with a link to the chart.

## Owner setup (only the owner can do these)

- [ ] In Resend, confirm `tradingvoo.com` still shows Verified (SPF, DKIM, and DMARC on the
      domain). The auth mail uses the same domain.
- [ ] In Resend, create a new API key with **Sending access** limited to `tradingvoo.com`, named
      for alerts. Do not reuse the Supabase SMTP key.
- [ ] Decide the sender address, e.g. `TradingVoo Alerts <alerts@tradingvoo.com>`.
- [ ] Put the key and the sender on the VM. The deploy work (workstream E) writes the exact
      commands and the file they go in; agents do not edit VM runtime config.

## Workstreams

Each workstream is one agent's task list. B, C and D depend on A. E depends on C. F runs last.

### A. Storage (migration 055) — done

- [x] `infra/supabase/migrations/055_chart_alerts.sql`, additive only:
  - `public.chart_alerts`: `client_id` (the browser id), `definition jsonb` (the
    `ChartAlertDraftV1` fields), `time_zone` (validated as an IANA name), `paused`,
    `client_updated_at` (the browser's `updatedAt`), trigger state (`trigger_count`,
    `last_triggered_at`), `email_unsubscribed_at`, `email_enabled` (generated from
    `notifications.email`), `deleted_at`. Owner RLS; unique `(user_id, client_id)`, not partial.
    Owners may write only the browser's columns (column grants) and cannot hard-delete; they
    tombstone. Expiry is read from `definition.expiresAt`, so it has no column.
  - A `before insert or update` trigger: refuses a write older than the stored
    `client_updated_at` (`PT409`, which PostgREST answers as HTTP 409); enforces 100 live alerts
    per user (also `PT409`; an upsert of an existing alert does not count); resets trigger state
    when the evaluation settings change, by the same rule as `haveEvaluationSettingsChanged`;
    clears `email_unsubscribed_at` when email is switched on again. This replaced the planned
    `update_chart_alert()` function, so the browser writes alerts with ordinary upserts.
  - `public.chart_alert_events`: the log. Owner `SELECT` and `DELETE` (**Clear log**), no
    inserts. The claim function keeps a user's newest 500.
  - `public.chart_alert_email_outbox`: one row per email, service role only. It carries what the
    sender needs to render the email (name, symbol, interval, conditions, message), so clearing
    the log does not cancel it. The sender renders `subject`, `text_body` and `html_body` before
    its first attempt and stores them; the browser never supplies email content.
  - `claim_chart_alert_trigger(alert_id, alert_name, condition_summary, message)`: `SECURITY
    DEFINER`. One `UPDATE ... RETURNING` applies paused, deleted, `once` and the 60 s throttle on
    the database clock; the winner writes the event and, with email on and no unsubscribe, the
    outbox row. A signed-in caller claims only its own alerts and is logged as `browser`; a
    caller with no user id is `server`. Expiry and the weekly schedule stay the caller's checks.
- [x] `infra/supabase/tests/055_chart_alerts.test.sql`, run by
      `scripts/tests/supabase-migrations.test.sh` (CI's market-data job). Seven deliberate faults
      in the migration (throttle, `once`, a column grant, the reset rule, pruning, the limit, the
      stale-write check) each failed it.
- [x] `docs/architecture/accounts-and-auth.md`, Schema and RLS.

### B. App: alerts sync with the account — done

The design changed from the first draft: localStorage is not replaced. It stays the working copy
under the existing cross-tab lock, and the account is a mirror. Alerts keep working when the
account cannot be reached, and `scripts/rollback-vm.sh` to a release without sync still finds
every alert.

- [x] `features/chart/lib/chart-alert-sync.ts`: row mapping, `mergeChartAlerts` (last write wins
      on `updatedAt`; on a tie the later trigger state of the two, so a `once` alert that fired
      stays fired), `mergeChartAlertLogs`, and the calls: pull, one-row upsert, tombstone, clear
      log, claim. Sync bookkeeping (unconfirmed deletes) lives under its own localStorage key.
- [x] `use-chart-alerts.ts`: a sync worker per tab (on load, every 60 s, focus, online, after
      each mutation). Nothing fires until the first pull settles. Triggers of alerts the account
      holds go through `claim_chart_alert_trigger`; a refused claim fires nothing. An alert
      created while the account is reachable waits for its save. When the account cannot be
      reached, the runtime behaves as before.
- [x] One-time import: the first successful pull pushes every local alert under its browser id.
      Nothing is removed from localStorage.
- [x] `time_zone` is sent with every upsert (`Intl.DateTimeFormat().resolvedOptions()`).
- [x] `isWithinChartAlertSchedule(schedule, now, timeZone)`; unit tests in winter and summer
      time and for an unknown zone. The overnight-window logic is the code that was already
      there.
- [x] `tests/chart-alert-sync.test.mts` (11 tests, CI unit list) and a new e2e test in
      `tests/e2e/chart-alerts.spec.ts` against a mocked `/rest/v1`. The other four alert e2e
      tests run with no account reachable and still pass.
- Known limit: an imported `once` alert that already fired keeps that state in the browser (the
  tie rule), but its account row starts at `trigger_count` 0, because owners cannot write trigger
  state. Workstream C must not send email for such an alert. It can treat a `once` alert whose
  row has never been claimed but was imported (`created_at` within the first sync) with care, or
  the import can record the state through a service-side call.

### C. `services/alerts` — done (built and tested; not deployed until E)

What changed from the first draft: candles come from the app's own candle routes (the same ones
the chart and the mobile app call) instead of the lake and the exchanges directly, so venue
routing, freshness and confirmation stay in one place.

- [x] Layout like `services/data-quality`: `config.ts`, `logger.ts`, `server.ts` (`/live`,
      `/health`, `/status`), `index.ts`, `worker.ts`, `Dockerfile`, `package.json`, tests. The
      Docker build context carries the two shared app files (`chart-alerts.ts`, which now has no
      imports, and `lib/market-breadth.ts`) without `app/procharts/package.json`, so they compile
      as ES modules; the build imports the compiled files to prove it.
- [x] Leader: `ScannerWorkerLeader` from `services/scanner/src/leader-lock.ts` with its own lock
      keys (`PRCH`, `ALRT`). A follower serves health only; a lost session exits the process.
- [x] `venues.ts`: chart symbol to app route, a copy of `symbol-venue.ts`'s table (that file
      imports `@/` aliases). Ratio expressions and market breadth series are skipped.
- [x] `sources.ts`: `GET <ALERTS_APP_URL><route>?symbol=&interval=&limit=2`; a lake series
      counts only with `X-Candle-Confirmed: true`, crypto unless it says `false`. Each distinct
      series is read once a pass; at most `ALERTS_MAX_SERIES` (200) series, logged when hit.
- [x] `evaluate.ts`: the browser's pure functions by relative path; the previous value is what
      this process saw on its last pass, so a restart or an edit cannot cross on its first pass,
      and a pass with no fresh bar keeps the previous value. Weekly schedules use the alert's
      stored zone (`shouldTriggerChartAlert(..., timeZone)`). Claims through
      `claim_chart_alert_trigger` with no user id, logged as `server`.
- [x] `sender.ts` and `email.ts`: leases due rows (`FOR UPDATE SKIP LOCKED`, then outside any
      transaction); skips an unconfirmed recipient or an unsubscribed alert; caps 30 per hour and
      200 per day; renders once and stores the email; Resend with
      `Idempotency-Key: alert-event/<event id>`, `List-Unsubscribe` and
      `List-Unsubscribe-Post`; retries 409, 429, 5xx and network failures after 1, 2, 5 and 10
      minutes, then `failed`; any other 4xx fails at once.
- [x] Pending rows older than `ALERTS_EMAIL_MAX_AGE_MS` (1 hour) become `skipped` /
      `expired`, every pass, whether or not sending is configured.
- [x] Without `ALERTS_RESEND_API_KEY` and a 32-character `ALERTS_UNSUBSCRIBE_SECRET` the service
      evaluates and logs triggers but sends nothing.
- [x] Tests: `tests/units.test.mts` (routes, parsing, confirmation, the indicator skip, the
      token, escaping, Resend outcomes) and `tests/postgres.test.mts` against migration 055 on a
      real PostgreSQL (`ALERTS_TEST_DATABASE_URL`). New CI job `alerts`.
- Open for D: the unsubscribe link points at `/api/alerts/unsubscribe`, which does not exist
  yet; nothing can be sent before D, because the email checkbox is still disabled.
- Open for D: an imported `once` alert that already fired has `trigger_count` 0 in the account.
  Before the dialog lets email be switched on, D must bring the account's trigger state up to the
  browser's for such an alert, or the server can fire it again.

### D. App: unsubscribe and the dialog — done (merge only after E delivers a real email)

- [x] Migration 059: `unsubscribe_chart_alert_email` (service role only) switches email off in the
      definition, stamps `email_unsubscribed_at` and moves `client_updated_at` forward, so every
      browser adopts it and an older copy cannot switch it back on (`PT409`). Switching email on
      again in the dialog clears the stamp. `raise_chart_alert_trigger_state` (owner only, only
      upward, only for the same version, `last_triggered_at` capped at `now()`).
- [x] `lib/chart-alert-unsubscribe.ts` and `/api/alerts/unsubscribe`: GET changes nothing and
      redirects to `/alerts/unsubscribe`; POST (one-click, or the page's button) checks the alert
      id as a uuid and the token with `timingSafeEqual`, then calls the function through the
      service role. 503 without a 32-character `ALERTS_UNSUBSCRIBE_SECRET` or the service-role
      key. One token value is pinned in the app's and the service's tests.
- [x] `/alerts/unsubscribe`: an instance of the account recovery page (brief, card, status line,
      footer) with no element of its own.
- [x] Browser sync raises the account's trigger state where the browser's copy of the same
      version is ahead (tie merges, and alerts pushed for the first time).
- [x] Design flow: gallery `chart-alerts.html` draws the email row's enabled and unavailable
      states; DESIGN.md § Chart alerts gains **Email** and **Unsubscribe page**. Then the dialog:
      *Send email* is a normal row; for an alert that reads an indicator, or a ratio or breadth
      symbol, it is disabled with the reason, and saving stores email off.
      `formatChartAlertNotificationSummary` says `Email`. *Alternative email* stays disabled.
- [x] `canEmailChartAlertConditions` in `chart-alerts.ts`, used by the dialog and the service.
- [x] Feature map: `chart.md` § Chart alerts account sync.
- Not done: a Log line for an email the hourly or daily cap held back. The outbox records it as
  `capped`; the browser does not read the outbox.

### E. Deploy and operations — built; needs the owner's two secrets

- [x] `scripts/deploy-alerts.sh`, run by `scripts/deploy-vm.sh` after data-quality: pull,
      `compose up --wait`, `/health`. Optional: a failure is reported and never fails or rolls
      back a release (an older release has no alerts image). `PROCHARTS_ALERTS_DEPLOY=off` skips
      it. `scripts/tests/deploy-alerts.test.sh`; `deploy-vm.test.sh` still passes.
- [x] `services/alerts/docker-compose.yml` (port 8097: observability's container already uses
      8096 internally) and the image in `.github/workflows/deploy-vm.yml`. The CI job came in C.
- [x] `docs/runbooks/alerts-email.md`: the Resend key, the two `app.env` lines (root only; the
      `ooo` user can read `app.env` but not write it, and has no sudo), how to apply and check.
- [x] `docs/architecture/alerts.md` § Deploy, `deploy-and-infra.md` release sequence,
      ARCHITECTURE.md.
- Not done: Kubernetes manifests (that path has never been applied) and an observability check
  on the outbox backlog.
- `ALERTS_APP_URL` stays the public origin: Caddy listens on loopback only and the app slots
  change container names, so there is no stable internal address. One request per distinct
  series per 15 s pass.

### F. Verification

- [ ] Local: Supabase plus market-data plus `services/alerts` with a Resend test key sending to
      `delivered@resend.dev`; create a price alert in the browser, close the tab, move the price
      (stub lake), and see one event, one outbox row `sent`, one email.
- [ ] The same alert with the tab open: one event, not two.
- [ ] Kill the service mid-send and restart it: no second email.
- [ ] Playwright for the dialog and the unsubscribe page, both themes, phone width.
- [ ] Staging or production with the owner's account: one real email, unsubscribe link works.

## Later phases

- Phase 2: indicator conditions on the server (store the definition and inputs; run the same
  indicator code over enough bars for warm-up).
- Phase 3: alternative email with a confirmation link and its own table.
- Other crypto venues; server-side webhooks only with an allowlist and SSRF guards.

## Open questions for the owner

- Are the caps (30 per hour, 200 per day) right?
- Is a 15 s server poll acceptable, given that a crossing that reverses inside one cycle is missed
  when no tab is open?
