# ProCharting Supabase Microservice

This directory creates a Docker-only Supabase boundary for user-owned chart
state. It does not change the current chart app behavior; the Next.js chart app
can keep using localStorage until a later integration step moves save/load calls
to Supabase.

## Layout

```text
infra/supabase/
├── docker-compose.auth-policy.yml # Committed GoTrue security policy
├── migrations/          # ProCharting-owned database schema
├── scripts/             # Thin wrappers around the Supabase Docker runtime
└── runtime/             # Ignored generated copy of upstream supabase/docker
```

`runtime/` is intentionally gitignored because it contains generated secrets in
`.env` and upstream Docker files that are fetched at install time.

## Install

```sh
sh infra/supabase/scripts/supabase.sh install
```

The installer:

- fetches the official Supabase `docker/` bundle at the repository-pinned,
  reviewed commit into `infra/supabase/runtime`;
- copies `.env.example` to `runtime/.env`;
- generates local JWT/API/dashboard/Postgres secrets;
- sets local URLs for this project:
  - Supabase/Kong: `http://localhost:8000`
  - ProCharting app site URL: `http://localhost:3000`

Do not commit `infra/supabase/runtime` or any generated `.env` file.

## Operate

The candle lake, scanner, and data-quality workers share PostgreSQL. On the production
database's rotational disk, uncompressed full-page WAL and frequent checkpoints caused
roughly one-second writes and scanner timeouts. The instance configuration is kept
separate from schema migrations:

```sh
docker exec -i supabase-db psql -X -U supabase_admin -d postgres -v ON_ERROR_STOP=1 \
  < infra/supabase/scripts/market-data-wal.sql
```

Use the existing cluster administrator: Supabase's `postgres` application role
does not have `ALTER SYSTEM` permission. This enables WAL compression, spreads
checkpoints over 90% of a 15-minute interval,
and sets the WAL size targets to 256 MB–2 GB. It reloads configuration without a
database restart; `fsync` and `full_page_writes` remain enabled. PostgreSQL persists
the settings in its existing data volume's `postgresql.auto.conf`. Verify the effective
values in a new connection through `pg_settings`, including `pending_restart = false`.
The previous production values were `wal_compression=off`, `checkpoint_timeout=5min`,
`checkpoint_completion_target=0.5`, `max_wal_size=1GB`, and `min_wal_size=80MB`.
To roll back, restore those values with `ALTER SYSTEM SET` and call `pg_reload_conf()`.
The disposable PostgreSQL regression is `scripts/tests/market-data-wal.test.sh`.

The memory settings are kept the same way and are applied by hand, not by a deploy. They were
applied on production on 2026-12-08 09:36 UTC: `effective_cache_size` and `track_io_timing` are
live, and `shared_buffers` waits for the next PostgreSQL restart. The command:

```sh
docker exec -i supabase-db psql -X -U supabase_admin -d postgres -v ON_ERROR_STOP=1 \
  < infra/supabase/scripts/postgres-memory.sql
```

The VM has 20 GB of RAM with about 13 GB of page cache, while `shared_buffers` and
`effective_cache_size` were both the image default of 128 MB. The script sets
`shared_buffers=4GB`, `effective_cache_size=12GB` and `track_io_timing=on`;
`track_io_timing` lets `pg_stat_statements` attribute read time per statement.
`effective_cache_size` and `track_io_timing` take effect on reload. `shared_buffers` takes
effect only after a PostgreSQL restart: until then `pg_settings` shows it with
`pending_restart = true`, and the VM's daily reboot applies it. The previous production values
were `shared_buffers=128MB`, `effective_cache_size=128MB` and `track_io_timing=off`. To roll
back, restore those values with `ALTER SYSTEM SET`, call `pg_reload_conf()`, and restart
PostgreSQL (or wait for the daily reboot) for `shared_buffers`.

With 4 GB of `shared_buffers` the shutdown checkpoint takes longer than Docker's default 10 s
stop timeout, so the daily reboot killed PostgreSQL from 2026-12-10 on. The `db` service needs a
longer stop grace period:
[postgres-stop-grace-period.md](../../docs/runbooks/postgres-stop-grace-period.md).

