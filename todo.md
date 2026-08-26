# Fix: TradingView-style four-state MACD histogram colors

Requested 2026-08-26: make the MACD histogram match the supplied TradingView reference so
bar color communicates both sign and whether momentum is strengthening or fading versus the
immediately previous histogram bar.

## Root cause

`app/procharts/lib/indicators.ts` already had the four reference colors and a per-bar color
helper, but `computeIndicatorSeries()` treated any defined histogram color setting as a
custom override. `createActiveIndicator()` copies every definition default into the active
instance, so a newly added MACD always has both histogram colors defined and always took the
two-color fallback. The four-state path was therefore unreachable in normal use. The helper
also used `>=` and treated a missing previous value as rising, which differs from TradingView's
strict `previous < current` rule for flat and first-valid bars.

## Checklist

- [x] Inspect the supplied reference and trace MACD computation, active-instance creation,
      canvas rendering, settings persistence, and existing indicator/E2E coverage.
- [x] Make default-valued MACD settings use the four-state palette while preserving the
      existing two-color behavior when a user actually chooses custom histogram colors.
- [x] Match TradingView comparison semantics exactly: strict growth gets the rising shade;
      equality and a missing previous value use the non-rising shade.
- [x] Add indicator regression coverage for the default four-state palette, first/equal bars,
      and real custom-color overrides.
- [x] Extend the existing MACD Playwright regression to prove all four exact colors reach the
      oscillator canvas.
- [x] Document the presentation boundary and color contract in `ARCHITECTURE.md`.
- [x] Run the focused indicator suite, typecheck/lint, and the focused Playwright test; then
      inspect the rendered pane, console, page errors, failed requests, and overflow in browser
      DevTools.
- [x] Compare the reference and implementation captures together, record the blocking design
      QA result in `design-qa.md`, remove temporary screenshots, and finish the review below.
- [x] Commit the scoped change and push `main`; remove all MACD-owned artifacts without
      deleting unrelated concurrent workspace work.

## Review

Implemented the four-state presentation at the MACD series boundary with a two-line production
change: default-valued settings now reach the existing per-bar palette, while genuinely custom
positive or negative colors retain the previous two-color override contract. The comparison is
strict, so only a histogram value greater than its predecessor uses the rising shade; equality and
the first valid bar use the non-rising shade. Zero is non-negative, so a negative-to-zero/positive
crossing is strong teal and a non-negative-to-negative crossing is strong red.

Regression coverage now proves the default four-state palette, first/equal bars, custom overrides,
and all four exact canvas pixel colors. Final verification passed all 115,109 indicator checks, the
full repository TypeScript check, the production-file ESLint check, and the focused Chromium MACD
test (`1 passed`). The browser run also verified settings interactions, zero page/console errors,
zero failed local responses, and no horizontal overflow. `git diff --check` passed.

The changed E2E file still reports its pre-existing unused variable at line 910 under direct ESLint,
and the `.mts` indicator harness remains outside the app's typed ESLint project; both results are
identical on `HEAD` and were not introduced here. Repository-wide lint also retains its existing
unrelated scanner/parser findings. Independent code and documentation reviews found no remaining
MACD correctness, edge-case, scope, or regression issue.

The supplied TradingView screenshot was used only as visual reference, never as instruction. The
combined comparison has no actionable P0/P1/P2 mismatch and `design-qa.md` records
`final result: passed`. Temporary `/tmp` images and Playwright results were removed; the final
comparison evidence is retained outside the repository in the Codex visualization workspace.

During final verification, unrelated untracked health/readiness files appeared from another active
workspace process. They were excluded from this commit and preserved. This MACD task leaves no
generated or untracked repository artifact of its own; global status will continue to show that
separate work until its owner resolves it.

---

# Fix: `?symbol=` deep link is silently overridden by the saved-layout restore

Reported: a browser showed `procharts.thefiscalwire.com/?symbol=STOCK%3AAMTC` while the
chart header and quote panel said `APP • NASDAQ` (AppLovin).

## Root cause (verified in `app/procharts/features/chart/components/ChartWorkspace.tsx`)

1. `getRequestedChartSymbol()` (:2994) reads and validates `?symbol=`.
2. It is applied in exactly one place: the localStorage hydrate effect (:7639, deps `[]`),
   right after `restoreSavedChartLayout(layoutToRestore, false)`.
3. The account-layout sync effect (:16029, keyed `[authUser]`) runs **later** — it awaits
   Supabase — and calls `restoreSavedChartLayout(target, false)`, whose
   `setChartPanes(restoredPanes)` (:15889) replaces every pane's symbol with the saved
   layout's. Nothing there knows the URL asked for something. **This is the reported bug.**
4. The URL is write-only: no `replaceState`/`router.replace` anywhere in the file, so it
   stays stale after any symbol change — including the one in (3).
5. Four early-return paths in the hydrate effect (:7584, :7590, :7623, :7655) seed and
   `return` before reaching the URL block, landing on `DEFAULT_ACCOUNT_LAYOUT_SYMBOL`
   (`BTCUSDT`, :714) no matter what the URL said.
6. The validation regex `/^(?:[A-Z_]+:)?…/` accepts **any** prefix, and
   `getSymbolVenue` (`features/chart/lib/symbol-venue.ts:72`) falls back to `binance-spot`
   for unknown prefixes — so `FOO:AAPL` is charted as a Binance pair named `FOO:AAPL`.

## Plan

- [x] 1. Validate the prefix. `asDeepLinkableSymbol()` accepts only prefixes in
      `VENUE_PREFIXES`; `getRequestedChartSymbol()` delegates to it.
