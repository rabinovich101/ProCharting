# Accounts, auth and saved layouts

The self-hosted Supabase boundary, browser auth flows, the owner admin panel, what a signed-out
visitor may use, and how saved chart layouts sync to an account. Code paths are relative to
`app/procharts/`; paths starting with `infra/`, `scripts/` or `design/` are relative to the repo
root.

## Supabase runtime (`infra/supabase`)

- Docker-only, separate from the chart runtime. `infra/supabase/scripts/supabase.sh` fetches the
  official self-hosted bundle at a pinned upstream commit (`SUPABASE_DOCKER_REF` overrides it for
  compatibility testing only), generates secrets, and delegates to the generated `run.sh`. The
  generated `infra/supabase/runtime` (with its secret `.env`) is gitignored.
- Every lifecycle command layers the committed `docker-compose.auth-policy.yml` after the generated
  Compose files, so the policy stays reviewable without committing or hand-editing the generated
  runtime or its `.env`. `restart` and `apply-auth-policy` recreate containers (Compose `restart`
  keeps old env); `auth-policy-status` verifies the live Auth image, env and Kong loopback
  bindings; `oauth-status [url] [anon-key]` prints the non-secret `/auth/v1/settings`.
- Migrations live in `infra/supabase/migrations`; `supabase.sh migrate [phase]` applies them and
  sends `notify pgrst, 'reload schema';`.
- Production runtime is `/home/ooo/procharts-supabase/runtime`, outside the runner checkout so
  `actions/checkout` never touches root-owned volumes. Provider enablement is operational state in
  its `.env` plus the Auth container env passthrough. Locally, Google/GitHub credentials stay in
  `infra/supabase/runtime/.env` and reach Auth through the `GOTRUE_EXTERNAL_*` Compose entries,
  while the browser app reads `NEXT_PUBLIC_SUPABASE_URL` and the anon or publishable key from the
  app's gitignored `.env.local`.
- Auth mail (signup, invite, recovery, email change) goes through `GOTRUE_SMTP_*`. Production uses
  Resend SMTP (`smtp.resend.com`, user `resend`, API key as `SMTP_PASS` in the ignored runtime
  `.env`) with a verified `@thefiscalwire.com` sender; the key never reaches the app or the repo.

## Schema and RLS

Supabase Auth owns credentials, identities, sessions, reset and verification in `auth`. Project
tables:

- `public.chart_layouts` (migrations 001, 012): owner-scoped select/insert/update/delete RLS on
  `auth.users(id)`. `snapshot` is opaque `jsonb` so the layout shape can change without
  normalizing every UI setting into columns; candles and live data never go here. Names are
  non-blank, at most 120 chars. See [Account sync](#account-sync-publicchart_layouts).
- `public.user_profiles` (002): one row per `auth.users` row via an insert trigger; display name,
  avatar URL, timestamps. Users may select, insert and update only their own row; rows cascade on
  user deletion, which Supabase Auth drives.
- `public.user_session_activity` (003): admin session telemetry. RLS on, anon/authenticated grants
  revoked; written only by `/api/user-tracking` with the service-role key after validating the
  bearer token. Holds session ids, login/last IP, IP header source, user agent, limited browser
  context, sign-in/out times and an HMAC of a clearable device marker (salt
  `PROCHARTS_TRACKING_SALT`, else the service-role key). The raw marker is never stored.

## Browser auth boundary

- `features/auth/components/SupabasePublicConfigScript.tsx` (server component in the root layout)
  publishes `readSupabasePublicConfig()` per request before hydration as
  `window.__PROCHARTS_SUPABASE_PUBLIC_CONFIG__` (`{url, publishableKey}`), so
  `/etc/procharts/app.env` is the source of truth. Key: first of `SUPABASE_PUBLISHABLE_KEY`,
  `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`. URL: in production
  `PROCHARTS_PUBLIC_ORIGIN` (the app origin, so browser auth always passes the middleware below;
  `scripts/deploy-vm.sh` sets `https://${CADDY_PUBLIC_HOST}`), otherwise `SUPABASE_PUBLIC_URL` or
  `NEXT_PUBLIC_SUPABASE_URL`. `getSupabaseBrowserClient()` reads the global lazily. Only outside
  production does it fall back to build-time `NEXT_PUBLIC_*`, so any production build (local
  Docker and e2e included; `playwright.config.ts` sets it) without a valid
  `PROCHARTS_PUBLIC_ORIGIN` stays signed out and the dialogs say accounts are not connected.
- The image holds no public Supabase values, so prerendering would freeze an empty value into the
  HTML: every page that needs accounts is dynamic. `/`, `/scanner` and `/backtester` are
  `force-dynamic`; `/docs/[[...mdxPath]]` needs no auth and stays static.
- The session lives in `localStorage` (plain `createClient`, no `@supabase/ssr` cookies). The
  server cannot see it, so account gating cannot be done in middleware.
- `next.config.ts` rewrites `/auth/v1/*`, `/rest/v1/*`, `/storage/v1/*`,
  `/functions/v1/*`, `/realtime/v1/*` to Kong at `PROCHARTS_SUPABASE_PROXY_TARGET`, a build-time
  value (default `http://127.0.0.1:8000`; production images bake `http://kong:8000`, see
  [deploy-and-infra.md](deploy-and-infra.md#runtime-configuration)). Cloudflare Tunnel publishes
  one origin, `https://procharts.thefiscalwire.com`: production Supabase public auth URLs must be
  that origin, and Google and GitHub must allow `<origin>/auth/v1/callback`. Direct external
  Supabase browser deployments are unsupported: they bypass the same-origin policies below.
- OAuth gotchas: `Unsupported provider: provider is not enabled` means the proxy works but the
  provider is off inside Auth. With `external.github: true` and a redirect to GitHub, a
  `redirect_uri is not associated` page is the GitHub OAuth App callback setting, not app code.
- Provider icons are static files in `public/auth` (`/auth/*.svg`). Native OAuth
  (`/auth/mobile-callback`, `/api/auth/config`) is in [mobile.md](mobile.md).

## Sign-up, login and passwords

- `features/auth/components/AuthDialog.tsx` offers email/password plus Google and GitHub
  (`signInWithOAuth`). One session lifecycle, so every gate observes one `SIGNED_IN` event.
- The OAuth `redirectTo` is the current page minus `error`, `error_code` and `error_description`
  (`buildOAuthReturnUrl` in `features/auth/lib/oauth-redirect.ts`). GoTrue returns a failed callback
  with those keys in the query and again as the whole fragment, and auth-js lets the query override
  the fragment, so a later successful callback to a URL still carrying them would lose its session.
  `useSupabaseAuthUser`, which the root-layout `EmailConfirmationGuard` runs on every page a sign-in
  can return to, also strips them from the address bar (`stripOAuthError`) once `getSession()` has
  settled. A failed OAuth callback still shows the user no message.
- Login accepts legacy passwords. Signup and reset use `features/auth/lib/passwordSecurity.ts`:
  15 characters minimum, 72 UTF-8 bytes maximum (bcrypt input limit), contextual/common-term,
  variety, repetition and sequence checks. The generator uses Web Crypto rejection sampling and a
  secure shuffle. Passwords never reach analytics or storage.
- `middleware.ts` enforces that report on `POST /auth/v1/signup` and
  password-bearing `PUT /auth/v1/user` (JSON only, streamed 16 KiB ceiling, 422 `weak_password`),
  never on login. Non-canonical encodings of the policy paths get 400.

## Email confirmation checkpoint

- A signup without a session, an email session lacking `email_confirmed_at`, or a login returning
  `email_not_confirmed` writes `{ version: 1, email }` (normalized) to
  `procharting:pending-email-confirmation:v1` and routes to `EMAIL_CONFIRMATION_PATH`
  (`/auth/confirm-email`). That route is also the signup/resend `emailRedirectTo`, so a link opened
  in the original browser or another one returns through one checkpoint. Marker, path and the
  email-provider confirmation predicates live in `features/auth/lib/pendingEmailConfirmation.ts`.
- `features/auth/components/EmailConfirmationGuard.tsx` (route reconciliation and redirect state
  machine) sits beneath `SupabasePublicConfigScript` in the root layout, so the public config is
  published before it builds the shared client. It wraps every route except `/admin`, `/docs` and
  `/auth/reset-password` and shows the destination's shell skeleton until `getSession()` resolves
  (so auth-js can consume a confirmation callback first). It reconciles the marker with the
  initial session and every later auth event (`useSupabaseAuthUser`); `storage` events sync tabs.
  A marker or an unconfirmed email session redirects to the checkpoint; only a confirmed session
  whose email matches the marker clears it and returns to `/`. A confirmed session for another
  account stays until signed out.
- `features/auth/components/EmailConfirmationPage.tsx` resends, opens a prefilled login, and signs
  out. Sign-out keeps the marker, so back, reload and later visits stay at the checkpoint.
- The marker is navigation state, not authorization: no password or token, never grants access.
  Supabase Auth, RLS and server-side bearer validation stay the security boundary.

## Password recovery

- Forgot-password starts inside `AuthDialog` with enumeration-safe copy; only the reset step has
  its own route, `/auth/reset-password`.
- `GOTRUE_URI_ALLOW_LIST` is exactly `<SITE_URL>/auth/reset-password`
  (`PROCHARTING_AUTH_REDIRECT_URL`, derived by `supabase.sh`). Other redirect targets, such as
  `/auth/confirm-email`, pass only because GoTrue matches same-host redirects loosely. For the same
  reason the middleware requires `POST /auth/v1/recover` and recovery `GET /auth/v1/verify` to
  carry exactly `<PROCHARTS_PUBLIC_ORIGIN>/auth/reset-password` as `redirect_to` (400 otherwise).
  In development an unset origin falls back to a loopback request origin, never the Supabase
  gateway; with neither, 503. Keep GoTrue `SITE_URL` and `PROCHARTS_PUBLIC_ORIGIN` aligned.
- `RecoveryCallbackBootstrap` captures implicit-flow credentials and strips callback material with
  `history.replaceState` before hydration. `PasswordResetClient` uses
  `createSupabaseRecoveryClient()` (no URL detection, persistence, auto-refresh or cross-tab
  storage), so recovery tokens never replace the tab session, reach storage or broadcast.
- The page validates the recovery session, updates the password, and reports success only after
  global sign-out revokes refresh sessions. A failed sign-out is a retry-only state that never
  repeats the update; retry calls the global logout endpoint with the in-memory access token,
  because the SDK clears its local session even on failure. No service key; the token is cleared on
  completion or unmount.
- Issued access JWTs live until expiry (3,600 s); keep it bounded and rotate signing keys only
  for incident response.

## Middleware headers and GoTrue policy

`middleware.ts` runs on every route except Next build output, the image optimizer and files with
an extension:

- All routes: `Permissions-Policy`, `Referrer-Policy: no-referrer`, `nosniff`,
  `X-Frame-Options: DENY`, HSTS (`max-age=31536000`) in production. `/admin/*` adds `no-store`.
- `/auth/*`: no-store, COOP/CORP same-origin, `AUTH_CONTENT_SECURITY_POLICY`. Its connect-src is
  `'self'` plus `PROCHARTS_PUBLIC_ORIGIN` in production (in effect `'self'`), or the configured
  Supabase URL outside production; development also allows `ws://localhost:*` and
  `ws://127.0.0.1:*`. It still needs `unsafe-inline` for hydration and the config script: defense
  in depth, not a nonce-backed XSS boundary.
- Analytics never loads on `/auth/*` or while callback keys remain in a URL; a bounded recheck
  enables it after auth-js scrubs an OAuth callback.

`docker-compose.auth-policy.yml` pins `supabase/gotrue:v2.189.0`: email signup with confirmation,
15-byte minimum (`GOTRUE_PASSWORD_MIN_LENGTH`), fail-closed Have I Been Pwned check, one-hour JWT
and recovery-email validity, reauthentication for password changes, password-change notifications,
phone login off, the URI allow-list above, and `/token` rate limiting on `CF-Connecting-IP`. That
header is trusted only in the Tunnel, loopback Caddy, app proxy, Kong topology; Kong/Auth must have
no public bypass. CAPTCHA needs a real provider secret and site key, so it is a pre-launch operator
gate.

## Owner admin panel (`/admin`)

Not part of Supabase accounts: a server-validated form and an HTTP-only cookie.

- `/admin` renders the login form; `/admin/login` validates server-side and sets a signed cookie
  scoped to `/admin`. `lib/admin-login-rate-limit.ts` allows 5 failures per 10 min, then 15 min
  lockout, keyed on a hash of the deployment's proxy IP header (ingress-nginx `x-real-ip` or the
  VM's `cf-connecting-ip`); usernames never allocate keys. With `REDIS_URL` an atomic Lua increment
  shares state, any Redis failure denies login, and success clears the key. Without `REDIS_URL` a
  Kubernetes runtime (`KUBERNETES_SERVICE_HOST`) denies login and any other runtime, production
  included, uses a bounded in-process limiter.
- `PROCHARTS_ADMIN_USERNAME` / `PROCHARTS_ADMIN_PASSWORD` bootstrap. `/admin/settings` writes a
  salted scrypt hash to `PROCHARTS_ADMIN_CREDENTIALS_FILE` (default
  `$HOME/.procharts/admin-credentials.json`); once it exists the env password is refused. Under
  `PROCHARTS_ADMIN_CREDENTIALS_READ_ONLY=1` (set on Kubernetes app pods) the file is never read,
  the env password always applies and `/admin/settings` cannot change it. Because the password
  source is mutable, pages and handlers verify the session in Node; middleware only adds no-store.
  A password change refreshes the session cookie. Server actions are their own
  endpoints and do not inherit the page gate, so every admin server action (the SQL console in
  `app/admin/database/sql/actions.ts`) re-verifies the admin session itself.
- `/admin/users` calls `supabase.auth.admin.listUsers` with the server-only
  `SUPABASE_SERVICE_ROLE_KEY` and joins `user_profiles`, `chart_layouts` and recent
  `user_session_activity` (a missing telemetry table shows a migration warning). It needs admin
  credentials, the key, and `SUPABASE_URL` or `NEXT_PUBLIC_SUPABASE_URL`. Never put the key in
  `NEXT_PUBLIC_*`.
- `/admin/database` is a studio over `postgres-meta`, which Kong exposes at `${SUPABASE_URL}/pg/*`
  behind `key-auth` and the `admin` ACL; the service-role key satisfies that ACL. No new
  dependency, Postgres port or Studio container. `lib/admin-pg-meta.ts` is the only transport
  (sends the key as `apikey` and bearer; 20 s timeout, `no-store`, React `cache`).
  `lib/admin-supabase-config.ts` resolves URL and key for users and studio, so a missing key or URL
  shows the same configuration panel on both instead of a stack trace. Foreign keys come from
  `pg_constraint` (`listForeignKeys`: one row per constraint, ordered column pairs, update/delete
  rules; it feeds the FK badges, relations tables and diagram), because `table.relationships` lists
  both directions and cross-multiplies composite keys. Exact row counts for tables up to 64 MB (one
  batch, max 60 tables), planner estimates above; estimates alone read zero on a never-analyzed
  database.
- `lib/admin-studio-sql.ts` (pure, tested) validates identifiers against introspection and clamps
  paging. The console guard runs `maskSqlLiterals` (comments, string and dollar-quoted literals
  become spaces) and does its single-statement and keyword checks on the masked text: one read
  (`select`, `with`, `table`, `values`, `explain`, `show`), no writes, DDL, session changes,
  `into` or host-reading functions. Other reads are wrapped in a 500-row cap; `explain` and `show`
  run as written. `lib/admin-studio-erd.ts` renders the relation diagram as deterministic SVG on
  the server, with no client layout library. Hash and token columns are masked.
- `app/admin/admin-shell.tsx` is the shared shell; the login page reuses its tokens only.
- In production, when the rendered env file has a non-empty `SUPABASE_URL`, `start_app_container`
  (`scripts/deploy-vm.sh`) passes `--env SUPABASE_URL=http://kong:8000` (alias on
  `supabase_default`; `PROCHARTS_SUPABASE_CONTAINER_URL` overrides), since host loopback is
  unreachable from the container. It comes after `--env-file` and wins over a host-local address in
  `/etc/procharts/app.env`, which is not changed. Browser auth keeps the public same-domain URL.

## Access tiers (free tier vs account)

Signed-out visitors get:

- Free: `/`, symbol search (all venues), chart type, drawings (persisted), pan/zoom, fullscreen,
  reset view, read-only Volume study.
- Timeframe: `1d` only; other timeframes are locked rows.
- Locked: the Indicators dropdown and every non-Volume study.
- Auth prompt: widget bar (watchlist, alerts, object tree), rail extras, templates, layouts,
  alerts, replay, settings, snapshot, save, trade, publish, quick search.
- Blurred behind a wall: `/scanner`, `/backtester`.

Guest indicators are view-only: `createGuestActiveIndicators()` yields Volume only and the legend
omits hide, settings, remove, favorite, duplicate and move. Indicator mutation and layout
persistence re-check the live session so stale dialogs or callbacks cannot overwrite account state
after sign-out. `handleSignOut` leaves drawings alone.

Gates, all opening one dialog:

- `openAuthPanel(mode, actionLabel)` in `features/chart/components/chart-workspace.tsx` sets
  `authMode`, which renders `AuthDialog` with "Account access required {actionLabel}".
  `requireAuthenticatedAction` gates toolbar panels and quick actions (keyed by
  `ACCOUNT_ONLY_HEADER_PANELS` / `AUTH_ACTION_LABELS`), `requireWatchlistAuth` gates watchlist
  mutations, and other call sites pass a literal label.
- Locked, not disabled: `MenuOption.locked` (`ToolbarDropdown`) and `locked` (`IndicatorsDropdown`)
  dim to 45%, add a lock glyph and stay clickable, because the click opens the dialog. Spec:
  `design/DESIGN.md § Menus → menu-item -locked`.
- `features/auth/components/AuthGate.tsx` renders the real page under `blur(6px)`, `inert` and
  `aria-hidden` with a card on top. `theme` (default light) sets the polarity of the wall and the
  loading frame; `/scanner` passes the chart's theme.

Shared modules in `features/auth/lib`: `supabaseBrowserClient.ts`
(`getSupabaseBrowserClient()` module singleton, since two GoTrue clients warn about duplicate
storage listeners; 15 s timeout on `/auth/v1` requests; `createSupabaseRecoveryClient()` uses
10 s), `authProviders.ts` (`AuthMode`, `AuthOAuthProvider`, `AUTH_OAUTH_PROVIDERS`),
`useSupabaseAuthUser.ts` (`{ user, resolved, supabase }` for non-chart pages; the workspace keeps
its own session effect for analytics).

### The `authResolved` rule

`getSession()` is async, so every page looks signed out for the first tick.

- Presentation (locks, Log in / Sign up) keys off `isAuthenticated`; a brief locked flash is fine.
- Normalization (panes to `1d`, Volume-only indicators, widget bar closed) keys off
  `authResolved && !isAuthenticated`, or it would clobber a signed-in restore. `AuthGate` shows a
  `WorkbenchShellSkeleton` loading frame until `resolved`, so it never flashes the wall at a
  signed-in visitor. Normalization never calls persisting setters (`setAndPersistActiveIndicators`;
  the layout autosave effect requires `isAuthenticated`), so the account layout survives sign-out
  and returns on sign-in.
- First paint does not wait: `projectSavedChartLayoutForGuest` changes only `indicators` and
  `timeframe`, so `readStoredChartPresentation` applies stored symbol, interval, theme, chart style
  and timezone in a mount-time layout effect (after hydration, before paint). Otherwise the
  BTCUSDT light-theme factory default flashes. A `?symbol=` deep link outranks storage.

## Saved chart layouts

- `features/chart/lib/use-chart-layout-persistence.ts` binds the workspace to one
  `ChartLayoutController` (`features/chart/services/chart-layout-controller.ts`) per user id,
  started once `authResolved`. It owns local and cloud hydration, upload acks, active selection,
  failure status and a serialized mutation queue. An account change disposes it and aborts
  requests; owner checks reject stale callbacks before requests, between writes and before apply.
  Chart rendering and most UI state live in `features/chart/components/chart-workspace.tsx`.
- `lib/chart-layout-storage.ts` stores `{ layouts, activeId }` under
  `procharting.chartLayouts:user:<encoded id>` or `:guest`; account caches never read another
  cache. Legacy `procharting.chartLayouts` and `procharting.activeChartLayoutId` stay for guest
  restore and **Import browser layouts** (fresh ids; a failed import keeps the library). Max 12.
- Presentation cache `procharting.chartPresentation:v1` holds only theme, chart style, timezone
  and pane symbol/timeframe of a ready active layout; it never feeds hydration, merge, upload or
  import. `readStoredChartPresentation` reads it first, then the legacy unscoped cache.
  Snapshots that fail migration or restore get a temporary default without overwriting their bytes.
- Types: `features/chart/types/saved-chart-layouts.ts`. An indicator without `paneIndex` is global
  (every pane); new indicators attach to the active pane and save immediately.

### Account sync (`public.chart_layouts`)

- Automatic whenever a session exists (the `Autosave` switch is a separate local concern).
  Browser client under owner RLS, no API route, the same pattern as the scanner-preset sync
  (migration 004); pure mapping and merge in `lib/chartLayoutSync.ts`.
- Migration 012 adds `client_id` (the browser `layout-…` id; the PK is a uuid and
  `DEFAULT_ACCOUNT_LAYOUT_ID` must not be rewritten) and `deleted_at`. The `(user_id, client_id)`
  unique index is not partial: PostgREST sends no `WHERE` with `ON CONFLICT`, so a partial index
  fails with `42P10`.
- The first read (`.retry(false)`, so the controller owns failure and recovery) must succeed
  before uploads or autosave adopt a seed. Uploads are debounced 800 ms and push layouts whose
  `updatedAt` moved since the last ack, plus the active layout whenever the active id changed
  (that is how the `is_autosave` marker moves).
- Last-write-wins on the layout's `updatedAt`, never the row's `updated_at`, which the
  `set_chart_layouts_updated_at` trigger resets to `now()` on every update.
- Deletes write tombstones (a hard delete is resurrected by another machine's push). A tombstone
  loses only to a copy edited after it, which lets a machine that re-seeded the default layout
  keep it. Deletion is pessimistic and shares the queue with saves, so an earlier upsert cannot
  land after a completed delete and revive the row; on failure the row stays and Remove retries.
  Deleting the active layout restores its successor before autosave runs.
- `is_autosave` marks the open layout for other machines; a partial unique index allows one per
  user, so the old marker is cleared in a separate statement before the upsert. On hydrate the
  remote marker wins unless the user already picked a layout; it is restored only when it is a
  different layout or strictly newer. A first-run seeded default is excluded from the merge (its
  `updatedAt = now` would outrank every real layout).
- Load and save failures show **Retry sync**; going online also retries.

Synced snapshots carry `CHART_LAYOUT_SCHEMA_VERSION` 3 (`lib/chartLayoutSync.ts`; v2 added
`paneStackPercents`, v3 the positional pane-stack state), a diagnostic marker, not a gate: readers
tolerate every optional field. Pane-stack fields are in
[chart-controls.md](chart-controls.md#pane-stack-controls).

## Tests and open items

- Unit (`tests/*.test.mts`): `auth-middleware`, `password-security`,
  `supabase-public-config`, `admin-*`, `chart-layout-{controller,sync,storage,presentation}`.
  E2E (`tests/e2e`): `signed-out-auth`, `email-auth`, `account-menu`, `admin-users`,
  `chart-layout-account-sync`.
- todo.md, Security and auth: product-wide CSP and `/auth/*` nonces; CAPTCHA in `AuthDialog`
  before launch (`infra/supabase/README.md`); backtester run ownership. Tests, lint and CI
  coverage: known `signed-out-auth.spec.ts` failures. Scanner correctness: seeding `/scanner`
  from the `chart_layouts` row.