Vacuum of the candle lake is run by the owner, not by a deploy. Until 2026-12-08 no autovacuum
of `market_candles` was recorded: its default triggers are 20% of the table (14.6M rows) and the
change counters reset on a crash. Migration 056 made autoanalyze run after 300,000 changed rows;
the first autoanalyze (2026-12-08 10:16 UTC) restored the dead-row counter (about 39M) and
autovacuum started a vacuum of `market_candles` at 10:17 UTC on its own. With the 64 MB
`maintenance_work_mem` autovacuum uses, that pass needs about ten index passes of roughly two
hours each. The VM's daily 06:00 UTC reboot interrupts a running vacuum, manual or automatic;
autovacuum starts again afterwards and skips the heap pages already marked all-visible.

`scripts/lake-vacuum.sql` vacuums one table per run, throttled. Use it for the four smaller
tables, smallest first, and use those runs to see what the disk tolerates:

```sh
for table in data_quality_leases scanner_fundamentals_runs market_breadth_sessions \
             market_fetch_windows; do
  docker exec -i supabase-db psql -X -U supabase_admin -d postgres -v ON_ERROR_STOP=1 \
    -v table="$table" < infra/supabase/scripts/lake-vacuum.sql
done
```

Use it on `market_candles` only for a deliberate single pass at a chosen time: it sets
`maintenance_work_mem = 256MB`, so the index phase runs in fewer passes than autovacuum's.
An autovacuum already on the table makes the script fail at its 5 s `lock_timeout`; cancel that
autovacuum first (the command below, with `query ilike 'autovacuum: VACUUM public.market_candles%'`)
and start the script at once, before the launcher picks the table again:

```sh
docker exec -i supabase-db psql -X -U supabase_admin -d postgres -v ON_ERROR_STOP=1 \
  -v table=market_candles < infra/supabase/scripts/lake-vacuum.sql
```

The script accepts only these five tables, `-v delay=` from 1 to 100 and `-v limit=` from 1 to
10000, and refuses a run without `-v table`. It sets `vacuum_cost_delay` (a manual `VACUUM` is
otherwise unthrottled): with the default `-v delay=20` it reads at most about 4 MB/s and dirties
about 1.3 MB/s. Pass `-v delay=40` to halve that. `market_candles` takes about 3 to 4 hours at
20 ms and twice that at 40 ms; the four small tables take minutes. Start after the 06:00 UTC
reboot and outside US market hours. `VACUUM` does not block reads or writes, but it blocks DDL on
its table: do not deploy a migration that touches the table while it runs (the migration would
fail its 5 s `lock_timeout`).

Watch it from a second session:

```sql
select relid::regclass, phase, heap_blks_total, heap_blks_scanned, heap_blks_vacuumed,
       index_vacuum_count from pg_stat_progress_vacuum;
```

and the disk with `iostat -x 5` on the host (`sdb`). To stop it:

```sql
select pg_cancel_backend(pid) from pg_stat_activity where query ilike 'vacuum (verbose%';
```

Cancelling is safe. Pages already cleaned and marked all-visible stay so, and the next run skips
them; only the table's frozen-transaction horizon is not advanced. After a vacuum of
`market_candles` has completed (this script's or autovacuum's: `last_vacuum` or
`last_autovacuum` in `pg_stat_user_tables`), apply the per-table autovacuum thresholds once:

```sh
docker exec -i supabase-db psql -X -U supabase_admin -d postgres -v ON_ERROR_STOP=1 \
  < infra/supabase/scripts/lake-autovacuum.sql
```

They make autovacuum visit `market_candles` every few days at the same I/O ceiling, and leave
056's analyze settings as they are. Verify with
`select reloptions from pg_class where relname = 'market_candles'` and, later,
`last_autovacuum` in `pg_stat_user_tables`. To roll back:
`alter table public.market_candles reset (autovacuum_vacuum_scale_factor,
autovacuum_vacuum_threshold, autovacuum_vacuum_insert_scale_factor,
autovacuum_vacuum_insert_threshold, autovacuum_vacuum_cost_delay, autovacuum_vacuum_cost_limit);`
The disposable PostgreSQL regression is `scripts/tests/lake-vacuum.test.sh`.

