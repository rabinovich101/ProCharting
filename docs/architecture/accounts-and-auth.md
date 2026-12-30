# Accounts, auth and saved layouts

Self-hosted Supabase, browser auth flows, the owner admin panel, signed-out access and saved layout
sync. Paths are relative to `app/procharts/`, except `infra/`, `scripts/` and `design/` (repo root).

## Supabase runtime (`infra/supabase`)

- Docker-only. `infra/supabase/scripts/supabase.sh` builds the gitignored `runtime/` (secret `.env`
  included) from the official bundle at a pinned commit (`SUPABASE_DOCKER_REF` is for compatibility
  testing only); never hand-edit it. Every lifecycle command layers the committed
  `docker-compose.auth-policy.yml` over it, keeping the policy reviewable; raw Compose skips it.
  `restart` and `apply-auth-policy` recreate containers (Compose `restart` keeps old env); also
  `auth-policy-status`, `oauth-status`, and `migrate [phase]`, which applies
  `infra/supabase/migrations` and reloads the PostgREST schema cache (hand-applied SQL does not).
- Production runtime `/home/ooo/procharts-supabase/runtime` sits outside the runner checkout so
  `actions/checkout` never touches root-owned volumes. The runtime `.env`, locally too, holds
  `GOOGLE_*`, `GITHUB_*` and `SMTP_*`, which Compose passes to Auth as `GOTRUE_EXTERNAL_*` and
  `GOTRUE_SMTP_*`. Production auth mail (signup, invite, recovery, email change) is Resend from a
  verified `@tradingvoo.com` sender (until 2026-12-02, `@thefiscalwire.com`); its key never reaches the app or the repo. Locally the app
  reads `NEXT_PUBLIC_SUPABASE_URL` and the anon or publishable key from its `.env.local`.

## Schema and RLS