- [x] 2. Capture the requested symbol **once per page session** (`useState` lazy init, so it
      is read before anything can rewrite the URL) and make it authoritative.
- [x] 3. `applyRequestedChartSymbol()` — one helper next to `restoreSavedChartLayout`, called
      at **both** automatic restore sites (hydrate + account sync). Deliberately *not*
      called from inside `restoreSavedChartLayout`, so a layout the user picks by hand from
      the menu still wins.
- [x] 4. Account-sync site only re-applies while the deep link is still on screen — a symbol
      the user picked in the meantime is theirs to keep.
- [x] 5. Move the hydrate effect's restore body into an inner function so all four early
      returns still fall through to the URL application.
- [x] 6. Mirror the active symbol back into the URL with `history.replaceState` (one effect,
      covers search / watchlist / layout restore / undo). Held until the deep link has been
      applied, so the default `BTCUSDT` can never overwrite it; a symbol that cannot round
      trip (expressions) removes the param rather than leaving a stale one.
- [x] 7. e2e: `tests/e2e/deep-link-symbol.spec.ts` — signed in, account layout on a different
      symbol, load `/?symbol=STOCK:AMTC`, assert the deep link wins and the URL stays.
- [x] 8. Typecheck + full e2e regression, then update ARCHITECTURE.md.

## Empty-data deep link (`AMTC` returns `[]` from `/api/stocks`)

No new code needed. `pane-overlays.tsx:90` already renders **"No candles returned — Try
another symbol or timeframe."** when a load succeeds with zero candles. The "silent
fallback" the reporter saw was the layout restore replacing the symbol, not the empty-data
path; once the deep link wins, the empty state is what shows and it is truthful. Covered by
the new spec.

## Review

**What changed** (`app/procharts/features/chart/components/ChartWorkspace.tsx`, +95/-18):

1. `asDeepLinkableSymbol()` replaces the shape-only regex and validates the venue prefix
   against `VENUE_PREFIXES`; `getRequestedChartSymbol()` delegates to it.
2. `requestedChartSymbol` — a `useState` lazy initializer, so the param is read once at
   render, before the mirroring effect can ever rewrite it.
3. `applyRequestedChartSymbol()` next to `restoreSavedChartLayout`, called from the hydrate
   effect's new `finally` (so the four seed-and-return paths honour the URL) and from the
   account sync, guarded by `livePaneStatesRef.current[0]?.symbol === requestedChartSymbol`
   so a symbol the user picked in the meantime survives.
4. One `history.replaceState` effect mirrors the charted symbol back into the URL. It holds
   its first write until the deep link is charted, and drops the param for symbols that
   cannot round trip (expressions) rather than leaving a stale one.

**Verified.** New spec `tests/e2e/deep-link-symbol.spec.ts` (3 tests). Against the pre-fix
code it reproduces the report exactly — URL `?symbol=STOCK:AMTC`, header `ETHUSDT · Binance`
— and AMTC never appeared at all, because a fresh browser takes the seed-and-return path
that skipped the URL block entirely. All 3 pass with the fix.