The one-time purge of old `market_fetch_windows` receipts is run by the owner, not by a deploy,
before the data-quality service's daily prune is turned on
(`DATA_QUALITY_FETCH_WINDOW_RETENTION_DAYS`, off by default). The table kept every fetch receipt
(5.2M rows, 504 MB heap, 894 MB of indexes), although no reader looks further back than 1 hour
for a receipt with bars or 30 days for an empty one. The command:

```sh
docker exec -i supabase-db psql -X -U supabase_admin -d postgres -v ON_ERROR_STOP=1 \
  -v keep_days=7 -v keep_empty_days=31 < infra/supabase/scripts/market-fetch-windows-purge.sql
```

It deletes every receipt that holds no claim and whose `fetched_at` is older than `keep_days`
(default 7, 1 to 365) for a row with bars, or older than `keep_empty_days` (default 31, 31 to
365) for an empty one. Identity rows (`window_start = 0 and window_end = 0`, and the negative
bootstrap sentinels) follow the same rule; the next live claim or receipt recreates them. The
deleted rows cannot be restored, and with them goes the evidence the queries in
`docs/runbooks/yahoo-1wk-year-start-census.sql` and `docs/runbooks/2026-10-19-yahoo-1wk-year-start-repair.sql`
read. The script walks the heap in ranges of 2000
pages, one transaction per range, and prints `removed N rows`. Cancelling it keeps the ranges
already deleted; a second run removes nothing more.

A delete does not shrink the table. Afterwards, outside US market hours, rewrite it:

```sh
docker exec -i supabase-db psql -X -U supabase_admin -d postgres -v ON_ERROR_STOP=1 \
  -c "set lock_timeout = '5s'" -c 'vacuum (full, verbose) public.market_fetch_windows'
```

`vacuum (full)` holds an ACCESS EXCLUSIVE lock for the rewrite (seconds for under a million live
rows). Live-tail claims wait for it, and a chart read that refreshes its tail waits with them for
up to its 8 s timeout. If the lock is not granted within 5 s it fails without changing anything;
run it again. Check the result with
`select pg_size_pretty(pg_total_relation_size('public.market_fetch_windows'))`.
The disposable PostgreSQL regression is `scripts/tests/market-fetch-windows-purge.test.sh`.

```sh
sh infra/supabase/scripts/supabase.sh start
sh infra/supabase/scripts/supabase.sh status
sh infra/supabase/scripts/supabase.sh migrate
sh infra/supabase/scripts/supabase.sh logs
sh infra/supabase/scripts/supabase.sh stop
```

`migrate` applies every project migration by default. The VM release path uses
`migrate pre-market-data` before changing the lake and `migrate post-market-data`
after the new lake passes readiness. Files ending in `.post-market-data.sql` are
therefore reserved for replay-safe data repairs that require the new provider or
writer behavior to be active; ordinary, non-deferred migrations keep their
pre-service ordering.

Phase names take precedence over numeric filenames during a VM release: every
pre-market-data migration runs before any post-market-data repair. A new schema
migration must therefore remain compatible with every pending post repair and
must never depend on a post repair's data side effects. If that cannot be true,
complete and retire the repair first or put the compatible follow-up in the
post-market-data phase. Use all-phase `migrate` only for a fresh/local runtime
with no older writer still polling.

`procharting_internal.applied_migrations` stores the SHA-256 of each applied
file, written once its phase and the PostgREST schema reload have succeeded; a
failed phase records nothing. `migrate` runs a phase from its first file that is
missing from that table or has changed, to the end of the phase, and skips the
files before it. So a new file runs alone only when it sorts after every file of
its phase: give it the next number. A new file numbered lower, a renamed file or
an edited one runs again with every later file of its phase.

Every file must stay replayable, because it runs again against the current
schema after an edit of it or of an earlier file, after a failed phase (its
retry and the next deploy run every unrecorded file, including files and
statements that succeeded before the failure), and in a forced run
(`PROCHARTS_MIGRATION_FORCE=1`, or `PROCHARTS_SUPABASE_MIGRATIONS=force` for a
deploy), which runs every file of the phase.