- `auth` belongs to Supabase Auth: credentials, identities, sessions, reset and verification.
- `public.chart_layouts` (migrations 001, 012): owner RLS; opaque `jsonb` `snapshot` so UI settings
  need no columns; never candles or live data; names non-blank, at most 120 chars. See
  [sync](#account-sync-publicchart_layouts).
- `public.chart_alerts`, `public.chart_alert_events`, `public.chart_alert_email_outbox` (055):
  account storage for chart alerts. The chart syncs to it from the browser's copy
  ([chart-controls.md](chart-controls.md#chart-alerts)); no service reads it yet
  (`docs/plans/email-alerts.md`).
  Owners write only the browser's columns of `chart_alerts` (column grants) and tombstone instead
  of deleting. A `before` trigger refuses a write older than the stored `client_updated_at`, caps
  100 live alerts per user (both `PT409`, HTTP 409 through PostgREST), and resets trigger state
  when the evaluation settings change. Triggers are recorded only by
  `claim_chart_alert_trigger()` (`SECURITY DEFINER`): one `UPDATE` applies `once` and the 60 s
  throttle, the winner writes the event and, with email on, an outbox row. Events are owner
  read and delete; the outbox is service role only. Migration 059 adds
  `unsubscribe_chart_alert_email` (service role only; the unsubscribe route) and
  `raise_chart_alert_trigger_state` (owner only, upward only, same version only).
- `public.user_profiles` (002): one own-row RLS row per `auth.users` row (insert trigger, cascade).
- `public.user_session_activity` (003): admin telemetry, no client grants, written only by
  `/api/user-tracking` with the service-role key after bearer validation; device markers only as an
  HMAC (salt `PROCHARTS_TRACKING_SALT`, else the service-role key).

## Browser auth boundary

- `features/auth/components/SupabasePublicConfigScript.tsx` (root layout) publishes the public URL
  and key per request, before hydration, as `window.__PROCHARTS_SUPABASE_PUBLIC_CONFIG__`, so
  `/etc/procharts/app.env` is the source of truth. Key: first of `SUPABASE_PUBLISHABLE_KEY`,
  `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`. URL in production:
  `PROCHARTS_PUBLIC_ORIGIN`, the app origin, so browser auth passes the middleware below
  (`scripts/deploy-vm.sh` sets `https://${CADDY_PUBLIC_HOST}`); elsewhere `SUPABASE_PUBLIC_URL` or
  `NEXT_PUBLIC_SUPABASE_URL`. Build-time `NEXT_PUBLIC_*` is a fallback only outside production, so
  a production build (local Docker and e2e included; `playwright.config.ts` sets it for e2e)
  without a valid `PROCHARTS_PUBLIC_ORIGIN` stays signed out; its dialogs say accounts are not
  connected.
- The image holds no public Supabase values and prerendering would freeze an empty one, so every
  page that needs accounts is dynamic (`force-dynamic`: `/`, `/scanner`, `/backtester`); `/docs`
  needs no auth and stays static. The session lives in `localStorage` (no `@supabase/ssr`
  cookies): the server cannot see it, so account gating cannot live in middleware.
- `getSupabaseBrowserClient()` (`features/auth/lib/supabaseBrowserClient.ts`) is a singleton, since
  two GoTrue clients warn about duplicate storage listeners. Non-chart pages use
  `useSupabaseAuthUser.ts`; the chart workspace keeps its own session effect, a second observer.
- `next.config.ts` rewrites the Supabase API paths (`/auth/v1`, `/rest/v1`, …) to Kong at
  build-time `PROCHARTS_SUPABASE_PROXY_TARGET` (default `http://127.0.0.1:8000`, `http://kong:8000`
  in production images; [deploy-and-infra.md](deploy-and-infra.md#runtime-configuration)). The one
  production origin, `https://tradingvoo.com`, must be Supabase's public auth URL, and
  Google and GitHub must allow `<origin>/auth/v1/callback`. Direct external Supabase browser
  deployments are unsupported; they bypass the same-origin policies below.
- OAuth gotchas: `provider is not enabled` means the provider is off inside Auth; GitHub's
  `redirect_uri is not associated` is its OAuth App callback. Native OAuth: [mobile.md](mobile.md).

## Sign-up, login and recovery

- `features/auth/components/AuthDialog.tsx`: email/password, Google and GitHub through one session
  lifecycle, so every gate observes one `SIGNED_IN` event. OAuth `redirectTo` drops `error`,
  `error_code` and `error_description` (`features/auth/lib/oauth-redirect.ts`), and once
  `getSession()` settles `useSupabaseAuthUser` strips them from the URL on every return page (the
  root-layout `EmailConfirmationGuard` runs it): auth-js lets them override the fragment, so a later
  successful callback would lose its session. A failed OAuth callback shows no message.
- Signup and reset enforce `features/auth/lib/passwordSecurity.ts` (15 characters to 72 UTF-8
  bytes, the bcrypt limit, plus strength checks), as does `middleware.ts` on `POST /auth/v1/signup`
  and password-bearing `PUT /auth/v1/user` (422 `weak_password`; non-canonical encodings get 400).
  Login accepts legacy passwords. Passwords never reach analytics or storage.
- Email confirmation (`features/auth/lib/pendingEmailConfirmation.ts`): an email signup without a
  session, an email-provider session lacking `email_confirmed_at` or an `email_not_confirmed` login
  writes a marker (OAuth sessions are never held). It holds no password or token and never grants
  access; Supabase Auth, RLS and server-side bearer validation stay the boundary.
- `features/auth/components/EmailConfirmationGuard.tsx` sits beneath `SupabasePublicConfigScript`
  so the config exists before it builds the shared client, and waits for `getSession()` so auth-js
  consumes a confirmation callback first. It holds every route but `/admin`, `/docs` and
  `/auth/reset-password` at `/auth/confirm-email` (also the `emailRedirectTo`) until a confirmed
  session with the marker's email clears it; another confirmed account stays held until sign-out.
  `EmailConfirmationPage.tsx` resends, opens a prefilled login and signs out, keeping the marker.
- Recovery starts in `AuthDialog` (enumeration-safe copy). `GOTRUE_URI_ALLOW_LIST` is exactly
  `<SITE_URL>/auth/reset-password` (`PROCHARTING_AUTH_REDIRECT_URL`); `/auth/confirm-email` passes
  only because GoTrue matches same-host redirects loosely, so the middleware pins `redirect_to` on
  `POST /auth/v1/recover` and recovery `GET /auth/v1/verify` to exactly
  `<PROCHARTS_PUBLIC_ORIGIN>/auth/reset-password` (400 otherwise; development falls back to a
  loopback request origin, else 503). Keep GoTrue `SITE_URL` and `PROCHARTS_PUBLIC_ORIGIN` aligned.
- `RecoveryCallbackBootstrap` strips implicit-flow credentials from the URL before hydration and
  `PasswordResetClient` uses `createSupabaseRecoveryClient()`, so recovery tokens never replace the
  tab session, reach storage or broadcast. Success waits for global sign-out; a failed one is
  retry-only and never repeats the update. Retry sends the in-memory token, since the SDK clears its
  local session even on failure; no service key, and the token is dropped on completion or unmount.
  Access JWTs live until expiry (one hour); rotate signing keys only for incidents.

## Middleware headers and GoTrue policy

`middleware.ts` skips build output, the image optimizer and files with an extension (such as the
`public/auth` icons at `/auth/*.svg`). It sets baseline security headers (HSTS in production) and
`no-store` on `/admin/*`. `/auth/*` adds no-store, same-origin COOP/CORP and
`AUTH_CONTENT_SECURITY_POLICY` (connect-src in effect `'self'` in production), which still needs
`unsafe-inline`: defense in depth, not a nonce-backed XSS boundary. Analytics never loads on
`/auth/*` or while callback keys are in a URL.

`docker-compose.auth-policy.yml` pins the GoTrue image and policy: confirmed email signup,
`GOTRUE_PASSWORD_MIN_LENGTH` 15, fail-closed Have I Been Pwned check, one-hour JWT and recovery
email, reauthentication and a notification email for password changes, no phone login, the URI
allow-list above, `/token` rate limiting on `CF-Connecting-IP` (trusted only behind Tunnel, loopback
Caddy, app proxy and Kong, so Kong/Auth must have no public bypass). CAPTCHA needs real provider
keys before launch.

## Bearer-token routes

The session lives in `localStorage`, so a route that needs an account takes
`Authorization: Bearer <access token>`, not a cookie. `lib/account-bearer-auth.ts` holds the shared
check:

- `readBearerToken` reads the header.
- `verifyAccountBearerToken` asks GoTrue (`supabase.auth.getUser`) and sends the route's name as
  `X-Client-Info`. It gives up after 5 s, or when the caller disconnects.
- It answers with one of four outcomes:
  - `authenticated`, with the user id;
  - `unauthenticated`: GoTrue rejected the token;
  - `unconfigured`: no Supabase URL or publishable key;
  - `unavailable`: GoTrue did not answer, or answered with a server error.
- It builds no response, so each route words its own 401 and 503.
- It has no `server-only` or `@/` imports, because the backtester tests load it under plain Node.

Its users:

- `/api/backtester/runs`, through `lib/backtester-auth.ts`, which keeps the backtester's messages
  and headers;
- mobile telemetry in `/api/telemetry`, also through `verifyBacktesterToken`;
- `/api/financials` (`lib/financials-service.ts`). It answers 401 for a missing or rejected token
  and 503 when auth is unconfigured or down. Financials are for signed-in accounts only
  ([financials.md](financials.md#app-route)).

`/api/user-tracking` keeps its own header parsing.

## Owner admin panel (`/admin`)

Separate from Supabase accounts: `/admin/login` sets a signed HTTP-only cookie scoped to `/admin`.

- Login limit (`lib/admin-login-rate-limit.ts`): 5 failures per 10 min, then a 15 min lockout,
  keyed on a hash of the proxy IP header, never the username. `REDIS_URL` shares state and a Redis
  failure denies login; without it Kubernetes (`KUBERNETES_SERVICE_HOST`) denies login and any
  other runtime uses a bounded in-process limiter. The VM deploy sets it to its own Redis
  (`infra/redis`), so production login state is shared across slots.
- `PROCHARTS_ADMIN_USERNAME` / `PROCHARTS_ADMIN_PASSWORD` bootstrap until `/admin/settings` writes a
  scrypt hash to `PROCHARTS_ADMIN_CREDENTIALS_FILE` (default `~/.procharts/admin-credentials.json`).
  `PROCHARTS_ADMIN_CREDENTIALS_READ_ONLY=1` (Kubernetes pods) ignores the file: env password only.
- Pages, handlers and every admin server action (`app/admin/database/sql/actions.ts`) verify the
  session in Node, because the password source is mutable and server actions skip the page gate.
- `/admin/users` and `/admin/database` need `SUPABASE_SERVICE_ROLE_KEY` (never in `NEXT_PUBLIC_*`)
  and `SUPABASE_URL` or `NEXT_PUBLIC_SUPABASE_URL`, resolved by `lib/admin-supabase-config.ts` so a
  missing one shows the same configuration panel on both, not a stack trace; `/admin/users` warns
  when the telemetry table's migration is missing. In production `scripts/deploy-vm.sh` swaps a
  non-empty `SUPABASE_URL` for `http://kong:8000` (`PROCHARTS_SUPABASE_CONTAINER_URL` overrides that
  default), since host loopback is unreachable from the container; `/etc/procharts/app.env` is not
  rewritten and still shows the ignored host-local value. Browser auth keeps the public URL.
- The studio reads `postgres-meta` at `${SUPABASE_URL}/pg/*` (Kong `admin` ACL) only through
  `lib/admin-pg-meta.ts`: no new dependency, Postgres port or Studio container. Foreign keys come
  from `pg_constraint`, since `table.relationships` lists both directions and cross-multiplies
  composite keys. Large tables show planner estimates, which read zero on a never-analyzed database.
- `lib/admin-studio-sql.ts` (pure, tested) checks table-browser identifiers against introspection.
  The console runs one read-only statement (checked on masked text) and refuses session changes,
  `into` and host-reading functions; it caps rows at 500 except `explain` and `show`. Hash and token
  columns are masked.

## Access tiers (free tier vs account)

Signed-out visitors get:

- Free: `/`, symbol search (all venues), chart type, drawings (persisted), pan/zoom, fullscreen,
  reset view, read-only Volume study.
- Timeframe: `1d` only; other timeframes are locked rows.
- Locked: the Indicators dropdown and every non-Volume study.
- Auth prompt: widget bar (watchlist, alerts, object tree), rail extras, templates, layouts,
  alerts, replay, settings, snapshot, save, trade, publish, quick search.
- Blurred behind a wall: `/scanner`, `/backtester` (`features/auth/components/AuthGate.tsx`: the
  real page under `blur(6px)`, `inert` and `aria-hidden`, with its own `AuthDialog`).

Chart gates open one `AuthDialog` via `openAuthPanel` (`chart-workspace.tsx`): register panels and
quick actions for `requireAuthenticatedAction` in `ACCOUNT_ONLY_HEADER_PANELS` /
`AUTH_ACTION_LABELS`; `requireWatchlistAuth` gates watchlist mutations. Locked menu items stay
clickable because the click opens it (`design/DESIGN.md § Menus`). Indicator mutation and layout
persistence re-check the live session, so stale callbacks cannot overwrite account state after
sign-out. Sign-out leaves drawings alone.

### The `authResolved` rule

`getSession()` is async, so every page looks signed out for the first tick.

- Presentation (locks, Log in / Sign up) keys off `isAuthenticated`; a brief locked flash is fine.
- Normalization (panes to `1d`, Volume-only indicators, widget bar closed) keys off
  `authResolved && !isAuthenticated`, or it would clobber a signed-in restore, and never persists,
  so the account layout survives sign-out. `AuthGate` shows a loading frame until it resolves.
- First paint does not wait: `projectSavedChartLayoutForGuest` changes only `indicators` and
  `timeframe`, so `readStoredChartPresentation` can apply the stored presentation in a mount-time
  layout effect (after hydration, before paint), or the BTCUSDT light-theme default flashes.
  `?symbol=` outranks storage.

## Saved chart layouts

- `features/chart/lib/use-chart-layout-persistence.ts` runs one `ChartLayoutController`
  (`features/chart/services/chart-layout-controller.ts`) per user id once `authResolved`: hydration,
  upload acks, active selection, failure status and a serialized mutation queue. An account change
  disposes it; owner checks reject stale callbacks.
- `lib/chart-layout-storage.ts` keys `{ layouts, activeId }` as
  `procharting.chartLayouts:user:<encoded id>` or `:guest`, a template `/scanner` relies on; account
  caches never read another. Legacy `procharting.chartLayouts` / `procharting.activeChartLayoutId`
  serve guest restore, the first-paint fallback and **Import browser layouts** (fresh ids; a failed
  import keeps the library). Max 12.
- `procharting.chartPresentation:v1` holds only first-paint fields and never feeds hydration, merge,
  upload or import; `readStoredChartPresentation` reads it before the legacy cache. A snapshot that
  fails restore gets a temporary default; its bytes are kept.
- Types: `features/chart/types/saved-chart-layouts.ts`. An indicator without `paneIndex` is global.

### Account sync (`public.chart_layouts`)

- Automatic whenever a session exists (`Autosave` is a separate local switch): browser client under
  owner RLS, no API route, like the scanner-preset sync (migration 004); `lib/chartLayoutSync.ts`.
- Migration 012 adds `client_id` (the browser id; the PK is a uuid and `DEFAULT_ACCOUNT_LAYOUT_ID`
  must not be rewritten) and `deleted_at`. The `(user_id, client_id)` unique index must not be
  partial: PostgREST sends no `WHERE` with `ON CONFLICT`, so a partial index fails with `42P10`.
- The first read must succeed before uploads or autosave adopt a seed. Last-write-wins on the
  layout's `updatedAt`, never the row's `updated_at`, which a trigger resets on every update.
- Deletes write tombstones (a hard delete is resurrected by another machine's push) that lose only
  to a later edit, so a machine that re-seeded the default keeps it. Deletes are pessimistic and
  share the queue with saves, so an earlier upsert cannot revive the row; a failed one leaves the
  row for Remove to retry. Deleting the active layout restores its successor before autosave runs.
- `is_autosave` marks the open layout for other machines (one per user via a partial unique index,
  so the old marker is cleared first). On hydrate it wins unless the user already picked a layout,
  and only for a different layout or a strictly newer copy. A first-run seeded default stays out of
  the merge: its `updatedAt = now` would outrank the rest. When the account has no layouts, that
  default stays on the chart and is not restored again.
- The restore after the account read passes `accountRead`, so the chart keeps the selected drawing
  tool, and a drawing, drag or content dialog in progress if the symbol is the same and the pane it
  is on is still there. It clears the undo history: a snapshot holds the symbols, indicators and
  theme the layout has just replaced.
- Restoring keeps the saved indicator ids (`features/chart/lib/indicator-drawing-scope.ts`), because
  drawings on an indicator pane name their indicator by id. They also carry `indicatorScope`, the
  account and layout they belong to; a copied layout stores its original's scope and shares them,
  one made with **Create new layout** gets its own. Removing an indicator deletes them only when no
  other layout would open with that pane (`doesLayoutOwnDrawing`), and only once `ready` says the
  account's layouts are known. If the page closes before that, they stay stored but hidden.
- Failures show **Retry sync**; going online also retries. `CHART_LAYOUT_SCHEMA_VERSION` is a
  diagnostic marker, not a gate: readers tolerate every optional field. Pane-stack fields are in
  [chart-controls.md](chart-controls.md#pane-stack-controls).

## Tests and open items

- Unit (`tests/*.test.mts`): `auth-middleware`, `password-security`, `supabase-public-config`,
  `admin-*`, `chart-layout-{controller,sync,storage,presentation}`. E2E (`tests/e2e`):
  `signed-out-auth`, `email-auth`, `account-menu`, `admin-users`, `chart-layout-account-sync`.
- todo.md, Security and auth: product-wide CSP and `/auth/*` nonces; CAPTCHA in `AuthDialog` before
  launch (`infra/supabase/README.md`); backtester run ownership. Tests, lint and CI coverage: known
  `signed-out-auth.spec.ts` failures. Scanner correctness: seeding `/scanner` from `chart_layouts`.