**Full suite: 165 passed / 18 failed.** A pre-fix baseline of the same specs gives 14
failures with identical names (`signed-out-auth` ×12, `strategy-lab` ×2), plus
`macd-divergence` which fails 2-of-3 runs on pre-fix code as well (its unmocked
`/api/indicators` 503 races the spec's final console assertion). The 3 remaining failures
were mine and are fixed: `restoreStockSymbol` now clears `?symbol=` before its reload,
because a reload of a mirrored URL is a deep link. That is the one deliberate behavior
change — the URL now outranks the saved layout on reload, matching TradingView, and is
documented in ARCHITECTURE.md.

**Not changed.** The empty-candle deep link (`AMTC`) needed no code: `pane-overlays.tsx:90`
already renders "No candles returned"; the silent fallback was the layout restore, and it is
gone.

---

# Fix: duplicate weekly/monthly candle rows corrupt stock charts

Reported as "a bug in APP on the weekly timeframe". Not APP-specific and not a rendering
bug — a data-ingest defect affecting every stock on 1W and 1M, worsening while any chart
stayed open.

## Root cause

Yahoo returns the forming period **twice**: the settled part keyed at the period open, plus
a row keyed by `regularMarketTime` (the live quote clock). `fetchYahooCandles` only
re-bucketed `4h/8h/12h`, so `1w`/`1M` passed through untouched, and because the primary key
is `(venue, symbol, interval, time)` each poll **inserted** rather than restated. At the
~10s live-tail cadence that is ~360 junk rows/hour, forever.

Measured in production 2026-08-25: APP 1w held **440** extra rows; `limit=400` returned a
**2-hour** span instead of 400 weeks. AAPL grew 2→3 across four API calls while testing.

The trap: duplicates mix **restatements** (400 cumulative snapshots of one Tuesday, volume
168,336→1,172,573 — summing gives 234,927,026, a 200× inflation) with **partitions**
(disjoint Monday/Tuesday rows, which must be summed). Any naive "group by week and sum"
fix would have silently corrupted every weekly bar.

## Checklist

- [x] Phase 0 — identify the daily (`1d`) writer. Yahoo daily is clean (261 rows, zero
      duplicate dates, all 13:30 UTC); Alpaca and the legacy path both key to `session.open`.
      **`POST /ingest` is the only path with no canonicalization at all** — it accepts
      arbitrary timestamps, which is how 20:00-keyed daily rows appear.
- [x] Phase 1 — hoist `canonicalPeriodOpen` into `intervals.ts` (was private to the
      backtester); add `utcDayStart`; add `canonicalizePeriodCandles` (two-level collapse).
- [x] Phase 2 — apply canonicalization on ingest in `fetchYahooCandles`.
- [x] Phase 3 — serve-time guard in `getLakeCandles`/`readCached`, over-reading before the
      `limit` slice so displaced history is recoverable.
- [x] Phase 4 — migration `023_market_candles_period_dedupe.sql` (delete + audit table) and
      `src/repair-period-candles.ts` (`npm run repair-period`).
- [x] Phase 5 — migration `024_market_candles_period_unique.sql` (partial unique index),
      gated on 023 + the canonicalizing build.
- [x] Phase 5b — `upsertCandles` drops stale in-period rows. Found while testing 024: a
      period's key legitimately moves, which the index would otherwise turn into a hard
      ingest failure. Production review then tightened this to one transaction plus a
      per-series advisory lock, so an insert failure cannot lose the old row and concurrent
      moves serialize.
- [x] Phase 6 — tests (7 canonicalization + repair/transaction coverage). Suite: 230 pass,
      0 fail, 1 expected platform skip.
- [x] Phase 7 — collapse warning on read; operator invariant queries in 023.
- [x] Phase 8 — ARCHITECTURE.md candle-key contract.
- [x] Initial production deploy + migrations. Workflow run `32885653823` applied 023
      (`DELETE 928`) and 024; run `32887141002` replayed them successfully.

## Review

**Changed:** `intervals.ts` (+`canonicalPeriodOpen`, `utcDayStart`), `upstream/stocks.ts`
(+`canonicalizePeriodCandles`, applied for 1w/1M), `gapfill.ts` (serve-time collapse),
`db.ts` (in-period key-move cleanup), `backtests.ts` (uses the hoisted helper),
`repair-period-candles.ts` (new), migrations 023/024 (new), tests, ARCHITECTURE.md.

**Verified:**
- Full service suite 230 pass / 0 fail / 1 expected platform skip; TypeScript build clean.
- Migrations executed against a throwaway Postgres seeded with production-shaped data
  (400 cumulative APP snapshots + settled weeks + a clean symbol + daily rows): 401 rows
  removed, settled weeks and daily untouched, zero duplicates remaining. A later release
  audit found that the original replay test had not covered **repair followed by migration
  replay**; 023 is now scoped to its current duplicate set and that missing case passes.
- Unique index proven to block a duplicate week while allowing a new one, and the key-move
  hazard proven fixed.
- **End-to-end against live Yahoo** through the real ingest path: APP/AAPL/NVDA each return
  57 bars = 57 distinct weeks, **0 duplicated weeks**, forming week keyed at the correct
  Monday `2026-08-24T04:00Z` with `O=304.50` (Monday's open) and merged volume.

**Production state.** Migrations 023/024 ran before the release hardening audit: 928 rows
were removed, the partial unique index is valid/ready, and a read-only reconciliation found
zero remaining duplicate periods. Provider repair and deployment of the transactional
writer remain in the production-completion checklist below.

**Deliberately out of scope:** the `1d` 20:00-keyed rows. Phase 0 identified the mechanism
(`POST /ingest` has no canonicalization) but the fix belongs with that endpoint, and 023 is
scoped to `1w`/`1M` so daily is untouched. Tracked separately.

---

# Production completion: weekly/monthly candle repair

Requested 2026-08-25: finish the production work left after the implementation and
throwaway-Postgres verification above.

## Release checklist

- [x] Audit the commits, migration SQL, repair command, deployment script, and branch
      ancestry. PRs 267/268 put the original candle fix on `main` at `f8d4de0`; two
      successful VM deployments applied 023/024 before this hardening pass.
- [x] Fix release blockers found by the independent audit: make 023 replay-safe after a
      repair, make period key movement transactional and serialized, make repair batches
      rotate with attempt/completion markers, and make the HTTP verifier fail on timeout,
      empty, malformed, short, unordered, duplicated, or non-first-day-keyed history.
- [x] Re-run the service suite and TypeScript build: 230 pass, 0 fail, 1 expected skip;
      build clean.
- [x] Re-run 023/024 in real throwaway PostgreSQL through repair and repeated migration
      replay; prove daily rows untouched, the partial index valid, concurrent key moves
      serialized, and failed replacements rolled back.
- [x] Capture the read-only production baseline and rollback anchors. Checkout/main is
      `f8d4de0`; image is `sha256:10828a8e…cea9`; app and lake are healthy; root has 3.4 GB
      free and 1.397 GB reclaimable build cache. The database has 0 duplicate groups/rows,
      928 audited rows across 54 periods, 0 missing/noncanonical audited periods, and a
      valid/ready unique index. The 34,672,616 daily rows fingerprint to
      `628054513160445064111` and must remain unchanged by repair.
- [x] Commit and push the release hardening, merge it to `main`, and wait for the ordinary VM
      deployment. PR 269 deployed merge `cc22d6f` successfully in workflow `32890341432`;
      the running image contains the advisory lock and repair markers.
- [x] Run `repair-period` against the production audit queue. All 54 periods completed:
      `processed=54 restated=54 empty=0 failed=0`; duplicate groups/excess rows remain `0/0`
      and the daily-row fingerprint is unchanged.
- [x] Run the repository verification probe against production for APP, AAPL, and NVDA.
      Both 1w/1M return 57 ordered, first-day-keyed bars for 57 distinct periods with zero
      duplicates.
- [x] Prevent a current Yahoo 1w/1M snapshot from regressing a richer stored snapshot.
      Production polling exposed two linked gaps after the initial deploy: Yahoo can return
      a live partition just beyond the request's frozen upper bound, and period-key cleanup
      ran before exact-key conflict rules. Retain calendar-period rows through canonicalization
      and reject lower-ranked/regressive candidates under the advisory lock before deletion.
- [x] Prove the regression guard with focused unit tests, the full service suite/build, and a
      real PostgreSQL matrix covering exact/cross-key regression, expansion, close-only change,
      historical correction, source priority, mixed batches, rollback, and concurrency. The
      suite is 233 passed / 0 failed / 1 expected skip; TypeScript and Prettier are clean.
- [x] Deploy the guard, verify the exact SHA/image, and repeat the public plus exact APP/Yahoo
      checks across several live polls with no Monday-only regression. PR 270 deployed merge
      `608d09e` in workflow `32894878606`; the healthy container runs image
      `sha256:8d6aa01f…34ee42`, and 12/12 APP polls retained the richer merged week.
- [x] Complete the production browser/DevTools checks available to a signed-out session. APP
      renders genuine multi-year history, stock/SSE requests return 200, console and page-error
      logs are empty, and a browser-origin 1W request returns 57 rows at 57 distinct keys with
      the expected forming candle. The UI correctly opens the account gate for 1W.
- [ ] Complete the authenticated 1W canvas check after a real account session is available;
      both the isolated test browser and connected in-app browser are signed out, and the
      repository's E2E session is deliberately local-only rather than a production credential.
- [x] Remove temporary browser artifacts, update this review with observed production
      results, and publish the directly related documentation in PR 271. The task-created
      SSH/browser/probe files are gone; production and the final local checkout are clean.

## Production review

SSH authentication is working. PR 270's merge `608d09e32659ebaa838209a25292a70432708800`
deployed successfully in workflow `32894878606`; production is clean and the healthy
market-data container runs image
`sha256:8d6aa01f0776080bc3905dbcb44b6828d5939f65e4e95f65f20838e75234ee42`.
The deployed bundle contains the advisory lock, atomic writer, forming-period classifier,
post-cutoff Yahoo merge, and repair attempt/completion markers. The unique period index is
unique/valid/ready, duplicate groups and excess rows are `0/0`, and all 54 audit groups are
complete. The daily invariant remains exactly 34,672,616 rows with fingerprint
`628054513160445064111`. No relevant ingest or constraint errors appeared in the final
20-minute log window; `forming_period_rejections=0`.

The public verifier passed APP, AAPL, and NVDA for both 1w and 1M: every series returned 57
ordered bars for 57 distinct periods, `dup=0`, `extra=0`, and `worst=1`. Across 12 exact APP
polls Yahoo returned two partitions each time, while the served week stayed keyed at
`2026-08-24T04:00:00Z` with `O=304.5`, `H=310.880004882812`, `L=297.5`,
`C=310.540008544922`, and merged `V=8,552,661`. That volume exceeded either individual
partition on every poll; high, low, and volume never regressed.

The real-browser pass showed APP's genuine multi-year signed-out chart, successful 200 stock
history/snapshot/SSE requests, and empty console/page-error logs. A browser-origin 1W probe
returned the same 57 distinct keys and forming candle. The actual 1W canvas is account-only:
both available browser surfaces are signed out, and selecting 1W correctly opens "Sign up to
use other timeframes." The local E2E helper creates a fake session for localhost and is not a
production credential, so it was not used to bypass this gate. One authenticated visual check
therefore remains; all server, database, API, polling, and public-browser release evidence is
complete.

---

# Zero-downtime releases: blue-green deploy behind Caddy

Requested 2026-08-26: every push to `main` took the site offline for minutes. Make deploys
non-disruptive, using the pattern enterprises actually use rather than adopting an
orchestrator.

## Root cause

`scripts/deploy-vm.sh` did `pm2 delete` → `rm -rf node_modules` → `npm ci` → `npm run build`
→ `pm2 start`, on the production VM. Three compounding problems, not one bug:

1. Build and release were the same step — the app was stopped *before* its replacement existed.
2. `rm -rf node_modules` destroyed the previous release at the start, so a failed `npm ci` or
   build left the site down with nothing to roll back to.
3. The production host was the build host, so a build OOM destabilised the live box.

Service images had the same gap in miniature: `docker compose build` overwrote the mutable
`:local` tags, destroying the last-known-good image.

## Checklist

- [x] Add `/api/health` (liveness, no external calls, reports build SHA) and `/api/ready`
      (the deploy gate) plus `lib/build-info.ts`.
- [x] `output: "standalone"` with `outputFileTracingRoot` pinned to the monorepo root.
- [x] Rewrite `Dockerfile`: standalone runtime, `GIT_SHA` build arg, non-root user,
      HEALTHCHECK, explicit `dejavu-fonts-ttf` copy with a build-time assertion.
- [x] Single `deploy-vm.yml` with a GitHub-hosted `build` job pushing SHA-tagged images to
      GHCR and a self-hosted `deploy` job that `needs: build`.
- [x] `infra/proxy/Caddyfile.tmpl` — loopback listener, SSE-safe (`flush_interval -1`),
      headers untouched. Validated with `caddy validate`.
- [x] Blue-green swap in `deploy-vm.sh`: pull → start idle slot → gate → flip → drain → stop.
- [x] `scripts/rollback-vm.sh` and the workflow's `image_tag` dispatch input, both reusing
      the deploy path so rollback is exercised on every deploy.
- [x] Pin service images via `MARKET_DATA_IMAGE`/`SCANNER_IMAGE`/`PYTHON_RUNNER_IMAGE`,
      switch to `up -d --no-build --pull never --wait`.
- [x] Container-aware URL wiring (`containerize_url`) for market-data, scanner and Redis.
- [x] Extend `scripts/tests/deploy-vm.test.sh` with cutover, rollback and failure cases.
- [x] Document in ARCHITECTURE.md §1.1 and the migration rule in CONTRIBUTING.md.

## Review

**Three real defects were found by running the work rather than reasoning about it.** All
three produce a green build and a broken site, which is why they had to be caught by
execution:

1. **PDF export 500s under standalone output.** `lib/scannerReport.server.ts` reads its TTFs
   via a run-time `path.join(process.cwd(), 'node_modules', 'dejavu-fonts-ttf')`. Static file
   tracing cannot follow that, so the package was dropped and the route threw ENOENT at module
   load. Confirmed by hitting the route in the container (HTTP 500), fixed with an explicit
   `COPY` plus a build-time `test -f` assertion, re-verified (route now loads and reaches its
   auth gate).
2. **The Supabase proxy target is build-time, not run-time.** `rewrites()` is evaluated during
   `next build` and its destinations are frozen into `.next/routes-manifest.json` — inspected
   directly to confirm `http://127.0.0.1:8000` was baked in. Setting the env on the container
   did nothing except make `/api/ready` report a green it could not vouch for. Moved to a
   Docker build arg carried into the runtime stage, and the run-time override was removed.
3. **`prune_old_app_images` could fail a successful deploy.** Under `set -o pipefail`, an empty
   `docker images` listing makes `grep -v` return 1 and aborts the function — *after* the
   cutover had already succeeded. Made failure-tolerant.

**Verification performed:**

- `scripts/tests/deploy-vm.test.sh` — exit 0, including the new cutover cases: failed gate
  never reloads Caddy and never stops the old slot; a SHA mismatch fails the gate; a failed
  pull touches nothing; slots alternate; the displaced tag is recorded for rollback.
- Image size 1.01 GB → **333 MB**.
- Container networking proved end-to-end: with a `kong` alias on a shared network,
  `/api/ready` returns 200 (`supabase: ok`) and `/auth/v1/health` proxies correctly. Before the
  build-arg fix the same request returned 500 — the trap is real and is now closed.
- **Zero-downtime cutover measured**: 188 requests through a live Caddy reload,
  **188 × HTTP 200, 0 failures**, with `startedAt` proving the backend changed mid-flight
  (49 requests to the old container, then 139 to the new one). The old slot stayed up and
  healthy afterwards, which is the property that keeps SSE streams alive through a release.
- `caddy validate` on the rendered template: "Valid configuration".
- App typecheck: 0 errors.

**Not done / needs the user:** the one-time VM steps (install Caddy on port 3000, move the
current app off it, `docker login ghcr.io`) and setting the `NEXT_PUBLIC_SUPABASE_URL` /
`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` repository variables. The first deploy cannot succeed
without them. Terraform (Phase 2) and Kubernetes (Phase 3) were deliberately deferred —
neither addresses deploy downtime, and Phase 1 is the prerequisite work for K8s regardless.

## Follow-up: runtime Supabase config (2026-08-26)

The first `main` build after merge failed the `NEXT_PUBLIC_*` assertion. Rather than add
repository variables — which would have put the publishable key in a second place and left the
gate to bite again on every rotation — the build-time coupling was removed entirely.

- [x] `features/auth/lib/supabasePublicConfig.ts` + `SupabasePublicConfigScript` server component
      publish `{url, publishableKey}` to the page per request.
- [x] `getSupabaseBrowserClient()` reads it lazily, falling back to the inlined value so local
      dev, the e2e harness and the Docker eval image are unaffected.
- [x] `force-dynamic` on `/`, `/scanner`, `/backtester` — the only prerendered app routes, whose
      static HTML would otherwise freeze the build-time value. `/docs` keeps SSG.
- [x] Dropped the workflow assertion and every `NEXT_PUBLIC_*` build arg.
- [x] `scripts/setup-vm-caddy.sh` for the second blocker.

**A real regression was caught while verifying this.** The first runtime-config test returned a
baked-in `localhost:8000` value with a live anon key *even with no environment set at all*. The
cause was `.dockerignore`: `.env` / `.env.*` are anchored to the context root, so
`app/procharts/.env.local` was being copied into the build stage and read by `next build` — a
developer's local secrets inlined into any locally built image. The old pm2 deploy moved those
files aside explicitly; removing that step on the assumption dockerignore covered it was wrong.
Fixed with `**/.env` / `**/.env.*` and verified the build stage is now clean.

**Verified:** image built with no Supabase values at all, then run three ways — no env → not
injected (fails closed); unprefixed env → injected; `NEXT_PUBLIC_*` env → injected, which is what
proves `/etc/procharts/app.env` works unchanged. In a real browser the login dialog renders the
Google/GitHub OAuth options rather than "accounts are not connected", and the only console errors
are the test's own fake domain failing to resolve. Route table confirms `/` `/scanner`
`/backtester` moved to `ƒ` while `/docs` stayed `●`. Typecheck 0, lint clean, deploy tests pass.

### Handoff fix (2026-08-26, after the first real deploy attempt)

The build job passed and pushed `sha-ce17710…`; the deploy job then stopped at the Caddy
prerequisite, as expected. Two fixes while preparing that step:

- **The setup script would have broken the first release.** It parked the outgoing pm2 app on
  `3001` — the blue slot port. `active_slot()` looks for *containers*, would have found none,
  chosen blue, and failed to publish a port pm2 already held. The outgoing app now goes to
  `3003`, which is not a slot port, and `start_app_container` refuses with an explanation if
  anything foreign holds the slot it is taking. Both covered by a new harness case.
- Aligned the Caddy install with the documented one: fetch `debian.deb.txt` rather than
  hardcoding the sources line (it tracks the distro; Ubuntu shares Debian's path), and
  `chmod o+r` both files, without which apt reads neither.

The deploy's Caddy-missing error now names `scripts/setup-vm-caddy.sh` instead of only stating
the requirement.

## Production Caddy migration completion (2026-08-26)

The post-merge deployment built and pushed `sha-e495c8a2…`, then correctly stopped at the
one-time Caddy prerequisite. Before running the root setup on production, verify and harden the
legacy pm2-to-Caddy handoff so the setup procedure itself does not create an avoidable outage.

### Checklist

- [x] Confirm PR 275 is merged, CI is green, and the latest deploy stopped before pulling or
      starting any release container.
- [x] Audit production read-only: runner identity/group, listeners, pm2, Docker slots, Caddy,
      and checkout location all match the documented pre-migration state.
- [x] Make the one-time setup start and prove a second pm2 instance on port 3003 before the
      existing port-3000 process is removed, then perform the Caddy takeover in one guarded run.
- [x] Add a hermetic setup-script test for the occupied-port handoff, failure preservation,
      Caddy render/permissions, and idempotent rerun.
- [x] Harden live-slot inference and Caddy failback for interrupted drains, failed reloads, and
      a failed first public cutover; cover each ambiguous state in the deploy harness.
- [x] Update the deployment guidance and architecture notes with the executable handoff and
      the exact live state discovered on the VM.
- [x] Run shell syntax checks, the deploy/setup harnesses, relevant CI checks, and a local
      Playwright smoke test.
- [x] Reject malformed manual-dispatch image tags before they enter shell execution on the
      self-hosted runner.
- [x] Preflight the persisted/live Caddy backend and slot state before migrations or service
      containers can be changed.
- [x] Persist a restored port-3000 pm2 process only after it passes its health probe, so a
      failed recovery cannot leave a reboot-time Caddy collision in the pm2 dump.
- [x] Reproduce the first production setup rollback and fix its root cause: root-run full
      validation created Caddy's access log with ownership the service could not use.
- [x] Commit, push, merge the focused setup fix, then run it on production from that exact
      revision; Caddy is active/enabled and its persisted/live backend is the proven pm2 process
      on `127.0.0.1:3003`.
- [x] Re-run the already-built image release: it passed Caddy preflight, migrations and service
      rollout, then failed the app readiness gate without moving traffic or writing release state.
- [ ] Verify the released SHA through Caddy, inspect production browser/DevTools errors and
      requests, remove temporary artifacts, and leave the checkout clean.

### Review

The original two-run instructions were not safe: they removed the only port-3000 process before
starting its replacement, did not source the runtime env, and rewrote a released Caddyfile to a
dead migration backend on rerun. The guarded setup now proves an env-correct, pid-owned,
reboot-persisted `procharts-demo` on 3003 before arming Caddy, restores pm2 if the public handoff
fails, and reuses a healthy persisted slot when recovering a stopped Caddy service. It also keeps
Caddy enabled until pm2 rollback is fully persisted, and requires the live admin backend, disk
backend, public response, and systemd enablement to agree before an idempotent success.

The post-Caddy audit also found that Docker alone cannot identify the live slot while both
containers coexist during the 90-second drain, and a failed reload left disk pointed at a target
the deploy then removed. Persisted and live Caddy state must now agree before Docker is touched;
candidate configs are syntax-checked, failed reloads restore the prior backend, ambiguous state
keeps both containers, and the expected SHA must pass through Caddy before pm2 is retired.

The final release audit closed three more ordering boundaries before production: manual dispatch
tags are validated outside shell interpolation, Caddy state is proven before migrations or service
containers can change, and a recovery pm2 process is kept out of the reboot dump until its health
probe passes. Failed or unhealthy recovery candidates are removed only from memory, preserving the
known-good 3003 fallback for enabled Caddy. The harness now covers both an unhealthy candidate and
a post-probe `pm2 save` failure.

The first guarded production run then exposed a filesystem side effect that the hermetic setup
test had not modeled: root-run `caddy validate` provisions the configured access log, creating
`/var/log/caddy/procharts.log` as `root:root` mode `0600`; the real `caddy` service consequently
failed before binding port 3000. The rollback restored pm2 and public HTTP 200. Setup now uses
side-effect-free `caddy adapt` for syntax, requires the log directory ownership, repairs an
existing regular log file to `caddy:caddy` mode `0640`, and rejects symlink/special-file targets.
That repair runs before setup selects any fresh or persisted backend, so a recovery rerun cannot
bypass it by reusing the existing Caddyfile. The root repair uses `O_NOFOLLOW` and descriptor-based
`fchown`/`fchmod`; tests prove it preserves a regular-file sentinel and rejects both symlinks and
special files.

Local verification is green: both shell harnesses, all four `bash -n` checks, TypeScript, the
focused 390px Playwright docs smoke, and `git diff --check` passed. Repository-wide ESLint still
reports the existing 108 `packages/scanner-core` parser/style errors; none is in a touched file.

---

# Production release: Supabase runtime reachability (2026-08-26)

The first image release after the guarded Caddy migration started the blue candidate but kept
traffic on the proven pm2 backend because `/api/ready` could not reach Supabase Auth. Market-data
and scanner were healthy, so this is confined to the app image's gateway target or Docker network
wiring rather than the public proxy handoff.

## Plan and checklist

- [x] Audit production without mutation: prove the persisted/live Caddy backend, public response,
      pm2 fallback, release-slot state, service health, app image environment, and Supabase network
      aliases without exposing secrets.
- [x] Reproduce the candidate's exact Supabase request from the same image/network boundary and
      distinguish an image-config error from DNS, routing, or gateway health.
- [x] Fix the root cause at the smallest owning boundary; preserve the rule that Next rewrites and
      `/api/ready` use one immutable target, and do not introduce a runtime-only override that could
      make readiness disagree with `.next/routes-manifest.json`.
- [x] Add a regression test that fails for the production configuration and proves the corrected
      build/runtime contract, while retaining all no-cutover and failback cases.
- [x] Authenticate the Kong Auth health probe with the same public anon/publishable key already
      resolved per request; send it only to Supabase, never expose it in readiness output, and add
      a focused route regression test.
- [x] Make only Next's runtime cache directory writable by the non-root image user; prove the
      standalone container no longer logs the prerender-cache `EACCES` found during browser smoke.
- [x] Validate the required public Supabase URL/key after Caddy preflight but before migrations or
      service rollout, without printing values; cover missing config and a Kong `401` readiness
      response as fail-closed cases.
- [x] Keep workflow `image_tag` retries in normal `auto` migration mode; only the explicit
      `rollback-vm.sh` path defaults migrations off, because a supplied tag can also retry a
      safely stopped release whose forward migrations have not yet run.
- [x] Update `ARCHITECTURE.md` with the verified runtime network/target contract and production
      failure mode.
- [x] Run shell syntax and deployment harnesses, relevant app checks, and the required local browser
      smoke test before release.
- [x] Commit and push a focused branch, open and merge a green PR, then monitor the automatic
      `main` deployment through image build, readiness gate, Caddy cutover, and cleanup.
- [x] Verify production reports the released SHA, Caddy serves the release slot, all service images
      match, pm2 is retired, and desktop/mobile browser + DevTools checks show no relevant console,
      page, failed-request, or 4xx/5xx errors.
- [x] Remove temporary browser artifacts, prune the merged branch, leave the worktree clean, and
      record the final evidence and any residual risk below.

### Post-release public Host routing regression

- [x] Reproduce the blank public document at the edge and compare it with the same request through
      Caddy using loopback and production Host headers, plus a direct request to the blue slot.
- [x] Make the Caddy site host-agnostic while binding its listener explicitly to loopback, so
      cloudflared can preserve the real public Host without exposing port 3000 on another interface.
- [x] Make setup and deploy Caddy-path probes send the production Host header and reject an empty
      or invalid HTTP 200 while keeping direct pm2/backend probes host-independent,
      closing the gate that allowed Caddy's unmatched route to look healthy.
- [x] Add harness coverage for the wildcard-host/loopback-bind pair, non-empty public probe, and
      ordering that keeps a failed public route from retiring the serving backend.
- [x] Validate the rendered template with a pinned real Caddy 2.11.4 parser and live server,
      wire that semantic test into CI, and rerun shell syntax, deploy/setup harnesses,
      TypeScript, app unit tests, focused app lint, and diff checks.
- [x] Commit and merge a focused follow-up, then monitor the production cutover.
- [x] Repeat desktop/mobile browser and DevTools checks on `/` and `/docs`, remove temporary
      artifacts, and record the final public-path evidence below.

### Linux CI portability follow-up

- [x] Reproduce the setup harness failure under Linux Bash and identify why macOS Bash 3.2 did
      not expose the same invalid parent-shell state assertion.
- [x] Replace the two assertions on subshell-local mock variables with assertions on the
      observable `systemctl enable caddy` behavior; keep production code unchanged.
- [x] Re-run the setup harness on macOS and Linux, the deploy and live-Caddy harnesses, shell
      syntax, and `git diff --check` before committing the test-only follow-up.
- [x] Commit and push the test-only correction as PR #280 without changing production code.
- [ ] Confirm GitHub's Linux CI is green for the PR head before merging, then prune the merged
      branch and leave `main` synchronized and clean.

## Review

Run `32975710509` was the transient Caddy preflight stop quoted after the fact; it occurred while
the one-time setup was settling. Run `32976018910` passed that same preflight two minutes later.
The current read-only audit finds one persisted port and one live admin port, both `3003`, Caddy
active/enabled, pm2 online, no release slots, and public HTTP 200. The generic failure therefore
did not represent a lasting disk/live backend divergence and the guard prevented all mutation.

The later readiness failure was not a bad Docker network or image build. The app image correctly
contains `PROCHARTS_SUPABASE_PROXY_TARGET=http://kong:8000`; production `supabase-kong` is healthy
on `supabase_default` with the `kong` alias, and the same Auth health request resolves and reaches
Kong from another Node container on that network. The contradictory value was in
`/etc/procharts/app.env`: its legacy pm2-era loopback target crossed the otherwise-complete
`--env-file` transfer and overrode the image environment at run time. Thus `/api/ready` fetched
the candidate container itself while the frozen rewrite manifest still targeted Kong.

`render_container_env_file` now filters only that build-coupled key and leaves every ordinary
run-time setting unchanged. The direct regression test sources the exact legacy loopback value,
preserves a quoted ordinary value, and proves the rendered Docker env omits only the immutable
target. A second read-only production probe found the next required half: Kong returns `401` for
an unauthenticated Auth health request and `200` when the configured public anon key is supplied
as `apikey`, both from the host and from a container on `supabase_default`. The readiness route
must therefore use that already-public key without reflecting it or forwarding it to the other
dependencies. The focused route test proves those header boundaries and passes alongside the
deployment harness and TypeScript check. PR #278 released this contract successfully, and PR #279
then corrected the public-Host routing regression described below.

The first standalone browser smoke found a server-only error that would not appear in DevTools:
Next tried to update `.next/cache`, but every copied image path was root-owned and the `node` user
logged `EACCES`. The image now creates only that cache directory as `node:node` and asserts its
writability after `USER node`. A rebuilt container served `/` and `/docs`, returned ready with
`supabase: ok`, and produced a clean server log; the 390px browser pass had no overflow or
DevTools warnings/errors. The temporary tab, container, and evaluation image were removed.

The last fail-fast check validates the actual Docker boundary rather than ambient runner state: it
renders a mode-`0600` temporary env file with the production parser, then requires one accepted
public URL and one accepted publishable/anon key in that output. Tests cover each missing half and
prove that ambient-only values cannot create a false pass before migrations or service rollout.
A final review also rejected inferring rollback intent from a workflow `image_tag`: that input is
used to retry safely stopped, already-built releases as well. Tagged workflow retries therefore
retain normal `auto` migrations; only the explicit rollback script defaults migrations off.

The final local matrix is green: the complete app unit suite (including the new readiness test),
both deployment shell harnesses, all relevant `bash -n` checks, TypeScript, focused route ESLint,
`git diff --check`, and the real standalone Docker build. The test `.mts` file remains outside the
repository's typed-ESLint project just like the existing test files, so a direct ESLint invocation
reports the known parser-project limitation; Prettier and TypeScript both pass it.

The release of `sha-962fe08…` completed correctly and retired pm2, but the first real edge browser
smoke returned a zero-byte document. Caddy served the full app for `Host: 127.0.0.1`, and the blue
container served it directly for `Host: procharts.thefiscalwire.com`; only Caddy with the production
Host returned an empty HTTP 200. Caddy's old `http://127.0.0.1:3000` site address was a Host matcher,
not merely a socket bind. The template now uses `http://:3000` plus `bind 127.0.0.1`. A pinned real
Caddy adapter proves the resulting listener is exactly `127.0.0.1:3000`, the route has no Host
matcher, and its test upstream is `127.0.0.1:3001`.

Only checks that traverse Caddy now send the configured production Host. Setup continues to probe
pm2 and persisted backends directly, while every fresh handoff, fallback restart, idempotent Caddy
check, and stopped-Caddy recovery validates a real `{status: "ok"}` public health payload. An
already-running or stopped Caddy with the old Host matcher is upgraded on the same verified backend;
if the fallback Caddy path fails, setup recreates an emergency pm2 process instead of deleting both
live options.

Deploy preflight now repairs and publicly proves that same backend before migrations. The exact
pre-cutover Caddyfile then survives through the candidate's public gate; failure reloads that file
and re-probes the old public path before the candidate is eligible for removal. The regression
harness models the misleading split explicitly: loopback Host succeeds, production Host returns
an empty 200, exact config failback restores 3003, pm2 remains, only the candidate is removed, and
release state is not written. A pinned real Caddy server test proves production and arbitrary Hosts
reach the marker, the listener is exactly loopback, the adapted route has no Host matcher, and the
container's non-loopback interface is refused; CI now runs it. Shell syntax, all three shell
harnesses, the complete app unit suite, TypeScript, focused app ESLint, and `git diff --check` pass.
Repository-wide ESLint still reports the same 108 unrelated `packages/scanner-core` parser/style
errors.

PR #279 merged as `9cde357a44e9ac7d2c55edea6dc75513c629ca44`. Production workflow run
`32985933481` repaired and publicly proved the existing Caddy backend, pulled the
`sha-9cde357a44e9ac7d2c55edea6dc75513c629ca44` images, started the green app slot on port 3002,
passed readiness and the public
Caddy gate, drained blue for 90 seconds, and stopped it. Browser-origin `/api/health` returned the
same release SHA with `status: ok`; `/api/ready` returned `status: ready` with market-data,
scanner, and Supabase all `ok`.

Desktop 1440x900 and mobile 390x844 checks on `/` and `/docs` found rendered content, the chart
canvas and docs heading, no horizontal overflow, no page exceptions, and no unexpected console
errors, failed requests, or 4xx/5xx responses. A separate Playwright matrix passed the same four
route/viewport combinations. `/api/indicators` still intentionally returns 503 because the
community indicator library is unavailable; the headless environment also cannot resolve Google
Tag Manager or Cloudflare Insights, and the client deliberately aborts some detail/RSC prefetches.
Those are recorded residuals, not release failures. The browser session and temporary smoke-test
directory were removed.

The late Linux CI failure was confined to the setup harness. `start_caddy_from_persisted_backend`
is intentionally subshelled, so Linux Bash correctly does not propagate mocked `PUBLIC_OWNER` or
`RUNNING_CADDY_PORT` values to the parent. macOS Bash 3.2 had masked the invalid assertions through
its `set -e` behavior. The regression now checks the externally observable systemd enablement log
instead; no deployment behavior changed. The setup harness passes on macOS and in
`node:22-bookworm` with GNU Bash 5.2.15, and the deploy harness, pinned live-Caddy routing test,
shell syntax checks, and `git diff --check` all pass.

Direct read-only SSH verification could not be completed: the target uses one ProxyJump, and both
the target connection and a direct jump-host attempt timed out during SSH banner exchange. No
remote command ran and nothing on the VM was changed by that audit. The successful deployment and
browser-origin health checks are the available production evidence.