Each file runs with `lock_timeout` set to 5 s (`PROCHARTS_MIGRATION_LOCK_TIMEOUT`).
A statement waiting for ACCESS EXCLUSIVE queues every later statement on its
table, readers included (one waiting for SHARE queues the writers), so a lock it
cannot get in time fails the phase instead. `scripts/deploy-vm.sh` runs such a
phase again, up to three attempts, unless the run was forced. The timeout bounds
waiting, not holding: guard DDL by the catalog, and add a constraint `NOT VALID`
before `VALIDATE`, as 048, 049 and 053 do. A `CREATE INDEX CONCURRENTLY` must set
its own `lock_timeout` (or 0): it waits for every older transaction, and one
cancelled by the timeout leaves an invalid index that `if not exists` then skips
forever, so drop an invalid leftover by catalog check before building, as 038
does.

A database with no `applied_migrations` row runs every file of the phase once:
a fresh install, or a local database migrated by the earlier phase-replay
runner. That runner's `procharting_internal.migration_phase_fingerprints` table
is no longer read; production's ledger was imported from it without running
any file. `scripts/tests/supabase-migration-runner.test.sh` covers the ledger
and the lock timeout against a real PostgreSQL.

The wrapper always layers `docker-compose.auth-policy.yml` after the generated
upstream Compose files. Use this wrapper for lifecycle operations; invoking
`runtime/run.sh` or `docker compose` directly omits the project-owned Auth
policy unless the same override is supplied explicitly.

`restart` deliberately recreates containers rather than using Compose's plain
restart operation. A plain restart retains old environment values and published
ports, while recreation reapplies the committed Auth policy and loopback-only
Kong bindings. `auth-policy-status` also verifies that the live Auth container
uses the pinned `supabase/gotrue:v2.189.0` image.

After `start`, access self-hosted Supabase through the local gateway at
`http://localhost:8000`. Studio credentials are generated in
`infra/supabase/runtime/.env`; print the important local secrets with:

```sh
sh infra/supabase/scripts/supabase.sh secrets
```

## Registration Email Delivery

Supabase Auth sends signup confirmation, invite, recovery, and email-change
messages through the SMTP settings in the ignored runtime `.env`. To send those
messages through Resend, keep `RESEND_API_KEY` in a local/server-only env file
and import the SMTP settings:

```sh
sh infra/supabase/scripts/supabase.sh import-resend-smtp
```

The helper reads `RESEND_API_KEY` from the repo root `.env` by default, or from
the exported environment. It writes the runtime mailer settings without
printing the API key:

```sh
SMTP_HOST=smtp.resend.com
SMTP_PORT=587
SMTP_USER=resend
SMTP_PASS=<resend-api-key>
SMTP_ADMIN_EMAIL=noreply@tradingvoo.com
SMTP_SENDER_NAME=TradingVoo
```

For the production VM runtime, run it from the VM checkout with the production
runtime selected:

```sh
PROCHARTING_SUPABASE_RUNTIME_DIR=/home/ooo/procharts-supabase/runtime \
  sh infra/supabase/scripts/supabase.sh import-resend-smtp
```

Then recreate Auth through the project wrapper so it receives both the new
SMTP values and the committed security policy:

```sh
PROCHARTING_SUPABASE_RUNTIME_DIR=/home/ooo/procharts-supabase/runtime \
  sh infra/supabase/scripts/supabase.sh apply-auth-policy
```

## Password and Recovery Policy

`docker-compose.auth-policy.yml` and the same-origin Next.js proxy jointly
enforce the credential boundary, rather than relying only on browser
validation:

- public signup and password-update requests must pass the full application
  policy: at least 15 Unicode code points, no more than 72 UTF-8 bytes, and the
  published context, variety, sequence, and repetition checks;
- GoTrue independently rejects credentials shorter than 15 bytes and retains
  the 72-byte bcrypt ceiling;
- Have I Been Pwned password screening is enabled and fails closed when the
  breach lookup cannot complete;
- email signup is enabled, email confirmation is required, and public signup is
  not disabled;
- recovery links and email OTPs expire after 3,600 seconds;
- access JWTs expire after 3,600 seconds;
- password changes require reauthentication and send a security notification;
- phone signup and SMS auto-confirmation remain disabled;
- the GoTrue redirect allow-list contains `<SITE_URL>/auth/reset-password`, and
  the Next.js proxy accepts that exact recovery path only;
- `/token` rate limits key clients by `CF-Connecting-IP`.

