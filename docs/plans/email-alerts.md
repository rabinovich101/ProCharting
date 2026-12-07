# Plan: chart alerts by email

Status: proposed, not started. Written 2026-12-07.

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
   `trigger_count`, `last_triggered_at` or `last_condition_met` directly. Both call one SQL
   function, `claim_chart_alert_trigger(alert_id, observed_at, values)`. It applies the `once`
   rule and the 60 s `every-time` throttle in one conditional `UPDATE ... RETURNING` and inserts an
   event row when it wins. The browser shows its toast only for a claim it won, or for an event it
   reads back. One trigger is one event row, whoever saw it first.
   - Editing an alert's evaluation settings resets its trigger state today
     (`haveEvaluationSettingsChanged` in `updateAlert`). In the database this is a second function,
     `update_chart_alert(...)`, which writes the definition and resets the trigger columns in one
     statement when those settings change.
   - The limits the browser enforces today, 100 alerts per user and 500 log entries, now also
     bound the worker's load, so the database enforces them: an insert trigger for alerts and
     pruning of the oldest events.
5. **Email goes through an outbox.** A won claim on an alert with email on also inserts an outbox
   row in the same transaction, with the rendered subject and body stored on the row. The sender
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
    the column through `update_chart_alert`. The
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

### A. Storage (migration 055)

- [ ] `infra/supabase/migrations/055_chart_alerts.sql`, additive only, safe while the previous
      release serves:
  - `public.chart_alerts`: `id uuid`, `user_id`, `client_id` (the browser id), `definition jsonb`
    (the `ChartAlertDraftV1` fields, validated by the app), `time_zone text`, `email_enabled
    boolean` (mirrors `notifications.email`, indexed for the worker), `paused`, `expires_at`,
    `trigger_count`, `last_triggered_at`, `last_condition_met`, `created_at`, `updated_at`,
    `deleted_at`. Owner RLS. Unique `(user_id, client_id)`, not partial (PostgREST `ON CONFLICT`
    sends no `WHERE`; see `chart_layouts`, migration 012). `email_unsubscribed_at`. Owners cannot
    update the trigger columns or `email_unsubscribed_at` directly: column grants, or a trigger
    that keeps them. At most 100 live alerts per user (insert trigger).
  - `public.chart_alert_events`: `id`, `alert_id`, `user_id`, `triggered_at`, `source`
    (`browser` or `server`), `condition_summary`, `message`. Owner `SELECT` and `DELETE` (the
    alerts page's **Clear log**). No direct inserts. The claim function prunes a user's events
    beyond the newest 500.
  - `procharting_internal.chart_alert_email_outbox`: `event_id` primary key, `user_id`,
    `status` (`pending`, `sent`, `failed`, `capped`, `unsubscribed`), `subject`, `text_body`,
    `html_body`, `attempts`, `next_attempt_at`, `provider_id`, `last_error`. No client grants.
  - `claim_chart_alert_trigger(...)`: `SECURITY DEFINER` with a fixed `search_path`; checks that
    the caller owns the alert (or is the service role); applies decision 4; writes the event and
    the outbox row.
  - `update_chart_alert(...)`: writes the definition; resets the trigger columns when evaluation
    settings change; clears `email_unsubscribed_at` when email is switched on again.
- [ ] Constraint and RLS checks against a real Postgres (the scanner's tmpfs PG15 recipe).
- [ ] `docs/architecture/accounts-and-auth.md`, Schema and RLS: the three tables and the function.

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

### C. `services/alerts`

- [ ] The image's build context and CI's path filter include
      `app/procharts/features/chart/lib/chart-alerts.ts` and `features/chart/types/market.ts`,
      which the service imports.
- [ ] Layout like `services/data-quality`: `config.ts`, `db.ts`, `logger.ts`, `server.ts`
      (`/health`, `/ready`), `index.ts`, `Dockerfile`, `docker-compose.yml`, `package.json`,
      tests.
- [ ] `leader.ts`: advisory lock leader; a follower only serves health.
- [ ] `sources.ts`: groups active `email_enabled` alerts by `(venue, symbol, interval)`; lake
      reads through `MARKET_DATA_URL` with `refreshTail=true`, using only fresh confirmed answers;
      Binance and Bybit kline REST with a request budget; a cap on distinct series per cycle,
      logged when hit.
- [ ] `evaluate.ts`: imports the pure functions from `app/procharts/features/chart/lib/chart-alerts.ts`
      by relative path; builds `{ current, previous }` the way `chartAlertSnapshots` does for
      price and volume; skips any alert that references an indicator line (decision 2); calls the
      claim function.
- [ ] `sender.ts`: claims `pending` outbox rows with `FOR UPDATE SKIP LOCKED`; applies the caps;
      skips alerts with `email_unsubscribed_at` set; reads the address only when
      `email_confirmed_at` is set; sends the stored subject and bodies (rendered once at claim
      time, plain text plus escaped HTML); posts to `https://api.resend.com/emails` with the idempotency key and
      `List-Unsubscribe` and `List-Unsubscribe-Post` headers; retries with backoff and stops after
      5 attempts as `failed`.
- [ ] A maximum age for `pending` outbox rows (say 1 hour): a row older than that is marked
      `skipped`, so the service's first deploy cannot send a backlog.
- [ ] Tests: evaluation parity with the browser on recorded bars, claim races (browser and server
      at once), restart with pending rows, caps, a 409 and a 5xx from Resend (mocked `fetch`).

### D. App: unsubscribe and the dialog

- [ ] `app/api/alerts/unsubscribe/route.ts`: `GET` shows a confirm page, `POST` (one-click)
      verifies an HMAC token (`ALERTS_UNSUBSCRIBE_SECRET`, shared with the service) for
      `(alert_id, user_id)` and sets email off. No sign-in needed.
- [ ] Design flow first (`design/WORKFLOW.md`): the **Send email** row's enabled state, its note
      for indicator conditions, and the "email paused: hourly limit" log line. Then
      `chart-alert-dialog.tsx` and `formatChartAlertNotificationSummary` (`Email` instead of
      `Email unavailable`). **Alternative email** stays disabled.
- [ ] Feature map: `.agents/skills/verify-procharting/features/chart.md`, alerts section.

### E. Deploy and operations

- [ ] `scripts/deploy-vm.sh` block for the alerts service (pull, compose up, health gate,
      recovery), modelled on data-quality's, plus `scripts/tests/deploy-vm.test.sh`.
- [ ] `.github/workflows/ci.yml` (tests, image build) and the image publish workflow.
- [ ] `infra/kubernetes/base/alerts.yaml`, kustomization, service account, network policy (egress:
      Postgres, market-data, Resend, Binance, Bybit), `scripts/validate-kubernetes.py`.
- [ ] Observability check: outbox backlog older than 5 minutes, or `failed` rows in the last hour.
- [ ] Owner runbook `docs/runbooks/alerts-email.md`: the env file, the variables
      (`ALERTS_RESEND_API_KEY`, `ALERTS_FROM_EMAIL`, `ALERTS_UNSUBSCRIBE_SECRET`,
      `PROCHARTS_PUBLIC_ORIGIN`, `MARKET_DATA_URL`, database URL), and the exact commands.
      `ALERTS_UNSUBSCRIBE_SECRET` also goes in `/etc/procharts/app.env`, since the app's
      unsubscribe route verifies the same token.
- [ ] `ARCHITECTURE.md` "What runs where" row, a new `docs/architecture/alerts.md`, and its row in
      the topic table.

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