The wrapper derives the intended recovery URL from the runtime's existing
`SITE_URL`; it rejects userinfo, backslashes, malformed ports/hosts, and values
with a path, query, fragment, wildcard, or CSV entry. HTTP is accepted only for
loopback development. Production therefore requires this exact HTTPS origin in
its ignored runtime configuration:

```sh
SITE_URL=https://tradingvoo.com
```

Apply the policy on the production VM without editing or copying generated
Compose files:

```sh
PROCHARTING_SUPABASE_RUNTIME_DIR=/home/ooo/procharts-supabase/runtime \
  sh infra/supabase/scripts/supabase.sh apply-auth-policy
```

The command recreates Kong and Auth, waits for them to become healthy, and
verifies the image, every effective policy value, and Kong's live host
bindings. Re-run the read-only check at any time with:

```sh
PROCHARTING_SUPABASE_RUNTIME_DIR=/home/ooo/procharts-supabase/runtime \
  sh infra/supabase/scripts/supabase.sh auth-policy-status
```

Fail-closed HIBP checks deliberately reject a signup or password change while
the breach service is unavailable. Alert on repeated Auth errors before
changing that policy; weakening it is a reviewed security decision, not an
availability workaround. The Auth container therefore needs outbound HTTPS
access to the HIBP password-range service.

After a successful password reset, global sign-out revokes refresh tokens; an
access JWT already issued to a client can remain valid until its 3,600-second
expiry. Treat signing-key rotation as an incident-response action rather than
part of routine password recovery.

`CF-Connecting-IP` is trustworthy only in the supported production topology:
Cloudflare Tunnel connects to loopback-only Caddy, then the request crosses the
app proxy and Kong. The wrapper converts the generated numeric Kong ports to
`127.0.0.1:<port>`, rejects non-loopback explicit bindings, and makes
`auth-policy-status` fail when either live Kong listener is not loopback-only.
Do not invoke the generated runtime directly, expose Kong/Auth on a public
bypass route, or replace the rate-limit header with a client-controlled value.
A different ingress topology must overwrite and trust its own canonical
client-IP header before this policy is changed.

The full password policy and exact recovery redirect are authoritative only in
the supported topology: browsers use the app origin for `SUPABASE_PUBLIC_URL`,
Next.js proxies `/auth/v1/*` to loopback Kong, and Kong/Auth have no public
bypass. GoTrue treats same-host redirects more broadly than a literal URI-list
comparison, so its allow-list alone is not the exact-path control. A browser
configured to call an external Supabase URL directly bypasses the Next.js
policy middleware and is not a supported production deployment for these
controls.

CAPTCHA is a required launch control for auth endpoints exposed to untrusted
public traffic, but it cannot be enabled safely from this repository alone.
Choose hCaptcha or Turnstile, provision that provider's secret and site key,
render its challenge in the auth UI, and pass the returned CAPTCHA token with
the corresponding Supabase Auth requests. Only then set the server-only
`GOTRUE_SECURITY_CAPTCHA_ENABLED`, `GOTRUE_SECURITY_CAPTCHA_PROVIDER`, and
`GOTRUE_SECURITY_CAPTCHA_SECRET` values. Enabling GoTrue CAPTCHA without the
matching browser integration would reject legitimate signup, login, and
password-recovery requests, so the committed override intentionally does not
invent or enable those credentials.

## OAuth Provider Status

Check the non-secret Auth settings payload, including enabled social providers,
with:

```sh
sh infra/supabase/scripts/supabase.sh oauth-status
```

For the production VM runtime, run the helper from the VM checkout with the
production runtime selected:

```sh
PROCHARTING_SUPABASE_RUNTIME_DIR=/home/ooo/procharts-supabase/runtime \
  sh infra/supabase/scripts/supabase.sh oauth-status
```

If Google returns `Unsupported provider: provider is not enabled`, update the
VM-local `/home/ooo/procharts-supabase/runtime/.env` with the production Google
OAuth values:

```sh
GOOGLE_ENABLED=true
GOOGLE_CLIENT_ID=<google-web-client-id>
GOOGLE_SECRET=<google-client-secret>
```

If you have the downloaded Google client-secret JSON on the server, import it
without printing the secret:

```sh
PROCHARTING_SUPABASE_RUNTIME_DIR=/home/ooo/procharts-supabase/runtime \
  sh infra/supabase/scripts/supabase.sh import-google-oauth ./client_secret_*.json
```

Then recreate Auth through the project wrapper:

```sh
PROCHARTING_SUPABASE_RUNTIME_DIR=/home/ooo/procharts-supabase/runtime \
  sh infra/supabase/scripts/supabase.sh apply-auth-policy
```

The matching Docker Compose passthrough must include
`GOTRUE_EXTERNAL_GOOGLE_ENABLED`, `GOTRUE_EXTERNAL_GOOGLE_CLIENT_ID`,
`GOTRUE_EXTERNAL_GOOGLE_SECRET`, and
`GOTRUE_EXTERNAL_GOOGLE_REDIRECT_URI`. The Google Cloud OAuth client must allow
`https://tradingvoo.com/auth/v1/callback`.

For GitHub OAuth, the runtime uses the same public callback boundary. Set the
ignored runtime `.env` values:

```sh
GITHUB_ENABLED=true
GITHUB_CLIENT_ID=<github-oauth-client-id>
GITHUB_SECRET=<github-oauth-client-secret>
```

The matching Docker Compose passthrough must include
`GOTRUE_EXTERNAL_GITHUB_ENABLED`, `GOTRUE_EXTERNAL_GITHUB_CLIENT_ID`,
`GOTRUE_EXTERNAL_GITHUB_SECRET`, and
`GOTRUE_EXTERNAL_GITHUB_REDIRECT_URI`. The GitHub OAuth App must allow
`https://tradingvoo.com/auth/v1/callback`; if GitHub shows
`The redirect_uri is not associated with this application` while Supabase
reports `external.github: true`, update the GitHub OAuth App callback URL or
use the GitHub client ID/secret from the app that already allows that callback.

## Chart State Schema

`migrations/001_chart_layouts.sql` creates `public.chart_layouts`:

- `user_id` references `auth.users(id)`;
- `snapshot jsonb` stores the existing chart layout snapshot shape;
- `is_autosave` supports one current autosave row per user;
- Row Level Security policies restrict select/insert/update/delete to the
  authenticated owner.

Candles and live feed data should stay out of this table. They are market data
and should continue to reload from the price-data flow.

## Signup/Login Schema

Supabase Auth owns signup, login, credentials, sessions, password reset, email
verification, and identity-provider records in the `auth` schema.

`migrations/002_user_profiles.sql` creates `public.user_profiles`:

- `user_id` is the primary key and references `auth.users(id)`;
- an `auth.users` insert trigger creates a profile row automatically after
  signup;
- `display_name` and `avatar_url` hold minimal app-owned profile data;
- Row Level Security restricts profile select/insert/update to the
  authenticated owner.

## User Session Tracking Schema

`migrations/003_user_session_activity.sql` creates
`public.user_session_activity` for admin-visible login/session telemetry:

- `user_id` references `auth.users(id)`;
- `auth_session_id` stores the Supabase session claim when available, otherwise
  a one-way hash-derived fallback identifier;
- `login_ip_address`, `last_ip_address`, `ip_source`, and `user_agent` capture
  request metadata server-side;
- `fingerprint_hash` stores a HMAC of the clearable browser device marker,
  user ID, and user agent, not the raw marker;
- `browser_context` stores limited browser context such as language, timezone,
  platform, screen size, and pixel ratio;
- Row Level Security is enabled and direct `anon`/`authenticated` grants are
  revoked. Writes go through the Next.js `/api/user-tracking` route after
  Supabase bearer-token validation, and admin reads use the server-only
  service-role boundary.

## Shared ProScript Indicator Schema

`migrations/005_proscript_indicators.sql` creates
`public.proscript_indicators` for the chart-wide community library:

- every valid row stores the server-derived ProScript v1 title, source, pane,
  schema version, creator id, and publication timestamp;
- a generated SHA-256 source hash prevents identical scripts from appearing
  more than once in the shared catalog;
- the API limits each authenticated account to 50 unique publications;
- Row Level Security is enabled and direct `anon`/`authenticated` table access
  is revoked;
- public reads and authenticated publications go through the Next.js
  `/api/indicators` route, which recompiles source before insertion and uses
  the server-only service role for database access.
