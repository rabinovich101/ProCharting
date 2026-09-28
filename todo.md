# Deploy migration replays, second pass — 2026-09-26

The #516 deploy (run 36262602670) got past 013 in 0.2 s, then spent 17.8 minutes in 018's new
primary-key walk on a cold cache, and failed in 037 with `deadlock detected` against the running
data-quality service (the same error #613's first attempt hit on 2026-09-21). The #517 deploy
(run 36258415739), on the unfixed files, stalled in 013's scan for its full 30 minutes, as run
36252107689 had.

## Checklist

- [x] 018, 021 and 037 seed on a first install only (guard on their target table being empty); no replay reads `market_candles`.
- [x] Retry a migration phase that fails with `deadlock detected`, up to three attempts, in `scripts/deploy-vm.sh`.
- [x] Run 36265372922: the pre-market-data phase and the new market-data passed; editing `supabase.sh` changed the post-market-data fingerprint, 025's whole-lake sweep hit its 10-minute timeout and the release rolled back. `supabase.sh` restored byte for byte, the retry moved to the deployer.
- [x] Replay test: zero index scans too; first-install seeding checked; no second seeding.
- [x] Deploy test (`run_supabase_migrations`): a deadlock once runs the phase again and records it; a deadlock every time fails after three attempts; any other failure is not retried.
- [x] ARCHITECTURE.md replay section.
- [x] Commit, push, PR, CI green, merge; watch the deploy.

## Review

- 021: the scanner's `enqueueStaleSeries` already queues every series without a current snapshot,
  first install included, so the seed only matters before the scanner has written a snapshot.
- 037: an absent `market_series_revisions` row reads as revision 0, which is what the seed inserts.
- 018: after the first run the statement triggers keep one row per (venue, interval).
- Checks: each of the three `main` files alone fails the replay test (67 index scans); market-data
  447 tests (443 pass, 4 skipped), data-quality 96/96, `test:multi-asset-venues` 7/7, deploy-vm
  tests pass and fail with the retry count set to 1.
- Deploy run 36267725806 (main `b4b1f85`, PR #519) succeeded and released `sha-b4b1f85`.
  - Pre-market-data phase: 92 s with no deadlock retry.
  - Of that, 73 s was 006's `alter table public.market_candles enable row level security` waiting
    for its lock behind live candle readers. It is a lock wait, not a read.
  - 013, 018, 021, 023 and 026 each took under 2.5 s; 037 took 1.1 s and inserted 0 rows.
  - Post-market-data phase: "unchanged; already applied", so 025 was not replayed.
  - market-data, scanner and data-quality came up healthy. The app passed readiness on its third
    scanner probe (13 s and 14 s against a 12 s budget) and passed the cutover.

# Market breadth group 1b and the R1, R2, R3, MM families — 2026-09-26

`chartsgap.md` group 1b: store each breadth universe's daily session counts in a table the
market-data worker maintains, so a chart read is one indexed range scan. Then chart the Russell
1000, 2000, 3000 and all-US-stocks families (`R1`, `R2`, `R3`, `MM` x six periods). Design:
`services/market-data` owns the table and a `BreadthWorker`; the app still pushes each universe's
constituent list on every lake call, now as `POST /breadth?universe=<id>`.

Decisions (the sandbox cannot reach TradingView or production, so none of these used live counts):
- `R3` is the union of `SYML:TVC;RUI` and `SYML:TVC;RUT`. The Russell 3000 is the Russell 1000
  plus the Russell 2000 by construction, so the union does not depend on `SYML:TVC;RUA` being
  complete. A breadth screen fails when any of its symbolsets returns no rows or is truncated, so
  a broken `RUI` cannot turn `R3` into `R2`.
- Breadth screens are separate from the backtester's `screenUniverse`: the backtester keeps
  `russell3000` = `SYML:TVC;RUA` unchanged.
- `MM`: TradingView `america` scan, `type = stock`, `typespecs` has `common`, exchange NYSE,
  NASDAQ or AMEX, `is_primary = true` (one listing per company), `close > 2` at today's price.
  A member counts in a session only with at least 126 stored daily rows through that session.
- Exact sums (`close::numeric`) in the kernel: results no longer depend on how far back a read
  starts. Values can change by one constituent only at exact ties.
- Change marks come from migration 037's `record_market_series_revision()`, edited in place to
  record the earliest changed `stocks`/`1d` time (`market_series_revisions.changed_from`).
- Tail passes every 5 minutes over the last 45 days; older changes trigger one rebuild in the
  02:00-12:00 UTC window; every universe also rebuilds weekly. Full lake history is stored.
- The on-demand path stays as the fallback for unbuilt universes of 3,000 names or fewer, and for
  app pods that send no `universe`. `MM` answers 503 with `retry-after` until its first build.

## Checklist

- [x] Migrations: `changed_from` column and function body in 037; new 040 (universes, sessions, leases, marks index).
- [x] `services/market-data/src/breadth.ts`: exact kernel for the live and stored row sources, `BREADTH_UNIVERSES`, request parsing with a universe, `buildBreadthPayload`, stored read, membership recording.
- [x] `server.ts` universe branches and `GET /breadth/status`; `db.ts` health check for 040 and the 037 function.
- [x] `breadth-worker.ts`: lease, marks, tail passes, full builds, night window, pacing, backoff; `config.ts`, `index.ts`.
- [x] `verify-breadth.ts` and its npm script.
- [x] App: `R1`, `R2`, `R3`, `MM` catalog rows and names; breadth screens with symbolset lists and the `MM` filter; `?universe=` on the lake call; universe-only fallback when the screen fails.
- [x] Tests: unit, worker, server, db, real-Postgres equivalence/incremental/race/replay, app, e2e.
- [x] Adversarial review workflow over the diff; fix confirmed findings.
- [x] Full-stack check: worker builds a local universe, stored reads equal on-demand reads, Playwright and DevTools on `INDEX:R2TH`, `INDEX:R2FI` and `INDEX:MMFI`.
- [x] Docs: ARCHITECTURE.md, chartsgap.md, `services/market-data/README.md`, chart feature map, this review.
- [x] Deploy run 36252107689 (main `d676d42`, PR #515) was cancelled at 30 minutes in migration 013: make replays of 013, 018, 021, 023 and 026 skip whole-lake work; add a replay test.
- [x] Commit, push, PR, CI green, merge, clean.

## Review

What shipped: 24 more breadth symbols (`R1`, `R2`, `R3`, `MM` x six periods), 78 in all, and a
stored breadth table with its worker, so a chart read of a built universe is one indexed range
scan. PR #515 merged the first commit of this work before review. Its deploy was cancelled in
migrations, so production still runs the previous release, and this PR carries the review fixes
and the migration fix.

Changes:
- Lake: `breadth.ts` exact-sum kernel for live and range reads, universes allowlist, stored read,
  membership recording; `breadth-worker.ts` (lease, change marks, tail passes, full builds, night
  window, backoff); `verify-breadth.ts`; `server.ts` `POST /breadth?universe=` branches and
  `GET /breadth/status`; `db.ts` health checks; `config.ts`/`index.ts`/compose `BREADTH_*`.
- Migrations: 037 records `changed_from` (column added after its trigger DDL, the writers' lock
  order); new 040 tables (lease table locked first on replay).
- App: `R1`-`MM` catalog rows; `screenBreadthConstituents` (symbolset lists, `R3` = RUI + RUT,
  `MM` filter scan, fails on an empty set or a truncated scan), separate from the backtester's
  screen; `?universe=` on the lake call with a universe-only fallback.
- Deploy fix: replays of 013, 018, 021, 023 and 026 no longer read all of `market_candles`.
  013's replay had also been moving valid negative commodity and zero bond prints into quarantine
  (chartsgap follow-up 3 restores them). `infra/supabase/tests/market_candles_replay.test.sql`
  fails on the previous files with 5 sequential scans and passes now.
- CI: the market-data job runs a Postgres service for the two breadth database suites.

Review workflow (5 dimensions, one skeptic per finding): 8 confirmed and fixed, 3 refuted. The
high one was a lock-order deadlock between the 037 replay and live candle writers. The others:
capped weekly/monthly stored reads dropping the oldest bar when a key held by only some members
fell in the window, exact ties at periods 20-200, a pending list adopted before it settled, the
040 replay lock order, and `BREADTH_*` not reaching the VM container (two findings).

Verification:
- market-data 447 tests (443 pass, 4 skipped on other databases) with both breadth databases;
  data-quality 96/96 against the edited migrations; app `test:market-breadth`,
  `test:multi-asset-venues` and related suites; the replay SQL test on PostgreSQL 16.
- Full stack (local Postgres, Redis, lake with the worker, Next, Playwright with DevTools), 106
  assertions:
  - `INDEX:R2TH` equals a textbook SMA at 300 sessions on the live path, then from storage after the worker's build.
  - `INDEX:MMFI` answers 503 until built, and nothing builds while another owner holds the lease. After the build it equals the textbook with the 126-row minimum.
  - 81 stored-vs-live lake comparisons over 1D/1W/1M, three limits, three periods and three `endTime` pages.
  - A tail pass stores a completed session and the chart shows it.
  - Search finds the new families.
  - No console errors, exceptions or breadth-ticker leaks.

Not verified: the `RUI` symbolset, the `MM` filter fields and the member counts (TradingView and
production are unreachable from the sandbox; chartsgap follow-up 1), and the stall's cause. 013's
scan normally takes 10-12 s, and it waited 28 minutes; without production access it could not be
told apart from a lock wait or disk contention (the fix removes the scan either way).


# Market breadth group 1: ND, S1, DI, DT, DU, DC — 2026-09-26

`chartsgap.md` group 1 (session A): the Nasdaq 100, S&P 100 and the four Dow averages over the
same six periods, on the pipeline PR #511 shipped. Research (web search, two skeptics per family)
confirmed every family on TradingView; DTOF and DCOF were not found there and are kept for
consistency. Constituent symbolsets were not reachable from the sandbox.

## Checklist

- [x] Catalog: six universes x six periods with TradingView's labels and a full index name for search.
- [x] Symbolsets: `nasdaq100` reused; `sp100` `SYML:SP;OEX`, `djia` `SYML:DJ;DJI`, `djta` `SYML:DJ;DJT`, `djua` `SYML:DJ;DJU`, `djca` `SYML:DJ;DJA`; every breadth id must have one at compile time.
- [x] Search: breadth rows rank below real instruments in the same match tier; index-name tag.
- [x] Coverage: keep the 95% rule; tests for 15- and 30-name universes; document the small-universe behavior.
- [x] Unit, route, service and e2e tests for the new families.
- [x] Review workflow over the diff; fix confirmed findings.
- [x] Full-stack check with a 15-name Dow Utilities universe.
- [x] chartsgap.md, ARCHITECTURE.md, chart feature map, this review.
- [x] Commit and push PR #513, pass CI, merge, and clean the branch.

## Review

What shipped: 36 more breadth symbols (`ND`, `S1`, `DI`, `DT`, `DU`, `DC` x six periods), 54 in
all, on the #511 pipeline without service changes beyond a comment and tests.

Changes:
- `lib/market-breadth.ts`: six universes with TradingView's labels ("Dow Indu" etc.) and each
  index's full name. `lib/backtesterScreen.ts`: `nasdaq100` reused, `sp100`/`djia`/`djta`/`djua`/
  `djca` symbolsets; the map's type requires a list for every breadth universe.
- Search: breadth rows carry popularity -1 and the full index name as a tag. Name matching in
  `symbol-search-ranking.ts` folds `-` into a space, so "Nasdaq 100" finds Yahoo's "NASDAQ-100"
  before the ND rows (tickers keep the hyphen). `types/market.ts` documents negative popularity.
- `resolveWatchlistImportSymbols` (`watchlist-symbols.ts`): an uploaded list never resolves a bare
  ticker to a breadth row. `DCTH` is also Delcath Systems, the only collision among the 54, and a
  test pins that set against `services/market-data/symbols/us-stocks.txt`.
- Coverage rule unchanged; tests pin 15/20/30-name behavior. Docs: chartsgap.md (shipped table,
  verification state, DCTH row, production check SQL with a `fetched_at` filter), ARCHITECTURE.md,
  chart feature map.

Review workflow (4 dimensions, 2 skeptics per finding): 11 confirmed, 5 refuted. Fixed: DCTH
watchlist import (medium), "Nasdaq 100" never matching ^NDX, the vacuous `^NDX` e2e check (found
3 times), the feature-map wording, the stale `popularity` doc, the chartsgap historical-day
sentence and the stale-row count in the follow-up SQL. Kept and documented: Enter on `DCTH`
before the directory answers charts the breadth row (the same precedence local crypto matches
already have), and family-wide queries hitting the 50-row cap.

Verification:
- Unit: market-breadth 7/7, service breadth 9/9 (+ Postgres case when `BREADTH_TEST_DATABASE_URL`
  is set), symbol-search-ranking, watchlist-symbols 16/16, watchlist-persistence 11/11,
  symbol-search suites, multi-asset-venues, mcp-backtester, candle-loading; `tsc` clean.
- E2E: market-breadth 2/2 (NASDAQ and Nasdaq 100 ordering, dow jones -> DUFI charted, no leaked
  requests); the ordering assertion fails with `popularity: -1` removed. stock-symbols,
  watchlist-add-symbol, deep-link-symbol and pane-stale pass.
- Full stack (seeded PostgreSQL, real market-data service, Redis holding a 15-name `djua` list,
  `next dev`, Chromium over CDP): "dow jones" listed ^DJI first; DUFI charted with 15 of 15
  constituents; a Friday stored for 14 of 15 names was withheld and Thursday matched an
  independent SMA computation; after the 15th row landed and the page reloaded, Friday was served
  and matched. 0 console errors, 0 exceptions, no leaked requests. The first drive runs timed out
  on `page.reload()` waiting for `load`; with `waitUntil: 'commit'` the same drive passed and a
  plain reload of the same flow re-requested `/api/breadth`, so it was the harness, not the app.

Not verified: the S&P 100 and Dow symbolsets against TradingView (blocked from the sandbox).
Cleanup: scratch PostgreSQL/Redis, `.next-verification`, `.next-e2e`, `test-results`, screenshots
and temporary configs removed; `tsconfig.json` restored.


---

# Market breadth symbols S4FI, S5FI, S6FI — 2026-09-26

TradingView's `INDEX:S5FI` is the share of S&P 500 stocks above their 50-day average. The same
family covers S&P 400 (`S4`) and S&P 600 (`S6`) over 5/20/50/100/150/200 days (`FD`, `TW`, `FI`,
`OH`, `OF`, `TH`). Yahoo does not carry these series and TradingView serves them only over its
chart websocket, which the app does not use, so the series is computed from the daily candles the
market-data lake already stores.

## Checklist

- [x] Shared catalog `lib/market-breadth.ts`: 3 universes x 6 periods, `INDEX:` symbol parsing, names.
- [x] Constituents: add S&P 400 (`SYML:SP;MID`) and S&P 600 (`SYML:SP;SP600`) to the TradingView screen fetcher.
- [x] market-data `POST /breadth`: per-session percent above SMA from stored daily candles, coverage rule, weekly/monthly aggregation.
- [x] Unit tests and a real-Postgres test for the SQL.
- [x] App route `GET /api/breadth` with Redis cache, and the lake client call.
- [x] Chart: `breadth` venue, search catalog rows, no quote/stream/asset-detail requests, history paging.
- [x] `chartsgap.md`: the TradingView statistical symbols still missing, grouped for later sessions.
- [x] ARCHITECTURE.md, chart feature map, this review.
- [x] Playwright + DevTools verification, artifact cleanup.
- [x] Commit and push PR #511, pass CI, merge, and clean the branch.

## Review

What shipped: 18 chart symbols, `INDEX:S5FI` style, for the S&P 500, 400 and 600 over 5, 20, 50,
100, 150 and 200 days. They are listed under Indices in Symbol search and deep-link as
`/?symbol=INDEX:S5FI`.

Changes:
- `services/market-data/src/breadth.ts`, `POST /breadth`: reads each constituent's latest daily
  rows and counts, per session, the constituents with a full N - 1 close history and how many
  opened, traded, bottomed and closed above the mean of those closes (the same test as "above an
  SMA that includes the price"). The mean is a difference of float8 running sums; a sliding
  `avg()` frame took 25 s for 600 names at 200 days because float8 `avg` has no inverse
  transition. A session is served only if at least half the constituents count there and it
  covers 95% of the best of the previous 20 sessions. Weekly and monthly bars roll up the daily
  readings. Two reads in flight per process, identical reads shared.
- `app/api/breadth/route.ts`: constituents from the TradingView symbolset screen
  (`lib/backtesterScreen.ts`, now also `SYML:SP;MID` and `SYML:SP;SP600`), lake call through
  `fetchLakeBreadth` in `lib/market-data.ts`, Redis cache 60 s (latest) / 10 min (history page).
  Intraday timeframes answer 400; missing constituents or lake answer 503 with the reason.
- Chart: `lib/market-breadth.ts` catalog; venue `breadth` in `symbol-venue.ts` on the `INDEX:`
  prefix, checked before the Yahoo indices. `isDerivedVenue` groups it with ratio expressions for
  quote polling, asset details, the logo lookup and the opening-load merge. It pages history.
  Search rows, the fallback option, the snapshot-cache venue list, the watchlist details (index
  treatment) and a percent glyph were added.
- `chartsgap.md`: the TradingView statistics symbols still missing, grouped by build cost, with
  a suggested session split. ARCHITECTURE.md and the chart feature map were updated.

Verification:
- Service: `tests/breadth.test.mts` 9/9 including a real PostgreSQL case that matches a JS
  reference applying the textbook SMA definition; `/breadth` server case added. Full service
  suite 396 pass, 0 fail, 4 skipped (pre-existing env-gated); `tsc` and `npm run build` clean.
- App: `tests/market-breadth.test.mts` 6/6 (catalog, venue routing, 0-100 payload parsing, route
  with TradingView and the lake mocked). `tsc --noEmit` clean; ESLint shows only pre-existing
  warnings. Related suites pass: candle-loading 94, stock-route 34, symbol-search, asset-details,
  watchlist-symbols, mcp-backtester, mcp-candles, backtester-service, history-backfill,
  chart-history.
- E2E: `tests/e2e/market-breadth.spec.ts` 2/2 (search, URL, legend, loaded bars, no leaked
  quote/stream/detail requests, 1W request, intraday message). `stock-symbols`, `deep-link-symbol`,
  `watchlist-add-symbol`, `history-backfill-retry` and `pane-stale` pass except `pane-stale`
  "a ratio expression is never called stale", which fails identically without this change (it
  deep-links `AAPL/MSFT`, which the URL sanitizer drops). Filed as a follow-up.
- Full stack, no mocks between browser and database: local PostgreSQL seeded with 60 real S&P 500
  tickers x 736 sessions of synthetic daily candles (Yahoo is unreachable from the sandbox), the
  real market-data service, Redis holding the constituent list (TradingView is unreachable), and
  `next dev`. Chromium over CDP: Symbol search -> S5FI -> `/api/breadth` 200 with 60/60
  constituents; newest bar `[13.33, 20, 11.67, 20]` equals an independent computation from the
  seed; the Friday stored for 30 of 60 names was withheld; legend `O 13.33 H 20.00 L 11.67 C 20.00`;
  URL `symbol=INDEX:S5FI`; pane held all 300 served bars. `INDEX:S5TH` charted 0% bars.
  `INDEX:S4FI` answered 503 and the state panel read "S4FI constituents are unavailable right
  now." 0 console errors, 0 exceptions, no request outside `/api/breadth` and search named a
  breadth ticker. The only failing requests were the sandbox's blocked crypto and search providers.
- Read cost on 600 names x 2,800 rows in memory: 1D 0.9-1.7 s, 1W 2.8 s, 1M 3.8 s.
- `tests/market-breadth.test.mts` was added to the app's aggregate `test` script, but that
  script already stops at `test:multi-asset-venues`, which fails on the default branch (a
  migration check on `021_scanner_refresh_queue.sql`). Filed as a follow-up with the e2e case.

Not verified: live TradingView values (unreachable here), and whether `SYML:SP;SP600` returns the
S&P 600 list; if it does not, `INDEX:S6*` shows the 503 message. Production read time depends on
the database's storage and cache.

Cleanup: temporary Playwright config, `test-results`, `.next-e2e`, `.next-verification`,
`services/market-data/dist`, screenshots, and the scratch PostgreSQL and Redis instances were
removed; `app/procharts/tsconfig.json` was restored.

---

# Scanner Strategies from Community scripts — 2026-09-26

## Checklist

- [x] Draw the Strategies control and list in `design/gallery/components/scanner-filter-builder.html` (both themes, all states).
- [x] Promote the spec into `design/DESIGN.md` (first lane, `scanner-strategies` entry, prose).
- [x] Move the plotshape-to-side contract (`scannerProScriptSignalOfShape`) into `packages/scanner-core` so the service and the screen share one definition.
- [x] Keep only Community scripts that draw a buy or sell marker in the scanner's library list.
- [x] Add a `Strategies · Stocks` catalog group listing each strategy by name; a row opens the signal editor on that strategy.
- [x] Add a `Strategies` control to the first lane that opens the same list on its own.
- [x] Rename the filter to `Strategy signal` and its picker to `Community strategy`; show an unavailable state when the library fails to load.
- [x] Update the e2e suite `scanner-proscript-signals.spec.ts` and the unit tests.
- [x] Update ARCHITECTURE.md and the scanner feature map.
- [x] Fix the preset-repair race found while running the suite (`applyPreset` read a stale library).
- [x] Verify with Playwright and DevTools in both themes and at 390px; clean artifacts.
- [ ] Commit, push, open the PR, pass CI, merge, clean the branch.

## Review

Request: add strategies to the scanner, so stocks can be filtered by the Community scripts in the
chart's Indicators menu. Chosen with the user: a `Strategies · Stocks` group in Add filter plus a
`Strategies` control; Community scripts only (no publishing of Backtester strategies).

The scanner already screened a Community script's `plotshape` markers ("Indicator signal", one
catalog row with a script dropdown). This change makes them reachable as strategies:

- `design/`: gallery specimen `scanner-filter-builder.html#strategies` (control states, list,
  loading/empty/unavailable, chip) in both themes; `DESIGN.md` first lane, `scanner-strategies`
  entry and prose. Recipes added: `.pc-scanner-filter-control` hover/open/focus states and
  `.pc-scanner-filter-status`. No new tokens.
- `packages/scanner-core`: `scannerProScriptSignalOfShape` (triangle_up = buy, triangle_down =
  sell) moved here from the scanner service, which re-exports it. No service behaviour change.
- `features/scanner/lib/scanner-strategies.ts`: `isScannerStrategySource` and
  `scannerStrategyMatchesSearch`. `components/scanner-strategy-list.tsx`: the group, shared by the
  catalog and the Strategies control.
- `ScannerClient`: only studies with a buy or sell marker are listed; the `Strategies` control
  opens the panel on that group alone (opener `strategies`, Back returns to it); a row opens the
  editor on that strategy; applied strategies carry the check; a failed library request shows
  "unavailable". The field label is now `Strategy signal`, the picker `Community strategy`.
  Saved presets and stored keys are unchanged.
- Bug found and fixed: `applyPreset` repaired saved chips with the library from its render
  closure. A preset picked after the library request resolved but before the re-render kept a
  deleted study's chip. Reproduced on the old code (3 of 10 runs of the existing saved-screen
  cases); after the fix 15 of 15, and the full spec 18 of 18.

Verification:
- Unit: `test:scanner-proscript-signals` (new marker, strategy and search assertions),
  `test:scanner`, `test:shared-indicators`, `test:design-token-parity`, `test:scanner-trendlines`,
  `test:scanner-volume-zones` passed. `tsc --noEmit` (app, service, packages), root `pnpm build`
  and `pnpm test` passed. Scanner service suite: 356 passed, 9 skipped (database cases), 0 failed.
  New files lint-clean; ESLint counts on the edited files are unchanged (13 pre-existing).
- E2E `scanner-proscript-signals.spec.ts`: 6 cases (catalog group and search, Strategies control
  with payload/chip/check/Back, unavailable state, deleted, edited, plot-only chips), 3 repeats.
- Regression run of `scanner`, `scanner-candlestick`, `scanner-peg`,
  `scanner-per-share-cash-flow`, `snr-multi-timeframe`, `loading-states`: 124 passed, 11 failed.
  Two scanner cases asserted Add filter was the only panel opener; updated to include Strategies
  and passing. Nine `snr-multi-timeframe` chart cases fail on `ERR_TUNNEL_CONNECTION_FAILED`
  console errors from this sandbox's proxy; they fail identically on `origin/main` code.
- User flow with CDP Runtime/Network capture (temporary spec, not committed), dark and light:
  Add filter → search "strateg" → group `Strategies · Stocks 2` without the plot-only script;
  Strategies control → Boris Roitbreg 50/150 → Apply → chip
  `Boris Roitbreg 50/150 1D · Buy signal · last 30 days`, and the real field-filter evaluator on
  mocked rows left only AAPL. No runtime exceptions or console errors; `/api/indicators` and
  `/api/scanner` all 200. Control computed 34px, 6px radius, 13px, solid `border-subtle`.
  At 390px the panel sits at x=12, width 340, document width 390. Screenshots matched the gallery
  specimen and were deleted after review.
- Playwright 1.60 wants a browser build this sandbox lacks, so runs used a scratch wrapper config
  with `executablePath: /opt/pw-browsers/chromium`; the repo config is unchanged.

Known limits: the list and the scan results are mocked in the browser proofs; live signal values
come from the scanner service's existing precompute path, which this change does not alter. Long
strategy names truncate in the editor's three-column row, as the old picker did.

---

# Scanner matches the chart theme and design — 2026-09-25

## Checklist

- [x] Capture chart and scanner screenshots in light and dark to confirm the mismatch.
- [x] Read the chart's theme from its stored presentation (`useChartTheme`) and apply it to the scanner root, `AuthGate` and the `/scanner` loading frame.
- [x] Replace the scanner's local light palette and raw colours with design tokens and DESIGN.md recipes.
- [x] Point the candlestick glyphs at the chart's candle pair.
- [x] Add a regression test for the stored theme, cross-tab updates and the sticky topbar.
- [x] Update DESIGN.md, gallery recipe and notes, ARCHITECTURE.md and the scanner feature map.
- [x] Verify with Playwright and DevTools, run the scanner/backtester/auth suites, clean artifacts.
- [x] Commit and push PR #504, pass CI, merge, and clean the branch.

## Review

`/scanner` had its own TradingView light palette (white page, blue `#2962ff` actions,
graphite applied chips) and ignored the chart's theme. It rendered outside any
`.chart-terminal`, so even its few token-based rules resolved to nothing for signed-in users.

Changes:
- `features/chart/lib/use-chart-theme.ts`: `useChartTheme()` reads `theme` from the
  chart's `procharting.chartPresentation:v1` cache (the one the chart restores its first
  paint from), follows `storage` events from other tabs, and renders `DEFAULT_CHART_THEME`
  (light) on the server. The chart's own default now references that constant. The storage
  key moved to `chart-presentation-storage-key.ts` so the root layout's guard does not load
  the chart's timezone and style catalogues.
- `ScannerClient` puts `.chart-terminal` and `data-theme` on its root and passes the theme
  to `AuthGate` (new optional `theme` prop, default light, so `/backtester` is unchanged).
  `EmailConfirmationGuard` paints the `/scanner` loading frame in the same theme.
- `scanner.module.css`: the 13 local colour aliases and every raw colour were replaced with
  DESIGN.md tokens and recipes (chart topbar, `text-input` wells, `button-primary`,
  `scanner-filter-panel`, `accent-soft` committed state, `data-table-row-hover`, dense
  positive/negative tones, the chart's `indicator-count` badge). `.shell` undoes the
  terminal's canvas layout so the page still scrolls under a sticky topbar and sets
  `color-scheme` per theme. Only the shared brand-logo glow keeps literal colours.
- Candlestick glyphs use the chart's candle pair from `PALETTES`.
- DESIGN.md (`scanner-filter-chip`, auth gate, a new "Scanner theme" spec), the gallery
  chip recipe and two notes, ARCHITECTURE.md and the scanner feature map were updated.

Known limit: the chart persists its theme only when the layout is saved (or autosave is
on). A theme toggled and left unsaved is not stored, so the scanner, like the chart on its
next load, opens in the saved theme.

Verification:
- New e2e case "opens in the chart theme and follows a theme saved in another tab" fails
  on the old code (`data-theme` missing) and passes now.
- `scanner.spec.ts`, `scanner-candlestick`, `scanner-peg`, `scanner-proscript-signals`,
  `backtester.spec.ts` and `email-auth.spec.ts`: 161 passed, 5 failed. All 5 failures are
  backtester cases (symbol search, CSV import, Python beta, pagination) that fail
  identically with this change stashed.
- Unit: `test:design-token-parity`, `test:scanner`, `test:chart-layout-persistence`,
  `test:workspace-ui-state` passed; `tsc --noEmit` passed; the hardcoded-colour grep gate
  found nothing new; changed hunks are prettier-clean (lint errors reported in
  `ScannerClient.tsx` are pre-existing lines).
- User flow, dev and production build (`next build --no-lint`; the local lint step fails on
  an untouched `lib/indicators.ts` under the repo-root ESLint config, which the Docker build
  does not copy): chart Settings > Canvas > Dark > Save layout > rail Screeners. The scanner
  root was `dark`, and its topbar, `--accent`, `--surface-1` and Save button computed
  identically to the chart's topbar and Publish button. The same held after switching to
  Light, and survived a reload. At 390px the document scrolled with the topbar at 0 and no
  horizontal overflow. The signed-out gate rendered dark; `/backtester` stayed light.
  CDP: 0 runtime exceptions, 0 HTTP >= 400; the only failed loads were two external crypto
  logo CDNs blocked by the sandbox proxy.
- Screenshots, traces, harness specs, temporary configs, `.next-e2e`,
  `.next-verification-build` and `test-results` were removed; `tsconfig.json` was restored.

Not changed: `/scanner` still uses canvas-density type (the workbench density pass is
separate), and the row hairline under the sticky Symbol column still breaks because that
`<td>` is `display: flex`.

---

# Symbol search recent symbols — 2026-09-25

## Main checklist

- [x] Add a pure helper module for the recent-symbol list (newest first, deduped, capped at 20) with unit tests.
- [x] Record every symbol picked in the Symbol search dialog and persist the list in localStorage.
- [x] Open the chart Symbol search on an empty query and list the recent symbols there, filtered by the category tab.
- [x] Show "Recent searches" in the status row while the recent list is on screen.
- [x] Add a Playwright case: pick symbols, reopen, reload, and check order and persistence.
- [x] Run unit tests, typecheck, lint, and the affected Playwright suites with DevTools evidence.
- [x] Update ARCHITECTURE.md and the chart feature map; add the review below.
- [ ] Commit, push, open PR, wait for CI and merge, clean artifacts.

## Agent checklists

- [x] Main agent: implementation, tests, verification, docs.

## Review

Symbol search now opens with an empty box and lists the last 20 symbols picked in it, newest
first, under the status "Recent searches". The active category tab filters the list, and typing
searches as before. Picks from the watchlist "+" (same dialog) are recorded too. When the tab has
no recent pick, the curated catalog is shown with the old status text. The list lives in
localStorage (`procharting:symbol-search-recents:v1`) with the whole option, so names and logos
survive a reload. It is per browser, not synced to the account, and kept on sign-out. The web app
only; the native app's search sheet is unchanged.

Code: new `features/chart/lib/symbol-search-recents.ts` (`addRecentSymbol`,
`sanitizeRecentSymbols` reusing the watchlist meta parser). `chart-workspace.tsx` holds
`recentSymbols`, returns them from the empty-query branch of `rankSymbolSearchOptions`, seeds
`openSymbolSearch` with an empty query, and records picks in `handleSymbolSearchSelect`.
`symbol-search-panel.tsx` takes `hasRecentSymbols` for the status text.

Verification: unit tests `test:symbol-search-recents` (3), `test:watchlist-symbols` and
`test:symbol-search-ranking` pass; `tsc --noEmit` clean; ESLint shows no new findings. Playwright
(local Chromium via a scratch config, since the installed Playwright expects a newer browser build):
`stock-symbols`, `watchlist-add-symbol`, `deep-link-symbol`, `dismiss-layer` all 30 pass (the new
case after its fixture symbols were corrected to ones the mocked catalog serves), including the
new recent-symbols case (order, tab filter, typed search, clear, pick, reload,
stored value) and a watchlist-mode assertion. Trace review: no page errors; console errors are
only blocked external assets and unmocked local APIs; opening on an empty query sends no search
request. In `chart-alerts`, `signed-out-auth`, `undo-redo`, `opening-bell-freshness`,
`stock-daily-change` and `watchlist-previous-close`, 29 pass and 17 fail; the same 17 fail on
the unchanged `main` code (blocked external hosts trip zero-console-error checks; chart geometry
in `signed-out-auth`), so none come from this change. Test output, traces and screenshots were
deleted after review.

---

# Fix candlestick parity gaps — 2026-09-25

## Main checklist

- [x] Implement Pine comparison precision with equality-boundary regressions.
- [x] Correct Yahoo terminal quote recognition while preserving real candles.
- [x] Repair affected persisted data safely and refresh scanner snapshots.
- [x] Repeat saved-data and fresh TradingView comparisons.
- [x] Run focused service checks plus Playwright and DevTools verification.
- [x] Review changes, update architecture/feature map and comparison evidence, clean artifacts.
- [x] Commit and push fix PR #501, pass CI, merge, verify deployment, and clean its branch.

## Agent checklists

- [x] Precision agent: implement and test Pine comparison semantics.
- [x] Provider agent: implement and test terminal quote cleanup.
- [x] Verification agent: independently compare all affected live/saved results and exercise the UI.

## Review

Pine comparison precision and midpoint arithmetic now match the captured TradingView reference. Yahoo parsing recognizes provider-declared session-close quote observations. A dry-run-first, calendar-backed repair CLI durably audits exact original rows before conditional deletion. Scanner v11 rebuilds patterns and withholds pre-fix pattern fields during rollout. Saved precision comparison: 0/36,365 mismatches; daily: 0/8,800. The saved intraday captures retain the original markers; the fresh production comparison after repair matches. Scanner tests: all 371 passed (370 in the full suite plus the optional PostgreSQL case separately); market-data: 389 passed, one macOS flock skip. Playwright: 2 passed; DevTools recorded no console/runtime/request failures with mocked rows. Market-data build and scanner/app typechecks passed. PR #501 merged and deployment passed. Removed 910 calendar-confirmed quote artifacts across 108 symbols with durable backups; a final dry-run found zero remaining. Fresh production daily/interval comparison: 0 differences in 13,552 flags. A repair-only follow-up now decodes stored float8 bits because production extra_float_digits=0 caused conservative false conflicts in the first exact-delete pass. Regression and full market-data suite passed; All 15 targeted scanner flags match with complete single-symbol coverage; PR #502 carries the repair-command precision hardening and completed live evidence. All 412 repair/comparison snapshots have v11, matching source revisions and latest timestamps; broader-universe refresh continues automatically with pre-v11 pattern fields withheld. See docs/verification/candlestick-tradingview-fix.md.

---

# Candlestick results against TradingView — 2026-09-25

## Audit checklist

- [x] Inspect the shipped detector, reference sources, and TradingView MCP capabilities.
- [x] Compare all 44 daily pattern flags against current TradingView results using real ProCharting candles.
- [x] Separate candle/provider differences, bar alignment, and detector/backend differences.
- [x] Probe TradingView shape-only predicates on its own OHLC (independent agent).
- [x] Verify candlestick UI with Playwright and DevTools (independent agent).
- [x] Record reproducible evidence, review findings, and clean temporary browser artifacts.
- [x] Commit and push the reviewed audit; track checks, merge, and cleanup in PR #500.

## Review

The report and structured evidence are in
`docs/verification/candlestick-tradingview-audit.md` and its linked JSON.
TradingView MCP supplied quotes; named flags required its read-only scanner API
because the MCP candle tool checks consecutive candle growth instead.

Daily: 200 symbols, all 44 flags, 8,800 comparisons, 42 positives, zero mismatches.
Other intervals: 12 symbols across nine intervals; 12 intraday differences all
disappear when excluding a trailing flat, zero-volume session-end quote. The
production Yahoo parser retains it because the bar is at 16:00:00 while metadata
is at 16:00:01. Actual AAPL scanner filters confirm the missed Marubozu signals.

The independent same-OHLC audit and the actual detector each find 14 differing
flags in 36,365 comparisons. Pine's nine-decimal comparison rounding removes
all of them in the independent evaluator. Targeted live scans confirm 12
different flags across 10 stocks. No runtime code or persisted data changed;
the architecture now documents both proven gaps and links their evidence.

Focused detector/session tests: 61 passed. Playwright: both tests passed with
zero CDP runtime/console errors and all six scanner responses HTTP 200. Browser
fixtures prove UI/filter wiring, not live parity. Generated images, traces, and
test-results were removed; pre-existing build files and tsconfig were preserved.
Port 3100 is free. The independent evidence review verified counts and hashes,
and corrected the META coverage caveat to two evaluated / 277 unavailable.
Publication is tracked in PR #500.

---

# Candlestick scanner reference updates — 2026-09-25

## Checklist
- [x] Read both requested documents and the merged candlestick implementation record.
- [x] Update the gap status, counts, roadmap, and remaining support limits.
- [x] List all 44 exact pattern labels, ten intervals, and shipped filter behavior.
- [x] Verify documentation consistency and the candlestick browser flow.
- [x] Review and clean task artifacts; prepare changes for commit, push, and merge.

## Gap documentation agent checklist
- [x] Correct candlestick status and dated scorecard without re-auditing unrelated filters.
- [x] Remove completed candlestick roadmap work and preserve remaining pivot work.

## Review
Both requested references now document the merged 44-pattern checklist, ten interval
choices, OR/AND selection, saved presets, published detection rules, and provider/session
limits. The gap scorecard adds one filter: Technicals 16/39, total 78/261, with 183
remaining gaps. Counts are explicitly the September 5 baseline plus this candlestick
update. Completed candlestick work was removed from the roadmap; pivot work remains.
The exact 44 menu labels match the shipped catalog in order.

Both candlestick Playwright cases passed again. The checklist screenshot was inspected;
CDP reported no runtime exceptions or console errors and six successful scanner
responses. Fixtures verify UI/query wiring and local persistence, not live feeds or
account sync. Textual evidence is in `.cache/verification/candlestick-docs`; generated
screenshots and traces were removed, port 3100 is free, and tsconfig is unchanged.
No runtime code or architecture changed. Publication is tracked in the documentation PR.

---

# Scanner candlestick patterns — 2026-09-25

## Main implementation checklist
- [x] Inspect scanner structure and verification requirements.
- [x] Assign reference, detector, and UI work with separate checklists.
- [x] Match all 44 TradingView screener patterns and the recorded checklist flow.
- [x] Wire validation, query columns, matching, persistence, exports, and market providers.
- [x] Test detection and backend integration; test scanner UI with Playwright and DevTools.
- [x] Review changes, update architecture and feature map, clean generated artifacts.
- [x] Commit, push, check conflicts/checks, and complete merge workflow.

## Reference agent checklist
- [x] Reconcile the recording, official documentation, labels, and public detector source.
- [x] Verify session-aligned 2-hour/4-hour stock snapshots and column reads.

## Detector agent checklist
- [x] Implement the shared catalog, all recognition rules, snapshot version, and fixtures.
- [x] Independently review query validation, readiness coverage, and filter interactions.

## UI agent checklist
- [x] Promote gallery/spec, implement checklist and chips, and update the feature map.
- [x] Verify search, selections, persistence, intervals, compact layout, and DevTools.
- [x] Independently compare detector predicates with the official Pine source.

## Review
All 44 catalog entries use TradingView's published All Candlestick Patterns v37.0
predicates. The recorded stock-screener checklist has searchable named selections,
intervals, diagrams, immediate filtering, Select all/Clear all, and saved presets.
Patterns combine with OR within an interval and AND across interval chips. Snapshot
flags are evaluated before pagination; missing coverage is disclosed and refused
for strict exports/MCP. Crypto ticker feeds cannot supply pattern history. The
2-hour/4-hour stock flags use regular-session aggregation rather than hourly
substitution or UTC-aligned native 4-hour bars; indices lack the session metadata
needed for these derived intervals.

Playwright passed both new cases and six scanner regressions (chart rail entry,
asset groups, presets/chart navigation, CSV/PDF download content, Supertrend,
catalog viewports, and light-theme editing). The checklist screenshot and traces
were inspected. CDP recorded no runtime exceptions or console errors and six
successful scanner responses. These suites use isolated account, scanner-row,
storage, and export fixtures; they prove UI/query wiring and local persistence,
not live provider parity or account sync. Official catalog/source evidence is in
`docs/tradingview-candlestick-reference.md`.

An independent evaluator parsed 170 assignments and their enclosing conditions
directly from the official Pine source. Across 3,544 histories and 87,614 pattern
readings it found no mismatch, with positive cases for all 44 patterns. Short
histories, perturbed fixture closes, random histories, warmup, and trend offsets
were included. The permanent detector suite separately checks all 44 patterns,
thresholds, invalid bars, and negative cases.

Final scanner service suite: 334 passed, nine database-dependent skips, no failures.
App scanner query/extreme/pattern tests, 21 pending/export cases, design token
parity, and app/core/service TypeScript checks passed. New-file lint passed;
existing ScannerClient import/unused-symbol and query non-null assertion errors
remain outside this task. Review reproduced and fixed incomplete-data interactions
between patterns and pending custom zones, trend lines, ProScript studies, and
custom high/low windows. Known nonmatches still narrow the candidate set.

Task-created browser screenshots, traces, and downloads were removed after review;
textual evidence remains in `.cache/verification/candlestick-patterns`. Port 3100
is free. Pre-existing `.next-e2e` and Pagefind assets were preserved, and the original
TypeScript config is unchanged. PR #498 merged as `f784005` after all required CI
checks passed. The checkout returned to clean `main`; local and remote task
branches were removed.

---

# Watchlist previous-close accuracy (2026-09-23)

## Checklist
- [x] Trace shared watchlist quote calculations and compare live providers.
- [x] Fix the baseline when the previous daily candle is incomplete.
- [x] Add regression coverage for missing previous-session data and session boundaries.
- [x] Verify watchlist and details with Playwright and DevTools.
- [x] Update architecture and feature map; review the complete patch.
- [ ] Commit, push, check conflicts and CI, merge, and clean owned artifacts.

## Live audit agent checklist
- [x] Compare production snapshots with Yahoo and TradingView across stocks.
- [x] Verify exact previous-close metadata and record timestamped evidence.

## Snapshot regression agent checklist
- [x] Verify provider metadata and choose the authoritative quote contract.
- [x] Test six incident stocks, sessions, empty candles, failed requests, and invalid baselines.
- [x] Run the snapshot suite and review dated provenance.

## Browser regression agent checklist
- [x] Generate browser tickers through the actual snapshot route with mocked Yahoo responses.
- [x] Verify uncharted rows, symbol details, and timeframe switching with DevTools.
- [x] Inspect screenshots and clean owned browser artifacts.

## Independent review agent checklist
- [x] Check baseline selection, missing-data behavior, provenance, and cache versioning.
- [x] Match regression coverage to live evidence; no actionable findings remain.

## Review
All six sampled stocks used September 21 closes for September 23 quotes because
September 22 daily candles were incomplete. ALAB and MSFT showed the wrong direction.
Snapshots now pair the regular price with Yahoo's explicit previous close from
hourly metadata. Optional daily candles supply a date only when the immediately
preceding raw row supports that price; they cannot replace the official baseline.
The response cache uses a new version. Live execution of the updated API returned
the correct six baselines. TypeScript, focused lint, stock provider/route/stream
suites, and all 27 snapshot regressions passed. The Playwright regression passed
for ALAB, MSFT, and MCD across uncharted rows, selected details, and daily/weekly
views, with no CDP console/runtime/request errors. Three screenshots were inspected.
Owned screenshots, traces, and test results were removed; the browser server stopped.
Evidence and feed-timing/FX limits are in
`docs/verification/watchlist-percentage-audit.md`.

# Stock recovery symbol coverage (2026-09-23)

## Checklist
- [x] Confirm recovery runs in the shared provider path without ticker-specific branches.
- [x] Exercise unrelated stocks, symbol formats, and exchange session times.
- [x] Verify multiple stocks in Playwright with DevTools evidence.
- [x] Document the shared scope and review the patch.
- [x] Clean task-created verification artifacts.

## Browser regression agent checklist
- [x] Parameterize the provider-backed browser test for MCD, AAPL, and NVDA.
- [x] Verify each stock across daily, weekly, and minute views with clean diagnostics.
- [x] Update evidence and clean owned artifacts.

## Scope review agent checklist
- [x] Verify recovery has no ticker-specific runtime condition.
- [x] Review symbol routing and exchange-session regression assertions.

## Review
The deployed recovery function accepts the requested symbol and uses that
provider response's regular-session boundaries. MCD is a reproduction fixture,
not a runtime condition. This follow-up makes cross-symbol and exchange-session
coverage explicit; it does not add a ticker list to the recovery path.

The full market-data suite passed 375 tests with one database-dependent skip.
Eight provider cases verify the selected symbol on both Yahoo requests, valid
OHLCV recovery, preservation of earlier history, and New York/Tokyo/Hong Kong
session keys. Independent review found no ticker-specific behavior or ineffective
test assertions. All three Playwright cases passed across daily, weekly, minute,
and daily views. Each stock produced 13 successful market-data responses with
no runtime exceptions, console errors, or non-canceled request failures. Screenshots
were inspected and removed; the browser server stopped and the original TypeScript
configuration was preserved.

# Opening-bell chart freshness (2026-09-23)

## Checklist
- [x] Compare MCD candle tails across timeframes with the current watchlist quote.
- [x] Trace stale-data recovery and priority for charts users are viewing.
- [x] Fix the proven cause and add targeted regression coverage.
- [x] Verify affected chart behavior with Playwright and DevTools.
- [x] Update architecture, feature map, and review evidence.
- [x] Commit, push, check conflicts and CI, wait for merge, and clean owned artifacts.

## Live comparison agent checklist
- [x] Capture timestamped production candle and quote responses.
- [x] Report mismatches, freshness metadata, and comparison limits.

## Provider regression agent checklist
- [x] Review provider and browser fixtures for the reproduced defect.
- [x] Add invalid current-row, failed recovery, and invalid minute regressions.
- [x] Match recovery validation to each caller's venue policy and test both policies.

## Browser regression agent checklist
- [x] Build chart responses through the actual provider function with fixture upstreams.
- [x] Verify current candle, watchlist, details, timeframe switching, and held history.
- [x] Inspect DevTools diagnostics and clean task-created browser artifacts.

## Independent review agent checklist
- [x] Review validation order, recovery, history, and existing active-chart priority.
- [x] Review the completed venue-policy correction and final patch.

## Review
Production comparison covered all eleven MCD timeframes. At 13:43 UTC the daily
tail was still September 22 at 250.35 while the other intervals and quote were
around 243.18-243.35. Yahoo supplied an impossible current daily row (open above
high); its timestamp suppressed minute recovery before persistence rejected it.
The fix validates before suppressing recovery and marks failed recovery degraded.
The live audit is in `docs/verification/opening-bell-candle-audit.md`.

The final market-data suite passed 368 tests with one database-only skip.
Data-quality passed 62 tests with 13 database-dependent skips; its existing
active-chart priority/operations integration separately passed against a real,
task-owned PostgreSQL database. Both services passed TypeScript checks. Review
found and resolved a venue-policy mismatch; no actionable findings remain.

All five Playwright cases passed. The new test obtains its candle fixtures from
the actual provider function, verifies daily/weekly/minute/daily chart and quote
agreement, and checks the current candle is visible. Existing held-history
streaming coverage passed. MCD's 13 market responses were HTTP 200; DevTools
recorded no runtime exceptions, console errors, or non-cancelled request failures.
See `docs/verification/opening-bell-browser-proof.md` for mocks and limits.
Screenshots were inspected, then removed with traces. The owned database and
browser server were stopped; pre-existing output and user changes were preserved.
CI and merge results are recorded on the pull request.

# Daily quote data-quality monitoring (2026-09-23)

## Checklist
- [x] Define an independent previous-session check for the actual snapshot API.
- [x] Expose dated snapshot provenance without changing displayed price calculations.
- [x] Implement exact-session reference validation, mismatch incidents, and unavailable outcomes.
- [x] Schedule sentinel batches and eligible daily stock tail checks; expose monitoring status.
- [x] Test ALAB, missing references, market holidays, metadata, and incident recovery.
- [x] Complete service, deployment, and integration verification; review the patch.
- [ ] Update architecture and verification maps; commit, push, check CI, merge, and clean.

## Snapshot and runtime agent checklist
- [x] Add snapshot provenance and regression tests.
- [x] Wire configurable, supervised quote checks and latest-batch status.
- [x] Verify config and worker scheduling/recovery tests.

## Operations proof agent checklist
- [x] Exercise real snapshot HTTP and PostgreSQL incident persistence.
- [x] Verify unavailable evidence does not resolve the incident, and verified recovery does.
- [x] Inspect operations endpoints with Playwright and DevTools; clean owned artifacts.

## Independent review agent checklist
- [x] Review exact-session completeness, market calendars, and unsupported evidence policy.
- [x] Review the implemented monitoring and regression coverage.

## Review
The service now checks the actual snapshot API against an independent trading calendar and the exact prior-session daily close. It compares baseline date/value, dollar change, and percentage. Missing or unsupported evidence remains unavailable and cannot resolve an incident. Nineteen sentinel symbols run every five minutes; additional eligible US stocks and ETFs run after their existing daily tail audits. This is not a five-minute whole-universe guarantee.

The ALAB regression rejects +19.85% and accepts +6.67%. The service suite passed 62 tests with 13 database-dependent skips; the new PostgreSQL/HTTP integration separately passed with Playwright and CDP enabled. That proof covers stable GitHub incident grouping, unavailable evidence, verified recovery, and delayed audits fenced from overwriting newer failures. Browser diagnostics were clean. Service and app TypeScript checks, snapshot/provider/stream tests, Docker Compose, deployment-script tests, and all 167 Kubernetes manifest validations passed. Independent final review found no remaining actionable issues. Owned database and browser artifacts were cleaned. CI and merge remain pending.

# ALAB daily percentage investigation (2026-09-23)

## Checklist
- [x] Reproduce ALAB's incorrect previous-close baseline and audit other tickers.
- [x] Correct the shared calculation and add regression coverage.
- [x] Verify the affected quote displays with Playwright and DevTools.
- [x] Update architecture, feature map, and review evidence.
- [x] Commit and push; merge the latest main branch without conflicts.
- [x] Clean task-created browser artifacts and temporary audit files.
- [x] Wait for PR #493 checks and merge (merged as `4c89e54`).

## Live quote audit agent checklist
- [x] Compare production snapshots against timestamped provider daily candles.
- [x] Report affected symbols, correct changes, and audit limits.

## Browser agent checklist
- [x] Add deterministic ALAB watchlist/details coverage through daily and weekly chart selection.
- [x] Inspect the screenshot and CDP Runtime/Network evidence; clean generated artifacts.

## Review agent checklist
- [x] Review stock, timezone, premarket, and overnight-futures baseline selection.
- [x] Cover the overnight trading-date and missing-price fallback cases identified in review.

## Review
Yahoo supplied ALAB's September 22 price but a null daily OHLC row. After that row
was filtered, positional previous-close selection skipped September 21's $340.74
and used September 18's $303.25. Correct change: +$22.72 (+6.67%). All 17 returned
screenshot stocks had the same error; six had the wrong direction. The separate
SKHYNIX provider row remains unverified. Full values and limitations are in
`docs/verification/alab-quote-audit.md`.

The baseline now follows the quote's exchange-local trading date. Raw daily dates
are retained for overnight futures, and a missing quote keeps the fallback
candle's own date. Twelve snapshot tests plus provider and stream regressions
pass (25 test-runner results). TypeScript passes; scoped source lint has only
pre-existing non-null assertion warnings. Existing unrelated formatting and the
test-file exclusion from ESLint's project configuration were left unchanged.
The Playwright regression passed daily/weekly/daily quote assertions with zero
Runtime exceptions, console errors, or request failures. See
`docs/verification/alab-browser-proof.md`. Screenshots and traces were inspected
and removed; pre-existing build output and user edits were preserved.

# Scanner recovery (2026-09-21)

## Checklist

- [x] Reproduce the scanner failure and identify database write amplification.
- [x] Apply the smallest fix and add a regression check.
- [x] Verify scanner behavior with Playwright and DevTools evidence.
- [x] Update architecture and verification notes; review the patch.
- [ ] Commit, push, check merge conflicts and CI, merge, and clean task artifacts.

## Live diagnostics agent checklist

- [x] Inspect deployment state and scanner health without changing production.
- [x] Report the failing request, service evidence, and deployed revision.

## Verification agent checklist

- [x] Establish scanner service and Playwright baselines with DevTools evidence.
- [x] Measure refresh writes in an isolated PostgreSQL database.
- [x] Add and verify migration replay, freshness and HOT-update regressions.

## Review agent checklist

- [x] Verify fundamentals index consumers and preserve per-symbol freshness.
- [x] Review migration replay, transaction boundaries and bounded recovery.

## Review

Scanner reads timed out behind saturated PostgreSQL disk writes. Fundamentals refreshes generated about 71% of global WAL. Removed four unused secondary indexes and set fillfactor 50, preserving per-symbol freshness and all query behavior. Real PostgreSQL regression tests cover migration replay, fresh installs, omitted-symbol freshness and repeated HOT updates; the benchmark reduced WAL by 79–87%. Focused scanner tests, service build, scoped lint and migration-runner tests passed. Independent review found no blocking issues.

Production compaction preserved every value across 13,401 rows and reduced storage from about 651 MB to 34 MB. The latest measured refresh took 5.41 seconds with 100% HOT updates. Both original services were restored healthy, with the original autovacuum setting. Warm scanner requests took 2.49–3.66 seconds; real AAPL daily and MNST five-minute candle requests passed.

Playwright and Chromium DevTools verified the real production scanner through a local authenticated fixture: initial 100 rows, AAPL search, and clear-search recovery all returned HTTP 200 with no runtime exceptions. Local saved-preset 401 and indicator catalog 503 responses were recorded as fixture limitations. This does not verify login or account sync. Screenshots and traces were inspected and removed. Full evidence: `docs/verification/scanner-recovery.md`.

# CI runner disk recovery and job cleanup (2026-09-20)

## Checklist

- [x] Verify VM 104 identity, SSH access, failed checks, and disk usage.
- [x] Stop the idle runner and remove abandoned CI Docker resources.
- [x] Add guarded cleanup after every job and before runner startup.
- [x] Test cleanup boundaries, install the scripts, and verify a real GitHub job.
- [x] Attempt the Actions UI with Playwright and inspect browser diagnostics.
- [x] Update runner operations and architecture documentation.
- [x] Verify reclaimed space after a real container-building job.
- [ ] Commit, push, merge after checks pass, and clean task artifacts.

## Review

VM 104 had exhausted its 40 GB disk. Cleanup omitted unused Docker volumes and
running Buildx containers left by interrupted jobs. The administrator is `runner`
with SSH key authentication through `proxmox`; no guest password was configured.
Production VM 102 is separate. Recovery reduced root usage from 100% to 21%,
leaving about 30 GB free. The installed completion hook runs synchronously as
`gha`, with a timeout and shared lock. Startup cleanup covers interrupted jobs;
the daily fallback refuses to compete with an online listener or worker.

Validation: shell tests passed for host/context guards, worker/listener exclusion,
lock contention, local Docker enforcement, selective builder/volume removal,
and Docker failure propagation.
`actionlint` v1.7.12 and systemd unit validation passed. The live
[Detect changed areas job](https://github.com/rabinovich101/ProCharting/actions/runs/35500065287/job/106050138569)
passed its `Complete runner` step and logged the installed hook and 30 GB free.
Installed scripts are `root:root` 0755; the shared lock belongs to `gha`.
The idle cleanup service deferred while the listener was online.
An additional real Linux lock test confirmed idle cleanup waits for an existing
lock before checking the listener. The
[Build and push images job](https://github.com/rabinovich101/ProCharting/actions/runs/35500065343/job/106050138681)
and its `Complete runner` hook then succeeded. Root disk usage returned to 21%
with no remaining containers or volumes, and the next app-image job started.

Playwright plus Chromium DevTools inspected the Actions page; the isolated,
signed-out browser received HTTP 404 for this private repository. UI verification
is limited by authentication, so operational evidence uses authenticated GitHub
API/job logs and SSH measurements. No application routes changed. The browser
was closed; no screenshots or traces were created.

# Project verification skill (2026-09-19)

## Checklist

- [x] Read the Cursor generator, scan its files, and preserve its wording byte for byte.
- [x] Inspect project launch commands, authentication fixtures, browser tests, and user entry points.
- [x] Add shared Codex, Claude Code, and Cursor skill discovery and project instructions.
- [x] Create the verification skill and feature map using the existing Playwright harness.
- [x] Execute launch, doctor, one mapped feature, DevTools inspection, and cleanup.
- [x] Validate skill files and links, record evidence, and update architecture and review.
- [x] Commit and push; PR #459 is mergeable and its required CI check passed.
- [x] Clean task-created browser images, build output, and processes.
- [ ] Wait for PR #459 to merge, then synchronize the main checkout and remove the task worktree.

## Review

Added `verify-procharting`, its four feature guides and executable documentation smoke,
plus the unchanged Cursor generator. Codex reads the shared `.agents/skills` source;
Claude Code and Cursor use tracked relative directory links. Appended usage instructions
without changing existing words.

The smoke passed all four user actions and theme persistence with zero Console/DevTools
failures. The existing mobile documentation test passed. Desktop search remains blocked
by missing Pagefind assets and the pre-existing unused-import lint error in
`app/procharts/lib/indicators.ts:152`; no unrelated code was changed.

See `docs/verification/verification-skill-proof.md` for commands, observations, limits,
source-integrity checks, and cleanup. PR #459 is open; merge follow-up remains above.

# Auto Trend Lines: a channel keeps both rails, and a broken line must have been drawable (2026-09-14)

## Ask

PLTR 1D after #412: the descending channel's top is drawn dashed -- it should be a regular red
line. The support drawn is a steep green line up the August rally that catches no trend. The
study exists to catch the trend from pivots; done right, it should show channels.

## Diagnosis

Replayed from the frozen `PLTR-1d` fixture at the reported settings (9 / 15000 / 3 / 3 / 0.40):
resistance -0.306 (207.52 -> 163.70, broken 2026-08-04, now 141.64) and support +1.454
(106.37 -> 168.90, broken 2026-09-09, now 186.35) -- the two legend values in the screenshot.

- The dashes are the "broken" style #412 added. The user reads the line as the trend it is.
- The green line was never drawn while it held. It is a move-origin fit, allowed to trade
  through itself, and from 2026-07-08 to 2026-08-11 price sat under it (43% of its life
  breached the recovery band; the limit is 10%). That check was skipped for broken lines, so
  the line first appeared on the chart the day it broke.
- The channel's lower rails (-0.265 / -0.170 / -0.356, drawn through July) are 9-11 ATR under
  price since the August gap and the six-ATR distance bound removed them, leaving the top rail
  alone. The rails are still the structure the chart is about; they were only far, not broken.

## Plan

- [x] Judge a broken line over the life it had before the break in force: snapshot the
      recovered-break record while `breakIndex` is null and apply the 10% share to it.
- [x] Turn the distance bound into a `distant` flag; select near lines per side exactly as
      before, then add channel rails: an out-of-reach line parallel to a drawn opposite line
      (>= half-span overlap, <= 3 ATR drift, widest width <= 1.5x narrowest, within 6 ATR +
      channel width of price). Rails fill free slots only and are selected among themselves.
- [x] A rail whose partner is broken carries the partner's `breakIndex`; the scanner ignores it.
- [x] Chart: draw every trend line solid, width by touches; no broken style.
- [x] `tests/automatic-trend-channel-rails.test.mts` on the frozen PLTR fixture plus a synthetic
      channel; register it under `test:indicators`.
- [x] `test:indicators` 119321 checks + 39/39 + 5/5, `test:scanner-trendlines` 15/15,
      `test:shared-indicators`, `test:scanner` 45/45, `test:snr` 37/37, typecheck.
- [x] Sweep the 122 generalization + 18 consensus fixtures, both settings sets, before vs after.
- [x] `auto-trend-lines.spec.ts` re-pinned for solid strokes and the AAOI rail: 7/8, the ON
      failure is a stale pin that fails identically on `origin/main` sources and is untouched here.
- [x] Verify PLTR 1D in the browser against the reference screenshots (worktree dev server on
      the production candle proxy, Playwright screenshot + Browser pane).
- [x] `ARCHITECTURE.md`; review here.

## Review

**The report reproduces exactly** and now draws, as of 2026-09-11: resistance -0.306 (broken
2026-08-04) and supports -0.265 / -0.170 / -0.356, the channel the user hand-drew, all carrying
the top rail's break. The same code drew the channel holding on 2026-07-31 and kept both rails
through 2026-08-14 / 08-28 / 09-04; there is no longer a state in which the top is shown without
the bottom, or a rising line appears the day it breaks.

**A broken line is one that would have been drawn the bar before.** The integrity loop keeps a
snapshot of `hadBreak` / `breachedBars` / `evaluatedBars` taken while no break is in force; a
broken candidate is held to the 10% recovered-breach share over that record. Non-origin fits stop
at their first break, so only move-origin lines are affected -- the class the green line was in.

**Channel rails are additive.** The first attempt re-ran selection on near lines plus rails and
changed which near line won on 8% of charts (a far strict fit suppressed a near shallow one, and
rails re-seeded families). Rails now take only the slots near lines left free and are selected
among themselves, so the near result is byte-identical to before. Two bounds came from the sweep:
AAOI's rail projected to -3.86 because a 47 -> 83 wide wedge passed the 3-ATR drift test on a
10-ATR chart, hence the 1.5x width ratio; and reach is the near rail's 6 ATR plus the channel's
end width, which is what "on the same screen as price" means for a rail.

**In the browser** (real PLTR history through the production proxy, the user's settings typed
into the Auto Trend Lines dialog) the legend reads `Auto TL 9 15000 3 3 0.4 ATR 141.64 94.36
104.47 86.80` -- the same four lines the headless replay produces -- every stroke solid: the
descending channel top from the 2025-11-03 peak and the three lower rails. `test:indicators`
119321 checks + 44/44, `test:scanner-trendlines` 15/15, `test:scanner` 45/45, `test:snr` 37/37,
typecheck clean apart from the pre-existing `mdx/types` miss.

**Sweep, 122 generalization fixtures** (`before -> after`): defaults 474 -> 503 lines, broken
51 -> 49, dark charts 4 -> 4; reported settings 373 -> 400, broken 84 -> 86, dark 5 -> 6. Every
line lost is either a broken line that had not been drawable before its break (30 across both
sets, PLTR's green among them) or a family representative that changed once such a line stopped
seeding its family (V, TGT, CAT: same path, different anchors, or an established line taking
the slot a junk line had displaced). Every line gained is a rail. Consensus fixtures: 79 -> 84
and 57 -> 56, the same two mechanisms. Timing 1.84 s -> 1.95 s over the set.

# Auto Trend Lines: independent touches, channel corroboration, broken structures (2026-09-14)

## Ask

PLTR 1D drew three resistance lines, two of them rising out of the bottom of a falling
market, none of them part of a channel. A sloped line that has no parallel partner says
nothing — a horizontal level would be more honest, but this study is about trend. Prefer
lines that touch many candle edges (lows for support, highs for resistance) and that last
longer.

## Diagnosis

The same study drew the user's hand-drawn channel on 2026-07-31: resistance -0.411 through
207.52 / 187.28 / 138.90, support -0.265 and -0.356, rail width drifting 0.5-1.35 ATR. The
2026-08-11..14 gap cleared the upper rail by ~7 ATR; validity is all-or-nothing, so every
line died at once and 2026-08-14 drew nothing. `maxLinesPerSide` is a quota with no absolute
floor, so the slots refilled with the only geometry left:

- +0.238 and -0.060 are two-point lines: two touches 12 and 18 bars apart (one swing) plus
  one 109 / 151 bars away. Cluster merging uses a fixed `pivotBars + 1`, so a 12-bar gap
  counts as two independent events on a 121-bar line.
- +0.401 has three real touches but no opposite side; a rising resistance over falling lows
  flees price upward and can never be broken, so the integrity test validates it for free.
- Price comes within 1 ATR of the three lines in 2/8, 4/8, 3/8 of their own span. The July
  channel lines: 6/8, 7/8, 6/8.

## Plan

- [x] Touch independence: merge contacts closer than
      `max(pivotBars + 1, min(15% of touch span, 3 * pivotBars))` and require `minTouches`
      independent ones. The cap is what keeps a run of separate swings on a long line separate.
- [x] Span coverage: count the eighths of a line's span where a wick comes within 1 ATR.
- [x] Channel corroboration: Theil-Sen slope of the opposite side's contacts inside the span;
      corroborated when the rail width drifts <= 3 ATR across it.
- [x] Admission floor, scoped to lines that flee price (drift >= 1 ATR away across the span):
      admitted on `minTouches + 2` independent contacts, or >= 5/8 span coverage, or
      corroboration. A falling resistance or rising support is pressed against price, so not
      being broken is already evidence and nothing is required of it.
- [x] Score: add a candle-edge term, make span log-scaled, re-weight toward edges and duration.
- [x] Broken structures: keep a line whose break came after its last touch and within
      `4 * pivotBars` bars, marked broken, ranked behind every valid line, never the
      representative of a family that holds, never a consolidation target for a holding line.
- [x] Surface `broken` on `AutomaticTrendLine`; chart draws it dashed and still extended;
      scanner filters ignore it.
- [x] `npm run test:indicators` (39/39), `test:scanner-trendlines`, `test:shared-indicators`,
      `test:scanner`, `test:snr`, e2e `auto-trend-lines.spec.ts`.
- [x] Re-sweep the 60-symbol x 1D/1W benchmark set and report what each rule actually costs.
- [x] Verify PLTR 1D visually against the reference screenshot; update `ARCHITECTURE.md`;
      review section here.

## Review

**The reported chart reproduces exactly**, from the frozen `PLTR-1d` fixture at 2026-09-11 and
the reported settings (9 / 15000 / 3 / 3 / 0.40): resistance +0.238, +0.401 and -0.060, no
support. Running the same code as of 2026-07-31 draws the channel the user hand-drew in blue --
resistance -0.411 through 207.52 / 187.28 / 138.90, support -0.265 and -0.356, rail width
drifting 0.5-1.35 ATR. The August 11-14 gap cleared the upper rail by ~7 ATR, every line died at
once, 2026-08-14 drew nothing at all, and the slots then refilled with the only geometry left.
There were six surviving candidates in total, so nothing better existed to promote: the fix had
to be refusing to draw, not re-ranking.

**Three defects, one per line.** +0.238 and -0.060 were two-point lines: two of their three
touches sat 12 and 18 bars apart (one swing) with the third 109 and 151 bars away, because
clustering merged only within a fixed `pivotBars + 1`. +0.401 had three real touches and no
opposite side -- and a rising resistance over falling lows can never be broken, because it runs
away from price upward, so the integrity test validated it for free. All three were within 1 ATR
of price in 2/8, 4/8 and 3/8 of their own span; the July channel lines managed 6/8, 7/8 and 6/8.

**The floor is scoped to lines that flee price**, which is the asymmetry the report described.
Requiring corroboration of everything removed 82% of lines across the benchmark set and emptied
most charts. Requiring it only where not being broken proves nothing costs almost nothing and
still removes every line complained about. This is also what keeps VST's three-year rising
support and WDC's rising supports untouched: they are pressed against price and break when they
fail.

**Broken structures are kept for `4 * pivotBars` bars, dashed.** Scaling that window to the
line's own span kept a ten-month path on screen for a quarter after its break; recency is recency
in swing terms. The break in force is the first of the run price has not closed back from, so a
path price has been on the wrong side of for months ages out instead of renewing itself. Three
ordering rules follow from "a broken line never takes a slot from one still holding": it ranks
last, it cannot be the move-origin promotion, it cannot represent a family that contains a
holding fit, and consolidation cannot replace a holding line with one.

**Cost, measured over 60 symbols x 1D/1W, both settings sets** (`before -> after` lines):
at the reported settings 175 -> 189 on 1D and 165 -> 184 on 1W, of which 43 and 41 are broken;
charts with no lines at all fell from 4 to 2 and from 8 to 3. At defaults, 247 -> 251 on 1D and
239 -> 223 on 1W. Charts do not go dark -- the composition changes. Runaway lines on 1D fell from
78 to 60, and ten charts (HD, IBM, IWM, NEM, NKE, NVDA, ON, ORCL, PFE, PLTR) lost every one.

**PLTR 1D now draws two lines**: the descending channel top from the 2025-11-03 peak, dashed,
broken 2026-08-04, and the August rally's rising support, dashed, broken 2026-09-09.

**Tests.** `test:indicators` is 39/39 after re-pinning five expectations that encoded the old
policy, each with the reasoning in place: the stale-support test now asserts the line ends as a
*valid boundary* rather than vanishing; two ADBE origin tests assert the breakout keeps the path
only as broken; WDC's 445.77 pin moved to 438.97 because the same path now carries a fifth
contact over 188 bars; VST weekly loses the second rising fit that reached three contacts only by
counting two lows eight weeks apart on a ninety-week path. `auto-trend-lines.spec.ts` went from
**6 failing on HEAD to 2**, and both survivors (AAOI, ON) were verified failing on HEAD with the
sources stashed -- stale pins that predate this work. VST daily's expectation was updated for the
new dashed stroke, and the spec's canvas recorder now counts dashed strokes under their own key.

# Phone shell: one scrollable command row, a menu, and a rail that hides (2026-09-14)

## Ask

At phone resolution: put every command in the top row instead of hiding it behind the
`•••`, and let the row be swiped left and right. Put the menu button at the left end of
that row. Move the bottom navigation (Watchlist, Explore, Community, Chart) into that
menu and drop the bottom bar. Remove the drawing rail by default — leave a small tab
sticking out of the left edge that opens it. Mission: more screen for the chart.

## Plan

- [x] Propose the change in `design/proposals/mobile-shell-space.md`.
- [x] Draw it in `design/gallery/components/mobile-shell.html` + `design/gallery/preview.css`:
      menu button, scrolling command strip with edge fades, rail tab (closed and open),
      no bottom navigation, the menu sheet carrying the destinations.
- [x] Promote the spec into `design/DESIGN.md` (frontmatter + § Responsive Behavior).
- [x] App: menu button at the left of `.top-command-bar`, phone only, opens the menu.
- [x] App: stop collapsing commands into `•••` at phone width; scroll the row instead,
      with the menu pinned left and the guest's Log in / Sign up pinned right.
- [x] App: destinations move into the menu for both guests and signed-in users; the
      bottom navigation is gone.
- [x] App: the rail is closed by default on a phone; a tab opens it over the chart, so
      the canvas keeps the full width either way.
- [x] Re-point `tests/e2e/mobile-chart-shell.spec.ts` and `account-menu.spec.ts` at the new shell.
- [x] Verify in the browser at 393x852 / 360x640 / 320x568, both themes, guest and signed in.
- [x] Token parity, lint, typecheck; update `ARCHITECTURE.md`; review section here.

## Review

Three costs the chart was paying at phone width are gone, and the canvas took all of it:
the bottom navigation (56px + safe area of height), the drawing rail's 44px column, and
the `•••` that hid two thirds of the commands one tap deeper. The chart is now `100vw`
wide and `100dvh - 38px` tall, and the only chrome over it is a 14px tab.

**The row scrolls; nothing hides.** The `@media (max-width: 1200px)` block that collapsed
secondary commands behind **More chart actions** is now scoped `(min-width: 768px)`, so
that behaviour is Compact-only. Below 768px every trigger — replay, undo/redo, layout,
save, quick search, settings, fullscreen, snapshot, trade, publish, account — is in the
row and the row is the scroller. The row, not the bar, has to be the scroller, because a
`sticky` end sticks to its own scrollport and nothing else. Two rules make it actually
scroll rather than compress: `flex: 0 0 auto` on every child but `.header-spacer` (a
shrinking child squeezes itself to fit and the row never overflows), and lifting every
panel anchored in the row to `position: fixed` — `overflow-x: auto` makes the other axis a
scrollport too, so an absolutely positioned dropdown would be clipped inside a 37px strip.

**Only what must be pinned is pinned.** The ☰ is `sticky; left: 0`. The first attempt
pinned `.header-right-cluster` as well, which is what the old rule did — at ~700px wide it
stuck to the right edge and blanketed the row, so the phone opened on Trade/Publish with
the symbol nowhere in sight. Now only the guest cluster (two pills) is pinned, because the
sign-up path must never need a swipe; signed in, the cluster scrolls and its account
actions are in the menu too. A scroll listener writes `data-scroll-start`/`data-scroll-end`
onto `.chart-topbar` — not the row, since a fade anchored inside the scroller scrolls away
from the edge it marks — and those drive 12px gradients on the pinned menu, the bar's right
edge, and the guest cluster. No arrow buttons: on a 393px screen they cost more width than
they reveal.

**The rail is an overlay, not a column.** `.chart-stage` drops to one track and the rail is
absolutely positioned, translated fully off the left edge, sliding back over the canvas on
`data-mobile-rail="open"`. The plot therefore does not reflow when the tools appear, so a
drawing stays where it was drawn when the rail closes. `mobileRailOpen` is not persisted:
every load starts with the full canvas. The one trap here cost a test run — `will-change:
transform` on the rail makes it the containing block for its own `position: fixed` flyouts,
and unlike a transform, `transform: none` does not take that back, so all nine menus opened
38px low for the life of the page. Removing it fixed all five drawing-tool viewports.

**The menu is the only navigation surface.** `MobileNavigation` is deleted; its four
destinations are `.account-row`s in `AccountMenu` under a **Go to** group, with
`aria-current="page"` on the one already showing. The same dialog now serves guests, who
get Log in and Sign up rows where a signed-in user gets identity and Log out — so logging
out swaps the rows instead of closing the menu, and a failed remote logout reports itself
there rather than in a chooser. Sign-in reached from the menu keeps the full-screen
`presentation="menu"` chooser it always had; reached from the command row it stays the
centred dialog.

Design first, as the flow requires: drawn in `design/gallery/components/mobile-shell.html`
and `account-menu.html`, promoted into `design/DESIGN.md`, then implemented. Two values
changed during implementation and were corrected in the design first — the menu button is
38 × row height (matching the alert command beside it, not a 32px square), and the right
end is pinned for guests only.

Verified: `mobile-chart-shell.spec.ts` 27/27 and `account-menu.spec.ts` 4/4 pass, including
all nine drawing flyouts at six viewports from 320×568 up. Token parity reports all 2025
bare `var()` references declared; lint is clean of new errors; typecheck is clean apart from
the pre-existing `mdx/types` miss. Checked by hand at 393×852, 360×640, 320×568 and 900×700
(Compact keeps its `•••` and its rail column), signed in and signed out, both themes.

# Probe dot: sized off the anchor handle, and given an arrival (2026-09-14)

## Ask

The dot should appear in a transition rather than blinking on, and it should be 50% smaller
than the two handles a trend line shows at each end when it is drawn.

## Plan

- [x] Size the dot from `DRAWING_HANDLE_RADIUS` instead of its own literal.
- [x] Scale the ring and the chip gap with it, so the mark stays proportionate.
- [x] Fade the whole mark in and grow the dot, on an ease-out curve.
- [x] Keep frames coming while the transition runs, and forget the clock when nothing is hovered.
- [x] Redraw the gallery and update `design/DESIGN.md` before the app code ships.
- [x] Measure both in the browser rather than eyeballing.

## Review

`LINE_PROBE_DOT_RADIUS` is now `DRAWING_HANDLE_RADIUS / 2` -- 2.25 against the handle's 4.5 --
rather than a literal that could drift from it. The ring halves to 1px with it, and `LABEL_GAP`
is derived from dot + ring + 3.5 so the chip keeps the same clearance it had at the old size.
The relationship is the point: the handle is a grab target and the probe is a read-out, and
both can sit on the same line at once, so the read-out has to be the quieter mark.

The arrival is 120ms of ease-out cubic: the whole mark takes one `globalAlpha` and the dot
scales 0.4 -> 1. One alpha over both, because fading the dot while the chip popped reads as two
things arriving rather than one. `getLineProbeProgress` keeps the clock in a ref keyed
`paneIndex:indicatorId` -- paint-time state, since a transition re-rendering React sixty times a
second would cost more than the dot. It restarts only on a differently coloured line, so sliding
along one line does not re-fade it, and it is consulted even when nothing is hovered, which is
what forgets the clock so returning to a line animates again. While progress < 1 it calls
`markChartDirty` itself: the pointer has stopped, so nothing else would ask for the next frame.

Measured in the browser, not eyeballed. Sampling the chip's box luminance every frame from the
moment the pointer lands on a line gave 47.7% / 72.4% / 91.8% / 99.2% faded at 21 / 41 / 67 /
94ms, against 43.9 / 71.5 / 91.4 / 99.0 predicted by `1 - (1 - t)^3` over 120ms, settling at
108ms. A vertical scan through each mark read the dot at half the handle. Both themes checked.

`design/gallery/components/line-probe.html` gained a handle-versus-dot row and a looping
arrival, and `design/DESIGN.md` records both; the token parity test confirms all 2012 `var()`
references still resolve. 16 line-probe tests, drawing storage (17) and indicators (39)
unchanged; typecheck and lint clean.

# Hovered line value probe: landed and extended to every line (2026-09-14)

## Problem

The feature did not work in the app because it had never been merged. Its only commit,
`7083110`, sat alone on `feat/hovered-line-value-probe`, four commits behind `main`, and
nothing on `main` contained `features/chart/lib/line-probe.ts`.

The code itself was sound: cherry-picked onto `main` it conflicted only in `todo.md`,
typechecked, passed its 12 geometry tests, and answered on the first hover in the browser.
The earlier session's screenshots had looked dead because a hidden Browser pane freezes the
chart's rAF paint loop, not because the probe was broken.

Three kinds of line still did not answer, and all three are named in the request:
indicator connectors (`computed.segments` -- the trend lines a divergence plot draws),
indicator guide lines (`computed.guideLines` -- RSI's 30/70, MACD's zero), and the straight
edges of shape drawings, including `arrow` and `arrow-marker`, which are plain lines the
tool catalog happens to class as shapes.

## Plan

- [x] Find the previous session's work and restore it onto `main`.
- [x] Prove the restored code works in the browser rather than trusting the old notes.
- [x] `collectIndicatorSegmentLines`: take `computed.segments` whole, so a connector answers
      in every column it spans.
- [x] `collectIndicatorGuideLines`: full-width horizontals from `computed.guideLines`.
- [x] `getShapeProbeOutline`: the straight edges of shape drawings.
- [x] Wire all three into the price pane and the indicator sub-pane.
- [x] Unit tests for the new collectors.
- [x] Verify each case in the browser, in both themes.

## Review

`line-probe.ts` gained two collectors beside `collectIndicatorLineSegments`. They differ in
shape for a reason: a plot line is sampled at the hovered bar because it is a per-bar series,
while a connector is one straight line across many columns, so it is taken whole and read at
whatever column the pointer is in. Guide lines are horizontal by construction, so they carry
the same value everywhere they cross.

Guide lines are painted only on indicator sub-panes, so only that surface collects them; the
price pane collects connectors alone. The probe colours a guide line with `palette.text`
rather than the `palette.gridStrong` it is stroked in -- that token is a 0.2-alpha grid
colour, and a dot painted in it is invisible. This follows the rule the drawing branch
already used: the probe is a highlight and takes a legible colour, not the line's own alpha.

`getShapeProbeOutline` sits in the drawings painter next to the fib and pattern branches,
because `getDrawingRenderedSegments` returns nothing for shapes -- they are hit-tested as
areas. It lists only straight edges. Circle, ellipse, arc and curve are excluded on purpose:
they cross a bar column at two heights, so no single value belongs to that column. Vertical
edges are left in the list and dropped by the probe itself, which is the piece that knows a
column of a vertical line has no value.

Verified on a local dev server against live BTCUSDT 1D, signed in, in both themes, by
dispatching pointer moves at points computed to lie on each collected segment and reading
back the painted probe: trend line, horizontal line (`68,000.00`), ray, rectangle edge
(`60,535.57`), arrow (`65,267.87`), SMA and Auto Trend Lines overlays, the RSI pane's plot
lines, its 30/50/70 guide lines (`50.00`) and a MACD divergence connector (0.9px from the
pointer). 16 line-probe tests pass, up from 12; drawing storage (17), indicators (39), SNR
(37) and chart alerts (22) are unchanged; typecheck and lint are clean.

Not covered, deliberately: circle, ellipse, arc, curve and double-curve outlines, for the
two-values-per-column reason above.

# Hovered line value probe (2026-09-13)

## Goal

Hovering any line on the chart puts a small dot on that line inside the hovered candle's
column, labelled with the value the line carries at that bar. Covers user drawings
(trend line, ray, extended line, horizontal line/ray, channels, fib levels, pattern legs)
and indicator plot lines, on the price pane and on indicator sub-panes.

Read as: one dot at a time, snapped to the candle column under the pointer -- not a dot on
every bar at once.

## Plan

- [x] `features/chart/lib/line-probe.ts`: segment/column geometry, indicator-line segment collection.
- [x] `features/chart/lib/painters/line-probe.ts`: the dot + value label.
- [x] `paintDrawingsOnSurface` returns the line segments it painted when asked.
- [x] Price pane: collect overlay indicator segments, merge, probe, paint inside the plot clip.
- [x] Indicator sub-pane canvas: same, in the pane's value space.
- [x] Suppress while a drawing tool is armed, during a drag, and off the plot area.
- [x] Design: gallery page + DESIGN.md entry for the probe dot/label.
- [x] Unit tests for the geometry.
- [x] Browser verification in both themes.

## Review

`line-probe.ts` holds the geometry and `painters/line-probe.ts` the paint; neither knows
about React, candles or prices. `paintDrawingsOnSurface` gained one optional flag and a
return value, so the probe reuses the painter's own anchor projection rather than a second
copy of it; fib levels and pattern legs come from their render models, which
`getDrawingRenderedSegments` deliberately skips.

The probe is computed at paint time out of `paneHoverStatesRef`, not stored as hover state.
A pointer move already marks the chart dirty, so reading it in the frame keeps the dot
consistent with the geometry that frame was drawn with, and adds no React work.

The value is the line's y read back through the surface's own scale, never an interpolation
of the anchor prices: trend lines are stroked straight in screen space, so on a logarithmic
or percent scale the two disagree. Vertical segments are refused — a bar column of a
vertical line has no single value. Indicator plots answer only in styles that stroke a
connected path; histogram, columns, dots and cross are per-bar marks, and `breakBefore` and
null values are honoured so the probe never answers where no stroke exists.

One `tests/tsconfig.json` was added (`jsx: react-jsx`) because the drawing modules reach
`drawing-tool-catalog.tsx` through `drawing-tools`, which tsx could not transform under the
app's `jsx: preserve`. That was why no test had ever imported the drawing geometry.

Verified against live BTCUSDT 1D on a local dev server, in both themes, with an in-page
magnifier: trend line (`68,351.82`), horizontal line (`71,808.36`, matching its own axis
badge), the SMA 20 price overlay (`64,104.22`, matching the legend's `64.1K`), and the RSI
14 sub-pane (`47.66`, matching the pane legend's `47.66`). 12 new geometry tests pass; SNR
(37), indicators (39), drawing storage (17) and chart alerts are unchanged; typecheck and
lint are clean.

Not covered: shape outlines (rectangle, triangle, circle) and `computed.segments`
divergence connectors do not answer the probe. They are closed figures and point-to-point
annotations rather than lines carrying a value per bar.

# Auto Trend Line full-universe scan, restored and made deployable (2026-09-13)

## Problem

Scanning with the Auto Trend Line indicator answered "Partial search -- these conditions were
evaluated on the 284 most-traded of 12,956 candidates", with a different number every time. PR #401
fixed that by precomputing trend lines into the snapshot, but #404 reverted it after a VM deploy
failed. The revert deploy then succeeded, so the work has to come back with the deploy fixed.

Reading the two failed runs separates three things:

- Run 34767613208 (#401): `container scanner-scanner-1 is unhealthy`, and the automatic rollback to
  sha-1d90d66 -- an image that had been serving -- failed identically. Startup path, not the
  release. a0d0554 (#402) is the fix, and run 34769015077 confirms it: Healthy in 5s, not 32.
- Run 34769015077 (#402): the scanner passed, and the failure moved to the app slot's readiness
  gate -- one `curl /api/stocks?symbol=AAPL` returning 502 eighteen seconds after the container
  started, with `/api/ready` reporting market-data, scanner and supabase all ok. That probe is the
  only gate step taken once instead of retried.
- Run 34771130012 (#404, the revert): passed. Same code, same probe -- the 502 is a race, not a
  property of the release.

## Plan

- [x] Restore 859e417 and a0d0554 by reverting c73191f; confirm the tree matches sha-a31a1be.
- [x] Retry the app slot's candle probe (`gate_stock_candles`) instead of failing the deploy on one
      502; cover both a transient failure recovering and a slot that never serves candles.
- [x] Review the restored feature for defects rather than re-shipping it as-is.
- [x] Fix: a one-candle daily series was never marked searched, holding coverage open forever.
- [x] Fix: a settings row whose stored options drifted was repaired but never swept for.
- [x] Run the scanner in Docker against the local lake and prove the compose health gate passes.
- [x] Prove snapshot values equal a from-scratch per-scan rebuild.
- [x] Drive the scanner UI in the browser at the reported settings (lookbackBars 1500).
- [x] Update ARCHITECTURE.md
- [x] Sync the design system: `design/DESIGN.md` and
      `design/gallery/components/native-watchlist.html` both specified four collections.

## Review

**Restored (c859dc1).** `git revert --no-commit c73191f`. Trend lines are precomputed per registered
settings set again, and scanner readiness is published before the stale-series sweep.

**Deploy gate (7fe345d).** `gate_app_container` probes `/api/ready` up to 60 times and then probed
`/api/stocks` exactly once. That read reaches past the app into Redis, the lake and Postgres, and
`app/procharts/app/api/stocks/route.ts` returns 502 precisely when there is no cached snapshot and
the lake answers something other than `fresh` -- the state a slot recreated seconds ago is in.
`gate_stock_candles` gives it five attempts five seconds apart; `probe_stock_candles` keeps its
per-read diagnostic but no longer declares the deploy failed on its own. Both call sites (pre-cutover
gate and post-cutover public probe) use it. Two new cases in `scripts/tests/deploy-vm.test.sh`: a
`stock_flaky` curl stub whose first N reads fail proves recovery on attempt 3, and an always-failing
one proves the gate still rejects.

**Two defects found reviewing the restored code (b808697).** Both would have shown the user a
message rather than a clean scan:

1. `scannerTrendlineValues` returned an empty record before writing the ready marker. The snapshot
   worker deliberately keeps a row for a daily series of one candle, and a line needs two points, so
   that row could never be marked -- one stock listed yesterday would hold `complete` false for a
   scan over the whole universe and make strict exports refuse, permanently. The marker is now
   written before any candle is read: one bar is a conclusive "no line".
2. `registerTrendlineSettingSets` decided what was new from the insert's `xmax`. A row present but
   unreadable -- stored `options` no longer deriving its own signature, which a change to the
   shipped defaults causes -- conflicts on insert yet has no values anywhere, so it was repaired and
   never swept for. Registration now compares against the signatures the registry can actually
   serve, read fresh, and the conflict rewrites `options`. Skipped rows are logged.

**Verification.** Scanner tests 199/199 (3 skipped: they need a real PostgreSQL). App suite green
except `tests/candle-response-authority.test.mts`, which fails identically on stashed changes
(`Cannot find module 'client-only'`, a local node_modules gap). `deploy-vm.test.sh` green.

Against the local lake through the real container (`docker compose up --wait` reported Healthy, log
order `listening` then `acquired worker leadership` then the sweep):

| step | result |
| --- | --- |
| first scan at lookbackBars 1500 | `Auto trend lines are being calculated for 51 of 51 candidates`, no partial-search notice |
| after the sweep drained | 51 of 51 evaluated, `complete: true`, warnings `[]` |
| snapshot vs from-scratch rebuild | 51 symbols, 516 values, **0 mismatches** |
| single-candle stock seeded | `ATLOK@5:1500:...` written, universe 52, still `complete: true` |
| lookbackBars 3000 (over the 2,000-bar cap) | registers nothing, stays on the per-scan path |
| browser, `/scanner`, same settings | 44 of 44 results, "All results loaded", no Partial search banner |
| browser, a brand-new settings set | fill notice, then complete with 38 matches on the next poll |

**Not addressed.** A lookback wider than `SCANNER_TRENDLINE_SNAPSHOT_MAX_BARS` (2,000 bars, so
1,900 lookback plus warmup) still falls to the per-scan path and can still report a partial search.
That is the documented cost boundary -- the chart's 50,000-bar maximum is ~300 ms/symbol, an hour
per sweep of one interval -- not an oversight. Raising it wants a measurement, not a bigger number.

---

# Scanner deploy: readiness waited on maintenance (2026-09-13)

## Problem

`bash scripts/deploy-vm.sh` failed with `container scanner-scanner-1 is unhealthy`, and the
automatic rollback to sha-1d90d66 failed identically on an image that had been serving. Both
containers logged `listening`, then the stale-series sweep, then `acquired worker leadership` --
and were condemned at 32 seconds.

Not the trend-line change: the rollback image contains none of it and fails the same way.

`/health` answers 503 `leadership: waiting` until `workerLeadershipReady`, which was set last.
In front of it sat `pg_advisory_lock` (held by the outgoing container for its whole 20s graceful
shutdown) and a sweep that groups the entire candle lake. The healthcheck had no `start_period`,
so `interval: 5s` x `retries: 5` condemned the container at ~25-30s, and `docker compose up
--wait` treats the first `unhealthy` as terminal.

## Plan

- [x] Reproduce the 503: a non-leader answers `leadership: waiting` instantly, not a timeout.
- [x] Rule out pool starvation -- the probe returns in 10ms, so it is not waiting on a connection.
- [x] Measure the sweep: parallel seq scan, 36ms over 233,145 local rows, unbounded in production.
- [x] `worker-activation.ts` owns the order: start workers, publish readiness, then sweep.
- [x] Keep the sweep awaited, or it races the heartbeat on the one advisory-lock session.
- [x] `start_period: 90s` on the scanner healthcheck, measured against the 20s shutdown budget.
- [x] Regression tests for the ordering, the settle contract, sweep failure and revoked leadership.
- [x] ARCHITECTURE.md and review notes.

## Review

The deploy log contained its own diagnosis: the sweep line printed before the leadership line, and
the rollback reproduced it. Readiness was gated behind two waits that have nothing to do with
whether the process can answer a scan -- lock handover from the container being replaced, and a
full-lake `group by` that grows every day. The failure was therefore a race the deploy had been
winning by a few seconds and finally lost, on any image.

The fix inverts the order and leaves the sweep exactly where it was in every other respect: still
under the worker lock, still awaited inside `onLeadershipStart`. Awaited matters and is the one
non-obvious constraint -- `ScannerWorkerLeader` starts its heartbeat only after that callback
settles, and both use the single advisory-lock session, so detaching the sweep would queue a
multi-second scan ahead of a heartbeat with a 3s timeout and cost the process its leadership. The
test suite pins that: activation must not settle while the sweep is in flight.

`start_period: 90s` is defence in depth for the part the ordering cannot fix. Handover waits on the
outgoing container's graceful shutdown, so no code change makes the incoming container the leader
sooner; the probe simply must not spend its retries while a container waits its turn.

Verified locally by clearing the leaked advisory locks, restarting, and reading the log order
(`listening` then `acquired worker leadership`), then by running two instances: the second reports
`waiting` while the first holds the lock and flips to `acquired` within three seconds of it
exiting.

# Auto trend lines see every stock (2026-09-13)

## Problem

A trend-line scan reported `Partial search - These conditions were evaluated on the 284
most-traded of 12,956 candidates`. The number moves because it is derived, not sampled:
`refine.ts` rebuilds trend lines on the request path under a 1.5s CPU budget and divides that
budget by the measured per-symbol cost, which scales with the lookback the filter asks for.

Measured on the frozen 61-symbol daily corpus (M3 Max):

| lookback | bars | ms/symbol | symbols the budget buys | full universe |
| -------- | ---- | --------- | ----------------------- | ------------- |
| 750 (default) | 850 | 4.72 | 454 | 61s |
| 1500 (reported) | 1600 | 10.44 | 284 | 135s |

284 is exactly `floor(1500 / (3.3 x 1600/1000))`. No request-path budget reaches 12,956
candidates, so the cap cannot be raised -- the work has to leave the request path.

## Plan

Trend lines join Supertrend, the MACD pivot divergence and the volume-scored S/R levels in the
snapshot, where a filter reaches the whole universe. They differ from those three in exposing
settings, so the snapshot cannot hold every parameterization: it holds the ones scans actually
ask for, registered in a small table and dropped when unused.

- [x] Migration 031: `scanner_trendline_settings` (venue, interval, signature, options, usage).
- [x] `scannerTrendlineValues` writes a ready marker, so "computed, no line" is distinguishable
      from "not computed yet"; export the column set a scan must read for one settings set.
- [x] `trendline-settings.ts`: register/touch a set, LRU cap per venue+interval, idle prune,
      full re-enqueue on a newly registered set.
- [x] Snapshot worker computes every registered set for the series it refreshes, reading the
      history the widest set needs.
- [x] `runScan` registers the sets its filters name, reads their columns from the snapshot, and
      reports fill progress instead of truncation; strict callers refuse while filling.
- [x] `refine.ts` keeps trend lines only for sets past the snapshot bar cap.
- [x] Tests: settings registry, worker, scan coverage, refine skip, existing suites.
- [x] ARCHITECTURE.md, browser verification, review notes.

## Review

Trend lines were the only snapshot-worthy condition still rebuilt per request, and the reason was
cost, not principle: they expose seven settings, so there is no single value to store. The fix is
to store the settings sets scans actually ask for. `public.scanner_trendline_settings` records a
`(venue, interval, signature, options)` row, `runScan` registers what its filters name, and the
refresh worker computes every registered set alongside the base metrics. The signature is already
half the stored column key (`ATLR@5:1500:3:3:0.35:0:0`), so a registry row names exactly the keys
it writes, and a default-settings scan keeps the bare `ATLR` columns and saved filter identities it
had.

Four bounds keep this from becoming an unbounded multiplier on every refresh: four active sets per
venue/interval evicted least-recently-used, a seven-day idle prune, a 2,000-bar ceiling past which a
set stays on the per-scan path (the chart allows 50,000 bars, about 300ms per symbol -- an hour per
sweep), and a full interval re-queue only when a set is genuinely new.

The subtle part was distinguishing "searched, no line" from "not searched yet". Both store no level,
so a filling sweep would have read as "no matches" -- the same silent under-report the cap produced,
with a different cause. `scannerTrendlineValues` now writes `ATLOK<signature>` whenever the geometry
ran, and the scan counts candidates missing it to disclose fill progress. Strict exports refuse while
filling, matching SNR.

Measured, not assumed. The cap's 284 is exactly `floor(1500 / (3.3 x 1600/1000))`, which is how the
1500-bar lookback was identified from the reported number alone. Snapshot parity was checked against
the local lake by rebuilding all 46 filled symbols from their own candles: 486 values, zero
mismatches. End to end, a fresh custom set reported 0 of 51 candidates, then 51 of 51 with 31 matches
once the sweep drained -- no partial-search notice at any point, and the browser showed the fill
notice in the informational bar and then "All results loaded".

The registry SQL is covered against a real PostgreSQL rather than a fake, because three of its rules
belong to the database: `xmax = 0` separating an insert from a touch, the LRU cap as a subquery inside
its own DELETE, and `do nothing` leaving queued work in place. `clock_timestamp()` rather than `now()`
for `last_used_at`, or two sets registered in one transaction would share a timestamp and evict
arbitrarily.

Not done, deliberately: no `SCANNER_ALGO_VERSION` bump. The trend-line keys are additive and the
registry drives their own sweep, so the version stamp -- which exists to re-enrich every row -- would
only add a rebuild the sweep already performs. A first scan after deploy discloses its fill and
clears.

# Auto trend line: the contact still in progress (2026-09-13)

## Plan

Keep the shared detector and the chart/scanner boundary. Let the contact the last candle is making
count, and let it decide which fit of one path is drawn.

- [x] Reproduce the reported AVGO weekly line from the frozen fixture and measure why 1D differs.
- [x] Rule out touch-separation rules: no bar or ATR threshold separates the reported line from an
      approved fixture whose touches sit 10 bars and 1.5 ATR apart.
- [x] Count one unconfirmed visit when the last candle is holding the line, well inside tolerance.
- [x] Represent a family by a live member with no fewer touches than the seed.
- [x] Verify the frozen corpus, all three indicator suites, scanner suites, types and the browser.
- [x] Update architecture and review notes.

## Review

The newest contact can never be a confirmed pivot, because the candles that would confirm it have
not formed. On a daily chart that costs nothing; on a weekly one it removes the contact price is
making right now. AVGO was exactly that: 1D drew the support price sits on, 1W drew a steeper fit
through a region price had already left. Candle-edge consensus then preferred the steeper fit,
because a line that rides price collects more edges than one it bounces off.

Two changes, both in `calculateAutomaticTrendLines`. One unconfirmed touch cluster is appended when
the last candle contacts the line — within half the contact tolerance, holding for three candles,
starting more than a pivot width past the last confirmed contact. And a family is represented by a
live member with at least as many touches as the seed. The confirmation delay, tolerance, integrity
checks and scoring are untouched, and `touchIndices` still carries confirmed clusters only so
duplicate detection compares confirmed swings.

Measured first, not guessed. A 14-bar separation rule was built and rejected: it fixes AVGO and
empties 56 of 244 contexts. An ATR departure rule was built and rejected: WDC weekly needs 2.0 ATR
while AVGO needs more than 2.38. The approved wick-sweep fixture has touches 10 bars and 1.5 ATR
apart, which is indistinguishable from the AVGO line's 11 bars and 2.38 ATR — no separation
threshold can tell them apart, so separation is the wrong discriminator. What differs is that price
is on one line and has left the other.

Results on the frozen 60-instrument corpus, both timeframes: 699 to 698 lines, 18 empty contexts
unchanged, 201 of 244 contexts identical. AVGO weekly 390.54 to 358.45, against its own daily
357.37 — the two timeframes now agree, and the value matches the line drawn by hand. AAOI daily
99.32 to 103.89, the fit its last low of 104.08 rests on; its test expectation is updated with that
reason. ON daily/weekly, WDC daily/weekly and VST daily/weekly are unchanged.

Validation: 32/32 trend-line consensus, 7/7 origin, 119319/119319 indicator checks, 15/15 scanner
trend-line, 37/37 SNR, scanner and shared-indicator suites pass; shared-core TypeScript passes. The
chart was driven in the browser with the indicator active and painted its lines with no runtime
error — the 502/401/DNS console entries are the scanner service and Supabase not running locally.
`tests/indicators.test.mts` needs `tsx`, not bare `node`, as its npm script already specifies.

# Auto trend line pivot families (2026-09-12)

## Plan

Keep the shared detector and existing chart/scanner boundaries. Group alternate fits of the same trend and select a line anchored at the extreme pivot, using each candle's own ATR for deviation.

- [x] Inspect daily/weekly screenshots and shared candidate selection.
- [x] Reproduce ON daily duplicates and cover the weekly line with regression tests.
- [x] Select one representative from the lowest support pivot (highest resistance pivot), favoring contacts within local ATR × 1.1.
- [x] Verify focused tests, chart/scanner parity, Playwright chart behavior, and DevTools diagnostics.
- [x] Update architecture and review notes, commit/push task files, and remove temporary artifacts.

## Review

Added a final comparison between already established trend-line families. Contacts and all
geometry samples use ATR14 at their own candles with a 1.1 multiplier; the lower support origin
or higher resistance origin wins only with at least as much contact evidence and recency.
Direct comparisons, direction, span, and overlap checks preserve distinct paths. Consolidation
reduces the original selected set without filling released slots. Existing precise fits,
discovery tolerance, settings, and chart/scanner boundaries stay unchanged.

Frozen ON data reproduces the reported daily values 72.67/68.08/63.55. The corrected daily
chart has one support from the April 2025 low of 31.04 to 68.08; weekly remains 67.96.
The public API fixtures preserve the source response, including one duplicate daily exchange
session and `x-candle-confirmed: false`; they are screenshot regressions, not certified market data.

Validation: indicator and shared-indicator suites pass; all 32 trend-line regressions pass,
including reflected resistance, budgets 1/2/3/8, and a volatility-shock test that detects use of
latest ATR instead of historical ATR. All seven Playwright tests pass; the ON zoom/timeframe
test also passes separately after exposing the April origin. Screenshots were visually checked,
then removed. Browser errors and CDP exceptions are empty. Shared-core TypeScript passes.
Application TypeScript remains blocked by existing missing `mdx/types`; file lint reports ten
existing errors before the edited section and none in the change. A 240-call paired benchmark
measured 8.61 ms median / 9.72 ms p95 versus 8.56 / 9.77 ms at HEAD.

# Drawing tools in narrow windows (2026-09-12)

## Plan

Keep the existing chart component boundaries and menu controls. Fix the responsive CSS that clips drawing menus inside the scrollable rail below 768px.

- [x] Inspect the screenshot, drawing rail, mobile CSS, and design contract.
- [x] Reproduce the clipped menus at the screenshot width with Playwright and DevTools hit testing.
- [x] Keep drawing menus outside the rail's scroll clip and within the available chart viewport.
- [x] Verify menu selection, drawing creation, short-window scrolling, touch input, and desktop behavior.
- [x] Update architecture notes and this review, commit and push task files, and remove test artifacts.
- [x] Resolve the later merge conflict with `main`, preserve both task records, and recheck the merged chart.

## Review

At 724x948 on production, the trigger opened its menu state but the scrollable 44px rail clipped the absolute menu. DevTools hit testing at a menu item reached the chart canvas. The mobile CSS now uses fixed menu positioning below the command bar, caps height above bottom navigation and the safe area, and relaxes desktop minimum widths below 382px. The menus remain inside the drawing rail's DOM, preserving outside-click handling. No React state, drawing logic, dependencies, or design tokens changed.

Local Playwright and CDP verification at 724x948 confirmed a visible, clickable menu and a rendered trendline after two canvas clicks, with no page or console errors. All 28 Playwright cases passed: 22 existing mobile-shell/drawing-thickness cases and six viewport regressions at 724x948, 724x400, 393x852, 360x640, 320x568, and 1280x948. Each viewport case opens all nine menus, checks first/last-item hit testing and scrolling, selects a tool, and creates a trendline; the 400px-high window also verifies rail scrolling. Phone cases use touch input. Emoji images are mocked to keep menu checks independent of CDN latency.

Design-token parity and scoped ESLint pass (20 existing lint warnings). TypeScript still reports the existing unrelated `mdx-components.tsx` import of missing `mdx/types`; no task files appear in its errors. Review also caught the Magnet menu's 330px minimum width, covered by the 360px regression. Temporary browser artifacts and the local server were removed. The fix is committed and pushed on `codex/chart-capacity-benchmark`; production deployment remains pending.

Merge follow-up: integrated `main` at `1c462c2` for PR #392. The only conflict was the two independent additions at the top of this file; both records are retained. Architecture changes merged automatically, and the drawing CSS and viewport tests remain unchanged. All six drawing viewport cases and 26 automatic-trend regression tests pass after the merge. DevTools at 724px confirms that the fixed menu receives clicks, with no page errors. No production deployment was performed as part of the conflict resolution.

# Auto trend line consensus (2026-09-12)

## Plan

Improve the shared chart/scanner calculation so competing lines along one price path select the strongest candle consensus. Keep confirmed anchors, break rejection, independent structures, user settings, and deterministic bounded computation. Work in `ProCharting-auto-trend-consensus` on `codex/auto-trend-consensus-20260912`.

- [x] Inspect shared calculation, chart/scanner consumers, existing regression coverage, and project guidelines.
- [x] Reproduce the AAOI fan and candidate-ranking weakness with historical and synthetic fixtures.
- [x] Improve path grouping and consensus ranking without suppressing separate market structures.
- [x] Test mirrored resistance, sideways channels, corrections, gaps, scaling, prefix causality, option limits, and scanner/chart parity.
- [x] Evaluate daily/weekly market histories with SMA/EMA 7, 20, 150, 200; separate weekly-up/daily-down results when present.
- [x] Run focused Playwright/DevTools verification, type/lint checks, and bounded performance comparison.
- [x] Update architecture and review with evidence and limits.
- [x] Commit, push, create the correction result worktree, and clean task-owned temporary files.

## Review

Implemented candle-consensus representatives, symmetric touch-family grouping with temporal bounds, and quality-based display budgeting. Added persisted minimum/maximum confirmed-touch span settings, automatic defaults, legend context, and UI documentation. AAOI's exact screenshot baseline (99.41/108.42/86.50) becomes one 99.3249 support contacting 31 distinct sessions.

Validation passed: all 119,311 existing indicator assertions, 17 new regression tests, scanner/chart level parity, shared indicator helpers, 288 historical/option/scaling/length cases across nine stocks on daily/weekly bars, 12 bounded performance cases, three focused Auto TL browser scenarios, and four adjacent canvas scenarios. Targeted TypeScript checks and changed app-file lint pass. Full app typecheck still reports the original missing `mdx/types`; shared-source lint has the same ten pre-existing errors and no new findings. The historical report preserves unconfirmed API flags and duplicate-session/source discrepancies. Dense 1,500-bar stress cases average up to 31.455 ms; more thorough grouping adds work compared with baseline.

See `docs/benchmarks/auto-trend-consensus-2026-09-12/README.md` for reproducible data, method, trend context, and limits, and `delivery.md` for controls, previews, verification, and the separate weekly-up/daily-correction result worktree. An exploratory geometry comparison preserved both reference structures in 95/97 previously qualifying cases; this is an improvement to line selection, not a guarantee of every preferred drawing or investment returns. Implementation `99ced53` is pushed on `codex/auto-trend-consensus-20260912`; isolated correction result `43e0a35` is pushed on `codex/auto-trend-1w-up-1d-down-20260912`. Both worktrees were verified, and temporary test builds, dependency links, and screenshots were removed. Production deployment is not part of this branch delivery.

# Chart reliability and rendering fixes (2026-09-12)

## Plan

Use the completed production benchmark as the baseline. Reproduce each failure locally, preserve the existing chart feature/services boundaries, and fix the smallest responsible layer. Keep source authority, revision handling, DST, and price precision intact. Preserve unrelated untracked files and do not change `.env`.

- [x] Review benchmark evidence, deployed source contracts, project guidelines, and relevant performance guidance.
- [x] Reproduce rapid stock subscription changes and transient stream rejection; distinguish admission pressure from permanent client failure.
- [x] Fix stock stream lifecycle/retry behavior without weakening admission limits; add focused regressions and verify the final subscription set.
- [x] Reproduce stale/undersized stock bootstrap behavior; fix coverage/freshness/reconciliation contracts and protect fast valid previews.
- [x] Reproduce indicator-related continuous idle work; fix invalidation/formatting causes with bounded caches and stable React inputs.
- [x] Run relevant unit/integration/type/lint checks and Playwright/CDP scenarios; compare the same workloads before and after where valid.
- [x] Update ARCHITECTURE.md and add a fix review with measured results, remaining market-hours limits, and any deployment requirement.
- [x] Commit each issue separately, push the fixes, and remove task-owned temporary files and processes.

## Review

Implemented three focused fixes and pushed their separate commits: stock coverage/freshness (`d62f5c4`), managed stream recovery/subscription settling (`7447f4a`), and oscillator idle rendering/bounded formatter caches (`a9fcaf8`). The stream cooldown survives subscription edits; server admission limits remain intact. Five new stock regressions fail against baseline and pass with the fix. The original indicator regression reproduced 45 idle legend updates in 400 ms.

Validation: 153 unit/integration tests passed, with one optional real-Redis integration skipped; seven Playwright scenarios and local native-EventSource/Next HTTP probes passed. TypeScript and scoped ESLint passed (existing warnings retained). All 16 panes and 11 intervals loaded in the controlled dev fixture; idle legend updates were zero, with 3.46% main-thread occupancy. Interaction remained costly at 79.99%, so workspace-wide paint invalidation is documented as further work, not claimed resolved. Stock APP/AAPL recovery and daily/weekly price rendering passed DevTools runtime/console checks; crypto switching also passed.

Updated ARCHITECTURE.md and docs/benchmarks/2026-09-12/fixes.md with contracts, evidence, rerun commands, and limitations. Production deployment and market-hours equity throughput validation remain pending. No production settings, `.env`, or unrelated user files were changed.

# Chart capacity and architecture benchmark (2026-09-12)

## Plan

Measure the deployed chart through its real UI and market-data paths while observing the production server over read-only SSH. Follow existing feature boundaries and the candle-flow report. Preserve a repeatable stock benchmark for market hours; distinguish weekend stock loading from live crypto throughput. Do not change production configuration or `.env`.

- [x] Read project guidelines, prior performance/candle-flow findings, layout options, and supported timeframes.
- [x] Establish deployed release, server baseline, isolated authenticated browser, and safe measurement boundaries.
- [x] Build a reusable Playwright/CDP benchmark with sanitized results and timestamped scenarios.
- [x] Run 1/2/4/8/12/16-pane ramps, repeated series, mixed timeframes, and distinct symbols for crypto and stocks.
- [x] Cover all 11 chart timeframes; compare first-observed/subsequent API loading, settled updates, interaction, resizing, and pane removal/reopening.
- [x] Profile limiting scenarios, correlate server samples, and verify errors, candle visibility, memory, and stream cleanup.
- [x] Rank evidence-backed architecture improvements and document observability gaps and a market-hours rerun procedure.
- [x] Update ARCHITECTURE.md and this review, validate benchmark scripts with Playwright/DevTools, remove temporary artifacts, and commit/push task files.


## Review

Measured maximum 16-pane layouts for crypto and stocks across all 11 intervals, with read-only server monitoring and isolated 165-request API sweeps. Added reusable browser/API/server tools, sanitized evidence, a stock market-hours launcher, and an evidence-ranked architecture report. Fresh stock configuration reproduced stream admission failures; a stale two-bar stock bootstrap showed that HTTP success and cache age do not establish freshness. Browser profiles identified repeated rendering/formatting work and substantially higher idle work with indicator panes.

A proposed proxy change was withdrawn after actual Caddy cancellation tests failed to establish that cause. No production application/configuration changes were made. Market-hours stock and multi-client capacity remain explicitly unmeasured. Playwright/CDP validation produced 99 browser observations; all 165 isolated API responses passed tuple checks, with partial/freshness limitations recorded separately. Four local Caddy cancellation cases passed. Script syntax, formatting, JSON parsing, local evidence links, credential scanning, and whitespace checks passed. Temporary browser/proxy files and remote monitoring sessions were cleaned up. Delivery branch: `codex/chart-capacity-benchmark`. Existing unrelated untracked files are preserved.

# Candle rendering flow graph and infographic (2026-09-12)

## Plan

Document the current Next.js chart path using its real endpoint and function names. Keep the existing feature boundaries; this is an explanation of the implementation, with no application behavior changes.

- [x] Read project guidelines and identify the active chart workspace and market-data service.
- [x] Trace initial requests, response validation, pane state, live updates, and Canvas candle geometry.
- [x] Create a source-linked report and flow graph, plus a readable infographic.
- [x] Verify the explanation against the source and inspect the visual with Playwright and browser diagnostics.
- [x] Add the discovered flow to ARCHITECTURE.md, review, and remove temporary verification artifacts.
- [x] Commit and push only this task's deliverables.
- [x] Merge the latest `main`, preserve both task records, rerun checks, and push a conflict-free branch.

## Review

Traced the Next.js chart's active Canvas 2D path, including request sharing, HTTP preflight, browser/server snapshots, the stock lake, live WebSocket/SSE updates, replay, dirty-frame scheduling, and wick/body geometry. Added a source-linked report, a responsive flow graph with SVG/PNG exports, and a generated infographic. No application behavior changed.

The report's 21 pinned source links point to existing files and valid line anchors; the worked candle coordinate example checks out. Playwright inspection passed at 1600px desktop and 390px mobile widths with no horizontal overflow. The SVG has no text outside its bounds. Browser console, CDP Runtime, and CDP Log diagnostics report no errors. SVG capture used CDP after the Playwright screenshot operation timed out. The graph and infographic were visually reviewed, including regular-versus-hollow candle scope. SVG XML and local artifact links pass validation. Temporary QA scripts, screenshots, and logs were removed; final graph/infographic images are deliverables. Merging `main` preserved the weekly-price implementation and both documentation records, and the report now covers the stable Yahoo weekly/monthly period-anchor step; the post-merge checks passed. Delivery branch: `codex/candle-rendering-flow-docs`. Pre-existing unrelated untracked files are outside this task.

---

# Weekly chart price consistency (2026-09-08)

## Plan

Compare 1W with 1D using live chart requests and focused source inspection. Fix
only the faulty candle data or rendering boundary, following the existing chart
feature/services layout. Keep daily, intraday and other venues stable. Work in
an isolated branch because another task is editing the main checkout.

- [x] Read project guidelines and trace weekly provider/candle loading paths.
- [x] Reproduce the price discrepancy with live API and Playwright/CDP evidence.
- [x] Add a focused regression that fails before the root-cause fix.
- [x] Implement the smallest fix and run relevant unit, type and lint checks.
- [x] Verify daily/weekly switching in Playwright and inspect DevTools diagnostics.
- [x] Update ARCHITECTURE.md and record review evidence.
- [x] Commit, push and clean only task-owned test artifacts.

## Review

Completed implementation and verification on 2026-09-12.

- Preserved raw Yahoo weekly/monthly period-start timestamps when their OHLC
  fields are null. The valid live candle retains its own OHLCV and receives
  that stable native key. Malformed timestamp anchors are ignored.
- Existing persistence protections remain unchanged. An earlier native anchor
  can replace an old moving-key row without triggering the later-key guard.
- Demonstrated both new period-anchor regressions fail before the fix and pass
  afterward. Full market-data suite: 303 passed, one host-specific `flock`
  integration test skipped. Market-data TypeScript build passed.
- Playwright: APP, AAPL and BTC daily/weekly/daily transitions passed, including
  stock SSE price changes, candle count, visible price-axis label and OHLC.
  Chrome DevTools Protocol runtime diagnostics and console assertions were clean;
  visually inspected the weekly APP screenshot. UI data/auth were local fixtures.
- Real Yahoo provider read returned APP close 323.9599914550781 for both 1D and
  1W, with the weekly candle anchored at 2026-09-07T04:00:00Z.
- Formatting and diff checks passed. Browser spec ESLint passed. Source ESLint
  has the same four pre-existing findings as HEAD; service `.mts` tests are not
  included in the repository's typed-lint tsconfigs. No unrelated lint fixes.
- Updated ARCHITECTURE.md. Kept .env and the user's other checkout untouched.
  Rebased onto the latest main branch, preserved both task logs, reran all three
  browser checks successfully, and removed task-owned screenshots, traces, build
  output and dependency symlinks. Production deployment is outside this branch change.

---

# Deleted drawings returning across app releases (2026-09-08)

## Plan

The September 5 fix reconciles tabs using an in-memory baseline, but an older
release can still overwrite the plain drawing array after a deletion. Once the
deleting tab reloads, that overwrite is indistinguishable from a new drawing.
Keep the chart feature's existing storage boundary and add a browser-local
deletion record that survives reloads and ignores stale whole-array writes.

- [x] Trace the previous fix, drawing hydration, deletion, history and storage events.
- [x] Reproduce a legacy release restoring deleted APP drawings after a reload.
- [x] Persist deleted IDs, reconcile them on load/save/storage events, and preserve intentional undo.
- [x] Add focused unit and Playwright regressions for stale releases, multiple tickers and storage failures.
- [x] Run relevant tests, TypeScript/lint checks and browser DevTools diagnostics.
- [x] Update ARCHITECTURE.md and review the final diff.
- [x] Commit the focused fix and clean task-generated browser artifacts.
- [x] Push the delivery branch and open PR #383 for review.

## Review

Reproduced all four APP/BTCUSDT legacy overwrite cases before the fix: deleted
drawings returned both live and on cold reload. The chart now records deleted
IDs separately from the legacy drawing array, including deletions observed from
old clients. Hydration and reconciliation honor these markers. Undo/redo carries
explicit restoration intent across partial failures; markers are added before
array writes and removed only after restored drawings are published.

Seventeen drawing-storage and six history unit tests pass. After rebasing onto
main `41a0f1b`, all 26 Playwright drawing/history/timeframe tests passed. A final
review found that a failed journal-clear retry must re-read the already merged
drawing array; the added regression and three affected restore cases passed
after that correction (27 distinct browser cases overall). CDP runtime/console
diagnostics are clean. Scoped ESLint has no errors; new helper/unit formatting
and whitespace checks pass. Browser servers and generated artifacts were cleaned.
App TypeScript checking reports only the previously documented missing
`mdx/types` declaration. No environment, server data, or unrelated code is changed.

The journal cannot infer historical deletions already overwritten before an
updated tab observed them; those returned drawings require deletion again.
Storage remains browser-local and synchronous writes are not cross-tab transactions.
Existing `.ua/`, `stock-screener-filters.md`, and `tradingview-stock-screener-gap.md`
are preserved as unrelated work. `.env` remains unchanged.

Delivery branch: `codex/durable-drawing-deletions`. The main-branch integration
preserves the stock recovery changes; only this drawing fix's six files differ.
Review: https://github.com/rabinovich101/ProCharting/pull/383.
No production deployment was performed.

---

# Recover failed row-epoch deployment (2026-09-08)

## Plan

The deployment of previously blocked PR #381 passed initial probes, switched
traffic, retired the old app, then failed real stock reads. Restore the proven
release first, diagnose the observed database connection waits, and make failed
shared-service deployments restore the prior release automatically. Keep the
unvalidated row-epoch implementation out of the release path and retain applied
migration history. Preserve `.env` and unrelated user files.

- [x] Read the provided failed deployment log and confirm the active release.
- [x] Dispatch rollback to verified release `2a7e94652a85ec57a5b47f628ea56ec037dc271f`.
- [x] Revert PR #381 source while retaining already-applied migration 030.
- [x] Verify exact rollback release in real Playwright/CDP: MNST/AAPL/MSFT and reload each show 300 daily candles with live feeds, REST/SSE 200, and no browser/request errors.
- [x] Diagnose connection-wait evidence and document uncertainty without guessing a leak or database limit.
- [x] Retain the exact old Caddy snapshot and app slot through the drain period and repeated confirmed public probes; record release state only after they pass.
- [x] Capture the live release tag before shared-service mutation and recover its app/lake/scanner images on deployment failure, disabling migrations and recursive recovery.
- [x] Test initial-success/late-failure, failure before app launch, recovery failure, and successful release ordering.
- [x] Update architecture and incident evidence, complete independent review, and publish the source recovery in conflict-free PR #382.
- [x] Verify the emergency rollback release and preserve sanitized browser evidence.
- [x] Clean disposable database and dependency resources; final source-release CI/deployment is tracked on PR #382.

## Review

The log proves connection acquisition timeouts across market-data,
backtest, and scanner workers, but does not distinguish slow queries, locks, or
connection leaks. The final stock gate ran after the prior app had been stopped;
its failure left the failing release live. Correcting that release lifecycle is
required independently of the candidate's unresolved scanner/backtest rollout.

---

# Restore stock chart availability (2026-09-08)

## Plan

Restore service first, then remove the failing implementation from the release
branch so a later deployment cannot reintroduce it. Preserve the user's layout
colors, applied migrations, original evidence, `.env`, and unrelated files.
Keep the unproven row-epoch replacement isolated until every shared reader has a
safe cold-rollout path.

- [x] Reproduce stock failures and compare crypto/no-split controls.
- [x] Identify full-history initial adjustment repair as the request blocker.
- [x] Roll back production through the existing deployment workflow.
- [x] Verify real stock rendering, REST/SSE, and DevTools after rollback.
- [x] Revert faulty runtime on a separate branch while preserving the theme fix.
- [x] Add real confirmed stock reads to candidate and public deployment gates.
- [x] Validate backend build/tests and independently compare restored runtime.
- [x] Finish gateway checks: 77 passed; full deployment suite and real public stock probes passed.
- [x] Publish and merge reviewed source recovery: PR #380; all required CI checks passed.
- [x] Verify successful deployment 34242852811 and exact public merge `2a7e94652a85ec57a5b47f628ea56ec037dc271f`; final Playwright/CDP chart checks passed with the reload-count caveat recorded.
- [x] Record final delivery and preserve the blocked candidate on its remote branch.
- [x] Resolve the user-reported candidate merge conflict, keep PR #381 in draft, and clean task-owned browser/test artifacts.

## Review

The first change caused the outage: daily charts waited for repair of unrelated
old minute history. Production was restored to `c0bebb`; Playwright confirmed
300 daily candles each for MNST, NVDA, and MSFT with successful REST/SSE and no
DevTools errors. Original MNST price discontinuities remain unresolved.

The source recovery restores that exact stock runtime and keeps the theme fix.
Migration 029 remains because it has already been applied. Candidate/public
stock reads supplement readiness and fail on pending, empty, or invalid data.
They detect shared-backend failures but do not automatically roll back services.

The replacement candidate remains isolated: its new PostgreSQL regressions pass,
but scanner/batch/backtest history coverage would not survive a cold rollout.
Do not deploy it. See `docs/qa/stock-chart-recovery-2026-09-08.md` for evidence,
release constraints, and the missed coverage in the original implementation.

---

# Layout setup dark-theme colors (2026-09-08)

## Plan

Restore the layout popover's shared header-menu palette. Keep the existing chart
feature boundary, layout selection, sync behavior, and compact dimensions intact.
The root cause is a paper-white `--surface-light` background override paired with
dark-theme foreground tokens; removing the panel's background and ink overrides
lets `.header-panel` own both theme-aware colors.

- [x] Inspect the recording, relevant component/CSS, and design guidelines.
- [x] Draw and inspect a small gallery reference using the existing menu palette.
- [x] Remove only the layout panel's conflicting background and ink overrides.
- [x] Verify dark/light states, selection, sync controls, and compact sizing with Playwright and browser DevTools.
- [x] Run relevant design checks and review the diff.
- [x] Update design/architecture documentation and this review; commit and push.
- [x] Remove task-generated browser artifacts and stop temporary processes.

## Review

Removed exactly two palette overrides from `.layout-panel`; its existing
`.header-panel` class now supplies the themed background and foreground. Added
a compact gallery specimen and documented this inheritance contract. No React,
layout persistence, interaction, or environment configuration changed.

Playwright reproduced the original white-on-white dark panel before the fix.
Afterward, Chromium DevTools computed styles matched Manage layouts exactly in
both themes: dark background `color(srgb 0.116706 0.0828235 0.192)` with
`rgb(255, 250, 255)` ink; light background `color(srgb 0.96 0.96 0.96)` with
`rgb(31, 22, 51)` ink. Visual app/gallery comparison, hover/focus, sync toggling,
two-chart selection, Escape dismissal, and 1024x768 containment passed with zero
page errors or DevTools runtime exceptions. The existing design token parity
check passed (7 canvas token comparisons; all 2011 CSS variable uses declared).
`git diff --check` passed; independent review confirmed the two-line app scope.
The temporary Playwright spec and screenshots are removed after verification.
Existing untracked `.ua/`, `stock-screener-filters.md`, and
`tradingview-stock-screener-gap.md` are preserved as prior work.

---

# MNST historical candle integrity (2026-09-08)

## Plan

Trace the isolated below-price candles to persisted OHLCV tuples and provider
adjustment semantics. Keep reconciliation in the shared market-data service and
retain the existing chart feature, gateway, and cache boundaries. Preserve `.env`
and unrelated working files.

- [x] Read applicable repository rules and inspect provider, repair, and cache contracts.
- [x] Compare fresh MNST lake/provider history; identify the split and the prior SIP-only repair gap.
- [x] Add split metadata, per-symbol adjustment epochs, leased reconciliation, and atomic audited replacement across stored intervals.
- [x] Guard ordinary fetches, backfills, and external ingest against a changed adjustment basis.
- [x] Invalidate complete server/browser history; reject stale pagination, HTTP, SSE, and pending responses.
- [x] Repair a 5,000-row MNST capture in isolated PostgreSQL using live providers; verify exact keys and zero isolated lower points.
- [x] Run scoped unit/integration tests, build, Playwright, and Chrome DevTools inspection.
- [x] Finish independent concurrency review and its final targeted regressions.
- [x] Update ARCHITECTURE.md, API documentation, and durable QA evidence.
- [x] Commit and push task changes; remove generated QA artifacts and temporary processes.

## Review

MNST's August 11, 2026 two-for-one split exposed mixed stored price bases: 4,956 of
5,000 candles were still twice the current adjusted price, while 25 isolated older
candles were already correct. The prior adjustment repair targeted SIP data and
ordinary refresh only revisited eight days. The fix re-fetches authoritative whole
rows rather than filtering prices or rescaling mixed history arithmetically.

Split metadata and a persisted epoch now govern ingestion and whole-history cache
invalidation. All stored intervals publish together with a durable audit;
provider omissions, changed metadata, or concurrent writes leave the repair
pending. Historical Yahoo event windows and external producers receive fresh
metadata checks so a split inside the ordinary 15-minute check interval cannot
introduce mixed rows. Pending responses carry their epoch; later obsolete work
cannot overwrite recovered history.

The isolated live-provider repair preserved all 5,000 timestamps, completed in
about 3.2 seconds, and left zero isolated lower points. Playwright also inspected
real MNST history from 2013 through 2026 and cached/repaired response races;
DevTools reported no runtime or console errors. Full market-data and scoped
upstream/gateway/browser tests passed. Final verification includes 310 market-data tests, 13 PostgreSQL adjustment
tests, 58 upstream tests, 48 final gateway/browser checks, and the expanded
Chromium regression. Evidence and release limits are recorded in
`docs/qa/mnst-candle-integrity-2026-09-08.md`.

Scoped source lint and market-data build pass. Baseline comparison confirms the
same 12 pre-existing errors in server/backfill lint; app TypeScript has the existing
missing `mdx/types` declaration. Automatic repair has a 250,000-row per-symbol cap
and requires provider coverage for every stored interval. Delivery branch: `codex/mnst-candle-integrity`. Production deployment
and reconciliation remain outstanding. No production or `.env` changes made.

# SNR plot-style settings follow-up (2026-09-08)

## Plan

Match the reference video's per-plot menu while reusing the shared indicator series contracts, chart painter and settings persistence. Keep the six SNR plots independent and default them to Line. Scanner level calculations remain shared and unaffected by visual choices.

- [x] Inspect the reference video, existing settings controls, shared painter and menu design recipe.
- [x] Draw all eleven styles and the Price line toggle in the menu gallery; review both themes and promote the specification.
- [x] Extend shared plot contracts and painter for line/step breaks, step diamonds, histogram, cross, area/breaks, columns and circles.
- [x] Add accessible per-plot menus with selected glyphs, keyboard navigation, viewport-safe placement and saved Price line/style choices.
- [x] Verify independent settings, reset/cancel/save behavior, actual canvas geometry and browser interactions with Playwright and DevTools.
- [x] Update architecture and review notes, run scoped checks, commit and push to the follow-up feature branch.
- [x] Remove generated QA artifacts and stop temporary servers, preserving the original recording and unrelated user files.

## Review

Each of the six SNR plot controls now opens the video's eleven style choices and
an independent Price line toggle. The selected glyph updates immediately; keyboard
navigation, menu dismissal, viewport clamping, hidden-row disabling, Cancel,
Defaults and saved-layout reload are covered. Shared style IDs, safe normalization,
settings maps and the existing painter avoid duplicate rendering or calculation.
Line remains the default. Explicit break variants split missing data, histogram
and columns keep distinct widths, step diamonds mark points, and areas/bars remain
finite on logarithmic and inverted scales. Price line uses the latest valid value,
including when that point is outside the viewport. All numerical SNR levels remain
unchanged by visual settings.

Validation: all 16 Playwright/CDP SNR tests passed (9 existing and 7 added), with
no unexpected runtime/console/network errors. Four desktop/compact dark/light
screenshots were reviewed against the gallery and source video. Eleven painter
and four adapter/history tests passed; the 19 shared-math and 3 scanner-pending
tests also pass. The full indicator regression passed 119,311 checks. Scoped
ESLint and design-token parity pass. App TypeScript reports only the existing
missing `mdx/types` module. Independent review found no blocking defects.

The original SNR PR #376 has merged; this follow-up uses
`codex/snr-plot-style-settings` from the matching current main baseline.
Architecture and design specifications are updated. Implementation commit
`20a67e9` is pushed, and draft PR [#377](https://github.com/rabinovich101/ProCharting/pull/377)
contains the follow-up. Generated screenshots and browser metadata are removed;
temporary servers are stopped. The original video and unrelated untracked user
files remain. No production or `.env` changes were made.

# Multi-timeframe support and resistance (2026-09-08)

## Plan

Reuse the shared scanner-core Candle/Series and support-level filter contracts. Implement the supplied Pine valuewhen event semantics once; chart daily, weekly and monthly resistance/support as six green/yellow/red lines and use the same levels for scanner filters. Keep feature UI in its existing chart/scanner boundaries, with no new state library or duplicate renderer. Preserve higher-timeframe history, avoid future-data leakage, and surface incomplete data instead of claiming complete scans.

- [x] Inspect shared indicator, catalog and support-level scanner paths and applicable repository guidelines.
- [x] Implement shared retained extreme-event levels and daily/weekly/monthly chart alignment with boundary tests.
- [x] Register SNR with a 34-bar input and six line plots using the existing indicator settings and rendering interfaces.
- [x] Add SNR support/resistance scanner filters with shared length/timeframe/distance contracts and job integration.
- [x] Verify history requirements, filtering before pagination, missing-data behavior and chart/scanner numerical parity.
- [x] Validate chart and scanner UI in Playwright and inspect browser console/network via developer tools.
- [x] Run relevant tests, type/lint checks, review changes and update ARCHITECTURE.md.
- [x] Commit, push and remove temporary test artifacts, preserving existing untracked user files.
- [x] Submit the review to CI and inspect its checks; live check status is tracked on PR #376.

## Review

Implemented six independent normal SNR lines with the supplied default 34 and the video's
configurable 35-bar example. Existing chart/scanner contracts own settings, signed distance,
filter identity, sorting, rendering and export. Shared Pine retained-event logic handles ties,
old retained events, young listings, calendar boundaries and replay cutoffs. Both paths use
daily-derived higher timeframes because production has 12,930 daily symbols but only 109
native weekly and 14 monthly symbols. First-day IPOs receive OHLC/SNR-only snapshots.

Default-34 levels are precomputed by the existing daily job under scanner-v7. Missing snapshots
and missing SNR keys remain explicit; strict jobs/exports reject incomplete coverage. Custom
periods use certified adaptive history windows, database UTC aggregation, bounded/coalesced
background work and cancellable 202 polling before final filtering/pagination. Exports prewarm
through GET to preserve their admission quota and never download a pending JSON response.

Validation: 22 shared/chart/history tests and 3 gateway pending tests passed; 21 stock-route
tests passed. The full indicator regression passed 119,311 checks. App scanner/export,
shared-catalog and design-token parity regressions passed. All 15 Playwright/CDP checks passed,
including line styles/settings, long history, refresh recovery, polling, cancellation and exports.
Real PostgreSQL tests passed 270 combinations against the shared OHLCV/level oracle. Scanner
service build and full suite passed: 170 tests passed, with two optional database tests skipped
in the ordinary run; the new PostgreSQL parity test also passed separately against a real database.
Scoped lint has no errors. App TypeScript retains only the preexisting missing `mdx/types` module.

Read-only production validation: default-34 readiness returned in 1.99 seconds and correctly
reported all 12,750 scanner rows awaiting v7 enrichment. Custom 35M evaluated 12,750/12,750
stocks with 964 matches: cold 117.7s, warm database 27.4s, cached repeat 0.878s. Actual HTTP 202
polling completed in 32.55s and strict export returned the same 964 rows. This is an exact
full-universe query check against stored lake data; production deployment and the v7 snapshot
rebuild have not been performed. No production data or `.env` changes were made.

The snapshot-job dry run processed 50 real daily stock series in 777ms; all 50 captured
snapshots contained six finite SNR levels, with zero failed/removed rows. Reads used a
read-only database connection and writes were intercepted in memory. RSS rose from 56MiB
to 134MiB for the 50-symbol batch, so concurrent worker units need matching memory headroom.

Architecture and design documentation updated. QA processes and generated artifacts are cleaned;
existing unrelated untracked files remain. Implementation commit `c80083b` is pushed to
`codex/snr-multi-timeframe`; draft PR #376 is open with CI check status tracked on the pull request. Production remains unchanged.

---

# Account watchlist sync for mobile (2026-09-07)

## Plan

The native screen currently displays fixed sample collections even after login.
Website membership currently lives in browser storage, so account authentication
alone cannot synchronize it. Add one account-owned database document for the
watchlist library and its active selection, migrate the existing website library
only when no cloud document exists, and consume that same document on mobile.
Keep transport and lifecycle code feature-owned, with pure shared wire contracts
and no web renderer imports into native. Preserve existing sections, symbols and
ordering; never merge demo collections into authenticated account data.

- [x] Trace native collections, account ownership, and website persistence.
- [x] Add database schema/RLS and website account persistence with safe migration.
- [x] Load native collections from the authenticated account with refresh, empty/error states, and account isolation.
- [x] Preserve provider identity and website section/member ordering in native quote rendering.
- [x] Add regression coverage for account loading, cross-account isolation, refresh and persistence failures.
- [x] Apply/verify required schema and website delivery through existing deployment workflow.
- [x] Run type/lint/tests, Playwright with console/network checks, and XcodeBuildMCP native validation.
- [x] Update architecture/setup documentation, review, commit, push and remove generated test artifacts.

## Review

Replaced authenticated native sample collections with account-owned database
watchlists and added the missing website persistence. Existing cloud rows win
initialization; the first signed-in browser account can migrate its legacy
library once. Owner caches, generation guards and a serialized website queue
prevent account mixing and stale-read overwrites. Native remounts on account
changes, cancels pending work and refreshes membership while active. Saved section
order and exact symbol venue identities are preserved. Native badge rendering also resolves the
displayed ticker and retains catalog ink colors for saved stock identities. Quote requests now batch
at provider caps (50 Yahoo, 40 Binance), retaining partial results and cancellation.

Validation so far: mobile typecheck/lint and 59 unit tests passed; all 22 mobile
Playwright cases passed, with 17 affected watchlist cases rerun after batching.
Website 26 unit tests, 24 targeted Playwright cases, scoped ESLint and page-error
checks passed. Production app-image CI also passed. Web standalone typecheck reports the existing missing mdx/types
module; no new runtime file diagnostics. Native XcodeBuildMCP simulator build,
installation and rendered watchlist passed after restarting the intended Metro
checkout. React Native DevTools itself fails with a pageAgent/live-metrics error;
its raw debugger socket gives no CDP replies, so authenticated native fixture
inspection is covered by browser tests rather than claimed as a device result.

Migration 028 was applied to the production database and the transactional RLS
smoke passed: owners can manage their library, other accounts and anonymous
callers cannot access it, and all synthetic test data was rolled back. Website
release c50a86ab6fba8c97a480a5514bc4f6581d625102 passed the production health
gates and the signed-in Brave library migrated successfully. The visible website
picker and database library matched, including an existing empty saved list that
is retained unless the user requests deletion. `.env` was not changed. Existing unrelated untracked files are kept.

---

# Native iPhone development setup (2026-09-07)

## Plan

Use the existing ProCharting iOS development app and shared website authentication.
Configure local Apple signing, build for the connected physical iPhone, then install
and connect it to Metro from this checkout. Document the reproducible development
workflow without changing application code or backend configuration.

- [x] Configure the Personal Team and create a development signing certificate.
- [x] Build for the connected iPhone and verify the resulting code signature.
- [x] Start development-client Metro from this checkout on an available LAN port.
- [x] Install the development app on the physical iPhone.
- [x] Trust the developer profile and launch the installed app.
- [x] Verify the physical app connects to the current native runtime.
- [x] Update the mobile runtime documentation and review the final diff.

## Review

Personal Team signing is configured in the ignored generated iOS project. A signed
device build succeeded with an explicit physical-device destination, and strict
deep code-signature verification passed. The installed XcodeBuildMCP version's
combined build-and-run command used a generic iOS destination despite receiving
a device ID, so the build used direct `xcodebuild` with the physical destination
and automatic provisioning flags. XcodeBuildMCP installed the app on the physical
iPhone 17 Pro. After the user trusted the developer profile, launching ProCharting
with the development-client URL succeeded. Metro bundled `index.ts`, and its React
Native inspector confirmed `com.procharting.mobile` connected from the iPhone.
An Xcode device screenshot also verified the Watchlist, fetched quotes and Menu on
the physical screen.
No runtime error was reported; the existing Supabase lock deprecation warning
remains. The profile includes this device and expires on 2026-09-14 at 14:34:33 UTC.

Development-client Metro now runs from this checkout's `app/mobile` directory on
LAN port 8098. The unrelated Metro process in the home directory was left untouched.
The website callback is deployed. Successful real-account Google/GitHub sign-in
on the physical phone has not yet been verified. Earlier setup notes below record
the state at their original validation time and are superseded by this review.
README and architecture guidance now describe the intended checkout, development
client startup and device trust requirements without assuming a fixed worktree.
`git diff --check` passed for these documentation changes.

---

# Native Google and GitHub account access (2026-09-07)

## Plan

Extend the native account feature with the website's Google and GitHub providers.
Keep a single Supabase project and account database, browser authorization in the
system authentication session, and session completion/persistence in the existing
native controller. Verify the exact Expo Go callback constraints and current
website redirect configuration before choosing the return path. Use PKCE and
validate callback destinations; keep provider secrets on the existing backend.

- [x] Verify official Expo/Supabase support and existing provider/redirect configuration.
- [x] Choose and document the supported native callback and Expo Go behavior.
- [x] Promote native Google/GitHub chooser design and implement provider actions.
- [x] Implement browser authorization, cancellation, callback validation and session exchange.
- [x] Verify provider redirects, callback failure/cancellation, session persistence and logout.
- [x] Run relevant unit/type/lint/bundle checks, Playwright/DevTools and XcodeBuildMCP validation.
- [x] Update architecture/review, commit/push and sync the active native checkout; clean QA artifacts.

## Review

Google, GitHub and Email now share the recording's native chooser. Native provider
authorization uses the existing Supabase gateway and provider registrations. A
transient SDK client holds the PKCE verifier in memory, requires S256 before opening
the system browser, validates the fixed callback and random state, then exchanges
the code and adopts the session into the existing SecureStore client. The main
email client keeps its original flow so website confirmation/recovery still work.
Cancellation, timeout and late results cannot establish a new session.

The website relay forwards only a code/error and state to the hardcoded native
scheme. Review identified browser fragment inheritance on GoTrue error redirects;
an explicit empty fragment clears that data. Two real-browser regressions verify
successful-code and denied-provider redirects with Chrome DevTools diagnostics.

Validation: the full native unit suite (including 13 new SDK integration tests),
native TypeScript/lint, 16 mobile Playwright tests, 15 website auth tests, two relay
browser tests and web/iOS/Android exports pass. Gallery light/dark and native
simulator views were reviewed. XcodeBuildMCP built and installed the development
client on iPhone 17 Pro / iOS 26.5; both real provider login pages open and cancel
back to the guest chooser without errors. No provider credentials or consent were
submitted; successful exchange/session adoption use controlled SDK test responses.

Expo Go cannot register this OAuth callback. The installed/development app supports
providers; Expo Go and the browser preview explain the runtime boundary and retain
email access. Physical iPhones are paired but unavailable, with no local signing
identity, provisioning profile or development team configured. No Apple account or
device settings were changed. The website callback must be deployed before a real
provider login can complete. The earlier email-menu PR #371 is already deployed;
this extension is delivered separately on `codex/native-social-auth`.

Delivery: PR #372, with the clean active Expo checkout fast-forwarded and dependencies
installed. Expo Go Metro 8087 now uses explicit `--go` and the deployed public config
endpoint without a build-key override. Google/GitHub runtime guidance, email login
errors from the real backend, Back and Menu were rechecked there. The native
development client remains available on Metro 8098; unsolicited app callback links
do not establish a session. Owned QA artifacts are cleaned, preserving running
development servers and unrelated user files. The local full website typecheck is
still limited by the existing missing `mdx/types` dependency; CI is running separately.

---

# Expo Go Menu and shared website authentication (2026-09-07)

## Plan

The previous change targeted the responsive web chart; Expo Go runs the independent
`app/mobile` package from the clean `ProCharting-mobile` worktree on Metro port 8087.
Implement this interface using the existing native Watchlist palette and the video's
full-screen account layout. Keep composition in `app/`, session/network logic in
`features/auth`, and reusable navigation in `components/`, following the existing
Bulletproof React boundaries. Keep Watchlist mounted beneath the account modal.

Use the website's existing Supabase gateway and accounts for email login, signup,
confirmation, recovery and logout. Add a public JSON configuration endpoint using
the same server resolver; permit an explicit public build-key override before that
endpoint is deployed. Store native sessions with Expo SecureStore, refresh only in
foreground, and route email confirmation/recovery to the website's existing pages.
Do not present unsupported native OAuth completion as a working sign-in method.

- [x] Identify the actual Expo checkout and reproduce the disabled native Menu.
- [x] Draw/review/promote the native account screens using the established mobile palette.
- [x] Enable native Menu and compose its full-screen modal without losing Watchlist state.
- [x] Add shared-gateway auth configuration, secure persistence, lifecycle and email flows.
- [x] Verify configuration safety, signup/recovery behavior, login/reload/logout and failures.
- [x] Run native type/lint/unit/bundle checks and Playwright/DevTools verification.
- [x] Fast-forward the clean active Expo worktree, install dependencies, restart its Metro as needed, and validate in Expo Go through XcodeBuildMCP.
- [x] Update architecture and setup notes; commit/push task changes and clean QA artifacts.

## Review

The Expo app now opens a full-screen account Menu using the recording's layout and
the existing native palette. Email login, signup, recovery and logout use the same
website Supabase gateway and accounts. SecureStore persists native sessions;
foreground lifecycle controls refresh. Watchlist search state survives opening
and closing Menu. Unconfirmed accounts receive explicit confirmation guidance.

Validation: 37 native unit tests, 15 Playwright interaction tests with browser
runtime diagnostics, TypeScript, lint, Expo dependency compatibility, design-token
parity and production web/iOS/Android bundles pass. Public configuration endpoint
tests pass. Nine gallery views were reviewed in both themes. Account tests wait for
the modal slide to finish before capturing the full-screen layout; all four account
cases pass after that verification improvement.

The clean active `ProCharting-mobile` worktree was fast-forwarded to this implementation,
dependencies installed, and its Metro server restarted on port 8087 with the existing
public auth configuration supplied through its environment. No `.env` changes were
made. The LAN project URL is `exp://192.168.1.26:8087`; Metro stays running for the user.
Expo Go needed a full close/reopen to discard its old hot-update error.

XcodeBuildMCP on iPhone 17 Pro / iOS 26.5 verified the native chooser, Back, signup
fields, login, recovery navigation, safe areas, and invalid credentials from the real
website auth gateway. No signup or recovery emails were sent. Successful login,
session persistence and logout use controlled backend responses in Playwright;
a live successful account login was not exercised. Native text entry works, but
software-keyboard overlay behavior was not verified because the simulator used a
hardware keyboard and its toggle required unavailable macOS Accessibility permission.
Android was bundled, not device-tested. Generated QA artifacts were removed.
Delivery: `codex/native-account-menu`, PR #371. The new public configuration endpoint
is included for deployment; this running Expo instance uses the public build override.

---

# Mobile Menu and shared account access (2026-09-06)

## Plan

Keep navigation in `features/chart` and authentication in `features/auth`, following
the existing feature boundaries. Reuse the website's Supabase singleton, account
identity, confirmation and recovery flows. The supplied TradingView recording is
a layout reference; account providers and branding remain ProCharting's.

- [x] Inspect the recording, current mobile shell, shared auth flow, and design rules.
- [x] Draw and review the mobile navigation, account menu, and login chooser in the gallery.
- [x] Add five mobile navigation destinations using the current chart/widget routes.
- [x] Keep Menu available to guests and authenticated users; show account actions when signed in.
- [x] Add the reference's full-screen login chooser using the existing auth dialog and providers.
- [x] Preserve email login/signup/recovery, OAuth return URLs, and persisted account sessions.
- [x] Report logout failures using the SDK's actual session state, including local logout with failed remote revocation.
- [x] Verify login, reload, logout, failure, provider redirect, keyboard focus, and both themes with Playwright and browser diagnostics.
- [x] Fix the verified recovery retry bug: a failed revoke clears the SDK session, so retry must send the validated in-memory user token explicitly instead of falsely succeeding.
- [x] Run focused auth checks, lint, type checks, and design-token validation.
- [x] Update architecture and this review; commit and push only task files; remove temporary QA artifacts.
- [x] Resolve integration conflicts with main, preserve both gallery recipes and task histories, and verify the combined menu before pushing.

## Review

The mobile chart now has the recording's five-tab navigation and full-screen Menu
login chooser. Signed-in accounts receive account identity, settings, help, and
logout. Email login, signup, confirmation, recovery, and OAuth continue through
the website's existing Supabase singleton and same-origin gateway. The website
and app are interfaces of this project and share the same account database.

Testing exposed two real lifecycle defects: native-dialog removal did not restore
the Menu trigger, and recovery logout retry could falsely succeed after the SDK
cleared its local session. Cleanup now restores focus; recovery retains the current
validated user token only in memory and uses it for global revocation retry,
including after a token refresh. No password update repeats and no session is restored.

Validation: 27 auth/Menu Playwright tests and 19 mobile-shell tests pass, including
light/dark screenshots, keyboard navigation, session persistence, failed remote
logout, OAuth return URL, and refreshed-token recovery. Chrome DevTools runtime
diagnostics are empty. The 10 auth middleware/public-config checks pass. ESLint
reports no errors (non-null assertion warnings remain). Application TypeScript is
blocked only by the existing missing `mdx/types` dependency in `mdx-components.tsx`.
Live public auth settings confirm Google, GitHub, email, and signup are enabled
on the existing website origin; provider completion and real account credentials
were not exercised. Menu-only logo/provider masks fix contrast in both themes;
the final four Menu cases pass after this correction. Design-token parity passes.
Task changes are delivered on `codex/mobile-account-menu`; temporary screenshots,
traces, and the gallery server are cleaned up, preserving unrelated user documents.

Integration review: merged current `main` into the menu branch. The shared gallery
retains both account-menu and native Watchlist styles in their separate namespaces;
this log retains all task histories from both branches. The seven Menu and drawing
thickness Playwright cases pass on the combined branch, including browser runtime
diagnostics. Design-token parity and conflict/whitespace checks pass.

---

# Mobile real market-data integration (2026-09-06)

## Plan

Keep the existing Bulletproof React feature split: metadata-only catalog, validated quote
adapter, a cancellable foreground refresh hook, and native components consuming nullable
quote state. Use the existing stock/index and Binance endpoints without backend changes.
Detailed checklist: [mobile integration plan](docs/mobile-live-integration-plan.md).

- [x] Inspect mobile app and existing backend contracts; initialize CodeGraph.
- [x] Implement metadata-only symbols, validated API reads, lifecycle and visible data status.
- [x] Validate unit, browser/DevTools and native iOS behavior.
- [x] Update docs/review, commit, push and clean task artifacts.

## Review

The mobile Watchlist now uses real backend quotes, refreshes its active collection, pauses
in background, retries failures and keeps open details current. Unavailable/unsupported
quotes display em dashes; failed refreshes retain prices marked stale. Fixed the native
loading-to-price auto-fit issue and covered the preview proxy's interrupted-body failure.

Validation: 25 unit/HTTP tests, 11 Playwright tests, TypeScript, lint and all three platform
bundles pass. Real reads returned 21 stock/index and 10 crypto quotes; browser DevTools was
clean. XcodeBuildMCP on iPhone 17 Pro / iOS 26.5 verified real prices, details, refresh, tabs
and foreground recovery. Android device testing and account/cloud-list integration remain
future work. Quote receipt time is not a provider timestamp; prices may be delayed.

Delivery uses `codex/mobile-live-quotes`. Full review and limits are in the detailed plan.
No `.env` or existing backend files changed.

---

# Expo Go SDK 57 compatibility (2026-09-06)

## Plan

The mobile app was pinned to SDK 55, while the user's installed Expo Go supports
SDK 57. Upgrade the independent mobile runtime to the official SDK 57 dependency
matrix; keep the Watchlist layout and feature boundaries unchanged.

- [x] Confirm the SDK mismatch and official Expo 57 / React Native dependency versions.
- [x] Upgrade mobile dependencies and regenerate the lockfile.
- [x] Update startup instructions and architecture version references.
- [x] Validate dependencies, TypeScript, lint, unit tests, and all platform bundles.
- [x] Check Watchlist in Playwright/DevTools and Expo Go 57 using XcodeBuildMCP.
- [x] Commit, push, and remove temporary QA artifacts.

## Review

Upgraded to Expo 57.0.20, React Native 0.86.3, React 19.2.3 and compatible native
modules. Explicitly aligned the Expo DOM WebView peer because pnpm retained its
SDK 55 version across the upgrade. Expo-required TypeScript 6 uses TypeScript-ESLint
8 with the existing ESLint 8 legacy configuration. The Watchlist source/layout
is unchanged; setup instructions now describe current Expo Go and clearing Metro.

Validation: Expo dependency check and all 21 Expo Doctor checks pass; TypeScript,
ESLint, 7 unit tests, and 6 Playwright tests pass. Web/iOS/Android production
bundles export successfully. Chrome DevTools reports no runtime/log errors.
XcodeBuildMCP verified the app on iPhone 17 Pro / iOS 26.5 with Expo Go 57.0.9:
startup, Apple search, AAPL quote details, close, and cancel all pass. The served
manifest confirms SDK 57.0.0 / runtime exposdk:57.0.0, and native logs contain no
compatibility or app-runtime errors. Android was bundled, not device-tested.
No changes to the existing web app or `.env` files.

---

# React Native Watchlist app (2026-09-06)

## Plan

See `docs/mobile-architecture.md` for scope, module ownership, future data integration,
and the Bulletproof React adaptation. Implement in isolated branch
`codex/react-native-watchlist`; preserve the original checkout's unrelated changes.

- [x] Inspect project rules, Watchlist contracts, and supplied video.
- [x] Record architecture, scope, native data boundaries, and visual decisions.
- [x] Draw and review the mobile Watchlist reference; promote scoped design tokens.
- [x] Set up independent Expo/React Native TypeScript package and scripts.
- [x] Build Watchlist first screen, section rows, list tabs, search, and quote sheet.
- [x] Validate types, lint, dependencies, bundles, and search/sort behavior.
- [x] Compare phone layouts and interactions using Playwright and DevTools.
- [x] Run and inspect native iOS app using XcodeBuildMCP.
- [x] Update architecture and review, commit, push, and remove QA artifacts.

## Review

Implemented an independent Expo SDK 55 / React Native 0.83 app in `app/mobile`,
following feature ownership and the repository's no-`src` convention. Watchlist
opens first with the recording's white palette, dense quote rows, list tabs, and
fixed navigation. Search, category selection, section-preserving sorting, and
quote sheets work locally. Other destinations are disabled. Reference/illustrative
prices are labeled demo data; no live feeds, account sync, or credentials are used.

Validated: TypeScript and ESLint pass; 7 unit tests and 6 Playwright tests pass;
Expo dependency compatibility and all 20 Expo Doctor checks pass; production
web, iOS, and Android bundles export successfully. Browser checks cover 320/402/768px,
search/empty state/clear, tabs, sorting, details, fixed navigation, and scrolling.
Chrome DevTools reports no runtime/log errors; rows measure 60px and keyboard
focus is visible. Native iPhone 17 Pro / iOS 26.5 checks passed with XcodeBuildMCP: initial screen,
company search, clear/cancel, Stocks, sorting after scrolling, AAPL details,
closing sheets, fixed chrome while scrolling, and returning to Watchlist at SPX.
CUA selected the native sort radio because XcodeBuildMCP's parser omitted radio
roles. Native logs contain no ReactNativeJS/uncaught/invariant/fatal errors.
The native check caught and corrected iShares badge text wrapping.

Android was bundled, not exercised on an Android device. The dark gallery is a
future reference; this app intentionally ships the video's light appearance.
The existing web application, backend, original checkout changes, and `.env`
remain untouched.

---

# New High / New Low accuracy audit (2026-09-06)

## Plan

Keep the existing feature split: UI drafts in `features/scanner`, shared matching in
`packages/scanner-core`, and history aggregation in `services/scanner`. Preserve rolling
windows including the current daily candle and avoid changing existing saved query semantics.

- [x] Trace screenshots through editor, evaluator, daily aggregation, and coverage notices.
- [x] Audit live stock history and identify the missing 1-day candidate.
- [x] Test all 4,300 supported calendar counts, preset periods, comparisons, ranges,
      validation boundaries, missing levels, and saved-filter conversions.
- [x] Disable unavailable Above high / Below low directions with an explanation and safe
      handling of existing saved filters.
- [x] Fix silent missing-history coverage in preset periods and misleading candidate-cap
      notices; make the empty-result suggestion apply to all filter types.
- [x] Complete Playwright verification, browser DevTools diagnostics, lint and TypeScript.
- [x] Skip expensive range aggregation when the requested history is known to be unavailable;
      verify the PostgreSQL execution plan.
- [x] Finish production source-value comparisons and the idle longest-window timing check.
- [x] Update architecture/review, commit/push task changes, clean temporary artifacts.

## Review

The editor disables Above high and Below low because rolling levels include the current
daily candle. Existing saved filters retain their API meaning; zero-offset comparisons
reopen on the supported side with the comparator reversed. Missing preset history now
produces explicit coverage warnings, and the UI no longer describes a history gap as a
most-traded candidate limit or repeats the same warning. Refreshed custom windows cannot
reuse stale levels. PostgreSQL checks the history boundary before scanning a requested
range; EXPLAIN ANALYZE verifies zero range-scan executions for an unavailable 10-year window.

Validation: 147 scanner-service tests pass with no failures or skips, including real
PostgreSQL comparisons for every one of the 4,300 supported numeric periods. Service
TypeScript passes. The application scanner suite and 45 exhaustive option tests pass.
The targeted Playwright matrix passed 37 tests; five affected cases passed again after
the final saved-filter changes. Desktop/mobile checks include both system color settings
and empty Chrome DevTools runtime/error diagnostics. Changed application source passes
ESLint; the E2E file has only nine pre-existing non-null assertion warnings. Full app
TypeScript remains blocked by the existing missing `mdx/types` dependency in
`mdx-components.tsx`; no unrelated dependency changes were made.

Production audit: all 12,741 stock snapshot OHLC values match their exact source candles;
209,262 available fixed/custom high/low comparisons match independently aggregated stored
history. All ten preset result sets and four custom eligibility sets have zero false
positives or negatives. Coverage thresholds were checked for all 4,300 numeric periods;
the full-market source-value checks cover representative windows, not every possible
period/stock combination. The idle public 10-year scan returned HTTP 200 in 8.39 seconds,
with 4,521 covered stocks and 8,220 missing sufficient history. This used the deployed
code; caches were not cleared and preceding audit reads may have warmed database pages.
The new SQL guard's production speedup has not been measured.

TRBG has only two daily records from its first stored day; its missing full 1-day coverage
is real. Snapshot dates span July 17 through September 4, so source-relative correctness
does not establish current-market freshness for every stock. All Time means available
stored history, not a verified lifetime record. No production data or `.env` was changed.
Full methodology, counts, freshness dates and limitations are recorded in
[`docs/reports/scanner-high-low-audit-2026-09-06.md`](docs/reports/scanner-high-low-audit-2026-09-06.md).
Delivery branch: `fix/daily-crosshair-time-badge`. Changes are committed and pushed for
deployment; this task did not deploy them. Task-created browser images, temporary audit
files, credential helpers and PostgreSQL containers were removed. The two pre-existing
untracked stock-screener reports were preserved.

### PR #359 conflict resolution

Keep the completed high/low audit above and the separate completed Stochastic/MFI work
from `main`. The older, unfinished version of this same audit plan is superseded.

- [x] Inspect the conflict and merge the current `origin/main` into this branch.
- [x] Preserve both completed work records and remove the stale duplicate audit plan.
- [x] Review automatic merges and run scanner regressions plus Playwright/DevTools checks.
- [x] Commit and push the merge, verify PR mergeability, and clean browser artifacts.

Review: both completed records are preserved exactly, with only the superseded initial
audit plan removed. The automatic architecture/test merges retain both features. The
application scanner suite and all 45 extreme-option tests pass; the service suite passes
148 tests, with only the opt-in disposable PostgreSQL integration test skipped. Service
TypeScript passes. All eight targeted Playwright checks pass, including desktop/mobile,
both system color settings and Chrome DevTools error diagnostics. The manual resolution
changes documentation only; application and service changes from `main` are retained
through the merge. Browser artifacts were removed; pre-existing untracked reports and
`.env` were preserved.

---
# Scanner: Commodity Channel Index, Directional Movement Index, and ADX as a target (2026-09-06)

## Source of truth
An 80s screen recording of TradingView's live Stock Screener, captured by the user
(`Screen Recording 2026-09-06 at 13.27.11.mov`, 1918x1006, 60fps). Every string, parameter,
preset, condition, plot and target below was read off frames of that video. The recording adds
exactly two filters — `Commodity channel index` and `Directional movement index` — and the DMI
panel then compares itself against a third indicator, `Average directional index`, which we ship
as a filter but have never offered as a comparison target. Those are the three.

They are items 12 of the Technicals gap in `tradingview-stock-screener-gap.md`
(`CCI20`, `ADX+DI`/`ADX-DI`), continuing 13b8e52.

### What the video shows, verbatim

**Commodity channel index** — header `Commodity channel index`, inputs `20` (plain text, no
caret: stated, not offered), interval `1 day ⌄`
- Presets: `Above 100` (Overbought) · `Crosses down 100` (Leaving overbought) ·
  `Crosses down 0` (Zero-line crossover down) · `Crosses up 0` (Zero-line crossover up) ·
  `Crosses up −100` (Leaving oversold) · `Below −100` (Oversold) · `Manual setup`
- Manual: Condition → Target (`Value` / `Commodity channel index`) → value, or the target's own
  period (a one-entry, greyed select reading `20`) and interval. Single-line: no Plot row.
- Chip: `CCI, 20 ≥ CCI, 20`.

**Directional movement index** — header `Directional movement index`, inputs `14` (stated),
interval `1 day ⌄`
- Presets: `Positive above Negative` (Bullish directional bias) ·
  `Positive crosses up Negative` (Bullish crossover) ·
  `Positive crosses down Negative` (Bearish crossover) ·
  `Positive below Negative` (Bearish directional bias) · `Manual setup`
- Manual: Plot (`Positive` / `Negative`) → Condition → Target
  (`Value` / `Average directional index` / `Directional movement index`) → value, or the
  target's own period + interval (+ plot, when the target is the DMI).
- Chips seen: `DMI, 14, Positive ≥ ADX, 14` and `DMI, 14, Positive ≥ Positive`.

**Average directional index** — reached only as a target. Its target row carries a period (`14`)
and an interval, exactly as the DMI's own does.

**Shared** — the condition list is `Above · Above or equal · Below · Below or equal · Crosses ·
Crosses up · Crosses down · Between · Outside · Equal · Above % · Below %` and the interval list
is the ten we ship. Both already exist as `SCANNER_MOVING_AVERAGE_OPERATORS` and
`SCANNER_INDICATOR_TIMEFRAMES` — nothing to add.

## Three facts that shape the work
1. **The CCI maths already ships on the chart**, `INDICATOR_DEFINITIONS` id `cci`: period 20,
   source `hlc3`, `(tp − SMA(tp)) / (0.015 × mean absolute deviation)`. Verified against
   TradingView on 2026-09-06: run over Yahoo's AAPL daily bars it gives `103.821380` where
   TradingView's `CCI20` column reports `103.823685` — 2e-5 relative. The formula is right; the
   0.3% gap seen against our own fixture is that fixture's bars, not the maths.
2. **The DMI maths is already computed and then thrown away.** `calculateDmiSeries` returns
   `{ plusDi, minusDi, adx }` and `services/scanner/src/metrics.ts` keeps only `.adx`. So the
   second indicator costs two stored keys, not a formula.
3. **ADX is a filter but not a target.** `adx` is absent from `SCANNER_FILTER_TARGETS`, so
   `TARGET_INDICATOR_FIELDS` cannot resolve it and the DMI's headline comparison is unreachable.
   Adding it is what makes item 3 real.

## Decisions
- **Column keys are TradingView's own**: `CCI20`, `ADX+DI`, `ADX-DI`, joining the `ADX` we already
  store. `parseTechnicalColumn` splits on `[n]`/`|tf` only and the key is a bound jsonb parameter,
  so `+` and `-` in a key are carried unchanged.
- **No `SCANNER_ALGO_VERSION` bump.** Every key is new and no existing value moves, so compatible
  rows stay readable and simply lack the keys until the worker rewrites them — the rollout the
  price extremes and the last three oscillators already rely on.
- **One period, stated in one place.** `SCANNER_CCI_LENGTH` / `SCANNER_DMI_LENGTH` live in
  `packages/scanner-core`; `SCANNER_TARGET_LENGTHS` builds the target row's one-entry select from
  them and the panel's `INDICATOR_FIXED_PARAMETERS` states the same constant, so the header and
  the target row cannot drift.
- **Plot ids `plusDi`/`minusDi`, labelled `Positive`/`Negative`** — the reference's own words.
- **`adx` stays a plain numeric filter.** The video never opens its panel, so widening its own
  conditions would be invention; it gains a target entry and nothing else.

## Checklist
- [x] `calculateCommodityChannelIndexValues` in `packages/scanner-core/src/indicators.ts`, and the
      chart's `case 'cci'` calls it — one implementation, as MACD and the Stochastic already are.
- [x] `packages/scanner-core/src/query.ts`: fields, indicator fields, comparable fields, numeric
      fields, constant-cross fields, lines, line columns, `CCI20` column, targets, field targets,
      target lengths, target lines.
- [x] `services/scanner/src/metrics.ts`: one `calculateDmiSeries` call writing `ADX`, `ADX+DI`,
      `ADX-DI`, plus `CCI20` from the shared function.
- [x] `app/procharts/features/scanner/lib/scanner-config.ts`: labels, catalog group, target
      labels, short labels, plot labels, fixed parameters, input units, and the ten presets.
- [x] Unit tests: metrics keys, previous-bar readings, the stated period equals the computed one,
      TradingView's own AAPL readings, and the filter/target/preset matrix in the app suite.
- [x] Parity harness — `scripts/verify-oscillator-parity.mts` extended rather than a second script
      written, because its three checks are exactly the three these need and the mechanics are
      identical. Crosses now run over the whole universe for the new fields (see below), and the
      values check prints per column.
- [x] Lint, TypeScript, the scanner and app suites.
- [x] Drive both panels in the browser against the recording, frame by frame.
- [x] ARCHITECTURE.md, commit, push, clean.

## Review

**What shipped.** Two new filters, `cci` and `dmi`, and the Average Directional Index promoted from
a filter to a comparison target so `DMI positive ≥ ADX` — the recording's own chip — is expressible.
Ten one-tap rules, the plots, the stated periods, the condition list and the target lists are the
reference screener's, string for string.

**Verified against TradingView, not against a summary.**

1. *The panels.* Driven in the browser at 1440x900 and read back against the recording frame by
   frame. The search hit, the header, the stated period, the interval list, the preset titles and
   captions in order, the twelve conditions in order, the plots, the target lists, the target's own
   one-entry period control, the applied chip and the tick on the preset when the chip is reopened.
2. *The values.* `scripts/verify-oscillator-parity.mts` over 261 sampled US stocks with real
   candles from the production lake, against TradingView's own columns for the same session, RSI as
   the control for a matching price history. On the 143 symbols whose history matches:
   `ADX+DI` median 2.7e-3, `ADX-DI` 2.1e-3, `ADX` 5.6e-3, `CCI20` 2.9e-3 — the same band as the
   Money Flow that shipped this morning (8.6e-3), and tighter at p95.
3. *Every option, over every stock.* 1,464 option combinations — each plot, each of the twelve
   conditions, each target and target plot, thresholds either side of zero and four bands — run
   over all 11,790 US stocks carrying TradingView's own values, and compared against a brute-force
   predicate that shares no evaluation code with the scanner. 17,260,560 verdicts, all agreeing;
   298 of those combinations are the new fields (cci 90, dmi 208), which is 3.5M verdicts of their
   own. Repeated over real candles for a further 562,590.
4. *Crosses over the universe, not just the sample.* The old run could not cross-check over the
   universe because TradingView serves several of its `[1]` columns from one shared slot. These
   four are served at a single parameter set each, so there is no sibling to share with — measured
   before it was relied on: `CCI20[1]`, `ADX+DI[1]`, `ADX-DI[1]` and `ADX[1]` agree with our own
   recomputed previous bar to a median of 3e-3 and never repeat their current-bar value. So
   `INDEPENDENT_PREVIOUS_FIELDS` lets the crossing conditions run over all 11,790 rows.

**One measurement worth keeping.** The `CCI20` in the AAPL unit fixture is 0.32 off TradingView,
where the Stochastics land on their number exactly. That is the fixture's bars, not the formula:
two of its bars disagree with the series TradingView and Yahoo both report — 2026-08-07's high and
2026-08-11's low, the 21st and 19th bars from the end, inside a twenty-bar window and outside an
eighteen-bar one. The same formula over Yahoo's bars gives 103.821380 against TradingView's
103.823685, 2e-5 relative. The fixture states this and the tolerances name it.

**Two deliberate departures from the recording.**
- The chip reads `DMI positive 1D above or equal ADX 14`, not `DMI, 14, Positive ≥ ADX, 14`. Our
  chips have their own grammar — short label, plot, interval, condition in words — shared by all
  ninety-seven filters, and changing the punctuation would have rewritten every one of them.
- `SCANNER_FILTER_TARGETS` is a union that per-field lists narrow, so adding `adx`/`cci`/`dmi` to it
  also offers them to the moving averages and bands, which already offer RSI, MACD and the
  Stochastics. That is the existing design; narrowing those lists is its own change with its own
  ground truth to gather.

**The bump was needed after all, and that was the whole bug.** The first cut of this change
followed the note in ARCHITECTURE.md that an additive key needs no `SCANNER_ALGO_VERSION` bump —
true about the *values*, wrong about the *rewrite*. `enqueueStaleSeries` enqueues a series only
when it has no row at the exact current writer version, so every row already stamped with it was
never reconsidered and never gained `CCI20`, `ADX+DI` or `ADX-DI`. The filters shipped valid,
well-formed, and matching nobody — which is precisely what the user reported. `scanner-v6`, with
v5 listed compatible, asks the worker to enrich every row while the universe keeps answering from
the old ones. Proved locally: starting the service logged `queued 33 series with no current
snapshot row` and 32 of 33 carried all three new keys within seconds.

That bump would itself have taken New high / New low dark for the length of the rebuild, because
`loadScannerBaseRows` withheld extremes from any row that was not the newest version.
`SCANNER_ACCURATE_EXTREME_VERSIONS` narrows that to the versions that predate the extremes
correction, which is what the suppression was always for. ARCHITECTURE.md's guidance is corrected
in the same commit, since following it is what produced the dark filter.

**End to end, on the real service.** With the local engine running against the market-data lake
(51 US symbols, all on the 2026-09-04 session TradingView last settled):

- *Values.* Every stored `CCI20`, `ADX+DI`, `ADX-DI` and `ADX` against TradingView's own column for
  the same session: medians 1.4e-3 to 6.2e-3, worst 0.53 — with the long-shipped RSI as the control
  at a comparable maximum, so the outliers are bar differences rather than formula.
- *Every option, through the HTTP service.* 312 combinations — each plot, each of the twelve
  conditions, thresholds either side of zero, four bands, each target and target plot — POSTed to
  `/scan` and compared against an oracle reading `scanner_metrics` directly. 199 returned at least
  one symbol, 4,860 matches in total, **every set identical**.
- *Against TradingView, set for set.* `CCI above 100` returns AAPL, CRM, JNJ, META, NVDA, QCOM, WFC
  — exactly the seven of those 51 that TradingView's own `CCI20` puts above 100. `Positive above
  Negative` returns the same 32 symbols their `ADX+DI`/`ADX-DI` do; `Positive ≥ ADX` the same 31;
  `Positive crosses up Negative`, which reads the previous bar, the same two (CAT, INTC). The UI
  screenshot shows those two rows.

**Validation.** 157 scanner-service tests pass (1 pre-existing PostgreSQL skip). The app scanner
suite passes 45 tests plus the new assertion block; the full app suite is 163/164, the one failure
being `candle-response-authority` failing to resolve `client-only` — reproduced identically with
every change stashed. Packages, app and scanner-service TypeScript all clean. ESLint on every
changed source file adds nothing: 16 errors and 1 warning, all pre-existing and all in code this
change never touched.

# Scanner: Stochastic, Stochastic RSI and Money Flow Index (2026-09-06)

## Source of truth
A 105s screen recording of TradingView's live Stock Screener, captured by the user
(`Screen Recording 2026-09-06 at 11.45.03.mov`). Every string, parameter set, preset,
condition and plot below was read off frames of that video, not from a summary.
These are items 12 and 3 of the Technicals gap in `tradingview-stock-screener-gap.md`.

### What the video shows, verbatim

**Stochastic** — header `Stochastic`, inputs `14,1,3 ⌄`, interval `1 day ⌄`
- Input sets: `5,3,3` · `6,3,3` · `8,3,3` · **`14,1,3`** · `14,3,3`
- Presets: `%K above 80` (Overbought (%K)) · `%D above 80` (Overbought (%D)) ·
  `%K crosses down 80` (Leaving overbought) · `%K crosses up %D` (Bullish crossover) ·
  `%K crosses down %D` (Bearish crossover) · `%K crosses up 20` (Leaving oversold) ·
  `%K below 20` (Oversold (%K)) · `%D below 20` (Oversold (%D)) · `Manual setup`
- Manual: Plot (`%K`/`%D`) → Condition → Target (`Value`/`Stochastic`) → value, or the
  target's own inputs + interval + plot.

**Stochastic RSI** — header `Stochastic RSI`, inputs `3,3,14,14` (stated, not a dropdown),
interval `1 day ⌄`
- Presets: the same eight, with the plots written `K`/`D` instead of `%K`/`%D`.
- Manual: Plot (`K`/`D`) → Condition → Target (`Value`/`Stochastic RSI`).

**Money flow index** — header `Money flow index`, inputs `14` (stated), interval `1 day ⌄`
- Presets: `Above 90` (Extremely overbought) · `Above 80` (Overbought) ·
  `Above 70` (Slightly overbought) · `Below 30` (Slightly oversold) · `Below 20` (Oversold) ·
  `Below 10` (Extremely oversold) · `Manual setup`
- Single-line, so the manual form has no Plot row.

**Shared** — the condition list is `Above · Above or equal · Below · Below or equal · Crosses ·
Crosses up · Crosses down · Between · Outside · Equal · Above % · Below %`, and the interval list
is the ten we already ship. Both already exist as `SCANNER_MOVING_AVERAGE_OPERATORS` and
`SCANNER_INDICATOR_TIMEFRAMES` — nothing to add.

## Two facts that shape the work
1. **Our chart already ships TradingView's exact defaults.** `INDICATOR_DEFINITIONS` has
   Stochastic `14/1/3`, Stochastic RSI `14/14/3/3` (which TV writes `3,3,14,14`) and MFI `14`.
   So the scanner reading and the chart drawing agree by construction, which is the rule
   `services/scanner/src/metrics.ts` states.
2. **The scanner computes locally.** Since the local engine landed, `scanner_metrics.values`
   holds the numbers; nothing is fetched from `america/scan` for technicals. So these three are
   snapshot maths, not a column-list widening — but the maths already exists on the chart side
   and only has to move into the shared core.

## Plan

- [x] Lift the three formulas out of the chart's `case` blocks into
      `packages/scanner-core/src/indicators.ts` as `calculateStochasticSeries`,
      `calculateStochasticRsiSeries` and `calculateMoneyFlowIndexValues`, and have
      `app/procharts/lib/indicators.ts` call them. One implementation, as with MACD.
- [x] Replace the `bollingerBands && length === '50'` special case in `scannerIndicatorColumn`
      with one `indicatorParameterSuffix` rule, so an indicator served at several parameter sets
      keeps the bare key for its default set and suffixes the rest. Same output for Bollinger;
      it is what gives Stochastic five distinct keys.
- [x] Add `stochastic`, `stochasticRsi` and `mfi` to the query catalog: filter fields, indicator
      fields, comparable fields, numeric fields, constant-cross fields, lengths, default lengths,
      lines, line columns, targets, target lengths, target lines, target indicator fields.
      Column keys are TradingView's own: `Stoch.K`/`Stoch.D`, `Stoch.RSI.K`/`Stoch.RSI.D`,
      `MoneyFlow`.
- [x] Write the values in `computeSeriesMetrics` — five parameter sets x two plots for
      Stochastic, one pair for Stochastic RSI, one series for MFI. Additive only, so no
      `SCANNER_ALGO_VERSION` bump: no existing value moves, and a row written by the previous
      worker simply lacks the keys until its next refresh, exactly as the extremes did.
- [x] Wire the app config: labels, `Technicals · Stocks` catalog entries, short labels, input
      units, fixed-parameter notes for the two that state their inputs, plot labels, and the
      three preset sets transcribed from the video.
- [x] Keep the chip's plot spelling as TradingView writes it (`%K`, not `%k`) with a small
      summary-label override; every other chip is untouched.
- [x] Tests: catalog/validation/matcher in `app/procharts/tests/scanner.test.mts`, values in
      `services/scanner/tests/metrics.test.mts`, and the chart formulas keep their existing
      coverage in `app/procharts/tests/indicators.test.mts`.
- [x] Verify against the video with Playwright: open each panel, assert the header, the input
      set list, the interval list, the preset titles and captions in order, the condition list,
      the plot list and the target list; then run a scan and check the maths against the chart.

## Review

All eight items done. What landed, and the two things worth knowing before touching it again.

### Changes

- `packages/scanner-core/src/indicators.ts` — `calculateStochasticSeries`,
  `calculateStochasticRsiSeries` and `calculateMoneyFlowIndexValues`, lifted verbatim out of the
  chart's `case` blocks in `app/procharts/lib/indicators.ts`, which now call them. One
  implementation of each formula, as with MACD. The chart's 115,109 checks stayed green across
  the move.
- `packages/scanner-core/src/query.ts` — the three fields registered end to end, plus one
  `indicatorParameterSuffix` rule replacing the `bollingerBands && length === '50'` special case,
  and `SCANNER_INDICATOR_BARE_COLUMN_LENGTH` for the case below.
- `services/scanner/src/metrics.ts` — the values written into the snapshot: five parameter sets x
  two plots for the Stochastic, one pair for the Stochastic RSI, one series for Money Flow.
- `app/procharts/features/scanner/lib/scanner-config.ts` — labels, catalog entries, plot labels,
  fixed-parameter notes, and the three preset sets transcribed from the video.
- `app/procharts/features/scanner/components/ScannerClient.tsx` — one chip change, so a plot
  spelled `%K` stays `%K` instead of being lowercased into the sentence like a word.
- `scripts/verify-oscillator-parity.mts` — the verification harness, re-runnable.
- `services/scanner/tests/fixtures/aapl-daily.ts` — ninety real AAPL bars plus TradingView's
  published readings for them, so the parity check is pinned offline.

### The one real surprise

**TradingView's bare `Stoch.K` is its 14,3,3 oscillator, but its screener defaults the filter to
14,1,3.** The first implementation gave the bare key to the default set, which looked right and
was wrong: it would have stored a 14,1,3 value under the name TradingView uses for 14,3,3. The
diagnostic that found it was comparing our values against a live scan and seeing a median
disagreement of 9.0 on `Stoch.K` while `Stoch.RSI.K` agreed to 0.008. TradingView's own
parameterized spelling turned out to be `Stoch.K_14_1_3` — the same underscore convention chosen
here independently — so the fix was to record which set owns the bare key and keep the rest of our
key space identical to theirs.

**No `SCANNER_ALGO_VERSION` bump.** Every key is new; no existing value moves. Old rows stay
readable and simply lack the keys until the worker rewrites them, exactly as the price extremes
behave during a rollout. A bump would have opened a rebuild window for nothing.

### Verification

Numbers from `scripts/verify-oscillator-parity.mts` on 2026-09-06:

- **Values.** Against TradingView's own published readings for the same session, over real daily
  candles. On the 143 sampled symbols whose stored history matches TradingView's — RSI is the
  control, since it is a pure function of the same closes and has shipped for months — the median
  disagreement across all twenty columns is **7.05e-6** and p95 is 0.10. The Stochastic sets are
  exact: `Stoch.K_5_3_3` has a median delta of 0. On the 118 whose RSI already disagrees, the
  oscillators disagree too; that is the lake's price/volume provenance and predates this change.
- **Options.** 1,166 combinations over all **11,790 US stocks** = 13.7M row-level verdicts, each
  compared against a brute-force predicate that shares no evaluation code with the scanner. Set
  equality both ways. Pass.
- **Crosses and presets.** 1,676 combinations, crosses included, over 284 symbols where both bars
  are ours = 476k verdicts. Pass. All 22 one-tap presets run end to end through the scan.
- **Browser.** Each of the three panels driven in the real app and read back: input sets, plots,
  the ten intervals, the twelve conditions, the target lists and every preset title and caption
  match the recording string for string. One miss found and fixed that way — TradingView writes
  the Stochastic RSI's titles `K`/`D` but its captions still `(%K)`/`(%D)`.

**Known TradingView quirk, recorded so nobody re-derives it:** `Stoch.K[1]`, `Stoch.K_5_3_3[1]`
and `Stoch.K_6_3_3[1]` all return an identical number from `america/scan`, which cannot be three
different oscillators. Those columns are excluded from the value oracle. The previous-bar reading
is proved instead by recomputing the whole snapshot one bar back, which is its definition
(`services/scanner/tests/metrics.test.mts`).

### Not done, deliberately

The chip grammar stays ours (`Stoch 14,1,3 %K 1D above or equal Stoch 14,1,3 %D`) rather than
TradingView's glyph form (`Stoch, 14,1,3, %K ≥ %K`). Changing it is an app-wide change to all 95
filters, not part of adding three indicators.

# Time axis: the 1D crosshair badge showed a clock (2026-09-05)

## Problem and evidence
Hovering a bar on 1D painted a time-axis badge reading `Sep 5, 16:30`. A daily bar spans a
whole day, and the clock was not even the bar's time: a stock daily candle is stamped at the
New York session open (`app/api/stocks/_lib.ts` sets `time: session.open`), so the same bar
read `16:30` in UTC+3 and `09:30` in New York, and disagreed with the date-only tick beneath
it. Root cause was one formatter — `formatTime` in `chart-workspace.tsx` returned a fixed
month/day/hour/minute string from its `detailed` branch *before* any timeframe check, and
every crosshair/drawing badge passed `detailed: true`.

## Plan
Match TradingView (user's call): on `1d`/`1w`/`1M` the badge is the date alone,
`Fri 5 Sep '25` — the grammar the replay badge already uses. Intraday keeps its clock.

- [x] Add one timeframe-aware `formatAxisTimeLabel` to `features/chart/lib/time-format.ts`,
      sharing the replay badge's date assembly; move `isDailyPlusTimeframe` to the leaf
      `timeframes.ts` so the formatter is importable without the drawing-tool catalog.
- [x] Narrow `ChartChromePaintEnv.formatTime` to `(timestamp) => string` and build it from
      the *pane's* timeframe in `drawChart` (the old closure read the active pane's).
- [x] Point the indicator pane's own copy of both badges at the same formatter.
- [x] Delete the unused `formatTime` closure and its dead `.includes('d')` branch.
- [x] Spec the content rule in `design/DESIGN.md` § Price-axis badges.
- [x] Add `tests/axis-time-label.test.mts` (TZ-pinned) and wire it into the test chain.
- [x] Verify in Playwright on 1D/1W/1M/1H, the measure tool's anchor badges, and an
      indicator pane that owns the time axis.

## Review
`formatAxisTimeLabel` returns `Fri 5 Sep '25` on 1d/1w/1M and the unchanged `Sep 5, 13:30`
intraday; `formatReplayBadgeDate` is byte-identical after the extraction (unit-tested).
Playwright against the local dev server, signed in with the e2e session helper's storage
shape: 1D `Tue 14 Jul '26`, 1W `Mon 1 Sep '25`, 1M `Sun 1 May '22`, 1H `Sep 3, 12:00`; the
measure tool's two anchor badges on 1D read `Sun 14 Jun '26` / `Sun 26 Jul '26`; with RSI
added — so the indicator pane owns the time axis — the badge reads `Tue 14 Jul '26`. Lint
clean on the touched files; `typecheck:test` reports only the pre-existing `mdx/types`
error, and `candle-response-authority` fails on a missing `client-only` package in this
checkout — both unrelated. Known drift left alone: `formatWbDate` (data window Date row)
spells September "Sept" where every badge says "Sep"; filed as a follow-up.

# HON chart: mixed corporate-action adjustments (2026-09-05)

## Problem and evidence
The daily screenshot contains isolated Alpaca SIP candles on a different corporate-action price basis from surrounding Yahoo history. Production HON has 16 daily bars above $300. Live provider verification for 2021-06-02: Alpaca `split` close 461.48; `split,spin-off` close 227.88; Yahoo close 228.08. The shared Alpaca adapter requests only split adjustment, so a reverse split paired with a spin-off inflates historical prices. Indicators consume the same bad bars. This is a provider normalization/persistence defect, not a renderer defect.

## Plan
Keep the correction in the existing market-data service (feature ownership follows the repository's vertical slices). Use provider-adjusted complete tuples; do not infer repairs from price jumps or alter legitimate market gaps.

- [x] Reproduce HON daily data and compare authoritative provider adjustment modes.
- [x] Update the shared Alpaca request to include splits and spin-offs, excluding cash dividends; cover daily and intraday requests.
- [x] Audit stored HON data and other intervals; design a conservative, repeatable provider-backed repair for existing SIP history.
- [x] Test repair behavior, provider regressions, type checking, and relevant lint.
- [x] Verify HON daily plus weekly/monthly and intraday in Playwright and inspect browser console/network diagnostics.
- [x] Update architecture and review notes; commit and push only task changes. Browser artifacts are temporary and removed after verification.

## Review
Verified so far: 300 market-data tests pass (one host-dependent flock test skipped); service build and type checking pass. New repair CLI passes lint; the unchanged provider code has four existing lint errors. HON production dry run checks 1,893 SIP candles across daily, hourly, and four-hour series and proposes 1,439 exact-key replacements with no unavailable records or conflicts, including all 16 inflated daily bars. Playwright verified actual corrected HON data on 1D/1H/4H/1W/1M with RSI and MACD: all 16 floating daily candles disappear and the price axis returns to approximately $100–260. The complete production dry run audited 52,633 SIP records across 140 series with no missing rows or failures; price corrections are concentrated in HON and one historical DHR candle. Apply the audited repair only after the corrected provider is released; keep its JSONL audit as operational evidence. Existing unrelated untracked `tradingview-stock-screener-filters.md` must remain untouched. `.env` is read only for configured access and will not be edited.

### Browser snapshot follow-up

The released provider correction and audited production repair replaced 1,441 SIP tuples.
The browser can still hydrate a snapshot from the former split-only policy: a stock
reconnection repairs at most 1,000 bars, preserves older cached history, and can finish
before the opening HTTP response. Change the existing browser snapshot generation so
the corrected deployment starts with fresh history under its current data contract.

- [x] Trace IndexedDB hydration, opening HTTP authority, and stock stream repair behavior.
- [x] Bump the browser snapshot generation and test rejection of an otherwise valid old HON snapshot.
- [x] Verify current snapshots remain usable; run candle-loading tests and focused static checks.
- [x] Document the cache migration and review the final diff.

Review: generation 2 uses the existing identity key to exclude old history without changing
storage or chart loading. The regression accepts the inflated generation-1 HON record under
its old identity, rejects it under the current identity, and confirms corrected current
snapshots still work through both synchronous and asynchronous cache reads. All nine snapshot
tests pass. The broader candle-loading command passes 71 tests but its authority test file
cannot load the existing `client-only` import in this installation. App TypeScript is blocked
by the existing missing `mdx/types` declaration. Both changed files pass ESLint with only
pre-existing non-null assertion warnings; new lines match formatting and `git diff --check`
passes. The browser follow-up seeds actual old HON history in IndexedDB and checks the new
generation using Playwright and DevTools diagnostics before delivery.

Real Chromium/Playwright plus CDP verification seeded the original 5,000-bar generation-1 HON snapshot in IndexedDB, then loaded corrected public API history. Every cache read used generation 2; 1D/1H/4H/1W/1M rendered correctly with RSI and MACD. Public API verification matched every applied HON/DHR replacement, and a second production repair dry run reported zero changes, unavailable rows, conflicts, or failures. The durable repair audit is retained on the server.

# Scanner: New high / New low by window, and the distance from those extremes (2026-09-05)

## Request

Screen recording of the TradingView Stock Screener: typing `52` into the "+ Filters" picker surfaces
`52 weeks / New high` and `52 weeks / New low` under a REGULAR HOURS group. Adding them makes chips
reading `New high 52 weeks`, and clicking a chip's label opens a small popover — header, search box,
single-select list of **52 weeks · 1 month · 3 months · 6 months · All Time**, selected item floated
to the top. User: add that, "as well additionally to what you saw in the video and customize button.
where i can choose the period and percentage for example i what to filter assets 81% from 52 high
week high or 3% ip form 52 week low".

Answers given during planning: ship **all four** percentage readings; render the chips exactly as
TradingView does and add the percentage on top; take the correct rollout "even if it takes longer".

## What was missing

Nothing 52-week reached the scanner. The only 52w numbers in the product come from Finnhub per
symbol on the asset-details request path (`lib/assetDetailsProviders.ts:76-77`), cached 15 minutes —
useless for a 12,690-symbol scan. No rolling max/min existed in `scanner_metrics`,
`scanner_fundamentals` or `ScannerRow`.

## Design decisions

- **Snapshot, not `refine.ts`.** `refine.ts:22-40` records why: its 2,000-candidate cap is ordered by
  traded value, so a "new 52-week high" screen built there would systematically hide the small- and
  mid-caps such a screen exists to find. `computeSeriesMetrics` already holds 1,000 daily bars, so a
  252-bar extreme costs no extra read.
- **Calendar windows, never a timeframe.** Modelled on `PERFORMANCE_WINDOWS`, including its null
  contract: a series that does not reach back through a window gets no key rather than a shorter
  window's answer.
- **`All` is aggregated separately.** The tail is bounded at `snapshotBars` (1,000), so an all-time
  high taken from it would silently be a four-year high. `selectCandleExtremes` reads
  `max(high)/min(low)` over the whole stored series, one indexed scan per symbol per batch.
- **Ten stored levels, no stored percentages.** The four distance readings derive from a level and
  `row.price` in the evaluator, so they cannot disagree about where the high is.
- **`newHigh` reads the bar's high; the distance fields read the close.** A new high is an event the
  bar either printed or did not; "how far is this from its high" is a question about the price.

## Checklist

- [x] `packages/scanner-core/src/query.ts` — six fields, `SCANNER_EXTREME_PERIODS`,
      `scannerExtremeColumn`, the operator gate, the guard's parameter and value rules,
      `scannerFilterIdentity` (the window is part of a distance chip's identity),
      `resolveScannerExtremeLevel` / `resolveScannerExtremeDistance` / `matchesScannerNewExtreme`
- [x] `services/scanner/src/metrics.ts` — `EXTREME_WINDOWS` + `extremeOver`, emitted beside `Perf.*`
- [x] `services/scanner/src/db.ts` + `snapshot-worker.ts` — `selectCandleExtremes` for `All`
- [x] `services/scanner/src/rows.ts` — the ten keys on every base row
- [x] `app/procharts/lib/scanner.ts` — the barrel's explicit re-exports
- [x] `scanner-config.ts` — labels, catalog group, `%` units, the window preset set, the chip and
      panel wording that carries the chosen window, and preset-title search
- [x] `ScannerClient.tsx` — window seeding/writing, the Period parameter row, chip summaries,
      selected-window-first ordering, catalog search through preset titles
- [x] `app/procharts/lib/mcp/tools.ts` — `scan_market` prose for the new family
- [x] Design: two gallery artboards + the `DESIGN.md` paragraph (no new component, no new token)
- [x] `SCANNER_ALGO_VERSION` → `scanner-v4`
- [x] Tests: `services/scanner/tests/metrics.test.mts` (5 new), `tests/scanner.test.mts` (validation,
      identity, the four formulas, the absent-level row, the whole query surface), one new e2e spec
- [x] `ARCHITECTURE.md` § Scanner Engine

## Review

Six new catalog fields, backed by ten stored levels and one evaluator branch.

| Field | Shape | Chip |
|---|---|---|
| `newHigh` / `newLow` | `{operator: 'is', value: '52W'}` | `New high 52 weeks` |
| `percentOfHigh` | numeric `%`, window in `length` | `% of 3-month high greater than or equal 81` |
| `percentOffHigh` | numeric `%`, window in `length` | `% off 52-week high less than or equal 19` |
| `percentAboveLow` | numeric `%`, window in `length` | `% above 52-week low less than or equal 3` |
| `percentOfLow` | numeric `%`, window in `length` | `% of 52-week low greater than or equal 103` |

The two screens from the request: "81% of the 52-week high" is
`{field: 'percentOfHigh', operator: 'gte', value: '81'}`; "3% up off the 52-week low" is
`{field: 'percentAboveLow', operator: 'lte', value: '3'}`.

Verified: `pnpm typecheck` clean; ESLint 0 errors (the 5 remaining warnings are pre-existing);
`test:scanner` and the 22 scanner-service tests green; scanner e2e 46/47, the one failure
(`shows the normal empty state…`, a loading-state timing spec) reproduced with the scanner UI
reverted, so it is pre-existing. Gallery measured in both themes: 340px panel, 36px rows, selected
row on `--surface-2`, check on `--accent`, `%` inside the value well. No new Prettier drift in any
touched file (every one of them was already non-clean at HEAD, so the files were hand-formatted
rather than run through Prettier).

**Not shipped, deliberately:** result-table columns and a sort key for the 52-week high/low — that
needs named `ScannerRow` props, which the `SCANNER_SORT_KEYS` exhaustiveness assertion then forces
into the table. Worth doing next; it is not what was asked for.

**Deploy note.** `SCANNER_ALGO_VERSION` is now `scanner-v4`. A bump deletes every snapshot row, so
`/scanner` answers 503 until the refresh queue drains and coverage then ramps symbol by symbol:
**deploy in a market-closed window.** The bump is unconditional on purpose — if production is still
on `scanner-v2` (v3 was committed but never deployed) this costs the same single window it already
owed, and if production is on `scanner-v3` then not bumping would leave the new keys unwritten and
the six filters silently matching nothing.

# Daily charts: no current-day candle, and yesterday's bar wears today's price (2026-09-02)

## Report

Screen recording of VST on 1D at 16:33 IDT (13:33Z), ~3 minutes after the US open: no Sep 2
candle. The pane legend reads `O 136.50 H 139.28 L 134.90 C 137.65` — Sep 1's real O/H/L with
the *live* Sep 2 price as the close, ticking 137.65 -> 137.56 across the clip. The right panel
meanwhile reports today's real session (day high 138.15, day low 137.00, volume 141 K).
User: "i think it's issue needs to be solved in some way not only for VST".

## Root causes (three, all verified against production while the market was open)

1. **The client forges a live quote into an already-closed bar.**
   `features/chart/components/ChartWorkspace.tsx:6488-6521` is a crypto fallback: when a pane's
   newest candle has not moved across two 5s quote polls and the polled price disagrees with the
   drawn close, it rewrites that candle's close/high/low from the quote. Its own comment says it
   exists because `fstream.binance.com` can hold a TLS handshake open and then deliver nothing.
   It never asks whether that candle's interval is still open, and it is not scoped to venues that
   actually have a WebSocket. On a daily stock pane at the open the newest candle is yesterday's,
   settled and quiet, so after ~10s the fallback repaints it with today's price every 5s forever.
   The recording's numbers are exactly `{...sep1Bar, close: quote.last, high: max(139.28, 137.65),
   low: min(134.90, 137.65)}`. Every indicator, drawing and alert then reads a falsified close.

2. **Daily series accumulate duplicate bars keyed at Yahoo's `regularMarketTime`.**
   Yahoo's `interval=1d` response sometimes stamps the forming day's row with the live-quote clock
   instead of the 09:30 ET session open. `1w`/`1M` have a full defence (`canonicalizePeriodCandles`
   at ingest + read + a repair module, plus a moved-key delete under an advisory lock in
   `upsertCandles`); intraday has `omitYahooIntradayLiveQuote` plus the SQL
   `canonicalCandlePredicate` (see "Yahoo intraday live-quote candle pollution" below). **`1d` has
   neither** — `isYahooIntradayInterval('1d')` is false and `LEGACY_YAHOO_INTRADAY_INTERVAL_MS['1d']`
   is undefined, so the predicate degrades to `true`.

   Measured via `/api/stocks?interval=1d&limit=1200&confirm=true`, misaligned = timestamp off the
   13:30Z/14:30Z session-open phase:

   | symbol | misaligned | examples |
   |---|---|---|
   | VST | 5 | `2026-08-12T14:16:41Z`, `2026-08-12T18:44:04Z`, `2026-08-24T20:00:03Z` |
   | MRNA / AAOI / META / APP | 2-3 | `2026-08-24T20:00:01Z`, `2026-08-31T20:00:01Z` |
   | SPY / NVDA / AAPL / TSLA / QQQ / CRM / SMCI / STRL / SKHY | 1 | `2026-08-24T20:00:00Z` |

   Not inert: the live SSE tail ships them. A 10-bar `VST|1d` subscription returned
   `... 2026-08-24T13:30 c=135.66 | 2026-08-24T20:00 c=135.660003662109 | 2026-08-25T13:30 ...`
   — two candles painted for Aug 24. VST's mid-session keys prove the forming-day row can also be
   written under a moving key *during* a session, which is exactly the state where today's
   canonical bar never gets created.

3. **`/api/stocks` can serve a first paint from a snapshot of unbounded age.**
   `app/api/stocks/route.ts:197-202` returns any cached Redis snapshot covering the limit
   immediately and refreshes only in `after()`. The only bound is the 7-day retention in
   `stock-candle-snapshot-cache.ts`. Measured at 14:16Z (46 min after the bell): MRNA served
   `x-candle-age-ms: 5760784` (96 minutes) with a last bar of Sep 1; AAOI 39 minutes stale. That
   is the "no current-day candle" state on first paint, and it is what hands cause 1 its trigger.
   A healthy symbol serves ~600ms-old snapshots, so a tight age bound costs nothing at p50.

## Checklist

- [x] 1. `ChartWorkspace.tsx` — the quote-poll fallback is now decided by
      `reviseFormingCandleFromQuote` (`features/chart/lib/candle-series.ts`): WebSocket venues
      only, the newest candle's interval must still be open, and the quiet-poll counter is
      keyed by pane index + symbol + timeframe.
- [x] 2. `services/market-data/src/upstream/stocks.ts` — `realignYahooDailyLiveQuote`, applied
      through the interval fork at the end of `parseYahooCandles`.
- [x] 3. `services/market-data/src/repair-daily-candles.ts` + `npm run repair-daily`.
- [x] 4. `app/api/stocks/route.ts` — 30s bound on serving a snapshot outright, then a 1.5s
      grace on the in-flight refresh. `refreshedResponse`/`refreshWithinGrace` factored out so
      both exits build the same response.
- [x] 5. Unit tests: release-CI lake 287 (284 pass, 3 environment skips), app 309
      (308 pass, 1 skip), 0 fail; focused repair/upstream 80/80 and candle-loading 74/74.
- [x] 6. Integration probe against production: 15 symbols, 26 foreign rows found, 0 duplicate
      days and only the two DST phases left after the plan.
- [x] 7. Browser verification incl. the A/B on the closed-bar rewrite.
- [x] 8. `ARCHITECTURE.md` updated; review below.

### Deployment and repair safety follow-up

- [x] Make short ambiguous non-seasonal Yahoo-only phase models fail closed and let SIP
  phases remain the sole authoritative anchors when present.
- [x] Confirm PR #328 merged and identify the immutable production release SHA.
- [x] Stop the queued release after pre-deploy review found a DST-transition corruption case.
- [x] Make daily live-row realignment use Yahoo's authoritative current-session start.
- [x] Make the historical repair fail closed for repeated unpaired non-hour phase regimes while still deleting proven quote-row twins.
- [x] Make the repair inspect the whole lake by default and surface every repairable or fail-closed series in the dry run.
- [x] Add fall/spring DST-transition and full-scan regression coverage.
- [x] Run the focused and full market-data/app verification suites.
- [x] Commit, push, merge, and complete the health-gated VM deployment.
- [x] Run the repair dry-run in the deployed lake container; review every proposed timestamp.
- [x] Apply once only if the dry run matches the known live-quote pattern, then prove a zero-work rerun.
- [x] Verify production daily charts in a browser with network and console inspection.
- [x] Record release, repair counts, verification, and final clean-tree state in the review.

## Review

### What changed

**1. `reviseFormingCandleFromQuote` (`features/chart/lib/candle-series.ts`), called from
`ChartWorkspace.tsx`.** The stream-idle fallback was extracted out of the effect so its rule is
testable, and bounded twice. The fallback now labels only true crypto WebSocket venues as streamed;
polling-based expression panes no longer take the stream-idle path. Its quiet-poll counter is keyed
by pane index, symbol, and timeframe so duplicate panes cannot age one another's state.

**2. `realignYahooDailyLiveQuote` (`services/market-data/src/upstream/stocks.ts`).** Re-keys a
daily row stamped at `regularMarketTime` onto Yahoo's explicit
`currentTradingPeriod.regular.start`. Missing or inconsistent session metadata fails closed, so
the first bar after either DST transition cannot inherit yesterday's phase. Exact-open and
close-time duplicates merge into one cumulative-session candle, preserving the original open,
the high/low envelope, latest close, and maximum volume.

**3. `services/market-data/src/repair-daily-candles.ts`.** Clears rows persisted before the ingest
fix. Yahoo/legacy phases vote on a dominant phase, SIP timestamps anchor it, and external rows
remain protected. Short ambiguous non-seasonal Yahoo-only models—including ties and weak unpaired
pluralities—fail closed; repeated unpaired non-hour phases also stop the whole series rather than
being rewritten as orphans. When SIP evidence exists, only SIP phases are authoritative anchors.
Supported one-hour seasonal regimes survive while lone same-day twins are deleted; unoccupied
one-hour singletons are never moved speculatively.
Orphan snapshots merge onto one canonical key using the latest close and cumulative envelope. The
default scan is uncapped and reports exact totals plus each fail-closed series as `skipped`. Apply mode locks the table, reloads and replans
inside the transaction, deletes proven originals, then inserts replacements before commit.

**4. `app/api/stocks/route.ts`.** A cached snapshot answers outright only under 30 seconds old;
older, it waits up to 1.5s on the refresh already in flight and prefers it, still falling back to
the stale rows. `refreshedResponse` and `refreshWithinGrace` were factored out so both exits build
the same response instead of duplicating it.

### Corrections found while verifying

- The repair planner first used a count threshold ("a phase seen 3+ times is real"). Running it
  against production showed that is wrong: `regularMarketTime` at a market close lands on the same
  wall clock every time, so APP had three separate rows at exactly `20:00:01` and the threshold
  blessed them — it planned 0 deletions and left 3 duplicate days. Replaced with the neighbour rule,
  after which APP plans 3 deletions and no series keeps a duplicate day.
- A first draft of the forex unit test expected the live row to re-key onto the *next* day. It does
  not, and should not: an FX daily bar opens at 21:00Z the previous evening, so a 14:18Z quote
  belongs to the bar already there. The implementation was right and the expectation was wrong.

### Verification

- Release-CI lake suite: 287 total (284 pass, 3 environment skips, 0 fail); app suite:
  309 total (308 pass, 1 skip, 0 fail). Focused repair/upstream is 80/80 and candle-loading
  is 74/74. Both market-data and app typechecks passed, as did targeted `ChartWorkspace.tsx`
  lint. Repository lint retains 108 pre-existing errors / 0 warnings in unrelated
  middleware/scanner-core files, with none in the changed client file.
- **Production probe.** `planDailyCandleRepair` run against the real `1d` series of 15 symbols:
  26 foreign rows found (VST 5, AMZN/APP 3, MRNA/AAOI/META 2, the rest 1), one of them the sole
  record of its day and therefore re-keyed. Afterwards every series holds only the two legitimate
  DST phases (13:30Z and 14:30Z, or 13:30Z alone for SKHY's 40-row history) and **zero duplicate
  days** — so the DST boundary rows were correctly left untouched.
- **Browser A/B**, local dev server against a stub lake proxying production, with the current-day
  bar withheld at the data layer to reproduce the opening-bell state, on a live session:
  - *fixed*: across 10 quote polls over 55s, the Sep 1 bar held its real `C 138.08` while the quote
    moved 139.88 / 139.71 / 139.85 / 139.60 / 139.69.
  - *reverted*: the bug reproduced within three polls — `C 138.08 -> 139.67 -> 139.62 -> 139.70`,
    and the **high was corrupted too**, `H 139.28 -> 139.67 -> 139.70`, which the original report
    did not mention.
  - *crypto regression check*: BTCUSDT with `window.WebSocket` stubbed dead (1 socket created, no
    messages). The genuinely forming daily bar was still driven by the quote poll after two quiet
    polls (77,151.84 -> 77,162.31 -> 77,176.00 -> 77,152.50) with high/low untouched — the case the
    fallback exists for, preserved.
  - venue mapping checked directly: crypto venues `streamed=true`; stocks, indices, forex,
    commodities and bonds all `streamed=false`.

### Production release and repair

- PR #329 merged as immutable release `2ce12aa2fedde2c934c54d608ab71d40ea2d9c3b`.
  Release CI and the health-gated VM deployment passed; the running market-data image was
  `ghcr.io/rabinovich101/procharting-market-data:sha-2ce12aa2fedde2c934c54d608ab71d40ea2d9c3b`.
- The deployed full-lake dry run reported `series=9920 repaired=9850 deleted=9874` and
  `rekeyed=8 skipped=70`. All 9,874 proposed deletions and nine source mappings into eight re-keyed rows
  matched Yahoo quote-clock artifacts such as `2026-08-24T20:00:00Z`; all 70 ambiguous series
  failed closed. Dry-run SHA-256: `f20e2c279ec2d75225fe821e013005efc434f62560b2906627c86583a21d8374`.
- The one-time apply ran under the exclusive server lock and exited 0 with the exact dry-run
  totals plus `failed=0`. There were no lock-time re-plan skips, disconnects, or malformed lines.
- Two immediate verification dry runs were byte-identical and reported
  `series=71 repaired=0 deleted=0 rekeyed=0 skipped=71`. The additional skip is TVGNW: its safe
  Aug 21 quote-clock row
  was re-keyed to `2026-08-21T13:30:00Z`, after which its remaining sole-day rows became an
  intentionally non-actionable, fail-closed phase anomaly. Zero planner-repairable duplicates
  remained in either snapshot. Verification SHA-256:
  `01ae1a70dfe1f5a5de470def387013bafbe4cef306de8ae44b10ba276de6700f`.
- Public `/api/health` and `/api/ready` both returned 200 with the exact release SHA; market-data,
  scanner, and Supabase were healthy. Fresh confirmed daily responses for VST, MRNA, AAOI, META,
  APP, SPY, NVDA, AAPL, TSLA, QQQ, CRM, SMCI, STRL, SKHY, and AMZN had zero duplicate trading
  dates and exactly one Aug 24 candle at `2026-08-24T13:30:00Z`. Production 1D chart switching
  passed for the same sample with no browser warnings or errors.
- Temporary server repair logs were removed only after hashed audit copies were retained. The
  release-record branch was verified clean after this documentation-only commit; `ARCHITECTURE.md`
  already matches the deployed client guard, Yahoo live-row realignment, and repair safety model.

# MACD pane: crosshair dies in the lower band (2026-09-01)

## Goal

Reported: "on my chart on MACD i don't have a cursor below the 0 level" — the crosshair
(vertical + horizontal line, value badge, legend readout) stops tracking in the lower part
of the MACD pane.

## Root cause

`.chart-navigation-controls-trigger` (app/procharts/features/chart/components/chart-stage.tsx:589,
styled in app/procharts/app/globals.css:6963) is an invisible `position:absolute` band —
`left:0; right:0; bottom:<timeScaleBottomOffset>; height:72px; z-index:17` — layered ON TOP of the
pane canvases. It exists purely as a CSS `:hover` target for
`.chart-navigation-controls-trigger:hover + .chart-navigation-controls`.

Because it is hit-testable, it swallows every mouse event in that band. Measured on a default
1440x900 layout with MACD as the only oscillator (canvas 185px tall, 147px plot + 38px time scale):

- `document.elementsFromPoint` returns the canvas for pane-local y 0..112 and the trigger for
  y 113..184.
- So the bottom 34px of the MACD **plot** never receives `mousemove`: no crosshair, no value
  badge, and the legend freezes on the last bar that did reach the canvas.
- The whole time-scale strip of the bottom pane is covered too, so time-axis drag-zoom is dead
  there as well.

How far up the dead band starts depends on the pane height, which is why it reads as "below the
0 level": on a pane where the MACD zero line sits in the lower third, the band begins at the
zero line.

## Plan

Keep the reveal UX exactly as it is (same 72px proximity band, same fade), but stop the band from
consuming pointer events:

- Make the trigger `pointer-events: none` so it can never intercept the canvas again.
- Hit-test the trigger's own rect from a `mousemove` on `.chart-pane-stack` (events bubble up from
  the canvas, so nothing is blocked) and toggle `data-nav-controls="visible"` on the stack.
- Drive the controls' visibility from that attribute instead of `:hover` on the trigger.

## Checklist

- [x] `pointer-events: none` on `.chart-navigation-controls-trigger`.
- [x] Reveal `.chart-navigation-controls` from `.chart-pane-stack[data-nav-controls='visible']`.
- [x] Proximity hit-test + `onMouseLeave` reset in `chart-pane.tsx`.
- [x] Verify in the browser: crosshair line + axis badge track the pointer through the full MACD
      plot, including the previously dead bottom band.
- [x] Verify the nav controls still fade in near the bottom and stay clickable.
- [x] Verify time-scale drag-zoom works on the bottom pane.
- [x] Regression spec + ARCHITECTURE.md note.
- [x] Typecheck / lint / tests.

## Review

**One invisible div, three broken interactions.** `.chart-navigation-controls-trigger` was a
hit-testable 72px band stacked over the pane canvases at `z-index: 17`, existing only so
`.chart-navigation-controls-trigger:hover + .chart-navigation-controls` could reveal the
zoom/scroll cluster. Because the canvas is the only element that sees the pointer, everything
derived from `mousemove` died inside that band: the crosshair, its axis value badge, the legend
readout, and the bottom pane's time-scale drag. This had already regressed once in a narrower
form — `indicator-pane-sizes.spec.ts:850` pins the band above collapsed pane rows because it was
eating their hover controls — but the plot area itself was never covered by that fix.

**The fix keeps the reveal UX byte-for-byte.** Same band, same 72px, same fade, same
`timeScaleBottomOffset`. The band is now `pointer-events: none`, and `ChartPane` hit-tests its
rect from a `mousemove` that bubbles up out of the canvas, toggling `data-nav-controls="visible"`
on `.chart-pane-stack`. The toggle is an imperative `dataset` write guarded by an equality check,
so a pointer sweep costs one `getBoundingClientRect` and no React render.

**Measured before/after** on a 1440x900 layout with MACD as the only oscillator (185px canvas =
147px plot + 38px time scale):

| pane-local y | before | after |
| --- | --- | --- |
| 0–112 | canvas topmost, crosshair tracks | unchanged |
| 113–146 (bottom 23% of the plot) | trigger topmost, `data-pointer-area="outside"`, no crosshair | canvas topmost, crosshair at the pointer, badge `-4.61K` |
| 147–184 (time scale) | trigger topmost, drag-zoom dead | `data-pointer-area="time-scale"`, drag compresses the axis |

Where that dead strip started was a function of pane height, not of the data — which is why it
reads as "no cursor below the 0 level": on a pane whose MACD zero line sits in the lower third,
the strip begins at the zero line.

**Tests.** `signed-out-auth.spec.ts` gained the regression: with the pointer inside the band the
controls must be at `opacity: 1` **and** the canvas must still report `data-pointer-area="plot"`
with a `data-crosshair-index` that moves. It fails on the pre-fix tree with
`Expected "plot" / Received "outside"`. `indicator-pane-sizes.spec.ts` 17/17 green;
`chart-context-menu`, `bar-replay`, `undo-redo`, `dismiss-layer`, `fib-extension`,
`drawing-timeframe-anchors`, `mobile-chart-shell`, `macd-divergence` run to the same failure set
by name as the unmodified tree (12 pre-existing signed-out failures + the pre-existing
`chart-context-menu:247`, all verified by stashing). `tsc --noEmit` clean; the one lint error in
`signed-out-auth.spec.ts` is pre-existing and unrelated.

# Loading states everywhere — a `skeleton` component wired to every waiting surface

## Goal

A refresh shows nothing for a few seconds. The cause is not slow data: there was no loading
vocabulary in the system at all. `DESIGN.md` § States specified empty/error/warn but not
**loading**, so `EmailConfirmationGuard` blanked the whole app to a bare spinner while
`getSession()` was in flight, `AuthGate` returned `null` on `/scanner` and `/backtester`, the
watchlist printed `—` for both "still fetching" and "no such value", and the backtester rendered
its *empty* state while loading.

## Plan

- Take the design flow from stage 1: propose → draw → promote a `skeleton` component before any
  app code.
- Ship it as one primitive plus an app-shell composition, then wire it surface by surface in
  four independently shippable phases, highest-visibility first.
- Where a surface cannot distinguish "not fetched" from "fetched, no value", fix the data
  (add the settled flag) rather than styling around it.

## Checklist

### Phase 0 — design system
- [x] `design/proposals/skeleton.md` written from the template
- [x] Tokens: `--skeleton-base` / `--skeleton-sheen` aliases + `--motion-skeleton` /
      `--motion-skeleton-in`, in every block that declares the surface ladder
- [x] `.pc-skeleton` recipe in `design/gallery/preview.css` (+ shell composition)
- [x] `design/gallery/components/loading-states.html` drawn, all states, both themes
- [x] Card added to `design/gallery/index.html`
- [x] Reviewed with Playwright screenshots in both themes
- [x] Promoted into `DESIGN.md`: frontmatter (colors, motion, `components.skeleton`) + the
      four rules in § States
- [x] Proposal file deleted

### Phase 1 — primitive + the blank screen
- [x] `components/ui/skeleton.tsx`
- [x] `components/app-shell-skeleton.tsx` (`ChartShellSkeleton`, `WorkbenchShellSkeleton`)
- [x] Recipe mirrored into `app/globals.css` (+ tokens on `.chart-terminal`, both themes)
- [x] `EmailConfirmationGuard` renders the chart shell instead of a spinner in a void
- [x] `AuthGate` renders the workbench shell instead of `null`

### Phase 2 — chart pane
- [x] `pane-overlays.tsx` loading branch becomes a content-shaped chart skeleton, no scrim
- [x] Retire `.loading-panel` / `.loading-line`

### Phase 3 — widget bar
- [x] `watchlistStockQuotesSettled` / `watchlistCryptoQuotesSettled` + `isQuotePending`
- [x] Watchlist rows, detail view and dialogs use it instead of a bare `—`
- [x] `assetDetailsStatus` for the details panel + data window
- [x] Alerts panel: skeleton rows while `!hydrated` instead of the empty state
- [x] Indicators dropdown: skeleton rows for the shared-catalog load

### Phase 4 — workbench pages
- [x] Scanner: skeleton rows inside the real table; delete the off-token `#dfe4f2` spinner
- [x] Backtester: skeletons for `universeLoading` / `resultsLoading` / `tradesLoading`
- [x] `loading:` fallbacks for the two docked `next/dynamic` imports

### Verification
- [x] `tests/e2e/loading-states.spec.ts` (route interception to hold the state open)
- [x] App ↔ gallery parity in both themes
- [x] Grep gates: no hardcoded colors, no numeric font-size/weight in changed CSS
- [x] Regression suites re-run; `ARCHITECTURE.md` synced

## Review

### What was actually wrong

Not slow data — a missing vocabulary. `DESIGN.md § States` specified empty, error and
warn but never **loading**, so every surface improvised or gave nothing:

- `EmailConfirmationGuard` (wraps every route but `/admin`, `/docs`,
  `/auth/reset-password`) replaced the entire app with a 28px spinner on an empty canvas
  until `getSession()` returned. `AuthGate` returned `null`, so `/scanner` and
  `/backtester` were literally blank. **This was the "few seconds of nothing".**
- The chart pane's only affordance was a floating card on a blurred scrim holding two
  gradient bars that never animated — `overflow: hidden` left over from a sweep that was
  never built.
- The watchlist printed `—` for "still fetching" *and* "no such value". That was a data
  bug wearing a styling costume: `watchlistQuotes` starts `{}` and a missing key meant
  both things at once.
- The backtester rendered its **empty** state mid-fetch, so "No closed trades" sat one
  render away from a ledger that was about to appear.
- The scanner's spinner hardcoded `#dfe4f2`, which had been failing the design system's
  own colour gate.

### What changed

Design system first (`skeleton` promoted through the full flow), then four shippable
phases: the primitive plus the two auth shells, the chart pane, the widget bar, the
workbench pages. Two colour tokens, both **aliases** of the surface ladder rather than
new values, declared in every block that declares the ladder — a custom property
substitutes where it is *declared*, and the app declares surfaces on `.chart-terminal`,
not `:root`. Two motion tokens carry a 1400ms sweep and a 160ms fade behind a 140ms
delay.

Three decisions worth keeping:

1. **The plot is not a skeleton.** A canvas's shape is not a rectangle of fill; a slab
   that size read as a broken image. The chart's *chrome* is drawn instead — legend,
   price-axis badges, time axis — and the pane and the whole-screen shell share one
   `ChartFieldSkeleton` so they cannot drift.
2. **The loading screen reads the pathname.** Painting the chart's frame in front of
   `/scanner` swaps one shape for a different one a second later, which is a worse lie
   than the blank it replaced.
3. **Missing flags were added, not styled around.** Two settled booleans and one details
   flag, so `—` can finally mean only "no value". Settled means *answered*, not answered
   well — a failed poll retires its skeletons too, or a dead venue shimmers forever.

### Verification

- `tests/e2e/loading-states.spec.ts` — 9/9 pass. Route interception holds `/auth/v1/*`
  and `/api/*` open; an **expired** session token is what forces `getSession()` through a
  network refresh and holds the auth gates open from outside the app.
- Measured empirically: first paint at **152ms**, full at **302ms** (the 140+160 design),
  so a sub-140ms fetch never paints. Reduced motion → static block, sheen hidden.
- With every quote endpoint answering `{tickers: []}`: 0 skeletons, 43 em dashes — the
  skeletons retire correctly.
- Production `next build` clean. Unit suites: watchlist-columns, watchlist-symbols,
  chart-alerts, document-title, scanner ×3, backtester ×2, strategy — all pass.
- Design gates clean on every changed CSS file; 2 hardcoded `#dfe4f2` removed.
- App ↔ gallery parity checked **mechanically**, not by eye: a declaration-level diff of
  all 19 shipped `.skeleton*` / `.shell-skeleton*` rules against their `.pc-*` reference
  reports no drift and no shipped rule without a drawn reference. Stage 7 back-ports
  (`flex: none`, the chart-chrome plot, the workbench frame) landed in the gallery first.
- Regression: `signed-out-auth.spec.ts` 15/15 pass.

### Gotchas found

- **Next dev serves stale `globals.css`.** Twice, edits to the 12k-line file were not
  picked up and the browser ran the previous rule set — silently, so the symptom looked
  like a CSS bug. `rm -rf .next` and restart is the fix; verify by reading the served
  stylesheet, not the computed style.
- `scanner.spec.ts` fails to collect under Playwright (`test.describe() called here`) on
  a **clean tree** — pre-existing, not caused by this work.
- Lightning CSS minifies `grid-template-areas` + rows + columns into the `grid-template`
  shorthand; it survives correctly, but a stale-CSS diagnosis will mislead you first.

# Scanner unit suites: realign `stripScannerLocalFilters` tests with the snapshot tiering

## Goal

`pnpm run test` never finished. `test:scanner` failed at `tests/scanner.test.mts:1950`, and because
the aggregate script is one `&&` chain, the 20 suites after it never ran at all — including the two
that fail for the same reason (`test:scanner-supertrend`, `test:scanner-macd-pivot-divergence`).

## Plan

- Decide which side is wrong by reading `stripScannerLocalFilters` and its one production call site,
  not by patching the assertion to match whatever the code now returns.
- Fix the wrong side, and re-word the comments that assert the stale contract in prose.
- Confirm the whole `test` chain runs end to end, since the failure was masking 20 suites.

## Checklist

- [x] Trace the three failures to one cause: `stripScannerLocalFilters` changed contract in `cc453e6`.
- [x] Confirm the production side is the correct one (`services/scanner/src/metrics.ts` precomputes
      `STD`/`STA`, `MPD`, `SRVR`/`SRVS`; `refine.ts` rebuilds only slopes, pivot S/R, trend lines).
- [x] Update the three stale assertions and the comments that stated the old contract.
- [x] `pnpm run test` green end to end (42/42 chained scripts).

## Review

**One root cause, three suites.** All three failures are the same assertion helper. `cc453e6`
("stop the traded-value cap hiding most of the market") moved Supertrend, the MACD pivot divergence
and the volume-scored S/R levels into the snapshot, and narrowed `stripScannerLocalFilters` from
"drop every level, Supertrend and MACD-divergence filter" to "drop only the pivot S/R and trend-line
filters". It updated the `services/scanner` tests but not the three app-level suites, which still
pinned the pre-`cc453e6` contract.

**The tests were the wrong side, and the fix is not cosmetic.** `stripScannerLocalFilters` has
exactly one production caller: `refine.ts:181`, which narrows rows before reading history. It must
strip precisely the families `refine.ts` is about to rebuild — `collectScannerSlopeRequests`,
`collectScannerLevelRequests` (break levels only) and `collectScannerTrendlineRequests`. Everything
else is already on the row from the snapshot, so stripping it would pick candidates without that
condition applied and let the traded-value ordering hide rows that should have survived — the exact
defect `cc453e6` was fixing. Restoring the old assertions would have re-broken it.

**What changed.** Three assertions flipped from "dropped" to "kept", plus their comments, which
described a "provider pass" / "sent upstream" model that no longer exists now that the scan is local.
Two of them gained a companion case so they cannot pass vacuously: the volume-level one pairs
`srVolumeResistanceDistance` with `srResistanceDistance` and the Supertrend one adds a pivot-S/R chip,
so each asserts the boundary (snapshot filter survives, rebuilt filter drops) rather than just its own
half. No production code changed.

**Verification.** `pnpm run test` exits 0 with all 42 chained scripts running — 20 of which had never
executed while `test:scanner` was failing, and all of which pass. No browser check: the change is three
unit assertions with no rendered surface, so a Playwright run would prove nothing about it.

# Watchlist panel layout persistence + TradingView row-gutter parity

## Goal

Two reader-visible defects in the right widget bar's Watchlist. First, the panel forgets how it was configured: a folded section reopens and a shrunk details window returns to half the page on the next load. Second, the numbers do not line up with the column labels above them, which reads as "Last is floating with a gap on each side" rather than as what it is.

## Plan

- Persist section collapse with the list it belongs to, and the two widget-bar sizes beside the open page in `procharting:workspace-ui:v1`.
- Measure the real TradingView watchlist before touching any geometry, rather than inventing numbers from the reported symptom.
- Fix the alignment at its cause, and promote the rule into the design system before the app code, per `design/WORKFLOW.md`.

## Checklist

- [x] `toggleWatchlistSectionCollapsed` was the only watchlist mutator calling the bare `setWatchlistLists`; route it through `persistWatchlistLists`, ungated and without an `updatedAt` bump.
- [x] Extend `WorkspaceUiState` with `watchlistSplit` and `widgetbarWidth`, move the clamps/defaults there, and make `persistWorkspaceUiState` merge a partial so the page and the geometry cannot erase each other.
- [x] Hydrate both sizes in `useWidgetbarResizeController` after mount and commit them on `pointerup`, without widening the hook's five-binding contract.
- [x] Measure tradingview.com/chart's watchlist with Playwright: gutters, per-column rects, alignment, scroller.
- [x] Promote `data-table-detached-header` into `DESIGN.md` + `gallery/preview.css` + a `data-table.html` card.
- [x] Hide `.wb-watchlist-body`'s scrollbar and give the symbol cell TradingView's `padding-right: 8px`.
- [x] `tests/workspace-ui-state.test.mts` (wired into the `test` chain) + `tests/e2e/watchlist-layout-persistence.spec.ts`.
- [x] Update `ARCHITECTURE.md`; commit, push, clean up.

## Review

**The alignment bug was the scrollbar, not the gutters.** Measured against live TradingView at its 300px default, our left gutter (16px to the logo) and right gutter (16px to the Chg% digits) were already TradingView's exactly. What was wrong: the header row is a *sibling* of `.wb-watchlist-body`, not a row inside it — the wrapper exists so the column-resize guide can be measured against one box — so the scroller's 15px scrollbar narrowed the rows and not the header. Measured before the fix, the `Last` cell sat at 92px in the header and 77px in the rows, and `Chg%` ended 9px from the panel edge in the header and 24px in the rows. Every value was a scrollbar-width left of its own label, with the leftover space showing up as the reported gap. TradingView hides its list scrollbar (`scrollbar-width: none`) for exactly this reason; doing the same puts every column boundary within 1px of TradingView's. The Symbol cell also gained TradingView's `padding-right: 8px`, which keeps a truncated name off the Last value.

**Persistence.** `toggleWatchlistSectionCollapsed` was the single watchlist mutator that never wrote to storage — `collapsed` was already in the serialized shape and already restored on load, so it only survived as a side effect of the *next* unrelated edit, which is why the bug looked intermittent. The two widget-bar sizes were plain `useState` that storage never saw; they now live beside the open page in `procharting:workspace-ui:v1`. Because the page and the geometry have independent writers, `persistWorkspaceUiState` merges a partial instead of writing the whole object — otherwise switching to Alerts would erase the split. The page stays strictly parsed (an unreadable value leaves the store's `watchlist` default open); the two sizes are advisory and clamp or fall back, so a corrupt number can never cost the reader their open page.

**Verification.** `tests/workspace-ui-state.test.mts` covers the parse/clamp/merge contract, `tests/e2e/watchlist-layout-persistence.spec.ts` adds five specs (collapse round-trip both ways, split round-trip, width round-trip, page switch preserving geometry, and the scroller costing the rows no width). All 17 watchlist e2e specs pass. The full e2e run flagged one real regression — `indicator-pane-sizes.spec.ts:885` pinned the blob's exact two-field shape — now asserting the page *and* that the untouched sizes are still their defaults, which is the stronger check. Re-running the 10 spec files that failed against a stashed `HEAD` diffed to 23 shared failures, 0 fixed, 1 regression (that one); the 23 are 503s, timeouts and strict-mode violations unrelated to the watchlist. Three scanner unit suites also fail identically on `HEAD` (`srVolumeResistanceDistance`).

# Dedicated GitHub Actions self-hosted CI runner

## Goal

Move trusted, repeatable CI and release-image builds off billable GitHub-hosted runners onto a dedicated Proxmox VM without letting build workloads contend with the production `procharts` VM. Keep jobs that depend on GitHub-hosted attestation trust or carry Kubernetes production credentials on GitHub-hosted runners.

## Plan

- Reuse the repository-scoped GitHub runner model, but give CI its own VM and unique `procharts-ci` label. The existing `procharts-vm` runner remains deployment-only because it shares VM 102 with the live application and has only 2.5 GB free on its root filesystem.
- Create an Ubuntu 24.04 cloud-image VM on Proxmox with four vCPUs, 4 GB guaranteed / 8 GB maximum ballooned RAM, a 40 GB thin-provisioned disk, DHCP networking, QEMU guest agent, Docker Engine, Buildx, Compose v2, and a non-login `gha` service account. The runner executes one job at a time; GitHub queues excess work.
- Route same-repository pull requests and protected-branch pushes to `procharts-ci`, while fork pull requests retain `ubuntu-latest` isolation. Route the VM release-image build to `procharts-ci`; keep production deployment on `procharts-vm`.
- Keep Kubernetes image publication GitHub-hosted because provenance verification explicitly rejects self-hosted runners. Keep Kubernetes deployment GitHub-hosted so its kubeconfig is never written to the persistent CI VM.
- Pin every action used by a self-hosted workflow to a full commit SHA, retain read-only default token permissions, and add bounded Docker/workspace cleanup so the persistent guest cannot fill its disk.

## Checklist

- [x] Inspect repository workflows, GitHub permissions, existing runner registration, and recent workflow behavior.
- [x] Inspect Proxmox host and production runner VM capacity without changing `.env`.
- [x] Provision and patch the isolated `procharts-ci` VM.
- [x] Install Docker Engine, Buildx, Compose v2, and GitHub Actions under the non-login `gha` account.
- [x] Route trusted CI and VM image builds to `procharts-ci`; preserve fork, production-deploy, provenance, and kubeconfig boundaries.
- [x] Pin self-hosted action dependencies, enforce repository SHA pinning, add cleanup, and update operational and architecture documentation.
- [x] Validate workflow syntax, run the real self-hosted CI and deployment workflows, and inspect production with Browser/DevTools.
- [x] Commit, push, and confirm the working tree and temporary test artifacts are clean.

## Review

VM 104 is online as `procharts-ci` with four vCPUs, 4 GB guaranteed / 8 GB maximum RAM, a 40 GB disk, QEMU guest agent, IPv4-only DNS handling, inbound UFW isolation, and daily bounded cleanup. GitHub Actions runs as non-login `gha` without `sudo`; Docker access is the intentional root-equivalent build boundary. VM 102 remains deployment-only as `procharts-vm`.

Trusted pushes and same-repository pull requests now run on `procharts-ci`; fork pull requests stay on `ubuntu-latest`. VM image builds run on VM 104, production deployment runs on VM 102, and Kubernetes publication/deployment stay GitHub-hosted for provenance and kubeconfig isolation. All 38 remote action references use full commit SHAs, and repository policy now enforces SHA pinning.

The first real run exposed two environment gaps and one missing package. BuildKit initially selected unreachable IPv6 registry addresses, Kubernetes validation assumed the system Python included pip, and the market-data socket-contract test required Docker Compose v2. IPv6 is now disabled and AAAA answers are filtered through local `dnsmasq`; Kubernetes explicitly sets up Python 3.12; Ubuntu's matching `docker-compose-v2` package is installed. The socket contract passes as `gha` and leaves no test containers, networks, or volumes.

Validation passed: `actionlint`, `git diff --check`, Node 22/Python 3.12/PostgreSQL 15/BuildKit pulls, the market-data Compose socket contract, and CI run [33399676818](https://github.com/rabinovich101/ProCharting/actions/runs/33399676818) attempt 2 with all nine checks green. Deploy run [33398947263](https://github.com/rabinovich101/ProCharting/actions/runs/33398947263) built all four release images on `procharts-ci`, deployed on `procharts-vm`, and passed its health-gated cutover. Public `/api/health` and `/api/ready` report the deployed SHA and all dependencies ready.

Post-build checks show VM 104 at 6.75/37.70 GiB root-disk use and 3.29/8.00 GiB RAM, with one listener and no leftover worker or test resources. VM 102 still has only 2.54 GiB free on its root filesystem, confirming why CI must not run there. Browser/DevTools validation at 1280x720 rendered the production chart and live feed with no viewport overflow and no console warnings or errors. GitHub's private PR UI was unavailable in the unsigned-in in-app browser, so authenticated GitHub CLI/API evidence was used for workflow and runner validation.

# Add forex, commodities and government bonds

## Goal

Chart forex pairs, commodity futures and government bonds alongside the existing crypto,
stocks and indices — persisted in `market_candles` exactly like stocks (same lake, same
backfill, same daily tail cron), and lighting up the Forex / Bonds / Futures search tabs that
shipped with no data behind them.

## Where the data comes from

**Yahoo Finance, through the existing market-data lake — no new provider or credential.**
`fetchYahooCandles` builds `${YAHOO_CHART_BASE}/${encodeURIComponent(symbol)}` and is fully
symbol-generic. 46 symbols probed live, all 46 returned valid OHLC plus session metadata.

**Alpaca was evaluated and rejected** (probed with the repo's live keys): forex returns
`403 insufficient grants` and its schema is `bp`/`mp`/`ap` — bid/mid/ask, no OHLC; fixed income
is latest-quote-only with no history endpoint; futures/commodities return `404`. It stays
US-equities-only, which `STOCK_SYMBOL_PATTERN` already enforces.

## Checklist

### Phase 1 — Lake accepts the symbols and the venues
- [x] Widen `YAHOO_SYMBOL_PATTERN` to admit `=` in both copies (`upstream/stocks.ts:9`,
      `app/api/stocks/_lib.ts:14`) — `EURUSD=X`/`GC=F`/`ZN=F` were rejected at 6 call sites
- [x] Widen `DEEP_LINKABLE_SYMBOL_PATTERN` (`ChartWorkspace.tsx`) so `?symbol=` round-trips
- [x] `VENUES` → 5 members (`services/market-data/src/types.ts`)
- [x] Venue-scope the OHLC>0 rule — see "Correction" below, it was 5 layers not 1
- [x] Migration `026_multi_asset_venues.sql` — venue CHECKs, venue-scoped positivity,
      scanner enqueue narrowing
- [x] Regression test pinning the Alpaca exclusion

### Phase 2 — Route the venue end to end
- [x] `LakeVenue` → 5 members; `isLakeVenue`; `lakeVenueForSymbol` seed-derived
- [x] `symbol-venue.ts`: 3 venues, prefixes `FOREX:`/`COMMODITY:`/`BOND:`, labels,
      `isYahooFinanceVenue` as a set, new `isEquityVenue`
- [x] Sync sites: `VENUE_QUOTE_SUFFIXES`, `CANDLE_SNAPSHOT_VENUES`, `parseIdentity`,
      `getAssetTypeForVenue`, `getSymbolMarketDescription`, `createFallbackSymbolSearchOption`,
      `candle-response-authority`
- [x] Confirmed no change needed: `ALLOWED_VENUES`, `MCP_MARKETS`

### Phase 3 — Precision
- [x] Split `isEquityVenue` out of `isYahooFinanceVenue` so the equity tick cap stops applying
- [x] Seed-declared decimals returned directly (pin, not just cap — a cap cannot pad `1.35340`)

### Phase 4 — Seed catalog and search
- [x] `YAHOO_INSTRUMENT_SEEDS` (46) in `lib/marketCatalog.ts` with declared class, exchange,
      currency, tick — generated from live Yahoo metadata, names curated
- [x] Seed options wired into the search catalog; commodities → `futures` tab (as TradingView does)
- [x] Distinct per-class search tags (a naive `[class, category]` produced "forex forex")
- [x] `symbol-logo.tsx`: stop requesting crypto CDN icons for Yahoo instruments; class icons

### Phase 5 — Persistence and backfill
- [x] `symbols/{forex,commodities,bonds}.txt`, generated from the seed catalog
- [x] `VENUE` knob in `backfill-us-market.sh` (the CLI already supported `--venue`)
- [x] Daily tail workflow loops the venues sequentially

### Phase 6 — Sessions
- [x] No code needed — Yahoo returns real `currentTradingPeriod` windows for all three classes

## Correction found during implementation

**The OHLC>0 rule is enforced in five layers, not one.** The plan found only `validateCandle`.
Also enforced by the DB CHECK `market_candles_ohlc_positive`, `stock-stream.ts:114-126`,
`stock-candle-snapshot-cache.ts:110-122` and `candle-validation.ts:34-42` — and layers 3-5 are
*batch-atomic*, so one legitimate negative bar fails the whole request rather than leaving a gap.
Resolution: the three client-side validators check *shape* (finite, nonnegative volume, high/low
envelope) and no longer judge sign; the business rule stays at the two persistence boundaries,
where the venue is known.

**A sixth venue constraint only surfaced against a real database**: `scanner_refresh_queue_venue`,
reached through the `market_candles_scanner_enqueue_*` triggers. Every new-venue insert failed on
it. The scanner is a US-equity screener with no fundamentals for a currency pair, so the fix
narrows the enqueue triggers to `('stocks','indices')` rather than widening a constraint that
honestly documents the scanner's scope.

## Review — what changed

22 files. The shape of the work is a venue-registry widening plus one migration; there is no new
provider code because the Yahoo upstream was already symbol-generic.

- **Service** (`services/market-data`): 5 venues, `venueAllowsNonPositivePrices`, an options arg on
  `validateCandle` threaded through `db.ts` / `server.ts` / `repair-quarantined-candles.ts`,
  `=` admitted by the symbol pattern.
- **App**: 3 client venues and their prefixes; seed-derived `lakeVenueForSymbol`; the 7 sync sites;
  seed-declared precision; the 46-instrument catalog; search and logo wiring.
- **Infra**: migration 026; three universe files; a `VENUE` knob in the backfill script; the daily
  tail workflow loops all four venues.
- **Tests**: `tests/multi-asset-venues.test.mts` (new, registered in the chain), plus venue-scoped
  validation cases and the Alpaca-exclusion invariant in the service suite.

### Verified
- 256 app tests + 248 market-data tests pass; both projects typecheck clean; lint unchanged
  (the 109 pre-existing errors are all in `packages/scanner-core/*` and `middleware.ts`).
- Migration applied to the local Supabase DB: 162,448 existing rows intact, and all six
  constraint cases behave (negative WTI accepted under `commodities`, the identical row rejected
  under `stocks`, unknown venue rejected, envelope still enforced, scanner queue untouched,
  equity enqueue still working).
- Lake served all three classes end to end and **persisted** them — a second request is
  `x-market-data-source: db`. Intraday shape is correct: `EURUSD=X` 1h has 830 bars over the same
  span where `^TNX` has 245 (24/5 vs US-session).
- In the browser: EURUSD renders 5 decimals padded (`O 1.16577 H 1.16591 L 1.15821 C 1.15870`),
  GC=F at COMEX with volume, ^TNX at 3 decimals; the SSE relay opens on `/api/stocks/stream`;
  **no `/api/binance` request fires for a Yahoo symbol** (the `binance-spot` fallback is the
  hazard that guard protects against); Forex/Bonds tabs populate; searching "gold" finds `GC=F`.

### Known limitations (deliberate, not oversights)
- The **Futures tab lists crypto perpetuals first**, so commodities are far down when browsing
  with an empty query. This is pre-existing catalog array order, not a regression; search by name
  works. Fixing it means sorting the empty-query list by `popularity`, which would also reorder
  the All tab — out of scope here.
- **32nds display** for Treasury futures (`ZN=F 107.875` = `107'28`) is not implemented; they
  render as 5-decimal prices.
- **`USX` (US cents)** is carried in the seed for 8 grains/softs/livestock contracts but not
  surfaced in the UI. Values are stored exactly as Yahoo sends them, matching other platforms.
- **No venue-level session schedule.** CME products read "open" during the Sunday and
  17:00-18:00 ET breaks. This is the legend glyph only; candles are unaffected.
- **Long-tail search** still only covers the 46 seeded instruments. The TradingView scanner
  serves `forex` (6,333), `futures` (53,641) and `bonds` (1,161) through the same POST the
  directory worker already uses, but its namespaces (`FX_IDC:EURUSD`, `TVC:DE10Y`) need a Yahoo
  mapping layer and it returns quotes, not OHLC.
- **Yahoo intraday retention is a rolling window** (1m 30d, 5m-30m 60d, 1h+ 730d), so deep
  intraday history accrues only as the lake keeps ingesting — the same position stocks are in.

---

# Reduce GitHub Actions spend

Requested 2026-08-29: review the workflows and cut unnecessary Actions usage.

## Measurement (before)

Private repo, so every GitHub-hosted minute is billable. Over 100 runs (2026-08-26 -> 08-29):

| Workflow | GH-hosted (billable) | Self-hosted |
|---|---:|---:|
| CI | **689 min** | 0 |
| Deploy VM | 98 min | 260 min |
| Maintain Daily Market Data | 0 min | 499 min |

~262 billable min/day -> **~7,870 min/month** against a 3,000-min quota. **CI is 88% of spend.**

Across the last 21 commits to `main`, jobs ran that nothing had changed: `scanner` **0/21**,
`python-runner` **0/21**, `build` 1/21, `kubernetes` 2/21, `market-data` 7/21, app jobs 12/21.

## Checklist

- [x] Change-gate every job behind a `changes` job (plain `git`, no third-party action)
- [x] Add `ci-required` aggregator so path-filtered jobs cannot hang a required check
- [x] Audit every tracked file for filter blind spots; close all of them
- [x] Drop the Node 18/20 matrix to a single Node 22 (nothing ships on 18/20)
- [x] Make `typecheck:packages` enforcing; drop the broken app typecheck from `build`
- [x] Remove the no-op "Check bundle size" step
- [x] Remove the dead `develop` push trigger
- [x] Add PR-only concurrency cancellation
- [x] Add Buildx + GHA layer cache to `app-image`
- [x] Update ARCHITECTURE.md (new section 1.0 Continuous Integration)
- [ ] Enable branch protection on `main` with `ci-required` as the only required check
- [ ] Fix the ~109 real lint violations, then make `pnpm lint` enforcing

## Review

**Root cause, not a trim.** The number of workflow files was never the cost. Two of the five
(`publish-kubernetes-images.yml`, `deploy-kubernetes.yml`) are `workflow_dispatch`-only and have
never run — they cost nothing and back a real capability (`infra/kubernetes/`), so they were kept
untouched. All spend was CI running all 8 jobs on every commit.

**Two checks were costing money while gating nothing.**

1. `pnpm typecheck || warning` emitted **8,659 TypeScript errors** in the latest run — all 8,659
   in `app/procharts`, zero in `packages/*`. Cause: `app/procharts` is a separate npm project
   outside `pnpm-workspace.yaml`, so `tsc -p app/procharts/tsconfig.json` ran with no dependencies
   installed; TS7026 x6,653 and TS2307 x240 are the missing-`node_modules` signature. The
   `admin-security` job already typechecks that app correctly and enforcing, after `npm ci`. The
   `build` job now runs only `typecheck:packages`, verified locally at exit 0 / 0 errors, and is
   enforcing.
2. "Check bundle size" was `find … -exec ls -lh` — it printed sizes and asserted nothing. Removed.

**Blind-spot audit was the real work.** Path filtering is only safe if no input is unmapped, so
every tracked file was routed through the shipped patterns. Six gaps were found and closed:
`vite.facade.config.ts` (drives `build:facade`), `.eslintrc.json`/`.prettierrc`, `.dockerignore`
(affects all three image builds), `docker-compose.yml`, `infra/supabase/**` and `infra/proxy/**`
(fixtures the market-data tests consume), and `services/graceful-shutdown.ts` (`COPY`'d by both
service Dockerfiles). Final audit: zero unmapped non-documentation files.

**Verification.** `actionlint` clean (harness proven by injecting a deliberate bad output ref and
confirming it was caught). The `changes` step was extracted and executed against live commit
ranges: docs-only -> 0 areas, workflow edit -> all 6, and all four fail-open paths (new branch,
empty SHA, force-push, unfetchable base) correctly run everything. `declare -A` was replaced with
parallel indexed arrays after local bash 3.2 could not run it — matching the idiom already used in
`publish-kubernetes-images.yml`.

**Result.** Replayed over 13 real merges to `main`: **13 -> 5.5 billable min/run (57%)**, or ~4.8
(**63%**) once the `app-image` layer cache warms. Projects ~7,870 -> ~2,900 min/month, back inside
quota. No check was lost; two broken ones became real.

**Two governance issues surfaced (not fixed here, they need your call):**

- `main` has **no branch protection at all** (`/branches/main/protection` -> 404). CI cannot
  currently block a bad merge. `ci-required` exists specifically so this is now a one-setting fix.
- `market-data-daily-tail.yml` shares the `procharts-vm-deploy` concurrency group with `Deploy VM`
  at `timeout-minutes: 360` and `cancel-in-progress: false`, so a production deploy can queue
  behind a backfill for up to six hours. The shared lock is deliberate; the six-hour worst case
  may not be.

---

# Width-derived candle load + TradingView bar-density parity

Requested 2026-08-29: derive from `research/` a ratio that decides how many bars to
load for each chart screen size, and apply it.

## What the research says

Measured against `tradingview.com/chart` across 225 viewport widths, 8 timeframes and
3 asset classes. Two laws fit the raw CSV (re-verified here, not taken on trust):

```
slots   = ceil(pane_px / 6)     225/225 rows exact
visible = slots - 10            225/225 rows exact
loaded  = max(300, slots - 4)   215/225 rows exact, max error 2 bars
```

TradingView's ratio is **one bar per 6 px of pane, holding what fits plus ~6 bars,
floored at 300**. The floor dominates until the pane passes ~1,828 px, which is why the
fetch looks width-independent from the outside.

## What ProCharting was doing

- Hardcoded `1000`-bar fetch at every width, with `1000` baked into the request-pool key.
- `createResetViewRange` set `candlesPerView = count + 25%`, so every loaded bar was on
  screen at once — ~1.14 px per bar on a 1,428 px pane against TradingView's 6.0.
- That fit-all left `startIndex` at `-0.5`, so the history-paging effect fired immediately
  on load, prepended, re-fitted, and re-armed itself — cascading toward the 50,000-bar cap
  at ~50 sequential pool-bypassing requests per pane load.

## Checklist

- [x] Verify both laws against the raw 225-row CSV rather than the report prose
- [x] `features/chart/lib/bar-density.ts` — the law as pure, unit-testable functions
- [x] `features/chart/lib/indicator-warmup.ts` — bars a study needs before its first value
- [x] `tests/bar-density.test.mts` — 17 tests, incl. all 225 rows at zero tolerance
- [x] Width-aware `createResetViewRange`; thread `paneIndex` through all 10 call sites
- [x] Settle pass that re-derives the default once a pane is actually measured
- [x] Width-derived, quantized fetch limit; limit carried in the request-pool key
- [x] Retune history paging: on-demand trigger, 120-bar pages, never re-fit on prepend
- [x] Canvas dataset QA surface + `tests/e2e/bar-density.spec.ts` (8 specs)
- [x] Verify in the browser at 6 widths; measure the right margin off canvas pixels
- [x] Update `ARCHITECTURE.md`

## Review

**Result.** The chart now loads and draws at TradingView's density. Verified in Chromium at
390 / 700 / 1024 / 1440 / 1920 / 2400 px: bar spacing lands within `(5.94, 6.0]` at every
width and `candlesPerView` equals `ceil(plotWidth / 6)` exactly. At 1440 px the pane holds
300 bars and shows 210 slots at 6.0 px, against ~1,250 slots at ~1.14 px before. A canvas
pixel scan for candle colours puts the empty right margin at 62 px = 10.33 bars, matching
TradingView's flat 10-bar margin.

**Payload.** One request at rest instead of a cascade. The e2e suite asserts **zero**
history pages on load at all six widths — that assertion is the regression guard for the
50,000-bar cascade.

**Three things the browser found that reading the code did not:**

1. *Request-limit churn.* The pre-measure width estimate and the measured width produce
   limits a few bars apart, and the limit is part of the request-pool key — so an exact
   limit turned a pool hit into a second network round-trip. Fixed by rounding requests up
   to `CANDLE_REQUEST_STEP_BARS` (100).
2. *The settle pass fired at the worst possible moment.* Interaction bounds are written
   from the rAF paint, which runs after every effect for that render, so the pass never saw
   a fresh measurement on load and instead fired on the next state change — the first frame
   of a drag. Fixed with `chartBoundsVersion`, bumped only when a pane's measured width
   actually changes.
3. *A ±1 bar tolerance was too loose to tell a drag from a live bar.* The first mouse step
   of a drag moves the newest bar about one slot, which slipped inside the tolerance and let
   the settle pass overwrite a gesture in progress. The margin test is now exact: appending
   a live bar preserves the 10-bar margin precisely, a drag never does.

**Deliberate deviations from TradingView, all documented in `ARCHITECTURE.md`:**

- One correctly-sized initial request instead of TradingView's 300-then-top-up, reaching the
  same steady state in one round-trip rather than two.
- Indicator warmup is added to the fetch. TradingView would leave a 200-period MA blank
  across most of the visible window at 300 bars; warmup takes the max declared period across
  a pane's studies, capped at 600 bars, and a study added later tops up through the existing
  prepend path rather than re-issuing the initial request.
- A short series stays fitted instead of showing a screen of dead space.

**Not attempted, and why.** True TradingView resize semantics need viewport state stored as
`(rightOffset, barSpacing)` rather than `(startIndex, candlesPerView)`, which touches
`ChartPaneState`, the layout snapshot schema, every zoom clamp and both draw paths. The
settle pass covers the common case — an untouched default re-pins to 6 px after a resize —
without that blast radius. Recorded in `ARCHITECTURE.md` as the follow-up phase; it is also
what would let a saved layout restore its own spacing.

**Testing.** 17 new unit tests and 8 new e2e specs, all passing. `chart-history`,
`candle-loading`, `chart-workspace-store`, `chart-layout-sync` and `replay` unit suites pass.
Of the neighbouring e2e specs, 39 pass and 2 fail — `chart-context-menu.spec.ts:212` and
`:247` — and both fail identically on a stashed clean tree, so they are pre-existing.

---

# Admin Supabase data transport repair

Requested 2026-08-27: restore data on both Admin > Users and Admin > Database,
which currently render a server-side `fetch failed` error in production.

## Investigation and decisions

- Both failures originate before any table rendering: Users calls Supabase Auth
  through `supabase.auth.admin.listUsers`, while Database calls postgres-meta at
  `/pg/*`; their only shared transport inputs are the server-only
  `SUPABASE_URL` and service-role key.
- The admin UI's “Configured” label proves only that those values are non-empty.
  It does not prove the URL is reachable from the running app container.
- The VM app moved from a host pm2 process to a container on
  `supabase_default`. Production still supplies a host-oriented private
  `SUPABASE_URL`; from the app container, every request to it is refused. Kong
  is already reachable on the shared network as `http://kong:8000`, which is
  also the image's verified build-time proxy target.
- Keep the repair at the deployment boundary: give the VM app container the
  verified Kong network endpoint, allow an explicit namespaced override for a
  nonstandard topology, do not mutate `/etc/procharts/app.env` or the repository
  `.env`, and leave the server-only React/Supabase data loaders unchanged.

## Plan and checklist

### 1. Confirm the production failure

- [x] Inspect the live app container with credentials redacted.
- [x] Prove the configured host endpoint fails from the app container while the
      Kong network alias reaches both Auth and postgres-meta.

### 2. Repair the VM deployment boundary

- [x] Set the app container's server-only `SUPABASE_URL` to `http://kong:8000` for
      the app container only.
- [x] Preserve an explicit container-topology override and avoid modifying
      either env file.
- [x] Add focused deploy-script regressions for both translation and
      pass-through behavior.

### 3. Document and verify

- [x] Update `ARCHITECTURE.md` with the host-versus-container admin URL contract.
- [x] Run shell/static checks, the VM deploy regression suite, app typecheck,
      and the production build.
- [x] Verify Users and Database with Playwright and DevTools, including console
      and failed-network checks.
- [x] Remove temporary browser/test artifacts, review the task-only diff,
      commit, push, deploy, verify production, and confirm a clean worktree.

## Review

- Repaired the container deployment boundary in `scripts/deploy-vm.sh`: the app
  now uses Kong's `http://kong:8000` address on the shared Docker network, with
  `PROCHARTS_SUPABASE_CONTAINER_URL` available for nonstandard topologies. The
  repository and VM env files remain unchanged.
- Added focused regressions for the private host URL translation, the explicit
  container override, and the public fallback. The VM suite, Bash syntax,
  diff checks, admin tests, TypeScript, the Next.js production build, and all
  protected PR checks passed.
- Merged PR #286 as `15fbf95a93098221b9272dc7fb5bc4ab2b96c7d0` and completed
  the production blue/green cutover. The sole active revision is healthy; Auth
  admin-users and postgres-meta `/pg/schemas` both return 200, with no new
  `fetch failed` or `ECONNREFUSED` log entries.
- Authenticated agent-browser/DevTools and Playwright checks both passed in
  production. Users rendered two rows, Database rendered 12 schemas and 21
  public tables, and there were no console errors, page errors, same-origin
  HTTP errors, or non-aborted same-origin request failures. The temporary
  signed cookie and browser sessions were removed afterward.

---

# Watchlist drag ordering

Requested 2026-08-27: allow direct drag-and-drop ordering of both stock rows and
entire sections in the main chart watchlist.

## Investigation and decisions

- The saved watchlist model is already ordered: `WatchlistList.sections` defines
  section order and each `WatchlistSection.symbols` array defines row order. The
  existing `persistWatchlistLists` boundary writes this model to local storage, so
  no storage migration or second ordering field is necessary.
- Keep reorder rules pure in `features/chart/lib/watchlist-symbols.ts`, beside the
  existing add/remove membership rules. This makes same-section, cross-section,
  empty-section, and no-op behavior independently testable without rendering the
  very large chart workspace.
- Use the browser's native drag session with explicit row/header drop targets and
  small DOM-backed transient refs inside `WatchlistPage`. Only a completed drop
  calls back into `ChartWorkspace`, where authentication, durable state, timestamp,
  and local-storage persistence remain centralized.
- Moving a stock into a collapsed section expands the destination, so a successful
  drop never makes the moved row appear to vanish.
- Add visual before/after/inside drop feedback without adding a drag-and-drop
  dependency or changing unrelated widget-bar interactions.

## Plan and checklist

### 1. Pure ordering model

- [x] Add a pure section reorder helper with before/after semantics and no-op guards.
- [x] Add a pure stock move helper that supports same-section ordering, cross-section
      moves, empty destinations, and destination expansion.
- [x] Cover ordering, immutability, timestamps, and invalid/no-op inputs with focused
      unit tests.

### 2. Watchlist interaction

- [x] Wire persisted reorder callbacks through `ChartWorkspace` to `WatchlistPage`.
- [x] Make section headers draggable and valid before/after section drop targets.
- [x] Make stock rows draggable before/after other rows and into section headers,
      including empty sections.
- [x] Add concise drag affordance and drop-indicator styling while preserving row
      selection, removal, collapse, rename, and column-resize behavior.

### 3. Documentation and verification

- [x] Update `ARCHITECTURE.md` with the ordering and transient-drag ownership contract.
- [x] Run the focused watchlist tests, TypeScript check, and production build.
- [x] Verify stock and section dragging, cross-section moves, persistence after reload,
      console errors, network failures, and layout in Playwright plus DevTools.
- [x] Remove browser/test artifacts, review the task-only diff, commit, push, and
      confirm a clean worktree.

## Review

- Added native drag ordering for stock rows within a section or across sections,
  including empty and collapsed destinations, and for complete watchlist sections.
  Both orderings use the existing saved arrays and local-storage persistence path,
  so no storage migration or parallel rank state was introduced.
- Kept drag-over feedback in refs and DOM attributes so the high-frequency native
  drag session does not rerender the chart. Completed drops remain account-gated
  durable mutations owned by `ChartWorkspace`. Alt+Arrow Up/Down provides the same
  ordering operations for keyboard users with focus retention and live announcements.
- Added focused pure-helper coverage and a Playwright ordering suite. Final
  verification passed 15/15 watchlist-symbol tests, TypeScript, the production build,
  and 12/12 watchlist browser regressions covering add/remove, column resizing,
  same-section and cross-section stock moves, section moves, persistence, stale
  marker cleanup, and keyboard ordering. The DevTools pass showed no console or page
  errors and confirmed the draggable affordances and rendered layout.

---

# Production Kubernetes delivery

Requested 2026-08-26: apply Kubernetes to ProCharting and select a production-grade
configuration using DevOps best practices.

## Investigation and decisions

- The repository already builds four immutable production images: the standalone Next.js app,
  market-data, scanner, and the Python AST compiler. Docker Compose also supplies a deliberately
  non-persistent Redis cache.
- PostgreSQL is the durable system of record and is owned by the existing Supabase boundary. It
  stays external to this Kubernetes package; silently creating a second database would split
  production state and make rollback unsafe.
- The Python compiler remains a sidecar of each market-data process. The two containers share an
  `emptyDir` Unix socket; the compiler has no TCP listener, credentials, or network requirement.
- API replicas and background workers are separated with existing environment switches. API
  deployments can scale horizontally while singleton worker deployments use `Recreate`, avoiding
  overlapping provider refresh loops during rollout.
- The current VM is not a safe Kubernetes target: it has no cluster, three CPUs, and only 2.8 GiB
  free on its 30 GiB root filesystem while running the live Docker/Supabase stack. Kubernetes is
  therefore prepared for a managed or multi-node cluster. The live VM is not mutated or cut over.
- The production app image must be built with a public-HTTPS
  `PROCHARTS_SUPABASE_PROXY_TARGET` that resolves from the cluster. Next.js freezes the rewrites in
  its routes manifest, so the built destinations, target, and Git SHA form an immutable image
  contract rather than mutable runtime environment identity.
- Secrets are never committed or generated by Kustomize. Workloads reference pre-provisioned
  Kubernetes Secrets and a registry pull Secret; the runbook and deploy preflight define the exact
  keys.

## Plan and checklist

### 1. Container runtime hardening

- [x] Run market-data and scanner as the image's existing non-root `node` user.
- [x] Build both images and prove their configured user and runtime startup behavior.

### 2. Kubernetes base

- [x] Add a Pod Security `restricted` namespace and dedicated ServiceAccounts with API-token
      automount disabled.
- [x] Add ConfigMaps for non-secret app, market-data, scanner, and worker settings.
- [x] Add app, market-data API/worker, scanner API/worker, and Redis workloads with immutable image
      placeholders, resource requests/limits, read-only root filesystems, dropped capabilities,
      seccomp, writable `emptyDir` mounts only where required, graceful shutdown, and explicit
      startup/readiness/liveness probes.
- [x] Add ClusterIP Services for app, market-data, scanner, and Redis.
- [x] Add rolling-update availability controls, topology spreading, PodDisruptionBudgets, and v2
      HPAs only for the horizontally safe API workloads.
- [x] Add default-deny NetworkPolicies with narrowly scoped ingress, DNS, internal-service, HTTPS,
      Supabase gateway, and PostgreSQL egress allowances.

### 3. Production overlay and ingress

- [x] Add a Kustomize production overlay with SHA-tagged GHCR image placeholders, production
      replica counts, nginx ingress, TLS/cert-manager integration, SSE-safe buffering/timeouts,
      and a replaceable hostname.
- [x] Keep Supabase/PostgreSQL, ingress controller, cert-manager, metrics-server, and registry
      credentials as explicit cluster prerequisites rather than bundling provider-specific or
      state-splitting replacements.

### 4. Release automation and operational documentation

- [x] Add a fail-fast deployment script that validates the SHA tag, hostname, Kubernetes context,
      namespace Secrets, build-time Supabase target contract, rendered manifests, rollout status,
      running image IDs, and public health/readiness after apply.
- [x] Add a protected, manual GitHub Actions deployment workflow that consumes an existing immutable
      release image and a cluster kubeconfig without exposing runtime secrets.
- [x] Add a Kubernetes runbook covering prerequisites, Secret creation, image builds, deployment,
      observability, scaling, rollback, and the safe migration path away from the current VM.
- [x] Update the root README repository/deployment documentation.
- [x] Update `ARCHITECTURE.md` with the Kubernetes runtime, security, scaling, and migration
      boundaries discovered in this task.

### 5. Validation

- [x] Add CI checks that render both Kustomize layers, schema-validate them, reject mutable images
      and committed Secret objects, and assert the critical security/probe/resource contracts.
- [x] Run manifest tests and Kubernetes server-side/client-side dry-run validation where available.
- [x] Run relevant service tests, type checks, and production Docker builds.
- [x] Run the containerized app and verify `/api/health`, `/api/ready`, the main chart UI, SSE-safe
      response headers, and browser console/network behavior with Playwright and devtools.
- [x] Remove temporary browser, manifest, image, and cluster artifacts.
- [x] Review the diff for task-only changes, commit, push, and confirm a clean worktree.

### 6. Final production review remediation

- [x] Give generated ConfigMaps content hashes so every configuration change rolls its consumers.
- [x] Separate namespace bootstrap from release apply and remove deploy-time Secret reads.
- [x] Add a bounded release inventory/prune path and make rollback use the prior immutable manifest
      revision, not only prior image tags.
- [x] Protect scanner singleton loops with a PostgreSQL advisory leader lock.
- [x] Await HTTP/work shutdown and align forced-exit deadlines with pod termination grace periods.
- [x] Make Python compiler readiness non-consuming and scale market-data on compiler CPU as well as
      Node CPU.
- [x] Make the optional admin credential mode safe for a read-only, horizontally scaled deployment.
- [x] Tighten kubectl/server skew, supported Supabase origins, pinned Pod Security versions, and
      sensitive-name validation.
- [x] Generate and consume an image-owned release contract so Secret environment values cannot
      forge the Git SHA or the Supabase target used by readiness/startup.
- [x] Remove the unsafe in-namespace Kong exception; support public HTTPS only unless a separately
      reviewed private-gateway overlay owns both selectors and policies.
- [x] Document the trusted ingress real-IP boundary and the two-source post-deploy lockout check.
- [x] Pin `NODE_ENV=production` as an explicit pod value so Secret collisions cannot downgrade
      secure admin cookies.
- [x] Reject a deployment identity with direct Secret read/write/delete access and document its exact
      least-privilege release permissions and remaining workload-creation trust boundary.
- [x] Make scanner-worker readiness require active advisory leadership so a leftover VM holder
      cannot produce a green rollout with no refresh loops.
- [x] Give scanner-worker a distinct direct/session-mode database Secret and document the 70-slot
      steady/80-slot surge budget; transaction pooling cannot preserve its advisory lock session.

### 7. Public database egress remediation

- [x] Restrict the base market-data and scanner PostgreSQL rules to globally routable addresses;
      private/VPC/in-cluster database endpoints must require an explicit narrow overlay.
- [x] Add semantic validation and a negative regression fixture for the public database CIDR
      exclusions in both egress policies.
- [x] Document the public-vs-private PostgreSQL endpoint contract in the Kubernetes runbook and
      architecture boundary.
- [x] Run focused manifest policy, render, and schema checks for the completed egress change.

### 8. Independent production review remediation

- [x] Replace process-local backtester and scanner-export rate/concurrency guards with atomic,
      Redis-backed admission shared by every app replica; retain a bounded local-development
      fallback and fail closed in Kubernetes when Redis is unavailable.
- [x] Make scanner export consume only ingress-nginx's validated `X-Real-IP` boundary so forwarded
      headers supplied by clients cannot select rate-limit buckets.
- [x] Keep the public dependency gate for release verification while making the Kubernetes app
      readiness probe local-only, so a shared backend outage does not remove the frontend itself.
- [x] Add dependency-free HTTP `/live` endpoints to market-data and scanner and use them for startup
      and liveness, allowing Kubernetes to detect a blocked Node event loop without coupling
      restarts to PostgreSQL, provider, or worker-leadership health.
- [x] Extend focused unit and manifest-policy tests for the distributed limiter, trusted client
      identity, local readiness, and HTTP liveness contracts.
- [x] Re-render and schema-validate both Kubernetes layers, run service/app tests and type checks,
      repeat the required Playwright/devtools smoke test, and clean every temporary artifact.

### 9. Final diff review remediation

- [x] Keep admin-login and scanner-export client identity on one validated, deployment-selected
      header: ingress-nginx supplies `X-Real-IP`, while the supported Cloudflare/Caddy VM keeps its
      trusted `CF-Connecting-IP` boundary.
- [x] Bound scanner export execution below its distributed concurrency-lease TTL so a stalled
      provider or report cannot outlive the protected slot.
- [x] Give Redis admission/login commands a bounded deadline that invalidates a stalled client and
      fails closed instead of hanging an HTTP request.
- [x] Run focused regression tests, full proportional validation, Kubernetes render/schema checks,
      and the required Playwright/devtools smoke test; then remove all temporary artifacts.

### 10. VM Python compiler socket regression

- [x] Reproduce the failed VM release read-only and identify the exact readiness component. The
      production database is healthy, while market-data reports `python: down`; its UID/GID
      `1000:1000` cannot traverse the compiler volume or open the group-only `0660` socket owned by
      `10001:10001`.
- [x] Give only the market-data Compose container supplemental GID `10001`, matching the existing
      Kubernetes `fsGroup` contract without making the compiler socket world-accessible.
- [x] Add a regression check for the rendered Compose group contract and a real non-root shared
      Unix-socket health probe between the production images.
- [x] Update the market-data and architecture documentation with the cross-container GID invariant.
- [x] Run the focused service/VM tests, Compose validation, image smoke test, and required
      Playwright/devtools check; remove temporary artifacts afterward.
- [x] Review the task-only diff, commit, push, and confirm a clean worktree.

## Review

- Added a production Kustomize base and production overlay for the app, independently scalable API
  services, singleton workers, a native Python compiler sidecar, and an ephemeral bounded Redis
  cache. PostgreSQL/Supabase remains the external durable state boundary.
- Added restricted pod security, non-root/read-only containers, dropped capabilities, seccomp,
  resource boundaries, health probes, topology spread, disruption budgets, autoscaling, default-deny
  networking, TLS ingress, digest-pinned releases, external Secret references, and a build-target
  startup guard.
- Added manifest policy/schema validation, Kubernetes CI, protected image-publishing and manual
  deployment workflows, a fail-fast deploy script, and an operator runbook. The publisher creates
  two-platform images with maximal BuildKit provenance and SPDX SBOMs, verifies candidate digests,
  and emits GitHub keyless attestations before collision-safe promotion. Deployment re-verifies the
  immutable digests, image revision, exact platform set, and signed provenance. No live apply was
  attempted because no safe Kubernetes context exists and the current production VM lacks the
  disk/CPU headroom for a cluster.
- Restricted both database egress policies to public IPv4/IPv6 destinations on TCP 5432/6543. The
  semantic validator and rendered-manifest assertions cover both policies, and a negative fixture
  proves that removing the `10.0.0.0/8` exclusion from either is rejected. The full harness validated
  75 source objects and two 38-object release renders.
- Verification passed: the complete app suite and TypeScript typecheck; 236 market-data tests (with
  one expected host-only skip) and build; 74 scanner tests and build; 39 Python compiler tests plus
  59 subtests and Ruff; all four production image builds; ShellCheck; actionlint; 18 publisher
  supply-chain scenarios; and 151/151 rendered Kubernetes resources through semantic policy and
  kubeconform schema checks.
- Runtime smoke tests passed as non-root with read-only filesystems, no capabilities, and
  `no-new-privileges`. The app reported the expected build SHA, passed Supabase readiness, rendered
  the live BTC/USDT chart in Playwright with no console or page errors, and produced SSE headers/body
  compatible with nginx streaming. Shared-Redis admin login also passed, and Kubernetes mode showed
  read-only credential settings with no password-mutation form.
- Independent-review remediation replaced replica-local backtester/scanner-export admission with
  atomic Redis-backed limits and expiring leases, restricted scanner client identity to ingress-nginx's
  validated `X-Real-IP`, kept app pod readiness local, and added dependency-free HTTP liveness to both
  Node services. The full app/service suites, production build/type checks, a real Redis concurrency
  integration run, and both 38-object Kubernetes renders passed; kubeconform validated all 151 rendered
  resources. The repeat Playwright/devtools smoke rendered the BTC/USDT chart and live-feed state with
  no console warnings/errors or broken images, `/api/health` returned 200 with `no-store`, and every
  observed application request returned 200.
- Final-review remediation now uses the same deployment-selected, single validated client-IP header
  for admin login, backtester admission, and scanner export: Kubernetes pins ingress-nginx's
  `X-Real-IP`, while the supported loopback Cloudflare/Caddy VM retains `CF-Connecting-IP`. Scanner
  query and CSV/PDF work combines caller cancellation with a nine-minute server deadline and cleans
  up its listener/timer before releasing the ten-minute distributed lease. Redis admission and
  admin-login connection/handshake and command operations have a one-second deadline that invalidates
  a stalled client and follows the existing fail-closed/backoff path. The focused suites, complete
  app suite, TypeScript,
  production build, targeted production-code lint, VM deployment contract tests, and a real Redis 7
  integration run pass. The Kubernetes harness again validated 75 source objects, two 38-object
  release renders, and 151/151 schemas. The final Playwright/devtools pass rendered the chart,
  scanner, and admin-login surfaces with no console warnings/errors or broken images; local health
  and every observed application request returned 200. Temporary tabs, servers, Redis, and validation
  artifacts were removed.
- The failed VM release was diagnosed read-only: PostgreSQL remained healthy, while market-data's
  `1000:1000` process could not traverse the compiler volume or open its `10001:10001` group-only
  socket. Compose now grants only market-data supplemental GID `10001`, matching the Kubernetes
  pod security contract without weakening the directory's `0770` or socket's `0660` modes.
- The new CI regression runs the production images through an isolated, high-entropy Compose project,
  requires an ungrouped UID/GID 1000 client to fail specifically with `EACCES`, inspects the real
  Compose `GroupAdd` and read-only named-volume mount, and performs a successful compiler health
  request from the hardened market-data service. Cleanup is restricted to resources labeled for that
  exact invocation.
- Verification passed: 236 market-data tests with one expected skip and the TypeScript build; all VM
  deployment/setup/Caddy contract suites; Compose rendering; Bash syntax; ShellCheck; actionlint; the
  production-image socket regression; and diff checks. The exact Playwright chart smoke asserted no
  page errors, console errors, or failed same-origin responses. A separate CDP/devtools pass rendered
  a nonblank 1179x528 BTC/USDT canvas with no console or page errors. Temporary browser output,
  servers, containers, networks, volumes, and task-created CI/lint images were removed.
  Independent re-review found no remaining correctness, security, or CI findings.
- Removed the test containers, isolated database/network, browser screenshots, validation images,
  Python bytecode, temporary dependencies, and task-created Docker build cache.

---

# Enterprise email authentication and password recovery

## Goal

Extend the existing Supabase account boundary with production-grade email/password signup and
login, forgot-password delivery, a secure password generator, and a dedicated password-reset
route. Preserve Google/GitHub OAuth, the current session lifecycle, and every existing account
gate while making the experience feel native to ProCharting's professional market terminal.

## Investigation and architecture decisions

- The app already has one shared, memoized Supabase browser client and one auth-state lifecycle.
  Email credentials, confirmation, recovery links, password hashing, sessions, and identity records
  must remain owned by Supabase Auth; no custom password table or server-side credential endpoint
  will be introduced.
- `AuthDialog` is the only shared guest entry surface used by the chart, scanner, and backtester.
  It will own login, signup, and forgot-password interaction states without widening the public
  `AuthMode` contract used throughout the chart shell.
- Recovery links need a real same-origin destination. `/auth/reset-password` will wait for the
  Supabase recovery session, enforce the same new-password policy, update the credential through
  `supabase.auth.updateUser`, then end the recovery session and guide the user back to sign in.
- Signup and reset enforce at least 15 Unicode code points and at most 72 UTF-8 bytes, with
  common-term, personal-context, repetition, sequence, and character-variety checks. Login stays
  permissive for existing accounts. The generator uses Web Crypto with rejection sampling and a
  secure shuffle; `Math.random` is not acceptable for credentials.
- Forgot-password completion copy stays account-enumeration-safe. It says a link was sent *if* an
  account exists and never confirms whether the submitted address is registered.
- The existing Playwright harness points Supabase at the local test origin, so auth requests can be
  intercepted and contract-tested without contacting a real account or external project.

## Design direction

- **Subject / audience / job:** a secure identity gateway for active traders; let a guest enter or
  recover the market workspace with minimal doubt and no loss of chart context.
- **Palette:** Ledger ink `#150f23`, Vault violet `#1f1633`, Control violet `#362d59`, Signal lime
  `#c2ef4e`, Risk pink `#fa7faa`, and Focus blue `#9dc1f5`, all through the existing theme tokens.
- **Type:** Rubik for interface hierarchy and actions; Geist Mono/Monaco only for compact security
  state labels and password-policy telemetry. No new font payload.
- **Layout:** the established modal shell remains the anchor, with provider access first, a precise
  email form second, and a bounded security-control panel revealed only when a password is being
  created.

  ```text
  +--------------------------------------------------+
  | SECURE ACCOUNT ACCESS                    [close] |
  | Create your trading workspace                    |
  +--------------------------------------------------+
  | [ Google ]                 [ GitHub ]             |
  | -------------------- OR EMAIL ------------------ |
  | Name                                             |
  | Email                                            |
  | Password                              [show]      |
  | + SECURITY STANDARD ----- [generate] [copy] +   |
  | | live readiness rail + actionable checks    |   |
  | +---------------------------------------------+   |
  +--------------------------------------------------+
  | Log in instead                         Sign up   |
  +--------------------------------------------------+
  ```

- **Signature:** a live security-standard rail whose state, checklist, generator, and submission
  gate all derive from the same policy report. It borrows the language of a trading risk control,
  making the auth surface specific to ProCharting rather than decorative.
- **Self-critique:** an oversized marketing hero, glass gradients, or a second palette would feel
  generic and would compete with the chart. The revised direction spends its visual emphasis on
  the truthful security rail and keeps the rest compact, restrained, and consistent with the
  existing Sentry-inspired terminal grammar.

## Checklist

- [x] Extract and unit-test the password policy, safe auth-error copy, and Web Crypto generator.
- [x] Upgrade `AuthDialog` with accessible email login/signup, show/hide and copy controls,
      generator guidance, mode switching, and account-safe forgot-password delivery.
- [x] Add the dedicated `/auth/reset-password` recovery experience with session validation,
      confirmation, shared password policy, password update, and safe completion/error states.
- [x] Add responsive enterprise auth styling, visible focus/status states, reduced-motion behavior,
      and small-viewport containment without changing unrelated chart CSS.
- [x] Extend Playwright coverage for request payloads, weak/strong passwords, generator behavior,
      email sign-in/signup, forgot password, reset completion, keyboard access, and mobile layout.
- [x] Document the recovery redirect/operator contract and update `ARCHITECTURE.md` with the new
      auth states and security boundaries.
- [x] Run focused unit tests, typecheck, lint, production build, and the proportional app suite.
- [x] Validate desktop and mobile flows with Playwright plus a separate devtools/CDP inspection;
      remove every task-created screenshot, trace, and temporary server artifact.
- [x] Review only the task diff, complete this review section, commit, push, and confirm a clean
      auth-owned diff.

## Review

- Added email/password login and signup to the existing shared account dialog without replacing
  Google/GitHub OAuth or creating a second session lifecycle. Signup uses one shared password
  report for field guidance, submission enforcement, and the Web Crypto generator; existing-account
  login deliberately remains compatible with legacy passwords.
- Added enumeration-safe forgot-password delivery and an isolated `/auth/reset-password` client.
  Recovery credentials are captured before hydration, removed from the URL and history, validated
  with a non-persistent client, and followed by global refresh-session revocation after the password
  changes. Analytics never runs on auth routes or while callback material is present.
- Enforced the same new-password and canonical recovery-destination contracts at the same-origin
  Supabase proxy, bounded public auth bodies and request durations, and documented the required
  production origin. The self-hosted GoTrue policy is pinned, email confirmation and HIBP checks are
  enabled, phone auth is disabled, and CAPTCHA remains an explicit pre-public-launch credential/UI
  integration gate.
- Added production-responsive auth styling with modal isolation, focus containment/restoration,
  reduced motion, visible state feedback, fixed modal chrome, and 320px containment. A dedicated
  desktop/mobile CDP pass found no current console/page errors, 4xx/5xx requests, horizontal
  overflow, or recovery credentials in the URL.
- Final verification passed the password and middleware/public-config tests, TypeScript, ESLint,
  the production Next build, the proportional app suite, infrastructure validation, and 15/15
  focused Playwright auth cases. The broader signed-out chart run retained its passing auth case;
  its unrelated indicator, price-scale, drawing-tool, and legacy-selector failures were not changed
  in this task.

---

# Yahoo intraday live-quote candle pollution

## Goal

Stop Yahoo's terminal intraday live-quote observation from being persisted as a new candle on every
poll, remove the already-stored artifacts, and verify that charts, indicators, alerts, scans,
backtests, exports, and MCP consumers all see the same canonical series. The reported regression is
`SKHY` on Nasdaq at `30m`, where repeated zero-volume rows flatten price, RSI, and MACD after the
last real bar.

## Investigation and architecture decisions

- A captured Yahoo `SKHY` `30m` response contains valid bucket-start candles followed by one extra
  row at `meta.regularMarketTime`. The extra timestamp is the live trade clock, not a 30-minute
  bucket start; a later poll therefore creates a different database primary key.
- The service already solved the equivalent weekly/monthly failure with calendar
  canonicalization. Intraday data needs a narrower rule: only the chronologically last Yahoo row
  whose time exactly matches `regularMarketTime`, whose OHLC values are equal, and whose volume is
  exactly zero is omitted before persistence. Daily, weekly, and monthly behavior stays unchanged.
- A captured closed Tokyo-market response proves that the synthetic row can land on a valid candle
  phase, so phase mismatch is not required at the provider boundary. For legacy rows without Yahoo
  metadata, every observed interval phase is inferred from non-flat Yahoo/legacy bucket starts
  rather than server-local time or a US-only epoch assumption. This preserves split sessions,
  non-US sessions, DST, half days, and Yahoo's 09:30 hourly anchor.
- Old rows no longer carry the Yahoo response metadata. Every persisted-candle SQL selector now
  removes only the conservative legacy signature before pagination: Yahoo/legacy flat,
  zero-volume rows outside every phase established by non-flat Yahoo/legacy provider rows. A
  known-phase row remains visible even beside a proven artifact because it cannot be distinguished
  from a legitimate no-trade candle without the original metadata. The source-qualified predicate
  leaves external and Alpaca SIP rows untouched and has no over-read cap, so arbitrary pollution
  cannot displace real history. An auditable SQL migration applies the same rule to the shared lake.
- Filtering belongs in the market-data boundary before caching, persistence, chart indicators,
  alerts, or export logic. No renderer or indicator-specific workaround will be added.
- Existing unrelated email-authentication edits in the shared worktree must remain untouched; this
  task will stage and commit only its own paths.

## Checklist

- [x] Add pure Yahoo intraday live-row detection/canonicalization with captured SKHY regression
      coverage across repeated polls, on-phase rows, malformed metadata, and higher intervals.
- [x] Apply the guard in the Yahoo provider adapter before aggregation and persistence without
      changing daily, weekly, monthly, Alpaca, or crypto behavior.
- [x] Add a provider-qualified SQL legacy guard before every persisted-candle page limit so any
      number of already-stored artifacts cannot displace real history in charts, scans, or tests.
- [x] Add an auditable, replay-safe migration that removes positively identified stored Yahoo
      intraday artifacts for every affected symbol/timeframe and documents deployment ordering.
- [x] Extend market-data tests for legacy rows, legitimate flat/zero-volume bars, global interval
      phases, empty/short series, and unchanged weekly/monthly canonicalization.
- [x] Update `ARCHITECTURE.md` with the intraday provider invariant, read guard, remediation path,
      and downstream-consumer impact.
- [x] Run focused market-data tests, the proportional service suite, typecheck, lint, and production
      build; inspect only task-owned diffs.
- [x] Reproduce `SKHY` `30m` in the browser, verify price/RSI/MACD no longer flatline, sample other
      stock intervals/symbols, and inspect console, network, and devtools output.
- [x] Remove task-created browser screenshots, recordings, traces, and temporary server artifacts.
- [x] Complete the review below, commit only task-owned files, push the branch, and report any
      pre-existing worktree changes that prevent the repository itself from being globally clean.

## Review

- Fixed the root cause at Yahoo's provider boundary: the parser now drops only a terminal intraday
  row whose timestamp exactly matches `meta.regularMarketTime` and whose OHLC is flat with zero
  volume. The guard covers Yahoo's `1m`, `5m`, `15m`, `30m`, and `1h` source intervals before
  aggregation or persistence; daily and calendar-period behavior is unchanged.
- Added one provider-qualified legacy predicate to all seven persisted candle selectors. It runs
  before pagination, preserves `external` and `alpaca_sip` rows, and removes off-phase Yahoo/legacy
  flat-zero rows only when their phase matches no non-flat provider row. Ambiguous known-phase flat
  rows deliberately survive, even beside a proven artifact, and split-session hourly phases remain
  valid. The prior bounded intraday over-read was removed because SQL now handles arbitrary artifact
  depth.
- Added migration `025_market_candles_intraday_live_quote_cleanup.post-market-data.sql`. It copies
  each positively identified row and its `off_phase` reason to an RLS-protected audit table
  atomically with deletion.
  The delete rechecks the exact classified row version so a concurrent provider correction cannot be
  removed. The migration marks pre-final audit rows for a replay-safe multi-phase recheck, restores a
  legitimate alternate-phase row only when current non-flat candles prove that phase, and
  conflict-safely restores historical `poll_cluster` rows because those rows are ambiguous. A
  disposable PostgreSQL integration fixture covers legacy scalar-phase recovery, unproven-row
  quarantine, exact replay, split sessions, and provider-correction conflicts. The larger real
  PostgreSQL run removed 25,002 artifacts, preserved 105 valid/provider-protected rows, and removed
  zero rows on replay; a deliberately blocked concurrent Alpaca correction also survived without a
  false audit entry.
- Added regression coverage for the captured SKHY response, 50 successive quote clocks, non-US
  sessions, malformed/missing metadata, every affected interval, all seven SQL selectors, external
  provider preservation, an adjacent legitimate known-phase flat candle, split-session hourly phase
  sets, and more than 25,000 stored artifacts. The full market-data suite passes 243 of 244 tests,
  with zero failures and one platform skip; its TypeScript build and targeted Prettier check also
  pass.
- Repository typecheck, workspace production build, and the standalone Next.js production build
  pass. The root lint command was run and remains blocked by 108 existing `scanner-core`
  configuration/source errors plus one constant-condition error in the unrelated concurrently
  edited auth middleware; no lint finding points at this task's files.
- Browser/devtools verification rendered SKHY `30m` with live candles and non-flat price, RSI, and
  MACD. Its 440-candle browser response and persisted database series both contained zero off-phase
  flat-zero rows; all chart/SSE requests returned 200 and the console had no page errors. Page-load
  profiling reported 63.2 ms TTFB, 532 ms LCP, 160 ms FCP, and 0.08 CLS. Sampled Yahoo data for AAPL
  `1m`, NVDA `5m`, SPY `15m`, `^GSPC` `30m`, SHOP.TO `30m`, and 7203.T `1h` contained zero matching
  artifacts, and a separate live-provider audit covered 35 symbol/interval combinations.
- Closed the browser and local services, removed the disposable PostgreSQL container and screenshot,
  confirmed ports 3100/8091/55440 are closed, and left `.env` unchanged.

## Production deployment recovery and scalable cleanup

The first production rollout of merge commit `fa91ff9bb3edd1c405856f1ee8b34dc8f23d2965`
was canceled by the self-hosted deploy job's exact 30-minute timeout while migration 025's final
cleanup CTE was still running. The canceled client left PostgreSQL backend PID 78458 alive in the
open transaction. Production inspection found no committed audit table, terminated only that
orphaned backend, and confirmed that rollback removed its candle-table locks. The currently healthy
containers still run the previous `b740d3ad...` release.

The production lake has about 35 million rows (5.7 GB), but only 465 Yahoo/legacy intraday flat-zero
candidates across a small number of series. `SKHY` `30m` has 266 proven off-phase rows. PostgreSQL's
plan explains the timeout: the candidate cardinality is estimated as one row, so the migration uses
a nested loop against a global phase aggregate instead of narrowing phase discovery to candidate
series. A bounded candidate count scans the heap in roughly 2.6 seconds; the data volume itself does
not require a permanent index or an unbounded maintenance window.

### Recovery checklist

- [x] Prove the GitHub cancellation source and duration; confirm no later deployment succeeded.
- [x] Inspect production containers, table size, indexes, query plan, migration backend, and locks
      without changing the VM env files.
- [x] Terminate the exact orphaned migration backend and verify transaction rollback, absent audit
      schema, and zero remaining candle-table locks.
- [x] Attempt a migration-disabled hot release of `fa91ff9...`; both registry pulls were denied
      before container replacement because the available local token lacks private-package scope,
      so the healthy old release remained untouched and the normal merge-SHA rollout is retained.
- [x] Rewrite migration 025 candidate-first: materialize only flat-zero candidate series, derive
      phases through the existing per-series primary-key ranges, and retain exact-row audit/delete
      semantics and legacy replay reconciliation.
- [x] Make phase proof provider-conservative, keep historical `poll_cluster` recoveries out of the
      fresh-delete path, and lock both behaviors plus all-flat-series preservation into the SQL
      fixture.
- [x] Refuse a market-data image that cannot prove the Yahoo intraday canonicalization capability
      before Compose replaces the active lake, including the manual rollback path.
- [x] Add an explicit post-market-data migration phase so data cleanup runs only after the
      canonicalizing provider is healthy, while ordinary non-deferred migrations remain before
      service rollout.
- [x] Extend SQL/deploy regressions for candidate scoping, phase ordering, timeout-safe replay, and
      pre-schema -> market-data -> post-data-migration ordering.
- [x] Validate the optimized production-shaped plan and PostgreSQL fixture, then run focused service,
      deploy-script, typecheck, lint, and production-build checks.
- [x] Commit and push the recovery change, open a new PR, manually wait for every CI check because
      `main` is not protected, then merge so the automatic workflow deploys the merge SHA.
- [x] Verify the automatic Deploy VM run succeeds, every live container/release-state entry uses the
      merge SHA, the audit and residual counts reconcile for every affected interval/provider, and
      no migration backend or candle-table lock remains.
- [x] Verify production `SKHY` `30m` plus a cross-symbol/timeframe sample with Playwright and DevTools.
- [x] Remove task-created browser/SSH test artifacts, complete the recovery review, and confirm the
      branch and remote are clean and synchronized.

### Recovery review

- The canceled job left its PostgreSQL backend running for more than 39 minutes. PID 78458 matched
  the exact migration query and transaction, was terminated explicitly, and rolled back without an
  audit table or remaining candle-table lock.
- Production has roughly 35 million candle rows (5.7 GB), 465 intraday flat-zero candidates, and
  458 proven off-phase artifacts. The final candidate-first query returns those 458 rows in 2.66
  seconds and performs phase discovery through 11 primary-key range scans instead of a global
  phase aggregate/nested loop. Rechecking with non-flat phase evidence from every provider retained
  the same 458 artifacts, including 266 for `SKHY` `30m`; all 11 candidate series have real phase
  evidence, so production has no unresolved all-flat-only series.
- Migration 025 is now a named post-market-data repair. Ordinary non-deferred migrations still
  precede service rollout; the cleanup follows a healthy canonical writer and precedes scanner/app
  rollout. The query has bounded lock, statement, and orphaned-idle-transaction timeouts.
  Manual/Kubernetes guidance carries the same two-phase contract and forbids pre migrations from
  depending on post repair side effects.
- The executable deploy regression covers phase routing, disabled modes, ordering, and failure
  propagation, including refusal of an incompatible rollback image before service replacement. A
  new CI-invoked PostgreSQL fixture applies and replays the real migration in a disposable
  PostgreSQL 15 container, covering cross-provider phase evidence, historical recovery protection,
  and all-flat-series preservation. The runtime-image capability probe also passed against a local
  production build and is repeated against CI's built image; its disposable local image and
  PostgreSQL container were removed.
- Recovery PR #289 passed all eight checks and merged as
  `2be8878e6d3a8cabe2e2587d5a78a27b99c7c115`. Automatic Deploy VM run `33117214772`
  completed the blue/green rollout and migration 025 committed 458 audit rows in about 12 seconds.
  The active app, scanner, market-data, and Python runner are healthy on the merge SHA.
- Production reconciliation found 458 fresh off-phase artifacts, including 266 `SKHY` `30m` rows,
  with zero residual proven artifacts, exact live matches, migration backends,
  idle-in-transaction backends, ungranted candle locks, or candidate series without phase evidence.

### Production empty-history pagination follow-up

The post-deploy browser pass proved the primary `SKHY` `30m` page and SSE stream return 200, then
found that paging one window before the symbol's first trade returns 502. The market-data log shows
Yahoo's valid pre-listing response contains `meta`, `indicators.quote: [{}]`, no `timestamp`, and no
chart error. The parser already treats `timestamp: null` and `timestamp: []` as exhausted history,
but incorrectly classifies this equivalent omitted-timestamp form as a malformed upstream payload.
This is generic to any newly listed or retention-bounded Yahoo series, not specific to `SKHY`.

#### Follow-up checklist

- [x] Reproduce the production 502 through the browser, the public route, and market-data logs;
      capture only the Yahoo response shape needed to distinguish valid empty history.
- [x] Treat an omitted timestamp plus Yahoo's explicit empty quote object as exhausted history,
      while continuing to reject missing timestamps paired with price arrays, missing quote data,
      missing metadata, or a chart error.
- [x] Add focused parser and lake pagination regressions for valid meta-only exhaustion and malformed
      lookalikes.
- [x] Update `ARCHITECTURE.md` with the Yahoo empty-history contract and downstream 200-empty behavior.
- [x] Run the focused market-data suite, TypeScript/build checks, production image capability probe,
      and task-only diff review; obtain an independent regression review.
- [x] Commit and push the follow-up, pass every PR check, merge, and wait for the automatic VM deploy.
- [x] Re-run production `SKHY` `30m` with price, RSI, and MACD, verify the exhausted page returns an
      empty 200, sample other symbols and intraday intervals, and inspect console/network/devtools.
- [x] Remove the temporary browser and SSH helper artifacts, complete this review, and confirm the
      branch and remote are clean and synchronized.

#### Follow-up review

- Production/browser evidence traced the 502 to Yahoo's canonical pre-listing response rather than
  the database cleanup or chart renderer. The parser now accepts that omitted-timestamp form only
  when the result also has object metadata, an exactly empty quote object, and `chart.error === null`.
  Existing `timestamp: null`/`[]` exhaustion likewise requires a canonical empty quote and no chart
  error. Missing metadata/quote data, contradictory price arrays, and transient chart errors still
  fail, so gap-fill cannot cache malformed responses as successful coverage.
- Added parser regressions for the captured `SKHY` shape and its malformed lookalikes, plus a lake
  orchestration regression proving an exhausted pre-listing page returns an empty successful result
  and records its fetch window instead of throwing. An independent re-review reproduced the former
  false positives, then confirmed the tightened predicate and coverage are clean.
- Focused parser and gap-fill tests pass. The complete market-data run passes 244 of 245 tests with
  one expected platform skip; TypeScript build, targeted Prettier, diff checks, the production image
  build, the exact deploy capability validator, and a compiled-image valid/malformed response probe
  pass. The mandated Vercel React review confirmed the fix stays at the server data boundary and
  needs no client fetch or render change.
- Follow-up PR #290 passed all eight checks and merged as
  `b336865ef6de7e9e6c9f68a18187e77ececce63a`. Automatic Deploy VM run `33120306172`
  completed successfully; the active app, scanner, market-data service, and Python runner are healthy
  on that SHA. The public health response carries the same SHA, and production has zero migration
  backends, idle-in-transaction backends, ungranted candle locks, or migration-owned locks.
- Playwright and agent-browser/DevTools production checks passed. The `SKHY` `30m` page and SSE stream
  return 200, its 521 candles contain 505 distinct closes across 124.96-193.90, and the formerly
  failing pre-listing page now returns `200 []`. The rendered RSI values are 58.11/56.14 and MACD
  values are 0.40/0.39/0.02, with visibly non-flat price and oscillator panes. `SKHY` 1m/5m/15m/1h
  and `AAPL` 30m also returned varied series; the separate signed-out pass had no page or console
  errors, same-origin HTTP errors, or non-aborted same-origin request failures.

## Pending email confirmation account lock

### Goal and architecture

- Email/password registration that is waiting for Supabase email confirmation must leave the auth
  dialog and land on a dedicated `/auth/confirm-email` page. A versioned, minimal browser marker
  stores only the normalized email address so the checkpoint survives reload, sign-out, browser
  back, and a later visit; passwords and tokens are never copied into it.
- The shared root auth guard must reconcile that marker with the authoritative Supabase user on
  every load and auth-state change. Only a confirmed user whose normalized email matches the
  pending address clears the marker and returns to the market desk; an email-provider user without
  `email_confirmed_at`, or a password-login response with `email_not_confirmed`, restores the
  checkpoint. Browser `storage` events synchronize marker changes across open tabs. Admin, docs,
  and isolated password recovery keep their existing independent access paths.
- The marker is a durable UX/navigation lock, not an authorization claim. Supabase Auth, RLS, and
  API token validation remain the security boundary; no client marker grants account access.
- The confirmation page lets the user resend the confirmation message, open a prefilled login after
  confirming, and sign out. Sign-out deliberately preserves the pending marker, so returning to an
  app route still lands at the checkpoint until a confirmed session is observed.

### Design plan

- **Subject / audience / job:** ProCharting's market-research user has just opened an account; the
  page has one job—make “confirm the inbox message before the workspace opens” obvious and
  actionable.
- **Palette:** consume the existing terminal tokens only: `--surface-0` (night canvas),
  `--surface-1` (checkpoint panels), `--surface-2` (quiet wells), `--accent` (committed action),
  `--positive` (delivered/confirmed state), and `--text-muted` (supporting copy).
- **Type:** Rubik remains the restrained display/body face; Geist Mono carries delivery status,
  account email, and checkpoint labels. No new font or bundle is introduced.
- **Layout:** desktop keeps the existing auth split shell, with the visual/status brief beside one
  focused action card; mobile removes the supporting brief and keeps the card inside the viewport.

  ```text
  ┌──────── delivery brief ────────┐  ┌──────── action card ───────────┐
  │ ProCharting                    │  │ Check your inbox               │
  │ chart line ───────╲ envelope   │  │ user@example.com               │
  │ sent · required · unlocks      │  │ [Resend email] [Log in]        │
  └────────────────────────────────┘  └────────────────────────────────┘
  ```

- **Signature:** one restrained SVG “market route” rises across a chart grid and folds into an
  envelope. A single delivery pulse animates on load and stops under reduced-motion preferences.
- **Self-critique:** the first concept risked becoming a generic centered verification card. The
  split terminal brief, mono checkpoint labels, and chart-to-envelope route tie it specifically to
  ProCharting; all other decoration is removed so the inbox action remains dominant.

### Checklist

- [x] Add validated, versioned pending-confirmation persistence and pure confirmation predicates.
- [x] Add the root email-confirmation guard and preserve the independent admin/docs/recovery routes.
- [x] Route sessionless signup and `email_not_confirmed` login results into the confirmation lock.
- [x] Build the accessible, responsive confirmation page with resend, login, and sign-out behavior.
- [x] Add focused browser regressions for signup routing, refresh/back persistence, later login,
      resend, sign-out persistence, and automatic unlock after a confirmed session.
- [x] Update `ARCHITECTURE.md` with the pending-confirmation state machine and trust boundary.
- [x] Run focused tests, typecheck, lint, and production build; inspect only task-owned diffs.
- [x] Verify desktop and mobile behavior with Playwright plus browser DevTools, then remove all
      screenshots, traces, and temporary server artifacts.
- [x] Complete the review below, commit, push, and leave the branch/worktree clean and synchronized.

### Review

- Added a durable, versioned pending-email marker that contains only the normalized address, plus a
  root reconciliation guard. The marker survives refresh, back navigation, sign-out, later visits,
  and other open tabs; only a confirmed session for the same address unlocks it.
- Added the responsive `/auth/confirm-email` checkpoint with resend, prefilled login, and explicit
  sign-out actions. Signup, confirmation callbacks, and `email_not_confirmed` login responses now
  converge on that route while admin, docs, and password recovery remain exempt.
- Added focused coverage for callback handling, persistence, cross-tab changes, account scoping,
  accessibility focus, mobile layout, and reduced motion. Verification passed 22 Chromium email-auth
  tests, 10 auth middleware/config tests, TypeScript, focused ESLint, the production build and
  Pagefind postbuild, and desktop/320 px Playwright plus DevTools inspection.
- Two independent reviews were completed and their findings were addressed. Repository-wide lint
  still reports 109 unrelated pre-existing findings in `middleware.ts` and `scanner-core`; every
  task-owned TypeScript/TSX file passes focused ESLint.

---

# Indicator pane controls and reload persistence

Requested 2026-08-28: keep collapsed indicator-pane controls usable, prevent the chart navigation
toolbar from covering collapsed rows, and preserve pane/watchlist UI choices across refreshes.

## Investigation and decisions

- The recording collapses RSI and MACD into two 32 px rows at the bottom of the chart. The global
  navigation hover target remains absolutely anchored across the bottom 72 px of the entire pane
  stack, so it covers both collapsed rows, captures their hover area, and draws its toolbar inside
  the RSI strip. The controls themselves are healthy; the overlay is attached to the wrong bottom
  edge after the time-scale owner moves upward.
- Keep the shared navigation controls where they are in the DOM, but offset their trigger, toolbar,
  and price-scale entry by the exact collapsed tail below the resolved time-scale owner. This is a
  small geometry correction and avoids duplicating or portalling the controls into every pane row.
- Saved layouts already own indicator order and pane percentages. Extend each pane snapshot with a
  compact positional stack-state record: price-row position, collapsed oscillator indexes, and the
  maximized row. Indicator instance IDs are regenerated during restore, so persisting raw IDs would
  be incorrect; oscillator indexes round-trip against the already-persisted indicator order.
- The widget bar is workspace chrome rather than chart layout content. Persist only its selected
  page (`watchlist`, `alerts`, `objectTree`, or closed) in a guarded, versioned local-storage key.
  Width, transient menus, and hover state remain session-only.
- Follow the existing post-render pane-resize commit pattern for collapse, maximize, and price-row
  moves so the saved-layout writer sees the committed React state and account sync stays the single
  durable layout boundary.

## Plan and checklist

### 1. Pane geometry and durable state model

- [x] Add pure positional pane-stack snapshot/restore helpers with corrupt/changed-indicator
      sanitization and a tested collapsed-tail offset calculation.
- [x] Offset bottom navigation controls to the actual time-scale owner so collapsed rows receive
      hover and pointer events and the toolbar no longer appears inside them.
- [x] Extend saved pane snapshots and account-sync schema markers with pane order, collapse, and
      maximize state; restore those fields instead of clearing them on reload.

### 2. Widget-bar preference

- [x] Add a minimal versioned workspace-UI storage helper with safe parsing and storage failures.
- [x] Hydrate and persist the widget bar's open page/closed choice without changing guest access
      rules or storing unrelated transient state.

### 3. Regression coverage and documentation

- [x] Add unit coverage for positional round trips, invalid snapshots, regenerated IDs, and
      navigation offsets.
- [x] Add Playwright coverage for collapsing both bottom panes, restoring each via hover, retaining
      pane state after refresh, and retaining the hidden watchlist.
- [x] Update `ARCHITECTURE.md` with the pane-stack persistence contract and versioned widget chrome.

### 4. Verification and delivery

- [x] Run focused tests, TypeScript, focused lint, and the production build.
- [x] Reproduce the recording flow in Playwright and inspect layout, console, and failed requests
      with browser DevTools; remove screenshots, traces, and temporary server artifacts.
- [x] Review only task-owned changes, complete the review below, and commit/push them without
      staging unrelated worktree changes.

## Review

- Moved the shared navigation trigger, toolbar, and price-scale entry above the exact collapsed tail
  below the time-scale owner. RSI and MACD now both receive hover/pointer events when collapsed, and
  their Restore controls remain usable instead of the navigation toolbar rendering over them.
- Added positional pane chrome to the existing saved-layout boundary. Price-row order, collapsed
  rows, and maximize state now survive reloads and account sync despite regenerated indicator ids;
  hidden oscillators remain part of the stable order so they cannot shift the price row on refresh.
- Persisted only the selected widget-bar page/closed state in a guarded browser-local record. The
  signed-out guest reset uses a non-persisting store path, so logout cannot erase a signed-in user's
  saved widget-bar choice.
- Verification passed both focused unit suites, TypeScript, focused ESLint, the optimized production
  build, and all 17 indicator-pane Playwright tests. The recording regression additionally asserts
  clean console/page errors, non-aborted request failures, and same-origin HTTP responses. A rebuilt
  in-app browser pass loaded the chart with the hidden widget bar retained and no console warnings or
  errors. The temporary browser tabs, local servers, traces, screenshots, and test results were
  removed.
- An independent review found the hidden-oscillator order and guest-reset persistence edge cases;
  both were corrected and covered with refresh, signed-out, and account-sync regressions. The final
  re-review found no remaining actionable issues.
- A concurrent candle-loading architecture review remains uncommitted in `ARCHITECTURE.md` and this
  file; its documentation was preserved in the worktree and excluded from this delivery.

## Stabilize the Supabase migration container readiness gate

### Root cause and plan

- Main CI run `33156999814` failed after `deploy-vm.test.sh` passed. The disposable
  `postgres:15-alpine` container returned one successful Unix-socket `pg_isready` result from the
  image entrypoint's temporary initialization server; that server then stopped before the test's
  `psql` process opened the same socket. The missing socket is therefore a first-start race, not a
  migration SQL failure or an auth-page regression.
- Make readiness prove the final PostgreSQL server by probing its TCP listener on `127.0.0.1`.
  PostgreSQL's temporary initialization server deliberately disables TCP, so it cannot satisfy this
  gate. Run the migration fixture through that same TCP path with a test-only `PGPASSWORD`, keeping
  the production migration and deployment scripts unchanged.
- Keep the change confined to the disposable integration-test harness. Validate shell syntax, run
  the migration test repeatedly, rerun the exact CI deployment/setup gate sequence, and record the
  readiness contract in `ARCHITECTURE.md`.

### Checklist

- [x] Correlate the attached log with the exact workflow, job, commit, and failing command.
- [x] Change the disposable Postgres readiness and `psql` connection to the final TCP listener.
- [x] Update `ARCHITECTURE.md` with the temporary-server race and final-listener contract.
- [x] Run shell syntax validation and repeat the Supabase migration integration test.
- [x] Run the complete CI deployment/setup gate sequence and inspect the task-only diff.
- [x] Complete the review below, commit, push, and leave the branch clean and synchronized.

### Review

- The failure was isolated to main CI run `33156999814`, job `98802050967`. All eight pull-request
  checks had passed, the auth pages rendered locally without console errors, and
  `deploy-vm.test.sh` completed before the migration harness failed, ruling out the auth change and
  the expected negative-case deployment messages.
- `supabase-migrations.test.sh` now waits on the final server's TCP listener instead of the
  entrypoint's temporary Unix socket, and executes the SQL fixture through the same TCP transport.
  This removes the initialization shutdown gap without sleeps, retries around migration execution,
  or any production deployment change.
- `bash -n` passed; the migration fixture passed five consecutive runs plus its run inside the exact
  four-script CI deployment/setup sequence. `deploy-vm`, Supabase migrations, VM Caddy setup, and
  Caddy routing all passed. The confirmation page also reloaded successfully in Playwright with no
  browser console warnings or errors, and `git diff --check` passed. An independent final review
  found no shell, Docker, portability, or security issues in the fix.

---

# Candle-loading data-flow architecture review

Requested 2026-08-28: review initial and long-idle candle loading for the fastest safe path while
preserving the canonical stock-data boundary.

## Evidence and decisions

- Production is presently availability-bound rather than render-bound. The document TTFB was about
  0.19 s, the default crypto chart painted in about 1.0 s, `/api/ready` returned 503 with the
  market-data dependency unreachable, and AAPL `/api/stocks` waited about 14.35 s before returning
  502. Browser verification reached the stock error state after about 6.2 s. The configured SSH host
  is not a usable hostname, so the remote container/database could not be inspected from this
  workspace without guessing deployment access.
- Keep the existing concurrency: visible-pane requests start together, ratio legs fetch together,
  stock stream series refresh together, and independent lake head/tail ranges fill together.
- The critical long-idle correctness gap is crypto resume. Six mount-lifetime WebSockets have no
  reconnect path; `onclose` only marks panes offline. If a later bar arrives after a suspended tab,
  handlers append it without fetching the missing range.
- The critical stock latency gap is freshness blocking. Initial `/api/stocks` waits for a lake tail
  correction even when canonical rows are already cached, while the SSE concurrently requests its
  own smaller refreshed tail. Cached history should paint first and the stream should revalidate it.
- `paneMarketRequestKey` invalidates the entire bootstrap effect. One changed pane reloads every
  pane, and identical series in multiple panes do not share their HTTP promise.
- Live crypto handlers clone the full candle array per event and do not enforce the 50,000-bar cap.
  All six venue sockets open even when the workspace has no subscription for most of them.
- Do not add a direct Yahoo/Alpaca browser fallback. A stale snapshot fallback must contain data
  previously returned by the canonical lake so charts, scans, alerts, exports, and backtests do not
  diverge.
- A fast cached paint is not proof of current authority. Track cached coverage and the last
  provider-confirmed closed candle separately, and gate alerts/automation until reconciliation
  advances that watermark. Cache identity also includes session/adjustment/schema generations so a
  split, provider-policy change, or symbol reuse cannot silently validate old rows.

## Review checklist

- [x] Trace pane bootstrap, history pagination, HTTP routes, stream updates, lake gap fill, database
      reads, and render-state ownership.
- [x] Check request waterfalls, duplicate work, reconnect behavior, merge complexity, memory bounds,
      persistence, and failure semantics against Vercel React performance guidance.
- [x] Measure the public shell, crypto bootstrap, stock bootstrap, readiness endpoint, and browser
      success/failure states with curl, Playwright, and browser console inspection.
- [x] Record the current contract, observed incident, and reviewed target in `ARCHITECTURE.md`.
- [ ] Restore and verify production market-data health; capture service/container logs and a database
      `EXPLAIN (ANALYZE, BUFFERS)` for the latest-1,000 query once valid SSH access is configured.
- [x] Implement a full-identity stale-while-revalidate candle coordinator with per-series request
      sharing, generation tokens, active-venue transport lifecycle, backoff/jitter reconnect,
      overlapped pre-live gap reconciliation, and ordered buffering of stream events during repair.
- [x] Add a bounded canonical snapshot cache (memory + IndexedDB in the browser, Redis stale fallback
      on the server) and make the stock HTTP bootstrap cache-first rather than provider-blocking.
- [x] Cap live arrays, batch ordered merges, and add focused regressions for validation, stale cache
      authority, duplicate consumers, late generations, reconnect/ACK/activity failure, ordered
      revisions, alert gating, suffix deletion, rolling-window eviction, and viewport metadata.
- [ ] Export dedicated cache-hit, discarded-generation, gap, revalidation, and reconnect-duration
      telemetry. Authority is observable in state/headers, but no metrics sink is implemented yet.

## Implementation plan and checklist

Approved 2026-08-28: implement the reviewed architecture without changing provider ownership,
chart-layout behavior, or unrelated workspace UI.

### 1. Series primitives and browser snapshot boundary

- [x] Add one tested ordered batch merge plus O(1) tail update path with strict timestamp dedupe,
      maximum-length trimming, gap detection, and insertion/drop metadata for viewport preservation.
- [x] Add a versioned, validated, bounded IndexedDB snapshot cache keyed by the complete chart data
      contract currently available to the browser (`venue`, normalized symbol, interval, regular
      session/split-adjusted schema generation).
- [x] Mark cached panes unconfirmed and exclude them from alert evaluation until an HTTP/SSE or
      reconciled crypto response confirms the current tail.

### 2. Cache-first canonical stock bootstrap

- [x] Add a bounded L1 plus Redis snapshot envelope containing only successful lake output, with
      strict parsing, schema/version timestamps, a seven-day outage fallback, and last-N slicing.
- [x] Serve current stock bootstrap requests immediately from that snapshot while refreshing the
      lake in one shared background request; historical `endTime` pagination remains authoritative
      and uncached.
- [x] Merge successful canonical SSE tail batches into the snapshot without allowing a smaller tail
      to discard stored history or a malformed/degraded response to claim freshness.

### 3. Pane request and crypto transport lifecycle

- [x] Replace whole-workspace bootstrap invalidation with per-pane generations and shared in-flight
      series requests, so changing one pane neither aborts nor reloads unchanged panes.
- [x] Open crypto sockets only for active venues; reconnect with bounded exponential backoff and
      jitter, resubscribe from live refs, and reconcile on open, `online`, and visibility resume.
- [x] Buffer arriving candles during an overlapped REST repair, atomically merge the repair and
      buffer, reject late generations, replace the latest window after gaps beyond the provider cap,
      and report `live` only after confirmation.

### 4. Verification and delivery

- [x] Add focused unit/route coverage for cache validation/fallback, ordered revision merges, array
      bounds, duplicate consumers, stale generations, reconnect gaps, and alert gating.
- [x] Treat a fresh empty post-refresh database read as an authoritative tombstone across
      HTTP/SSE/browser caches, while degraded empty reads preserve the last canonical fallback.
- [x] Require a bounded acknowledgement for subscriptions added to an already-live crypto socket,
      and reject malformed stock SSE batches atomically before any replace operation.
- [x] Preserve a user's time/price viewport when a canonical network response replaces an
      IndexedDB-first paint for the same pane generation.
- [x] Reject a late pane bootstrap after a newer authoritative SSE/repair commit so stock
      replacements and fresh-empty tombstones cannot be resurrected in state or IndexedDB.
- [x] Propagate confirmed empty/deleted ratio-leg results into every expression bootstrap and replace the
      confirmed latest-N ratio suffix instead of unioning it with stale cached rows.
- [x] Preserve manual price scaling and the timestamp anchor when live transport wins the race
      against the initial HTTP bootstrap, and cover the transport-first viewport path.
- [x] Run focused tests, TypeScript, lint, production build, Playwright long-idle/reload coverage,
      and browser DevTools inspection; remove all generated traces/screenshots/temp files.
- [x] Update this review and `ARCHITECTURE.md` with the implemented runtime contract and honest
      deep-history/telemetry limitations.
- [x] Inspect only task-owned diffs, commit, push, and leave unrelated pre-existing worktree changes
      untouched.

## Review

- Implemented the fastest safe path: paint a previously canonical snapshot as display-only,
  reconcile once through the canonical authority, and only then mark the pane live. Browser cache
  reads and HTTP begin together, duplicate panes share requests, and per-pane generations prevent
  unrelated reloads and late overwrites.
- Added bounded browser memory/IndexedDB snapshots and server L1/Redis stock snapshots with full
  policy identity. The stock route returns covered stale rows immediately, refreshes through the
  lake in the background, supports explicit confirmation, keeps pagination uncached, and never
  introduces a direct provider bypass. Optional Redis operations have a hard deadline.
- Replaced six mount-lifetime crypto sockets with an active-venue coordinator that validates
  acknowledgements, watches activity, reconnects with backoff/jitter, repairs gaps before live, and
  buffers events during repair. Normal bursts merge once per animation frame instead of cloning a
  complete candle array for every event.
- Confirmed stock suffixes and SSE replacements can remove quarantined rows without confusing normal
  latest-N window eviction for deletion. Stock and crypto repair commits retain pinned/manual
  viewports, cap every series at 50,000, persist confirmed results, and clear authority on degraded
  or offline paths. Alerts require confirmed data.
- Closed the final authority races found in audit: a fresh empty post-refresh database read now
  tombstones Redis, SSE, pane state, and IndexedDB while a degraded empty keeps the fallback;
  malformed SSE batches fail atomically; and every later crypto subscription has its own bounded
  positive-ACK deadline that unrelated venue activity cannot hide.
- Added a per-series authority generation so a late HTTP bootstrap cannot undo or re-persist a newer
  stock/crypto repair or SSE replacement. Confirmed expression refreshes now replace their proven
  suffix, propagate empty tombstones, and retain the user's transport-first manual viewport.
- Fixed overlapping IndexedDB miss cleanup so a Strict-Mode cold read cannot delete a concurrent
  canonical write. Cache-first network replacement also keeps the user's time anchor, zoom, and
  manual price scale for the unchanged pane generation.
- Final verification passed 37 candle-loading tests, 12 stock-route tests, 8 stock-stream helper
  tests, 5 stock SSE-route tests, TypeScript, scoped runtime/E2E ESLint, the optimized production
  build, all 3 long-idle Playwright scenarios, and a real in-app browser reload to `Feed live` with
  no console warning/error (1.8 seconds on the final reload). Standalone `.mts` unit files remain
  outside the repository ESLint tsconfig, so their direct ESLint invocation reports only that
  pre-existing parser configuration gap; the test runner and TypeScript validation pass.
- The browser still demand-pages deep history and does not persist a sparse coverage-interval map;
  dedicated performance/reconnect metrics are not exported. Production service/log/query-plan
  verification also remains blocked by the invalid configured SSH host. These limitations do not
  permit stale panes to claim authority.

---

# Authenticated main-page exploratory QA (2026-08-28)

## Scope and checklist

- [x] Preserve the clean worktree baseline and inventory the chart workspace, auth flow, existing
      Playwright setup, and accessible control labels before interacting with the UI.
- [x] Open the production application in Playwright and verify the signed-out entry state, initial
      shell, console, and page-load health.
- [x] Log in with the `TEST_EMAIL` / `TEST_PASSWORD` account and verify the authenticated identity
      and session survive a reload without exposing credentials in logs or artifacts.
- [x] Exercise primary chart controls: symbol search, timeframes, chart type, indicators/templates,
      alerts, replay, undo/redo, pane layout, settings, fullscreen, snapshot, trade, and publish.
- [x] Exercise chart interactions and left/right rails: drawing tools and their menus, zoom/pan/reset,
      watchlist, details, news/data/calendar/ideas/notifications/help panels, and keyboard-accessible
      controls where practical.
- [x] Check dialogs and validation safely, avoiding irreversible mutations, deletion, file upload,
      public publishing, real trading, or sign-out until the end of the session.
- [x] Repeat smoke coverage at representative desktop, tablet, and mobile viewports; inspect visual
      overflow, focus/labels, empty/loading/error states, and browser console errors.
- [x] Inventory the existing Playwright coverage, avoid repointing its mock-driven destructive suites
      to production, clean temporary artifacts, and record exact pass/fail evidence below.
- [x] Review only task-owned documentation changes, update this review, and prepare a reproducible
      documentation commit.

## Review

- Completed an authenticated production-only exploratory pass with the configured real test account.
  The session survived reload, live BTCUSDT and AAPL data loaded, and the final chart was restored to
  BTCUSDT, 1D, Candles, Cross cursor, Magnet Off, Feed live, with Watchlist open.
- Core charting, the alert panel, replay, settings, drawings, navigation, panes, Object Tree/Data
  Window, scanner, and Strategy Lab worked within the safe scope. The mutating alert lifecycle was
  not run. The scanner loaded 12,461 production stock results and the default Strategy Lab backtest
  returned Complete.
- The two highest-risk defects are a broker Connect flow that closes without creating a connection
  and five visible right-rail destinations that do nothing. Additional defects affect the tested
  default price-indicator Hide actions, symbol-detail actions, desktop pointer activation, layout
  overflow, and the indicator no-result state. Mobile feature access is a product-requirement gap:
  the current automated contract intentionally expects the compact shell.
- Desktop, tablet, and mobile screenshots were captured and inspected. Privacy-safe evidence and the
  full audit are in `design/qa/2026-08-28-production-main-page/report.md`; redundant captures that
  exposed the test-account label were removed.
- Existing Playwright suites were not run against production because they force a local server, inject
  fake authentication, and deliberately overwrite or delete user state. Their inventory was used to
  identify coverage gaps instead.
- No public publish, real trade, OAuth/broker connection, upload, deletion, password flow, or logout
  was completed. Fullscreen and snapshot-new-tab behavior remain limited by the browser surface.
- Final browser console checks returned no logs, warnings, or errors. No product code or architecture
  changed, so `ARCHITECTURE.md` did not require an update.

---

# Main-chart TradingView context menu (2026-08-28)

Requested 2026-08-28: reproduce the attached TradingView right-click menu for the main price chart
only, without opening it from oscillator/indicator panes, while another task edits unrelated chart
features in the same worktree.

## Investigation and decisions

- `ChartStage` renders the main price canvas and each oscillator canvas as separate DOM nodes. Attach
  `onContextMenu` only through the price canvas `canvasProps`; do not add a bubbling handler to the
  pane stack or indicator canvases.
- Keep the menu as a focused presentation component and reuse `ChartWorkspace` actions/state for
  reset, price copy, alert creation, object tree, templates, removals, and the existing seven-tab
  settings dialog. Unsupported broker execution remains unavailable rather than simulating orders.
- Register the menu with the shared popup dismiss stack so Escape/outside-pointer behavior remains
  ordered with legend and price-scale menus. Clamp the fixed menu/submenu to the viewport and support
  focus/arrow-key navigation.
- Match the recording's row density, grouping, icon language, shortcut column, and chart-template
  flyout using the installed icon library and existing theme tokens.
- Keep repository history isolated: preserve every pre-existing dirty file, stage only task-owned
  files/hunks, and verify the staged diff before committing and pushing.

## Plan and checklist

### 1. Add the chart-only interaction surface

- [x] Add a dedicated TradingView-style chart context-menu component with accessible roles, keyboard
      navigation, viewport-safe placement, separators, disabled trading rows, and template flyout.
- [x] Open the menu from right-clicks on the main price canvas only and carry the clicked pane, price,
      and time context into its labels/actions.
- [x] Wire Reset view, Copy price, Add alert, Object tree, template actions, scoped drawing/indicator
      removal, and Settings to existing workspace behavior without duplicating domain state.

### 2. Protect behavior with focused coverage and documentation

- [x] Add Playwright coverage proving price-canvas right-click opens the menu, indicator-canvas
      right-click does not, actions target the clicked pane, and Escape/outside-pointer dismissal works.
- [x] Update `ARCHITECTURE.md` with the price-canvas-only event boundary, controlled action routing,
      popup dismissal, and template-submenu ownership.

### 3. Verify, review, and deliver

- [x] Run scoped Playwright, TypeScript, lint, and production-build checks in proportion to the change.
- [x] Compare the recorded source state and the browser-rendered implementation at the same desktop
      interaction state; inspect focus, clipping, console, and network behavior with browser DevTools.
- [x] Record the design-QA evidence, remove temporary recordings/screenshots/traces, review only the
      task diff, complete this review, commit, push, and leave unrelated work untouched.

## Review

- Added a dedicated, theme-aware `ChartContextMenu` with the recording's seven groups, dynamic clicked
  price/order labels, compact Chart template flyout, viewport clamping, pointer/keyboard focus modes,
  and ordered Escape/outside dismissal through the shared popup layer.
- Attached the custom `contextmenu` event only to the main price canvas. Oscillator canvases have no
  handler, and all non-left mouse-downs plus macOS Control-click return before chart panning or
  drawing mutation begins. Empty/loading panes also refuse to expose stale price actions.
- Reused existing workspace ownership for reset, alert, table/object-tree, template, Settings, and
  pane-scoped removals. The displayed clicked price seeds the alert editor, while broker rows open the
  safe broker surface and never simulate an execution.
- Kept remove-all pane-local in split layouts: legacy shared indicators remain active on sibling
  charts through explicit pane exclusions, and the entire batch is one undoable history command.
- Added synchronized submenu ARIA state and Tab/Shift+Tab dismissal that leaves normal browser focus
  movement unblocked.
- Added focused Chromium coverage for the exact menu order/flyout, existing action routing,
  dismissal, the main-price-versus-RSI boundary, shared-indicator scoping/atomic undo, empty panes,
  and macOS Control-click; all 6 tests passed.
- Final isolated gates passed: TypeScript, the complete app lint script with no warnings/errors, and the
  optimized production build. In-app browser QA at `1922 × 1006` matched the recording's `292 × 536`
  menu and `96 × 44` flyout, verified keyboard focus and Settings routing, and reported no console
  warnings/errors. The final browser recheck again measured the menu at exactly `292 × 536`. The
  evidence and P2 fix history are recorded in root `design-qa.md` with `final result: passed`.
- Repository delivery is limited to this feature's new files and task-owned hunks in shared files;
  concurrent production-main-page work remains unmodified and unstaged.

---

# Live chart browser-tab title (2026-08-28)

Requested 2026-08-28: make the chart page title mirror TradingView by showing the active ticker,
current price, direction arrow, and daily percentage move.

## Investigation and decisions

- `ChartWorkspace` already owns the active pane, streamed candle close, and venue-normalized quote.
  Reuse `resolveWatchlistQuote()` so the title price stays identical to the plotted price and the
  percentage remains anchored to the quote provider's daily/24-hour baseline.
- The existing selected-symbol quote poll stops whenever the watchlist widget closes. The title is
  page-level UI, so keep that one active-symbol poll alive for every real instrument and route it
  through the existing Yahoo/crypto quote endpoints; synthetic expressions retain the ticker-only
  fallback because they have no single-instrument daily quote.
- Keep formatting in a small pure helper so ticker prefix removal, price precision, arrows, signs,
  zero movement, and incomplete data are directly testable. The React effect will depend on one
  derived primitive title string and restore the route metadata title when the workspace unmounts.
- No saved-layout schema, renderer package, auth boundary, server cache contract, or `.env` value
  needs to change.

## Plan and checklist

### 1. Implement the title data path

- [x] Add a pure TradingView-style chart-title formatter using the existing symbol and price-format
      rules.
- [x] Derive the active title from the active pane, streamed last price, and resolved daily
      quote without introducing duplicate React state.
- [x] Keep the active real instrument's normalized quote poll running while the chart is mounted,
      including when the watchlist widget is closed.

### 2. Add regression coverage and architecture notes

- [x] Add focused formatter tests for rising, falling, flat, prefixed, high-precision, and
      quote-unavailable states.
- [x] Add Playwright coverage proving the real document title updates from quote data, follows a
      symbol change, and remains live with the watchlist closed.
- [x] Update `ARCHITECTURE.md` with the browser-title ownership and active-symbol quote contract.

### 3. Verify, review, and deliver

- [x] Run the focused tests, TypeScript, lint, production build, and `git diff --check`.
- [x] Verify the title transition and symbol switch in a real browser with Playwright plus DevTools;
      inspect console/network health and remove temporary screenshots, traces, and test artifacts.
- [x] Review only the task diff, complete the review below, commit, push, and leave a clean worktree.

## Review

- Added a TradingView-style title formatter that strips internal venue prefixes, preserves the
  chart's existing price precision, renders signed up/down/flat daily moves, and falls back cleanly
  while quote data is loading.
- `ChartWorkspace` now derives the title from the resolved active quote, so streamed candle ticks
  keep the tab price aligned with the plot without another state store. The original route title is
  restored on unmount.
- The selected-instrument poll now remains active with the watchlist closed and uses the shared
  Yahoo snapshot or normalized six-venue crypto quote boundary. Synthetic expressions remain on
  the honest ticker/price fallback because no single daily quote exists for a ratio.
- All 3 formatter tests and all 4 deep-link/title Playwright scenarios passed. TypeScript, ESLint,
  the optimized production build, and `git diff --check` passed. A real production-browser session
  showed live BTC and ETH ticker/price/down-arrow/daily-move titles, synchronized the URL and symbol
  control on selection, and produced no DevTools console warnings or errors. Temporary Playwright
  artifacts and the browser tab were removed.

---

# Production main-page QA repairs (2026-08-28)

Requested 2026-08-28: repair the product gaps recorded in
`design/qa/2026-08-28-production-main-page/report.md` across the authenticated chart shell.

## Investigation and decisions

- The repository has no broker-account, order, or execution boundary. The current broker catalog is
  presentation-only, so inventing a client-side “connected” state would be unsafe. Keep the catalog
  explorable, make all three categories real tabs, and state clearly that connections are not yet
  available; the final action must be disabled and must not close the dialog.
- Calendars, Community, Notifications, and Products have no route or data service. They will open a
  named, accessible unavailable page in the existing widget panel instead of leaving the previous
  page visible. Help already has a real destination and will navigate to `/docs`.
- The existing quick-search palette is already the canonical command surface and already dispatches
  most hidden header actions. Use one responsive “More chart actions” entry to expose replay,
  undo/redo, layouts/save, quick search, settings, fullscreen, snapshot, trade, publish, and widget
  destinations. On phones an opened widget page becomes a viewport-contained drawer over the chart;
  the chart remains the full-size default when no page is open.
- The desktop Timeframe/Chart type pointer bug is caused by shrinkable dropdown wrappers colliding
  with the non-shrinking right cluster at compact desktop widths. Switch to the responsive overflow
  cluster before that collision and keep primary dropdowns non-collapsing.
- Indicator visibility will resolve from the latest indicator ref through a functional update, so a
  delayed or batched activation cannot replay a stale array. Add direct pointer and keyboard
  regression coverage for both default indicators.
- The details-area Advanced view can reuse the existing advanced watchlist table. Customize and More
  have no specified behavior or backing state, so they will be visibly disabled and labelled coming
  soon rather than remain focusable no-ops.
- The layout matrix will wrap dense option rows, suppress horizontal overflow, and reserve bottom
  viewport space while retaining internal vertical scrolling. Indicator search will show a status
  message and Clear search action whenever a built-in category has no matches.

## Plan and checklist

### 1. Make incomplete affordances honest and deterministic

- [x] Convert broker category labels into keyboard/pointer-operable tabs and replace fake Connect
      success with an explicit unavailable state.
- [x] Route Calendars, Community, Notifications, and Products to named unavailable widget pages and
      Help to the documentation route.
- [x] Wire the details Advanced view and visibly disable the two unsupported symbol-detail actions.

### 2. Repair chart interactions and responsive access

- [x] Make indicator Hide/Show update from the latest committed indicator list for pointer and
      keyboard activation.
- [x] Add responsive command-palette access to every hidden chart/widget action and re-home an open
      mobile widget page as a contained drawer.
- [x] Prevent compact-desktop command controls from overlapping and contain the layout menu in both
      viewport axes.
- [x] Add the built-in indicator no-results explanation and clear-search recovery action.

### 3. Add regression coverage and documentation

- [x] Extend the workspace-state unit test for the new widget destinations.
- [x] Add focused Playwright coverage for QA-01 through QA-08, including 1120px pointer behavior and
      the 390px command/widget access contract.
- [x] Update `design/DESIGN.md` and `ARCHITECTURE.md` to record the responsive command palette,
      mobile widget drawer, unavailable-destination contract, and broker safety boundary.

### 4. Verify, review, and deliver

- [x] Run scoped unit tests, TypeScript, lint, and a production build.
- [x] Exercise the changed desktop and mobile flows with Playwright plus browser DevTools; confirm
      console/network health and remove generated screenshots/traces afterward.
- [x] Review the task-only diff, complete this review section, commit, push, and leave a clean
      worktree.

## Review

- Closed QA-01 through QA-08 without inventing unsupported backend behavior: broker choices are an
  accessible browse-only catalog, missing widget destinations render explicit unavailable states,
  Help uses the real documentation route, and unfinished Details actions are visibly disabled.
- Restored deterministic indicator visibility, reliable compact-desktop pointer menus, a
  viewport-contained layout panel, and an explanatory indicator-search empty state. Responsive
  **More chart actions** now exposes the hidden desktop commands, and explicitly selected widget
  pages open in a contained phone drawer without covering the chart on initial load. The drawer
  moves focus to its 44px Close control and restores focus to More on Escape or close.
- Added focused state and Playwright regressions. Final verification passed ESLint, TypeScript, the
  workspace-state test, the optimized production build, `git diff --check`, and all 5 focused
  Playwright scenarios at 1120×720 and 390×844. Browser DevTools showed no console warnings or
  errors; pointer menus, indicator toggles, unavailable states, Help navigation, layout scrolling,
  and desktop/mobile viewport bounds were inspected directly. Temporary browser, server, and test
  artifacts were removed.

---

# TradingView-style mobile crosshair gestures (2026-08-29)

Requested 2026-08-29: make chart cursor interaction usable with fingers at phone resolution,
including long-press crosshair movement and suppression of browser text selection/context menus.

## Investigation and decisions

- TradingView at a 390×844 viewport keeps a one-finger drag as chart pan, uses a 333 ms stationary
  long press to enter crosshair/value inspection, and cancels that hold once pre-activation travel
  reaches 5 px. Its chart canvases sit inside an unselectable chart container.
- Once TradingView enters tracking, the crosshair follows relative finger movement, stays pinned on
  release, resumes scrubbing immediately on the next drag, and exits on a stationary blank-chart
  tap. Preserve that complete phone interaction rather than making the cursor visible only while
  the original hold remains down.
- ProCharting already models one-finger pan and two-finger pinch, and already persists a default-on
  **Values tooltip on long press** preference. That preference is currently presentation-only:
  no chart gesture reads it.
- The current touch start enters `chart-pan` immediately. `getCurrentHoverMousePosition` explicitly
  returns `null` during `chart-pan`, so touch moves update hidden hover coordinates while the user
  cannot see or move the crosshair. This is the behavioral root cause.
- Keep the existing touch navigation intact. A hold will convert the transient pan gesture into a
  persistent crosshair tracker only when the finger stays within TradingView's 5 px movement
  tolerance; early movement cancels the hold and continues panning, while a second finger cancels
  it and continues pinching.
- Gesture bookkeeping remains in refs because touch coordinates and timers are transient,
  high-frequency values that should not cause React renders. Existing pane/legend updates remain
  the only render boundary.
- Mark touch activity on the canvas so a synthetic mobile `contextmenu` cannot open the desktop
  chart menu during or immediately after a hold. Apply unselectable/touch-callout styling only to
  the chart cell, leaving normal document controls and editable fields outside that interaction
  region unchanged.
- Final diff review identified two additional browser boundaries: Chromium can emit compatibility
  mouse events after `touchend`, and editable controls can inherit the chart cell's selection rule.
  Ignore only the short post-touch hover tail and explicitly restore selection/callout behavior for
  inputs, textareas, and editable content inside the chart cell. Preserve compatibility mousedown,
  which the existing finger-based drawing flow uses for selection and anchor placement.
- No drawing schema, saved layout, market-data path, auth boundary, or `.env` value needs to change.

## Plan and checklist

### 1. Implement the finger gesture contract

- [x] Add a cancellable long-press timer and movement tolerance to the existing ref-backed touch
      gesture state.
- [x] Convert an eligible stationary one-finger hold into persistent crosshair mode, move
      hover/value coordinates relative to the finger without changing the visible bar range, keep
      the cursor pinned on release, resume scrubbing on the next drag, and exit on a blank tap.
- [x] Preserve immediate one-finger pan, two-finger pinch, touch-end, and touch-cancel behavior while
      cancelling stale hold timers on every competing gesture path.
- [x] Wire the existing **Values tooltip on long press** preference to the gesture gate.

### 2. Suppress browser-native hold behavior

- [x] Prevent touch-originated chart context menus without changing desktop right-click behavior.
- [x] Make the chart interaction cell non-selectable and disable the iOS touch callout so a hold is
      owned by the chart rather than by browser text selection, while restoring normal selection
      and callout behavior for editable descendants.
- [x] Ignore compatibility mouse movement during and immediately after a touch so tap-to-dismiss
      cannot recreate the crosshair through the desktop hover path, without suppressing the
      compatibility mousedown used by finger drawing taps.

### 3. Add regression coverage and architecture notes

- [x] Extend the mobile Playwright spec to prove a quick touch drag still pans, a stationary hold
      enters crosshair inspection, the held crosshair follows the finger without panning, and a
      touch hold does not open the chart context menu or select chart text.
- [x] Use trusted Chromium touch input for the long-press lifecycle and cover post-touch mouse
      suppression plus restored text selection on editable chart controls.
- [x] Cover trusted finger taps with an active trend-line tool so touch drawing anchor placement
      remains intact while compatibility hover is suppressed.
- [x] Cover the saved preference gate so disabling long-press values retains normal pan behavior.
- [x] Update `ARCHITECTURE.md` with the mobile pan/pinch/long-press ownership and selection boundary.

### 4. Verify, review, and deliver

- [x] Run the focused mobile Playwright spec, TypeScript, lint, production build, and
      `git diff --check`.
- [x] Exercise the gesture at phone resolution with Playwright plus browser DevTools; inspect
      crosshair/legend movement, unchanged view range, context-menu suppression, computed styles,
      and console health, then remove temporary screenshots/traces and server artifacts.
- [x] Review only the task diff, complete the review below, commit, push, and leave a clean
      worktree.

## Review

- Implemented TradingView-style phone arbitration: a 333 ms hold within a 5 px Manhattan tolerance
  enters persistent crosshair tracking; an early drag pans; two fingers pinch; release pins; the
  next drag scrubs; and a stationary tap exits.
- The final focused review found and resolved both actionable edge cases: compatibility mouse input
  could recreate a dismissed crosshair, and chart-wide selection suppression could affect drawing
  form controls. A follow-up review also caught an over-broad mousedown guard before delivery; the
  fix now suppresses only compatibility hover and a trusted-touch trend-line test protects finger
  drawing. Trusted touch and computed-style coverage protect all three boundaries.
- Verification passed: TypeScript, scoped ESLint, the complete mobile shell suite together with the
  existing desktop chart-context-menu suite, production `next build`/Pagefind, and
  `git diff --check`. Phone browser/DevTools inspection at 393×852 confirmed crosshair and OHLC
  legend movement with an unchanged logical view range, suppressed touch context menus,
  unselectable chart chrome, selectable editable controls, and no console warnings or errors.
- Build output still reports the repository's existing Next.js `experimental.turbo` deprecation and
  ESLint-plugin configuration warnings; neither is introduced by this task. Temporary browser,
  Playwright, and recovery artifacts were removed, and no environment file was changed.

---

# Signed-out indicator entitlement (2026-08-29)

Requested 2026-08-29: when no user is logged in, keep Volume available but do not expose any
other indicator.

## Investigation and decisions

- The indicator picker and every add path are already account-gated in both pointer and keyboard
  flows. Weakening or duplicating those guards would contradict the existing free-tier boundary.
- The leak is the guest-normalization effect: after auth resolves signed out, it calls the same
  `createDefaultActiveIndicators()` factory used by a new authenticated layout. That factory
  intentionally returns both Volume and a 20-period SMA, so the account-only SMA remains visible
  even though the picker is locked.
- Keep the authenticated default layout unchanged. Add a separate immutable guest factory that
  returns only the existing singleton Volume instance, and use it solely when the session resolves
  signed out or transitions through sign-out. This avoids storage-schema, renderer, or persistence
  changes and preserves signed-in layouts for restoration after login.
- Deny by default during auth bootstrap: initialize the rendered indicator list to guest Volume,
  defer layout hydration until auth resolves, and project saved layouts to the guest entitlement
  without mutating their stored account snapshots. A same-page sign-in must explicitly rehydrate
  the complete account layout.
- Volume must be read-only for guests. Hide its legend controls and protect the live-session
  persistence seam so stale legend/object-tree actions, chart context-menu removal, price-pane
  double-click state, and asynchronous publication cannot overwrite the preserved layout.
- Protect the actual browser boundary: assert that a fresh visitor and a visitor whose local layout
  contains account indicators both settle on read-only Volume only, keep the locked trigger, cannot
  open the picker or remove Volume, preserve storage after pane interactions, and restore the full
  indicator list after a same-page login.

## Plan and checklist

### 1. Correct the guest default

- [x] Trace the picker guard, add-handler guard, auth-resolution effect, and default indicator
      factories to the shared root cause.
- [x] Add a dedicated Volume-only guest indicator factory without changing the authenticated
      `Volume + SMA` default layout.
- [x] Route signed-out normalization through the guest factory and keep account layout persistence
      untouched.
- [x] Start from the guest entitlement before session resolution and restore the account layout
      only after a live signed-in session is confirmed.
- [x] Make the guest Volume legend read-only and guard indicator persistence and destructive
      mutation handlers against signed-out or stale-session callbacks.

### 2. Cover and document the entitlement

- [x] Add focused Playwright coverage for a fresh signed-out chart, stale account indicators in
      browser storage, context-menu and pane-double-click attempts, and same-page login restoration.
- [x] Update `ARCHITECTURE.md` so the free-tier contract names Volume as the sole signed-out study.

### 3. Verify and deliver

- [x] Run the focused Playwright spec, TypeScript, scoped lint, production build, and
      `git diff --check`.
- [x] Inspect the signed-out desktop chart with Playwright plus DevTools, including legend contents,
      picker gating, console errors, and failed same-origin requests.
- [x] Remove temporary browser/test artifacts, review the task-only diff, complete the review below,
      commit, push, and confirm a clean worktree.

## Review

- Signed-out rendering now starts and stays at Volume-only until a live account session is
  confirmed. Saved account layouts remain unchanged, and the full list is explicitly restored on
  same-page login.
- Guest Volume renders its title and value without hide, settings, remove, or more actions. The
  context-menu removal path, stale callbacks, async publication, and pane-state persistence all
  verify the current session before they can mutate or save indicator state. Sign-out also closes
  any open picker, settings target, or custom-indicator editor in the same auth transition.
- Three focused Chromium scenarios pass: guest symbol/chart-type access, read-only Volume with a
  locked picker, and a stored `Volume + SMA + RSI` layout surviving guest pane/context interactions,
  restoring on login, and returning safely to guest mode on logout. TypeScript, scoped ESLint, the
  optimized Next.js build plus Pagefind, and `git diff --check` pass.
- The live browser/DevTools pass showed exactly one `Vol · BTC` row, zero indicator action groups,
  signup gating instead of the picker, no console warnings/errors in the isolated run, and successful
  final chart/indicator API responses. Temporary Playwright results and local browser/server sessions
  were removed.
- Independent review found and closed the bootstrap, same-page auth restoration, stale UI, and guest
  persistence paths. Account-to-account layout isolation remains a separate pre-existing follow-up;
  it does not weaken the signed-out entitlement.

---

# TradingView-like mobile pinch zoom refinement (2026-08-29)

Requested 2026-08-29: make phone-resolution chart zoom feel natural under real two-finger input,
with TradingView-like zoom-in/zoom-out range, anchoring, continuity, and responsiveness.

## Investigation and decisions

- The existing phone layout, one-finger pan, two-finger pinch, and long-press crosshair state
  machine are already in place. The current pinch regression test covers only one centered,
  synthetic spread event, so it cannot detect sticky limit reversal, off-center midpoint drift, or
  one/two-finger transition jumps.
- The pinch transform already solves scale and translation together around the moving midpoint;
  preserve that correct foundation. The two quality gaps are the gesture-local `0.18...5` scale
  clamp and the semantic zoom clamp being measured forever from the original finger geometry.
  Once either limit is exceeded, reversing direction can therefore require a large amount of
  finger travel before the chart responds again.
- Remove the gesture-local scale cap and let the chart's semantic visible-bar limits be the single
  authority. When a semantic limit is reached, rebase the ref-backed gesture snapshot to the
  current finger geometry and committed view so the first reverse movement responds immediately.
- Use a 24 CSS-pixel minimum starting separation to prevent nearly overlapping fingers from
  causing an explosive first scale, while preserving normal close-finger zoom-out after the
  gesture is established.
- Reduce the closest chart window from 18 to 10 visible bars. Ten bars matches the practical
  8...12-bar close-up used by mobile financial charts and gives a phone user a meaningfully closer
  view without allowing single-bar or mathematically unstable ranges.
- Keep high-frequency finger bookkeeping in refs and retain the existing chart state as the render
  boundary, following the React transient-state guidance. No data, persistence schema, drawing,
  authentication, or `.env` change is required.

## Plan and checklist

### 1. Refine the pinch transform

- [x] Add the minimum initial finger separation and remove the artificial per-gesture scale cap.
- [x] Preserve moving-midpoint anchoring while allowing a 10-bar close-up on narrow screens.
- [x] Rebase at min/max semantic zoom limits so reversal is immediate and remains continuous.
- [x] Preserve pinch-to-one-finger pan handoff, long-press cancellation, locked-price behavior, and
      existing desktop wheel/mouse navigation.

### 2. Protect real finger behavior

- [x] Replace the idealized pinch-only assertion with trusted two-finger Chromium input and a
      multi-step, off-center zoom sequence.
- [x] Cover zoom-limit overshoot/reversal and prove the first reverse movement changes scale.
- [x] Cover two-finger-to-one-finger handoff without a view jump, accidental long press, or stuck
      gesture state.

### 3. Verify, document, and deliver

- [x] Update `ARCHITECTURE.md` with the refined pinch limits, rebasing, and finger-transition
      contract.
- [x] Run focused mobile Playwright coverage, TypeScript, scoped lint, production build, and
      `git diff --check`.
- [x] Exercise repeated pinch-in/pinch-out gestures at 393x852 and 320x568 with Playwright plus
      browser DevTools; inspect midpoint continuity, chart range diagnostics, screenshots, console
      errors, and failed same-origin requests.
- [x] Remove temporary browser/test artifacts, review only the task diff, complete the review below,
      commit, push, and confirm a clean worktree without disturbing the pre-existing indicator task.

## Review

- Reworked direct two-finger manipulation around one camera transform: fractional visible-bar
  spans keep slow pinches smooth, the moving midpoint remains anchored, and each frame becomes the
  next gesture baseline so neither zoom-limit overshoot nor a 2-to-1 finger transition creates a
  sticky dead zone or stale-view jump.
- The close-up limit is now 10 bars, with a 24 CSS-pixel minimum initial separation that absorbs
  nearly overlapping fingers without moving the camera. The established gesture can still close
  below that separation to zoom out naturally.
- Trusted Chromium multi-touch coverage now exercises diagonal/off-center multi-step pinch,
  midpoint anchoring, sub-threshold and threshold-crossing input, the 10-bar view, immediate
  reversal at both semantic limits, and pinch-to-pan handoff. The complete 393x852 mobile shell
  suite passes all 18 tests, and the existing desktop navigation/locked-price-scale test also
  passes.
- TypeScript, scoped ESLint, `next build`, and `git diff --check` pass. The repository's chained
  `pnpm build` reaches a successful Next production compile but its unrelated Pagefind postbuild
  still exits because `.next/server/app` contains no HTML files to index; the direct production
  build establishes the application result without changing that existing documentation pipeline.
- Browser/DevTools inspection at 393x852 and 320x568 confirmed an exact no-scroll viewport, a
  `touch-action: none` chart surface, a readable 10-bar close-up, and no console warnings or errors.
  Temporary browser tabs, viewport overrides, screenshots, traces, and Playwright result artifacts
  were removed; no environment file was changed.

---

# Persist production scanner service URL (2026-08-30)

Requested 2026-08-30: resolve the recurring production deploy warning by
persisting `SCANNER_URL=http://scanner:8090` in `/etc/procharts/app.env`, which
is intentionally not writable by the deploy user.

## Investigation and decisions

- The VM deploy sources `/etc/procharts/app.env`, computes the scanner's Docker
  network URL, and passes that value to the newly started app container.
- When the server-local file lacks `SCANNER_URL`, the deploy user can repair the
  current container environment but cannot persist the value for a later deploy.
- Preserve the documented `root:ooo` ownership and `0640` mode. Use a
  privileged, atomic replacement that updates an existing assignment or appends
  one exact assignment without duplicating the key.
- Do not modify the repository `.env`, application code, or unrelated server
  configuration.

## Plan and checklist

### 1. Inspect production safely

- [x] Connect through the repository-provided SSH settings without printing
      credentials.
- [x] Confirm the target file, ownership/mode, current key state, running app
      slot, and scanner health before changing anything.

### 2. Persist the configuration

- [x] Back up `/etc/procharts/app.env` with root-only permissions.
- [x] Atomically set exactly one `SCANNER_URL=http://scanner:8090` assignment
      while preserving the file's ownership and mode.
- [x] Confirm the deploy user can still source the file and read the persisted
      value.

### 3. Prove next-release behavior

- [x] Prove the next release will source the persisted value as the deploy user,
      without an unnecessary production cutover.
- [x] Verify the active app container has the same value and the public
      readiness/UI path remains healthy with clean browser console/network state.
- [x] Update `ARCHITECTURE.md`, run repository checks, remove temporary test
      artifacts, review the task-only diff, commit, push, and confirm a clean
      worktree.

## Review

- Added exactly one persistent `SCANNER_URL=http://scanner:8090` assignment by
  atomically replacing the server-local environment file. The file remains
  `root:ooo` mode `0640`; the deploy user sources the expected value, and all
  non-scanner content matches the pre-change file.
- Preserved a root-only recovery copy at
  `/etc/procharts/app.env.bak.scanner-20260830T163343Z` (`root:root`, mode
  `0600`). The repository `.env` and application code were not changed.
- The running app container already has exactly one matching assignment.
  Scanner health and production readiness both return HTTP 200. A first cold
  UI request met transient scanner database-pool pressure, then its retry and a
  separate clean browser session loaded 100 of 12,475 rows with no console
  warnings or errors.
- The focused VM deploy regression suite, deploy-script syntax check, and
  `git diff --check` pass. Temporary browser tabs and local SSH helper scripts
  were removed; no production cutover was needed to prove the next deploy will
  source the persisted value.

---

# Scanner: "600 most-traded candidates" truncation (2026-08-30)

Reported 2026-08-30: a `Vol % to S 1W` scan returned four large-cap rows under the banner "These
conditions were evaluated on the 600 most-traded candidates." Asked what it means, whether users
should see it, and to fix it properly.

## What it meant

The results were incomplete. `services/scanner/src/refine.ts` evaluated the condition against only
the 600 highest-`quoteVolume` stocks; the rest of the universe was never looked at. Because the cap
is ordered by traded value and proximity to a support level is uncorrelated with turnover, it did not
sample the market — it biased it toward mega-caps and hid exactly the mid- and small-caps such a
screen exists to find.

## Root cause

`Vol % to S` exposes no filter-facing parameter (`ScannerVolumeLevelRequest` is `{ timeframe }`, with
fixed `VOLUME_SUPPORT_RESISTANCE_DEFAULTS`). By the rule already recorded in `ARCHITECTURE.md` — "if
the filter exposes a parameter it belongs in `refine.ts`; if it does not, it belongs in the snapshot"
— it should never have been in the capped tier. This is the same defect that made "MACD Divergence
buy" return nothing market-wide, and it was fixed the same way.

Three further defects found while tracing it:

- `SCANNER_REFINE_MAX_CANDIDATES` was dead config: defined, threaded through `index.ts` → `server.ts`
  → `ScanOptions`, and never read. Both caps were hardcoded.
- `stripScannerLocalFilters` still stripped Supertrend and MACD-divergence filters that had already
  moved into the snapshot, inflating the candidate count so the cap bit more often than it needed to.
- The results footer said "All results loaded" underneath the truncation banner. Both could not be
  true, and the footer is the line users read.

## Checklist

- [x] Benchmark the snapshot cost before deciding what to move (this decided the design)
- [x] Move volume-scored S/R (`SRVS`/`SRVR`) into the snapshot; keep auto trend lines out of it
- [x] Replace the flat 600 with a cost-weighted latency budget; wire `refineMaxCandidates` through
- [x] Narrow `stripScannerLocalFilters` to the conditions still rebuilt per scan
- [x] Bump `SCANNER_ALGO_VERSION` to `scanner-v3`
- [x] Typed `coverage.localSeries` from the engine through to the client
- [x] Split the notice into incomplete-coverage vs informational; show magnitude
- [x] Stop the footer claiming "All results loaded" on a partial search
- [x] Log truncation, which had no telemetry at all
- [x] Tests: service (83 pass) and two e2e cases in a real browser
- [x] `ARCHITECTURE.md`: new tiering, the budget, and the version-bump outage window
- [ ] Deploy: needs a market-closed window (see review, below)

## Review

**The measurement drove the design.** On 1,000 daily bars: `computeSeriesMetrics` costs 2.615 ms per
symbol, volume-scored S/R adds 0.178 ms (+6.8%), auto trend lines add 3.865 ms (+148%). So volume S/R
moved into the snapshot and trend lines deliberately did not — precomputing them would make every
refresh ~2.5× more expensive for every symbol on every interval whether or not a scan asks. Measuring
the residual refine path then showed slopes at 0.029 ms and pivot S/R at 0.047 ms against trend lines
at 3.298 ms — a ~70× spread.

That spread is why the fix is not "raise 600 to something bigger". A single flat symbol cap was wrong
in both directions at once: it hid ~85% of the market from a slope scan to save three hundredths of a
second, while still letting a trend-line scan block the event loop for two. The cap is now a latency
budget — the summed measured cost of the conditions a query names, divided into 1.5 s, clamped
between a 200 floor and the (now live) `SCANNER_REFINE_MAX_CANDIDATES` ceiling. Slope and pivot scans
are effectively uncapped; trend-line scans resolve a few hundred. A test pins that a 1,500-candidate
pivot scan is no longer truncated at all.

**On whether users should see the message:** yes, and that part was never the bug. A screener that
silently under-reports is worse than one that admits it. What was wrong was that the message carried
no magnitude, shared a bar with "fundamental data is 3 minutes old", had no telemetry, and was
contradicted by the footer directly beneath it. Truncation is now typed data rather than prose, so
the UI can be honest structurally instead of by string-matching.

**Not done, and deliberately.** Auto trend lines stay in `refine.ts` — the measurement says the
snapshot cannot afford them, and moving them blind was explicitly rejected. The live-scanner baseline
(`coverage.universe`, real candidate counts) still needs to be taken against prod before cutover; it
sizes the window rather than changing any code.

**Deployment is the one thing left, and it is not routine.** The `scanner-v3` bump invalidates the
whole snapshot, and because `scanner_metrics` is keyed `(venue, symbol, interval)` with the version as
a stamp, two versions cannot coexist — so there is no staged cutover. `/scanner` will answer 503 from
the moment `deleteStaleVersionRows` runs until the refresh queue drains, then ramp back symbol by
symbol. This must go out in a market-closed window. `ARCHITECTURE.md` previously described a bump as
"self-healing instead of an outage", which was optimistic; that has been corrected.

---

# Watchlist Symbol/Last divider gap (2026-08-31)

Reported behavior: dragging the divider between `Symbol` and `Last` to the right leaves the same empty gap before the price and starts consuming the far-right `Chg%` column. The divider should be able to close the space before `Last` while `Chg%` stays anchored.

## Root cause

The shared resize helper treats the last visible numeric column as the counterweight for every divider. That is correct for dividers between numeric columns because it keeps the table's right edge fixed. It is incorrect for the `Symbol | Last` boundary: shrinking `Chg%` expands the elastic Symbol track, so `Last` and its value move right together with the divider and their gap never changes. The first visible numeric column must be the counterweight for the Symbol boundary; then its right edge and every following column stay fixed while the divider approaches its content. The widest rendered value supplies a live floor so closing the gap cannot make a price overflow into `Chg`.

## Plan checklist

- [x] Trace the watchlist grid, resize controller, persistence path, CSS anchors, and existing geometry tests.
- [x] Make the Symbol divider trade width with the first visible numeric column while retaining the existing last-visible counterweight for numeric dividers.
- [x] Add focused geometry coverage for closing the Symbol/Last gap, clamping at the minimum width, and leaving later columns unchanged.
- [x] Update `ARCHITECTURE.md` with the corrected divider ownership rule.
- [x] Run the focused unit test, TypeScript/build checks needed by the app, and `git diff --check`.
- [x] Verify the real watchlist in a browser with Playwright and DevTools at desktop and narrow widths; confirm the divider reaches `Last`, does not move `Chg%`, persists, and produces no console errors.
- [x] Remove browser artifacts, review the final diff, commit, push, and confirm a clean working tree.

## Review

- `Symbol | first numeric` now trades width with the adjacent numeric column; numeric dividers retain the existing last-visible counterweight. Later column boundaries therefore remain fixed during a Symbol drag.
- Pointer-down measures the rendered header and row text in that adjacent column. The global 34px floor still applies, but a wider live value stops the divider first so prices cannot spill into `Chg`.
- Focused geometry coverage includes Symbol redistribution, the generic clamp, the live-content floor, and unchanged later widths. The browser spec drives the real divider, proves the leading gap closes, checks price bounds, preserves the numeric-divider model, and verifies persistence/affordances.
- Browser measurement at 301px and 243px widget widths showed the divider stop 0.16px before the widest price while `Last`'s right edge and `Chg%` remained unchanged. Reload preserved the width and DevTools reported no warnings or errors.
- Verification passed: `test:watchlist-columns`, targeted Playwright `watchlist-columns.spec.ts` (4/4), `tsc --noEmit`, production `next build`, and `git diff --check`. Temporary screenshots and Playwright test artifacts were removed.

---

# SKHY currency and perpetual-symbol discovery (2026-09-01)

Reported behavior: the chart shows `SKHY` at `164.58 KRW`, although the Nasdaq security trades in USD, and searching the TradingView-style perpetual ticker `SKHYNIXUSDT.P` returns no result. Newly listed exchange assets must enter search automatically.

## Root cause

- The stock chart/quote path is Yahoo-backed and Yahoo identifies `SKHY` as a Nasdaq equity denominated in USD. The asset-details path independently asks Finnhub for the same bare ticker; Finnhub resolves it to the Korean ordinary listing and returns KRW plus Korean-market fundamentals. The UI then combines Yahoo's USD price with Finnhub's mismatched currency and metrics.
- Binance discovery is already dynamic: `/api/binance/futures/tickers` reads live USD-M `exchangeInfo`, accepts both `PERPETUAL` and `TRADIFI_PERPETUAL`, and production already contains `SKHYNIXUSDT`. The missing result is query normalization: search compares the literal input `SKHYNIXUSDT.P` against catalog ticker `SKHYNIXUSDT`, so TradingView's `.P` suffix never matches.

## Plan checklist

- [x] Reproduce both production behaviors and compare the app responses with authoritative Yahoo, Nasdaq, SEC, and Binance metadata.
- [x] Make the Yahoo chart feed's currency authoritative for Yahoo-priced stocks; reject Finnhub fundamentals when its listing currency conflicts instead of displaying a cross-listing mixture.
- [x] Require Finnhub profile and populated metric response symbols to match the requested Yahoo ticker, including a same-currency wrong-share-class regression.
- [x] Recognize TradingView `.P` queries as perpetual-only aliases for crypto while preserving literal non-crypto `.P` symbols and keeping the exchange-fed Binance/Bybit catalogs automatic.
- [x] Add focused unit and route coverage for the SKHY provider mismatch, case-sensitive currency units, Yahoo failure/missing currency, valid metadata without candles, `.P` parsing/ranking, stock-suffix preservation, spot exclusion, exchange prefixes, and exact non-equity resolution.
- [x] Update `ARCHITECTURE.md` with the provider-consistency rule and perpetual alias behavior.
- [x] Run focused tests, the full unit suite, TypeScript, lint/build checks, and `git diff --check`.
- [x] Verify locally in the real UI with Playwright and devtools: `SKHY` resolves to USD without mismatched fundamentals, `SKHYNIXUSDT.P` resolves to Binance Futures, and the browser console has no new warnings/errors.
- [x] Remove browser/test artifacts, review the final diff, commit, push, and confirm a clean working tree.

## Review

- Yahoo chart metadata now supplies the authoritative stock price currency in the same parallel provider batch. A different or unverifiable Finnhub currency or response ticker removes Finnhub fundamentals instead of mixing listings; both the live `SKHY`/`000660.KS` cross-market collision and same-currency `BRK-B`/`BRK.A` share-class collision are covered. A Yahoo failure or missing currency fails closed to the existing stale-cache/`502` behavior. Valid identity metadata remains usable when the lookback contains no candles.
- TradingView's terminal `.P` syntax is normalized only for crypto futures, so same-ticker spot rows cannot satisfy a perpetual query, while literal non-crypto tickers ending in `.P` remain searchable. Binance and Bybit rows continue to come from their live exchange catalogs; no static per-asset addition is required.
- Regression coverage includes provider normalization, the real asset-details route, search parsing/ranking, exact-result handling, live-catalog fixtures, and focused Playwright flows.
- Verification passed: full `pnpm test`, lint, `tsc --noEmit`, production build, focused Playwright (2/2), live SKHY API (`USD`, no cross-listing fields), live SKHYNIX Binance futures chart, empty devtools warning/error log, and `git diff --check`. Generated Playwright artifacts were removed.

---

# OHLC pipeline review: first-paint latency and mid-load price jumps (2026-09-01)

Reported behavior: candles sometimes take a noticeable moment to appear, and the
price sometimes visibly jumps mid-load. Both are the system reconciling itself,
and neither should be visible to a trader.

## Measured baseline (localhost, dev, BTCUSDT 1d cold load)

| Milestone | t |
| --- | --- |
| HTML byte-complete | 45 ms |
| DOM interactive | 57 ms |
| All JS delivered (34 files, ~1.3 MB dev) | 157 ms |
| **First candle request issued** | **238 ms** |
| Candle response | 787 ms |

Nothing requests OHLC until React has hydrated, so ~240 ms is dead time before
the request leaves the browser — and that is localhost with a warm dev cache.

## Root causes

1. **The persisted snapshot contained the forming bar.** `persistCanonicalPaneSnapshot`
   wrote the whole response while `confirmedThrough` recorded only the last
   *closed* bar, so the cache-first paint rendered a frozen in-progress bar as
   the newest bar. Its close was stale by up to `CANDLE_SNAPSHOT_MAX_AGE_MS`
   (7 days), and the price scale autoscaled to that wrong value — the visible
   "spike" is the whole y-axis re-fitting when the real bar lands. Verified
   against the live IndexedDB store: the BTCUSDT/1d record held 300 bars with
   `lastBarIsUnclosed: true`; `^TNX` and `GC=F` records were 53 h old and still
   eligible to paint.
2. **The bootstrap is hydration-gated.** No preconnect, no pre-hydration fetch,
   and no SSR of candles. The initial symbol lives in
   `localStorage['procharting.chartLayouts']`, so the server cannot know it —
   but an inline `<head>` script can read it synchronously.
3. **`/api/binance` has none of the hardening `/api/stocks` has.** It is a bare
   `fetch(binance, { cache: 'no-store' })`: no response caching, no in-flight
   coalescing, no upstream timeout, and `request.signal` is not forwarded, so an
   aborted client request still costs a full upstream round-trip. `/api/stocks`
   by contrast has a Redis snapshot store, `currentRefreshes` dedupe, `after()`
   background revalidation, and confirmation headers.
4. **The render loop and the crypto flush are `requestAnimationFrame`-driven.**
   Measured `rafTicksIn1s: 0` in a hidden tab while sockets kept delivering, so
   a backgrounded chart freezes and applies everything in one frame on return.

## Plan checklist

- [x] Trace the full path: `/api/{binance,stocks}` → `services/market-data` lake →
      `market-data.ts` transport → `candle-series.ts` merge → `candle-snapshot-cache`
      → `ChartWorkspace` pane state → painters.
- [x] Measure the cold-load critical path and confirm the hydration gate.
- [x] Verify the stale-forming-bar defect against the live IndexedDB store.
- [x] Add `selectSettledCandlePrefix` to `candle-snapshot-cache.ts` and persist only
      the settled prefix, so the forming bar is never repainted as history.
- [x] Cover it with a unit test; run `test:candle-loading` (38/38) and `tsc --noEmit`.
- [x] Verify in the browser that the cached paint shows settled history and hands
      off cleanly to the live forming bar.
- [x] **Pre-hydration candle preflight.** The transport records the exact URL of
      each opening latest-N read; an inline tag replays it before hydration and
      parks the result on `window.__procharting_candlePreflight`, which the
      transport claims on a byte-exact URL match. Replaying the recorded URL
      avoids reimplementing venue routing and bar density in the tag, and the
      exact match means a miss costs one unused request and nothing more.
      Measured: the opening request now leaves the browser at **84 ms instead of
      238 ms**.
- [x] **Bring the crypto kline routes up to the `/api/stocks` standard.** All
      four (`binance`, `binance/futures`, `binance/coinm`, `bybit`) now share
      `lib/crypto-klines-upstream.ts`: a bounded TTL cache, request coalescing
      via the existing `CandleRequestPool`, and a 10 s upstream timeout with the
      caller's signal forwarded. Caching stayed in-process rather than becoming
      `s-maxage`/`stale-while-revalidate` as first sketched — an intermediary
      cache would serve one visitor's tail to another with a TTL we do not
      control, and the browser→server hop was never the expensive one. Measured:
      repeat/concurrent reads went from **318 ms to 27–82 ms**, and the tail is
      never more than 2 s stale.
- [ ] **Split `forming` out of `settled[]` in pane state.** One slot for the live
      bar, appended at paint time, never persisted, only ever written by an
      authority. This removes the whole "last bar was wrong then corrected" class
      rather than the one instance fixed above.
- [ ] **Unify the crypto and stock series controllers.** Both reimplement
      buffer → flush → repair → merge → viewRange (~1000 lines each) inside
      `ChartWorkspace`. They already share `candle-series.ts`; they should share
      the orchestration so every fix lands once.
- [ ] **Drive the flush off a visibility-aware scheduler** rather than raw `rAF`,
      so a hidden tab coalesces instead of freezing and snapping.

## Review

- `selectSettledCandlePrefix` is a pure, testable boundary in
  `candle-snapshot-cache.ts`. All four `persistCanonicalPaneSnapshot` call sites
  (initial bootstrap, expression confirmation, crypto repair, stock repair) pass
  `confirmedThrough` as the last closed bar, so the single helper covers every
  path. The common fully-settled case returns the input by reference.
- Verified live: the BTCUSDT/1d record went from 300 bars ending on an unclosed
  2026-09-01 bar to 299 bars ending on the settled 2026-08-31 bar
  (`formingBarPersisted: false`), and the warm reload paints settled history then
  hands off to the live forming bar.
- The preflight gate had to become an explicit `openingLoad` flag on
  `MarketCandleRequest` rather than an inferred "latest-N with no endTime".
  Browser verification caught the crypto **repair** request — which asks for a
  handful of bars around the tail and is latest-N-shaped — overwriting the
  recorded URL with `limit=5`, which would have left every next load replaying a
  useless five-bar window. The caller now declares the opening load; a repair,
  a history page and a replay sub-bar read never do.
- Bybit reports application failures inside an HTTP 200, so the upstream cache
  takes an `isCacheable` predicate; caching on status alone would have pinned a
  failed body for the full TTL.
- Verification: full unit suite 275/275, `tsc --noEmit`, lint, production build,
  and live checks of all four crypto routes including the Bybit error path, the
  historical long-TTL path, and TTL expiry (the tail refetches after 2 s rather
  than being pinned). No new console errors — the 401s are signed-out
  user-tracking and the DNS failure is a blocked analytics host, both present
  before these changes.
- The remaining items are structural and want their own change: unifying the
  crypto and stock series controllers, and replacing raw `rAF` with a
  visibility-aware scheduler.

---

# Settled / forming split (2026-09-01)

The structural follow-up to the stale-forming-bar fix. That bug was one instance
of a class: the forming bar lives in the same array as history, so every
transport, cache and merge has to remember the newest row means something
different -- and each place that re-derived the boundary was a place to get it
wrong.

## Root cause of the class

`confirmedThrough` was doing two jobs. As a *feed* fact it answers "does this
series have authority right now", so twenty-one sites clear it on a socket drop,
a degraded status, or an offline event. As a *data* fact it was also the only
record of which bars had already closed -- and clearing it destroyed that record.
Losing authority does not un-close a bar.

The visible consequence: crypto repair anchored on
`confirmedThrough ?? newestRow`, so a reconnect after a degradation anchored on
the **forming bar**, concluded the series was caught up, and under-filled the gap.

## Plan checklist

- [x] Model the boundary as pure functions in `candle-series.ts`
      (`advanceSettledThrough`, `clampSettledThroughToSeries`,
      `resolveSettledThrough`, `selectSettledCandlePrefix`,
      `selectFormingCandle`), and move `selectSettledCandlePrefix` there from
      `candle-snapshot-cache.ts` so one module owns the vocabulary.
- [x] Tag the horizon with the series it describes (`SettledHorizon`,
      `reconcileSettledHorizon`, `settledHorizonThrough`) so a symbol, timeframe
      or refresh change invalidates it intrinsically.
- [x] Carry it on `ChartPaneState` and fold it in one place by wrapping
      `setChartPanes`, rather than editing ~20 writers and 21 clearing sites.
- [x] Anchor crypto repair on the horizon, keeping the original fallback for
      panes that never proved anything.
- [x] Cover the model with unit tests; verify the wiring in a live browser.

## Review

- **Representation.** Stored as a boundary marker, not as two arrays. A literal
  `settled[] + forming` split would add a second full-array copy to the crypto
  flush, which already allocates one merged array per animation frame on series
  up to 50,000 rows. The marker carries the same information at no hot-path cost
  and leaves all 120 `pane.candles` read sites -- painters, indicators, drawings
  -- untouched.
- **One funnel, not twenty call sites.** `setChartPanes` now wraps the raw setter
  and folds `reconcileSettledHorizon` over every transition. Writers still
  produce `{ ...pane, candles, confirmedThrough }` and never mention the horizon:
  the spread carries it, the fold maintains it. It returns the previous object by
  reference when nothing moved, so normalizing every transition cannot itself
  churn React. Verified `setChartPanes` appears in no dependency array and is
  never passed as a value, so losing `useState`'s setter identity is safe.
- **Alerts were left alone deliberately.** They read the newest row including the
  forming bar, which is correct for a price alert -- it should fire when the live
  price crosses, not only on a close -- and they stay gated on `candlesConfirmed`.
- Live verification via React fiber inspection: the horizon tracks the last closed
  bar and correctly identifies the forming bar; the tag always matches the pane's
  own symbol; and during a slow symbol switch the horizon is `null` rather than
  vouching for the previous instrument's rows.
- Verification: 281/281 unit tests, `tsc --noEmit`, lint, clean production build.
  (A first build failed on `/admin/users` -- `.next` corruption from building
  while the dev server held the same directory, not a code fault; it passed after
  `rm -rf .next`.)
- `selectFormingCandle` has no production caller yet -- it is the tested
  complement of `selectSettledCandlePrefix`, and the natural first consumer is a
  renderer that wants to draw the bar in progress differently.

---

# Visibility-aware scheduling (2026-09-01)

## What the measurement changed about the plan

The premise was "a hidden tab freezes the chart and snaps forward on return, so
replace raw `rAF` with a visibility-aware scheduler". Measuring it first showed
the premise was half wrong, and pointed at a different defect.

Over 60 seconds on a tab hidden the whole time: **23 HTTP requests, 0 paints.**

`rAF` suspending is correct -- painting a canvas nobody can see is waste -- and
the resume path was already handled: both feeds have a `visibilitychange`
listener that runs an authoritative repair. There was no data bug to fix and no
freeze worth "fixing". The real defect was the *inconsistency*: the chart stopped
drawing but kept fetching, because the pollers rode `setInterval`, which browsers
throttle to about a second rather than stopping.

## Plan checklist

- [x] Measure what actually runs while hidden instead of assuming.
- [x] Build `visibility-aware-interval.ts`: stops while hidden, preserves the
      remaining interval across a hide/show, leaves the leading call to the
      caller.
- [x] Cover it with a deterministic clock/timer harness (8 tests).
- [x] Adopt at the three quote pollers and asset-details.
- [x] Adopt for the replay clock, where the background throttle was silently
      distorting the timeline rather than merely delaying it.
- [x] Document why the paint loop and candle flush deliberately stay on `rAF`, so
      the next reader does not "fix" them.
- [x] Verify end to end in a browser and re-run the original measurement.

## Review

- **Result: 0 requests in 70 seconds hidden, down from 23 in 60.** Resume was
  verified by driving `visibilityState` directly rather than relying on a preview
  pane that only flickers visible during a screenshot: 0 while hidden, 4 within
  300 ms of resume, normal cadence after, 0 again when hidden.
- **Cadence is preserved, not restarted.** Returning after longer than one period
  refreshes immediately; ten hide/show cycles inside one period fire nothing.
  That is what makes this safe to put on a 5 s poller without turning tab
  switching into a request amplifier.
- **The replay clock was the surprise.** A 50 ms step clamped to ~1000 ms runs the
  timeline twenty times slow while hidden and then snaps back to speed. Holding
  keeps `playing` true, so the user's intent survives and the resume is at the
  chosen rate.
- **Deliberately unchanged**: the paint loop and the crypto candle flush stay on
  `rAF`; the Bybit heartbeat and the SSE keepalive stay on plain intervals,
  because holding a connection open while nobody looks is their entire job.
- Verification: 289/289 unit tests, `tsc --noEmit`, lint, clean production build,
  no new console errors. Replay playback was confirmed to advance in the browser;
  its hold-while-hidden was confirmed directly, while its resume leans on the
  same scheduler path verified end to end on the pollers -- synthetic canvas
  clicks could not select a replay start point far enough back to observe it.


---

# Series repair registry, and why the controllers stay separate (2026-09-01)

The last item from the OHLC review was "unify the crypto and stock series
controllers, ~1000 duplicated lines each". Reading them side by side does not
support that.

## Measured

| | lines |
| --- | --- |
| Crypto controller | 699 |
| Stock controller | 662 |
| Genuinely identical logic | ~45 |

They share a *shape*, not an implementation. What actually differs, and why:

- **Viewport**: crypto shifts indices by `droppedFromStart` + insertion ranges;
  stock re-anchors by timestamp. Crypto's merges are append/insert-shaped so the
  cheap arithmetic is valid; stock's are replacements.
- **Gaps**: crypto passes `expectedIntervalMs`; stock must not, because calendar
  gaps are expected.
- **Truncation**: stock honors `bufferedReplaceFrom`, an SSE-only concept.
- **Restart policy**: crypto aborts an in-flight repair and inherits its buffer;
  stock refuses to start while one is running. Opposite, both deliberate.
- **Lifetime**: crypto on refs, stock inside an effect closure with `disposed`.

Unifying would mean one controller behind six or seven strategy hooks -- harder
to read than two honest implementations, in the most delicate code in the app.

## What was worth extracting

The guard deciding which repair is currently live for a series. A divergence
there is not a style problem: it is a pane silently rolling backwards when a
superseded in-flight repair commits over newer state. It was duplicated, and it
had no tests, because it lived twice inside a 19,000-line component.

## Plan checklist

- [x] Compare the two controllers line by line before committing to a refactor.
- [x] Extract `series-repair-registry.ts`: the map, the generation counter,
      `isRegistered`/`isCurrent`/`retire`/`abortAll`, with `isDisposed` injected
      so both lifetime models fit unchanged.
- [x] Cover it with unit tests (7), including supersession, abort-then-retire,
      idempotent retire, and "a stale repair must not evict its successor".
- [x] Adopt in both controllers; prove each `retire` site sits under an
      `isCurrentRepair()` guard with no intervening `await`, so behavior is
      provably identical rather than merely equivalent in practice.
- [x] Verify the repair path end to end, including overlapping repairs.
- [x] Record why the controllers stay separate, so the next reader does not
      re-open it.

## Review

- 48 lines removed from `ChartWorkspace.tsx`, 27 added; the correctness-critical
  guard now has tests it never had.
- **A latent bug is closed on the way.** The old code deleted by key
  unconditionally at four sites. Every one happens to sit under a guard today, so
  behavior is unchanged -- but `retire` makes it structural: a stale repair can no
  longer evict the repair that superseded it, whatever future edits do to those
  paths.
- Stress-verified in the browser: eight overlapping repairs, each superseding the
  last inside a 1.5 s latency window. The series converged to 300 strictly
  ascending bars, `confirmed: true`, `feedStatus: live`, horizon on the last
  closed bar and the forming bar beyond it.
- Verification: 296/296 unit tests, `tsc --noEmit`, lint, clean production build,
  no new console errors.
- Nothing further is planned on the OHLC path. The remaining note is
  `selectFormingCandle`, which awaits a renderer that draws the bar in progress
  differently.
---

# OHLC presentation smoothness — three defects from the 2026-09-01 screen recording

Measured from `Screen Recording 2026-09-01 at 22.47.25.mov` (prod,
`procharts.thefiscalwire.com`) by sampling frames at 60 fps around every
transition. Three real defects; one reported symptom turned out to be correct
data.

## What the recording actually shows

| t (s) | Observation | Verdict |
| --- | --- | --- |
| 12.55 | URL `?symbol=STOCK:STRL`, header reads **BTCUSDT / Binance**, plot pane **white**, indicators **1** not 8, every watchlist quote a dash | Defect C |
| 12.60 | Price panel reads **470.07 +0.00 +0.00 %**, then 455.73 | Defect A |
| 16.60 | 1D→1W switch: price flips to **470.52** for ~100 ms, then 455.61 | Defect A |
| 20.92-21.20 | Watchlist click → MRNA: plot pane **completely empty for 283 ms** | Defect B |
| 27.75-28.27 | Watchlist click → META: **empty for 517 ms** | Defect B |
| 21-28 | MRNA 1W: one weekly bar spanning ~62 → ~150 | **Not a defect** |

The MRNA bar is real: `/api/stocks?symbol=MRNA&interval=1w` returns
`O 64.775 H 176.66 L 62.129 C 145.13 V 394,352,900` for the week of 2026-08-17
against a ~27 M-share norm. The chart draws what the feed says. No change.

## Defect A — a settled bar is published as the live price

The two spike values are exact daily closes from `/api/stocks`:

- `470.07` = close of **2026-08-31** (previous session)
- `470.52` = close of **2026-08-28** (= the close of the last *settled weekly*
  bar, which is why it appears on the 1D→1W switch)
- `455.x` = the forming 2026-09-01 bar

`liveLastBySymbol` (`ChartWorkspace.tsx`) maps every pane to
`candles.at(-1).close` and `resolveWatchlistQuote` uses it two ways: it
overrides the polled quote, and — when no quote has landed — it fabricates one
with `change: 0, changePercent: 0`.

But a pane's tail is *not* always live. It is settled-only whenever it came from
`candleSnapshotCache` (`persistCanonicalPaneSnapshot` stores
`selectSettledCandlePrefix`, deliberately dropping the forming bar) or from a
`x-candle-cache: stale` server snapshot. Every such application republishes a
past session's close as "the price now".

**Fix.** A pane's last close is a live price only while that bar is still open.
`getCandleCloseTime(candle.time, timeframe) > now` already answers this and is
calendar-correct for `1M`. Gate `liveLastBySymbol` on it; a settled tail then
contributes nothing and the polled quote stands.

## Defect B — the plot is empty for a third to half a second on every switch

Three causes stacked:

1. `selectSymbolSearchOption` and `updateActiveTimeframe` set `candles: []`
   synchronously in the click handler.
2. `drawChart` paints the background gradient and returns at
   `if (candles.length === 0) return;` — no axes, no frame, nothing.
3. `candleSnapshotCache.get()` is `async` even on an L1 hit, so React has already
   committed and painted the empty pane before the cached series can arrive.

`PaneOverlays` does render `ChartFieldSkeleton` on `pane.loading`, and a 20x
level stretch of the blank frames shows it was absent — prod is running a build
older than `3e0d784`. So the skeleton is the floor, not the fix.

**Fix.** Make the common case have no empty frame at all: add a synchronous
`peek()` to `candleSnapshotCache` that reads only the bounded in-memory L1 (which
`put`/`get` already populate through `remember`), and seed the pane's candles
from it inside the same `setChartPanes` updater that changes the symbol. Flipping
between watchlist symbols then never blanks. A symbol never seen this session
still misses, and lands on the existing skeleton.

## Defect C — first paint renders the factory defaults, not the user's workspace

The saved-layout restore is gated on `authResolved` — a Supabase `getSession()`
round trip. Until it resolves the workspace renders
`DEFAULT_ACCOUNT_LAYOUT_SYMBOL = 'BTCUSDT'`, `DEFAULT_ACCOUNT_LAYOUT_THEME =
'light'` and the default single indicator. That is the whole 12.55 s frame.

The gate is real but narrow: `projectSavedChartLayoutForGuest` only rewrites
`indicators` and `timeframe`. Symbol, theme and chart style are the same
whoever is signed in.

**Fix.** Restore the auth-independent presentation from `localStorage` in a
pre-paint layout effect at mount, leaving the full restore exactly where it is.
Read-only and best-effort: a malformed or absent store changes nothing.

## Checklist

- [x] A1 `selectOpenBarClose` in `candle-series.ts`, beside the settled/forming boundary it belongs to
- [x] A2 gate `liveLastBySymbol` on the tail bar still being open
- [x] A3 unit test: settled tail must not override a fresher quote
- [x] B1 `peek()` on `CandleSnapshotCache` (L1 only, synchronous)
- [x] B2 seed candles from `peek()` on symbol switch
- [x] B3 seed candles from `peek()` on timeframe switch
- [x] B4 unit tests for `peek()`
- [x] B5 undo/redo of a symbol change seeds the same way
- [x] C1 pre-paint presentation restore at mount
- [x] C2 confirm the deep link still outranks the stored symbol
- [x] V1 `tsc --noEmit`, lint, unit suite
- [x] V2 browser verification of all three against the recording's own flows
- [x] V3 update ARCHITECTURE.md

## Review

Three defects, three small changes; one reported symptom needed no change at all.

**A — the price spike.** `selectOpenBarClose` joins `selectSettledCandlePrefix` and
`selectFormingCandle` in `candle-series.ts`, and `liveLastBySymbol` is gated on it.
The distinction it draws is the whole fix: `selectFormingCandle` asks the *settled
horizon*, which a cache-seeded pane does not have, so it reads that pane's last
closed bar as the forming one. `selectOpenBarClose` asks the *calendar*, and a
closed interval is closed whichever authority delivered the row.

**B — the blank plot.** `peek()` reads the snapshot cache's bounded L1 without
yielding, and `openPaneSeries` now owns all three series-change sites (symbol
search, timeframe, undo/redo), committing the cached prefix and its view range in
the same updater that changes the symbol. The asynchronous `get` could not do this:
React paints the emptied pane before a microtask resolves.

**C — the boot flash.** `readStoredChartPresentation` + a mount layout effect. The
insight is that the auth gate is narrower than it looks -- the guest projection
rewrites only `indicators` and `timeframe`, so symbol, interval, theme and chart
style never needed to wait for a session at all.

**The MRNA weekly bar is real data.** `/api/stocks?symbol=MRNA&interval=1w` returns
`O 64.775 H 176.66 L 62.129 C 145.13 V 394,352,900` for the week of 2026-08-17,
against a ~27 M-share norm. The chart drew the feed correctly. No change made, and
none wanted.

### Verified

Browser, against the recording's own flows, with a `MutationObserver` on the
canvas' `data-candle-count` and a per-frame sampler:

| Flow | Before | After |
| --- | --- | --- |
| Warm symbol switch (ETH -> BTC) | blank | `1000 -> 299 -> 300 -> 420`, never 0 |
| Warm 1W -> 1D | blank | `473 -> 299 -> 419 -> 420`, never 0 |
| Warm 1D -> 1W | blank | `420 -> 472 -> 473`, never below the outgoing series |
| Cold switch (first visit) | blank | still empty by design -> loading skeleton |
| Price during a seeded switch | settled close | live quote throughout |
| Reload with a stored stock layout | BTCUSDT + light + 1 indicator, then swap | STRL + dark from the first paint; only one candle request, for STRL |

The 299 in two of those rows is the settled prefix -- 300 bars minus the forming
one -- which is also the moment defect A used to fire: the pane held a tail one
session old and the header kept showing the live quote anyway.

Also: 266/266 unit tests, `tsc --noEmit`, lint clean, production build, and a
fresh-tab console with no hydration warning and no new errors.

### Not changed, deliberately

- The price-axis label still draws the series' own last bar, stale tail included.
  It labels the candle it points at; making it disagree with the plot would be a
  worse lie than the one it tells.
- `/api/stocks/snapshots` keys its process cache on the whole joined symbol list,
  so the bulk watchlist poll and the single-symbol poll evict each other and
  refetch. Real waste, but not this bug -- both endpoints returned 456.10 for STRL
  when checked side by side. Worth its own change.
- Nothing was done about `feedStatus` flipping to `connecting` on every switch. It
  is honest, and the amber dot in the recording was correct.

## Sector & sub-sector on the symbol details panel (2026-09-02)

Goal: show an instrument's sector and industry under the company name in the right widget bar's
details pane, exactly as tradingview.com does, backed by our own database and refreshed on a
two-day cadence.

### Review

**What shipped**

- `infra/supabase/migrations/027_symbol_directory_classification.sql` — `sector`, `industry`,
  `classification_fetched_at` on `public.symbol_directory`, partial indexes, and a
  `symbol_classification_runs` ledger with the same RLS/service-role grants as 022. Verified
  idempotent by applying it twice against the local database.
- `services/scanner` — `fetchSymbolClassification` + normalizer, `updateSymbolClassification`
  (`update ... from unnest`, never inserts), `selectSymbolClassification`, a
  `SymbolClassificationWorker` under the existing advisory-lock leader election, a
  `GET /symbols/classification?symbols=` endpoint, and the `SCANNER_SYMBOL_CLASSIFICATION_*` knobs
  (refresh default 48h).
- App — `fetchSymbolClassification` in `lib/symbol-directory-service.ts`,
  `AssetDetails.classification`, the enrichment in `/api/asset-details` (cache `v3` → `v4`), and the
  render at `watchlist-page.tsx`.
- Design — proposal drawn, `design/gallery/components/symbol-details.html` added with all four data
  states in both themes, `.pc-details .class` recipe, and the spec promoted into `DESIGN.md`.

**Decisions worth remembering**

- The data already existed in `scanner_fundamentals` but was unreachable: that table filters
  `type = 'stock'`, so every ETF is absent, and it is read only by the bulk `/scan` path. The
  directory already carries exactly the instruments the pane can open.
- Split cadence works without a guard because `upsertSymbolDirectory` names its columns explicitly.
  Proved against the real schema: an identity upsert that renamed AAOI and rewrote its market cap
  left `sector`/`industry` untouched.
- Classification is fetched *beside* `loadStockDetails`, not inside it, so a Finnhub outage cannot
  hide a sector already on disk. Covered by a test.
- Unclassified is not empty — the line keeps the per-asset-class constant and never renders the
  `—` sentinel, because an unclassified instrument has a real thing to say about itself.

**Scope changed mid-flight, deliberately**

The plan originally switched the directory to TradingView's global scan. Measurement killed it:
`/america/scan` already classifies 19,937 of 19,955 rows (99.91%) including every ADR, while global
with `is_primary` drops `NYSE:SAP`, `NYSE:AZN`, `NYSE:SHEL` and `NYSE:TSM` entirely and would let a
search for `SAP` resolve to Saputo Inc. Worse, `app/api/symbols/search/route.ts` short-circuits
Yahoo whenever the directory returns ≥5 rows, so global would have *replaced* today's working
`7203.T` with an unchartable bare `7203`. Global international search is now separate work and needs
an exchange→Yahoo-suffix mapping first.

**Not done / follow-ups**

- International (global) directory coverage — see above.
- A latent app-clock vs DB-clock race in the directory prune was found and flagged separately; a
  concurrent session landed that fix in this same tree.
- `design/gallery/preview.css`'s `.pc-details .meta` is drawn at 13px while the app ships
  `.wb-details-name` at 14px. Pre-existing drift, recorded in the proposal, left alone.

## Sort every numeric scanner column (2026-09-02)

Goal: every scanner result column whose cells contain numeric values exposes the existing
ascending/descending header control and sorts the complete filtered result set, including optional
fundamental/technical fields and filter-derived level or Supertrend-age columns.

### Plan

- [x] Inventory the static and filter-derived numeric columns and preserve server-wide sorting before pagination.
- [x] Expand the shared scanner sort contract with validated direct-row, Supertrend-age, and level-filter sorts.
- [x] Reuse each column's displayed value resolver so sorting and rendered values cannot disagree.
- [x] Make numeric headers automatically sortable while retaining explicit dynamic sort identities.
- [x] Add regression coverage for optional numeric values, missing-value placement, dynamic trend age, and parameterized levels.
- [x] Update `ARCHITECTURE.md` with the shared numeric-sort contract.
- [x] Run scanner/service tests, type checking, lint, production build, and a Playwright scanner interaction check.
- [x] Review the final diff, commit, push, and remove only artifacts created by this task.

### Review

**What shipped.** Every scanner column whose visible cell is numeric now gets the
existing ascending/descending header control. The fixed-key contract is
compile-time exhaustive across numeric `ScannerRow` properties, while computed
Change %, Supertrend-age, and parameterized support/resistance columns carry exact
sort identities back to the complete server-side result set before pagination.
Missing and non-finite values stay last in either direction. Analyst rating remains
a text column (`Strong buy`, `Sell`, and so on), so it deliberately does not gain a
numeric header control.

Computed sorting reuses the displayed-value resolvers. Removing or retiming its
producing filter resets a stale UI sort to `quoteVolume desc`; API and preset
boundaries reject or normalize stale identities, and MCP advertises only canonical
Change/Supertrend keys plus parameterized level identities. MCP scans also return
the computed value under the exact key used to rank the rows, rather than exposing
an unexplained order.

**Verification.** The complete app test chain, 99 scanner-service tests, scanner,
Supertrend, level, and MCP focused suites, TypeScript, lint, production build, and
four Playwright scanner flows all pass. The browser coverage asserts request sort
keys and `aria-sort` for Enterprise value, weekly Change %, S/R resistance
distance, and Supertrend age. `git diff --check` is clean, the final independent
review found no remaining correctness issues, and the successful Playwright rerun
left no test artifacts.

## Graphify the entire repository (2026-09-02)

Goal: build a complete, queryable repository knowledge graph from all supported
code, documentation, and image files, then validate and render its standard
Graphify outputs.

### Plan

- [x] Resolve the installed Graphify workflow and detect the complete corpus.
- [x] Review the large-corpus warning with the user and confirm whole-repository scope.
- [x] Extract deterministic AST symbols and relationships from all code files.
- [x] Extract semantic nodes and relationships from all documents and images in bounded chunks.
- [x] Merge, cluster, and run the read-only graph integrity diagnostic.
- [x] Label communities and generate the report, JSON graph, and aggregated HTML visualization.
- [x] Run the large-corpus token-reduction benchmark and verify every generated artifact.
- [x] Review whether the resulting map reveals architecture facts that belong in `ARCHITECTURE.md`.
- [x] Review the final diff, document results below, commit, push, and remove temporary extraction files.

### Review

**What shipped.** `graphify-out/` now contains the complete repository graph:
8,174 unique nodes, 17,497 undirected edges, 357 human-named communities, a
91 KiB audit report, and a 287 KiB community-aggregated HTML explorer. The
manifest stamps all 756 supported files (604 code, 104 documents, 48 images),
and the semantic cache retains all 152 non-code extractions for incremental
updates. `ARCHITECTURE.md` records the generated map and its non-runtime role.

**Integrity.** Every document and image is represented. All 69 size-aware
semantic fragments parsed, used the allowed schema after normalization, and
resolved every edge/hyperedge endpoint; the semantic layer has no duplicate or
dangling edges. Raw AST extraction reported 781 unresolved external/import
endpoints, 388 exact duplicate edges, and 658 same-endpoint collapses. The
final Graphify build excludes/collapses those inputs and validates at 8,174
nodes and 17,497 edges. Provider token cost is recorded as zero because
semantic extraction used in-session workers rather than a metered Graphify API
backend.

**Verification.** The token benchmark reports a 53.4x average context reduction
(~544,933 naive corpus tokens versus ~10,203 tokens per graph query). Playwright
loaded the aggregated explorer, selected `Interactive Chart Workspace` through
search, verified its 50-neighbor detail panel, toggled and restored its
community filter, and found no devtools warnings or errors. Temporary chunk,
analysis, build-script, and local-server artifacts were removed. The independent
artifact review found no integrity defects or credentials; machine-local
Graphify root/interpreter guards remain ignored rather than entering Git.

---

# Cold intraday chart loading and non-JSON failure recovery (2026-09-03)

The production recording shows MU daily loading quickly while 5m/15m/30m waits
5–23 seconds, sometimes returns an empty pane, and sometimes displays an HTML
doctype JSON parse error. A small live tail can arrive before the wider opening
window, after which history fills page by page. The deployment had restarted the
app and market-data containers 21 minutes earlier, exposing this cold-series path.

## Plan and checklist

- [x] Trace the opening HTTP request, pre-hydration replay, stock SSE tail,
      confirmation repair, market-data gap fill, provider deadlines, and pane
      error ownership.
- [x] Verify the production release, restart timing, health state, current API
      timings, and browser behavior; establish that the incident is
      intraday/cold-path specific rather than a browser freeze.
- [x] Add an explicit partial-bootstrap contract from the opening chart request
      through the stock route to the lake. When canonical database or snapshot
      rows exist, paint them immediately as unconfirmed instead of waiting for
      missing history.
- [x] Keep correctness and eventual completeness: start one full background
      refresh for a partial response, keep confirmation authoritative, and do
      not let the stream's 10-row tail suppress a wider cold bootstrap.
- [x] Size the cold stock confirmation repair to the pane's actual opening/history
      need so it can share the opening refresh instead of always launching an
      unrelated 1,000-row bootstrap.
- [x] Parse market-data responses by status and content type so an HTML
      proxy/runtime response becomes a stable, actionable error rather than an
      exposed JSON syntax exception.
- [x] Prevent stale blocking overlays after candles arrive: successful canonical
      or history data must clear an older error, and an error must not cover a
      non-empty chart.
- [x] Add focused unit and route coverage for partial snapshot/database paint,
      background full refresh, confirmation isolation/coalescing, non-JSON
      responses, and stale-error presentation.
- [x] Update `ARCHITECTURE.md` with the two-stage stock bootstrap contract and
      request ownership.
- [x] Run focused suites, full app and market-data tests, TypeScript, lint,
      production build, Playwright cold-load and timeframe-switch checks, and
      browser developer-log inspection.
- [x] Review only task-owned changes, remove temporary browser/test artifacts,
      commit, push, and leave both worktrees clean.

## Review

The delay was a cold intraday data-path problem, not an image upload, browser
memory, or server RAM problem. After the deployment restart, an intraday series
could already have canonical rows in Postgres while still missing part of its
requested opening window. The lake waited for the upstream provider to fill the
missing range before returning those existing rows. At the same time the pane
started differently sized 300-row opening, 10-row SSE, and 1,000-row confirmation
requests, so request deduplication could not combine the expensive work. The raw
HTML error in the recording was a non-JSON proxy/runtime response parsed unconditionally as
JSON, and the resulting error could remain over a chart after candles arrived.

Stock opening requests now opt into `partial=true`. Canonical Redis or Postgres
rows paint immediately as degraded and unconfirmed while one matching full refresh
continues in the background. Confirmation and historical pagination stay
authoritative, the SSE 10-row bootstrap cannot claim wider coverage, and partial
results do not overwrite the shared snapshot cache. Confirmation reuses the
pane's opening or loaded depth, capped at 1,000, so the common 300-row opening and
repair share the same full refresh. The client converts non-JSON failures into a
stable status error, successful data clears older errors, and an error cannot hide
a non-empty chart.

Verification passed: 76 focused candle tests, 17 stock-route tests, 24 gap-fill
tests, the full app test chain, and the full market-data suite (287 passed, 1
skipped). Root TypeScript, both production builds, and targeted lint for every
changed production app file passed. Repository-wide lint still reports the same
108 pre-existing errors in unrelated middleware and scanner-core files. Browser
verification passed the complete six-test deep-link suite, the two focused cold
load/error cases, the 30-minute stock timeframe switch, and the scroll-triggered
history page, with console and page-error inspection in the cold-load coverage.
The July stock test's eager 4,200-bar expectation was updated to the current
August 29 on-demand history contract; the dedicated scroll test proves pagination
still works. Final diff review found no remaining correctness or scope issue.

---

# Empty live-bootstrap recovery follow-up (2026-09-03)

## Goal

Prevent a successful zero-candle provider response from freezing the same cold
stock opening request behind the general one-hour fetch-window cooldown. Keep
cross-replica request coalescing and separate 10-row SSE / wider pane claim
identities intact.

## Plan and checklist

- [x] Bound empty live-bootstrap evidence to the existing ten-second relay/claim
      cadence while retaining the one-hour cooldown for historical ranges and
      existing per-bucket populated-tail refresh.
- [x] Add regression coverage proving an identical zero-candle bootstrap retries
      after the next eligible live bucket, but not concurrently or within the
      same bucket.
- [x] Preserve distinct narrow SSE and wide pane bootstrap ownership.
- [x] Correct incident documentation so the recording establishes a non-JSON
      response without attributing its exact status or the emitting proxy layer.
- [x] Update `ARCHITECTURE.md` with the short-lived negative-evidence contract.
- [x] Run focused and full market-data tests, TypeScript, build, and browser cold
      opening recovery checks.
- [x] Review the final diff, remove test artifacts, commit, push, and leave both
      worktrees clean.

## Review

Successful zero-candle live bootstrap evidence now uses the ten-second tail
refresh cooldown instead of the general one-hour fetch-window cooldown. Duplicate
waiters still observe the completed claim, historical empty windows retain the
one-hour rule, and 10-row SSE and wider pane requests keep distinct stable claim
identities.

The regression starts with successful empty Yahoo responses, proves concurrent
duplicate and wider requests make only two upstream calls, proves an immediate
retry stays suppressed, then advances well under one hour and verifies the same
request recovers when the provider returns a candle. Verification passed the
24-test focused gap-fill suite, the full market-data suite (287 passed, 1 skipped),
the market-data production build, root TypeScript, formatting, and all six
Playwright deep-link cases with console and page-error inspection.


---

# Empty live-bootstrap post-review hardening (2026-09-03)

## Goal

Close the stale-evidence waiter race found in review, validate that MU 5m/15m
are supported by the current provider path, and decide whether permanent empty
series need a shared retry ceiling before release.

## Plan and checklist

- [x] Trace the new-bucket owner/duplicate waiter race against persisted claim
      timestamps.
- [x] Align duplicate bootstrap waiters with the short live evidence horizon.
- [x] Extend the regression so concurrent recovery requests both receive the
      owner's newly persisted candle.
- [x] Query MU 5m/15m through the real service adapter.
- [x] Evaluate a bounded cross-request backoff for permanently empty live series.
- [x] Update `ARCHITECTURE.md` with the waiter evidence contract.
- [x] Run focused/full tests, TypeScript, build, and Playwright browser checks.
- [x] Review, commit with rationale, push, and leave both worktrees clean.

## Review

The duplicate waiter now uses the same ten-second evidence horizon as the outer
empty-bootstrap gate. A completion rejected as stale by the outer gate can no
longer release a duplicate while the new bucket owner is still fetching. The
regression launches two identical recovery requests and proves both receive the
owner's candle while only one new upstream call runs.

MU 5m and 15m are supported: the real Yahoo service path returned 313 and 339
bars respectively. A separate exact 10-row stream replay returned zero before
the regular session because its padded windows cover only five and fifteen hours;
that narrow empty is expected, while the independent 300-row pane request should
still return prior-session history. The production SSH target timed out, so the
incident's `-10` versus `-300` evidence rows could not be inspected directly.

A permanently empty SSE identity can still make six logical lake fetches per
minute. Claims coalesce identical viewers and replicas, but the risk scales with
distinct symbols and intervals. Before a busy public rollout, add shared adaptive
backoff on the provider-keyed fetch-window row (10s, 30s, 2m, then 10m; reset on
success). This needs a small schema change to preserve atomic cross-replica
behavior and request-shape isolation, so it remains a separate capacity change.

Verification passed the focused 24-test gap-fill suite, the full market-data
suite (287 passed, 1 skipped), the market-data build, root TypeScript, and all six
Playwright deep-link cases with console and page-error inspection.

---

# Reduce VM deployment latency (2026-09-03)

Goal: shorten ordinary production VM deployments without weakening the existing
database ordering, service health gates, immutable image release, blue-green
cutover, rollback, or SSE drain guarantees.

## Investigation

- [x] Inspect the VM and Kubernetes workflows, Docker build boundaries, release
      script, migration runner, and existing deployment tests.
- [x] Measure recent successful Actions runs and isolate build time from the VM
      release stages.
- [x] Verify whether clearing the build or VM image cache would address the
      observed delay.

**Clearing caches would make this worse, not better.** The build job is fast
*because* the Actions caches are working (run 33749850188): app 1m50s,
market-data 28s, scanner 9s, python-runner 10s — about 3 minutes total. Recent
end-to-end deploys run 15–22 minutes, split into a 3–9.5 minute build and a
6.5–12 minute VM release. The VM release is the addressable half.

Measured breakdown of an app-only release (run 33731511003, PR #331, which
touched only `app/procharts/**` and `design/**`):

| Stage | Duration |
| --- | --- |
| pre-market-data migrations, all 27 files replayed | 56s |
| market-data pull (15s) + recreate + health gate | 57s |
| post-market-data migration | 13s |
| scanner pull (18s) + recreate + health gate | 62s |
| app pull + start slot + readiness gate | 60s |
| blue/green drain (90s) + stop | 97s |
| prune + final probe | 25s |
| **Total** | **6m10s** |

That release replayed 27 unchanged migrations and recreated market-data and
scanner although no file under `services/market-data`, `services/scanner`,
`packages/proscript`, or `packages/scanner-core` had changed. The service
Dockerfiles are already correctly scoped — they `COPY` per-service paths rather
than the whole repo — which is why those pulls took only 15s and 18s: the layers
were byte-identical and already local. Only the recreate and health-gate work was
wasted.

## Plan and checklist

- [x] Add deterministic fingerprints for the migration set and each service's
      complete build/runtime inputs.
- [x] On a normal release of the checked-out commit, skip an unchanged migration
      set and reuse unchanged market-data/scanner containers only after their
      full health probes pass.
- [x] Preserve explicit force/disable controls and make a source/tag mismatch
      take the conservative full-deploy path.
- [x] Add focused regression coverage for the fast path, unhealthy-service
      fallback, forced path, and the rollback-shaped tag mismatch.
- [x] Update `ARCHITECTURE.md` with the release fingerprint and cache policy.
- [x] Run the deployment tests and static checks; remove temporary artifacts.
- [x] Review the final diff, record measured/expected behavior below, commit and
      push.

## Review

`infra/supabase/scripts/supabase.sh` records a per-phase migration fingerprint in
`procharting_internal.migration_phase_fingerprints`, hashed over the SQL selected
for the phase plus the runner script itself, and skips a phase whose fingerprint
already matches. `scripts/deploy-vm.sh` reuses a running market-data or scanner
container only when its Compose config-hash matches the rendered config, a
content signature of its image equals the release target's, and the service still
passes its real behavior probe.

Two defects in the in-flight work were found and fixed while finishing it:

1. **A failed migration could have poisoned the ledger permanently.** The
   migration loop relied on ambient `set -e`, which is suppressed whenever the
   function runs inside a condition context. Under the old always-replay
   behavior that was harmless — a missed failure self-healed on the next deploy.
   With a skip-ledger it was not: the loop would fall through, the fingerprint
   would be recorded, and that migration would never run again. Each migration
   and the PostgREST schema reload are now checked explicitly and the phase
   returns non-zero without recording. The suite's own "Expected a failed
   migration file to fail the phase" case was failing on this before the fix.
2. Three lines in `main()` had been re-indented for no reason; reverted.

An earlier draft of this entry claimed roughly five minutes of repeated
migrations and more than ten minutes of unrelated service pulls. The run logs do
not support either figure; the measured table above replaces them.

Rollback needs no fingerprint invalidation, contrary to the original plan item.
`rollback-vm.sh` re-enters the deploy script with an older tag while the checkout
stays on `HEAD`, and `release_tag_matches_checkout` refuses reuse on that
mismatch, so a rollback takes the full path. Service reuse reads the live
container rather than stored state, so there is no cached decision to invalidate;
a regression test now pins that property instead of adding machinery for it.

Verification: `deploy-vm`, `supabase-migrations`, `setup-vm-caddy`, and
`caddy-routing` suites all pass (the deploy-vm suite failed before the migration
fix). The new coverage was mutation-tested — disabling the reuse path, removing
the tag/checkout guard, and removing the schema-reload guard each turn the suite
red, so the tests exercise the behavior rather than passing vacuously.

Expected effect, app-only release: 6m10s → ~3m35s (69s of migrations, ~42s of
market-data recreate, ~44s of scanner recreate). Service-touching releases still
save the migration replay, which today is ~60s and grows with every migration
added. The first release after this lands deliberately replays every migration
once, because the fingerprint hashes the runner script this change edits; the
release after that should print
`Supabase pre-market-data migrations unchanged; already applied.`

Not pursued, by decision: prefetching the app image concurrently with the earlier
stages, and revisiting the 90-second SSE drain.

# VM 102 fast container-storage migration (2026-09-04)

## Goal

Move Docker 29's persistent state from the nearly full 30 GiB root filesystem to VM 102's
NVMe-backed 50 GiB `scsi2` disk. Preserve the standard `/var/lib/docker` and
`/var/lib/containerd` paths, keep PostgreSQL and Supabase uploads on the 1.59 TiB capacity disk,
and prevent either guest filesystem or Proxmox thin-pool exhaustion.

## Plan and checklist

- [x] Revalidate Proxmox `local-lvm`, VM 102 disk configuration, guest `/dev/sdc` identity,
      current mounts, Docker/containerd state, and available capacity immediately before writes.
- [x] Establish rollback protection: application-aware PostgreSQL backup, current configuration
      inventory, and preserved original container stores; verify the available backup target.
- [x] Install and activate `qemu-guest-agent`, then verify host-to-guest communication.
- [x] Increase the Proxmox NVMe thin-pool safety margin and enable the correct `discard`/SSD hints
      for VM 102 `scsi2`; verify pool data and metadata utilization before continuing.
- [x] Create a whole-disk LVM PV/VG on the confirmed `scsi2` device, a 24 GiB ext4 container
      runtime LV, and retain the remaining VG extents as an explicit growth guardrail.
- [x] Mount the new filesystem at `/srv/container-runtime` and pre-seed Docker and containerd
      state with ownership, ACLs, xattrs, hard links, and sparse allocation preserved.
- [x] During the maintenance window, stop containers and both daemons, run the final synchronized
      copy, activate fail-closed bind mounts at both standard paths, and restart the stack.
- [x] Validate mount identity, service ordering, Docker inventory, all application health checks,
      database/upload placement, root relief, guest capacity, and Proxmox thin-pool headroom.
- [x] Perform one controlled VM reboot and repeat the mount, service, application, and storage
      checks before removing the original root-resident container trees.
- [x] Remove the two exact root-resident rollback trees at idle I/O priority after the reboot and
      independent health gate; retain the verified off-VM backup.
- [x] Update `ARCHITECTURE.md`, record the completed migration and rollback details below, then
      commit, push, and leave the worktree clean.

## Review

- Completed the VM 102 cutover to the NVMe-backed 50 GiB `scsi2` disk. The stable device ID is
  `/dev/disk/by-id/scsi-0QEMU_QEMU_HARDDISK_drive-scsi2`; `vg_fast/container_runtime` is a
  24 GiB ext4 LV with UUID `d31401ab-42d8-428a-b528-db764ef1e8f1`, mounted at
  `/srv/container-runtime`. Bind mounts keep `/var/lib/containerd` and `/var/lib/docker` at their
  standard paths, and `RequiresMountsFor` guards prevent either daemon from starting without the
  new filesystem.
- Preserved database and Supabase upload storage on `/dev/sdb1`. The remaining 26 GiB in
  `vg_fast` is intentionally unallocated for measured growth. VM `scsi2` exposes SSD and discard
  hints; the enabled trim timer and a controlled post-cutover trim released 10.7 GiB.
- Created and checksum-verified the independent backup at
  `/Users/olegrabinovich/Backups/procharts-vm102-pre-fastdisk-20260904`. It contains the PostgreSQL
  dump with 885 restore-list entries, `_supabase` dump, globals, protected runtime environment,
  guest/Proxmox configuration, and Docker/containerd inventories. Backup files are mode `0600`
  under a mode `0700` directory.
- Completed the stopped-daemon final synchronization, verified two zero-difference dry runs,
  restarted all services, and passed a controlled VM reboot. All 15 containers are running with
  zero unhealthy; PostgreSQL accepts connections; `/api/health` is `ok` at SHA
  `c7b452efe6d0e0071d2a4b350d09ed71eec6ccbe`; `/api/ready` is `ready` with market-data,
  scanner, and Supabase healthy.
- After the reboot and an independent pre-removal gate, deleted only
  `/var/lib/containerd.pre-fastdisk-20260904` and `/var/lib/docker.pre-fastdisk-20260904` at idle
  I/O priority. Root usage fell from 92% (2.4 GiB free) to 47% (16 GiB free), while the runtime
  filesystem is 55% used with 11 GiB free and 27% inode use. The off-VM backup remains the
  rollback source.
- Proxmox `pve/data` is monitored at 80.30% data and 4.02% metadata after trim, below the 85%
  autoextend threshold. The pool is 155.23 GiB, the host VG retains 2 GiB free, and autoextension
  is configured at 1%; ongoing pool-capacity monitoring remains required.
- Production Playwright/DevTools smoke passed against `https://procharts.thefiscalwire.com`:
  health/readiness and the 12,690-symbol universe probe passed; BTCUSDT rendered 300 candles;
  signed-out symbol change reached ETHBTC with 1,000 candles and a live 1339 x 851 chart; page
  exceptions, console errors, same-origin request failures, and same-origin HTTP errors were all
  zero.
- Two command-wrapper anomalies did not affect the migration: the first dump-list sample ended
  with SIGPIPE after `pg_restore --list`, and the cutover wrapper's final multi-target `findmnt`
  report exited 1. Corrected validation commands and the complete independent post-check passed.

# ai-dev-os TypeScript rule set as a vendored submodule (2026-09-04)

## Goal

Adopt the external rule set at github.com/yunbow/ai-dev-os-rules-typescript without letting it
contradict the project's actual stack. The repo encodes one specific Next.js stack — NextAuth,
Prisma/SQLite, React Hook Form, Zod, next-intl, Pino, Vercel, Server-Actions-only with an explicit
ban on global state stores — while ProCharting runs Supabase, Zustand, Nextra, `node:test`/`tsx`
plus Playwright, and a self-hosted blue-green VM/Kubernetes release. Take the 13 files that hold
under our constraints, and record why the other 72 do not.

## Plan and checklist

- [x] Audit all 85 files in the upstream repo against this codebase and classify each as safe,
      safe-after-edits, or conflicting, with the conflicting project file and line identified.
- [x] Add the rule set at `docs/ai-dev-os` as a git submodule, pinned by SHA (upstream publishes
      no tags), rather than copying files into the tree.
- [x] Write `docs/guidelines.md` as the single pointer file: precedence order, the 13 referenced
      files with per-section "in force / not in force" scope, the project facts that override the
      submodule, and the deliberately unreferenced list.
- [x] Verify every referenced path resolves at the pinned SHA and every cited project path exists.
- [ ] Add the one-line pointer to `CLAUDE.md` / `AGENTS.md` — blocked pending the owner's
      permission, since those files forbid modification without it.

## Review

- `docs/ai-dev-os` is a submodule pinned at `312ab6f`. Nothing from it was copied into the tree,
  so `git submodule update --remote` plus a diff review is the whole update path.
- `docs/guidelines.md` (81 lines) puts 13 files in force: `common/{ai-coding, code, comment-format,
  naming, security, error-handling, performance, cors, rate-limiting}.md`,
  `frameworks/nextjs/{routing, build, ui}.md`, and `frameworks/nodejs-cli/mcp-server.md`. Each row
  names the sections that do not apply, so no rule is adopted whole where part of it assumes
  Prisma, NextAuth, Vercel, or the ActionResult architecture.
- Sections excluded by name: `code.md` §4 (Prettier — `.prettierrc` stays authoritative), §3.2 and
  §7.1/§7.4; `comment-format.md` §1 (the native-language comment layer) and §5;
  `naming.md` §2/§3/§6/§9; `cors.md` §3 `VERCEL_URL`; `rate-limiting.md` §7.2 Upstash;
  `performance.md` §3 CDN; `build.md` §1.4 Vercel; and anything in `ui.md` that contradicts
  `design/DESIGN.md`.
- The most load-bearing exclusion is `frameworks/nextjs/state.md`, which bans Zustand at line 16
  and client-side `fetch()` at line 12. Both are core to the chart, so that file is not referenced
  and the override is recorded explicitly.
- `templates/nextjs/submodule-setup.sh` is flagged never-run: in this repo it would create a root
  `eslint.config.mjs` (flat config against ESLint 8), a root `prettier.config.js` that contradicts
  `.prettierrc` and uses `module.exports` under `"type": "module"`, a stray root
  `postcss.config.mjs`, and three `.claude/skills/` whose commands assume npm, `src/`, and Prisma.
- No application code, config, or dependency was touched. `.gitmodules`, `docs/ai-dev-os`,
  `docs/guidelines.md`, and this entry are the entire change.

## CLAUDE.md / docs/guidelines.md compliance audit and remediation (2026-09-04)

Audit of the 383 non-test source files plus all 34 API routes, `middleware.ts`, the Supabase
migrations, CI, and the design system against `docs/guidelines.md`'s 13 in-force rule files,
`design/DESIGN.md`, and the `vercel-react-best-practices` skill. Full findings with file:line
evidence live in the audit plan; this is the execution checklist.

Headline: the codebase is clean where something enforces a rule (0 `as any` in 383 files,
0 arbitrary Tailwind colors, 0 unnamed buttons, SSRF clean, admin authz airtight) and drifts
where nothing does.

### Step 1 - Security (externally reachable first)

- [x] `/admin/logout` is POST-only. The `GET` export was a CSRF-over-GET hole; the only caller
      is the admin shell's `<form method="post">`, so removing it changes no behaviour.
- [x] `/api/ready` no longer echoes `error.message`. The raw message embeds the internal target
      (`connect ECONNREFUSED 10.0.0.4:8000`) and the route is reachable from the public Ingress.
      Replaced with `classifyProbeFailure`, a stable category map that keeps the blue-green
      deploy gate's diagnostics useful without disclosing topology.
- [x] `/api/indicators` verifies the bearer before compiling. `compileProScriptIndicator` runs
      attacker-supplied source and previously sat above the `auth.getUser` call, so presence of
      any `Authorization` header was enough to trigger a full compile.
- [x] `/api/user-tracking` resolves the client IP through `lib/trusted-client-address.ts`
      instead of walking `cf-connecting-ip` / `x-forwarded-for` / `x-real-ip`. The old chain let
      a caller choose the value stored as their own `login_ip_address`, which is the field
      suspicious-login review reads. An unconfigured trusted-header contract now records null
      rather than an attacker-chosen address.
- [x] Widened security headers beyond `/auth/*`. Split the header set: `applyBaselineSecurityHeaders`
      (X-Frame-Options DENY, Referrer-Policy, nosniff, Permissions-Policy, HSTS) now applies
      app-wide; the strict CSP stays on `/auth/*` because `default-src 'self'` would break the
      chart's direct Binance/Bybit WebSockets and Google Tag Manager. `no-store` stays scoped to
      `/admin` so product and API caching is untouched. Verified by curl on 6 paths + a live
      chart render.
- [x] Rate-limited `/api/backtester/proscript-screen`, `/api/mcp` and `/api/stocks/stream` via a
      new `lib/anonymous-rate-limit.ts` over the existing Redis-backed `distributedAdmission`.
      Emits `X-RateLimit-Limit` / `X-RateLimit-Reset` / `Retry-After`; `X-RateLimit-Remaining` is
      deliberately omitted because `AdmissionResult` reports only acquired/denied/unavailable and
      a fabricated count is worse than an absent header.

      The trap worth remembering: `trustedClientAddress` returns `unknown` unless
      `BACKTESTER_TRUSTED_CLIENT_IP_HEADER` is set, and the compose/VM path leaves it unset, so a
      "per-IP" cap silently becomes global. A 6-connection cap on `/api/stocks/stream` would then
      have cut the chart off for the entire site. Every call site now declares
      `whenAddressUnknown`: `'admit'` for the SSE stream (a shared bucket there is an outage, not
      a protection), `'share-bucket'` for the two compute endpoints (bounding total load is the
      point). Verified both ways against a dev server.
- [ ] Close the `/api/backtester/runs/[id]/export/[format]` unauthenticated download path

### Step 2 - Make the rules enforceable (config only)

- [x] **CORRECTION to the audit.** The audit claimed `packages/proscript` + `packages/scanner-core`
      (~7,900 lines) were "never typechecked". That was wrong, and I proved it wrong by probe
      rather than by reading config: inserting a deliberate type error shows `app/procharts`'s
      program catches the files it imports directly (query.ts, indicators.ts, ...), and
      `services/scanner`'s build -- which CI runs -- catches `index.ts` and `version.ts`. All of
      it is typechecked; nothing was uncovered.

      What was real is narrower: no tsconfig *included* those two files, so ESLint's type-aware
      parser could not parse `scanner-core/src/{index,version}.ts` at all (2 fatal errors). Added
      a tooling-only `tsconfig.json` to each package -- `noEmit`, no `package.json`, so the build
      model is untouched -- mirroring `services/scanner/tsconfig.json`'s options, which is the
      bar these files already meet, rather than the root's stricter set. Both fatals cleared.
- [x] Installed `eslint-plugin-import`; added `import/order` and `eqeqeq` to the root config
      per code.md 3.1/3.3.
- [x] `app/procharts/.eslintrc.cjs` now mirrors the mandated rules (`no-explicit-any`, `eqeqeq`,
      `import/order`, `no-console`, `no-unused-vars`) instead of silently omitting them. Kept as
      its own root config rather than extending the root one: the root config is type-aware
      across every package and pointing it at these ~440 files made a full run prohibitively
      slow. `no-non-null-assertion` is `warn`, not `error` -- there are ~240 existing `!` uses,
      134 in ChartWorkspace.tsx, so erroring would make the app unlintable in one step.
- [x] Widened the `lint` script to cover `services/*/src` and `app/procharts/components`.
      Coverage went 342 -> 383 files.
- [x] `git rm --cached` on the 8 stale `.playwright-mcp/*.yml` files (CLAUDE.md rule 17). Kept
      on disk; `.gitignore:47` keeps them out from here.
- [x] Ran `eslint --fix` over the widened set: 39 files, mostly removing `!` assertions that
      TypeScript's own narrowing already proves redundant. Cleared 6 unused imports, 2 import
      order violations. One `prefer-const` is suppressed with a reason -- `timeout` in
      python-runner.ts is assigned once but a closure references it before that point.

### Still open after this pass

`pnpm lint` reports **228 errors**, so the CI escape at `.github/workflows/ci.yml:145` stays for
now. 155 of them are `explicit-function-return-type`, which is a *project* rule, not one
code.md 3.1 mandates -- clearing it means annotating 155 functions and is its own task. Most of
the rest are `no-unsafe-*` in `services/`, newly visible because services were never linted
before. Two findings worth a real look rather than a mechanical fix:
`services/scanner/src/leader-lock.ts:187` (`no-unsafe-finally` -- a throw in a finally block can
swallow the original error) and `services/market-data/src/server.ts:801`
(`no-misused-promises`).

### Deferred with reasons

- Backtester IDOR: `strategy_backtest_runs` has no `user_id` column, so ownership cannot be
  checked at all. Needs a migration + backfill - its own change, not a compliance pass.
- The mandated `{ error: { code, message } }` response shape is a breaking API change for any
  client reading `body.error` as a string. Needs a deliberate cutover.
- 192 non-ASCII JSDoc lines, 169 of them just the em dash. Cheaper to amend the rule than to
  churn 83 files.

### Verification of Steps 1-2 (2026-09-04)

Full Playwright suite with the four commits applied: **275 tests, 250 passed / 24 failed /
1 skipped** (13.6m). True baseline at commit `655182c`, before any of this work, run over the
same 10 affected spec files: **24 failed / 131 passed** (9.1m).

Diffed by test name, not count: **0 regressions, 0 fixes, all 24 failures identical.** The
middleware matcher now runs on every request path, so this was the change most likely to break
something unrelated; it did not.

Method note worth keeping. The first baseline attempt was invalid and briefly produced a
confident "zero regressions" that meant nothing: everything had already been committed, so
`git stash -q -u` had nothing to save, created no stash, and the "baseline" run executed the
changed code. Both runs agreed perfectly, which looked like proof. The valid method against
committed work is `git checkout <parent-sha>`, run, `git checkout <branch>` — and then grep the
tree for a symbol the change introduced to confirm you actually moved. Recorded in the
`e2e-baseline-15-failures` memory, whose own advice was the source of the mistake.

Other suites: app tsc clean (1 pre-existing `mdx/types` error in `mdx-components.tsx`);
`services/scanner`, `services/market-data` and `packages` typecheck at 0; scanner 99 tests,
market-data 287, packages 10 all pass; app unit suite 130 pass / 1 fail, that failure being a
missing `client-only` module reproduced on the clean tree.

### Step 4 - UI fallbacks and accessibility (2026-09-04)

**Accessibility.** Two corrections to the audit first: it claimed four `role="button"` divs
lacked keyboard handlers, but three already had them, and it treated the two
`watchlist-page.tsx` scrims as missing handlers when a backdrop must not be a tab stop at all.
The real findings were narrower and different:

- [x] `widgetbar-object-tree.tsx:68` was the one genuinely keyboard-inoperable row -- `role="button"`
      and `tabIndex={0}` with no Enter/Space handler. Added, matching the pattern already used in
      `drawing-tool-menu-items`, `ScannerResultsTable` and `watchlist-dialogs`.
- [x] The watchlist and watchlist-settings menus had **no Escape at all**. `watchlistMenuOpen` /
      `watchlistSettingsMenuOpen` are ChartWorkspace state that its `base` Escape sweep never
      clears, so the only dismissal was clicking the scrim. Both now register `popup`-rank
      dismiss layers. Verified live in a signed-in session: menu closes on Escape **and the armed
      drawing tool survives**, which is the whole point of the priority split.
- [x] `replay-dialogs.tsx` -- both `aria-modal` dialogs now on the shared dismiss stack at `modal`
      rank. All `bar-replay` specs pass.

**Loading.** `/scanner` and `/backtester` mount the existing `WorkbenchShellSkeleton`. `/` stays
without one: a `loading.tsx` there shifts hydration timing enough to break ~11 chart specs.

**Error boundaries.** New UI, so it ran the full `design/WORKFLOW.md` flow rather than going
straight to app code: proposal -> drawn in `gallery/components/loading-states.html` -> reviewed
in both themes with Playwright -> promoted into `DESIGN.md` § States -> implemented -> parity
verified -> proposal deleted.

`route-error` is now the third member of § States. `empty-state` is dashed ("will fill in"),
`skeleton` is solid and sweeping ("arriving"), `route-error` is solid with `error-banner`'s
negative ink ("failed, and stays failed until the reader acts"). A 404 keeps the dashed card --
an absent page is not a failure. No new tokens.

Files: `app/{error,global-error,not-found}.tsx`, `app/{scanner,backtester,admin,auth}/error.tsx`,
all through `components/route-error-screen.tsx`.

The trap worth remembering: the semantic colour tokens (`--negative`, `--text-muted`,
`--border-strong`) are declared on `.chart-terminal`, **not** `:root`, because a custom property
substitutes in the scope where it is declared. A route-level screen rendered outside that class
resolves none of them and paints unstyled. `RouteErrorScreen` therefore wraps itself in
`.chart-terminal`, with no `data-theme` -- a boundary that renders *because something failed*
must not depend on reconstructing account layout state to look right.

**Verification.** Parity proven numerically, not by eye: the app's error card computes to
`bg: color(srgb 0.980392 0.498039 0.666667 / 0.06)` and
`border: solid color(srgb 0.952697 0.549565 0.698226 / 0.538431)` -- byte-identical to the
gallery. The 404's dashed `rgba(207, 207, 219, 0.16)` likewise matches the gallery's
`empty-state`. Grep gate clean: no raw colours added to app CSS.

Seven affected e2e specs, diffed by name against the `655182c` baseline: **16 of 16 failures
identical, 0 regressions, 0 fixes.** One test (`backtester.spec.ts:834`) failed on the first
combined run and then passed isolated, passed in its own full spec file, and passed on an
identical re-run -- flaky under parallel load, 3 of 4, not a regression.

### Found in passing, not fixed

`BacktesterClient.tsx:951` and `BacktesterResults.tsx:62` both render a button whose accessible
name is exactly "Choose symbols", and both can be present at once (the toolbar one disabled, the
empty-state one live). That is what tripped Playwright's strict mode, but it is a real a11y
ambiguity too -- a screen-reader user hears the same name twice with no way to tell them apart.
Not fixed here: the e2e suite targets both by name, so renaming needs its own change and its own
verification.

### Step 5 - code.md 2.4 exhaustive checks (2026-09-04)

Nine switches made exhaustive, plus one root-cause type fix. The plan said "28 switch
statements, mechanical"; it is neither 28 nor mechanical, and the difference matters.

**Made exhaustive:**

- [x] `packages/proscript/src/index.ts:1450` `expression.kind`. Its `default` was really
      `case 'call'` -- TypeScript narrowed to it, so a 13th Expression kind would have fallen
      into the call handler and crashed on `expression.fn` rather than failing the build. Now a
      real case with a throwing guard: the parser builds this AST in the same module, so an
      unknown kind is a programming error, not untrusted input.
- [x] `packages/core/src/renderer-factory.ts:252` and `packages/webgl/src/renderer.ts:209`
      `series.type`. **These found a real gap.** `SeriesType` has seven members; the canvas
      renderer painted five and the GL renderer three, with no `default` at either -- so
      `heikinashi` and `renko` silently drew nothing, and there is no painter for them anywhere
      in `packages/`. The unpainted types are now listed explicitly with the reason.
- [x] Root cause behind that: `RenderableSeries.type` in `packages/types/src/renderer.ts` was
      `string`, not `SeriesType`, so no exhaustiveness was possible at all. Tightened. Blast
      radius was zero -- all packages still typecheck.
- [x] `packages/scanner-core/src/indicators.ts:269` `IndicatorSource`
- [x] `app/procharts/features/backtester/resultPresentation.ts` x2 (`run.state`, row `status`)
- [x] `app/procharts/features/chart/lib/price-scale.ts` x2 (`PriceScaleMode`) -- `regular` was
      the `default`, so a new mode would have been silently drawn on the linear scale
- [x] `app/procharts/features/chart/components/ChartWorkspace.tsx:16903` `chartStyle`. All 20
      ChartStyle members were already handled, but `default` sat alongside `candles`, so a 21st
      style would have silently painted candles. This is the "E2E never switches chart style"
      blind spot recorded in memory -- now a build error instead.

**Throw vs graceful.** Only the ProScript one throws. Everywhere else the discriminant is
restored from persisted layouts, indicator settings or an API response, so the guard gives
compile-time exhaustiveness (`const unhandled: never = x; void unhandled;`) while the runtime
keeps its existing safe fallback. A `never` assignment is compile-time; a `throw` in the same
default is runtime, and turning a stale persisted value into a crash would be a worse bug than
the one the rule prevents.

**Deliberately skipped, with reason.** Not every `switch` is a 2.4 candidate:

- String/number switches -- `api.ts:459,568` (`value.toLowerCase()`), `header-misc-dialogs.tsx:98`
  (`event.key`), `ready/route.ts:43`. The rule excludes these.
- `packages/webgpu/src/shaders/decimation.ts:95` is WGSL inside a template string, not TypeScript.
- **Large-id-space lookups with a legitimate catch-all**: `ChartWorkspace.tsx:1037`
  (`DrawingToolId`, **80 members**, 9 fib cases + default) and `lib/indicators.ts:280,3249`
  (`IndicatorFormula`, 94 cases + `default: return { lines: [] }`). Enumerating 80 or 95 cases to
  satisfy a guard would be pure churn and would make the code worse. 2.4 targets discriminated
  unions where every case must be handled, not id lookups where the default is the design.

**Verified.** packages, app, services/scanner and services/market-data all typecheck at 0 errors.
Proved the guard actually works rather than assuming: adding a 13th Expression kind produced
`TS2322: Type '{ kind: "probe13"; ... }' is not assignable to type 'never'`, then reverted.
Tests: packages 10, scanner 99, market-data 287, app unit suite unchanged at 1 pre-existing
failure; `test:indicators` passes all 115,109 checks. E2E over the same seven specs, diffed by
name against the `655182c` baseline: **16 of 16 identical, 0 regressions, 0 fixes.**

Note on what that e2e run does *not* prove: per the `e2e-blind-spot-chart-styles` memory, the
suite never switches chart style, so it says nothing about the non-candle painters. The
`chartStyle` change is safe for a different reason -- it is textually behaviour-preserving. The
old `case 'candles': case 'heikin-ashi': default:` and the new split cases call
`drawCandleBodies(..., 'filled')` for exactly the same inputs; only the compile-time guard is
new.

### Conflict resolution with main (2026-09-04)

PR #341 was CONFLICTING. The conflict was confined to `CLAUDE.md` and `AGENTS.md`, and **none of
the ten commits on this branch touch either file** — the conflicting hunks were inherited from
`655182c`, the commit this branch was cut from, which never reached main. Resolved by taking
main's version of both verbatim. PR is now MERGEABLE.

Everything else merged silently: main's other two commits (#339, #340) were already contained in
this branch, and `docs/guidelines.md` kept this branch's newer version because main never
modified it after the merge base.

**One line restored, with the owner's explicit permission** (these files carry "don't change this
file without my permission"). `b2a9682` had replaced the `coding rules: docs/guidelines.md`
pointer with the vercel-react-best-practices line, which left `docs/guidelines.md` and the
`docs/ai-dev-os` submodule vendored in the repo with nothing referencing them — the 13 in-force
rule files were invisible to anything reading CLAUDE.md. The pointer is back, one line per file,
directly under the owner's vercel line; every other byte is theirs.

**Left alone, worth a decision:** CLAUDE.md now says "write the code itself base om this skill:
vercel-react-best-practices", while `docs/guidelines.md` places that skill at precedence #4 as
governing *how fast* code runs, with the 13 files governing *how it is written and where it
lives*. Those are mildly at odds. Not reinterpreted here — it is the owner's wording.

**CI note:** the `Build packages` job fails at step 3, "Install pnpm"
(`Cannot find module '../lib/cli.js'`), with every build/test/typecheck step skipped. It is the
only job using `pnpm/action-setup`; all npm-based jobs pass. Reproduced across two consecutive
runs, and not reproducible locally — `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm test`
and `pnpm typecheck:packages` all exit 0. Self-hosted runner flakiness, not the branch. If it
recurs, pinning pnpm through `packageManager` + corepack instead of the action's self-installer
would remove the failure mode.

### Step 6 - ChartWorkspace decomposition (2026-09-04)

`ChartWorkspace.tsx` went from **19,446 to 15,553 lines** across six commits, each a single
extraction with its own typecheck and lint gate. The largest function in the file dropped from
**1,691 lines to 609**, and component-level functions over the 30-line MUST from **91 to 78**.

Every move was mechanical and proven so: the extracted body was diffed against the original line
range with only the `export` prefixes (and, for the painter, a uniform two-space dedent) reversed.
Where that diff was not clean, the commit did not ship.

**Eight new modules, 4,215 lines, all pure and none importing React:**

| module | lines | what it owns |
| --- | --- | --- |
| `lib/painters/drawings.ts` | 1,823 | `paintDrawingsOnSurface` - every drawing tool, one painter |
| `lib/painters/fib-model.ts` | 599 | the fib render model and its hit test |
| `lib/painters/pattern-model.ts` | 303 | the harmonic-pattern and cycle model, same shape |
| `lib/drawing-geometry.ts` | 584 | screen-space point math, curve sampling, shape hit tests |
| `lib/drawing-tools.ts` | 499 | what each tool *is*: defaults, anchor counts, families, visibility |
| `lib/drawing-analytics.ts` | 292 | the candle math behind VWAP, volume profile, ghost feed, forecasts |
| `lib/drawing-anchors.ts` | 92 | anchor projection between logical index and wall-clock time |
| `data/timeframe-options.ts` | 23 | the timeframe list, needed by both the header and new drawings |

The painters land beside the existing `lib/painters/{candles,chrome,indicators,series,axis-badge}.ts`
and follow their `*PaintEnv` convention, so the drawing painter is now the fifth member of a family
rather than a special case buried in a component. The eight form a clean DAG - no import cycles.

**The one non-mechanical edit**, called out because it is the only place behaviour could have
changed: `paintDrawingsOnSurface` read `paneStatesRef.current[paneIndex]?.symbol ?? ''` out of
component scope. It now takes `paneSymbol` in its env. Both call sites already resolve that exact
pane and return early when it is missing, so `pane.symbol` is the same value - and the painter no
longer holds a React ref.

#### Verification

**Canvas pixel signatures, because a green e2e run proves nothing about painters.** The suite never
switches chart style and barely exercises the 80 drawing tools, so the painter was verified
directly: seed one drawing of every tool kind on a 10-column grid (so no tool can hide under a
neighbour's ink), hash every pixel of the chart canvas, compare across commits.

```
                  empty     defaults  decorated  distinct colours
baseline ea125d1  1f6d9aaa  33704228  53ebd2d3   1720 / 12234 / 21234
branch   50e7a78  1f6d9aaa  33704228  53ebd2d3   1720 / 12234 / 21234
```

Byte-identical on all three. Two validity gates ran first, because a hash that matches for the
wrong reason is worse than no hash: the drawing-free canvas had to hash the same twice (otherwise
the canvas is not deterministic and no comparison means anything), and the seeded canvas had to
differ from it - it does, 1,720 distinct colours against 12,234. `data-drawings-count` gated every
read at 80.

The harness lived at `tests/e2e/zz-painter-signature.spec.ts` and was deleted after use. It is a
verification instrument for this change, not a spec worth maintaining.

**Full Playwright suite, diffed by name against `ea125d1`:**

| | tests | passed | failed | skipped | wall |
| --- | --- | --- | --- | --- | --- |
| baseline `ea125d1` | 275 | 250 | 24 | 1 | 14.1m |
| branch `50e7a78` | 275 | 250 | 24 | 1 | 13.9m |

**24 of 24 failures identical by name. 0 regressions, 0 fixes.** Same 24 names as the Step 1-2
baseline, so nothing has drifted across the whole compliance pass.

Baseline measured by checking out `ea125d1` - never `git stash`, per the trap recorded in Step 1-2 -
and the checkout was confirmed to have actually moved by grepping for symbols this work introduced:
at the baseline `lib/painters/drawings.ts` does not exist and `paintDrawingsOnSurface` is still
inside a 19,446-line `ChartWorkspace.tsx`.

**Other suites.** App tsc clean apart from the pre-existing `mdx/types` error in
`mdx-components.tsx`; `typecheck:packages` at 0. Lint: zero new errors in any touched file, and 32
import specifiers that fell unused as their code left were removed with it. App unit suite 130 pass
/ 1 fail, that one being `tests/candle-response-authority.test.mts` and its missing `client-only`
module, which reproduces on a clean tree.

#### Not done, deliberately

The handoff listed two further items. Both are wrong to do *now*, and the measurements say why.

- **`memo()` on the leaf components.** `ChartStage` takes 98 identifier props. 60 of them are
  component-scope functions, and **all 60 get a fresh identity on every render** - the file has 335
  component-scope functions and 7 `useCallback`s. `memo(ChartStage)` would compare 98 props, find 60
  changed, and re-render anyway: pure added cost. The prerequisite is stable handlers, which means
  ~60 `useCallback`s with correct dependency arrays inside an 11,000-line component. That is its own
  change with its own verification, and it wants a profile to target rather than a blanket sweep.
- **Moving `useState` clusters into the Zustand store.** Still 114 atoms. The ones that could move
  cleanly went with the code that used them; what remains is read by handlers spread across the
  whole component, so no cluster moves without its readers. Decomposing those handlers comes first -
  the same prerequisite as above.

### Steps 7-8 - plan (2026-09-04)

Scoped by investigation, because the original audit plan did not survive into the repo. Two of the
three headline items changed shape once measured; both corrections are recorded below.

**Step 7a - design-system forks.** *The suspected fork is not one.* Both candidate families are
already documented and currently correct:

- The 18 `--wb-*` widgetbar tokens look like a fork - the dark theme aliases real tokens, the light
  theme hardcodes 17 raw colours. But `design/DESIGN.md` documents exactly that, deliberately:
  "`--wb-muted` ... is `{colors.text-muted}` in dark (`#bdb8c0`) and TradingView's own measured
  `#707070` in light - the alias the whole right bar uses, not an exception for this line", and "a
  light-theme parity check compares against `--wb-*`, not the raw tokens". Swapping them for app
  tokens would break the verified TradingView parity the widgetbar was built to hold. Leave alone.
- The 7 `--chart-*` canvas tokens live in `design/tokens.css` and not in the app because CSS custom
  properties cannot reach a canvas - the app paints from TypeScript constants. That *is* two sources
  of truth, and they agree today, but nothing says so.

- [x] Pin the canvas-chrome mirror with a test: `design/tokens.css`'s 7 `--chart-*` values against
      `PALETTES`, `PRICE_SCALE_TEXT_COLORS`, `LAST_PRICE_TEXT_COLOR`, `AXIS_BADGE_HEIGHT` and
      `PRICE_AXIS_TEXT_INSET`. Turns a silent fork into an enforced mirror.

**Step 7b - error-response consolidation.** `error-handling.md` §3.1 is in force and mandates
`{ error: { code, message } }`. Today 29 route files return `{ error: "string" }` across 95 sites,
through two private `errorResponse` helpers plus inline `NextResponse.json`. Deferred once already
as "a breaking API change for any client reading `body.error` as a string" - true, and the fix is to
order the change so that window never exists:

- [x] Add a tolerant reader and move the ~20 consumers onto it. Accepts both shapes, so nothing on
      the wire changes yet and the step is independently safe.
- [x] Add `lib/api-error.ts`, convert the 29 routes, update the unit tests that pin the wire shape.
      Consumers already tolerate both, so this cannot reach the UI as breakage.

Codes derive from the status (`INVALID_INPUT` 400, `UNAUTHENTICATED` 401, ... `UNAVAILABLE` 503)
rather than inventing 95 bespoke ones; §3.2's own table is the mapping.

**Step 8 - naming.** *Smaller than it looked.* `naming.md` is in force only for §1, §7, §8, §10 and
"kebab-case for **new** files", and explicitly carves out "existing camelCase in
`app/procharts/lib/` stays - do not mass-rename".

- 26 PascalCase component files and 40 camelCase `lib/` files exist. Renaming them is the
  mass-rename the guidelines forbid. Out of scope, and staying that way.
- §1 abbreviation ban: **already clean** - zero `msg`/`btn`/`cfg`/`usr`/`img`/`txt`/`idx`/`tmp`
  identifiers in 383 files.
- §8 `handle<Noun><Verb>`: 16 distinct single-word `handleX` names. 10 are DOM-event listeners
  (`handleWheel`, `handleEscape`, `handleStorage`, `handleOnline`, `handleAbort`, ...) where the
  event *is* the noun and adding one would read worse, not better. 6 are genuinely ambiguous.

- [x] Rename `ChartWorkspace.tsx` to kebab-case - its directory is 44 kebab-case files and it is the one that is not.
- [x] Rename the 6 ambiguous handlers to `handle<Noun><Verb>`.

### Steps 7-8 - outcome (2026-09-04)

All five planned items shipped, in four commits. Scope was set by measurement, and two of the
three headline items were smaller than the audit's phrasing implied - see the plan above for why.

**Step 7a.** `tests/design-token-parity.test.mts` pins the seven `--chart-*` canvas tokens in
`design/tokens.css` against `PALETTES`, `PRICE_SCALE_TEXT_COLORS`, `LAST_PRICE_TEXT_COLOR`,
`AXIS_BADGE_HEIGHT` and `PRICE_AXIS_TEXT_INSET`. They agreed already; nothing said so, and each
side is internally consistent, so they could have drifted with every visual check still passing.
`PALETTES` moved to `lib/palettes.ts` to be importable outside a client component. Proven able to
fail: mutating `--chart-bull` to `#089982` reports which side moved.

**Step 7b.** The mandated `{ error: { code, message } }` shape now comes out of all 29 route files
and 76 sites, through `apiErrorResponse`. The two private helpers that each reimplemented the old
shape delegate to it. Codes derive from the status; 502 joins 503 as `UNAVAILABLE` because an
upstream that answered badly and one that did not answer are both "retry later" to a client.

The ordering is the whole trick, and it is why this was deferred twice before. Consumers moved
onto a reader that accepts **both** shapes first, in its own commit, with nothing changing on the
wire. Only then did the routes change. There was never a build in which a route emitted an object
at a consumer expecting a string.

**Step 8.** `ChartWorkspace.tsx` -> `chart-workspace.tsx`, recorded by git as a pure rename with
no content change; 1 code import, 17 `ARCHITECTURE.md` references and 20 source comments follow
it. One of those comments was stale for an unrelated reason and is corrected rather than
renamed - it claimed the tool-family predicates "stay in ChartWorkspace.tsx", which stopped being
true in step 6. Six ambiguous handlers gained their noun. The 26 other PascalCase files and 40
camelCase `lib/` files stay: that is the mass-rename the guidelines forbid.

#### Verification

**The e2e suite is blind to this change, so it was verified separately.** Every existing spec
stubs API failures with the OLD flat shape, which means a green run proves the tolerant reader
works and says nothing about whether the new shape reaches a user. Two probes were added inside
`scanner.spec.ts` (temporarily, using its own mock setup rather than a thinner copy - the first
attempt at a standalone spec failed on missing auth, not on the app):

- the structured shape renders its message, identically to the flat one;
- an HTML proxy error page falls back without printing `[object Object]` or `undefined`.

Proven non-vacuous: with `readApiErrorMessage`'s nested branch removed, the first probe fails with
"Export unavailable**Scanner export failed with HTTP 503.**" instead of the stubbed message.

**Full Playwright suite:** 275 tests, 250 passed / 24 failed / 1 skipped (14.1m) - the same
counts as the `ea125d1` baseline. Diffed by name: **23 of 24 identical**, with one failure on each
side of the ledger.

Both were chased down rather than waved off as flake:

- `macd-divergence.spec.ts:147` failed here and passed at baseline. Its cause is a console 503
  from `/api/indicators`, which returns 503 **by design** when Supabase is unconfigured, as it is
  in e2e - and the spec asserts zero console errors, so it turns on whether that request lands
  before the assertion. Reproduced on `ea125d1` itself: running it alongside `custom-indicators`
  fails there too, 3 runs out of 3, with the counts varying 3/1 then 2/2 then 2/2. Pre-existing
  load-sensitive flake, not a regression.
- `backtester.spec.ts:706` failed at baseline and passed here - the same flakiness landing the
  other way. That spec already had a documented flake at `:834`.

**Other suites.** App tsc clean apart from the pre-existing `mdx/types` error;
`typecheck:packages` at 0. Unit suite 130 pass / 1 fail, that one the pre-existing `client-only`
resolution failure. Zero new lint errors. No `Response.json({ error: ... })` remains under
`app/api` or `lib`.

#### Still open, unchanged by this pass

`pnpm lint` reports 228 errors, 155 of them `explicit-function-return-type`. The CI escape at
`.github/workflows/ci.yml` stays until that is addressed - it is a project rule, not one code.md
mandates, and clearing it means annotating 155 functions.

The two items step 6 deliberately left (`memo()` on the leaves, `useState` clusters into Zustand)
are unchanged and still blocked behind the same prerequisite: ~60 `useCallback`s with correct
dependency arrays inside an 11,000-line component, which wants a profile to target.


## PRs #341-343 independent review (2026-09-04)

Scope: review the merged compliance changes against CLAUDE.md, docs/guidelines.md,
existing feature boundaries, and the React performance skill. Preserve the existing
user edits in CLAUDE.md and annotate-tmp.mjs. Fix demonstrated defects with minimal
changes; do not turn this review into a general cleanup of legacy lint or chart state.

### Checklist

- [x] Identify the PR commits and effective rules; start a review branch from merged main.
- [x] Review #341 security, error boundaries, exhaustive dispatch, lint and CI coverage.
- [x] Review #342 drawing extraction for behavior preservation, dependency direction,
  state capture, and test coverage.
- [x] Review #343 structured API errors, all affected consumers, design-token parity,
  and naming changes.
- [x] Reproduce concrete findings and apply focused fixes with regression coverage.
- [x] Run relevant unit tests, type checking and lint; distinguish existing failures.
- [x] Verify changed behavior with Playwright and browser DevTools diagnostics.
- [x] Update ARCHITECTURE.md with newly established contracts or findings.
- [x] Record review results and limits below; commit only review changes.
- [ ] Push the review branch (blocked by github.com DNS resolution).
- [x] Remove temporary review/browser artifacts and verify remaining working-tree edits.

### Review

Completed technical review on 2026-09-05. The architectural direction is sound,
but the original compliance work was incomplete and its verification missed defects.

**Fixed findings**

1. **P1: live SSE connections outlasted their admission leases.** The lease expired
   after 15 minutes while polling connections stayed alive indefinitely, allowing
   further connections beyond the six-stream cap. Each response now ends at 14
   minutes; native EventSource reconnects and reacquires admission. All stop paths
   clear timers, close the response, remove the abort listener, and release once.
2. **P2: aborted stream admission leaked work/capacity.** An already-aborted request
   could finish asynchronous admission and start polling because its abort event had
   already fired. It now closes and releases without polling.
3. **P2: the API migration missed local error branches.** Anonymous throttling and
   storage failure (429/503), and backtester oversized/timeout/connection failures
   (413/503), still emitted strings. All now use the shared structured contract.
   Limiter reset headers also now carry Unix seconds instead of the literal 60.
4. **P2: regression tests were broken or absent from CI.** On fd49f5c (before #343),
   all 17 backtester tests pass; on merged #343 only 9 pass. The new alias was absent
   from the test resolver and old assertions still expected flat errors. Repaired
   those checks, added a connection-failure case and retained six scanner browser
   cases for structured, legacy, and HTML failures. CI now runs API-error,
   backtester, stock-stream and design-token contracts; token-only changes trigger
   app checks.
5. **P3: API code parsing asserted an unvalidated union.** The reader now returns
   null for unknown, empty, or non-string codes instead of inventing type safety.

**Architecture assessment**

- #341 improves authorization, admission, route fallbacks and explicit dispatch.
  Its security admission lifecycle needed the fixes above. Legacy lint remains an
  advisory CI step, so a green pipeline still does not mean full rule compliance.
- #342 is a behavior-preserving extraction: 162 moved declarations and both canvas
  call sites were compared against the original. Geometry/rendering helpers keep
  React and store ownership outside their modules. No introduced drawing regression
  was found. The workspace remains 15,509 lines and the painter 1,823 lines; this is
  useful separation, not completion of the larger decomposition. Broad state/store
  rewrites and speculative memoization are outside this review.
- #343's shared leaf-level error module and tolerant consumers are appropriate.
  Upstream proxy payloads intentionally remain passthrough; generated local errors
  must follow the application contract. Naming and token-parity changes are scoped.

**Verification**

- Backtester service: 18/18 pass after repair (baseline comparison above).
- Stock-stream/admission suites: 26 pass, one optional real-Redis test skipped;
  new tests reproduce expired active leases and pre-start aborts before the fix.
- API error and seven-token canvas parity checks pass. Asset details, symbol search,
  shared indicators, MCP backtester, auth middleware and public-config checks pass.
- Playwright: 47/48 pass across scanner, Fibonacci extension and drawing timeframe
  anchoring. All six new error cases pass. The one scanner empty-state test expects
  obsolete "Scanning selected markets..." text; reproduced the identical assertion
  failure on fd49f5c. No unrelated product change was made for this pre-existing test.
- Chromium DevTools Protocol: live 404 screen rendered, response carried DENY and
  nosniff headers, and no Runtime exceptions were reported. Next.js 15 has no MCP
  runtime endpoint, so CDP supplied the runtime diagnostics.
- Package type checking passes. App tsc still reports the pre-existing missing
  mdx/types declaration. Changed production/spec lint passes with existing warnings;
  diff whitespace checks pass. Broad lint is still non-clean. A concurrent external
  task edited service type annotations during the review, so its changing lint
  counts are not attributed to these fixes.
- No production deployment was performed. Existing CLAUDE.md edits and the separate
  service/scanner-core annotation work are preserved and excluded from this commit.

Delivery: review files are isolated in their own commit. The independent annotation
commit f7354d6 and the user edit in CLAUDE.md are preserved. Push is blocked by this
machine failing to resolve github.com; the review artifacts have been cleaned.

## Deleted drawings returning after an app update (2026-09-05)

### Plan and checklist

Keep drawing persistence inside the chart feature, following the existing feature/lib,
feature/types and component ownership boundaries. Drawings remain browser-local and
independent of saved layouts. Diagnose the actual overwrite before changing storage.

- [x] Read effective project rules and trace drawing deletion, hydration, autosave,
  legacy layout migration and image placement.
- [x] Reproduce deleted drawings returning across an older tab reload and establish
  whether chart-image uploads expose the same stale-state write.
- [x] Apply a focused persistence fix that preserves deletions and unrelated drawings,
  including pending edits, refresh/pagehide and deliberate undo/redo.
- [x] Add regression coverage for the reproduced failure and relevant edge cases.
- [x] Run focused unit/browser tests, TypeScript/lint checks and DevTools diagnostics.
- [x] Update ARCHITECTURE.md with the established drawing persistence contract.
- [x] Review the diff and record results; prepare the change for commit/push and clean
  up the generated test artifacts.

### Review

Confirmed the cause before the fix with Playwright: a deletion saved an empty
collection, then an older tab's pagehide/reload restored the deleted drawing. The
same stale whole-array write could occur when that tab created another drawing.

The chart feature now merges edits against its last saved snapshot and a fresh
storage read. Remote deletions survive stale saves, unrelated new drawings and
images survive, storage events update open tabs, and old whole-collection history
is cleared when another tab changes drawings. Failed writes keep the previous
baseline so the next successful flush retries the pending edit. The standalone
storage key and one-time legacy layout migration remain compatible.

Validation: 14 unit tests passed (8 storage merge and 6 existing history tests).
All 17 Playwright tests passed across drawing persistence, undo/redo and timeframe
anchors: 16 together, followed by the added failed-write regression. Six new
browser cases cover empty legacy snapshots, live/delayed storage events, stale
pagehide/new drawing writes and a simulated quota failure. CDP Runtime exceptions
and console errors were empty. Changed production/spec lint and new-file Prettier
checks passed; git diff whitespace validation passed. App type checking still
reports the pre-existing missing `mdx/types` declaration, reproduced before the
component change; no additional TypeScript errors were reported.

Independent review found no blocking defect. The storage format remains a plain
localStorage array: old app tabs must be refreshed to use the new reconciliation,
and synchronous read/write is not transactional across simultaneous writers.
When local list membership/order changes, its ordering wins during that merge.
Production deployment is outside this change; `.env` was not modified.


# CLAUDE.md compliance review, with chart workspace focus (2026-09-05)

## Scope and plan

Review the current checkout against CLAUDE.md, the 13 rules explicitly activated by
docs/guidelines.md and its overrides, and applicable Vercel React performance rules.
Inspect chart-workspace.tsx deeply and audit repository architecture and enforcement
more broadly. Follow the existing feature-oriented Bulletproof React direction.
Produce evidence-backed findings and a staged refactoring recommendation; avoid a
large behavior-changing rewrite during this review. Preserve existing task history.

## Checklist

- [x] Inspect repository status, governing rules, current architecture, and workspace dependencies.
- [x] Review workspace responsibilities, state, effects, persistence, rendering, and type boundaries.
- [x] Audit wider repository compliance and automated enforcement.
- [x] Run applicable static checks and existing tests; distinguish baseline failures.
- [x] Verify chart behavior with Playwright and browser/Next.js DevTools diagnostics.
- [x] Write prioritized findings, rule citations, compliant patterns, and a staged refactor plan.
- [x] Update ARCHITECTURE.md with newly established architectural facts.
- [x] Record review results and limitations; commit, push, and clean task artifacts.

## Review

Completed review of baseline `05de2f3`; full findings and staged implementation
plan: `docs/reviews/2026-09-05-claude-compliance.md`. Application source was not
changed during this review. The current code is partially compliant.

Confirmed workspace findings: uploads can precede cloud hydration (browser
observed PATCH at 808 ms and POST at 810 ms before a 2501 ms read), account layout
storage/sync refs are not scoped/reset per user, and the discarded Supabase
delete builder sends no request. Wider review found missing backtester ownership
checks and authentication on actual export downloads.

The workspace contains 15,567 lines, 114 direct state hooks, 95 refs and 49 effects;
its main component spans 12,517 lines and ChartStage receives 98 props. Existing
extractions preserve parent-fiber ownership. The recommended refactor starts with
correctness and domain contracts, then creates cohesive state/render boundaries.

Validation: 34 chart unit tests and 24 Chromium Playwright tests passed. A focused
mocked anonymous export test passed, confirming the current insecure behavior.
The hydration probe reproduced the race twice. CDP recorded no runtime/page
exceptions; two `/api/indicators` 503s came from the isolated unconfigured backend.
Baseline checks fail: TypeScript cannot resolve `mdx/types`; app ESLint reports
6 errors and 449 warnings (workspace 0 errors, 75 warnings); workspace Prettier
fails. React Hooks/Next lint rules are not enabled.

Review scope was a deep workspace review plus a broader structural/static and
representative API/security audit, not certification of every service or database
policy. ARCHITECTURE.md now distinguishes the current ownership and open defects
from historical extraction checkpoints. Temporary probes, logs, caches and browser
artifacts were removed and the test server stopped.


Delivery branch: `codex/claude-compliance-review-2026-09-05`; documentation-only
review commit. No application fixes, merges or deployments are included.


# Chart account-layout synchronization implementation (2026-09-05)

## Plan

First implementation slice of the compliance review: fix the three chart-layout
persistence defects and extract their lifecycle from chart-workspace.tsx. Work in
the isolated ProCharting-layout-sync worktree/branch; the other agent owns scanner
52-week high/low work. Do not modify scanner files or the original checkout.

- [x] Inspect live branch/worktrees, relevant rules, layout write/restore paths and review evidence.
- [x] Add account-scoped storage and dedicated persistence types; preserve legacy browser layouts for explicit import.
- [x] Extract a cohesive synchronization hook with hydration gating, account cancellation and serialized writes.
- [x] Integrate every saved-layout mutation and restore path; consume deletions and show failures without losing the row.
- [x] Add permanent regressions for slow/failed hydration, account switches, stale responses, deletion and import.
- [x] Run focused unit/type/lint checks and Playwright with DevTools console/network inspection.
- [x] Update architecture and record review results, baseline failures and remaining phases.
- [x] Commit/push only this slice; clean generated artifacts and verify both worktrees.

## Review

Implemented the first persistence slice in `codex/fix-layout-account-sync`, isolated
from the original checkout and its scanner 52-week high/low work. The workspace now
subscribes to an account-owned controller; the controller gates uploads until cloud
hydration succeeds, cancels obsolete account requests, serializes saves/deletions,
and awaits tombstones before removing a row. Active deletion restores the surviving
layout before autosave can capture it. Failed load/save operations expose recovery;
failed deletion keeps the existing Remove action available.

Browser records and active selections are scoped per account or guest. Legacy
ownerless layouts are copied only through an explicit import, under fresh IDs.
Malformed cached snapshots and failed imports fall back without overwriting usable
account data. A versioned display-only mirror preserves first paint and never feeds
account synchronization. Shared snapshot/persistence types moved to the chart
feature's type directory. This removes 293 lines from the workspace (15,274 remain)
and isolates lifecycle ownership; it does not claim to isolate the workspace's
rendering or complete the larger component refactor.

Added 21 controller/storage/presentation unit cases and eight Playwright account
synchronization cases. The permanent unit command is included in the app aggregate
suite and CI gate. Existing browser fixtures now use the scoped record format;
intentional legacy-import cases keep the legacy keys. Only stale selectors/copy and
an unused test read were maintained; viewport and guest-capability assertions remain.

Validation: all 55 focused chart unit tests pass. Fresh locked dependencies make the
full app TypeScript check pass; the review's earlier missing `mdx/types` was a stale
installation issue. All 22 changed production/browser TypeScript files pass the configured ESLint check.
The three new `.mts` tests pass syntax lint separately because the app tsconfig does
not include `.mts`; no lint configuration was widened. New-file formatting,
design-token parity, and whitespace checks pass.
All eight account-sync Playwright cases pass across the final suite and corrected
malformed-import fixture rerun. Overall, 107 of 118 distinct browser tests pass; the
11 failures all reproduce on the original baseline. The final replay/drawing/undo/anchor compatibility
run passes 24/24; stock restoration, pane sizes, alert and context-menu flows also
passed. Ordinary fixtures use account/guest caches; explicit legacy cases remain.
Dark/light menu screenshots and Chrome DevTools protocol checks verify the new
import/recovery UI. Final DevTools smoke reports no page errors, runtime exceptions,
or HTTP failures; separate failure cases use intentionally mocked responses. The aggregate browser suite is not fully green because of the 11
baseline failures below.

The untouched `c039167` baseline reproduces the four viewport/request-count failures
exactly: newest-candle ratio 0.913223 versus 0.8; pan ratio 0.675 versus <0.65; final
history batch 300 versus 0; duplicate-pane bootstrap three requests versus at most
two. Seven additional unchanged signed-out tests also fail on that baseline: old
guest indicator/drawing capabilities, OHLC labels, automatic trend-line defaults,
and legacy trend-line migration expectations. All 11 remaining browser failures
therefore reproduce on the original code; these assertions were preserved. Backtester ownership/download authorization,
React/Next lint enforcement, and broader workspace render boundaries remain open
review findings outside this slice. No scanner source, `.env`, `CLAUDE.md`, or
`AGENTS.md` was changed; no merge or deployment is included.


Delivery: commit and push the isolated `codex/fix-layout-account-sync` branch.
Temporary browser artifacts, baseline worktrees, compiler caches, and owned test
servers are cleaned. Preserve the original checkout and its concurrent changes.
# PR #347 scanner price-extremes repair (2026-09-05)

## Scope and plan
Review the merged feature against the user's TradingView recording and investigate the two-stock regression. Preserve the existing revert branch and .env. Work from current main in codex/fix-scanner-price-extremes, using the existing feature-owned scanner UI, shared scanner-core contract, and snapshot service boundaries.

The reference provides New high/New low menus (52 weeks, 1 month, 3 months, 6 months, All Time). Add Customize directly to those menus with a period, comparison, and explicitly named percentage below the high or above the low. Preserve direct distance filters and saved presets. Repair coverage/version transitions so additive metrics cannot erase the unfiltered universe.

## Checklist
- [x] Inspect PR, branch state, recording, rules, and scanner structure.
- [x] Reproduce the two-stock regression and identify calculation gaps.
- [x] Draw menu/custom editor in the gallery, compare in Playwright, and promote its specification.
- [x] Repair snapshot/query coverage and calculations with regression tests.
- [x] Implement Customize, period selection, percentage labels and preset compatibility.
- [x] Test requested percentages, reset/edit/remove, counts and both themes in Playwright with DevTools diagnostics.
- [x] Run relevant tests/type/lint checks, review diff, and update ARCHITECTURE.md.
- [x] Commit, push, and remove task-created temporary artifacts.

## Review
PR #347 bumped the writer to v4, excluded every v3 snapshot from reads, and attempted to delete
them after its startup rebuild sweep. Live SSH inspection confirmed that sweep failed on a forex
queue constraint before deletion: 12,569 v3 daily stock rows remained hidden and only 9 v4 rows
were readable out of 12,578. V5 now retains compatible v4/v3 baseline rows while refreshing
them in place. Outdated extrema stay excluded with an explicit incomplete-results warning;
strict scans refuse incomplete exports. Coverage metadata and rows share one SQL snapshot/cache,
including queue invalidation, so a finishing refresh cannot falsely mark stale rows complete.
The recovery sweep now excludes unsupported venues that would otherwise abort its queue insert.
Live unfiltered `/scan` returned total 9 with no warnings, and maintained intervals had no queued
rebuilds. Kubernetes deployment now updates scanner readers before the new worker, preserving
the existing ApplySet/prune behavior after reader readiness.

New high/New low retain the TradingView period menus and now expose Customize directly.
Period, measure and numeric comparison reuse the existing manual editor. Applying customization
replaces the originating event chip; cancel/back and saved presets remain compatible. The wording
distinguishes 81% below high from 81% of high and supports 3% above low. Shared validation rejects
bad percentages/ranges; calendar-month boundaries and decimal comparison tolerance are corrected.
All Time reads only daily full history and is labelled as available stored history.

Validation: 114 scanner service tests, the app scanner query script and service TypeScript pass.
All 53 scanner Playwright cases pass (52 in full run, one stale loading-state assertion corrected
and passed separately); seven focused customization/viewport cases also passed together. CDP
Runtime/JavaScript diagnostics were empty. Real PostgreSQL validation in an isolated temporary
database confirmed compatible reads, unsupported-venue recovery, missing/upgrading counts and
no snapshot deletion; the temporary database was dropped. Gallery and app editor geometry both
measure 340 x 440.875 pixels; gallery verified in light/dark, app retains its existing light palette.

Static checks: changed app production files lint with no errors; the six scanner-core non-null
assertion lint errors were reproduced from HEAD unchanged. App tsc retains its existing missing
mdx/types error. Existing whole-file formatting differences were left untouched; new code is
formatted and whitespace checks pass. No .env edits or deployment were made. SSH authentication
succeeded using the user's specified environment variables; live diagnostics remained read-only.
Deployment validation: reader-before-worker success/failure tests and Bash syntax pass;
the existing Kubernetes manifest policy/schema suite validates all 151 resources. PyYAML was
provided through an ephemeral uv environment for that check, without adding a project dependency.
Temporary screenshots, browser output, SSH adapters and the local database were cleaned. Delivery
branch: codex/fix-scanner-price-extremes. The original revert branch remains intact.


# Scanner two-entry high/low Custom filters (2026-09-05)

## Plan
Keep only New high and New low in the extreme filter catalog, with TradingView period presets and Custom. Custom supports calendar day/week/month/year counts, including 50 weeks, an above/below direction, and percentage comparisons including inclusive ranges. Preserve existing saved filter meanings while consolidating their presentation. Use the existing scanner feature boundaries and shared query contract; aggregate custom daily windows across the complete candidate universe without a version reset or candidate truncation. Work in the isolated codex/scanner-high-low-custom worktree and preserve concurrent work and .env.

## Checklist
- [x] Inspect existing scanner, design rules, branch state, and period limitations.
- [x] Draw and promote the two-entry menu and custom editor in the gallery.
- [x] Add validated custom calendar periods and percentage directions to scanner-core and the scanner service.
- [x] Consolidate catalog, editing, chip labels and saved-filter compatibility.
- [x] Verify full-universe calculations, missing-history handling, and percentage boundary cases.
- [x] Run scanner unit/service checks and Playwright with browser DevTools diagnostics.
- [x] Review changes, update ARCHITECTURE.md and this review, commit, push, and clean artifacts.

## Review
Only New high and New low remain in the extreme catalog. The TradingView five-period menu
includes Custom, with a numeric calendar period, above/below direction, all six numeric
comparisons and percentage ranges. Across high/low supports bounds on opposite sides of the
reference. The feature-owned component keeps draft state local; the pure helper converts old
price-ratio filters without changing matching prices. Percentage identities now include
normalized conditions/bounds so editing a legacy ratio cannot delete a complementary chip.

Custom calendar windows aggregate daily SQL ranges for every eligible stock before pagination
or the separate capped technical pass. Queries bind to each daily snapshot's timestamp and
exclude later candles; missing coverage is explicit and strict exports reject it. No snapshot
version bump, deletion, or baseline rebuild is required. A shared four-query limiter and bounded
30-second cache/coalescing protect the pool and reuse pagination/percentage-only requests.

Browser testing found and reproduced an aborted JSON body-read race that asserted null as a
scanner response and crashed a deferred React row update. The client now propagates aborts and
rejects malformed successful envelopes through the normal retryable error surface.

Validation: 137 scanner service tests and service TypeScript pass. The app scanner query suite
includes calendar/directional boundaries and 48 legacy ratio-conversion equivalence cases.
The full browser suite passed 88/88; after the final identity fix, all 43 affected cases
passed, for 89 unique verified browser cases. Independent review reproduced the original
collision and verified unchanged before/after results after its repair. The gallery was promoted and checked in both
themes; app/gallery normal geometry is 340 x 428 pixels, with mobile viewport fitting and empty
Chrome DevTools runtime/error diagnostics. Invalid inputs use the existing negative token.
Actual PostgreSQL temporal/coverage checks passed in an isolated temporary database. A
12,578-symbol benchmark with 400 daily candles per symbol plus an old boundary row (about
5.04 million rows) completed a 50-week full-universe scan in 7.7 seconds cold and exercised
26 SQL batches; this is not a benchmark of ten complete years of candles. The database was
dropped. Coalescing tests reduced 16 identical concurrent scans to one set of range queries.

Changed app production files pass ESLint with only six existing non-null-assertion warnings.
New-file formatting and diff whitespace checks pass. App TypeScript reports only the existing
local dependency error resolving mdx/types; no new application type errors remain. The user’s
other stock-snapshot checkout and .env remain untouched.

Delivery: codex/scanner-high-low-custom. Browser artifacts, traces and temporary SQL databases
were removed. The isolated scanner worktree contains only this change.

---

# Chart display time zone — all zones, UTC by default, persisted

## Plan

- [x] Map every place the chart spells a timestamp (axis ticks, crosshair/drawing badges,
      replay badge, data window) and every existing per-user persistence path.
- [x] Capture the reference terminal's picker live (rows, order, geometry, states) rather
      than reproducing it from memory.
- [x] Add `features/chart/lib/timezones.ts`: the catalogue, the `getZonedParts` primitive,
      offset/label formatting, normalise/resolve, and the device-local store.
- [x] Make every formatter in `time-format.ts` and `widgetbar-format.ts` zone-aware, and
      fix the UTC-branch/local-text split they inherited.
- [x] Resolve the `Exchange` option per venue in `symbol-venue.ts`.
- [x] Thread the resolved zone through the axis ticks, the chrome paint env and the
      data window.
- [x] Persist: device-local key for every reader, `SavedChartLayout.timezone` for
      cross-device; restore only overrides when a layout actually names a zone.
- [x] Design flow: propose → draw `design/gallery/components/chart-timezone.html` →
      promote into `design/DESIGN.md` → implement against the same tokens.
- [x] Build the clock trigger + picker and the Chart settings → Symbol row.
- [x] Unit tests (`tests/timezones.test.mts`), full suite, Playwright verification in both
      themes, app ↔ gallery parity, grep gate.
- [x] Update ARCHITECTURE.md and this review; commit and push.

## Review

The chart now offers 99 time zones — `UTC`, an `Exchange` option, and the 97 cities the
reference terminal lists — and opens in UTC until the reader picks otherwise.

`features/chart/lib/timezones.ts` is the whole model: the catalogue, and one primitive,
`getZonedParts`, that reads a stamp's wall-clock fields in a zone through a cached
`Intl.DateTimeFormat`. No date library was added. Row labels compute their `(UTC+2)` prefix
when the picker opens rather than storing it, so a zone relabels itself across a DST
changeover instead of going stale; the tests pin New York at `UTC-4` in September and
`UTC-5` in January to hold that.

Making the formatters zone-aware fixed a bug that predates the feature. The axis decided a
label's *form* from UTC getters — `getUTCHours() === 0` ⇒ "show the date", `getUTCDate() === 1`
⇒ bold the month — but rendered its *text* with the viewer's own clock. For anyone outside
UTC the date boundary fired on the wrong bar and the emphasis bolded the wrong tick. Branch
and text now read the same `getZonedParts`, and the tests assert both halves for a UTC
midnight seen from UTC and from New York.

Persistence is two-tier because the tiers answer different questions. `procharting.chartTimezone:v1`
is written on every change and is what survives a reload — including for a signed-out
visitor, whose layout autosave never runs. `SavedChartLayout.timezone` rides the existing
`chart_layouts.snapshot` jsonb to Supabase and is what reaches another device; no migration
was needed. The one subtlety, found by testing rather than by reading: a restore must
override the device copy **only when the layout actually names a zone**. The factory layout
originally stamped `Etc/UTC`, so every reload reset the reader's choice. It now carries
nothing, and `buildSavedChartLayout` writes the real value on the first autosave.

Design flow was followed end to end: proposed, drawn in
`design/gallery/components/chart-timezone.html`, promoted into `design/DESIGN.md`
(`chart-clock`, `timezone-menu`, `timezone-menu-item` + states), then implemented against
the same token names. Two drifts surfaced during the parity pass and were resolved in the
spec's favour: the menu's border went back to plain `--border-subtle`, and the row weight
was pinned to `{typography.caption}` (14px/400) — the reference's weight and the weight the
price-scale menu beside it already carries; a 500-weight list next to a 400-weight one reads
as a mistake. One implementation bug came out of the same pass: the menu was portalled to
`document.body`, outside `.chart-terminal` where the tokens are declared, so it rendered
with no surface and no shadow. It now portals where its sibling menu does.

Validation. `tests/timezones.test.mts` (new, wired into `pnpm test`) covers offsets across
DST and the half/quarter-hour zones, label grammar, picker order, every catalogue id being a
zone the runtime knows, every venue naming a supported zone, the formatter branch/text
agreement, and the storage round trip including a zone this build no longer offers. The full
unit suite passes apart from `candle-response-authority`, which fails identically on a clean
checkout (`Cannot find module 'client-only'`, an install problem). TypeScript reports only
the pre-existing `mdx/types` resolution error; ESLint is clean.

Playwright, against the running app: the clock sits at 95×28 with a 2px gap to the gear on
the same baseline; the menu opens with 99 rows at 32px and a 3176px scroll height (the
reference measures 3180); selecting `(UTC+5:30) Kolkata` moves the clock to `UTC+5:30` and
repaints the time-axis strip (pixel hash changes); the choice survives a reload; `Exchange`
reads UTC on BTCUSDT and `UTC-4` on `STOCK:AAPL` without the stored preference changing; and
the Chart settings → Symbol select shows all 99 options with the live value. App ↔ gallery
computed styles match exactly in both themes — surface, border, shadow, radius, padding,
grid columns, row height, type, selected wash and check colour — and the no-hardcoded-colour
grep gate passes on every block added.

Not changed, deliberately: `app/api/stocks/_lib.ts` and `services/market-data/**` keep their
`America/New_York` and UTC usages. Those are data correctness — candle bucketing and session
boundaries — not display, and a display preference must not reach them.

### Follow-up — the on-chart clock was removed

The reader asked for the time zone to live in settings only, so the `chart-clock` docked
beside the price-scale gear and its 99-row picker menu are gone: the component, its
placement controller, the CSS, the gallery page, and the `chart-clock` / `timezone-menu`
specs in `DESIGN.md`. The feature itself is unchanged — the Timezone row in Chart settings →
Symbol is now its only entry point, and the axis, badges and data window still read the same
resolved zone.

Removal was audited rather than assumed: `formatChartClock`, `getChartTimezoneShortLabel`
and `getChartTimezoneLabel` had no remaining callers and went with it, while
`buildChartTimezoneOptions`, `resolveChartTimeZone`, `getSymbolExchangeTimeZone` and the
device-local storage helpers are still live and stayed. 835 lines deleted, 5 added.

Verified after removal: no `.chart-clock` node and no "Time zone" control anywhere in the
DOM, the price-scale gear back at its original (1195, 688, 28×28), 99 options in the
settings select, changing it repaints the time-axis strip within one page load, and the
choice reads back as `(UTC+5:30) Kolkata` after a reload. Zero console errors. Typecheck and
ESLint clean; suite green apart from the pre-existing `candle-response-authority`
`client-only` install failure.


# Scanner support-distance filter verification (2026-09-06)

## Plan
Verify only Distance support (S/R Breaks) % and Distance support (S/R Vol) %, using the existing scanner feature and shared scanner-core contract. Preserve unrelated work and .env. This is a testing task; record any defects with reproducible evidence.

- [x] Identify the two filter fields and inspect relevant project/testing rules.
- [x] Validate support-level calculation, signed percentage meaning, missing data, timeframes, and numeric boundaries.
- [x] Exercise each filter separately and together in the scanner browser UI; verify requests and returned rows.
- [x] Verify editing, removal, invalid input, and browser DevTools diagnostics.
- [x] Expanded request: exercise every timeframe and comparison option for both filters, plus S/R Breaks pivot input bounds; distinguish missing live data from verified calculations.
- [x] Record conclusions and limitations, update architecture documentation for new findings if needed, commit/push task documentation, and remove temporary browser artifacts.

## Review
Completed the all-option QA requested by the user. Both filters pass ordinary comparisons, AND behavior, editing/removal, and timeframe selection. All 200 allowed pivot input values pass in the UI; 10,000 pivot pairs pass core validation/lookup/roundtrip and 32 chart parity cases pass. Eight positive browser cases passed with empty completed DevTools checks. Two defects reproduced: exact decimal comparison boundaries and nonempty invalid numeric text being silently ignored. Live 1m/5m/15m/30m choices are explicitly unsupported; 4h support accuracy is unverified for AAPL/NVDA. Broad Breaks scans cover only 2,000/12,552 candidates, with a partial-search warning; Vol reports complete coverage. See docs/qa/scanner-support-filters-2026-09-06.md and the two structured live audits. No product code or .env changes. QA documents are delivered from an isolated codex/test-scanner-support-distance worktree; temporary testing artifacts are cleaned.


## Chart loading performance review — 2026-09-06

Plan: trace chart startup and the candle request lifecycle, measure browser and
public API latency, and inspect actual VM hardware and deployment topology.
Preserve existing feature boundaries (App Router entry, chart feature transport
and state, server cache, canonical lake) and fix only measured or reproducible
critical-path delays. Work in the isolated `codex/chart-loading-performance`
branch so existing UI edits remain intact.

- [x] Inspect engineering rules, chart transport, snapshot/preflight design, and existing verification setup.
- [x] Measure fresh and repeat browser loading with Playwright and DevTools, including constrained CPU/network conditions.
- [x] Audit hardware, live resource pressure, proxy/network topology, cache and database placement over read-only SSH.
- [x] Reproduce avoidable request waterfalls and choose the smallest correction with regression coverage.
- [x] Implement targeted latency improvements without changing candle authority, account permissions or data correctness.
- [x] Run relevant unit/type/lint/build checks and browser regressions; compare repeatable before/after measurements.
- [x] Document measured findings, limits and operational recommendations in ARCHITECTURE.md and focused reviews.
- [x] Independently review the final implementation and coverage.
- [x] Commit and push only this task; remove temporary browser artifacts and verify a clean task worktree.

### Review

The opening candle request now starts before hydration on a fresh bare homepage;
returning visits retain exact-request adoption and response-authority checks.
Closed chart and indicator settings defer their code until needed. Fresh valid
stock data can return without waiting for Redis reads or writes, while serialized
persistence and degraded-response authority rules remain intact.

Three isolated production-build runs under 4× CPU slowdown, 150 ms latency and
1.6 Mbps throughput reduced median first candles from 4,251.5 to 3,564.8 ms
(**16.2%**). History begins at 1,328 ms versus 3,601 ms, with one candle request
per run. This is a local controlled default-homepage result, not a deployed or
population-level measurement. The separate injected Redis-delay benchmark
improved from 404.45 to 2.66 ms; production Redis is not currently configured.

The production build/type checks, targeted lint and formatting checks, 124 focused
unit cases, and 28 production Playwright cases passed. CDP measurements and a
visual screenshot check verified startup behavior and chart rendering. Independent
reviews found no remaining actionable defects. The full repository suite was not
run.

Read-only infrastructure inspection found a shared four-connection market-data
pool with acquisition timeouts, PostgreSQL on rotating/SSHD storage with 128 MiB
cache settings, and limited host NVMe capacity. Warm indexed chart queries were
already fast. Prioritize request/pool telemetry and background-worker capacity
budgets, then reviewed database memory tuning and additional NVMe capacity. Keep
the current private service hops and blue/green deployment. No production or
`.env` changes were made. Evidence, caveats and operational priorities are in
`docs/reviews/2026-09-06-chart-loading-performance.md` and
`docs/reviews/2026-09-06-chart-infrastructure.md`.

# Daily candle divergence investigation (2026-09-06)

## Plan
Investigate PR #361's frozen AAPL daily-bar divergence through the existing market-data service and provider adapters. Keep the existing feature/service boundaries; this is an evidence and diagnosis task, with no frontend or production data changes. Preserve the frozen scanner fixture, `.env`, and unrelated work.

- [x] Read the repository rules and prior investigation; inspect daily provider selection, persistence, and correction-window design.
- [x] Fetch fresh production AAPL and Yahoo raw daily OHLCV, align exchange session dates, and compare every overlapping settled bar.
- [x] Sample 46 liquid symbols over an explicitly measured history window, recording high/low discrepancies, missing sessions, errors, and volume ratios.
- [x] Check provider provenance using direct SIP/IEX comparisons where credentials permit; distinguish measured facts from historical-ingestion hypotheses.
- [x] Inspect the relevant git history and existing repair paths; document why historical interior rows may persist.
- [x] Verify the public API in Playwright and inspect browser network/console diagnostics.
- [x] Save an inspectable audit and findings, update ARCHITECTURE.md for new findings, review, commit/push only task files, and remove temporary browser artifacts.

## Review
Confirmed both AAPL tuples in production SQL and fresh API reads; their closes and volumes also differ from Yahoo. The 46-symbol sample contains 9 high/low differences in 11,592 sessions (8 symbols): eight legacy incomplete-session suspects and QCOM, whose alpaca_sip row exactly matches fresh SIP. Historical Yahoo daily ingestion skipped same-key tail restatements; deployed settlement fixes only revisit eight calendar days, leaving old interior residue. Saved full findings, sanitized provenance, exact comparison data and a read-only replay script under docs/qa/daily-candle-divergence-2026-09-06*. Independent raw-data audit and replay agree; targeted upstream/gap-fill tests pass (79), Playwright API/network checks pass with no console errors. No runtime implementation, production repair, .env or frozen fixture changes. Raw captures retained outside the repository; browser closed without screenshots. Task files committed/pushed separately from unrelated concurrent drawing work; temporary investigation files removed.

# Drawing line thickness in the settings dialog (2026-09-06)

## Plan
Every line-drawing tool can already store a `lineWidth`, but the tabbed drawing **settings dialog**
(Style tab) never exposes it — thickness is only reachable from the floating toolbar's width flyout,
which is hardcoded to 1-6px and therefore cannot represent the freehand tools (brush/highlighter clamp
to 24px, highlighter defaults to 20px). Add the missing control and make one predicate decide which
drawings have an editable thickness at all. No new CSS or design tokens: the row reuses the existing
`.drawing-settings-row` + `<select>` pattern already styled in `app/globals.css`.

- [x] Add `supportsDrawingLineWidth`, `getMaxDrawingLineWidth`, `getDrawingLineWidthOptions` to `features/chart/lib/drawing-tools.ts` as the single source of truth.
- [x] Reuse `getMaxDrawingLineWidth` in the `chart-workspace.tsx` drawing normalizer instead of its inline `isFreehandDrawingTool(...) ? 24 : 6`.
- [x] Add a "Thickness" row to the Style tab of the drawing settings dialog, gated by `supportsDrawingLineWidth`.
- [x] Drive the floating toolbar's width flyout from the per-tool options so brush/highlighter reach 24px.
- [x] Gate the toolbar width button on `supportsDrawingLineWidth` (it is currently shown for bars-pattern, ghost feed and both volume profiles, whose painters ignore `lineWidth`).
- [x] Typecheck, then verify in Playwright that thickness is editable from the settings dialog for a line tool and a freehand tool, and that the canvas stroke actually changes.
- [x] Clean up test artifacts, update ARCHITECTURE.md if the drawing-style contract changed, and record a review here.

## Review
The settings dialog's Style tab now carries a Thickness row between Line and Extend — TradingView's
own ordering — for every drawing whose painter reads `lineWidth`. It reuses the existing
`.drawing-settings-row` + `<select>` markup, so no CSS, no new tokens and no gallery entry were
needed; `test:design-token-parity` still passes untouched.

Three helpers in `lib/drawing-tools.ts` are now the single source of truth for thickness:
`supportsDrawingLineWidth` (false for text/icon/content tools and for `bars-pattern`, `ghost-feed`
and both volume profiles, whose painters stroke at fixed weights), `getMaxDrawingLineWidth` (24 for
freehand, 6 otherwise) and `getDrawingLineWidthOptions`. The workspace's persisted-drawing clamp
reads the same `getMaxDrawingLineWidth` instead of its own inline `? 24 : 6`, and the toolbar's width
flyout is driven by the per-tool option list — which fixes a real bug: the flyout used to offer only
1-6px, so a 20px highlighter or 3px brush had no selected option and the (unreachable) numeric input
clamped 20px down to 6px. Each picker folds the drawing's own width into its presets so a restored
off-preset value still selects. The toolbar's width button now uses the same predicate as the dialog,
which removes it from the four tools where it did nothing.

Verified with `tests/e2e/drawing-thickness.spec.ts` (kept, not throwaway — the toolbar previously had
no control-level e2e coverage at all): a trend line defaults to 2px, offers 1-6px, and a 6px switch
measurably increases blue ink in a canvas column probe; a highlighter keeps its 20px default, offers
2/4/8/12/16/20/24px, and reaches 24px; a rectangle gets the row and a fixed-range volume profile gets
neither the row nor the toolbar button. All three pass with no page errors, alongside 35 existing
drawing/undo/pane specs (38 passed, 2.3m). `tsc --noEmit` is clean apart from the pre-existing
`mdx-components.tsx` `mdx/types` error. ARCHITECTURE.md's toolbar section records the new
direct-import exception to its props rule and the updated e2e coverage. Screenshot artifacts removed.

## Chart loading deployment follow-up — 2026-09-06

The user authorized production deployment. Release the chart-loading change through
the existing protected-main, GitHub Actions, health-gated blue/green VM process.
Preserve the newer mobile account menu, native Watchlist and scanner releases.

- [x] Inspect the active release and deployment/rollback workflow.
- [x] Merge current main into the tested performance branch and preserve both sets of architecture/task documentation.
- [x] Validate the integrated release and pass required pull-request checks.
- [x] Promote through main and wait for the health-gated deployment to finish.
- [x] Verify the public release SHA, browser chart rendering, startup request ordering and settings behavior.
- [x] Record the deployment result, clean temporary verification artifacts and push the final task record.

### Review

Production had advanced to `994497bf40aa9d1bf5edd15e49ce3085a1c8652b` after the
original measurements. The release integrates that baseline so deploying the
performance work does not replace newer features. Source merged automatically;
only independent additions to ARCHITECTURE.md and todo.md needed combining.
The previous image tag is available for the existing health-gated rollback path.

PR #369 passed required CI and deployed release
`c2d65f0fded176950b03f62cd1168cbce303bf79` through successful Deploy VM run
34044827020. Public health reports the exact release and status ok. The workflow
reused unchanged data/scanner services and migration phases, passed readiness
and routing checks, switched traffic and drained the previous app.

Integrated verification passed 87 candle and 20 stock-route unit cases plus nine
of ten additional Playwright cases. The one failed-logout assertion reproduces
identically on unchanged main 994497bf and is unrelated to this release; details
are recorded in the loading review. Live desktop/mobile Playwright and CDP
verified inline history acquisition before canvas mounting, visible candles,
no page JavaScript errors and the mobile guest menu. Authenticated settings and
drawing behavior passed locally. The controlled 16.2% result remains a local
benchmark, not a production percentile.

Merged-release CI run 34044827058 also passed. Live guest trendline creation and
Drawing settings were verified through DOM and screenshot inspection; test-only
exact-name selector mismatches were distinguished from product behavior. The
final evidence is recorded in the loading review. Temporary local test servers,
browser traces, screenshots, smoke scripts and deployment logs were cleaned.
The deployment record is committed and pushed on the task branch; production
remains the verified release c2d65f0.


## Auto TL generalization — WDC daily and weekly (2026-09-12)

- [x] Reproduce the missed WDC weekly support and VST weekly detached resistance; treat the approved WDC/VST daily supports as preservation cases.
- [x] Improve generic candidate discovery/selection while preserving independent paths and length settings.
- [x] Add WDC/VST daily/weekly and AAOI regressions; pass the original 119,311 math assertions, 26 focused tests, scanner parity, and six browser cases.
- [x] Freeze 60 diverse symbols on 1D/1W and run 599 historical contexts plus option/scaling checks; record SMA/EMA 7, 20, 150, 200 regimes and source-quality defects.
- [x] Record final 1,679 market checks, 12 performance cases, source-quality limits, correction regimes, and updated architecture.
- [x] Review, commit, push both implementation and correction-result branches, and clean temporary artifacts.

### Review

The shared chart/scanner math now supplements missing steep paths with bounded shallow pivots
while retaining the full confirmation delay. Default discovery no longer hides a short structure
simply because older history is loaded. Candle consensus selects one representative per path;
formation-wide ATR geometry groups redundant fits. Established families retain display capacity
before short supplements. Length controls and distinct support/channel structures remain intact.

A prolonged separation above 12 local ATR rejects ancient-to-recent coincidences; current relevance
uses both current and last-touch volatility. WDC weekly now has a rising support near 409.55,
VST weekly loses the 2017-origin resistance, and AAOI retains its 99.32 support. WDC daily keeps
445.77 and 385.60 alongside a new short support. VST daily retains its three distinct green paths
while its original long red family has one representative; a shorter red structure can remain.
The result is not an exact reproduction of every manually drawn endpoint or previously broken level.

The final source passes 119,311 existing math assertions, 26 focused synthetic/frozen regressions,
scanner parity, changed-source/script strict TypeScript, and six Playwright scenarios with zero
runtime, console, HTTP, or unexpected request errors. Full application TypeScript still reports
the existing missing mdx/types dependency; shared-file ESLint retains ten existing errors outside
the changed region. No new lint errors were introduced. Broad market/performance evidence and
source-quality limitations are recorded in docs/benchmarks/auto-trend-generalization-2026-09-12/.
Only the indicator region was formatted; unrelated source and .env were preserved.

The 12-versus-20 ATR ablation preserves the five approved focus charts but removes two sparse,
unannotated DIS/ORCL daily supports. Large contact gaps alone remain legal; the report exposes
remaining questionable geometry rather than claiming every stock is perfect. This branch is
prepared for review; it has not been deployed to production.


Implementation commit e8c2867 and separate correction-result commit 1a8ce13 were pushed.
Both worktrees were clean after artifact cleanup. Public readiness still reports healthy release
80c3230a3e21e123ae25842ef26117a942acfb52; this follow-up implementation is not yet live.

# Adjustable scanner Auto Trend Lines — 2026-09-12

- [x] Compare the scanner's default-only calculation with the chart inputs and trace query/history matching.
- [x] Draw and review the trend-line editor using the existing scanner design system.
- [x] Carry all seven chart calculation inputs through validated filters, geometry keys, history requests and saved presets.
- [x] Add candle-touch and adjustable near-distance conditions with clear summaries and draft editing.
- [x] Test calculation parity, invalid settings, independent filters, persistence and browser interactions; inspect browser diagnostics.
- [x] Update architecture and review notes, commit, push and remove temporary verification artifacts.

### Review

The scanner now exposes all seven chart calculation settings through a dedicated draft editor,
with shared limits, inline validation, reset defaults, and saved-preset persistence. Quick presets
include Touching line and Near within 1%/2% on either side; existing approach and breakout presets
retain their meaning. Support/resistance and custom geometries can coexist on each timeframe.

Touch tests the latest requested candle against every retained line on the selected side. Near
selects against live price from up to eight retained candidates and reports the same distance in
results, sorting and export. Settings now participate in calculation/cache identities and history
requests; the maximum chart lookback gets 1,600 candles including warmup. Computed result columns
use unique filter identities. Existing market coverage budgets and incomplete-history notices remain.

Validation passed: 15 focused core/editor tests, five service refinement tests, existing scanner and
chart-parity tests, 16 export tests, design-token parity, and scanner-service TypeScript. Four
Playwright scenarios pass, covering legacy breakout, all settings, preset save/reload, draft cancel,
coexisting filters, invalid inputs, reset, mobile fit and chart navigation. Screenshots were reviewed
against the promoted gallery; desktop/mobile browser diagnostics found no runtime exceptions or
duplicate-key errors. The local-presets fixture deliberately produces account-sync 401s and a
missing-logo 404; these expected fixture responses are excluded from unexpected-error assertions.

Application TypeScript still reports the pre-existing missing mdx/types dependency. ESLint has no
new errors; baseline comparison confirms six existing non-null assertion errors in query.ts.
No unrelated formatting was retained. The feature remains in the existing scanner feature slice,
with shared numerical contracts in scanner-core; ARCHITECTURE.md and the design system are updated.
Task changes are committed and pushed on codex/scanner-auto-trendline-settings. Temporary browser
images, traces and test servers are cleaned. Existing user edits and .env are preserved. This task
updates the branch; it does not deploy production.
# Auto Trend Line move origins — 2026-09-12

- [x] Reproduce the ADBE daily/weekly pivot-origin mismatch and inspect edge contacts.
- [x] Keep significant move pivots available and select the valid line with the most edge touches.
- [x] Add mirrored high/low regressions and verify existing chart/scanner cases.
- [x] Check daily/weekly rendering with Playwright and browser diagnostics.
- [x] Update architecture and review notes, commit, push, and clean task artifacts.

## Review

`calculateAutomaticTrendLines` now identifies the origin of the current move from a coarser
confirmed pivot set: five times the configured pivot strength on subweekly bars, the configured
strength on weekly and longer bars. Walking back through the latest lower-high sequence gives the
highest origin, higher lows give the lowest origin. That pivot is kept as an anchor when historical
sampling would drop it, so the anchor cap moves from 64 to 65 per side. A descending resistance or
ascending support anchored there may survive one historical break once the latest close is back
inside the fixed 0.35 ATR recovery band and no more than 10% of its evaluated candles pierce that
band. Ranking prefers an origin fit only when it has more candle-edge contacts and no fewer swing
touches, no shorter confirmed span, and no weaker establishment than the current leader. No ticker,
exchange, or timeframe branch was added, and settings, tolerances, and the chart/scanner boundary
are unchanged.

ADBE daily and weekly resistance now begins on the February 2024 high of 638.25 instead of the
2021 peak of 699.54, projecting 252.38 daily and 251.93 weekly.

Validation: 119,319 indicator checks pass; 39 shared trend-line regressions pass, including the
seven new ADBE origin cases (daily, mirrored support, 0.01x/10x scaling, a still-open break that
must not restore the line, the stale August weekly fixture, the September weekly recovery, and
duplicate-session independence) and the two mirrored synthetic origin cases in the indicator suite.
Scanner trend-line options/editor (15) and the shared indicator catalog pass. All eight Auto TL
Playwright cases pass, including a new ADBE case that adds Pivot Points High Low and compares the
painted resistance start with the 638.25 label on daily and weekly: start x matches the label to
0.01 px and start y sits exactly the label's seven-pixel offset below it, on the wick. CDP reported
no exceptions and no page or console errors.

A 122-fixture paired comparison at default and screenshot settings reports no cap violations and no
fixture losing a line: 21 of 122 default cases and 13 of 122 screenshot cases change geometry, with
nine and six gaining lines and none losing any. The seven replaced geometries are nearby alternate
fits with the same or more touches. Median calculation time moves from 2.975 ms to 3.183 ms
(defaults) and 4.373 ms to 4.637 ms (screenshot), about 7% slower for the extra pivot pass.

Shared-core TypeScript passes with `--strict`. The application typecheck still reports only the
pre-existing missing `mdx/types` in `mdx-components.tsx`. `packages/scanner-core/src/indicators.ts`
keeps its ten pre-existing lint errors, all before the edited section, with none in the change; the
`.mts` test files are outside the app tsconfig, so typed linting cannot parse them, as with the
existing `automatic-trend-consensus.test.mts`. The e2e spec lints clean.

Frozen ADBE fixtures are screenshot regressions, not certified market data: the daily snapshot
contains two rows for September 8, and the weekly snapshot ends before the September recovery, so
the recovered weekly cases aggregate deduplicated daily sessions to Monday UTC. Temporary
benchmark scripts, logs, and Playwright screenshots were removed after verification. This updates
the branch; it does not deploy production.

# Auto Trend Line shallow-pivot drift floor — SMCI daily support (2026-09-13)

- [x] Reproduce the missing SMCI daily support against live 1D/1W candles at the reported settings.
- [x] Instrument every rejection site and identify which gate drops the daily-scale structure.
- [x] Replace the per-pivot-window drift floor with a pair-wide floor plus an unbroken-line proof.
- [x] Re-scope the two ON budget assertions that counted both sides instead of the side under test.
- [x] Sweep 40 symbols x 2 timeframes x 2 setting sets for losses, and check the chart in a browser.
- [x] Update review notes, commit, push, and clean task artifacts.

## Review

SMCI drew a resistance and no support on 1D while 1W drew both, at `Auto TL 9 1500 3 2 0.35 ATR
Auto-1500 bars`. The daily's only rising support since the March 2026 low pairs a confirmed pivot
with a half-strength one, so it met `shallowPair`, and the drift floor there asked the line to rise
half an anchor ATR within one `pivotBars` window. A trend covers the same ground on every
timeframe, but the daily spreads it over five times the bars while a bar's range shrinks only with
the square root of five, so that floor is about 2.2x harder on 1D than on 1W for one structure. The
SMCI candidates cleared 0.63 of a required 1.16 and were dropped before any evidence was counted.

`calculateAutomaticTrendLines` now applies the same 0.5 ATR floor across the anchor pair rather
than across one pivot window, which is the flat-range guard the floor was for. A pair that clears
the pair-wide floor but not the per-window one is marked `gentleDrift` and must additionally never
have been broken: the ordinary recovered-break tolerance does not apply to it. Slope is a proxy for
evidence; an unbroken price record is the evidence itself. No new constant, no setting change, and
no timeframe branch.

SMCI 1D now draws a three-touch support from 2026-03-30 to 2026-07-29 projecting 28.71, next to the
unchanged 47.79 resistance. SMCI 1W is byte-identical: 48.26 and 27.60.

The long 2023-2024 structure the weekly draws still cannot appear on the daily, and should not: the
2026-03-23 gap put price 4.41 below that line, which is 1.9 daily ATR and a break, against 1.1
weekly ATR and a wick. The same dip measured in a smaller unit. `pivotBars` 9 also means nine days
on 1D and nine weeks on 1W, so the two charts are asking for different structural scales at
identical settings; on 1D the pristine code already drew this support at `pivotBars` 6 or lower.

Validation: 119,319 indicator checks and all 39 shared trend-line regressions pass, including the
seven ADBE origin cases and the PM restatement fixture. Scanner trend lines (15), S/R levels (37),
scanner (45), supertrend, MACD pivot divergence, scanner export, lake candle batch, MCP backtester
and the backtester service all pass. `packages/scanner-core` typechecks.

A paired sweep over 40 symbols x 1D/1W x default and reported settings (160 charts) reports no
chart losing a line: 108 identical, 39 gaining a line, 13 changing to a nearby alternate fit, total
lines 423 to 469, charts with no line at all 14 to 13. Calculation time is unchanged within noise.

Two assertions in `automatic-trend-consensus.test.mts` counted every line on the ON fixture while
testing one side. The change adds a five-touch falling resistance from 2026-07-06 that price has
just broken above, which is unrelated to the support consolidation both cases are about, so each
count is now taken on its side. The rising support they pin is unchanged at 68.08 from 2025-04-08.

Verified in the browser on a local dev server against live SMCI candles: the 1D legend reads
`Auto TL 9 1500 3 2 0.35 ATR Auto-1500 bars 47.79 28.71` with both lines painted, and the 1W legend
reads `48.26 27.60` exactly as reported. Temporary fixtures, probes, the market-data stub and the
`MARKET_DATA_URL` override were removed after verification.

# Left drawing rail does not draw on a phone (2026-09-14)

- [x] Reproduce a one-finger drag on the plot at 375px with a tool armed.
- [x] Find why the touch path never reaches the drawing code.
- [x] Route the rail's modes into the mouse pipeline instead of duplicating them.
- [x] Keep pan, pinch, long-press crosshair and the compatibility-mouse tail intact.
- [x] Pin both directions in `tests/e2e/mobile-chart-shell.spec.ts` and confirm the new case fails on the baseline.
- [x] Update ARCHITECTURE.md, commit, push, clean task artifacts.

## Review

`handleTouchStart` / `handleTouchMove` / `handleTouchEnd` knew nothing about `activeDrawingTool`,
`pendingDrawing`, `railZoomActive`, the eraser, or the replay picker. Every one of those modes is
implemented once, in `handleMouseDown` / `handleMouseMove` / `handleMouseUp`, so a one-finger touch
on the plot always became a pan no matter what the rail had armed.

Tapping half-worked by accident and hid the bug: a tap emits compatibility mouse events, so
tap-then-tap reached `handleMouseDown` and placed two anchors — which is exactly what
`trusted finger taps still place drawing anchors` asserts, and why the suite was green. A drag does
not: `touchmove` suppresses the compatibility tail. The gesture a finger actually makes panned the
chart and drew nothing, which is what was reported.

The touch handlers now replay themselves through the mouse handlers when `isTouchDrawingMode()`
holds and the touch is on the plot, rather than growing a second copy of the drawing logic.
`replayTouchAsMouse` builds a `ChartPointerMouseEvent` — the named `Pick` of `React.MouseEvent`
those handlers actually read — from the `Touch`, so all 80 tools, the magnet, and the history
entries behave as on the desktop. Three details make it faithful:

- `touchDrawingReplayRef` is set only while a replay runs. `isTouchDrawingReplayTail()` then closes
  `handleMouseDown` to the compatibility mouse events the same tap emits afterwards, which would
  otherwise place a second anchor on top of the one the touch just placed. A tap that did not draw
  never sets the ref, so tap-to-select is untouched.
- A finger that travelled past `CHART_TOUCH_MOVE_TOLERANCE_PX` gets `handleMouseDown` replayed at
  the release point, so drag-to-draw and tap-tap both work. Measure, freehand and the marquee zoom
  own their whole drag already and are skipped. A double tap passes `detail: 2`, which is the only
  way to finish a polyline without a `dblclick`.
- The pinch branches run first and call `endTouchDrawingGesture()`, releasing the stroke through
  `handleMouseUp` instead of leaving a freehand path pending while the camera moves.

Only `area === 'plot'` is intercepted; the price scale and time axis keep the touch model unchanged.

Verified at 375x812: trendline by drag and by tap-tap, horizontal line by one tap, brush, measure,
polyline finished by double tap, eraser by tap, and the rail's marquee zoom by drag — all commit,
and none of them pans the chart. With nothing armed, pan and pinch are byte-identical.

`tests/e2e/mobile-chart-shell.spec.ts` gains `a trusted finger drag draws the line instead of
panning the chart`, which fails on the baseline with `data-touch-gesture="pan"` and
`data-drawings-count="0"`, and `two fingers still pinch while a drawing tool is armed`. All 27 tests
in that spec pass, as do the 31 in drawing-persistence, drawing-thickness, drawing-timeframe-anchors,
undo-redo and fib-extension, and 40 of 42 in chart-context-menu, bar-replay, dismiss-layer,
auto-trend-lines and indicator-pane-sizes — the two auto-trend-line failures reproduce unchanged on
the baseline. Playwright artifacts and the scratch harness were removed after verification.

## Scanner support filters: a settings set could go permanently dark (2026-09-14)

- [x] Reproduce "works once, then stops" for `Distance to support (Auto Trend Lines) %`
- [x] Find the root cause and check whether it also explains `Distance to support (S/R Vol) %`
- [x] Make the sweep a durable claim instead of a one-shot side effect (migration 032, `swept_at`)
- [x] Stop the refresh queue's completion from deleting a request raised during the claim
- [x] Regression tests against real PostgreSQL for both rules
- [x] Verify end to end: service API, then the scanner UI in the browser
- [x] Update ARCHITECTURE.md

### Review

**The bug.** An Auto Trend Line settings set could become permanently dark. The registry row in
`scanner_trendline_settings` is durable; the full-interval sweep that fills its values is not, and
the sweep was fired only from the scan whose registration inserted the row. Every scan after that
saw the row, concluded the snapshot carried the set, and never swept. `refine.ts` drops a request
whose signature the snapshot claims to carry, so there was no per-scan fallback either — the filter
returned zero rows with "Auto trend lines are being calculated" on every scan, forever. Reproduced
locally: a registry row with no values answered 0 of 51 candidates five times running, with nothing
in the system able to repair it.

Three ordinary events lost the one sweep: a restart between the registry insert and the enqueue; a
worker lease (the queue row survives a claim, so `do nothing` recorded the request nowhere and
`completeRefresh` then deleted the row with it); and the drain loop's five-second settings cache
writing a batch without the new keys, which deletes them because `scanner_metrics.values` is
replaced wholesale.

`Distance to support (S/R Vol) %` has no registry and was never broken on its own — measured 49 of
51 locally across repeated scans. It goes dark *alongside* a dark trend-line filter, because one
condition matching nobody zeroes the whole scan: the combined scan returned 0 rows before the fix
and 31 after. That is why both filters looked broken together.

**The fix.**

- Migration 032 adds `scanner_trendline_settings.swept_at`. `claimTrendlineSweep` stamps and returns
  a signature in one statement, so of two concurrent scans exactly one sweeps. `runScan` calls it
  with the sets whose ready marker is missing from rows it just read, so the trigger is the observed
  state of the snapshot rather than the age of a registry row. A lost sweep is re-claimed after
  `SCANNER_TRENDLINE_SWEEP_RETRY_MS` (5 min); a set the snapshot carries everywhere never sweeps.
- Repairing a drifted `options` clears `swept_at`, because the values under those keys came from the
  other geometry.
- `claimRefreshBatch` now returns `enqueued_at` and `completeRefresh` deletes only when it still
  matches. This was never trend-line specific: every producer re-raises a request by moving
  `enqueued_at` on the leased row, so the unguarded delete also meant a candle arriving while its
  series was being snapshotted was never snapshotted.
- `enqueueTrendlineSweep` moves `enqueued_at` on leased rows only, so waiting work keeps its queue
  position and a filter edit cannot reorder the backlog.

**Verification.** 205 scanner tests pass, including two Postgres suites that pin the completion
guard, the claim's exclusivity under a real race, and the lease-surviving conflict action — rules
the database enforces, which no fake can prove. Against the local lake the previously-permanent dark
state healed on the first scan and held at 33 of 51; the combined S/R Vol + trend-line scan returned
31. Browser verification drove the scanner UI at custom settings (`P7 · 750 bars · 3 touches`) seeded
into the dark state: "No assets match" with the fill notice, then 35 of 35 results with real values
in both the `Trend % to S` and `Vol % to S` columns. Disposable test databases, the dev servers and
the scratch logs were removed afterwards.

**Not done, and why.** Production could not be inspected — SSH to the VM still fails at the
destination (`ooo@10.10.10.85: Permission denied (publickey,password)`), so whether prod currently
holds dark registry rows is unverified. The fix repairs them automatically on the next scan that
names them, so no manual cleanup is needed either way.

## Checks against the "valid filter, matches nobody" class (2026-09-14)

- [x] Give the scanner CI job a PostgreSQL service so the four suites stop skipping
- [x] Report per-registered-trend-line-set coverage on `/coverage`
- [x] Log every claimed sweep, so a repair is not silent
- [x] Pin the snapshot writer's key set to `SCANNER_ALGO_VERSION`
- [x] Verify each check fails when it should
- [x] Update ARCHITECTURE.md

### Review

Three scanner incidents have shared one shape — a filter that is valid, well-formed, and matches
nobody, with no error anywhere — and all three were found by a user noticing an empty screen. These
four checks cover that shape at the diff and in production.

**CI now runs the PostgreSQL suites.** The `scanner` job had no database, so all four
`*-postgres.test.mts` suites skipped themselves: the green check on PR #410 never ran the two
suites that prove the rules that bug was about. A `postgres:15-alpine` service plus four databases
— one per suite, because two build `public.market_candles` and two build
`public.scanner_refresh_queue` in a rolled-back transaction and the runner is file-concurrent.
`215 pass / 0 skipped` where it was `205 / 2`.

**`/coverage` gained a `trendlines` block**: `{interval, signature, sweptAt, readable, symbols,
missing}` per registered set. `missing > 0` on a set swept longer ago than one sweep takes is a
defect, not a transient. The ready marker comes from `scannerTrendlineReadyColumn`, not from
concatenating `ATLOK` in SQL — a checker that re-derives the rule it checks can agree with a broken
writer. Drifted rows are reported `readable: false` rather than counted against keys they do not
own.

**A claimed sweep is logged** with venue, interval, signature and the missing count. A set that
appears there repeatedly is a sweep being lost, not a set filling up.

**`tests/snapshot-keys.test.mts` pins the writer's key set to the algo version.** 1,200
deterministic bars (real fixture bars tiled with a drift, since a key is only written when there is
history to compute it), asserted against a literal 278-key list carrying the version it was
captured at. Adding a key means editing that list, and editing it beside the version stamp is the
pairing that was forgotten twice. It also asserts `BASE_TECHNICAL_COLUMNS` ⊆ what the writer emits —
that one caught a real reader/writer mismatch the moment it was written.

**Each check was verified to fail when it should.** A bogus key added to `computeSeriesMetrics` made
the golden test name it and quote the bump rule; a set seeded into the permanently-dark state
reported `missing: 51/51` with an hour-old `sweptAt`, logged exactly one claim, drained to
`missing: 0/51`, returned 28 rows, and logged no second claim while healthy.

**Deliberately not built.** A matrix constructing a matching filter per `SCANNER_FILTER_FIELDS`
entry and asserting a non-empty scan: some fields legitimately match nobody on a small fixture, so
it would be brittle, and the key-set pin gets most of the value for a fraction of the work. The
trend-line level/cross/touch/candidate keys are excluded from the pin for the same reason — they are
geometry tuned against `npm run test:indicators`, and pinning them here would be an accidental
second gate on that tuning.

---

# Indicator legend on touch: one reachable action, and a row that fits the plot (2026-09-14)

## Ask

From a phone screenshot: the indicator legend's titles run so long that the settings and
eye buttons cannot be pressed. Design the indicator view differently for mobile, and test
that it fits tablet-sized screens too.

## Diagnosis

Reproduced at 393x852 with a touch pointer, seeded with the screenshot's stack (Vol, BB,
SMA 150, EMA Cross, Auto TL, S/R Vol, MACD). Two defects, and neither is phone-only:

- **`(hover: none)` is every phone *and* every tablet.** The four row actions are revealed
  by `:hover`/`:focus-within` on a `div`, so on a touch pointer they are not smaller — they
  do not exist. Measured `opacity: 0` on every row at 393, 768, 834 and 1024px. The 1024px
  iPad had exactly the same unreachable cluster with nothing else looking wrong.
- **A row that cannot shrink walks off the plot.** Values are `flex: 0 0 auto` and the
  overlay was clamped to `100vw`, so the S/R Vol row measured 459px on a 393px phone — 91px
  past the plot, under the price scale — and its actions went with it. At 768px, with the
  widget bar open, the plot is ~360px and the same row measured 515px.
- Two more surfaced while fixing those: the action panel is absolutely positioned inside a
  scroll container (`overflow-y: auto`), so it was **clipped away for every row past the
  middle of the stack** — on desktop as well; and `--indicator-legend-top` was six
  breakpoint constants estimating the height of a status line that wraps, so a clamped
  (therefore wrapping) OHLC line put the stack on top of its own values.

## Changes

- [x] Drawn first in `design/gallery/components/legends.html` + `preview.css`, promoted to
      `design/DESIGN.md` (`legend-row-touch`, `legend-row-touch-open`).
- [x] `@media (hover: none)`: one 28px `⋯` per row, always visible, `accent-soft` while its
      panel is open; Settings / Hide / Remove move into that panel behind
      `data-touch-only="true"`. Row grows to 32px — the target plus its insets.
- [x] `.indicator-legend-content` wraps title+values: `display: contents` on a hover
      pointer (zero desktop change), a shrinkable block on a touch one, so the run
      ellipsizes and the action never leaves the plot.
- [x] Both legends clamp to the plot, not the viewport:
      `min(760px, calc(100% - var(--chart-price-axis-width) - 16px))`, plus
      `max-width: 100%` on the row, which is what actually stops a `flex-start` row.
- [x] ≤767px drops `.indicator-legend-inputs` from the title (`Auto TL 5 750 3 3 0.35 ATR`
      → `Auto TL`), unless the inputs are the whole title. Tablets keep them.
- [x] `IndicatorMorePanel` positions the panel in viewport coordinates (`position: fixed`,
      recomputed on resize and captured scroll). It stays a DOM child of its row, so the
      outside-click dismissal is unchanged.
- [x] `InstrumentLegend` publishes its measured height as `--indicator-legend-top`; the six
      breakpoint constants and the two data attributes that fed them are gone.

## Review

**Verified at 393 / 768 / 834 / 1024px with a touch pointer and at 1440px with a mouse.**
Every row ends inside the plot (worst case now −12px), every row has one 28×28 action, the
panel opens on screen and *hit-tests* (`elementFromPoint`, because `toBeVisible()` passes on
a box an ancestor has clipped away — which is exactly how it used to vanish), and Hide from
the panel flips the row. Desktop is unchanged where it matters: `display: contents`,
22px rows, `1px 4px 1px 5px`, gap 5px, actions at `opacity: 0` until hover, four buttons on
hover, and a menu of only the original four entries.

**Coverage.** Eight new cases in `mobile-chart-shell.spec.ts` (two per viewport, four
viewports) and one in `indicator-pane-sizes.spec.ts` for the hover pointer. All nine were
confirmed to fail against HEAD without the fix.

**Regression.** `indicator-pane-sizes` (20), `mobile-chart-shell` (56), `dismiss-layer`,
`custom-indicators`, `macd-divergence`, `chart-context-menu`, `snr-multi-timeframe`,
`undo-redo` all green. The two `auto-trend-lines` failures (AAOI consensus support, ON
rising support) reproduce identically at HEAD with these changes reverted — they are the
branch's, not this work's. `test:design-token-parity` passes; no new colour literals.

**One idea dropped.** Adding the stack to its own `ResizeObserver` (so a status line that
wraps after mount re-triggers the fit decision) made an open action panel grow the stack's
scroll height and auto-collapse the whole legend mid-tap. The observer still watches the
pane only; the stale-cap case stays open and is narrow — it needs a wrap with no pane
resize.

# Adjustable last-price line — colour, thickness, on/off (2026-09-14)

The dotted rule that runs across the plot at the last trade shipped with a fixed look
(1px, `[1.5, 3]`, coloured by the last bar's direction) and only an on/off switch. Add the
two missing adjustments, through the design flow.

## Design (stages 1–4)

- [x] Propose — `design/proposals/price-line-style.md`, with the reference measured live
      off TradingView's own `color-with-thickness-select` (4 thicknesses, 1–4px, default 1).
- [x] Draw — `design/gallery/components/price-axis.html#price-line`: the ladder at 1/2/3/4px,
      follow-candle up/down, a custom colour, and the three settings rows at rest, focused
      and disabled. Both themes.
- [x] Recipes — `.pc-axis-line` restated as the shipped dash rhythm (a repeating gradient,
      not CSS `dotted`, which is a different rhythm), plus `.pc-settings-row` /
      `.pc-settings-select` / `.pc-settings-swatch`. Card linked from the gallery index.
- [x] Review — Playwright screenshots of both sections in both themes.
- [x] Promote — `DESIGN.md`: `price-line`, `settings-row`, `settings-select`,
      `settings-swatch` in the frontmatter; prose for the line and for the row grammar.
      No new tokens.

## Implementation (stage 5)

- [x] `PriceScaleAppearance` gains `lastPriceLineColor: string | null` and
      `lastPriceLineWidth: number`; `PriceScaleAppearanceToggle` excludes both, so a
      checkbox helper cannot flip a colour.
- [x] `LAST_PRICE_LINE_WIDTHS` in `data/price-scale-options.ts` — one ladder for the
      picker and for the persisted-value clamp.
- [x] Defaults (`null` / `1`) and normalisation in `createPriceScaleAppearance`.
- [x] `setLastPriceLineStyle` in `ChartWorkspace`, separate from the boolean setter, and
      recorded in chart history.
- [x] `drawPriceReferenceLines`: colour override, `ctx.lineWidth`, dash scaled to
      `[w * 1.5, w * 3]`, stroke snapped to the pixel grid.
- [x] Two rows in Settings › Scales and lines, gated by `Price line` and by the all-panes
      master, each naming its gate through `aria-describedby`.
- [x] `.setting-inline-controls`, `.setting-color-swatch` and the `data-disabled` row
      state in `globals.css`, tokens only.

## Verify (stage 6)

- [x] App ↔ gallery parity, both themes.
- [x] Canvas pixel probe for the dash rhythm and the snap.
- [x] Behaviour: colour, thickness, both gates, undo.
- [x] `ARCHITECTURE.md` updated; proposal deleted.

## Review

**What shipped.** `Price line color` (`Follow candle` / `Custom` + a colour well) and
`Price line thickness` (1–4px) sit under the existing `Price line` checkbox in Settings ›
Scales and lines, per pane, persisted through the layout snapshot and undoable.

**Parity, measured not eyeballed.** The select and the swatch match the gallery exactly in
both themes — fill, 1px border colour, 8px radius, 32px height, 14px/500 ink; 24px well,
4px radius, surface hairline inside a `--border-strong` ring. Row height 34px, label
13px/400/1.43. The only computed difference left is `border: 0px solid` vs `0px none`,
which is the app's reset naming a style on a zero-width border — the same nothing.

**The thickness had to be made real.** A fixed `[1.5, 3]` dash stops reading as dots once
the stroke is 3–4px, and — the bigger problem — the line stroked at a raw fractional `y`,
so 1px spread over two device rows at half intensity and looked identical to 2px. Both are
fixed, and measured on the shipped canvas at dpr 2: 1px lights exactly 2 device rows, 2px
lights 4, 4px lights 8, every row at full intensity; dash runs come back 3/6, 6/12 and
12/24 device px, which is `w × 1.5` on and `w × 3` off at every step.

**One thing deliberately left alone.** A custom colour does not touch the price-scale
badge. `DESIGN.md` § Price-axis badges specs that fill as `chart-bull` / `chart-bear`, and
the badge is the one element that answers "is this bar up or down?" at a glance. Recolouring
it with the line would have traded a real signal for a cosmetic one.

**Two calls worth naming.** The colour well is never disabled by its own mode select —
picking a colour *is* choosing custom, so the well flips the select rather than demanding
the user say so first. And the dependent rows disable rather than disappear, each naming the
switch that would bring it back; hiding them would make the master toggle look like it
removed the feature.

**Regression.** `chart-layout-controller` / `-storage` / `-presentation` (21),
`chart-workspace-store`, `chart-history`, `chart-layout-sync`, `design-token-parity` all
green; `tsc --noEmit` clean. The grep gate finds no new colour literal in either stylesheet.
`npm test` has one failure, `candle-response-authority`, which is `Cannot find module
'client-only'` — that package is in the pnpm store but not linked into `node_modules`, it is
undeclared in `package.json`, and nothing this change touches imports it. Pre-existing
install state, not this work.

---

# Legend menu sliced by the pane divider (2026-09-14, follow-up)

## Ask

From a phone screenshot of the shipped legend: the action menu is cut through — "Move down"
is sliced in half where the price pane ends.

## Diagnosis

Reproduced at 430x780 with a 55/45 price/oscillator split: the menu opens on the last
legend row, reaches past the price pane, and a band of it is painted over. Ruled out one
candidate at a time — hiding the oscillator pane row did not help, `overflow: visible` on
the price pane did not help, `z-index: 2147483647` on the menu did not help. Hiding
`.chart-pane-resize-handle` restored it whole.

The divider between panes is `z-index: 24`. `.indicator-legend-layer` is `z-index: 12`
**and creates a stacking context**, so the menu nested inside it can never outrank the
divider no matter what z-index it carries — its own value only orders it against its
siblings inside the layer. `position: fixed` escapes the scroll container's clip, which is
what the first fix needed, but it does not escape the stacking order.

Both previous hit-tests passed while this was broken: the menu's centre was above the
divider, and the hole was below it.

## Changes

- [x] `IndicatorMorePanel` portals to `.chart-terminal` (never `document.body` — the token
      variables it paints with are declared on `.chart-terminal`, and there it rendered as
      text with no surface), at `z-index: 95`, beside `.legend-context-menu`.
- [x] It anchors to its row through a state-backed callback ref, and stays
      `visibility: hidden` until `data-placed`, so it never paints at 0,0 for a frame.
- [x] Placement clamps to the chart shell's own box rather than `window.innerHeight` — the
      shell is `100dvh` and a mobile browser's `innerHeight` counts the strip its own
      chrome sits on.
- [x] The outside-pointerdown dismissal allows `.indicator-more-panel` explicitly; without
      it a pointerdown on a menu item closed the menu before the click landed.

## Review

**The hit test now samples the menu's whole height** (9 points) instead of its centre, so a
hole punched anywhere fails it. A dedicated case at 393x852 pins the crossing itself: the
fixture asserts the menu *does* reach past the divider, then that the divider's own band and
the strip below it both belong to the menu. Confirmed to fail with the tier put back to
`z-index: 2` (`overDivider: false`).

Both e2e specs now locate the menu at the page, not inside the row — it is portalled away
from it.

**Regression.** `indicator-pane-sizes`, `dismiss-layer`, `chart-context-menu` (28) and
`mobile-chart-shell`, `custom-indicators`, `undo-redo` (49) all green.

---

# S/R Vol levels ranked by timeframe strength (2026-09-14)

## Ask

Improve `Distance to support (S/R Vol) %` (and its resistance twin): order the levels by
strength across timeframes, monthly stronger than weekly, weekly stronger than daily. Keep
pivot highs/lows and volume as the evidence. Goal: screen for stocks sitting at their
strongest levels.

## Research

Published practice agrees on four strength factors: the number of tests, the volume traded
at the level, the timeframe the level appears on (weekly beats hourly), and confluence of
independent methods or timeframes ([TradersPost](https://blog.traderspost.io/article/support-resistance-trading-automation),
[Alchemy Markets](https://alchemymarkets.com/education/guides/support-and-resistance/),
[Ticker Daily](https://tickerdaily.com/learn/technical-analysis/support-resistance)).
The existing `calculateVolumeSupportResistance` already scores touches, turnover, rejection
and recency 1-10 per timeframe. What it lacks is the timeframe axis, so the plan adds it as
the primary key and keeps the 1-10 score as the secondary one.

## Design

- Three tiers, all derived from the daily candle lake so every stock is covered: 1D on the
  daily bars, 1W and 1M on `aggregateSupportResistanceCandles` (the SNR filter's own path).
  Each tier runs the unchanged indicator with the shared defaults, so a tier's level set is
  exactly what the chart draws on that timeframe.
- Strength order: tier first (1M > 1W > 1D), then the level's own 1-10 score.
- The filter's `timeframe` becomes the **minimum tier**: `1D` reads all three tiers, `1W`
  weekly and monthly, `1M` monthly only. The distance is measured to the nearest level on
  the chosen side among those tiers, so a saved `1W` chip now also sees monthly levels.
- Snapshot keys on the daily row: `SRVS`/`SRVR` (daily tier, unchanged meaning),
  `SRVS@W`/`SRVR@W`, `SRVS@M`/`SRVR@M`, plus `SRVS.score`, `SRVS.score@W`, ... for the
  matched level's 1-10 score. Additive, so `SCANNER_ALGO_VERSION` goes to `scanner-v8` with
  v7 compatible.
- The table gains a `Level strength` column per S/R Vol chip (`M8`, `W6`, `D9`), sortable,
  so results can be ordered by the strength of the level they sit at.

## Checklist

- [x] scanner-core: tier keys, score keys, min-tier resolver, strength sort, validation
- [x] scanner-core: `scannerVolumeLevelSnapshotValues(daily)` computing all three tiers
- [x] services/scanner: compute in the daily snapshot row, project the tier columns, v8
- [x] app: editor "Level strength" selector, chip/column summaries, strength column, export
- [x] tests: parity per tier vs the chart indicator, union resolution, snapshot keys, scan
      projection, export reconnection, e2e
- [x] docs: ARCHITECTURE.md, memory
- [x] verify: unit suites, typecheck, lint, local snapshot worker on the local lake,
      Playwright

## Review

**What changed.** `packages/scanner-core/src/query.ts` gains the tier vocabulary
(`SCANNER_VOLUME_LEVEL_TIERS`, `scannerVolumeLevelTier`, `scannerVolumeLevelTiersFrom`), the
tier and score column names (`SRVS@W`, `SRVS.score@M`), the min-tier resolver
`resolveScannerVolumeLevel` (strongest tier first, so a tie goes to the stronger level), the
strength number `tier x 100 + score` with its `M8` formatter, and the `levelStrength:<identity>`
sort. `levels.ts` writes the score beside each nearest level and adds
`scannerVolumeLevelSnapshotValues(daily)`, which runs the unchanged indicator on the daily bars
and on their weekly and monthly aggregation. The service computes it in the snapshot worker next
to the default SNR levels (it left `computeSeriesMetrics`, whose non-daily rows no longer carry
`SRVS`), projects every tier a floor reads from the daily row, and stamps `scanner-v8` with v7
compatible. The app's editor replaces the S/R Vol "Timeframe" select with "Level strength"
(any / weekly or monthly / monthly only), the chip and column read `1D+` / `1W+` / `1M`, and each
S/R Vol chip adds a sortable `Level strength` column, reconnected on export through the chip
identity like the distance column. Table cell keys now include the column key, since two columns
share one identity.

**Semantics worth knowing.** The chip's timeframe became a floor: a saved `1W` chip now also sees
monthly levels, and an intraday timeframe on this field is refused at validation (no such tier is
computed; production had no intraday coverage anyway). The default chip is unchanged in meaning
during the rollout: a v7 row still answers it from `SRVS`, and only gains the weekly and monthly
tiers once re-stamped. Cross-timeframe confluence was researched and left out of the score on
purpose: the score must stay the chart's own 1-10 so a tier is exactly what the chart draws, and
the floor already expresses "monthly or stronger". A min-score control was also left out: applied
after the fact it would not reproduce a chart run with that minimum, because the cap and the side
alternation run after the threshold.

**Verification.** Unit: `test:scanner` (45), `test:scanner-export` (17, one new case),
`test:scanner-trendlines` (15), `test:snr` (37), Supertrend and MACD parity, all green;
`services/scanner` 207 pass. The parity suite asserts, per tier over 450 / 700 / 1500 daily bars,
that the snapshot's nearest level and score equal the chart's drawn line and label on the same
aggregation, and that 450 days yields no monthly tier. `pnpm typecheck` clean. Real data: the
service ran against the local lake, re-stamped all 51 daily rows to v8 in under 20 s, and for
AAPL, NVDA, TSLA, INTC, NKE and CSCO every stored level and score on all three tiers equals
`computeIndicatorSeries('sr-volume')` run on the same candles (36 of 36). Playwright: the rewritten
`scanner.spec.ts` case drives the floor through all three settings and checks the request, chip,
headers, distance and strength cells; passes.

**Pre-existing, not touched.** `test:scanner-levels` fails after the S/R Vol block on "nearest
resistance trend line matches the chart over 300 bars, seed 1234"; it fails identically on
`origin/main` with the S/R Vol block removed, so it predates this work (the chart's trend lines
moved in #415, the scanner's did not). ESLint reports non-null assertions in `query.ts` and the
`Object.assign` return in `scannerDefaultMultiTimeframeLevelValues`, both outside this change.

**Not done.** The snapshot-keys synthetic series drift changed from a linear ramp to one full
sine cycle so the monthly tier has a level on both sides to pin; the values are never asserted
there, only the keys. No design-gallery entry was added: no new element or token, the select and
column reuse the existing filter-panel and table styles.

# 2026-09-14 — Stop an algo-version rebuild browning out the scanner

**Reported as** "my scanner don't work". Reproduced against production: `/api/scanner` alternating
200s at 7-14 s with 502s at exactly 20.5 s, on every query including `assets=crypto`.

**Root cause.** Not the S/R Vol release, whose contents were correct. `loadBaseRowsCached`
(`services/scanner/src/scan.ts`) keyed the whole-universe row cache on `readWatermark`, which
includes `max(updated_at) from scanner_metrics`. The v8 bump (PR #418) enqueued all ~13k symbols;
the snapshot worker then wrote rows continuously, so that maximum moved between virtually every
request, the cache hit rate fell to ~zero, and **every** scan re-read all 12,983 rows — full
`values` JSONB, the fundamentals join and the correlated `missing_snapshots` subquery. That read
costs ~4 s idle and exceeded the app's 20 s `SCANNER_TIMEOUT_MS`
(`app/procharts/lib/scanner-service.ts`) under the rebuild's own write load. `/api/ready` stayed
green throughout because its scanner probe never runs a scan.

**Change.** The cache identity is split. The metrics stamp alone may be answered from rows already
held, for up to `BASE_ROWS_MAX_STALE_MS` (60 s), while one re-read runs behind them; concurrent
scans ride that in-flight read (`inFlightBaseRows`) instead of opening their own. The fundamentals
refresh, the queue state and the row counts still invalidate on the spot — they decide which rows
exist and whether the set is complete — and a `strict` scan (export, complete-series) is never
handed held rows at all.

**Review.** `services/scanner/src/scan.ts` (+ the split in `readWatermark`, `rowSetWatermark` and
`loadedAt` on the cache entry, `inFlightBaseRows`, `strict` threaded from the one call site);
`services/scanner/tests/scan.test.mts` (+2 tests and a `holdBaseLoad` gate on the fake DB);
`ARCHITECTURE.md`. `tsc --noEmit` clean; 213 tests, 209 pass, 0 fail. Both new tests were confirmed
to fail with the staleness branch disabled, so they are not vacuous. Real data: the service ran
against the local lake (51 daily rows, v8) under a loop rewriting `scanner_metrics.updated_at`
continuously — 12 consecutive scans returned 200 with the correct universe, and a `strict` scan
issued immediately after a row write returned that write, confirming exports stay exact.

**Not done, and why.** The fix removes the *blocking*, not the re-read: a background reload still
runs continuously through a rebuild, so DB load during one is unchanged. The first scan after a
restart and every strict/export scan still pay the full read. The base read itself is untouched —
it remains ~13k rows of JSONB, which is the real floor and a larger change. The deploy gate still
never runs a scan, so a future scanner-latency regression would pass it exactly as this one did;
worth closing separately. The 60 s staleness window could not be observed end to end locally
because a 51-row reload finishes in ~10 ms — its timing is pinned by the unit tests, which gate the
reload open.

# 2026-09-14 — Deploy gate runs a real scan (follow-up)

**Why.** The entry above closed with "the deploy gate still never runs a scan, so a future
scanner-latency regression would pass it exactly as this one did; worth closing separately." This
closes it. The v8 bump shipped with a green "Deploy VM" and `/api/ready` reporting
`{"name":"scanner","status":"ok"}` for the whole half hour `/api/scanner` was answering 502,
because the scanner dependency probe asks the engine's `/health` — leadership and DB connectivity —
and never what a scan costs.

**Change.** `gate_app_container` now also runs `gate_scanner_scan`, modelled on
`gate_stock_candles`: `GET /api/scanner?assets=stocks&limit=20` must return 200 carrying a nonempty
page of rows with a symbol and a finite price. `probe_scanner_scan` is three-valued — 0 in budget,
1 errored, 2 slow — so `PROCHARTS_SCANNER_PROBE_BUDGET_SECONDS` (12) and
`PROCHARTS_SCANNER_PROBE_CEILING_SECONDS` (20, the app's own `SCANNER_TIMEOUT_MS` abort) split the
failure: between them the engine is serving too slowly, past the ceiling it is the outage. An
algo-version bump degrades latency legitimately until its rebuild drains — PR #419 shortened that
window without closing it — so the ladder is longer and wider-spaced than the candle one
(`PROCHARTS_SCANNER_PROBE_ATTEMPTS` 6, `PROCHARTS_SCANNER_PROBE_RETRY_DELAY_SECONDS` 10) and a
release is refused only when no attempt lands a good scan. The message says which verdict it was,
because "slow" and "never answered" have different next moves.

**Where it runs, and where it doesn't.** Pre-cutover only, on the idle slot. `probe_deployed_app`
is re-run on every cutover attempt and again after the drain, so a scan behind its own retry ladder
would multiply through both; refusing the candidate before the flip also leaves the old container
serving, so there is nothing to roll back.

**Review.** `scripts/deploy-vm.sh` (+ the four knobs, `probe_scanner_scan`, `gate_scanner_scan`,
`validate_scanner_probe_config` wired into `main` beside `validate_cutover_health_config`, and the
call in `gate_app_container`); `scripts/tests/deploy-vm.test.sh` (+ `scanner_flaky` and
`scanner_slow` stub modes alongside `stock_flaky`, plus `scanner_down` / `scanner_pending` /
`scanner_pending_rows` / `scanner_empty` / `scanner_malformed`, and 9 assertions);
`ARCHITECTURE.md`. Suite green (35 s). The tests are not vacuous: six mutations of the
implementation were each confirmed to fail it — gate not wired into `gate_app_container`, slow scan
treated as healthy, status line unchecked, rows unvalidated, retry ladder removed, and the
slow/erroring verdicts collapsed into one message.

**Not done, and why.** The budget is a fixed wall-clock threshold, not a comparison against the
release being replaced, so it cannot catch a regression from 2 s to 10 s — only one that crosses
into the range where users start timing out. A trend check would need per-release latency history
the VM does not keep. The gate also proves nothing about crypto or index venues, which take a
different path through `executeScannerQuery`; `assets=stocks` is the venue the incident hit and the
one the engine actually serves from the lake.

# 2026-09-14 — Make the scanner's cache refresh incremental

**Follows the brownout fix (PR #419), which removed the blocking but not the re-read.** Every cache
miss still re-read all ~13k rows, which is the floor under the whole problem: it is why a miss cost
~4 s, why a rebuild hurt, and why the scanner is a poor horizontal-scaling candidate.

**Change.** `patchBaseRows` reads only the rows stamped at or after the held watermark and merges
them into the set in hand, instead of re-reading the universe. `loadScannerBaseRows` takes an
optional `since`, and now also returns `upgradingSymbols` — `upgrading` counts the whole universe,
so a delta that saw two rows cannot recompute it; the set is carried forward and adjusted per
returned symbol.

**Why it is safe.** The patch returns `null` — full read — whenever the merged set cannot be
*proved* equal to the snapshot: the fundamentals or queue stamp moved (both rewrite what a joined
row says without touching `metrics.updated_at`), the delta came back empty, or the row count
disagrees. A count below the held set is a delete, which an `updated_at` read can never reveal, and
that is short-circuited before any query since a merge can only add or replace. The bound is
`>=`, not `>`: `updated_at` is microsecond-resolution and a worker batch shares one transaction
timestamp, so an exclusive bound would drop a row written in the same batch as the one that set the
stamp. Because a patched set is provable rather than stale, `strict` scans take it too — exports
get the speedup without giving up certification.

**Review.** `services/scanner/src/rows.ts` (`since` param, `upgradingSymbols`);
`services/scanner/src/scan.ts` (`patchBaseRows`, `metricsWatermark`/`metricsCount` on the
watermark, `upgradingSymbols` on the entry); `services/scanner/tests/scan.test.mts` (+3 tests, a
`deltaLoads` counter, and the fake DB now honours the `since` bound); `ARCHITECTURE.md`.
`tsc --noEmit` clean; 216 tests, 212 pass, 0 fail. The two behavioural tests were confirmed to fail
with the patch path disabled.

**Measured, not assumed.** On a 13k-row table shaped like production: the delta is an
`Index Scan using ..._watermark_idx` with `updated_at` as an **Index Cond**, 60 rows, 3 buffers,
0.034 ms — against a 13,000-row `Seq Scan`, 200 buffers, 2.181 ms. Against the real local lake the
service served a rewritten row through the patch (`close` 230.36 → 777.77) with the universe intact
at 51, proving the SQL, the merge and the count check end to end.

**Fixture change, called out because it alters existing tests.** Five sites moved
`state.metricsWatermark` without touching the rows' own `updated_at` — a state the worker cannot
produce, and one the old code could not notice because it never read `updated_at`. They now go
through `advanceSnapshot(state, stamp)`, which moves both. No assertion was weakened.

**Not done.** The planner check used a synthetic table whose `values` document holds two keys, not
production's ~96 — it establishes the index is chosen and the row count collapses, not the true
wire-and-parse saving, which is larger. A fundamentals refresh still forces a full read; it is rare,
but the same delta treatment would fit if it ever stops being rare. The scanner HPA in
`infra/kubernetes/base/availability.yaml` (min 2 / max 6 on CPU) is still a landmine for a k8s
cutover — this change makes replicas cheaper but does not dedupe a reload across pods.

# 2026-09-14 — The phone command bar can be dragged up and down

**Reported.** A screen recording on iPhone: a finger drag moves the top command bar
vertically, the commands slide off the 38px bar and spring back.

**Root cause.** `.chart-history-control` (undo / redo) is `height: 38px` — the height of the
whole bar, hairline included — while the row it sits in is `calc(var(--chart-topbar-height) -
1px)` = 37px. Centred, it overhangs half a pixel at each end, so `.top-command-bar` measured
`scrollHeight: 38` against `clientHeight: 37`. The row is `overflow-x: auto` for the sideways
swipe, and that makes the *other* axis a scrollport too; one overflowing pixel is all iOS needs
to rubber-band a vertical drag by a whole row. A sweep of every element on the phone chart
found this row was the only vertically scrollable chrome on the page — nothing else moves.

**Fix.** `app/procharts/app/globals.css`, inside the existing `@media (max-width: 767px)`
block: undo/redo take the row's height instead of the bar's (width untouched, so the row's
horizontal metrics do not move), and `.top-command-bar` gets `overflow-y: hidden` plus
`touch-action: pan-x` so a later stray pixel cannot re-open the gesture.

**Review.** `app/procharts/app/globals.css` (two rules in the mobile block);
`app/procharts/tests/e2e/mobile-chart-shell.spec.ts` (+1 test, "the command bar travels
sideways only, never up or down": asserts `scrollHeight <= clientHeight`, `overflow-y`,
`touch-action`, and that a trusted vertical CDP touch drag leaves `scrollTop` at 0 and the
pinned menu where it rested); `design/DESIGN.md` (§ Responsive Behavior — "Sideways is the
row's only axis").

**Verified.** The new test fails on the pre-fix CSS (`scrollHeight` 38 > `clientHeight` 37) and
passes after. Full `mobile-chart-shell.spec.ts`: 37/37. `test:design-token-parity` clean. A
trusted horizontal CDP drag still scrolls the row (`scrollLeft` 0 → 657) and a vertical one
moves nothing (`scrollTop` 0, document unmoved). The rendered bar is pixel-identical to
before the fix — a 3x screenshot of `.chart-topbar` diffs to an empty bbox.

**Not done.** Only Chromium can be driven here, so the iOS rubber-band itself is not
reproduced — the fix removes its precondition (the scrollable axis) rather than the bounce.

# 2026-09-14 — PEG, the one TradingView Valuation filter we were missing

**Task.** Pick a single filter from `tradingview-stock-screener-gap.md` that the scanner does not
have and ship it exactly as TradingView ships it. Picked **Price to earning to growth (PEG)** —
Tier 1, item 1 of that document's shortlist, and a default chip on TradingView's own Stocks page.

**The document's prescription was wrong.** It marks PEG 🟢 "derivable — `peRatio / epsGrowth`,
both already on the row, pure arithmetic." Measured against the live endpoint, that division does
not reproduce TradingView's number: AAPL 1.1681 vs 38.33 / 32.61 = 1.1755, NVDA 0.2205 vs
26.85 / 125.15 = 0.2146, MSFT 0.8754 vs 28.21 / 31.55 = 0.8941. The denominator is a different
growth series, and the stored PEG does not move when the live P/E does. `america/metainfo` has
exactly one matching column, `price_earnings_growth_ttm`, so the filter is 🔵 (one column), not 🟢.
Fetching it is the only way the two agree to the digit.

**Ground truth**, captured from the live screener rather than assumed: the dialog lists it under
**Valuation** as "Price to earning to growth"; the chip reads **PEG**, subtitled *Trailing 12
months*, with seven presets — Above 3 (Extremely high), 2 to 3 (Very high), 1.5 to 2 (High),
1 to 1.5 (Moderate), 0.5 to 1 (Low), 0 to 0.5 (Very low), Below 0 (Negative) — then Manual setup;
and the Valuation column set carries a **PEG / TTM** column directly after P/E.

**Review.**
- `services/scanner/src/tradingview.ts` — `price_earnings_growth_ttm` on `FUNDAMENTAL_COLUMNS`,
  mapped to `pegRatio` in `NUMERIC_FIELDS`.
- `services/scanner/src/fundamentals-worker.ts` — `FUNDAMENTALS_SOURCE_VERSION` → v2, which is
  what that constant is for ("a column change is visible in the run history"). Nothing reads it
  back, so no rebuild and **no `SCANNER_ALGO_VERSION` bump**: `values` is replaced wholesale for
  the universe on the next refresh.
- `services/scanner/src/rows.ts` — `pegRatio` on `FUNDAMENTAL_FIELDS`.
- `packages/scanner-core/src/query.ts` — `pegRatio` on `SCANNER_SORT_KEYS`,
  `SCANNER_FILTER_FIELDS`, `SCANNER_NUMERIC_FILTER_FIELDS`, and `ScannerRow`.
- `app/procharts/features/scanner/lib/scanner-config.ts` — catalog label, Valuation group entry
  after `peRatio`, `PEG` chip label, `x` unit, the seven presets, and the Valuation column.
- `app/procharts/lib/scannerTable.ts` — export key and `ratio` format.
- `app/procharts/tests/e2e/scanner-peg.spec.ts` (new) — catalog entry, all seven presets with
  their descriptions, filtering, chip label, and the Valuation column.
- `stock-screener-filters.md`, `tradingview-stock-screener-gap.md` — PEG recorded as shipped, with
  the correction above; Valuation 8 → 9 of 24.

**Verified.** `normalizeFundamentalsPayload` against a real `america/scan` returns NVDA 0.2205,
AAPL 1.1681, MSFT 0.8754, GOOGL 0.1518, MU 0.0317, BRK.B 0.3535 — identical to the numbers
TradingView's own Valuation tab renders. The new e2e spec passes; `services/scanner` 212/212,
`test:scanner` 45/45, `test:scanner-export` 17/17; both `tsc --noEmit` clean.

**Found, not fixed.** `tradingview-stock-screener-gap.md`'s Technicals row (15 of 39) is stale:
Stochastic, Stochastic RSI, MFI, CCI and DMI all shipped on 2026-09-06, the day after the document
was written, and are still listed 🔵 missing. Its header counts (102 field ids, 95 visible) are
stale for the same reason — `SCANNER_FILTER_FIELDS` now holds 112. Re-auditing the whole document
was out of scope here.

# 2026-09-15 — Collapse the stray ProCharting-* folders into one project folder

**Problem.** `Documents/ooo/` held eleven `ProCharting-*` folders beside the project. They were
not strays: every one was a `git worktree` of this repo, so they looked like duplicated copies
of the codebase sitting outside the project.

**Findings.** All eleven were clean (no uncommitted work). Ten of the eleven branches were
already ancestors of `origin/main` — finished work that had landed, holding nothing unique,
~4.8 GB between them. The eleventh, `ProCharting-line-probe`
(`feat/hovered-line-value-probe`, `7083110`), was 1 commit ahead of main *and* its upstream was
`[gone]` — the remote branch had been deleted, so that folder was the only copy of that commit.

`git worktree remove/move` failed at first: `/usr/local/bin/git` is 2.15.0 and those
subcommands arrived in 2.17. `/usr/bin/git` is 2.50.1 — used explicitly. Nothing was deleted by
the failed attempt.

**Fix.** Pruned the ten merged worktrees with `git worktree remove --force`. Moved the
unmerged one with `git worktree move` (never `mv` — it rewrites both the worktree's `.git`
pointer and the `gitdir` backlink) to `.worktrees/line-probe`.

**Review.** `.gitignore` (+`.worktrees/`, or the nested checkout shows as untracked);
`.claude/launch.json` (the `procharts-line-probe` config still pointed at the deleted
`/Documents/ooo/ProCharting-line-probe/app/procharts` path — repointed at `.worktrees/`).
Local-only reorganization; no application code touched.

**Verified.** `git worktree list` resolves to main + `.worktrees/line-probe`; `Documents/ooo`
has one `ProCharting` entry. Moved worktree: clean status, branch and `7083110` intact, zero
stale or broken symlinks. Both checkouts boot — main on :3000 and line-probe on :3200 both
compile and render the BTCUSDT chart with live data (every `/api/*` route 200). The only
console errors are `localhost:8000` Supabase 401s (not signed in) and aborted double-fetches,
both pre-existing. Main repo diff is `.gitignore` alone. Freed ~3.6 GB.

**Not done.** `~/.codex/worktrees/ced9/ProCharting` (merged, codex-managed, outside
`Documents/ooo`) left alone. `docs/benchmarks/auto-trend-consensus-2026-09-12/delivery.md`
still cites two old worktree paths — a dated historical record, not a live reference.

# 2026-09-15 — Author a published indicator in Python, like the backtester

**Goal.** The chart's "Publish indicator" dialog accepts ProScript only. The `/backtester` page
already offers a "Python Beta" language next to ProScript, lowered to ProScript by the AST-only
`services/python-runner`. Give the indicator dialog the same choice.

## Checklist

- [ ] `services/python-runner` — `compile_indicator()` beside `compile_strategy()`:
      `indicator("Name", overlay=True)`, shared series grammar, `plot(series)`.
- [ ] `services/python-runner` — `POST /compile/indicator` route (strict body kept).
- [ ] python-runner unit tests (compiler + server).
- [ ] `services/market-data` — `PythonRunnerClient.compileIndicator()`.
- [ ] `services/market-data` — `POST /indicators/compile` route.
- [ ] market-data tests.
- [ ] `app/procharts` — `/api/indicators` POST accepts `language: 'python'` and lowers first.
- [ ] `app/procharts` — `lib/sharedIndicators.ts` publishes with a language.
- [ ] Design: proposal → gallery draw → `design/DESIGN.md` promotion for the editor language row.
- [ ] `IndicatorEditorDialog` — language select, Python default source, Python guide panel.
- [ ] Plumb the language through `chart-stage` / `chart-workspace`.
- [ ] Tests: unit + Playwright.
- [ ] `ARCHITECTURE.md`.

## Review

(filled in at the end)

# 2026-09-15 — Native mobile: a chart when you tap a ticker

Task: "work on a mobile app this session. i want see a chart when i click in a ticker."
Chosen: a full-screen chart screen, drawn natively with react-native-svg (not a WebView
of the desktop terminal).

Design flow (mandatory, ran first):
- [x] Proposed `design/proposals/native-chart-screen.md`
- [x] Drew `design/gallery/components/native-chart-screen.html` + `.pc-native-chart-*`
      recipes in `preview.css`, card in the gallery index
- [x] Reviewed with Playwright at 402x874, light + future dark, all plot/timeframe states
- [x] Promoted into `design/DESIGN.md` ("Native app chart screen") and `design/tokens.css`
      (three size tokens only: `--mobile-chart-price-size/-axis-width/-axis-height`;
      candles reuse `--mobile-positive/--mobile-negative`, grid reuses `--mobile-divider`)
- [x] Deleted the proposal

Implementation (`app/mobile/features/chart/`):
- `types/chart.ts`, `lib/timeframes.ts` (1D/1W/1M/3M/1Y/5Y -> 5m/96, 30m/120, 1d/24,
  1d/66, 1d/252, 1w/260 — every interval accepted by both venues)
- `lib/chart-geometry.ts` — pure; mirrors the gallery's `drawChart`
- `lib/chart-tokens.ts` — native mirror of the `--mobile-chart-*` tokens
- `api/chart-api.ts` — `/api/stocks` + `/api/binance`, numeric and string OHLC
- `lib/use-candles.ts` — cancellable per-timeframe load, pending instead of blanking
- `components/candle-chart.tsx`, `timeframe-bar.tsx`, `chart-screen.tsx`

Wiring: row tap opens the chart (was the quote sheet); quote details extracted to
`features/watchlist/components/quote-details-sheet.tsx` and reached from the chart's
overflow control so provenance is not lost; `BottomNavigation` generalized with
`selected`/`chartEnabled`; metro proxy allowlists `/api/stocks` and `/api/binance`.

Review notes / things found:
- The chart must render from the live collection, not a snapshot taken at tap time,
  or the header price freezes while quotes keep refreshing. Chart modal therefore
  lives in `watchlist-screen`, which owns the quotes.
- The header shows the QUOTE, not a return derived from the visible candles.
- `components/icon.tsx` `chart` glyph was a malformed path, hidden for as long as the
  destination was disabled at 45% opacity. Replaced with the gallery's line chart.
- Axis labels drop grouping separators and take range-derived precision, or BTC will
  not fit the 56px gutter.
- The canvas clips: it is sized from the previous frame's measurement.

Verification:
- `npm test` 75/75 (16 new: geometry + api)
- `npx playwright test` 30/30, three consecutive full runs
- App vs gallery measured identical: plot 402x633, 5 grid lines, 9 axis labels, no overflow
- iOS 26.4 simulator, Release build, live market data: AAPL 333.08 +0.81 (+0.24%),
  66 daily candles 12 Jun - 14 Sep
- `tsc --noEmit` and `eslint` clean; no hardcoded colors in the new CSS or app code

Known gap: the Claude Code iOS Simulator panel refused to attach ("Xcode is installed but
not selected"), and neither `idb` nor simulator tap access was available, so the native
chart was verified by temporarily booting the app into it, screenshotting, and reverting.

# 2026-09-15 — Python indicators: review (closes the checklist above)

All twelve items done. The shape of it:

**One compiler, two program kinds, two routes.** `compile_indicator()` sits beside
`compile_strategy()` in `services/python-runner/python_runner/compiler.py`, sharing the whole
series/expression grammar and differing only in its declaration, its output statement, and its
SDK surface. The kind is selected by the route (`POST /compile/indicator`), never by a body
field, so the runner's request schema stays exactly `{"source": "..."}` and the strict-body
rejection it already had keeps working. `server.py` resolves the compiler through module
globals at call time — the existing tests monkeypatch `compile_strategy` to prove the boundary
never reflects an exception message, and a captured function reference in a route table would
have silently defeated that.

**The two SDKs are disjoint on purpose.** An indicator cannot import `strategy`, the order
calls, or the risk calls; a strategy cannot import `plot`. A strategy pasted into the indicator
editor fails on line 1 by name instead of part-way through. `indicator`, `overlay`, `plot`,
`true` and `false` are reserved series names in indicator mode only, mirroring ProScript's own
`INDICATOR_RESERVED_NAMES` — a series named `overlay` would lower to a line the downstream
compiler reads as a setting.

**Python is authoring input, not a second stored dialect.** `POST /api/indicators` takes an
optional `language`, lowers a Python body first, and stores the ProScript. The hash, the row and
every reader see one language, so a Python-authored study renders, restores, dedupes and shares
exactly like a hand-written one, and displaying it never depends on the compiler being up. The
original Python is not kept: nothing reads it back (there is no edit flow for a published
indicator), unlike a backtest run, which keeps its Python because a frozen run must stay
reproducible.

**Validation lands in the same strip from two different places.** ProScript still compiles in
the browser, so a typo never costs a round trip. Python cannot — its compiler is the isolated
service — so the publish request is the validation. Both errors surface in the dialog's existing
`compilerError` strip.

**Rate limit.** The Python branch reaches a compute backend before the 50-per-user publish cap
can apply, so it carries its own `distributedAdmission` bound (20/user/min, 40/IP/min, 1
concurrent per user), under market-data's two and the runner's four.

## Files

- `services/python-runner/`: `compiler.py` (kind-parameterised `_Compiler`, `compile_indicator`),
  `server.py` (`/compile/indicator`), `README.md`, +24 tests.
- `services/market-data/`: `python-runner.ts` (`compileIndicator`, shared `lower()`, transport
  messages no longer say "strategy"), `server.ts` (`POST /indicators/compile`), `index.ts`, +10 tests.
- `app/procharts/`: `lib/indicator-python-service.ts` (new), `lib/sharedIndicators.ts`
  (`IndicatorLanguage`, `PublishIndicatorRequest`), `app/api/indicators/route.ts`,
  `features/indicators/pythonIndicator.ts` (new), `IndicatorEditorDialog.tsx` + `.module.css`,
  `chart-stage.tsx` / `chart-workspace.tsx` (prop type), `content/indicators.mdx` (new) + two
  cross-links, +2 e2e tests, +1 unit suite.
- `design/`: `code-editor-head` / `code-editor-lang` drawn in `gallery/components/code-editor.html`
  with the `.pc-code-head` recipe, promoted into `DESIGN.md` (frontmatter + prose).
- `ARCHITECTURE.md`.

## Verification

- python-runner: 63/63 (`python3 -m unittest discover -s tests`).
- market-data: 313 pass / 0 fail / 1 skip.
- app unit suite: `npm test` exit 0, no failures.
- e2e `custom-indicators.spec.ts`: 5/5, including a Python publish that asserts the request body
  and a broken-ProScript publish that asserts no request is made.
- Real chain, no mocks: python-runner on :8099 <- `PythonRunnerClient.compileIndicator` <-
  market-data `/indicators/compile` <- `compilePythonIndicator`. Happy path lowers and recompiles
  to `EMA ribbon`/price/2 plots; `overlay=False` gives an oscillator pane; a plotless source, a
  bare `import os`, and a strategy source are each rejected with their own message.
- `next build` exit 0; `/docs/indicators` renders with the sidebar and TOC.
- Dialog screenshotted in both themes, ProScript and Python; language switch computed as mono /
  26px / 4px radius, and rest/hover/focus/disabled match the gallery.
- Grep gate clean (no new hardcoded colors); `test:design-token-parity` passes; `next lint` 0 errors.

## Not done / notes

- `docs.spec.ts` fails on `main` too — the Headless UI ref-into-Fragment React 19 warning
  ARCHITECTURE.md already documents. Verified pre-existing by stashing this branch's `content/`
  changes and re-running.
- No unit test for `/api/indicators` itself: it builds its Supabase admin client at module scope
  and the route has never had one. Its new branch is covered by the service unit suite, the e2e
  request-body assertions, and the live chain above.
- `.pc-code-head` (preview.css) and the checklist entry above were swept into another session's
  commit `3a3cd6d` while this was in flight. Content is correct and present; only the attribution
  is wrong, and rewriting a shared commit to fix that is not worth it.
- `NEXT_DIST_DIR=.next-build next build` rewrites and reformats `app/procharts/tsconfig.json`.
  Reverted; use `.next-e2e` or plain `.next` instead.

# 2026-09-15 — S/R Vol: one level set on every timeframe, and a score that ranks strength

Research: `docs/reports/sr-volume-level-strength-2026-09-15.md`. Measured on 11 symbols, weights
fitted on 8 and validated on 3 held out. Two defects found: the levels only agreed across
timeframes 23% of the time, and the 1-10 score had held-out AUC 0.498 (a coin flip).

- [x] Expose the raw measurements on `VolumeSupportResistanceLevel` (volume share, occupancy,
      rest bars, failure rate). Score formula untouched so the legacy per-tier keys do not move.
- [x] New `packages/scanner-core/src/volume-support-resistance-zones.ts`: run the D/W/M tiers off
      one daily history, merge into zones, score them on the validated model.
- [x] Unit tests for the zone engine in `tests/indicators.test.mts`.
- [x] Chart `vwsr` reads the anchored zones, so 1m..1M draw identical lines. Label shows the
      confirming tiers (`S9 DWM`).
- [x] `chart-workspace.tsx`: extend the daily-source gate to `sr-volume`.
- [x] Scanner: merged zone snapshot keys, filter resolves to the **strongest** support (not the
      nearest), min-strength control replaces the tier floor.
- [x] Bump `SCANNER_ALGO_VERSION` to v9 and list v8 compatible (additive keys are never written
      otherwise — see the memory).
- [x] Verify with Playwright + devtools on a real chart across timeframes.

## Review

**What changed.** The `sr-volume` indicator no longer computes from the chart's bars. A new
`calculateVolumeSupportResistanceZones` runs the unchanged per-timeframe engine on the daily,
weekly and monthly aggregations of one daily history and merges the results into shared zones, so
the chart draws the same prices on every timeframe and the scanner's answer stops moving with the
chip's timeframe. The 1-10 strength was rebuilt on terms that were measured rather than assumed,
and the scanner filter now measures to the strongest zone on its side with a 1-10 `Min strength`
floor in place of the old D/W/M tier floor.

**The two defects the research found.** Level sets on two timeframes agreed 23.3% of the time. And
the 1-10 score did not rank anything: walk-forward over 11 symbols, score-vs-outcome r = -0.016,
and on supports AUC 0.498. Its heaviest term (50% of the weight) was `turnover / maxTurnover`,
worth a +0.6pp quintile spread, and its recency term had the wrong sign.

**Result on three held-out symbols** (TSLA, KO, ETHUSDT, never used to fit): AUC 0.499 -> 0.582 all
levels, 0.506 -> 0.556 supports. Supports rated 9+ held 74.9% against a 69.7% base (+5.2pp, was
+0.6pp), and score-10 dropped from 26.1% of levels to 5.9%, so "strongest" is finally a small set.
Verified live on BTCUSDT: 5M / 4H / 1D / 1W / 1M all draw the identical eight zones, and
`Min strength 7` cuts them to exactly the two rated 7+.

**Worth knowing.**
- `calculateVolumeSupportResistance` is byte-identical (7,958 levels compared against HEAD, zero
  mismatches). Only new read-only fields were added, so the v8 per-tier keys did not move.
- `scanner-v9` with v8 compatible. Per the memory this browns the scanner out on latency for the
  length of the rebuild (~35 min last time); it is self-healing and correctness is unaffected.
- Zones are bounded to the daily+weekly window's price range, widened a quarter. Unbounded scored
  slightly better (AUC 0.600 on supports) but put a support on SPY at 67 while it traded at 760.
- `tests/scanner-levels.test.mts` still has its pre-existing trend-line parity failure (seed 1234),
  confirmed identical on HEAD. The S/R Vol block passes.

# 2026-09-15 — Audit the Python indicator rules against the published docs

Read the shipped feature back against <https://procharts.thefiscalwire.com/docs> and asked the two
questions separately: does the compiler do what the docs say, and do the docs say everything the
compiler does.

## Checklist

- [x] Differential-test every documented indicator rule against `compile_indicator()`.
- [x] Recompile each lowered ProScript with `compileProScriptIndicator()` — nothing the Python
      compiler accepts may be refused downstream.
- [x] Compare the Python indicator surface with ProScript's own indicator grammar for gaps.
- [x] Fix `language-and-safety.mdx`, which documented only the strategy surface while
      `indicators.mdx` pointed at it as applying "unchanged".
- [x] Document the publish-route rules that lived only in code.
- [x] List `/docs/indicators` on the docs overview page and walk it in `docs.spec.ts`.

## Review

**The compiler matches the docs.** 37 + 26 probe cases through `compile_indicator()`, then every
accepted lowering fed back through `compileProScriptIndicator()`: all 28 recompiled. Verified
directly — 32 series, 5 plots, 2,000 lookback, the 5 extra reserved words, `overlay` as the only
keyword and boolean-literal-only, `plot()` rejecting an inline expression / a repeat / an undefined
name, the disjoint import surfaces rejecting on the import line, the 80-UTF-16 title (40 emoji pass,
41 fail), both quote styles refused, `percentile(-0.0)` normalising to `0`, and titles containing
`#` or `//` surviving ProScript's quote-aware `stripComment`. `SeriesFunction` in
`packages/proscript` is exactly the eight functions the Python SDK exposes, so nothing in ProScript's
indicator grammar is unreachable from Python.

**The docs were the part that was missing.** `indicators.mdx` says everything in
[Language and safety] "applies unchanged", but that page was written strategy-only: its import list
was captioned "the complete import vocabulary" and omitted `indicator` and `plot`; its accepted
program shape listed only `strategy()`, orders and risk; it banned `True`/`False` outright when
`indicator(overlay=...)` is the one place the grammar takes a boolean; its limits table had no plot
cap and called the 80-character bound "Strategy title". Fixed all four, plus the Backtester-only
framing in the intro and the security-boundary paragraph. The docs overview table never listed
Indicators, and `python-sdk.mdx`'s at-a-glance table was strategy-only.

Added a **Publishing** section to `indicators.mdx` for the rules that only existed in
`app/api/indicators/route.ts`: sign-in, the publish request being what validates Python (ProScript
compiles in the browser), catalog dedupe by lowered-ProScript hash, 50 published indicators per
account, and 20 compiles/account/minute + 40/address + 1 in flight.

## Files

- `app/procharts/content/`: `language-and-safety.mdx` (both program kinds), `indicators.mdx`
  (Publishing), `index.mdx` (overview row + framing), `python-sdk.mdx` (chart-study note).
- `app/procharts/tests/e2e/docs.spec.ts`: walk `/docs/indicators` in the sidebar loop.

## Verification

- python-runner: 63/63.
- 63 compiler probes (`compile_indicator`) + 28 downstream recompiles via `tsx`, all as documented.
- `playwright test tests/e2e/docs.spec.ts`: both specs navigate every page including the new
  Indicators step; all four edited pages render and read back correctly on the dev server.

## Not done / notes

- `docs.spec.ts`'s console-error assertion still fails, on this branch and on a clean `main` alike
  (8 × Headless UI ref-into-Fragment). Re-confirmed by stashing and re-running. Unchanged by this
  work; already tracked in the entry above.
- Two review nits left alone as out of scope: `IndicatorEditorDialog` resets **both** language
  buffers after a successful publish, discarding the draft in the language you did not publish; and
  `/api/indicators` silently treats an unrecognised `language` value as `proscript` rather than
  rejecting it.
- `00ec4dd` (#427) is an empty commit — the same tree as `8fffd74` (#426). The feature landed once.

# 2026-09-15 — The deploy gate called a serving scanner a dead one

`Deploy VM` for #429 failed its readiness gate. The run was docs-only, so the interesting
part was the verdict, not the release: six scanner probes gave four past the 20s abort
ceiling, one 502, and one valid 200 at 19s — and `gate_scanner_scan` printed
"scanner scans **never succeeded** … the scan path is broken and waiting will not fix it".
The sixth probe had just succeeded. The advice was the opposite of the right one.

## Checklist

- [x] Confirm the release was innocent and find the real cause.
- [x] Split the verdict three ways so a mixed run reads as latency, not a dead scan path.
- [x] Stub mode + test for the mixed shape; prove the test fails against the old gate.
- [x] Watch prod to recovery and confirm a redeploy would pass.

## Review

**Cause.** `slow_only` started at 1 and any single errored attempt cleared it, so the
"answered but slow" verdict required *every* attempt to be slow. A draining algo-version
rebuild never produces that: it produces a mix. The one shape the two-way split could not
name was the exact shape it was written for.

`gate_scanner_scan` now counts `answered` and `errored` separately. Nothing answered →
"never succeeded" (unchanged). Everything answered, all late → the latency verdict
(unchanged). Both → a new "were intermittent in N attempts: A answered but over the budget,
and E did not answer inside the abort", which says the engine is serving and to wait out the
rebuild. Counts are in the message because "1 of 6 answered" reads as a brownout at a glance.

The gate's *decision* was right throughout — refusing a cutover to a slot that would 502 for
users is the whole point. Only the explanation was wrong.

**The release was innocent.** The deploy was `4b4e69ca`, the squash of #429: four `.mdx`
files, one line of `docs.spec.ts`, `todo.md`. The scanner was already degraded — #428 bumped
`SCANNER_ALGO_VERSION` to `scanner-v9` and deployed **successfully** at 11:41Z, 30 minutes
earlier, and the brownout in [[scanner-version-bump-cache-brownout]] builds as the worker
churns rows rather than appearing at cutover. That is why #428's own gate passed and #429's
did not, on a change that cannot touch the scanner.

**Localising it needed one probe, not SSH.** `assets=crypto` answered 200 in 8.6s while
`assets=stocks` 502'd at 20.3s. Crypto is a direct group that skips the whole-universe
base-row read, so that pair says "the lake path is starved" and rules out a dead engine.
Note this differs from the v8 incident, where crypto failed too. Also: while the watermark
keeps moving, stocks staying slow is itself evidence the worker is still writing — a stalled
worker would let the cache start hitting and stocks would go *fast*.

**Drain time.** v9 deployed 11:41Z, recovered ~12:35Z ≈ 54 min (v8 was ~36 min; v9 computes
merged D/W/M zones per symbol, so heavier). Confirmed steady afterwards: stocks 8.8s / 1.5s /
3.4s, crypto 1.6s, all 200. The spread is the documented cache hit/miss pattern, not jitter.

## Files

- `scripts/deploy-vm.sh`: `gate_scanner_scan` three-way verdict + the comment explaining why.
- `scripts/tests/deploy-vm.test.sh`: `scanner_brownout` stub mode
  (`DEPLOY_TEST_SCANNER_BROWNOUT_FAILURES`) and a test asserting the verdict and its counts.

## Verification

- `bash scripts/tests/deploy-vm.test.sh` passes.
- The new test fails against the old gate — stashed `deploy-vm.sh` alone and it reported
  "An intermittently-serving scanner was reported as one that never answered."
- Existing scanner verdict tests unchanged and still passing: all-error still says "never
  succeeded", all-slow still says "none finished inside the budget" and still must not say
  "never succeeded".

## Not done / notes

- The brownout itself is untouched. The fix direction is still the one in the memory:
  stale-while-revalidate / single-flight on `baseRowsCache`, the `inFlight` idiom from
  `multi-timeframe-levels.ts`. Until then every version bump costs ~35-55 min of 502s on
  `/api/scanner?assets=stocks`, and the deploy that happens to follow the bump takes the blame.
- #429 was never cut over. It is docs-only, so prod simply kept the previous app image; the
  redeploy that carries it is the same one that carries this fix.
# Edit a published indicator, and keep Python Python (2026-09-15)

## Ask

> on main page we have "publish indicator" if i make an indicator it's add to community. i need
> be able to edit this indicator. while i post with python check all things is correct because i
> see now proscript while i post in python. make understandable where we define the name of the
> indicator.

## What is actually wrong

1. **Python authorship is erased on publish.** `app/api/indicators/route.ts` lowers Python to
   ProScript and stores only the ProScript. The row has no language and no authored source, so
   the picker labels a Python-authored study `ProScript` — the thing the user sees — and the
   author can never get their Python back.
2. **There is no edit path at all.** The table grants `select, insert` only, `creator_user_id`
   never leaves the server, and the route has no PATCH. A published indicator is immutable.
3. **The name is invisible until after publish.** It comes from the `indicator "Name"` /
   `indicator("Name", ...)` declaration, and nothing in the dialog says so.

## Checklist

### Design (mandatory flow, design/WORKFLOW.md)
- [x] Draw the footer name readout (`code-editor-name`) — set and unset states, both themes — in
      `design/gallery/components/code-editor.html`.
- [x] Draw the community row: language badge + owner-only edit control, in the same gallery page.
- [x] Promote both into `design/DESIGN.md` (§ Code editor) before touching app CSS.

### Data
- [x] Migration `033_proscript_indicators_authoring.sql`: `language`, `authored_source`,
      `updated_at`, constraints in the shape of `014_strategy_backtest_python.sql`, `grant update`.

### API
- [x] `POST /api/indicators` stores the authored language + source alongside the lowered ProScript.
- [x] `GET /api/indicators` returns `language`, `authoredSource`, `updatedAt`, and a `mine` flag
      derived from an *optional* bearer — never a raw `creator_user_id`.
- [x] `PATCH /api/indicators/[id]`: owner-only, same compile/lower path and the same Python
      admission gate as publish, 409 on a source-hash collision.

### UI
- [x] `lib/sharedIndicators.ts`: carry the new fields, add `updateSharedProScriptIndicator`.
- [x] `IndicatorEditorDialog` gains an edit mode (prefilled authored buffer + language, "Save
      changes") and a live **name readout** parsed from the declaration.
- [x] Guide's first entry names the naming line explicitly, in both dialects.
- [x] Picker rows read `Community · Python beta · …` for a Python study and grow an edit pencil
      on the rows the signed-in user owns.
- [x] Editing refreshes the catalog row *and* every active chart instance of that script.

### Verify
- [x] `npm test` (shared-indicators + the suites this touches).
- [x] Playwright: publish-in-Python shows Python, edit round-trips, name readout tracks the buffer.
- [x] Gallery ↔ app parity, both themes; no new hardcoded colors.
- [x] `ARCHITECTURE.md` + Review section here.

## Review

**The three things that were wrong, and what each one is now.**

*1 — A Python study came back labelled ProScript.* The publish route lowered Python to
ProScript and stored only the lowering, so the row had no memory of being written in Python and
the picker printed the storage format at the reader: `Community · ProScript v1`. The row now
carries `language` and, for Python, `authored_source` (migration 033, in the shape
`014_strategy_backtest_python.sql` already uses for backtests — inverted, because here it is
`source` that must stay the ProScript every reader compiles). A CHECK keeps the pair honest in
both directions, and `parseSharedProScriptIndicator` drops a row that claims Python and carries
none rather than labelling it Python over a ProScript buffer. The picker now reads
`Community · Python beta · Separate pane` with a `Python` kind.

*2 — A published indicator could not be edited.* `PATCH /api/indicators/[id]` rewrites the row
in place — it is the library entry everyone reads, so an edit updates it rather than forking a
copy. It proves the bearer and checks `creator_user_id` *before* compiling, answers the same 404
for "gone" and "not yours", and turns the unique-hash collision into a 409. Ownership reaches the
browser as a boolean: `GET` takes an **optional** bearer and marks rows `mine`; `creator_user_id`
never leaves the server. The pencil is drawn on `mine` rows only and the route checks again. The
dialog reopens in the dialect the study was written in, holding the author's own source, and the
save also rewrites the snapshot inside every active chart instance of that script — a renamed or
re-paned study would otherwise leave the chart drawing the old one under the new name.

*3 — Nothing said where the name comes from.* It comes from the declaration and from nowhere
else; there is deliberately no name field, because two names for one study is one too many. The
editor footer now reads the declaration back on every keystroke — `PUBLISHES AS EMA ribbon` — and
when there is none it names the line to write, in the dialect the buffer is in
(`name it: indicator("Name")`). The syntax guide's first entry was renamed to say the same thing.

**What it cost elsewhere.** The footer's leading slot used to hold a static per-language sentence
("AST-only sandbox · lowered to ProScript"). Both facts it carried are already in the dialog badge
and the syntax guide; the name was carried nowhere, so it took the slot. The 28px edit slot is
held open on every community row — without it the language label stepped left and right by 28px
from row to row and stopped reading as a column (caught in the first Playwright pass, not by a
test).

**Verified.**
- Migration applied to a scratch Postgres 15: both new constraints' `pg_get_constraintdef` output
  matches the canonical strings the idempotency guard compares against, a re-run leaves the
  constraint oids untouched, and all four CHECK cases behave (python-without-source and
  proscript-with-source both rejected).
- `npm test` — the whole 58-suite chain, exit 0; `tests/shared-indicators.test.mts` extended and
  `tests/indicator-name.test.mts` added and wired into the chain.
- `tests/e2e/custom-indicators.spec.ts` — 6/6, including a new edit round-trip: the pencil appears
  only on the reader's own row, the dialog reopens in Python with the author's source, the PATCH
  body is `{language: 'python', source}` against the row's id, nothing is published, and both the
  picker row and the chart legend follow the rename.
- Playwright screenshots of the picker and both dialog modes in dark and light and at 390px,
  against the gallery drawings; the only element overlapping the mobile dialog is `NEXTJS-PORTAL`,
  the dev-mode indicator.
- `design-token-parity` passes; no new hardcoded colors.

**Worth knowing.**
- Dedupe still keys on the lowered ProScript, so publishing Python that lowers onto an existing
  study returns that study — including its author's language. That is the pre-existing "this exact
  study already exists" behaviour, not new.
- `GET` now costs one `auth.getUser()` when a bearer is present. A signed-out read is unchanged,
  and an expired token costs the edit pencils and nothing else.
- Deleting a published indicator is still not a thing, so the migration grants `update` and not
  `delete`.

# 2026-09-15 — Distance to support (S/R Vol) % screened nothing on a saved chip

Reported as not working on GE. GE's data was never the problem: the lake's daily history,
the stored zone, the chart and the filter all agree to the digit — `SRVZS` = 303.68720230340773,
score 10, and `calculateVolumeSupportResistanceZones` run locally on the same 14,298 daily bars
returns the identical price. The chip was being discarded before it ever reached that number.

## Checklist

- [x] Verify the GE row end to end against production, not from the code.
- [x] Find why a chip on the field can screen nothing.
- [x] Accept every timeframe the field has ever written, instead of deleting the chip.
- [x] Stop the pre-rework fallback firing on rows the rework already wrote.
- [x] Unit + e2e coverage that fails without the fix.
- [x] Fix the S/R Vol e2e `a3187df` left asserting the UI it replaced.

## Review

**Cause.** Until `f59adf4` (14 Sep) the S/R Vol editor offered the full indicator timeframe
dropdown — `1`, `5`, `15`, `30`, `60`, `120`, `240`, `1D`, `1W`, `1M` — and *always* wrote the
selected one onto the chip, because the field then picked the bars the levels were rebuilt on.
`f59adf4` turned that timeframe into a tier floor and narrowed validation to `1D`/`1W`/`1M`;
`a3187df` replaced the floor with `minStrength` and stopped writing a timeframe at all. Neither
migrated the chips already saved. `isScannerFieldFilter` refused an intraday value outright, so
`normalizeScannerFieldFilters` dropped the chip: no condition applied, no column, and a scan that
silently returned the whole universe. Proven against production — `timeframe: "60"`, `"240"` and
`"5"` each returned all 12,991 stocks with no `SRVZS` in the payload, while `1D`/`1W`/`1M`
returned 4,134 / 3,465 / 2,640 with the column present.

It is worse than one dead chip. `isScannerFilterState` requires *every* filter in a saved screen
to validate, so one legacy S/R Vol chip took the entire preset down with it — in Supabase and in
`procharting.scannerPresets` alike.

The fix is the one the rework intended: accept every timeframe the field has ever carried and let
`scannerVolumeLevelStrengthFloor` read it — a tier as the floor it stood for, anything else as no
floor. A refusal here screens nothing out; it only deletes user state. `3` is still refused,
because the field never offered it.

**Second defect, same resolver.** `resolveScannerVolumeLevel` decided "is this a row from before
the zone rework?" by asking whether it carried the zone key *for the side being read*. A current
row with a resistance zone and no support zone looked legacy, so a support read fell through to
the deprecated `SRVS@W`/`SRVS@M` beside it and quoted a support the chart no longer draws — 8 of
800 sampled rows, all bond ETFs (TLT, SGOV, JPST, SHV). The gate is now "does the row carry a zone
on either side", so no support zone answers as no support.

**Not changed.** The 1% of rows whose engine finds no zone at all are still read as legacy; telling
them apart needs a version marker in the row, which is a schema change and a rebuild, not this fix.

**The e2e was already red.** `a3187df` shipped the `Min strength` UI without touching
`scanner.spec.ts`, which still drove a `Level strength` combobox of `1D`/`1W`/`1M` — it fails on
clean `HEAD`. Rewritten against the shipped editor, and the mock rows now carry the `SRVZ*` keys
production actually serves instead of per-tier keys only. 85/85 green, up from 83/84.

# 2026-09-15 — A busy lake rolled back a release that never touched it

`Deploy VM` for #432 (`2b60af5e`) failed its readiness gate and rolled back to `2854459b`.
The new slot reported
`{"name":"market-data","status":"unreachable","detail":"timeout"}` and five 502s on the
AAPL candle read. The release changed `packages/scanner-core/src/query.ts`, two test files
and two docs, and touches nothing the lake serves.

## Checklist

- [x] Establish whether the release could have caused it.
- [x] Find why the script called the lake healthy and the app slot did not.
- [x] Bound the reuse probes by the budget the app actually allows.
- [x] Stub mode + tests; prove they fail against the old script.
- [x] Make the cutover failure message name the half that failed.

## Review

**Cause: two gates, two budgets for one dependency.** `probe_market_data_service` curled
`http://127.0.0.1:8080/health` with **no `--max-time`** — the only gate curls in the script
without one were these reuse probes and the scanner's. The app's `/api/ready` gives each
dependency `READINESS_TIMEOUT_MS`, 3s, and calls it unreachable after that. So the script
waited as long as the lake needed, printed "reusing healthy services", and handed the slot a
lake the slot then refused in three seconds.

The lake's `/health` is not cheap: `healthCheck(db)` is a Postgres round trip needing a free
pool connection, and `backtests.pythonReady()` is a call into the python-runner. Both were
contended at exactly that moment, and the deploy is what contended them — the ordering is
lake → post-migrations → **scanner** → app slot, the scanner's image digest *had* changed so
it was recreated, and its snapshot and symbol workers sweep that same Postgres on boot. The
lake's digest had not changed, so it was reused and never reset.

**Why the rollback "worked".** `rollback-vm.sh` re-enters the script with an older tag, and
reuse is refused outright on a tag that is not `HEAD` — the suite already asserts this. So
the rollback recreated the lake, which is the one thing the forward deploy skipped. Its first
candle read still failed and recovered on attempt 2, and the cutover checks failed
repeatedly on the way through. Nothing about `2854459b` was healthier; it just restarted the
lake.

Both reuse probes now carry `PROCHARTS_SHARED_HEALTH_TIMEOUT_SECONDS`, defaulting to the
app's 3s. A lake too slow for the slot takes the recreate path that already existed for a
failed probe — cheaper than a rollback, and what the rollback performed anyway.

**Confirmed innocent, twice.** 25 consecutive `AAPL 1d` and 25 `MNST 5m` confirmed reads
against production 20 minutes later: 50/50 at 0.4-1.3s. Then the identical deploy was re-run
and passed — same tag, same digests, the same "reusing healthy services" for the lake and the
same scanner recreate, and the slot passed readiness 3x on the first try with one candle
retry. Nothing about the release changed between the two runs. The lake's load did.

**The message lied too.** "Public Caddy check failed (reported '2854459b…', expected
'sha-2854459b…')" printed the sha pair whichever half failed, and the pair differs only by
the `sha-` prefix the comparison already accepts — so a passing sha check read as a mismatch
while the real failure was the candle probe behind it. The two halves are judged separately
now and the message names the one that failed. Same defect class as #430.

**Still open.** `/health` costing a DB round trip and a python-runner hop means a 3s budget
is tight during a deploy by construction. Splitting liveness from readiness on the lake — it
already has a bare `/live` — is the real fix and is not this one.

# 2026-09-15 — Signed-out mobile opens on one watchlist named "Watchlist"

Signed out, the native Watchlist screen offered four sample collections — Watchlist,
Stocks, Crypto, ETFs — while the website's signed-out default is a single list named
`Watchlist` (`createDefaultWatchlistList` in `chart-workspace.tsx`). The same account with
one saved list shows one tab after login, so the signed-out state was the only place in the
product that invented a tab strip.

## Checklist

- [x] `watchlist-selectors.ts`: drop `TAB_CATEGORIES` and the `tab` parameter; the default
      collection is every seeded asset in its three section groups
- [x] `default-watchlist.ts`: replace `WATCHLIST_TABS` with the single `DEFAULT_WATCHLIST` tab
- [x] `types/watchlist.ts`: remove the now-unused `WatchlistTab` union
- [x] `watchlist-screen.tsx`: drop the `tab` state and its selection branch; signed-out tabs
      are `[DEFAULT_WATCHLIST]`, and the status line reads "Sample watchlist" (singular)
- [x] Update `watchlist-selectors.test.mts` for the tab-free selector
- [x] Update `watchlist.spec.ts` and `watchlist-sync.spec.ts` for one collection
- [x] Verify: typecheck, lint, node tests, Playwright e2e at 402px with screenshots
- [x] Update ARCHITECTURE.md

## Review

`buildWatchlistSections` lost its `tab` parameter and `TAB_CATEGORIES` with it; it now
groups whatever it is given into the same three groups it always had — the untitled market
group, `Stocks`, `Crypto`. Signed out, `sourceAssets` is `DEFAULT_ASSETS` itself: the seed's
order already equals the concatenated group order, so the flatMap it replaced was an identity.
`WATCHLIST_TABS` became `DEFAULT_WATCHLIST`, one `{ id: 'default', name: 'Watchlist' }` that
names itself after `createDefaultWatchlistList` on the website, and the `WatchlistTab` union
is gone. The screen dropped its `tab` state, so `handleTabSelect` only selects saved lists
and the bottom bar's Watchlist cell only scrolls to the top and clears the search. The status
line reads "Sample watchlist", singular, because it now describes one.

**Crypto stopped being a tab-only tier.** The old `Watchlist` tab filtered to
`['index', 'etf', 'stock']`, so collapsing to one collection without widening it would have
made the 12 seeded crypto rows unreachable. They are the collection's third group now, which
is also why the signed-out state issues two venue reads per cycle instead of one: both the
stocks lake and Binance carry members of the one active collection. Two e2e expectations
encoded the old single-venue cycle and were corrected rather than worked around — the
background/foreground test counts cycles by their stocks read, and the mixed-venue sync test
clears the sample reads once they settle so its provider assertions describe the account
collection alone. The A–Z sort assertion moved to `DJI` because the market group still leads.

**The design system said four, too.** `design/DESIGN.md` ("Native app entry screen —
Watchlist") specified the collections as Watchlist/Stocks/Crypto/ETFs and the gallery page
`native-watchlist.html` drew and switched all four, so both were promoted to the single
collection before the app change was called done. The gallery renders one tab, the untitled
market group, `Stocks` and `Crypto`, with no console errors — the same structure the app
screenshots show.

**Verified.** `pnpm typecheck`, `pnpm lint`, 74 node tests and all 30 Playwright specs pass
(`tests/watchlist.spec.ts`, `watchlist-sync.spec.ts`, `chart.spec.ts`, `account-menu.spec.ts`),
including the 320/402/768px fit tests. Screenshots at 402px confirm one `Watchlist` tab, the
untitled market group leading, and `Stocks` then `Crypto` headings within the same scroll,
with `ATOMUSD`/`BTC.D` still reading "Not supported".

# 2026-09-15 — app/mobile had no CI, and its e2e suite could not have run there

`.github/workflows/ci.yml` contained no reference to `app/mobile`. On a pull request that
changed only that directory every area job reported "skipping", leaving "Detect changed
areas" and the `CI required` aggregate as the only passing checks — a change that breaks
the Expo app merged green. The project meanwhile carries a real suite nothing ran: a tsc
typecheck, eslint, 74 node assertions, and 30 Playwright specs.

- [x] Add a `mobile` area to the `changes` filter and gate a job on it
- [x] Run typecheck, lint, the node tests and the Playwright specs in that job
- [x] Wire the job into the `CI required` aggregate
- [x] Fix what running the suite on a cold, contended machine actually exposed
- [x] Verify the job runs (not "skipping") and passes on a pushed branch

## Review

**The area filter covers more than the directory.** `app/mobile` imports
`app/procharts/features/auth/lib/{passwordSecurity,native-oauth-contract,public-auth-key}`
and `app/procharts/types/saved-watchlists` by relative path, so a change to either would
break the native client while the `mobile` area stayed false. The pattern is
`^(app/mobile/|app/procharts/(features/auth/lib/|types/))`, matching the existing
convention that filters map to consumers rather than to directories.

**`playwright install --with-deps` is not usable on this runner.** It shells out to
`sudo apt-get`, and `ARCHITECTURE.md` records that the `gha` account the runner executes as
has no sudo grant — the step would have failed on every run. The specs run inside
`mcr.microsoft.com/playwright`, pinned by manifest-list digest to the exact
`@playwright/test` version in `package.json`, with `--user "$(id -u):$(id -g)"` so the
artifacts stay owned by the runner and the next job's checkout can still clean the
workspace. Install, typecheck, lint and the node suite run directly on the runner; only the
browser leg needs the image.

**Running it cold and contended exposed a real flake, not a CI problem.** In the container
the suite failed 7 of 30, then 4, then 0, then 7 again. Exactly seven failures is one per
worker: every worker's *first* test failed and the rest passed. Two causes, both measured:

- Playwright's `webServer.url` is satisfied by `index.html`, which Metro serves without
  compiling anything, so readiness meant "the port is open", not "the bundle exists". The
  first test to call `goto('/')` absorbed a cold build measured at 5.0s for a 3.47 MB
  bundle — exactly the default expect timeout. `tests/global-setup.ts` now builds it once
  before any test starts, reading the bundle URL out of `index.html` rather than hardcoding
  Expo's query string, which would warm nothing if it drifted.
- `fullyParallel` with Playwright's default of half the logical cores put seven browsers on
  one single-threaded Metro server. Raising the expect timeout to 15s did **not** fix it
  (runs just took 2.1m to fail the same way), which is what ruled out "slightly too slow"
  and pointed at saturation. `workers` is now capped at 4 while keeping the default sizing
  below that, so a four-core runner still gets its two.

The webServer command also moved from `pnpm exec expo` to `node_modules/.bin/expo`: the
Playwright image ships Node but no pnpm, and the local bin is what `pnpm exec` resolves to
anyway.

**`pnpm typecheck` caught one of my own changes.** Sizing the worker cap with
`os.availableParallelism()` failed `tsc` — `app/mobile` has no `@types/node` and the
tsconfig includes `playwright.config.ts`. `navigator.hardwareConcurrency` is the same number
from a global the DOM lib already types, so no dependency was added.

**Verified.** Four consecutive cold container runs green at 15–19s, then five more with the
exact command CI issues, then three more after the final config — 30/30 every time, against
the 7-of-30 and 4-of-30 failures the same command produced before the fix. On the host all
four checks pass: typecheck, lint, 74/74 node assertions, 30/30 specs in 9.5s.

**Left alone deliberately.** `app/procharts`'s 557-assertion suite still never runs in CI;
that is a separate gap. `expo install --check` and `pnpm export` are still not in CI either,
and `app/mobile/README.md` now says so.
# 2026-09-15 — Native mobile: symbol page, Chart tab and chart sheets from the TradingView recording

Task: "look on this video. this another app i want you take feature that we already have in
our project and build layout like this app take the idea. this only for mobile app
interface. if you not sure for some feature or element leave it."

The recording is TradingView's iOS app: watchlist → symbol page (hero quote, mini chart,
range row) → Chart tab (full plot, bottom toolbar) → interval sheet, symbol search,
drawings, Analysis hub. Only what the project already has is carried over; everything
else (trade, news, drawings, indicators, alerts, ticks/seconds, custom intervals, adding
to a watchlist from search) is left out.

## Checklist

Design flow
- [x] Proposal `design/proposals/native-symbol-page.md`
- [x] Gallery `design/gallery/components/native-symbol-page.html` (views: overview, chart,
      fullscreen, interval, search, more; `states=1`; light + dark), `.pc-native-symbol-*`
      recipes, index card
- [x] Review vs recording frames with Playwright at 402×874
- [x] Promote into `design/DESIGN.md` + `design/tokens.css` (`--mobile-chip-radius`), delete proposal

App (`app/mobile`)
- [x] `lib/timeframes.ts`: ranges `1D 5D 1M 3M YTD 1Y 5Y All` with per-venue bar counts;
      intervals `1m 5m 15m 30m 1H 4H 8H 12H 1D 1W 1M`
- [x] `lib/chart-geometry.ts`: axis side, line/area paths, previous-close rule, last-price
      tag, crosshair lookup
- [x] `components/candle-chart.tsx`: styles, reference rule, last-price tag, scrub responder
- [x] `components/symbol-screen.tsx`: the symbol page (row tap destination)
- [x] `components/chart-screen.tsx`: the Chart tab with toolbar and fullscreen
- [x] Sheets: `interval-sheet.tsx`, `symbol-search-sheet.tsx`, `chart-tools-sheet.tsx`
- [x] `api/search-api.ts` + `lib/use-symbol-search.ts` (`/api/symbols/search`, `/api/binance/tickers`)
- [x] `lib/use-symbol-quote.ts` for a searched symbol outside the collection
- [x] `watchlist-screen.tsx`: symbol → chart navigation, Chart tab always live
- [x] `metro.config.cjs`: allow the two search GETs
- [x] Icons: expand, collapse, candles, line, area, sliders

Verification
- [x] Node tests: timeframes, geometry, search API
- [x] Playwright specs updated/added; typecheck, lint
- [x] App ↔ gallery screenshots compared
- [x] iOS simulator Release build screenshot
- [x] ARCHITECTURE.md, README, docs/mobile-architecture.md
- [x] Commit, push, PR; clean screenshots

## Review

**What the recording gave, and what was taken.** TradingView's flow is row → symbol page →
Chart tab → sheets. That structure is now the native app's: `symbol-screen.tsx` is the row's
destination (identity, hero quote with unit, labelled range return, left-axis plot with the
previous close ruled and a scrub tooltip, range row, expand control); `chart-screen.tsx` is
the Chart tab (full plot, legend, last-price tag, toolbar `SYMBOL · INTERVAL · ⋯ · ⛶`,
fullscreen); the toolbar opens the interval sheet, symbol search and a chart-tools sheet
holding chart type and the symbol's own sheets. Everything the app had no feature for was
left out rather than drawn dead: trade, news, drawings, indicators, alerts, compare, replay,
layouts, templates, financials, ticks/seconds/ranges, custom intervals, favourites,
add-to-watchlist from search.

**Ranges are per venue.** One `limit` cannot serve both venues: a stock's day is 78
five-minute bars and a pair's is 288. `resolveRange(id, venue)` carries both, and YTD counts
calendar days since 1 January (weekdays scaled 252/261 for a stock). The eleven sheet
intervals are exactly the set `/api/stocks` and `/api/binance` both accept — verified
against production for `1M`, `1w`, `8h`, `12h`, `1m` and `^GSPC` before being listed.

**The header is still the quote.** The 2026-09-15 chart screen's rule stands; the recording
adds a second, derived line and so does this: the range return from first open to last
close, labelled *past month* etc., and absent on 1D where it would restate the quote.

**Search reuses the website's routes.** `/api/symbols/search` for stocks and indices, the
Binance catalog from `/api/binance/tickers` filtered on the device (1,366 pairs, one fetch
per app session). A result the collection already carries charts that row — matched through
`getQuoteRequest`, so `^GSPC` finds SPX; anything else is quoted on its own by
`use-symbol-quote.ts`. BABA turned out to be a seed row, which is why the e2e for "a symbol
the watchlist lacks" charts SHOP.

**Found on the way.**
- `react-native-svg` text on the web inherits no font and rendered the browser's serif on
  every axis label; the old chart screen had this too and its parity claim never noticed. The
  labels now name the platform stack on the web only (`chartLayout.axisFontFamily`).
- The gallery's fixed two-decimal axis disagreed with the app's range-driven precision; the
  gallery now follows the app.
- Node's strip-types runner cannot resolve an extensionless value import, so
  `quote-presentation.ts` imports `getQuoteRequest` with its `.ts` extension; type-only
  imports elsewhere never hit this.
- A searched symbol briefly left `chartedAsset` null while its quote hook caught up, which
  would have blinked the modal; the hook answers the new identity synchronously.
- A fresh worktree's `pod install` dies in `unicode_normalize` without `LANG=en_US.UTF-8`.

**Verified.**
- Design flow: proposal → gallery (`?view=overview|chart|fullscreen|interval|search|more`,
  `?states=1`, light + dark) → Playwright captures beside the recording's frames → promoted
  into `DESIGN.md` (frontmatter + prose) and `tokens.css` (`--mobile-chip-radius`) → proposal
  deleted. Grep gate: no raw color in the new recipes or app files.
- `pnpm typecheck`, `pnpm lint`, 97 node tests (16 new: timeframes, search API, quote
  presentation; geometry extended for axis side, line/area, reference, tag, finger lookup),
  37 Playwright specs (14 chart specs rewritten/added: ranges, style toggle, scrub, Chart tab,
  interval sheet, chart tools, search, fullscreen, live Chart cell, 320/402/430 fit).
- App ↔ gallery at 402×874 with the gallery's own sample series: plot 402×563 / 402×749,
  range row and toolbar 52px, 44px targets, five grid lines, nine axis labels, one tag, no
  document overflow, no console errors; composites reviewed view by view.
- iOS 26 simulator, Release build with the embedded bundle against production: symbol page
  (BABA 109.43 USD +0.20 +0.18% today, −3.14 −2.79% past 3 months, previous-close rule, 66
  daily candles 12 Jun–15 Sep) and Chart tab (legend 109.39 +0.16, 150 daily bars, 109.38
  tag). Reached by temporarily booting into each route — no tap path exists on this machine
  (see the native-mobile-verification note) — and reverted before commit. The first simulator
  carried a stale "Open in Expo Go?" alert that also parks the quote loop (AppState inactive);
  a second, clean device was booted for the captures.

**Not done.** Adding a searched symbol to a watchlist (no native membership editing yet);
dark theme stays a design reference; `expo install --check` and `pnpm export` were not run.
# Where do I edit mine, and a delete (2026-09-15)

## Ask

> i still not see how where i can edit even after you apply this. and you need apply a delete as
> well

## What was actually wrong

The edit feature shipped and was live — prod `/api/indicators` was already returning
`language`/`authoredSource`, and `bd88151` (deployed) contains `2854459` (#431). What was missing
was a *place*: the pencil sat on the reader's own rows inside **Community**, a list of everybody's
studies, with nothing to say which rows were theirs. Finding it meant noticing that two rows in a
long list had an extra button. That is a discoverability bug, not a missing feature, and the fix is
a category rather than a louder icon.

## Checklist

### Design (mandatory flow)
- [x] Draw `My scripts` rows (with the edit stamp and the empty state) in `gallery/menus.html`.
- [x] Draw the Community `Yours` pill and the trash in the same section.
- [x] Draw the destructive confirm + a new `button-danger` in `gallery/dialogs.html`.
- [x] Promote all of it into `design/DESIGN.md` before touching app CSS.

### Data + API
- [x] Migration `034_proscript_indicators_delete.sql`: `grant delete` (and only delete).
- [x] `DELETE /api/indicators/[id]`, owner-only, sharing `authorizeOwnerWrite()` with PATCH.

### UI
- [x] `My scripts` rail category: the reader's own studies, stamped with when they last changed.
- [x] `Yours` pill on Community rows the reader published.
- [x] Trash beside the pencil, `row-action` grammar, with a confirm dialog.
- [x] Deleting drops the study from the catalog and from the author's own charts.

### Verify
- [x] Migration applied and re-applied against a scratch Postgres; grants asserted.
- [x] `npm test`, `custom-indicators.spec.ts` (7/7, new My-scripts + delete test).
- [x] Screenshots of both lists, the confirm, dark/light/390px, against the gallery.
- [x] `ARCHITECTURE.md`, `/docs/indicators`, Review below.

## Review

**The find, not the feature.** Nothing about the edit path was broken: production was already
serving `language` and `authoredSource`, and the deployed sha contained the merge. The pencil was
simply unfindable, because ownership was rendered as a *property of two rows inside a list of
everyone's studies* rather than as a place to go. So Personal gained a second category next to
Favorites — **My scripts** — listing only `mine` rows, with the pencil and the trash on each and an
empty state that says what publishing will do. Community keeps the same controls and marks those
rows with a `Yours` pill, so the two lists agree without the reader having to hunt.

**Delete.** `DELETE /api/indicators/[id]` is owner-only and shares `authorizeOwnerWrite()` with
PATCH: bearer proven and `creator_user_id` checked *before* the body is read, and "not yours"
answers exactly like "gone". The row is deleted rather than flagged — a soft delete would have to be
filtered out of every read, and the only thing it buys (undo) is not on offer, so all it would leave
is a hidden row still holding the source hash and still blocking that study from ever being
published again. Migration 034 grants the service role `delete` and nothing else.

**The confirm.** Taking a published study down is irreversible *and* reaches other people, which is
the bar a confirm has to clear here (a watchlist row gets none). So it names the study and states
all three consequences, including the one the server cannot reach: anyone who already added it keeps
their own copy, because a chart carries a snapshot of the source. That needed a new
`button-danger` — `button-primary`'s geometry with the counter-accent fill — so a destructive yes
and a constructive yes are never the same colour in the same corner of the same shell.

**Two things the tests did not cover and the browser did.**
- `next/dynamic` never resolved the confirm dialog's chunk in the e2e dev server: the state was set
  and the component sat in its loading state forever, with no console error and no failed request.
  A static import renders it immediately, and for a title, a paragraph and two buttons a separate
  chunk was never worth a round trip anyway. The editor dialog stays dynamic.
- Opening the confirm closes the picker, and it has to: `lib/useDismissLayer` hands the
  outside-pointer to *every* layer by design, and this dialog renders outside the control rack. The
  first attempt swallowed `mousedown` to keep the list alive underneath and lost to `pointerdown`;
  the second gave up and matched the editor dialog, which closes the picker too.

**Worth knowing.** The e2e mock returns `mine` directly, so it exercises the UI but not
`toIndicatorRecord()` + `readViewerUserId()`. If a published row ever shows without the `Yours` pill
for its own author, suspect `creator_user_id` on that row (the column is `on delete set null`)
before suspecting the client.

# 2026-09-15 — plot_shape: triangle/cross markers for the indicator SDK

## Task
A signal condition could not be drawn on the chart. `plot()` is the only output an
indicator has, and the painter strokes a line only between two adjacent finite points
(`drawIndicatorSeriesLine`, path length > 1), so the usual "series goes NaN between
signals" trick renders nothing at all. The marker painter already drew
triangleUp/triangleDown/cross for built-in studies; nothing could reach it from a script.

## Checklist
- [x] `packages/proscript/src/index.ts` — `plotshape <series> <shape> [position]`, shape
      types on the compiled program, condition reduced to matched bar indexes at run time
- [x] `services/python-runner/python_runner/compiler.py` — `plot_shape(series, shape=,
      position=)` in the indicator SDK surface, lowered to `plotshape`
- [x] `app/procharts/lib/indicators.ts` — shapes to `IndicatorMarker[]` in the `proscript`
      branch, pane-dependent anchor, colour by shape
- [x] `features/indicators/pythonIndicator.ts` — both editor cheat sheets
- [x] Docs: indicators, language-and-safety, sdk-reference, examples
- [x] Tests: 11 python compiler, 6 ProScript grammar, 3 painter-chain
- [x] ARCHITECTURE.md

## Review
`plot_shape()` marks individual bars instead of drawing a line. The series is read as a
condition (finite and non-zero, matching the order-rule truthiness rule); the marker is
drawn only on those bars.

- Shapes: `triangle_up`, `triangle_down`, `cross`. Position defaults by convention —
  `triangle_up` below the bar, the other two above.
- Anchor: price pane uses the bar's low/high; an oscillator pane rides the first plotted
  series and falls back to the zero line.
- Colour is chosen by shape, not by statement order, so a buy is green and a sell is red
  with no configuration. Still settings-editable.
- Plots and shapes are capped separately at five each. A program needs at least one of
  either, so a marker-only study with no `plot()` is valid — this relaxed the old
  "Add at least one plot statement" error, whose message changed in both compilers.

Verified on a live chart, not just in tests: seeded an EMA 12/26 cross study into the
guest and user layout keys in localStorage (no auth, no catalog API), reloaded, and
probed the canvas. Three `#43a047` clusters, each widening 1-2px at the top to 6-7px at
the bottom over 5-6 rows — filled triangles pointing up, at the crossover bars.

Not covered: the anchor for an oscillator study is untested against a real oscillator
pane's autoscale. A shape whose series is an oscillator value near the pane edge may sit
partly outside the visible band.
# 2026-09-15 — Mobile Chart tab: pan, pinch and long-press, as the recording moves the chart

Follow-up to #437. The user: "check again the video how i moving the chart with my fingers.
i need it able to move the chart". Frames 30–40s of the recording drag the Chart tab through
history, run past the last bar into empty space, and pinch out until the axis reads years.
Our Chart tab only scrubbed.

## Checklist

- [x] `lib/chart-viewport.ts`: pure window math — opening window, pan with right-side
      overscroll (five bars kept), pinch around the focal column (10 bars … the series)
- [x] `lib/chart-geometry.ts`: `columns` (pitch from the window, not the drawn bars),
      `lastClose` (tag clamped to the axis, rule only in range), month-year labels past 400 days
- [x] `candle-chart.tsx`: `interaction="navigate"` — hold → crosshair, drag → pan, two
      fingers → pinch; the symbol page keeps drag-to-scrub
- [x] `timeframes.ts`: load 500 bars, show 150
- [x] Gallery `?view=chart&bars=500` + DESIGN.md gestures/time-axis promotion
- [x] Unit tests (viewport, geometry, timeframes); Playwright: mouse pan, CDP two-finger pinch,
      long-press legend readout
- [x] iOS Release build still runs; ARCHITECTURE.md, README, docs synced
- [x] Commit, push, PR, merge, clean

## Review

**What moves now.** The Chart tab loads 500 bars and opens on the newest 150. One finger
drags the window — right for older bars, left past the last bar into empty space with five
bars kept, exactly the recording's over-scroll — and two fingers pinch it around their
focal column between ten bars and everything loaded. A finger held 350ms without moving
becomes the crosshair and reads the bar into the legend, so a press reads and a drag moves,
never both. Panned away from the end the last-price tag stays on the axis, clamped, with
its dotted rule only while the price is inside the range; past 400 days on screen the axis
reads *Apr 2024* instead of *18 Apr*. The symbol page keeps drag-to-scrub; its range row is
how that plot moves.

**Shape of the change.** Window math is pure in `chart-viewport.ts` (`initialViewport`,
`panViewport`, `pinchViewport`, `clampViewport` with an `overscroll` flag only the pan
sets); the geometry takes `columns` (pitch from the window, not the drawn bars) and
`lastClose`; the chart component grew an `interaction` prop and a small gesture state
machine — hold → pan | scrub, two touches → pinch — over the responder system, with
`onResponderStart` catching the second finger.

**Found on the way.**
- On the web the browser's own pinch-zoom takes two fingers before the responder sees
  them and rescales the page under the gesture; the plot now carries `touch-action: none`
  (a web style react-native-web forwards but React Native's types do not know).
- The responder is granted on the first finger only; the second arrives through
  `onResponderStart`, which is where the pinch's real starting spread comes from.
- A pinch that could overscroll pushed the whole series off the right edge when zooming
  out near the end; overscroll is a pan affordance now, a pinch keeps the last bar on screen.
- The gesture start had waited on `measureInWindow`; a move arriving first was dropped.
  Both the scrub and the pinch start synchronously now and the origin is measured on layout.
- The screens slide in, so a plot box read the instant it exists still moves; the gesture
  specs wait for two equal reads (`settledBox`) before aiming a press. That was the
  intermittent "no tooltip" failure.

**Verified.** `pnpm typecheck`, `pnpm lint`, 107 node tests (10 new), 40 Playwright specs
(3 new: mouse pan with over-scroll, CDP two-finger pinch in and out with the month axis,
long-press legend readout) — the four gesture specs also run 4× each without a failure.
Gallery `?view=chart&bars=500` draws the month-year axis with no console errors.
iOS 26 simulator, Release build against production: the Chart tab opens on the newest 150
of 500 daily BABA bars (Feb–Sep) with the 109.34 tag — reached by temporarily booting into
the route and reverted before commit. No tap path exists on this machine, so the finger
gestures themselves are proven on the web build (Playwright mouse pan, CDP two-finger
pinch, long press) and by the pure viewport tests, not on the simulator.

**Not done.** Older history beyond the 500 loaded bars is not paged in when the window
reaches the first bar; a double-tap reset is not offered.

# Candle import/save/serve performance review — September 16, 2026

Assessment only; no application code changed. Full report:
`docs/reviews/2026-09-16-candle-pipeline-performance.md`.

**Review.** Graded the whole candle path — provider import, Postgres persistence, the Next
route, the lake, the SSE relay, the crypto proxies, the browser bootstrap and the Expo app —
against one goal: fastest possible first paint. The architecture is sound and needs no
rewrite. The warm path is already ~150 ms and the database is negligible (~0.27 ms reads).

The finding that displaced everything else: the periodic candle service already exists and
has never succeeded. `Maintain Daily Market Data` has failed all 17 runs available
(2026-08-24 → 2026-09-15). `forex`, `commodities` and `bonds` abort nightly with
`Invalid --venue "forex"` although `types.ts:1` accepts them: the job never sets
`MARKET_DATA_IMAGE`, so compose falls back to a stale `procharting-market-data:local` tag
predating commit 5491933 while the running lake uses the released registry image
(`deploy-vm.sh:982`). Those 46 symbols have never had a scheduled refresh. `stocks` exits 10
every night because thousands of warrants/units/rights have no Yahoo data, which makes the
run permanently red and hides real regressions. Sampling 16 untouched large caps on 09-16,
8 (F, KO, PFE, MRK, CVX, DIS, NKE, INTC) were missing the 09-15 settled bar. Since
`partial=true` is the web's opening request, that is what those users' first paint showed;
one request repaired every one of them, timed at 0.65 s and 0.72 s, so the bars were at the
provider all along.

Second: the lake schedules an upstream tail fetch on every live read regardless of stored
freshness (`gapfill.ts:99-104`), gated only by the 10 s lease. Every pre-market "fresh"
refresh in the probe returned the bar it already had. That round trip is the entire gap
between the 0.156 s warm path and the 0.5–0.8 s cold one.

Priorities: (1) fix and monitor the nightly job; (2) skip the tail fetch when the market is
closed and the stored tail is already settled; (3) mobile needs `partial=true`, a last-series
cache and a tail poll — it fetches once and never refreshes. Explicitly rejected: a
full-universe intraday sweep and a provider-refetching integrity crawler.

**Not done.** Why large caps stay stale even when the sweep logs success is still open; it
needs the database and SSH is blocked, so the report carries the exact query. Not merged:
`deploy-vm.yml` triggers on any push to `main` with no path filter, so landing three
markdown files would run a full production deploy. The adversarial verification stage of the
review never ran, so findings not backed by a file:line I read myself are marked as
unverified leads.

# Fix the nightly candle sweep — September 16, 2026

Acts on priority #1 of `docs/reviews/2026-09-16-candle-pipeline-performance.md`. The job had
failed all 17 runs available and had never once been green.

**Review.** Three changes, one per defect.

- `services/market-data/scripts/backfill-us-market.sh` resolves the deployed image instead of
  trusting Compose. `image: ${MARKET_DATA_IMAGE:-procharting-market-data:local}` meant a
  scheduled run that left the variable unset executed a stale local build, which is why the
  sweep rejected `--venue=forex|commodities|bonds` while the running lake served `GC=F` and
  `EURUSD=X` perfectly well. It now reads the reference off the running container, logs which
  image it picked, honours an explicit `MARKET_DATA_IMAGE`, and exits 2 rather than falling
  back to a tag that can be older than production.
- The workflow stops treating status 10 as failure. The universe carries thousands of
  warrants, units and rights Yahoo has no data for, so 10 is unreachable-to-avoid and
  permanent; failing on it made the run red every night and buried the venue aborts. Fatal
  statuses still fail.
- `services/market-data/scripts/audit-tail-freshness.sh` is the new honest signal. It ranks
  mega-cap bellwethers against the newest session any of them holds, so no trading calendar
  is needed: one session of spread is normal (an unviewed symbol lacks the forming bar a
  viewed one has), two is a sweep that did not do its job. A separate 5-day absolute floor
  covers the case where everything is equally stale and ranking sees nothing. It runs via
  `docker compose exec` against the deployed lake, so it needs no image resolution.

The audit ships as an inline `node -e` payload on purpose: it must run against whatever image
is already deployed, and a new source module would not exist there until the next release.
The test extracts that exact payload from the shell script rather than copying it.

**Verified.** 323 service tests, 322 pass, 1 expected real-`flock` skip on macOS, 0 failures;
9 tests are new (3 image-resolution, 6 audit). Shell syntax checked on both scripts, workflow
YAML parsed and its step list confirmed. Note `services/market-data/node_modules` was absent
in this worktree, which fails 13 suites with `ERR_MODULE_NOT_FOUND: pg`; `npm ci` in that
directory is required before the suite means anything.

**Not done.** Defect 3 is untouched and may survive the image fix: F and KO were still missing
the 09-15 bar although the sweep logged `done, N rows written` for both. That needs
`market_ingestion_state.newest_time` against `max(time)` from the database, and SSH to the VM
is blocked. The audit is what will now catch it on the next run instead of hiding it. No
production run has exercised any of this yet.

# 2026-09-16 — S/R Vol distance: one-tap conditions, like the Auto Trend Line menu

The user: "Distance to support (S/R Vol) % in scanner page make same as Distance to support
(S/R Vol) % menu that i can adjust condition." The label is pasted twice; the referent for
"menu that I can adjust condition" is the only scanner menu that has one — Auto Trend Lines,
whose chip opens on a searchable one-tap condition list with **Adjust condition & trend lines**
underneath. S/R Vol opened straight into the typed Condition/Value editor instead.

## Checklist

- [x] `scanner-config.ts`: `volumeLevelPresets()` — eight bands built from the six operators the
      field validates; `STATIC_FILTER_PRESET_SETS` entries for both S/R Vol distance fields
      (`title`, `context: 'S/R Vol'`, `manualLabel: 'Adjust condition'`)
- [x] No `ScannerClient.tsx` change: the Min strength block already renders above the preset
      list, and `setEditingManual(availablePresets.length === 0 || …)` flips the view on its own
- [x] e2e: the resistance spec reaches Condition through **Adjust condition**; a new support spec
      covers the whole one-tap path (list contents, request shape, chip, reopen tick, floor,
      Adjust condition, back)
- [x] ARCHITECTURE.md § S/R Vol zones records the menu and why two trend-line bands are missing
- [x] Commit, push, PR, merge, clean

## Review

**What changed.** Two entries in `STATIC_FILTER_PRESET_SETS` and one preset builder — 30 lines of
data in `scanner-config.ts`. The dialog needed no code: `openFilterEditor` already opens on the
preset list whenever a field has one, `applyFilterPreset` already routes through the same
`applyFieldFilter` that writes `minStrength`, and `matchingPresetId` already re-selects the tapped
band on reopen. The **Min strength** select sits outside that ternary, so it stays visible in both
views and applies to a tapped band exactly as it applies to a typed one.

**The eight bands.** Near the zone within 1% / 2% (either side), Within 1% / 2% / 5% of the zone,
Just crossed the zone, 1% to 5% past the zone, Has not reached it. That is the Auto Trend Line list
minus **Touching line** and **Breaking out/down now**: `isScannerFieldFilter` accepts `near` and
`touches` only on a trend-line field, and no bar-level cross column is written for a zone, so both
would be rejected at validation. A rejected chip is not a no-op — it is dropped from the query and
`isScannerFilterState` then refuses the whole saved screen holding it (that is #432). So the list is
built from `SCANNER_NUMERIC_OPERATORS` alone, and "either side within 1%" is the symmetric range
`-1` to `1`, which is what `near` computes anyway.

**Verified.** `tsc --noEmit` clean; `test:scanner` 45/45; `test:snr`, `test:scanner-supertrend`,
`test:scanner-export`, `test:scanner-trendlines`, `test:scanner-slope`,
`test:scanner-macd-pivot-divergence` all pass; `scanner.spec.ts` 86/86 (one new). In the browser at
1440px and 390px: the menu opens on the list, a tap writes
`{field:'srVolumeSupportDistance',operator:'between',value:'0',valueTo:'5',minStrength:'1'}`,
the chip reads `Vol % to S 0–5`, reopening shows the tick, **Adjust condition** opens Between 0–5
and the back arrow returns to the list.

**Pre-existing, not from this change.** `test:scanner-levels` fails on
`nearest resistance trend line matches the chart over 300 bars, seed 1234`
(1140.2934933505683 vs 1061.3102026554). Reproduced on an unmodified checkout of this branch
before any edit; neither changed file is in that test's import graph.

# 2026-09-16 — Scanner trend line settings open on the chart's own arguments

**The ask.** "Distance to the support trend line in the scanner has Trend line settings. make
default same arguments as defined in a main chart."

**What was actually wrong.** Not the shipped constant: the scanner's editor and the chart's
`auto-trend-lines` study both already read `AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS`
(5/750/3/3/0.35/0/0), so the two are identical out of the box and there is nothing to align there.
The gap is the trader's own chart. Once the study is set to something else — 9 pivots, a 1,500-bar
lookback, a 0.4 ATR tolerance — the chart draws that and the scanner still screened 5/750/0.35, so
the two screens answered different questions about the same lines. The settings also went by two
sets of names: the chart says Pivot strength / Minimum line length, the scanner said Pivot bars /
Min length (bars).

**Checklist.**
- [x] Extract `automaticTrendLineOptionsFromSettings` into `packages/scanner-core` and replace the
      three hand-written copies of the `period…`-slot mapping
- [x] Move the layout-cache reader to `app/procharts/lib/chart-layout-storage.ts`, re-exporting from
      `features/chart` so `/scanner` reads the key without a cross-feature import
- [x] `lib/chart-auto-trend-line-settings.ts`: active layout → active pane's study → migrate →
      resolve sparse settings → options, or null
- [x] Seed only a NEW filter, read when the editor opens rather than during render
- [x] Keep geometry that equals the defaults implicit, so saved scans and the empty snapshot
      signature are unchanged
- [x] Point "Reset defaults" at the chart's geometry, in a saved chip as well as a new one
- [x] Name the seven settings as the chart names them
- [x] Tests: 7 node cases for the reader, 2 for the seed rules, 4 e2e; register the new suite in CI
- [x] ARCHITECTURE.md, todo.md

**Shape of the change.** `ScannerClient` holds `editingTrendlineSeed`, set in `openFilterEditor`
from `readChartAutomaticTrendLineOptions(authUser?.id ?? null)` and only when the field is a trend
line and no existing chip is being edited. `editingTrendlineOptions` is then
`editingExistingFilter ? editingExistingFilter.trendlineOptions : isCustomTrendlineGeometry(seed) ?
seed : undefined`, consumed by both the preset path and the manual editor's `filter` prop. The
ternary is on the filter's existence rather than `??` on its options, so a chip saved against the
defaults keeps screening the defaults; the seed itself is read for a saved chip too, because
"Reset defaults" has to mean one thing everywhere on this screen. `isCustomTrendlineGeometry`
is the rule `hasCustomTrendlineOptions` already applied, lifted so the seed can be asked the same
question before it is attached.

**Found on the way.**
- The layout cache is written on every indicator settings change, not only on an explicit save —
  `updateIndicatorSettings` → `setAndPersistActiveIndicators` → `replaceLayouts` → `persist()` —
  so the seed is current without the `layoutAutosave` toggle being on.
- `procharting.chartLayouts` and `procharting.activeChartLayoutId` are legacy and read-only; the
  live key is identity-scoped and holds `{ layouts, activeId }`, a different shape.
- Two of the seven inputs had an `aria-label` hardcoded in the component that disagreed with the
  visible label, so the tested name and the read name could drift apart permanently. One label now.
- `auto-trend-lines` is not a singleton, and nothing marks an instance as the main one; the active
  layout's active pane is the rule, with any other instance preferred over the shipped defaults.

**Consequences, not clamped.** A chart lookback above `SCANNER_TRENDLINE_SNAPSHOT_MAX_BARS` (2,000)
seeds a filter the snapshot will not precompute, so it runs on `refine.ts`'s traded-value-capped
candidate path and can report far fewer matches. Clamping it would mean screening a geometry the
chart is not drawing, which is the thing this change exists to stop. A seeded custom set also
registers against the four-set cap and sweeps its interval on first use.

**Verified.** `tsc -p app/procharts/tsconfig.json` clean; eslint clean on every changed file (the
two `ScannerClient` unused-import errors are HEAD's). Node: 7 new reader cases, 8
`scanner-trendline-editor` (2 new), 15 `scanner-trendlines`, 44 `indicators`, 21
`chart-layout-persistence`. Playwright: 97 specs across `scanner.spec.ts` + `auto-trend-lines.spec.ts`,
96 pass and 4 of those are new; the one failure is `ON keeps one rising support…`, which fails the
same way with every chart-side edit in this change reverted to HEAD.

**Not done.** The Supabase `chart_layouts` row is not read, so a study configured on another device
does not seed until the chart is opened in this browser.

# 2026-09-16 — scanner-levels: the Auto Trend Line parity test never learned the break rule

`npm run test:scanner-levels` was red at `5768fe0` and at every commit after it, on
`nearest resistance trend line matches the chart over 300 bars, seed 1234` — the scanner said
1140.2934933505683, the chart 1061.3102026554. It is a live parity test, computing both sides
fresh, so the two paths genuinely disagreed; there was no stale pin to bump.

## Checklist

- [x] Reproduce and probe both paths on the failing case
- [x] Root-cause: the divergence is deliberate and documented, the test models the old contract
- [x] `chartTrendlines` pairs drawn lines with detector output and compares the retained ones
- [x] Second, stacked failure: the short-series expectation predates the ready marker
- [x] Mutation-test the rule so the fix is not vacuous
- [x] Adjacent suites + full `npm test`
- [x] Commit, push, PR, merge, clean

## Review

**Two stacked failures, both the test being stale, neither a product bug.**

(The commit before `5768fe0` was not established: checking out `app/procharts` and `packages`
at a past commit leaves a hybrid tree, and its failure was a different assertion, so the "first
bad commit" is where the filter was introduced by reading, not by a clean bisect.)

**One — the parity helper.** `scannerTrendlineValues` ends with
`calculateAutomaticTrendLines(candles, options).filter((line) => !line.broken)`
(`packages/scanner-core/src/trendlines.ts`), with a comment, and ARCHITECTURE.md says the same:
the chart keeps a broken structure on screen because the exit is what a reader is looking at,
the scanner drops it because a break screen asks which level is in force *now*. `5768fe0` added
that filter and left the parity test comparing against the chart's nearest line *including*
broken ones. It passed by luck — only whenever no broken line happened to be nearer. At 300 bars
seed 1234 the detector returns two resistances, both 3-touch: a retained one 60.19 from the close
and a broken one (`breakIndex=293`) 18.79 away. The chart's nearest is the broken one. The
scanner's is the retained one. Both were right.

The helper now runs the detector itself, pairs its lines with the chart's drawn ones by index —
`computeIndicatorSeries` maps them one for one — and compares the scanner against the nearest
**retained** line. The chart's line objects carry no broken flag, because the chart draws both
kinds alike, so the flag has to come from the detector. Pairing by index is held honest by
asserting each drawn last value equals its detector projection, which also proves the chart call
and the direct call resolved the same options.

**Two — the short-series expectation.** `scannerTrendlineValues` writes its ready marker before
reading a candle, so a one-bar stock comes back marked searched rather than unmarked forever
(`b808697`). The test still expected `{}` and got `{ ATLOK: 1 }`. It now expects exactly the
ready marker, keyed through `scannerTrendlineReadyColumn` rather than a literal.

**The fix is not vacuous.** Deleting the `!line.broken` filter from the scanner puts the failure
straight back on 300 bars seed 1234, and a new `trendlineBrokenNearer >= 3` assertion makes the
walk refuse to pass unless the corpus actually reaches a nearer broken line — so the rule is
asserted against something, not against an empty set.

**The corpus had to widen for that to mean anything.** On the original three seeds exactly one
combo of nine reached a nearer broken line, so the new assertion would have rested on a single
random walk and gone red on any detector tweak that turned it off. A 180-combo sweep put the
case at 15.6%, so seeds 1, 5 and 9 joined the walk: four combos reach it now, five hits in all.

**Product code is untouched.** One file changed: `app/procharts/tests/scanner-levels.test.mts`.

**Why nobody noticed.** `.github/workflows/ci.yml`'s `build` job runs `pnpm test` for the
`packages` workspace only, and `app-image` builds the image and checks the release contract.
None of `app/procharts`'s ~50 suites run in CI, so this stayed red across every PR since
`5768fe0` without turning anything red.

# Scanner: one Auto Trend Line filter, opening on the chart dialog's geometry (2026-09-17)

## Ask

"On the scanner I have two indicators, 'Distance to the resistance trend line' and 'Distance to the
support trend line' — combine to one and make default value like in the image." The image is the
chart's Auto TL settings dialog on LUMN 1D: pivot 8, lookback 15000, touches 2, lines per side 3,
minimum line length 0, maximum line length 15000, ATR tolerance 0.4.

## Checklist

- [x] One catalog entry, `Distance to support/resistance (Auto Trend Lines) %`, searchable by
      either word; `trendlineSupportDistance` dropped from `FILTER_CATALOG` and `FILTER_RAIL_FIELDS`
- [x] `Side` select in the one-tap sheet's parameters row (sets `editingField`) and at the top of
      the manual editor (sets `draft.field`, calls back through `onFieldChange`)
- [x] Manual editor keyed without the side so flipping it does not remount and lose typed settings
- [x] `SCANNER_TRENDLINE_DEFAULT_OPTIONS` = the image's seven values, used when the chart has no
      `auto-trend-lines` study; the chart's study still wins when it has one
- [x] Settings order matches the chart dialog (ATR tolerance last)
- [x] Display vs storage split so a default filter is not announced as "Custom settings"
- [x] Node + Playwright coverage, ARCHITECTURE.md, todo.md

## Review

**The two fields stay two fields.** Combining is a UI change only. `trendlineResistanceDistance`
and `trendlineSupportDistance` keep their own `ATLR`/`ATLS` columns, rail labels, chips and saved
shapes, so every saved scan still means what it meant and nothing in `services/scanner` or
`packages/scanner-core` moved. `FILTER_LABELS` names both fields identically — that is what makes
one catalog row and one dialog name — while `FILTER_RAIL_LABELS` keeps `Trend % to R` / `Trend % to
S` on the chip and column. Flipping the side on a saved chip swaps it rather than leaving two,
because `commitFieldFilter` already removes by `editingFilterIdentity` first.

**A second constant, not a moved one.** `SCANNER_TRENDLINE_DEFAULT_OPTIONS` (8 / 15000 / 2 / 3 /
0.4 / 0 / 15000) is what a new filter opens on when `readChartAutomaticTrendLineOptions` returns
null. `AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS` is deliberately untouched: it is the server's baseline
for an absent `trendlineOptions`, the empty snapshot signature behind the bare column keys, and the
chart study's own defaults, so moving it would silently re-point every saved scan that stored no
geometry and change what the chart draws for everyone.

**Display asks a different question from storage.** Because the new opening geometry is not the
shipped constant, a filter opened from /scanner carries its settings explicitly — right for the
server, wrong for a chip that would then read "Custom settings" about settings the screen had just
handed over. `showsCustomTrendlineGeometry` compares against the scanner's opening geometry and
drives the chip suffix, the parameter summary and whether reopening a chip lands on the settings or
the one-tap list. `hasCustomTrendlineOptions` still compares against the shipped constant and still
decides what is stored. The editor's badge reads against what "Reset defaults" restores; the panel
still starts open whenever a filter carries a geometry at all.

**Consequence, stated not hidden.** 15,000 bars is above `SCANNER_TRENDLINE_SNAPSHOT_MAX_BARS`
(2,000), so a default trend-line scan now answers from `refine.ts`'s traded-value-capped candidate
path with its partial-search notice, the same path the owner's existing 9/15000 set already takes.
Lowering the default lookback below 2,000 is the one change that would put it back on the snapshot.

**Verified.** `tsc -p app/procharts/tsconfig.json` clean. eslint clean on every changed file — the
two `ScannerClient` unused-import errors are HEAD's, confirmed by linting the same file on `main`.
Node: 19 `scanner-trendline-editor` (4 new), 45 `scanner`, 17 `scanner-export`, 7
`chart-auto-trend-line-settings`, `design-token-parity`, and `scanner-levels`, which was red
before this branch rebased onto #444 and is green after it. Playwright:
`scanner.spec.ts` 92/92, two of them new. Browser check against the reference image: the seven
inputs read 8 / 15000 / 2 / 3 / 0 / 15000 / 0.4 in the dialog's own order, badge "Defaults",
one catalog row for "trend".

**Not done.** The chart's own `auto-trend-lines` defaults are unchanged — a chart with no study
still draws 5/750/3/3/0.35. Making the image's numbers the chart's shipped defaults as well is a
one-constant change, but it re-points saved scans that stored no geometry and was outside "on the
scanner".

The editor's badge and the chip use different baselines. The badge compares against
`defaultOptions` — the chart's study, which is what "Reset defaults" restores — while the chip
compares against `SCANNER_TRENDLINE_DEFAULT_OPTIONS`, because a chip renders outside the editor and
reading the layout cache during render would tie hydration to `localStorage`. For a trader whose
chart study is neither (9/1500, say) the editor reads **Defaults** and the chip reads **Custom
settings** for the same filter. Consistent on a chart set to the scanner's own geometry, or to none;
closing the gap needs the seed in post-mount state.
# 2026-09-16 — Symbol details widget: give the panel a reading order

The right bar's `.wb-widget.wb-details` was a flat wall of text. Restyle it — **the fields,
their wording and their order are untouched** — through the design system, so it speaks the
grammar its own neighbours already speak.

- [x] Measure the baseline (301px and the 204px minimum, both themes) and capture it under
      `design/qa/2026-09-16-symbol-details/`
- [x] Propose (`design/proposals/wb-details.md`), then judge three directions against the
      hard constraints before drawing one
- [x] Draw the whole widget in `design/gallery/components/symbol-details.html` — crypto,
      stock, index, futures, extended session, loading, 204px and 520px — and rewrite the
      `.pc-details` recipe in `preview.css`
- [x] Promote: four `symbol-details-*` entries in `DESIGN.md` frontmatter + a prose section
- [x] Implement in `app/procharts/app/globals.css`, CSS only, no JSX and no new tokens
- [x] Verify: app ↔ gallery computed-style parity, 19 properties × 11 elements × 2 themes
- [x] Gates: design-token-parity, no hardcoded colours in the changed block, rendered font
      family asserted by canvas width
- [x] e2e: `stock-symbols`, `production-main-page-repairs`, `watchlist-columns`,
      `watchlist-extended-hours`, `loading-states` — 37 pass, 1 pre-existing failure
- [x] todo.md

**The seven measured defects.** (1) `.wb-details-symbol-name`, `.wb-details-change` and
`.wb-details-stats-title` were all 16px/600 — three roles, one voice, so the section headings
competed with the price they exist to introduce. (2) Stat label and value were the same
`--wb-text` ink ~145px apart, with nothing to carry the eye across. (3) Nothing in the panel
set `font-variant-numeric`, so every ticking number reflowed while the watchlist rows right
above were already `tabular-nums`. (4) The two stat sections were separated by an 18px gap and
nothing else, so they read as one list. (5) `.wb-details-price-row` wrapped by overflow rather
than intent — the change span broke *inside itself*, which is why the block measured 63px.
(6) **At the panel's 204px minimum, eight of ten crypto labels wrapped to 40px inside a fixed
`height: 24px` row and overprinted the row below** — the panel became unreadable, not merely
abbreviated. (7) The company name inherited weight 400, so the identity block had no title.

**Shape of the change.** Section headings become the watchlist's own `.wb-section-label`
verbatim — 11px at `--type-micro-cap-weight` and tracking, uppercase, `--wb-section`, over a
1px `--wb-divider` hairline — because both say "a new list starts here". Every band takes the
rule including the first, so the hairline above `Market data` is what closes the quote block.
The stat row moves to `.wb-dw-row`'s 26px rhythm as a `min-height`, with `gap: var(--space-3)`,
a `--wb-muted` label that is the row's only shrinkable item (`min-width: 0` + the `.wb-row-name`
ellipsis treatment) and a `--wb-text` 600 value pinned at `max-content`. `white-space: nowrap`
on the price and the change makes each atomic, so the quote row breaks between roles at its
existing 6px row-gap and sits on one line at 520px. The name takes `--type-input-weight`.

**Found on the way.**
- `.wb-section-label` already *is* the eyebrow this panel needed — 11px/600/+0.25px/uppercase
  with a `--wb-divider` hairline above — one widget up in the same bar. The "10px micro-cap
  band" the design-system page draws was the wrong sibling to copy; 11px is the shipped one.
- The old `.wb-details-stat-row span:last-child` was a **descendant** selector, so while a
  value was pending it also matched the `<span>` that `Skeleton` renders inside `WbValue`.
  The replacement is child-scoped. It is a specificity tie, so it had to replace that rule in
  place rather than sit beside it.
- `tabular-nums` must not be declared on the block. Rubik's `tnum` set also swaps in tabular
  parentheses: inherited by a label it pulls `Trading volume (24h)` from 34px to 43px of
  bracket (**+27%**, measured at 14px) and the brackets start to read as full-width CJK ones.
  Labels are prose and never tick, so the figures carry it and the labels do not.
- The `.wb-details` rule for the quote row inherits 13px from `html, body` while the gallery
  page's body is 16px. Nothing rendered differs, but the drawn `.pc-details` now declares the
  app's base so a parity check reports no phantom diff and a leading change moves both.

**Rejected.** A tinted `color-mix` chip behind the change reads well but the wash is a new
colour and `--positive-soft`/`--negative-soft` do not exist — WORKFLOW rule 4 wants a promoted
token first, which is a bigger change than a styling pass. Dropping stat rows to 13px would
buy density but desynchronise the pixel-tuned `WbValue width={…}` skeleton props and diverge
from `.wb-dw-row`. Mono figures would obey `DESIGN.md` rule 5 and disagree with every
neighbour.

**Consequences, not hidden.** Below roughly 270px the label ellipsis is the *normal* case, not
the edge case — at 204px six of ten crypto labels truncate. That is the intended trade: the old
behaviour at that width was overprinting, and there is no tooltip to recover the text because
adding one needs JSX. The labels are fixed strings from `ASSET_DETAIL_STANDARDS` and the column
is a drag away from being wider.

**Verified.** App ↔ gallery parity: 0 differences in either theme across `fontSize`,
`fontWeight`, `lineHeight`, `letterSpacing`, `fontVariantNumeric`, `textTransform`,
`whiteSpace`, `overflow`, `textOverflow`, `minHeight`, `marginTop`, `paddingTop`,
`borderTopWidth`, `gap`, `justifyContent`, `display`, `alignItems`, `flex`, `minWidth` on 11
elements. At 204px in both themes: every stat row exactly 26px, max label lines 1, min gap 6px,
`bodyOverflowX` 0. Rendered family asserted by canvas `measureText` — 87.61px for
`1,234,567.89`, i.e. Rubik, not Geist (82.94) and not mono (100.82).
`test:design-token-parity` green (2051 bare `var()` references all declared); no hex or `rgba(`
outside `var(--…)` in the changed block. Playwright: 37 pass across `stock-symbols`,
`production-main-page-repairs`, `watchlist-columns`, `watchlist-extended-hours` and
`loading-states`. One failure, `QA-03 More exposes chart actions…` at 390×844, is
**pre-existing**: it fails identically with `globals.css` reverted to HEAD, and it is looking
for a chart-toolbar button rather than anything in this widget. At 520px the quote row
collapses to one line and 0 of 10 labels truncate. Before/after captures in
`design/qa/2026-09-16-symbol-details/`.

**Not done.** The extended-session quote row is styled and drawn in the gallery but its *app*
render was not photographed: it needs a US stock inside pre/post hours, which a local crypto
chart cannot produce. The Data window next door still has full-ink labels and no band — the
same drift this pass fixed here, left alone because it is a different widget.

# 2026-09-17 — Scanner: a Buy/Sell filter for the "Boris Roitbreg 50/150" Community indicator

The ask: scan stocks for the published ProScript indicator's signals, choosing Buy or Sell from a
dropdown, a timeframe, and a calendar window ("30" = fired between asOf−30d and asOf). Deleting the
indicator from the Community library must remove the filter automatically.

## What the indicator is

`GET /api/indicators` returns exactly one Community study, id `710cde01-38c7-47e7-b2f7-753ccf4a0169`,
titled **"Boris Roitbreg 50/150"** (the stored title carries that spelling; it is not ours to fix).
Authored in Python, stored as ProScript. SMA 50 over SMA 150, the 150 above its own 30-bar average,
a 30% pole off the 40-bar low, an ATR(20)/ATR(100) squeeze at or under 0.9, price above the 150;
`buy_signal = crossover(buy_state, 0.5)`, `sell_signal = crossunder(close, slow * 0.9)`. Two
`plotshape` statements, no plots.

## Measurements taken before designing (51 real stock series, 114,689 daily bars, local lake)

- **Cost** `runProScriptIndicator` on full tails (deepest 11,526 bars): p50 **0.33 ms**, p99
  **3.04 ms**. A 13,000-symbol pass is **~6.9 s** single-threaded — about 7× cheaper per symbol than
  the Auto Trend Lines the snapshot already carries every refresh.
- **Selectivity** 14/51 ever fired a buy; buys inside 30d: **0/51**, 90d: 0/51, 365d: 1/51. Sells
  inside 30d: 6/51. The gates want a 30% pole with contracting volatility — a small/mid-cap setup —
  so a mega-cap sample is nearly empty *by construction*.
- **Therefore `refine.ts` is not an option.** Its candidate cap is ordered by traded value, which is
  exactly the mega-cap end where this indicator never fires. It would reproduce the "MACD Divergence
  buy looked like it had no matches" bug named in `refine.ts:43-50` verbatim. Precompute.
- **Warm-up** The synthetic scare (first signal pinned to relative index 178 regardless of data) does
  **not** reproduce on real bars: 0/36 window-runs put a first signal in [176,180]. Window-start
  sensitivity is real but confined to signals 2+ years old — 43/51 symbols report an identical
  last-buy/last-sell date across 900/1100/1300/1400-bar windows, and every disagreement is older
  than 2024. A fixed, generous window keeps it out of any lookback a user can ask for.

## The design, and why it is the trend-line mechanism rather than a new one

Verified by reading `enqueueTrendlineSweep` (`trendline-settings.ts:123-137`): it re-queues from
`scanner_metrics` with **no `algo_version` predicate**. So the registry+sweep pattern reaches every
row without a `SCANNER_ALGO_VERSION` bump and without the rebuild brownout. Values therefore live in
`scanner_metrics.values`, exactly where the trend-line sets put theirs — not in a new table.

- One new filter field, `proscriptSignal`. The field id is a fixed literal because
  `ScannerFilterField` is a compile-time union; the indicator's UUID rides as a filter *property*,
  the way `trendlineOptions` carries settings.
- Stored keys hold the **bar time of the last fire per side**, not a boolean, so one stored value
  answers every N the user can type.
- Registry `scanner_proscript_signals` keyed (venue, interval, indicator_id) with
  `indicator_id references proscript_indicators(id) on delete cascade` — the deletion guarantee at
  the data layer — plus `source_hash`, `last_used_at`, `swept_at`.
- `source_hash` on the row is what survives `PATCH /api/indicators/[id]`, which rewrites `source`
  under a stable id where no foreign key can see it. A hash mismatch clears `swept_at` and recomputes.
- The sweep is a **claim**, never a side effect of the insert.
- `query.ts` validates the UUID's *shape* only. It is synchronous, pure and shared with
  `services/scanner`, so it can never ask whether a row exists — and `isScannerFilterState` uses
  `.every(isScannerFieldFilter)`, so one filter that fails to validate annihilates the user's whole
  saved preset. Existence is enforced where it is known: the picker stops offering a deleted
  indicator, and the registry row is already gone.
- No table column. Two independent annihilation paths (`.every(isScannerFieldFilter)` and
  `isScannerSort`, which `normalizePersistedScannerFilterState` never rescues) punish a computed
  sort column whose filter stops validating. `macdDivergence` contributes none either.

## Checklist

- [ ] `packages/proscript` reachable from `services/scanner`: `tsconfig.json` include + Dockerfile COPY
- [ ] `packages/scanner-core/src/query.ts` — field, signal union, request, key builders, guards,
      `isScannerFieldFilterActive`, collect/resolve, `normalizeScannerFieldFilters`, identity
- [ ] `app/procharts/lib/scanner.ts` re-export barrel
- [ ] Signal computation in `packages/scanner-core` (fixed window rule, warm-up margin) + unit test
- [ ] Migration: `scanner_proscript_signals` registry with the cascade
- [ ] `services/scanner`: registry module, snapshot-worker wiring, scan registration + sweep claim,
      `/coverage` reporting
- [ ] Scanner UI: indicator picker, Buy/Sell, timeframe, days — gallery first, then DESIGN.md
- [ ] Prune chips whose indicator no longer exists, without destroying the rest of the preset
- [ ] Tests: `.mts` unit, scanner service, Playwright e2e
- [ ] ARCHITECTURE.md
- [ ] Review section in this entry

# 2026-09-17 — Scanner: Playwright cover for the Indicator signal filter, and the repair it never ran

`app/procharts/tests/e2e/scanner-proscript-signals.spec.ts`, four cases: the catalog entry and its
four controls, applying one and the `indicatorId`/`indicatorHash`/`withinDays` it sends, a saved
screen whose study was deleted, and a saved screen whose study was edited.

## Review

**Bug found, by the last two cases.** The library effect's prune/rewrite was unreachable. It has
`[]` deps, so it ran once at mount against `{ ...DEFAULT_SCANNER_FILTERS }`, which never holds a
`proscriptSignal` chip — and the *current* filters are not persisted anywhere, so the only way a
saved chip enters `filters` is `applyPreset`, which fires on the preset dropdown long after that
effect resolved and exited. Measured, before the fix:

- deleted study: the chip survived and rendered its own uuid where the title goes —
  `710cde01-38c7-47e7-b2f7-753ccf4a0169 1D · Buy signal · last 30 days`
- edited study: the stale fingerprint `cf408b9af7d2` rode into `/api/scanner` instead of the
  current `0dad8100b4db`

**Fix.** `repairProScriptSignalFilters(state, library)` lifted out of the effect verbatim as a pure
module-level function and called from both places a chip and the library can meet: the effect (the
library lands under a screen already open) and `applyPreset` (a saved screen is opened after it
landed). It returns the state it was given when there is nothing to repair, and when the library is
still `null` — that case is not an empty library, and the effect covers it a moment later.

**Verified.** 4/4 green on the new spec. No regressions: 93/93 on `scanner.spec.ts` +
`scanner-peg.spec.ts`, `tsc --noEmit` clean. Screenshots the existing suite writes were removed.

**Not done.** Not committed: this worktree has another session's uncommitted work in it, and
`app/procharts/package.json` changed underneath this one mid-run.

## Review — Indicator signal filter (2026-09-17)

**Shipped.** A `proscriptSignal` filter: pick a Community study, Buy or Sell, 1D or 1W, and a
calendar window in days. It precomputes into `scanner_metrics.values` through a registry
(`scanner_proscript_signals`, migration 035) that cascade-deletes with the study.

**Verified against real data, not fixtures.** A scanner service on the local lake (51 stock daily
series) reproduced an independent standalone computation of the same study exactly, on five
windows: sell/30d → 6, sell/90d → 14, buy/30d → 0, buy/90d → 0, buy/365d → 1 (INTC). In the browser
the chip reads `Boris Roitbreg 50/150 1D · Sell signal · last 90 days` and the header count is 14.
Registering the study on 1W was observed claiming a sweep (`claimed a ProScript signal sweep for
stocks/1w … 51 of 51 candidates are missing its values`) and filling it; `/coverage` then reported
`interval 1w, symbols 6, missing 0`.

**The deletion guarantee, end to end.** With a saved screen holding a Price chip and a study chip,
deleting the study row took its registry rows to 0 by cascade with no application code involved,
`GET /api/indicators` returned `{"indicators":[]}`, and reopening the saved screen showed the Price
chip intact and no trace of the study.

**Two bugs found by testing, both real, both fixed.**

1. *The sweep was never claimed.* `stripScannerLocalFilters` did not strip this field, so the
   candidate pass applied a condition whose values do not exist yet, found nothing, reported zero
   pending and asked for no sweep — the study would have stayed dark while its filter looked
   perfectly valid. Found by running a live scan, not in review. Trend lines are stripped for
   exactly this reason.
2. *The delete/edit repair was unreachable.* The library effect had `[]` deps and ran once at mount
   against the default filter state, which never holds one of these chips; the current filters are
   not persisted, so a saved chip only ever arrives through `applyPreset`, long after. Lifted to a
   pure `repairProScriptSignalFilters(state, library)` called from both. Found by the Playwright
   cover.

**Measurements that decided the design.** ~0.33 ms/symbol median (p99 3.04 ms on full tails), ~7×
cheaper than one Auto Trend Line set, so ~7 s for 13,000 stocks. Buys are genuinely rare — 14 of 51
mega-caps ever, none inside 90 days — which is why `refine.ts` was ruled out: its candidate cap is
ordered by traded value, the exact end of the market where this study never fires.

**Warm-up.** `crossover(state, 0.5)` fires at a fixed offset from the start of whatever array it is
handed, because a non-finite operand compares as a finite 0. Each study is run twice, 7 bars apart,
and only bars both passes agree on are kept. On real data 0/36 window-runs put a first signal at the
synthetic warm-up index, and 43/51 symbols already agreed across four window sizes; every
disagreement was older than 2024.

**Not done, deliberately.** On a sparse interval the scan reports "being calculated for 51 of 51
candidates" forever, because most stocks have no native weekly series at all. This is pre-existing —
the shipped Auto Trend Line filter reports the identical 51/51 on 1W — so it was left out of this
change and raised as its own task. `1M` and the intraday intervals are not offered: the study needs
179 bars, which is fifteen years of native monthly ones.

# 2026-09-17 — Scanner: stop a sparse interval reporting a wait that never ends

The ask: on `1w`/`1M` most stocks have no `scanner_metrics` row at all, so they can never carry a
precomputed condition's keys — yet the pending count is taken over the *daily* base rows, and the
scan warns that results are incomplete "until the snapshot refresh finishes" forever. Apply the fix
to the Auto Trend Line path and to the ProScript-signal path, which are the same shape.

Stacked on PR #448 (`claude/roitberg-indicator-scanner-7cec2a`), because `proscriptPending` exists
only there. The trend-line half is pre-existing on `main` — the #448 entry above records it under
"Not done, deliberately".

## Checklist

- [x] Reproduce both halves on a live local scanner (51 daily series, 6 native weekly)
- [x] `loadScannerTechnicals` returns `symbolsByInterval` — no extra query
- [x] One `snapshotConditionCoverage` helper, used by both conditions
- [x] Restrict the sweep's `unready` set the same way, not just the wording
- [x] Disclose the sparse rows instead of counting them: `technicals.unsupported`'s vocabulary
- [x] Decide strict-mode semantics and pin it in a test
- [x] Unit tests that fail on the old behaviour, both directions
- [x] Verify end to end against a live service, both conditions, before and after
- [x] ARCHITECTURE.md

## What was actually wrong

`candidatesWithoutLocalFilters()` is the daily base-row set. Both conditions counted "rows missing
the ready marker" over it, so on `1W` the 45 stocks with no weekly row were indistinguishable from
45 stocks a sweep had not reached yet.

The wording was the visible half. The real one: that same row set is what `unreadyTrendlineRequests`
/ `unreadyProScriptRequests` is derived from, and those are handed to `claimTrendlineSweep` /
`claimProScriptSweep`. Rows that can never be marked kept the request "unready", so every scan past
the retry window re-claimed and re-enqueued a **full-interval sweep** — permanently, for a set that
was already complete.

## The fix

`loadScannerTechnicals` already runs one query per interval and sees every `(venue, interval,
compatible-version)` row. It now returns `symbolsByInterval` built from those rows — collected
**before** the `finite()` check, so a maintained row whose projections are all null still counts as
present; that row is precisely what a sweep exists to fill, and hiding it would trade this bug for
its mirror image. Zero extra queries.

`snapshotConditionCoverage` in `scan.ts` takes the candidates, the requests, that map and an
is-ready predicate (`Number.isFinite` for trend lines, `=== 1` for studies) and returns
`{ unready, candidates, pending, unmaintained }`. A row is pending for a request only if it holds a
series at that request's interval; `candidates` is the union of those rows; `unready` only names a
request some *maintained* row is still missing.

The excluded rows are disclosed, not dropped silently: *"The scanner snapshot does not maintain a
1w series for 45 of 51 candidates, so this condition cannot match them."* Deduped by interval, since
both conditions count the same rows.

**Strict mode warns rather than throws here.** Sparsity is permanent, and `ScanUnavailableError`
exists to stop a scan answering a condition it could not *yet* evaluate. Throwing would fail every
weekly export for good — the same never-ending wait in a different costume. The fundamentals-age
warning already draws that line; a `pending > 0` wait still throws.

On `1D` the check is a no-op by construction: `loadScannerBaseRows` and `loadScannerTechnicals` read
the same table at the same interval under the same version predicate, so every base row has a daily
row. A test pins that.

## Verification

**Unit** — `services/scanner/tests/scan.test.mts`, 5 new tests, 230 pass / 0 fail across the suite.
The test fake was wrong in a way that mattered: it served `state.technicals` for every interval, so
it modelled a daily base row with no daily metrics row, which Postgres cannot produce. It is now
interval-aware (`technicalsByInterval`), and the daily set is the base set.

Both failure directions are guarded — reverting the presence check fails the two sparse-interval
tests; moving `present.add()` after the `finite()` check fails six, including the three that existed
before this change.

**Live, against `127.0.0.1:8090` on the local lake** (51 daily series, 6 weekly: AAPL, AMZN, GOOGL,
IWM, MSFT, SPY). Same request, same database, pre- and post-fix. `SCANNER_*_SWEEP_RETRY_MS=1` to
make the re-claim observable in one session (note `intFromEnv` rejects `0`).

| | pre-fix | post-fix |
|---|---|---|
| Trend line 1W warning | "being calculated for 45 of 51 … until the refresh finishes" | "does not maintain a 1w series for 45 of 51 candidates" |
| Trend line 1W coverage | candidates 51, evaluated 6, complete **false** | candidates 6, evaluated 6, complete **true** |
| Trend-line sweep claims, 3 scans | **3** | **0** |
| ProScript 1W (sweep complete, `/coverage`: `1w, symbols 6, missing 0`) | "being calculated for 45 of 51" | disclosure only, complete **true** |
| ProScript sweep claims, 3 scans | **3** | **0** |
| 1D, both conditions | unchanged | unchanged (51/51, no warning) |

A newly registered study still reports honestly: 1W said *"being calculated for 6 of 6"* **and** the
45-row disclosure — two true statements — then went to disclosure-only once the sweep drained.

**UI, in the dev app at `/scanner` against that same service.** A 1W "Near line within 2%" chip on a
freshly registered settings set showed both notices, then, once the sweep drained and the results
were refreshed, only *"The scanner snapshot does not maintain a 1w series for 45 of 51 candidates,
so this condition cannot match them."* — no "Incomplete results" banner, and the footer reading
**"All results loaded"** rather than "From a partial search", which is what it said before.

`ScannerNotices` renders any non-truncation warning as a notice and keys its banner on
`localSeries.complete`, so nothing in the app was coupled to the old phrasing; both e2e tests that
touch coverage stub the payload through `page.route`, so neither moves.

**Out of scope, but the same shape.** The `/scanner` chip defaults to the chart dialog's geometry
(`lookbackBars: 15000`), which is above `SCANNER_TRENDLINE_SNAPSHOT_MAX_BARS`, so by design it takes
the per-scan path instead — and `refine.ts` there says *"Candle history is unavailable for 45 of 51
candidates"*, counted the same way over the same daily universe. A different mechanism, not touched
here; worth its own look.

The verification study was inserted into the local `proscript_indicators` and removed afterwards
(the registry rows went with it by cascade), so the local Community library is as it was.

## Review

- `services/scanner/src/rows.ts` — `TechnicalsResult.symbolsByInterval`, populated before the value
  check. No new query, no change to `bySymbol` or `unsupported`.
- `services/scanner/src/scan.ts` — `snapshotConditionCoverage` plus the two call sites; the sweeps
  now receive a restricted `unready`; one deduped disclosure warning after both blocks.
- `services/scanner/tests/scan.test.mts` — interval-aware fake, ProScript registry support in the
  fake, 5 tests.
- `ARCHITECTURE.md` — one paragraph in the sweep-trigger section.

Not touched: `RefineCoverage` keeps its three fields — the disclosure is a warning string, and
adding a count would ripple into the app for no decision it would change. `refine.ts`, the SNR block
and the per-scan paths are unchanged; SNR is rebuilt daily for every symbol, so it has no sparse
interval to get wrong.

# 2026-09-17 — Scanner: the per-scan path had the same never-ending wait

The ask: `refine.ts` reports *"Candle history is unavailable for N of M candidates. Results are
incomplete until their history is available"* with both counts taken over the **daily** base rows —
the defect PR #449 just fixed for the snapshot-precomputed conditions, in the one path that reads
the candle lake directly. Reproduced at `/scanner` with an Auto Trend Line chip at 1W on the chart
dialog's default geometry (`lookbackBars: 15000`, above `SCANNER_TRENDLINE_SNAPSHOT_MAX_BARS`, so it
correctly takes the per-scan path): *"unavailable for 45 of 51 candidates"* against a lake holding
51 daily series and 6 native weekly ones. The 45 have no weekly candles at all, so nothing arrives.

#449's own entry flagged this as "out of scope, but the same shape; worth its own look."

## Checklist

- [x] Confirm the local lake still matches the repro (51 daily / 6 weekly, distinct symbols)
- [x] Find refine's equivalent of "the row set that can carry a value" — reuse a read it issues
- [x] Classify a dropped row by interval, before any geometry runs
- [x] Take the coverage counts over that set; disclose the rest instead of counting it pending
- [x] Keep the wait — and the strict refusal — for what is left after the subtraction
- [x] Unit tests that fail on the old behaviour, and two that must not move
- [x] A/B a live local scanner pre- and post-fix, 1W and 1D, interactive and `strict`
- [x] ARCHITECTURE.md

## What was actually wrong

Two things wearing one message. The row a scan drops at `refine.ts` is dropped because
`selectCandleTails` returned nothing for it at that interval — which means the lake holds no series
for that symbol there, permanently. Calling that "incomplete until their history is available" tells
someone to wait for something that is never coming, and `strict` turned it into a **413 that every
weekly export would get forever**.

The counts were mixed as well: the numerator was taken over `resolved` (the possibly truncated set)
and the denominator over `candidates` (the full one), so a truncated scan reported a ratio of two
different populations.

## The fix

No new query. `selectCandleTails` already answers presence — a symbol with no series at an interval
comes back with no candles — and `refine.ts` was already reading it. A presence pass now runs before
the geometry, records each missing `(interval, symbol)` in `sparseByInterval`, and examines **every**
requested timeframe rather than bailing at the first, so a query naming both a 1D pivot and a 1W
trend line reports each interval honestly. Those rows leave `coverage.candidates` — counted once
however many intervals they are missing — so `complete` is true without them, and they are disclosed:

> The candle lake holds no 1w series for 45 of 51 candidates, so these conditions cannot match them.

Denominator is `resolved`, the only rows presence was read for; candidates past the cap are already
disclosed by the truncation warning.

Warned, never refused, for the same reason #449 gave: sparsity is permanent, so failing the export
for good is the never-ending wait in a different costume. What survives the subtraction keeps the
old message *and* the old `RefineLimitError` — a candidate that holds every series it was asked for
and still resolved nothing is an anomaly that can clear. Reachable today only through the SNR block
(`multiTimeframeValues` has no entry for a symbol with no daily history), and pinned by a test.

On 1D the whole block is a no-op by construction: a base row exists because the snapshot worker
derived it from daily candles.

## Verification

Live local scanner on `:8090` against the real lake (51 daily / 6 weekly confirmed in SQL first),
same request body A/B'd across the two builds:

| 1W, Auto Trend Line, `lookbackBars: 15000` | before | after |
| --- | --- | --- |
| `coverage.localSeries` | `{51, 6, complete: false}` | `{6, 6, complete: **true**}` |
| warning | "unavailable for 45 of 51 … until their history is available" | "holds no 1w series for 45 of 51 …" |
| `strict` (export) | **413**, permanently | **200** with the disclosure |
| matched rows | AAPL, MSFT, AMZN, GOOGL, IWM | identical |
| 1D, same filter | `{51, 51, true}`, no warning | unchanged |

The result set never moved — only what the scan says about it.

Unit tests fail in both directions: the three new coverage tests fail on the pre-fix file
(`candidates: 51, complete: false` against the expected `6`/`true`), while the 1D-unchanged test and
the wait-still-refuses test pass on both builds, which is what makes them regression cover. Full
scanner suite: 236 tests, 231 pass, 5 skipped (the Postgres-gated ones).

**UI**, in the dev app at `/scanner` against that same service, on the real path: "Add filter" →
*Distance to support/resistance (Auto Trend Lines)* → timeframe **1 week** → "Near line within 2%",
which is the chip that opens on `lookbackBars: 15000` and so takes the per-scan path by design.
Restarting the service on each build and hitting Refresh flips it back and forth:

| | before | after |
| --- | --- | --- |
| notice | "Candle history is unavailable for 45 of 51 … until their history is available" | "The candle lake holds no 1w series for 45 of 51 …" |
| footer | **"From a partial search"** | **"All results loaded"** |
| matched row | SPY | SPY |

The "Incomplete results" banner fired in neither build — `ScannerNotices` suppresses it whenever an
informational warning is present, and both messages are informational — so the footer is the visible
half, which is the line users read. Nothing in the app was coupled to the old phrasing.

## Review

- `services/scanner/src/refine.ts` — `sparseByInterval` accumulated across history batches; a
  presence pass before the compute loop; the tail block splits the permanent gap from the wait.
  `RefineCoverage` keeps its three fields.
- `services/scanner/tests/refine.test.mts` — a presence-aware `sparseDb`, 5 tests.
- `ARCHITECTURE.md` — one paragraph in "Conditions rebuilt per scan".

Not touched: the SNR block's own behaviour, the candidate budget, the truncation warning, and the
existing guard inside the compute loop (now unreachable, kept local to the loop that depends on it).

# Scanner: S/R Vol distance filters open on the chart's own zone geometry (2026-09-17)

## Ask

Give the two S/R Vol distance filters — "Distance to the support zone" / "Distance to the resistance
zone" — an adjustable geometry, the way Auto Trend Lines got one in #443 and #445: a new filter opens
on the chart's `sr-volume` study, a saved chip keeps whatever it was saved with, and the snapshot
precomputes each registered geometry.

## Checklist

- [x] `VolumeZoneOptions` + `VOLUME_ZONE_INPUT_LIMITS` in `packages/scanner-core/src/indicators.ts`,
      clamped exactly as the chart dialog clamps (1–500 on the four integer slots, fib 0–100, merge
      0.01–100), with `normalizeVolumeZoneOptions` and `volumeZoneOptionsFromSettings`
- [x] `parseScannerVolumeZoneOptions`, `scannerVolumeZoneOptionsSuffix`, options-aware
      column/score/tier builders, `scannerVolumeZoneReadyColumn`,
      `collectScannerVolumeZoneRequests`, and `volumeZoneOptions` gated in
      `isScannerFieldFilterActive` / `isScannerFieldFilter`
- [x] `scannerVolumeZoneSnapshotValues(daily, sets)` writes the shipped geometry's bare keys plus one
      key family per registered set
- [x] `services/scanner/src/volume-zone-settings.ts` registry — load / register with LRU+TTL / claim
      sweep / coverage — keyed `(venue, signature)` with **no interval column**
- [x] Migration `036_scanner_volume_zone_settings.sql`
- [x] Read-path registration, pending ready-marker count, sweep claim, `/coverage` exposure, and a
      warning + filter DROP when the registry cannot keep a geometry (`config`, `scan`, `server`,
      `index`, `snapshot-worker`)
- [x] `lib/chart-sr-volume-settings.ts` — `readChartVolumeZoneOptions`, sibling of
      `lib/chart-auto-trend-line-settings.ts`, for definition id `sr-volume`
- [x] `features/scanner/lib/scanner-volume-zone-editor.ts` — the six fields in the dialog's order,
      `SCANNER_VOLUME_ZONE_DEFAULT_OPTIONS` (20 / 8 / 2 / 300 / 30 fib / 3.31 merge), draft
      round-trip, errors, and the storage-vs-display split
- [x] `ScannerClient` — seed read synchronously in `openFilterEditor`, `S/R Vol settings` panel with
      a Defaults/Custom status inside the **Adjust condition** branch, options spliced into the
      committed filter
- [x] `design/gallery/components/scanner-volume-zone-editor.html` + `design/DESIGN.md`
- [x] ARCHITECTURE.md, todo.md

## Review

**The shipped geometry stays implicit, which is why there is no version bump.**
`VOLUME_SUPPORT_RESISTANCE_DEFAULTS` (10 / 8 / 1 / 300 / 0.5 merge / 30 fib) is the server's baseline
for an absent `volumeZoneOptions`, the empty signature behind the bare `SRVZS`/`SRVZR` keys, and the
chart study's own defaults. A filter on it stores no `volumeZoneOptions` key, writes the bare keys,
registers nothing, sweeps nothing and gets no ready marker — so the writer's key set on a default row
is the set it already had, `tests/snapshot-keys.test.mts` does not move, and `SCANNER_ALGO_VERSION`
stays put. That is what keeps the base-row cache valid and avoids the 503 brown-out a bump causes.

**A saved chip keeps its own geometry, including the absence of one.** Only a NEW filter takes the
chart's study; the discriminator is whether `editingExistingFilter` exists, not whether it carries
options, because a chip saved against the defaults carries none and must keep screening the defaults.
The trend-line mirror of this rule is pinned at `app/procharts/tests/scanner-trendline-editor.test.mts:131`.

**The coverage trade, stated not hidden.** `SCANNER_VOLUME_ZONE_DEFAULT_OPTIONS` is deliberately not
the shipped constant, so **every new zone filter opened from /scanner registers a settings set and
triggers a full sweep of the daily universe**. Until that sweep lands the scan reports itself
incomplete — "S/R Vol zones are being calculated for these settings on N of M candidates", `complete`
false, strict exports refusing — rather than returning the silent empty screen that this same shape of
defect has produced three times before. A trader whose chart is on the shipped defaults gets the bare
keys and no sweep at all. `SCANNER_VOLUME_ZONE_SWEEP_RETRY_MS` is 30 minutes, not the trend-line 5,
because a full sweep of 12,956 daily symbols measured 1.1 min with nothing registered, 2.5 min with
one trend-line set and 7.8 min at the registry cap on a 1,425-bar fixture.

**No `refine.ts` fallback for zones, on purpose.** Trend lines left the request path for coverage;
zones can never go there for correctness. A zone's monthly tier reads `lookbackBars` of monthly bars
— 300 of them is ~6,500 business days — and every sizing helper on that path clamps to
`SCANNER_MAX_DAILY_BARS` (1,300). A shallower read is a different level set, not a rougher one:
measured over ten seeded series at 1,300 bars the strongest zone matched a full-history run on both
sides in 3 of 10 cases at the shipped geometry and 5 of 10 at the owner's, prices up to 21% away, and
convergence is not monotone (0.48% drift at 2,000 bars, 21.21% at 3,000, 27.99% at 6,000). So a
geometry the registry cannot keep is dropped from the query with a warning rather than answered from
a shallower history.

**Two "Min strength" controls in one dialog is the considered choice.** The study's own `minScore`
prunes the zones the geometry keeps; the chip's `minStrength` floor decides which symbols answer. They
are two different questions asked with one word, and the panel's hint says so out loud — "Min strength
here prunes the zones the study keeps; the one above screens which symbols answer" — rather than
inventing a second vocabulary for the same six settings the chart names. Renaming would have made one
geometry read as two.

**The zone candidate pass cannot reuse the shared one, and that was a live defect.**
`stripScannerLocalFilters` deliberately *keeps* every snapshot-answered filter — the S/R Vol ones
included — because stripping them inflates the candidate count and lets the traded-value cap spend its
budget on rows chosen without those conditions applied. Trend lines are stripped there, so their
coverage count could reuse the shared pass; zones cannot. A geometry whose sweep has not run answers
`undefined` on every row, so reusing that pass dropped the whole universe before it was counted:
`zoneCandidates` empty, `zonePending` 0, `complete` true, no warning — and since the claim is the only
thing that starts a sweep, the geometry would have stayed dark behind an empty table forever. Exactly
the failure the ready marker exists to rule out, reintroduced one layer up. `scan.ts` now builds the
zone candidate set with the zone conditions removed, the way `price-extremes.ts` already does for its
own field, and `scan.test.mts` pins it: the regression test fails against the previous code and the
fake db grew a `scanner_volume_zone_settings` branch, which it had none of before.

**Merged with main three times while open, and the third merge exposed a real defect.** `main`
landed #448 (ProScript signal screening), #449 (sparse intervals reporting a wait that never ends)
and #451 (the same for the per-scan path) in these files. #448 took migration 035, so this registry
became `036_scanner_volume_zone_settings.sql`. #448 also hit the same "the pending count is blinded
by the filter it counts for" defect and fixed it by stripping its field inside
`stripScannerLocalFilters`; that strip is kept as merged, and the zone count keeps its own local pass
instead, because that function also feeds `refine.ts` and `price-extremes.ts` where the candidate set
is what the traded-value cap ranks. #449's `snapshotConditionCoverage` is deliberately not used for
zones: it is keyed on a request's `timeframe` and a zone has none.

**An adversarial merge audit then found the half this branch had missed.** Removing the zone field
from its *own* count fixed the zone condition; it did nothing about what a dialled zone chip does to
everybody else's. `candidatesWithoutLocalFilters` is a single memoized pass that the SNR, trend-line
and ProScript counts are all taken over, so one dialled zone chip — answering `undefined` on every
row until its own sweep lands — emptied that set and drove all three pending counts to zero. A screen
pairing a dialled zone chip with a newly published ProScript study therefore registered the study,
reported 0 candidates for it, claimed no sweep and raised no warning; the study stayed uncomputed
behind a 30-minute claim retry until a later scan without the zone chip asked. On main the same pair
claimed on the first scan, so this branch had regressed a feature it does not own. The pass now drops
zone filters whose ready column is non-null — dialled only, so a scan with no custom geometry counts
exactly what it counted before. No test in the repo combined two registry-backed conditions; one
does now, and it fails against the previous commit.

**Verified.** `tsc --noEmit` clean on `app/procharts` and on `services/scanner`. `services/scanner`
`npm test`: 255 tests, 249 passing, 6 skipped (the Postgres suites without a database URL; the new
`volume-zone-settings-postgres.test.mts` was run against a throwaway `postgres:15-alpine` and passes,
and CI's `scanner` job — which carries its own Postgres service — passed on the merged branch).
`app/procharts`: the two new suites 6 + 6, plus `test:scanner` 45, `test:scanner-trendlines` 19,
`test:scanner-export` 17, `test:indicators` 44, `test:snr` 40, `test:chart-auto-trend-line-settings`
7, and `test:scanner-levels`, `test:scanner-supertrend`, `test:chart-layout-sync` (which report a
line rather than a count) — all green. `npx playwright test tests/e2e/scanner.spec.ts`: **100 passed**,
including the eight new S/R Vol cases and the three pre-existing zone cases whose sent-filter
assertions had to take the geometry.

Driven by hand in a browser against a dev server as well, because the e2e fixture stubs the API: the
panel opens on 20/8/2/300/30/3.31, a seeded `sr-volume` study of `{period: 9, period3: 4, percent:
1.25}` resolves to 9/8/4/300/30/1.25 with the untouched slots falling back to the study's defaults, a
Merge distance % of 0 sets `aria-invalid` and disables Apply without discarding the typed text, Reset
restores the opening geometry, and a chart sitting on the shipped defaults sends a filter with **no**
`volumeZoneOptions` key through the one-tap path. The scan itself could not be exercised end to end
locally: this machine's `SCANNER_URL` upstream 502s on *every* filtered scan, a plain
`changePercent > 1` included, so that is the environment rather than this change.

**Not done.** The chart's `case 'vwsr'` in `app/procharts/lib/indicators.ts` still hand-writes the
`period…`-slot mapping, so `volumeZoneOptionsFromSettings` is the **third** copy of it rather than the
one definition its own jsdoc claims to be. Collapsing the chart onto it is a small change and a real
drift risk, but it touches the chart's render path and was outside "on the scanner" — left alone
deliberately. The chart's own `sr-volume` defaults are likewise unchanged: a chart with no study still
draws 10 / 8 / 1 / 300 / 0.5 / 30.

# 2026-09-17 — Chart tail stuck on the previous session during live hours (opening bell)

Reported with a screenshot: STRL's legend read `O 472.10 H 490.98 L 468.44 C 482.67` — the Sep-16
daily row — while the watchlist and symbol panel showed the live 509.77 (+5.62%). Happens every
trading day around the opening bell and into live hours.

## Checklist
- [x] Reproduce against production in a browser (cache-seeded pane paints the previous session's bar)
- [x] Measure both data planes: `/api/stocks` (candles) vs `/api/stocks/snapshots` (quote)
- [x] Sweep 43 symbols for the missing today-row; find it is per-symbol and sticky, tracking liquidity
- [x] Kill the wrong hypotheses: the 1h fetch cooldown, tail-claim contention, upstream timeout,
      `realignYahooDailyLiveQuote` — each disproved against code and measurement
- [x] Find the root cause in Yahoo's `1d` payload (null-filled forming row, values only in `meta`)
- [x] Implement `recoverFormingDailyCandle` in the lake's Yahoo adapter
- [x] Regression tests over the recovery, the no-prints case, the already-filled case and pagination
- [x] Full lake suite green (327 pass), app stock/candle suites green
- [x] Verify on live Yahoo data by blanking the real forming row
- [x] Playwright before/after A/B against the real app
- [x] ARCHITECTURE.md updated
- [ ] Spun off separately: the hard-coded `confirmed:false` on `staleSnapshotResponse`, the persisted
      flat zero-volume daily row, the `symbol_directory` gaps, and the invisible "unconfirmed" state

## Root cause
Yahoo publishes the **running session's daily row as a null-filled placeholder**: the session-open
key is already present in `timestamp` while every OHLCV array holds `null` at that index. The real
forming values live only in `meta`. `parseYahooCandles` (`upstream/stocks.ts:951-959`) skips any row
whose OHLC is undefined — correctly; a null row is not a candle — so the lake persisted nothing for
the day being traded and every chart's newest bar was the previous session's close. Meanwhile
`/api/stocks/snapshots` reads `meta`, so the watchlist and symbol panel were right. That is the
two-plane disagreement in the screenshot.

Verbatim, `GET .../v8/finance/chart/IEHC?interval=1d` at 14:28 UTC on 2026-09-17:

    meta.regularMarketDayHigh 29.1  DayLow 28.5  Volume 951  regularMarketPrice 29.0
    2026-09-16T13:30:00Z  O 28.90  H 29.21  L 28.30  C 29.00  V 2600
    2026-09-17T13:30:00Z  O None   H None   L None   C None   V None   <-- the running session

Liquid names get the row filled within minutes of the bell; thin names stay null all day (AMS, UTMD
and IEHC were frozen on Sep-16 across 12.5 minutes of polling while their quote volume advanced).
**At the opening bell every symbol is in the thin-name state** — which is exactly "every day around
the opening bell, fixed later in the morning".

## Fix
`recoverFormingDailyCandle` in `services/market-data/src/upstream/stocks.ts` folds Yahoo's own
one-minute bars for that session into the missing row, keyed at
`meta.currentTradingPeriod.regular.start`. Candles, never quote metadata: `meta` has no
`regularMarketOpen`, and a bar whose open is guessed is worse than no bar. Guards: the session must
be running now, the caller's window must want that key (so historical pagination never pays for the
extra request), and an already-filled row is never touched. No prints means no bar. The provider's
own row supersedes it on the next poll that finds it filled, and `alpaca_sip` supersedes that later.

## Review
- `services/market-data/src/upstream/stocks.ts` +109: `readRegularSessionWindow`,
  `foldSessionCandles` (exported, pure), `recoverFormingDailyCandle`, and one call in
  `fetchYahooCandles` gated on `interval === '1d'`. Nothing else changed; `parseYahooCandles` keeps
  dropping null rows, which `stocks-upstream.test.mts:231` pins.
- `services/market-data/tests/stocks-upstream.test.mts` +207: five tests — the rebuild, the
  no-prints case, the already-filled case (asserts no second request), historical pagination
  (asserts no second request), and the fold's own arithmetic.
- Proven on live data: with Yahoo's real 1d forming row blanked back to its 09:30 placeholder, the
  adapter rebuilt STRL as `O 510 H 516 L 493.43` while Yahoo's own daily row, sampled about a
  minute earlier, read `O 510 H 516 L 493.43`. Open, high and low matched exactly on every sample
  compared; close differed only by the gap between the two responses. Volume is the field that
  genuinely trails (145,041 folded vs 172,378) because off-exchange prints reach the daily
  aggregate first; it is a floor the provider's row corrects. Be precise about this: the two
  responses were never sampled at the same instant, so the comparison bounds the error, it does
  not prove byte equality.
- Playwright A/B against the real app at one moment, same upstream conditions:
  BEFORE `O472.10 H490.98 L468.44 C482.67` with a quote of 498.31; AFTER
  `O510.00 H516.00 L488.06 C497.80` — and the fixed legend's low matches the quote's `lowPrice`
  488.06 exactly.
- Left alone deliberately: the ~200 ms cache-seeded first paint (the pane is settled-only by design,
  `selectSettledCandlePrefix`, and corrects as soon as the network lands — with the lake fixed, what
  it corrects *to* is now today's bar); the hard-coded `confirmed:false` in `staleSnapshotResponse`;
  and the absent visible "unconfirmed" affordance. Each is its own change.

### Follow-up, same day: bounding the recovery
Self-review caught a regression the first commit introduced. The rebuild is the caller's *second*
upstream request inside one 8s live-tail budget, and `fetchJson` retries three times and waits out
Yahoo's `retry-after` — up to thirty seconds — on exactly the 429s an opening-bell herd produces.
Without its own deadline it could spend the shared budget and take the settled history down with
it: a best-effort enhancement turning into a regression at the one moment it exists to help. It now
carries a 2.5s deadline of its own so that fires first, with a test that answers the minute feed
`429 retry-after: 30` and asserts the settled rows survive inside the budget. A caller that
genuinely aborted still gets its abort.

# 2026-09-19 — FONR / CCRN / ZEUS: why a stale tail is served `confirmed: true`

Investigation only, no code change. Full write-up: `docs/findings-delisted-symbols-confirmed-fresh.md`.

- [x] Verify the premise. All three are **delisted**, not "currently-trading": ZEUS (Ryerson merger,
      2026-02-13), FONR (take-private, 2026-06-03), CCRN (Knox Lane @ $13.25, Q3 2026). Each series
      stops on exactly its delisting date. TradingView `america/scan` returns 0 rows for all three,
      1 for AAPL.
- [x] Rule out `symbol_directory`. Not implicated — the prune correctly drops symbols the upstream
      US universe no longer carries. The sweep probed `/api/stocks/search`, which is Yahoo-only and
      never reads the directory.
- [x] Root-cause `confirmed: true`. `parseYahooCandles` turns three delisted-shaped Yahoo responses
      — including an explicit "No data found, symbol may be delisted" — into `return []` instead of
      an error. Proven by running the parser. An empty-but-fulfilled fetch leaves `failed === 0`, so
      `gapfill.ts:502` yields `fresh`, and `route.ts:156` sets `confirmed = true`. Nothing compares
      the tail timestamp to the session that should exist. Affects any live symbol whose upstream
      returns an empty chart, not just delisted ones.
- [x] Found a **second, independent** path to `fresh`: when the tail refresh lease is held by a
      concurrent request, `gapfill.ts:300-363` returns 0 rows *fulfilled*, so a request that did no
      upstream work at all is also reported `confirmed: true`.
- [x] Explained why nothing repairs these rows: the sweep iterates the checked-in
      `services/market-data/symbols/us-stocks.txt` (12,691 symbols, one commit, unmaintained), and
      all three are absent from it — as is RYI, ZEUS's acquirer. Not the directory.
- [x] Two data artifacts, both **pre-fix debris** rather than live leaks: CCRN's duplicate
      2026-07-20 bar (the `realignYahooDailyLiveQuote` guard landed 2026-09-02, six weeks later);
      ZEUS's flat `V=0` row on its delisting date (Yahoo's own placeholder that ingest accepted;
      the intraday-only guard landed 2026-08-27).
- [ ] Fix: give "upstream says no data" its own state through parse → gapfill → route, so a
      delisted symbol's complete history is not branded stale and a live symbol's empty tail is not
      branded confirmed. Not implemented — scope was diagnosis.

# 2026-09-19 — Market data: a flat zero-volume daily row keyed at the quote clock

Follow-up to #454. `omitYahooIntradayLiveQuote` returns early for any non-intraday interval, so
the daily fork had no equivalent test. `realignYahooDailyLiveQuote` handles a different defect and
deliberately moves rather than drops, so a flat zero-volume daily row could reach `market_candles`.

## Checklist

- [x] Reproduce the reported SMLR tail through the production API
- [x] Establish whether the read path forward-fills (it does not — the rows are in `market_candles`)
- [x] Measure how common flat zero-volume daily rows are, and whether they are legitimate
- [x] Determine empirically whether Yahoo's `1d` endpoint emits the intraday quote signature
- [x] Add the guard on the daily fork, ahead of realignment
- [x] Decide the repair-pass question on evidence
- [x] Tests in `services/market-data/tests/stocks-upstream.test.mts`
- [x] ARCHITECTURE.md

## Review

**The shape is overwhelmingly legitimate, and that is the main finding.** Swept 300 US symbols
through `/api/stocks?interval=1d`: 86 carried flat zero-volume daily rows, 7,266 rows in total,
7,255 of them interior to a continuing series. Yahoo publishes a session that did not trade exactly
that way — flat at the last price, `volume === 0`, keyed at the session open. Verified directly
against Yahoo for SUMAU, XCBEU, HCHL, RAC and CRACU, which carry consecutive runs of them; CRACU's
own Yahoo history holds 149. Of the production rows recent enough to sit inside Yahoo's current
coverage, 520 of 520 matched Yahoo's history exactly. A blanket drop, at ingest or in a repair,
would delete real history at scale.

**Yahoo's `1d` endpoint does not emit the intraday quote signature.** Probed 12 symbols on
2026-09-19: the `30m` terminal row is flat with `volume === 0` at `regularMarketTime` on SPY, NVDA,
SMCI, STRL, CRACU, ALPXW and KYIVW — the intraday guard fires on all seven right now — while no
`1d` terminal row is. Where Yahoo has no settled daily history it returns a window rollup at
`regularMarketTime` carrying real aggregate volume (ALPXW 13,698; KYIVW 4,121; POLEW 20,540;
ARQQW 847,997), and where the window holds no trades at all it returns no rows rather than an empty
one.

**The guard was still added, for what realignment would do with such a row.** `parseYahooCandles`
now applies `omitYahooTerminalLiveQuote` on the `1d` fork before `realignYahooDailyLiveQuote`. The
test is the same conjunction as intraday — flat, `volume === 0`, key equal to `regularMarketTime` —
and the body is now shared rather than copied. Without it, realignment would re-key a quote
observation onto the session open, which is the one irreversible outcome: at that key it is
identical to the untraded sessions above, and no later pass can tell them apart. Dropping the row
also hands the day back to `recoverFormingDailyCandle`, which the re-keyed row would have
suppressed. On daily this closes a laundering path; it is not a fix for an observed daily payload,
and the code says so.

**No repair pass, and the reported SMLR row is not an artifact.** A persisted flat zero-volume row
at the session open carries no local signal distinguishing a quote from an untraded session —
`source_provider` is `yahoo` for both, and the key is canonical for both. Re-asking Yahoo is the
only discriminator, and it fails exactly where it would be needed: SMLR is delisted and returns
`Not Found`. The artifact also self-heals for anything that trades, because the real bar restates
the same primary key; it can only survive where Yahoo has no bar to verify against. On SMLR's row
specifically: it is keyed at `2026-01-16T14:30:00Z`, the EST session open. `realignYahooDailyLiveQuote`
landed 2026-09-02 and cannot have placed it there, and `repair-daily-candles.ts` cannot either — its
re-key branch requires a canonical row on both sides (`if (!before || !after) continue;`) and this
row is terminal. That leaves Yahoo having published it, i.e. a session in which SMLR did not trade
before its delisting. It is the same shape as the 7,255 interior rows, and it should stay.

**Not verified in a browser.** The guard does not fire on any payload Yahoo currently serves, so
there is nothing for Playwright or devtools to observe; the evidence here is the upstream probes
and the unit tests instead.

## Tests

Nine added to `stocks-upstream.test.mts` (76 pass in that file). The drop cases are the smaller
half; the ones that matter pin what must survive — flat on real volume, zero volume but not flat,
an untraded session at the session open with the quote clock elsewhere, and absent or malformed
metadata failing open. One covers a quote clock landing exactly on the session open (FACTW's
metadata did on 2026-09-18), and one asserts the forming-bar rebuild runs again once the quote row
is dropped. The 13 file-level failures in `npm test` are `Cannot find package 'pg'` in unrelated
suites — this worktree has no `services/market-data/node_modules`.
# 2026-09-19 — A stale pane now says so: the `Delayed` chip

ARCHITECTURE.md promised twice that a pane painting old rows was honest about it — "the stale rows
still paint, honestly labelled" (~1893) and "incomplete or stale panes remain visibly unconfirmed"
(~1945). Neither was true. `pane.candlesConfirmed` appeared 47 times in `chart-workspace.tsx` and was
never read for rendering, `globals.css` had no `unconfirmed`/`delayed` rule at all, and the only mark
beside the symbol was `MarketSessionGlyph`, which reports the **market** session. So a pane painting
the previous session's bar showed a green *Market open* dot next to a stale price with no signal
whatsoever — the user-visible half of the opening-bell bug whose data-side cause PR #454 fixed.

## Checklist

- [x] Propose — `design/proposals/pane-delayed.md` (deleted on promotion, per WORKFLOW)
- [x] Draw — new section in `design/gallery/components/market-session.html`; `.pc-session-delayed` in `preview.css`
- [x] Review — Playwright, both themes; chip computes byte-identical to the `session-quote` label it reuses
- [x] Promote — `session-delayed` frontmatter entry + prose in `design/DESIGN.md`
- [x] Implement — `isPaneTailStale`, legend chip, `globals.css` rule
- [x] Verify — 4 e2e cases in the real app, both themes; token-parity and hardcoded-colour gates clean
- [x] Docs — ARCHITECTURE.md ~1893, ~1945 and a new "Pane freshness" subsection under Market session

## What changed

- `features/chart/lib/candle-series.ts` — `isPaneTailStale(candles, timeframe, session, now)`.
- `features/chart/components/instrument-legend.tsx` — the chip, plus a 30 s clock interval.
- `app/globals.css` — `.instrument-legend-delayed`, `var(--warn)` only, no new token.
- `design/DESIGN.md`, `design/gallery/*`, `ARCHITECTURE.md`.
- `tests/candle-series.test.mts` (+1 case), `tests/e2e/pane-delayed.spec.ts` (new, 3 cases).

## Three decisions worth keeping

**Keyed off the clock, never `confirmed`.** `staleSnapshotResponse` hard-codes `confirmed:false`, and
the SSE relay polls every 10 s against a 30 s `SNAPSHOT_IMMEDIATE_MAX_AGE_MS`, so every actively-charted
symbol sits in that branch permanently. A chip keyed off `candlesConfirmed` would have been lit forever
and reported nothing. `selectOpenBarClose` asks the calendar, which a cache-seeded pane with no settled
horizon cannot fool.

**An unreported session is not `regular`.** The legend defaults the *glyph* to `'regular'` so a pane
always carries a mark. Feeding that default into the staleness test would make "the relay has not
answered yet" indistinguishable from "the market is open", lighting the chip on every weekend and
overnight cache-seeded first paint. The test takes `sessionQuote?.session` raw. Cost, accepted
deliberately: the chip trails the ~200 ms cache-seeded paint by up to one relay poll. Lighting late is
a smaller lie than lighting wrongly every weekend.

**The green dot stays.** The market really is open, so the glyph is not wrong; the chip is the second,
orthogonal fact. Folding them into one mark would also have broken the DESIGN.md rule that shape, not
hue, separates glyph states — `pre`/`post` already own the `--warn` shapes.

## The delivery grace, and why the plain condition was wrong

First cut shipped the plain condition — stale the instant the tail's interval closes — with a note to
measure thin names on `1m` afterwards. That was wrong, and not a thin-name problem at all. Stock bars
reach the browser on the `/api/stocks/stream` poll (`STOCK_STREAM_POLL_MS = 10_000`), not a push, so
at the top of *every* interval *every* stock legitimately holds the previous bar until the next tick.
`WIDGETBAR_QUOTE_POLL_MS = 5000` re-renders the legend inside that window, so the chip would have
visibly blinked once a minute on every 1m stock chart. A reader learns to ignore that inside an hour,
which costs exactly the signal it exists to carry — and it contradicts the stated goal of lighting
only on a cache-seeded first paint or a genuine outage. Deterministic, so nothing needed measuring;
and it could not have been measured anyway, since this was built on a Saturday.

`PANE_STALE_GRACE_MS = 3 * STOCK_STREAM_POLL_MS` (30s): two polls of ordinary delay for a lake write
that just missed a tick, plus one of headroom. It lands on the same 30s the server independently
calls "no longer immediate" (`SNAPSHOT_IMMEDIATE_MAX_AGE_MS`), from the other end of the same pipe.
Spent by shifting the clock `selectOpenBarClose` is asked about rather than loosening its comparison,
so that primitive and its existing tests are untouched. It cannot mask the case this exists for: a
daily pane at the opening bell is a whole session behind, which dwarfs any delivery delay. Pinned by
`an intraday pane waiting on the relay poll is not delayed` and an e2e case at the same boundary.

Still worth watching: a genuinely illiquid name on `1m` with no print for over 30s will light the
chip. That reading is honest — the pane really has no bar for the interval in progress — but if it
proves noisy in practice the fix belongs in DESIGN.md as a stated rule with its measurement, never as
another unexplained constant.

## Review

Scope held to the instrument legend. Watchlist rows were deliberately not touched: they read the quote
plane, which stayed *correct* throughout the opening-bell bug — the whole shape of that report was the
two planes disagreeing — so marking them would invert the signal. `feedStatus`, `candlesConfirmed`,
`canEvaluateCandleAlerts` and `staleSnapshotResponse` were left alone; the new state is a distinct
boolean with a distinct name so nobody wires it to the poisoned flag later.

Tests: `candle-series` 21/21, `test:candle-loading` 89/89, `pane-delayed` 4/4, `weekly-price` +
`watchlist-extended-hours` 7/7, token-parity clean, no hardcoded colours in the changed CSS,
`tsc --noEmit` 0 errors.

One verification trap worth recording: toggling `data-theme` from `page.evaluate` switches the CSS
tokens but **not** the canvas palette, which comes from React state — it produces a light chart under
dark chrome and proves nothing. The spec switches themes the way the app does, through the persisted
layout plus a reload, and asserts the two themes resolve to different values so a no-op toggle fails
instead of silently asserting one theme twice.


# 2026-09-19 — Fix: a live tail refresh that obtains nothing is no longer `fresh`

Implements the open item from the entry above. Lake-only change; nothing under `app/procharts`.

- [x] Root cause fixed at source. `services/market-data/src/gapfill.ts` scored a tail refresh
      `fresh` whenever no leg *threw*, never inspecting whether it brought back a bar. It now counts
      the bars the `refreshTail` leg actually returned and scores `fresh-unverified` when that count
      is zero. One counter covers both defects: an empty-but-fulfilled upstream adds zero, and a
      read that loses the tail claim returns before the counter is reached.
- [x] Counts provider rows, never `upserted` (an unchanged restatement reports zero affected rows)
      and never timestamps (a same-key volume restatement is legitimately fresh — the existing test
      at `gapfill.test.mts:1460` is the canary and stayed green, unedited).
- [x] Cannot misfire on a healthy symbol: the tail correction window always spans the stored
      maximum (8 calendar days for `1d`), so a weekend or holiday still returns the bar already
      held. No session calendar was added — `audit-tail-freshness.sh` documents why this codebase
      deliberately has none.
- [x] Deploy-safe in both orderings. `server.ts` collapses `fresh-unverified` onto `fresh` for
      `x-market-data-refresh` and emits the true state on **`x-market-data-tail-state`**. The app
      coerces unrecognised tokens to `degraded`, so emitting the raw token would have branded every
      delisted symbol stale while the two images disagreed.
- [x] Four regression tests, each verified to FAIL against the pre-fix verdict: delisted tail keeps
      its stored series; head-returns-rows cannot certify an empty tail; a lost claim is unverified
      with zero upstream calls; empty bootstrap. Plus a `server.test.mts` test pinning both headers
      and the pass-through. market-data 335/335 green (was 331), app suites unchanged.
- [x] `docs/findings-delisted-symbols-confirmed-fresh.md` rewritten: the "Recommended fix" it
      originally carried was wrong on two of three steps and is now recorded as such, so the next
      person does not walk into it. ARCHITECTURE.md extended.

## Deliberately NOT done

`x-candle-confirmed` still reports `true` for these symbols, and that is correct — a delisted
symbol's series is complete. Flipping it false would drive `failStockRepair` → `Feed degraded`
permanently, silently disable alert evaluation, suppress IndexedDB persistence (loading skeleton on
every symbol switch) and freeze `confirmedAt`.

- [ ] Follow-up: the lake cannot tell a delisted symbol from a live one whose upstream went dark;
      both score `fresh-unverified`, and for the live-dark case stale rows are still persisted as
      canonical and still drive alerts. The only signal separating them is `symbol_directory`, which
      lives in the app. `x-market-data-tail-state` and the new
      `[market-data] live tail refresh obtained no bars` warning are the instruments that will show
      how often the dark case actually occurs before anyone designs for it.


# 2026-09-19 — `/api/stocks` tells a charted symbol its own live data is unconfirmed

## Problem
`staleSnapshotResponse` (`app/procharts/app/api/stocks/route.ts`) hard-codes `confirmed: false` and
`refresh: 'degraded'`. That branch is taken whenever the cached snapshot is younger than
`SNAPSHOT_IMMEDIATE_MAX_AGE_MS` (30s) — and the chart's SSE relay polls the lake every
`STOCK_STREAM_POLL_MS` (10s) and writes the result back through
`stockCandleSnapshotStore.mergeTail({ confirmed: true })`, which resets `confirmedAt`. So every
symbol with an open chart keeps its snapshot permanently under 30s old, and `/api/stocks` answers
`x-candle-confirmed: false`, `x-market-data-refresh: degraded` forever while serving data at most
30 seconds old.

Measured against production on 2026-09-17 (STRL, five consecutive reads 14:09–14:13 UTC):
`confirmed=false` and `degraded` on every one, while the body carried today's bar with close and
volume both advancing (C 496.51 → 495.23 → 496.26 → 496.25 → 495.61, V 138979 → 145974).

Root cause is a gate that moved without its headers. `git blame`: `confirmed: false` /
`refresh: 'degraded'` were written on 2026-08-28 (`b886ec8`), when this branch served any snapshot
up to the seven-day retention — genuinely stale, so the constants were true. `d62f5c4`
(2026-09-12) added `SNAPSHOT_IMMEDIATE_MAX_AGE_MS` and the `confirmedAt` headers, narrowing the
branch to ≤30s-confirmed windows, and did not revisit them.

Why it matters: `ARCHITECTURE.md:1945` promises "incomplete or stale panes remain visibly
unconfirmed", and `chart-workspace.tsx:4904` gates alert evaluation on `pane.candlesConfirmed`. A
flag that is permanently false for every charted symbol cannot carry that meaning.

## Checklist
- [x] Read PR #454 and confirm this is the follow-up its own review deferred
- [x] Map the `staleSnapshotResponse` call sites to their evidence state (three, not four)
- [x] Report the lake's standing confirmation on the immediate branch only
- [x] Keep the two evidence-of-failure sites failing closed
- [x] Gate the claim on coverage too, so a `partial=true` window stays unconfirmed
- [x] Withdraw the claim when this request's own refresh resolved first without confirming
- [x] Trace what a newly-truthful `confirmed: true` changes in the client
- [x] Update `tests/stock-route.test.mts`; leave the boundary tests green unchanged
- [x] Add a test that reproduces the SSE-relay mechanism via `mergeTail`
- [x] Check `tests/candle-response-authority.test.mts` for pinned constants
- [x] Update `ARCHITECTURE.md:1874`
- [x] Full type-check + unit suites
- [x] Browser verification against a live stock chart
- [x] Review section, commit, push, PR

## Fix
`X-Candle-Confirmed` now reports whether the lake's own confirmation still stands, and
`X-Market-Data-Refresh` agrees with it instead of contradicting it. `staleSnapshotResponse` takes
`confirmed` as an argument rather than owning it, because the answer differs per call site.

Three conditions each withdraw the claim, and each is evidence from this request rather than a
policy:
- the confirmation is older than `SNAPSHOT_IMMEDIATE_MAX_AGE_MS` (the aged branches, which wait on
  the refresh and then fall back);
- the window does not cover the requested limit — a `partial=true` bootstrap reaches the immediate
  branch with an undersized series, and its rows being confirmed does not confirm the series;
- the refresh resolved before the cache did and did not come back fresh, which is a lake this
  request watched fail.

`confirm=true` never reaches the immediate branch, so the `requireConfirmation` contract and
`deploy-vm.sh`'s `gate_stock_candles` probe are untouched.

## Review
- `app/procharts/app/api/stocks/route.ts` +53/-14: `snapshotConfirmationIsCurrent` (the branch
  predicate, now named and reused), a `confirmed` parameter on `staleSnapshotResponse` with
  `refresh` derived from it, and `refreshFailedFirst` off the opening `Promise.race`. One
  incidental fix inside the lines being rewritten: `sliceStockCandleSnapshot` was called twice per
  response, once for the body and once for the bar-count header.
- Root cause, from `git blame`: `confirmed: false` / `refresh: 'degraded'` are from `b886ec8`
  (2026-08-28), when this branch served anything up to the seven-day retention and the constants
  were true. `d62f5c4` (2026-09-12) added the 30s gate and the `confirmedAt` headers, narrowing the
  branch to recently-confirmed windows without revisiting them.
- `tests/stock-route.test.mts` 27 -> 28 tests. Flipped: 'current bootstrap paints a canonical
  snapshot without waiting for revalidation' and the outage read in 'an empty fresh response
  tombstones an older fallback' — both were pinning the constant, and the second never reached the
  outage fallback it is named for, because the tombstone had just been confirmed. Added: 'a relay
  poll renews the confirmation the response reports' (drives `mergeTail({confirmed:true})` exactly
  as the SSE route does, then asserts the response carries the relay's revised row) and 'a refresh
  that fails before the cache answers overrides the standing confirmation' (a delayed
  `stockCandleSnapshotStore.get` behind a refusing lake, which is the only way to exercise
  `refreshFailedFirst` — without it that guard would be untested). Unchanged and still green:
  `confirm=true` degrading with a snapshot confirmed seconds earlier, the aged-window tests, the
  `COVFAIL` outage fallback, and the undersized `partial=true` paint.
- `tests/candle-response-authority.test.mts` pins only the client helper's fail-closed reading of
  the header (`'true'` required for Yahoo venues, crypto authoritative unless explicitly `false`).
  It does not pin the route's constants and needed no change.
- Client effect, traced: `isCandleResponseConfirmed` -> `batch.confirmed` -> `candlesConfirmed`
  at `chart-workspace.tsx:8125`. The pane is confirmed by the bootstrap instead of waiting for the
  first SSE `status: live`, so `confirmedThrough` is set, `canEvaluateCandleAlerts` passes, and
  `persistCanonicalPaneSnapshot` writes the settled prefix to IndexedDB. Two consequences worth
  naming: that IndexedDB write had never fired from the stock HTTP path before (it stores the same
  settled-prefix shape the SSE repair already stores, so it does not collide), and a ratio
  expression whose stock legs both hit this branch now skips the extra `confirm=true` round trip
  and goes live from HTTP.
- Verified in the browser, dev server against a stub lake proxying production, same server for both
  arms, `route.ts` swapped between them:
  - Headers on five consecutive AAPL reads, the shape reported against production on 2026-09-17:
    before `cache: stale / confirmed: false / degraded` with a confirmation 2.6-3.0s old; after
    `cache: stale / confirmed: true / fresh` with the same ages (2.3-3.0s).
  - Client A/B under identical conditions — `window.EventSource` stubbed to a socket that never
    emits, IndexedDB cleared, snapshot pre-warmed, symbol switched in-app so the stub survives.
    Pre-fix NFLX: `x-candle-confirmed: false` and **no** canonical snapshot written; the pane
    painted 300 bars and stayed unconfirmed with no SSE to rescue it. Post-fix AMD: a snapshot
    persisted with `confirmedThrough: 1789651800000`, which only happens when `batch.confirmed` is
    true. Same for MSFT.
  - Boundary, unchanged: `confirm=true` with the stub killed answered `false` / `degraded` on a
    snapshot confirmed 5.9s earlier; a plain read once the confirmation had aged to 55.6s answered
    `false` / `degraded` while still serving its 300 bars.
- Checked, no change needed: the three SSE-handler guards that key on `!pane.candlesConfirmed`
  (`chart-workspace.tsx:9132`, `9486`, `9615`). The first is crypto-only. The other two are
  idempotence guards on the offline/error path — a pane that arrives already confirmed simply
  takes the write branch and is correctly knocked back to unconfirmed/offline, which is what it
  should do. None of them is "if not yet confirmed, start a repair", so no pane skips work it
  previously relied on.
- Comments corrected where they described the old behaviour: `services/market-data.ts:141` said
  the bootstrap "explicitly opts out when it serves its canonical stale snapshot", and
  `candle-series.ts:166` said any `x-candle-cache: stale` response has no settled horizon.
- Ran locally: `test:stock-route` (28), `test:stock-stream-route`, `test:stock-snapshots`,
  `test:candle-loading` (87, includes `candle-response-authority`), `test:multi-asset-venues`,
  `test:chart-alerts`, plus `tsc --noEmit`. The full 60-script `npm run test` chain was not run
  locally; CI covers the rest.
- Not done here: there is still no visible "unconfirmed" affordance on the chart. The flag can now
  carry one; building it is its own change.

### Follow-up, same day: merging #455's diagnosis, and what it says about this change
`origin/main` moved three times while this branch was open (#455 cc9930d, #456 0bf6c14, #459
ba95e1d). Only `todo.md` conflicted, twice, and only positionally — both sides append dated
entries. Resolved by keeping main's entries in place and appending this branch's after them;
verified line-by-line rather than by eye, which matters because main's side was **not** a pure
append (#459 prepended 29 lines at the top of the file, and a rebuild-from-base resolution would
have silently dropped them). `ARCHITECTURE.md` auto-merged cleanly: #456's hunk is in the
flat-zero-volume-row section, ~240 lines from this branch's.

**#455 is about the same flag, and it constrains what this change may claim.** Its diagnosis:
`fresh` is the lake's word for "the refresh call did not throw", never "the tail advanced", so an
upstream returning an empty chart — a delisted symbol, a throttle, a held lease — is also scored
`fresh`. Every `confirmed: true` in this route inherits that.

Measured against this branch rather than argued: for a FONR-shaped symbol (lake answers `fresh`
over a months-old tail) exactly **one** request shape changes answer — a repeat request inside 30s
with no `confirm` and no `partial`, whose cache read wins the opening race. It read
`false`/`degraded` before and reads `true`/`fresh` now. Cold requests, `confirm=true` requests and
post-30s requests were already `true` on both sides, so this widens the *reach* of #455's defect
without adding a new kind of wrongness — and the shape it widens into is the chart's steady state,
because the relay renews `confirmedAt` every 10s using the same predicate.

Not fixed here, deliberately. The fix is #455's own recommendation — give "upstream says no data"
its own state through parse → gapfill → route — and #455 warns that any recency gate must not
treat a delisted symbol's complete series as a failure. Building that inside this route would
duplicate a fix that belongs upstream and would be the wrong place to get that subtlety right.
What changed instead is the prose: `snapshotConfirmationIsCurrent`'s doc now states that it bounds
the confirmation's age and not its worth, the branch comment points at it, and `ARCHITECTURE.md`
records that the confirmation is only as strong as the lake's `fresh` and cross-references the
findings doc. `docs/findings-delisted-symbols-confirmed-fresh.md`'s citation of `route.ts:156` was
updated — this branch moves that expression to line 183.

### Follow-up, same day: #460 shipped the upstream fix, and it changes this entry's conclusion
Merging `main` again picked up #457 and **#460, the lake-side fix** the findings doc asked for.
Only `todo.md` conflicted; `ARCHITECTURE.md`, `candle-series.ts` and the findings doc all
auto-merged coherently, checked by hand rather than assumed.

The paragraph above said this change "widens the reach of #455's defect". After #460 that
conclusion is wrong, and the reason is worth recording. #460's design pass **rejected** the
findings doc's own step 3 — "have the route stop reporting `confirmed: true`" — as the regression
the investigation forbids: `confirmed: false` makes `candle-response-authority` return false for
every Yahoo venue, which pins `feedStatus: 'degraded'`, hard-disables `canEvaluateCandleAlerts`,
suppresses the IndexedDB write so the symbol shows a skeleton on every switch, and burns the 1.5s
grace on every request. For a delisted symbol whose series is complete and correct, `confirmed:
true` is the right answer. That is the opposite of the caveat written above, and it vindicates the
decision not to build a recency gate here.

What shipped is step 2 alone: `gapfill.ts` counts the bars a `refreshTail` leg actually returned
and scores `fresh-unverified` when that count is zero. `server.ts` then collapses that onto `fresh`
on `x-market-data-refresh` and emits the true state on a new `x-market-data-tail-state`, because
the app is a separately deployed image whose `parseLakeRefreshState` coerces any unknown token to
`degraded`. Nothing under `app/procharts` changed, so **this route behaves identically before and
after #460** — the measured one-shape flip stands as a fact, but it is no longer a flip into a
defect.

The honest residual, narrower than what was written above: a live symbol whose upstream goes
transiently dark is still indistinguishable from a delisted one, and its stale rows still drive
alerts. #460 names that as open and app-side — `symbol_directory` is the only signal that separates
them. This change widens the warm-cache repeat shape into that case too, which is worth a
reviewer's eye and is not something a recency test in this route could fix without reintroducing
the regression #460 just ruled out.

# 2026-09-19 — Delisted vs upstream-dark: evaluated, rejected, and instrumented instead

Follow-up to the `fresh-unverified` entry above. The task was to separate a delisted symbol from a
live one whose upstream went dark, using `symbol_directory`. **It was investigated and not built** —
every candidate signal fails, and a wrong "dark" verdict produces the outcome this work exists to
prevent. Full evidence: `docs/findings-delisted-symbols-confirmed-fresh.md`.

- [x] `symbol_directory` rejected: the prune is a hard delete with no hysteresis (one absent run
      deletes the row), there is no tombstone or history, `range: [0, 25_000]` truncation is silent
      and undetectable, coverage is US stock/fund/dr only, the app reads it over HTTP with a 2s
      timeout, a scanner outage returns 200, `asOf` is discarded and freshness is in no `/health`.
- [x] Upstream shape rejected: FONR/ZEUS/SMLR return HTTP 404 `"No data found, symbol may be
      delisted"` — and the bogus ticker `ZZQQXX9` returns it **byte-identically**. It means "no data
      for this symbol", which includes the live warrants and rights Yahoo never carried. A live AAPL
      returns one of the other empty shapes for a weekend window.
- [x] Found that the premise breaks anyway: **CCRN returns one bar and scores `fresh`**, not
      `fresh-unverified`. One of the three motivating symbols is outside the signal entirely.
- [x] Shipped instead: the lake's verdict now reaches the response on `X-Market-Data-Tail-State`
      (`lib/market-data.ts` captures it, `/api/stocks` echoes it). Nothing branches on it, no client
      reads it. `x-market-data-refresh` and `x-candle-confirmed` are unchanged.
- [x] Pinned the real captured payload in `stocks-upstream.test.mts`, with the bogus-ticker negative
      beside it — the precondition the earlier design pass named and could not satisfy.
- [x] Corrected an overstatement in the #460 write-up: the state was observable only in lake logs,
      never from the public API. A probe of FONR could establish "not degraded" and nothing more.

## Still open, in priority order

- [ ] The **CCRN class**: a months-stale tail upstream keeps answering. Needs an age floor on the
      returned bar, which collides with "a same-key restatement is legitimately fresh".
- [ ] A better delisted signal: `market_candles.source_provider` is per-row, so "Yahoo 404s a series
      whose stored maximum bar Yahoo itself supplied" excludes the instruments Yahoo never carried —
      the false-positive class that sinks the naive version. Needs a design pass.
- [ ] Latent: an Alpaca leg that throws for a delisted symbol scores `degraded`. Not firing in
      production today (FONR returns `fresh`), and not fixable without the classifier.
- [ ] Scanner: prune hysteresis, surface `asOf`, expose directory freshness in `/health`, detect the
      25,000-row truncation.

# 2026-09-20 — Market data: stop re-dating a confirmation the lake never made

## Checklist

- [x] Establish what #460, #458 and #462 already shipped
- [x] Probe the upstream signal, including the negatives
- [x] Abandon the lake-side classifier once the probe refuted it
- [x] Gate the three sites that write the durable `confirmedAt`
- [x] Tests, mutation-checked
- [x] docs/findings-delisted-symbols-confirmed-fresh.md, ARCHITECTURE.md

## Review

**I built the wrong thing first and reversed it.** The original branch added a lake-side
`upstream-absent` state: `parseYahooCandles`'s payload carries `No data found, symbol may be
delisted` for FONR, ZEUS and SMLR, so a predicate read that clause, `gapfill` scored it ahead of
`fresh-unverified`, and the app advanced `confirmedAt` on it because "upstream answered, so the
series is complete." That reasoning was a delisting inference wearing a provider statement.

#462 landed first and rejected the same design. Rather than take it at face value I probed the
negatives I had never tested: `ZZQQXX9`, `NOTAREALTICKER` and `AAPLZZ` all return that 404
**byte-identically**. The signal means "Yahoo has no data for this symbol", which covers
delisted, never-listed and renamed alike, so confirming a series on it is unsound. Dropped the
predicate, the `upstreamAbsent` field, the gapfill scoring and the server collapse change; the
lake is untouched. The abandoned design is on `backup/upstream-absent-design` if the reasoning is
ever wanted.

**What survived is the half neither #460 nor #462 fixed.** `fresh-unverified` is the lake stating
it obtained no bars -- not a claim about the symbol -- so acting on it is not the classification
#462 rejected. `x-market-data-refresh` collapses it onto `fresh`, so `/api/stocks` minted
`confirmedAt = Date.now()` for a refresh that returned nothing, Redis kept it for seven days, and
the relay re-stamped it every poll. `lakeTailRefreshWasProven` now gates the three sites that
write it: the route's `storeSnapshot`, its snapshot read-back, and the relay's `mergeTail`.

Nothing else moved. The rows are still served, still persisted, still `confirmed: true` --
withholding any of those is the forbidden cascade, and an ended series is genuinely complete. Net
diff is 43 lines of source across three files; the first attempt was ten times that.

**Consequence worth naming.** A dark symbol now ages past the 30s immediacy gate and takes the
grace branch, where the running refresh still reports `confirmed: true`. Latency, never authority.

**Still open,** unchanged by this: delisted is still indistinguishable from dark, and alerts still
evaluate on a dark tail because `canEvaluateCandleAlerts` hard-requires `confirmed === true`.

## Tests

stock-route 32 (+2), stock-stream-route 9 (+1). Typecheck clean. Mutation-checked: treating an
unverified tail as proven -- the pre-fix behaviour -- breaks one test in each file; making nothing
proven breaks 9 in stock-route.

The relay site nearly shipped untested in the first attempt, and stock-stream-route stayed green
under the mutation until a test for it existed. Worth remembering that a lever with no test looks
exactly like a lever that works.

One flake found and fixed by running the suite 12 times rather than once: the confirmation test
seeded from the response header, but the route stamps that header when it answers while the store
stamps its own row during the write that follows. Two `Date.now()` calls, 1ms apart often enough
to fail 1 run in 12. It now reads the seed from the store, which is what the follow-up reports.
15/15 and 10/10 clean since.

# 2026-09-20 — live-dark: the signal it needed was drowned in contention

## Ask
Fix the "live-dark" half of `docs/findings-delisted-symbols-confirmed-fresh.md`: a live symbol
whose upstream goes transiently dark is served stale rows branded confirmed, drives alerts, and
advances `confirmedAt`, exactly like a delisted one.

## What the investigation found instead
The fix as specified could not be built, because its input signal does not mean what it says.
`fresh-unverified` had **two** producers, not one. Besides "upstream answered and held no bars",
it also covered a read that did no upstream work at all: `gapfill.ts` returns early when the
per-bucket tail-refresh claim is already held (`tailClaimToken === null`) or when the bucket was
recently completed. Neither path touches `tailRows`, so both scored the same verdict — and the
repo's own test, *"a live tail that loses its claim is fresh-unverified, not fresh"*, pinned that
as intended.

The collision is not rare, it is the normal case: `config.tailRefreshBucketMs` is capped at 10s and
`STOCK_STREAM_POLL_MS` is 10s, so for any charted symbol an ordinary `/api/stocks` read routinely
coincides with the relay and loses the claim. Building the directory probe on top would have parked
alerts and marked panes unconfirmed for healthy symbols constantly — the same regression #460
ruled out, arriving by a different door.

## Checklist
- [x] Verify the conflation from source rather than accepting it: `tailRows` (declared once,
      incremented once, read once) and both early `return 0` paths
- [x] Verify the 10s bucket vs the 10s relay poll — the reason it is common, not rare
- [x] Split `deferred` out of `fresh-unverified` in the lake
- [x] Make a deferral outrank the empty reading when one request produces both
- [x] Collapse `deferred` onto `fresh` on the legacy header, same as `fresh-unverified`
- [x] Plumb `x-market-data-tail-state` into the app, failing open in both directions
- [x] Re-emit it from `/api/stocks`, reported and not acted on — superseded mid-flight by
      #462, which shipped the same plumbing on `X-Market-Data-Tail-State`; this branch
      dropped its duplicate and kept theirs
- [x] Tests: lake scoring, header collapse, app parse and echo
- [x] End-to-end through a real dev server on every branch
- [x] Record the measurement recipe and the two design constraints for the behavioural half
- [ ] The behavioural half — deferred until production says how often the dark case fires

## Review
- `services/market-data/src/gapfill.ts`: `LakeCandlesResult.refresh` gains `'deferred'`; a
  `tailDeferred` flag beside `tailRows` is set on both early-return paths; the scoring ternary
  puts `deferred` ahead of `fresh-unverified` so the actionable token is only ever claimed on
  direct evidence of an empty upstream.
- `services/market-data/src/server.ts`: the collapse onto the legacy `x-market-data-refresh`
  now covers `deferred` too. Same reason as before — an older app coerces unknown tokens to
  `degraded` — and the true token still travels on `x-market-data-tail-state`.
- `app/procharts/lib/market-data.ts`: new `LakeTailState` type and `parseLakeTailState`, which
  fails OPEN in both directions (missing header = older lake, unknown token = newer lake, both
  fall back to the legacy value). `parseLakeRefreshState` is untouched: it owns the legacy
  channel and its `degraded` fallback is the mixed-version guard.
- `app/procharts/app/api/stocks/route.ts`: `tailState` carried on `CurrentStockRefreshResult` and
  emitted on a response header. **Superseded before this branch merged:** #462 landed the same
  app-side plumbing on `X-Market-Data-Tail-State`, so the merge took theirs wholesale and dropped
  this branch's duplicate. Their passthrough is the better of the two — mine parsed against a
  typed allowlist, which this branch's own new `deferred` token would have forced me to widen,
  while an unvalidated echo carries it for free. What survives here is the lake-side split, which
  #462 does not touch.
- The `live tail refresh obtained no bars` warning needed no change. It sits on the real fetch
  path, so after the split it covers exactly `fresh-unverified` instead of undercounting a token
  that meant two things.
- Tests: market-data 346 pass / 0 fail (up from 345; the claim-lost test now asserts `deferred`
  and a new server test pins the header collapse for it). app 29/29 stock-route including a new
  four-case test — `fresh-unverified` and `deferred` echoed, an invented token and an absent
  header both falling back to `fresh` rather than `degraded` — plus candle-loading 89/89,
  stock-stream-route 8/8, `tsc --noEmit` clean on both projects.
- Verified end to end against a real `next dev` with a stub lake that dictates the tail state.
  All five branches through the actual route: `fresh` -> `fresh`, `fresh-unverified` ->
  `fresh-unverified`, `deferred` -> `deferred`, `invented-later` -> `fresh`, header omitted ->
  `fresh`. In every case `x-market-data-refresh` stayed `fresh` and `x-candle-confirmed` stayed
  `true`, which is the no-behaviour-change claim, measured rather than asserted. AAPL's chart
  painted normally throughout.
- **Not done, and why.** The behavioural change — park alerts and stop advancing `confirmedAt`
  while dark — is designed but not shipped. Two reasons. It needs the base rate, which was
  unmeasurable until this split because the header reported contention as darkness; the findings
  doc now carries the one SQL statement that produces it. And the right shape is not
  `candlesConfirmed: false`: for a dark symbol the rows are still canonical and reconciled, so
  flipping that flag revokes a claim that is still true in order to revoke one that isn't, which
  is why #460 read it as a regression. The shape that survives is a separate pane state gating
  alert evaluation and the `confirmedAt` advance, decided at the snapshot-write boundary so
  `/api/stocks` and the relay cannot disagree, surfaced through #457's existing
  `instrument-legend-delayed` chip rather than a second badge.

### Follow-up, same day: the split nearly reopened the stamp defect #465 just closed
Merging `main` again picked up #465, which added `lakeTailRefreshWasProven` to gate the three
sites that write the durable `confirmedAt`. It excluded the unproven case **by name**:
`result.tailState !== 'fresh-unverified'`.

This branch splits `deferred` out of that token. So on merge, a read that lost the tail-refresh
claim would have reported `deferred`, passed the `!==` test, and re-dated the stamp — reopening
the exact defect #465 closed, in its most common case, since `deferred` is what a charted
symbol's read reports whenever it races the relay. Nothing would have failed: #465's tests pin
`fresh-unverified`, which still behaves, and the split's own tests pin the lake, which is correct
either way.

Fixed by naming the unproven set instead of excluding one member — `UNPROVEN_TAIL_STATES`, now
`{fresh-unverified, deferred}` — with an unrecognized verdict still counting as proven, matching
the collapse: an app that does not know a token must not brand a series stale. Pinned by a test
that fails against the old one-member form and passes against the set, checked both ways.

Two conflicts in this merge ran *through* a test body rather than between tests, leaving both
sides' closers outside the markers. A brace-depth scan over the resolved file caught it; reading
the diff did not. Worth doing routinely on any conflict inside a function.
# 2026-09-19 — Correction: the `Delayed` chip shipped with four defects

Follow-up to "A stale pane now says so" above. That change was merged (#457) **before** the
adversarial review I had running against it came back. The review raised 14 findings, 9 survived
refutation, and four were real defects already on `main`. CI could not have caught any of them: the
tests only exercised 1D panes, which was exactly the blind spot. Fixed here.

## The four

1. **4h/8h/12h stock panes lit the chip ~30 min every trading day.** The lake builds those
   timeframes from hourly rows inside *epoch-aligned* buckets while the rows themselves are anchored
   to the 13:30 UTC session open, so the 12:00 bucket's last constituent is the 15:30 row (closing
   16:30) and the 16:00 bucket cannot exist until that row lands. `getCandleCloseTime` returns the
   nominal 16:00, so a healthy pane read as delayed for the half hour between — plus a second window
   on 4h in winter. `services/market-data/src/backtests.ts` already compensates for this exact
   offset (`HOURLY_AGGREGATED_INTERVALS`, +1h) and so do two other places in the service; the chip's
   path did not. `getAggregationLagMs` mirrors it.

2. **Ratio/expression panes lit it every night and all weekend** (~48h/week). `reportedSession =
   isYahooVenue ? sessionQuote?.session : 'regular'` treated *every* non-Yahoo venue as continuously
   traded. True of crypto, false of `expression`: `AAPL/MSFT` keeps equity hours but is never
   subscribed to the relay, so it has no session to report. Now an explicit `CONTINUOUS_VENUES`
   allow-list; anything outside it and outside the Yahoo set is never judged.

3. **Replay lit it permanently on every pane.** Replay truncates the series at the cursor, so the
   tail is closed by construction. The legend had no replay awareness at all; it now takes
   `replayActive` and the selector short-circuits on it.

4. **The justification in ARCHITECTURE.md was itself an overclaim** — the same sin this feature
   exists to report. It said a badge keyed off `candlesConfirmed` "would be lit forever". False: the
   HTTP header `x-candle-confirmed` is permanently false, but the *client field*
   `pane.candlesConfirmed` is a different value that the relay `status` event routinely sets true —
   which is what lets candle alerts fire at all, as the same document says three thousand lines
   earlier. The decision to key off the clock still stands, for the reason that was always the real
   one: the clock keeps meaning the same thing when the feed degrades, while an authority flag is
   cleared the moment a socket drops. The docs now name all three "confirmed" values separately.

## Shape of the fix

`isPaneTailStale` now takes one options object including the pane's `symbol` and `replayActive`, and
resolves venue, session eligibility and aggregation lag itself — one tested place instead of logic
split between the selector and the legend, which is how defect 2 slipped in.

## Review

Every fix is mutation-tested: reverting each one individually (replay guard, continuous-venue
allow-list, aggregation lag, grace, unreported-session guard) makes the suite fail. That check is
what the previous round lacked — the reviewer's point that no test let the clock *alone* cross the
grace is also closed, since the outage case now asserts on a byte-identical series with only `now`
advancing.

Tests: `candle-series` 23/23, 5/5 mutations caught, `pane-delayed` e2e 4/4, `tsc --noEmit` 0 errors.

**Process lesson, recorded because it is the actual cause:** I merged on "CI is green" while my own
review was still running. CI green was never evidence about this change — the suite had no 4h, no
expression, no replay and no multi-timeframe coverage. Wait for the review that was commissioned, or
do not commission it.

# 2026-09-19 — Delayed chip: defect 3 (replay) verified, and the over-suppression it left

Adversarial re-review of b9128d7's third fix: does `replayActive` actually close "replay lit the
chip permanently on every pane"?

**It does, and structurally rather than by luck.** Truncation is derived, never stored: `displayPanes`
is a `useMemo` over `(chartPanes, replay, replaySubBars)`, and nothing writes a truncated array back.
Checked every route by which one could: the four `persistCanonicalPaneSnapshot` callers all pass
network candles, `cloneChartPaneState` and `restorePaneHistoryState` both source from the functional
updater's live `chartPanes`, and the two `paneStatesRef.current[...].candles` reads are drawing
hit-tests. So a pane can never hold replay-truncated candles while `replay` is already null — not on
leaving replay, not on a layout restore. A saved replay is a localStorage cursor, and the only thing
that consumes it is `openReplay`, which sets `replay` non-null in the same call. There is exactly one
`InstrumentLegend` render site (`renderInstrumentLegend`, via `PaneOverlays`, no memo boundary), so
no second legend can miss the prop.

**But the flag was wider than the thing it stands for**, and the miss is the other half of the design
constraint. `replay !== null` is true in two states where `displayPanes === chartPanes` — armed with
no cursor, and while a start point is being picked — so the chip was suppressed on a pane painting
*live* candles. `createReplayState()` opens in exactly that state, and a trader can sit in it. A
genuinely dead feed showed nothing, which is the failure the chip exists to report:

    dead 1m STOCK:AAPL feed, tail 20 min old, session regular
      replayTruncated=false -> true      replayTruncated=true -> false

Fixed by naming the predicate once. `isReplayTruncating(replay)` moves next to `getReplayCandles` in
`lib/replay.ts` — which deliberately cuts by cursor alone and leaves the picking decision to its
caller, so this is that caller's half made explicit. `ChartWorkspace` derives it once and passes the
same value to the `displayPanes` guard and to the legend, so the two can never drift. The prop and
the selector field are renamed `replayActive` -> `replayTruncated`, because a flag that is false
while replay is open needs a name that says what it means.

Mutation-tested, three ways: dropping `replayTruncated ||` from `isPaneTailStale` fails two
`candle-series.test.mts` tests; dropping `!replay.picking` from `isReplayTruncating` fails
`replay.test.mts`; both restored green (23/23 and 1/1). `tsc --noEmit` clean.

**Residual, deliberately left:** inside replay with the cursor at the live edge, `getReplayCandles`
returns the array unchanged, so `isReplayTruncating` is true over an untruncated series and the chip
stays dark. That is the user having opted out of watching live, not a healthy pane being misread.
And the *wiring* itself — that `ChartWorkspace` passes `replayTruncated` rather than `replay !== null`
— has no automated test, because it lives inside a 15k-line component; the shared predicate is what
guards it.

**E2E added, and it is the only test that can see the wiring.** `isReplayTruncating`'s two callers
are both inside ChartWorkspace, so a unit test cannot tell "the toolbar is open" from "the series is
cut". `pane-delayed.spec.ts` now opens replay on a stale STRL pane and asserts the chip is still lit
while the picker is armed, dark once a start point is placed, and lit again after leaving. Both
wirings fail it: `replayTruncated={replay !== null}` fails the armed-replay assertion, and
`replayTruncated={false}` — defect 3 itself — fails the placed-cursor one with the chip lit
(`Expected: 0, Received: 1`). 6/6 green restored.

**The spec carried the same overclaim.** `design/DESIGN.md` § Market session and
`design/gallery/components/market-session.html` both stated the guard as "Bar replay is never
delayed", which is the toolbar, not the cut — the same shape of overclaim defect 4 found in
ARCHITECTURE.md. Both now say the condition is the cut. Design-token parity green (7 canvas-chrome
tokens, 2055 var() references), gallery markup verified intact in a browser (1 `<strong>`, 1
`<code>`, paragraph reads through). `next lint` on the four changed source files reports no
`react-hooks/exhaustive-deps` finding for the memo's new dep — only the pre-existing
non-null-assertion warnings those files already carry.

# 2026-09-20 — Delayed chip: allow-list derived, and the `confirmed` justification re-checked against #458

Two follow-ups on `claude/pane-delayed-fixes` before merge.

**1. The continuous-venue allow-list is now derived, not copied.** The hand-written list was
correct, but nothing held it there: the verification round reduced it to `binance-spot` alone and
the whole suite stayed green, because every test charts BTCUSDT. A venue silently dropping out
means crypto panes stop reporting staleness — a false negative, the harder kind to notice. It now
derives from `CRYPTO_WEBSOCKET_VENUES` and is typed `ReadonlySet<Venue>`, so a seventh venue joins
automatically and a typo fails the typecheck. The new test walks all six, building each symbol from
`VENUE_PREFIXES` so the fixtures cannot drift either; it fails against the reduced-list mutation.

**2. #458 landed and invalidated the reason this feature gave for itself.** The original
justification — and the task brief — rested on `staleSnapshotResponse` hard-coding
`confirmed:false`, which made `x-candle-confirmed` permanently false for any charted symbol. #458
fixed exactly that: `/api/stocks` now reports the confirmation the lake actually made. So the stated
reason ("a badge keyed off it would be permanently lit") became false the moment that merged.

The *decision* is unchanged — the clock is still the right primitive — but the reason had to be
restated to the durable one, in ARCHITECTURE.md, DESIGN.md and the selector's own comment: the
confirmation flags answer **a different question**, namely whether the feed has authority right
now. Authority is lost when a socket drops and regained on reconnect, neither of which changes how
old the bar on screen is; and a perfectly healthy, fully confirmed feed can sit on a previous
session's bar for a whole session, which is precisely the state the chip reports.

**This is the third time in this feature's short life that a doc claim about `confirmed` went stale
or was wrong.** Worth noting as a pattern: justifications that lean on a *current bug* elsewhere
expire when that bug is fixed. A reason that rests on what a value *means* does not.

## Review

Tests: `candle-series` 24/24 (incl. the six-venue walk), reduced-list mutation caught,
`tsc --noEmit` 0 errors. Rebased onto #458; the only conflict was this file, an append-only log, and
both entries were kept as before.

# 2026-09-20 — The `Delayed` chip becomes the `Stale` chip: keyed off the feed, not the calendar

Implements `HANDOFF-delayed-chip.md` (written on `claude/pane-delayed-fixes`, PR #461). Supersedes
#461: its eight code commits are cherry-picked here unchanged; the handoff document itself is not
landed, since this entry and `ARCHITECTURE.md` carry what survives of it.

## Ask

The chip merged as #457 was defective in three measured ways: it lit for 234 consecutive minutes
on a thin ETF (PBJ 1m), for an hour every weekday on every commodity and bond future inside the
CME halt, and all weekend on any pane the relay had not answered for — and it stayed dark through
the outage it was built for, because its only market-open input was the session report from the
same Yahoo request whose failure it was meant to report. Noisy when healthy, silent when broken.

## What the handoff got right, and what had moved under it

Its four traps were verified in code, and they hold: `candlesConfirmed` / `feedStatus` /
`x-market-data-refresh` do not separate a thin symbol from a dark upstream; Alpaca masks a
Yahoo-only outage on credentialed US equities; a delisted symbol's chart is correct and answers
"no bars" for ever. But #463 merged seventeen minutes before the handoff was written, and it
splits `deferred` out of `fresh-unverified` — so Trap 2's "the losing replica scores
`fresh-unverified` on every tick" is no longer true. The losing replica scores `deferred` and is
merely *blind* to an empty-chart outage. That turns the lake-side receipt from a safety
precondition into a coverage improvement, and relaxes the deploy order to "either image first".

The design panel the handoff cites (4 approaches x 4 judges) did not endorse the eleven-hop
receipt outright: two judges found it blind to the exact shape that created the chip (a lake that
keeps answering with old rows), and the shippability judge recommended a two-stage hybrid. That
hybrid is what shipped.

## What changed

**Design first** (`design/gallery/components/market-session.html`, `preview.css`,
`design/DESIGN.md`): `session-delayed` is now `session-stale`, label `STALE`, tooltip *Feed
unconfirmed — newest bar's interval has closed*. The gallery draws three rows: the fault beside an
open market, the same fault beside a closed one, and the healthy pane. The word changed with the
condition — the chip can now light beside a grey *Market closed* glyph when the feed dies
overnight, and "delayed" would be false there. Same token, same recipe.

**Selector** (`features/chart/lib/candle-series.ts`): `isPaneTailStale` takes
`feedUnconfirmedSince` — a `{ seriesKey, since }` lapse stamp — instead of the session. Two facts,
in order: the feed has reported it is not vouching for at least one grace; then the newest bar's
interval closed more than a grace ago and no more than `PANE_STALE_MAX_TAIL_AGE_MS` (7 days,
floored at two intervals) ago. `reconcileFeedUnconfirmedSince` is the pure fold rule: `live` over
a verified tail clears, `connecting` carries, everything else starts it once; a new series never
inherits. `PaneFeedStatus` moved here so the fold can name it.

**Workspace** (`chart-workspace.tsx`, 53 lines): two pane fields, `tailUnverified` (written only by
the relay `status` handler) and `feedUnconfirmedSince` (written only by the single `setChartPanes`
fold, beside `settledHorizon`); `now` captured outside the updater so a double-run in development
stamps one instant.

**Relay** (`stream/route.ts`): `tailState` rides the `status` event *beside* `state`, never as a
third token — `state` recolours the feed dot and gates alerts. `session-chart.ts` passes
`allowEmptyCandles`, so Yahoo's empty-chart shape reports a real session from
`currentTradingPeriod` instead of leaving the glyph on its green fallback.

**Lake** (`gapfill.ts`, `db.ts`): `wasWindowFetchedRecentlyWithBars` — the shared receipt over the
populated series' stable `(0, 0)` claim, `bars > 0` required. A deferred refresh with no such
completion in three buckets is reported `fresh-unverified`, so the replica that always loses the
claim learns of the outage too. Both tokens were already in `UNPROVEN_TAIL_STATES` and both
collapse onto `fresh`; no other consumer moves.

## Checklist

- [x] Cherry-pick #461's eight code commits onto main (only `todo.md` conflicted, kept both)
- [x] Draw the stale chip in the gallery, both themes, three states; promote to DESIGN.md
- [x] Selector rewrite: lapse stamp, positive evidence first, age cap, session input removed
- [x] Fold helper, pure, one failing test per rule
- [x] Pane fields + single-writer fold in ChartWorkspace; relay `tailState` read
- [x] Relay: `tailState` on `status`; session event for an empty chart
- [x] Lake: bars-only receipt on a deferred populated refresh
- [x] Tests: candle-series 27, stock-stream-route 12, gapfill/db/server 71, e2e 8, parity 1
- [x] Mutation table: 16/16 caught (replay, venue, null lapse, lapse grace, clock, bar grace,
      lag, age cap, cap floor, four fold rules, receipt ignored, receipt without `bars`)
- [x] ARCHITECTURE.md "Pane freshness" rewritten; both inline mentions corrected; findings doc
      and the verify-procharting feature map updated
- [ ] Quote-disagreement trigger (the only thing that would catch a lake stall with rows) —
      deliberately not built; needs its own design pass. Documented as "what it does not catch".
- [ ] Close #461 once this lands

## Review

- `candle-series` 27/27, `replay` 1/1, `stock-stream-route` 12/12 (three new: `tailState` for
  `fresh-unverified`, `deferred`, `fresh` and absent; a `session` event on the empty-chart
  shape), market-data 71/71 (two new gapfill cases, one db case; two existing fakes taught the
  receipt query), `design-token-parity` 1/1, `tsc --noEmit` clean on both projects, `next lint`
  clean on every changed source file (pre-existing non-null-assertion warnings only).
- `pane-stale.spec.ts` 8/8 against a real `next dev`, under `page.clock.install()` placed before
  boot so the legend's own 30s tick and the lapse stamps are both driven by `fastForward`. The
  stub now answers `/api/stocks` with `x-candle-confirmed: true`, because the bootstrap repair the
  app runs on subscribe otherwise fails and drops every stock pane to `degraded` — which would have
  lit the chip with no event injected at all. Both theme colours asserted byte-identical to the
  gallery (`rgb(250,224,122)` dark, `rgb(185,138,18)` light); app and gallery screenshots compared.
- Formatting: prettier is not run by CI, and `chart-workspace.tsx`, `instrument-legend.tsx` and
  the test files were not prettier-clean at HEAD. A whole-file format added 1,791/1,123 lines of
  unrelated churn to the workspace; restored from HEAD and re-applied, and the pre-existing drift
  reverse-patched out of the other four, so only task hunks are in the diff.
- Not done, and why: the quote-disagreement trigger. It is a third mechanism, needs the snapshots
  route's all-rejected cache fallback (`snapshots/route.ts`, serves pre-outage entries as 200 with
  no expiry) fixed first, and the data-layer bug it would catch was fixed in #454. `ARCHITECTURE.md`
  now says plainly that a lake stall with rows is not caught, rather than overclaiming a third time.
- Known trigger, documented rather than hidden: the lake scores `degraded` when *either* provider
  leg rejects, so an Alpaca-only fault lights every closed-bar stock pane after a grace. An
  infrastructure fault, not a healthy-feed false positive, and the toolbar dot already shows it.
- Deploy order: either image first. An app on an older lake never sees `fresh-unverified` on the
  losing replica (blind, not lit); a lake on an older app has its extra `fresh-unverified` collapsed
  onto `fresh` as before.


## Continuous data quality service (2026-09-20)

- [x] Trace boundary-only lake repair and the custom trend-line refinement limit.
- [x] Add durable, leased audits across the known instrument catalogue and eleven stored timeframes.
- [x] Compare bounded provider windows, repair through canonical writes, and verify storage.
- [x] Audit scanner source revisions, default/custom trend lines, and S/R Vol readiness.
- [x] Add issue/event history, structured logs, operations endpoints, and grouped GitHub incidents.
- [x] Integrate VM and Kubernetes service deployment without editing environment files.
- [x] Complete database, browser/DevTools, deployment and regression verification.
- [x] Update architecture, service runbook and verification feature maps.
- [x] Review, commit, push, merge after checks, and clean verification artifacts (PR #468).

### Agent checklists

- Candle reconciliation: `todo-candle-audit.md`.
- Scanner readiness: `todo-scanner-readiness.md`.
- Service deployment: `todo-data-quality-deployment.md`.

### Review

- Added a separate quality service with durable per-series tail/history jobs, active-chart priority, provider comparison, canonical repair, and serializable source-revision fencing. A concurrent live write defers the audit without inventing a gap incident.
- Scanner snapshots now preserve captured source revisions, always compute default geometry, mark valid no-zone results ready, maintain eleven canonical intervals, and precompute 15,000-bar custom trend lines. Retired fundamentals rows do not create permanent incidents.
- Added structured logs, retained issue/event history, private operations APIs/metrics, optional grouped GitHub issue lifecycle and webhook delivery. Status transitions fence old notification acknowledgements. No environment files or user instruction files were changed.
- Verification: 35 data-quality assertions/tests passed with real PostgreSQL and Chromium/CDP operations checks; 264 scanner tests passed with all PostgreSQL suites enabled and no skips. The canonical provider/DB/validation tests, both service builds, and scoped ESLint passed.
- Browser: 18 existing scanner cases passed (Auto Trend Line, S/R Vol, partial/complete coverage). Inspected settings screenshots and 18 traces: 1,546 actions and 469 network entries, no 5xx responses. Existing fixture 401 preset-storage requests and intentionally missing-logo 404 remain expected; account sync and live provider coverage were not claimed. Operations browser proved open issue -> verified recovery -> resolved history with zero CDP runtime exceptions/failed requests.
- Deployment: VM regression/recovery tests, Kubernetes policy/render/schema verification (167 valid resources), Docker production build and nonroot read-only container smoke passed. GitHub requests in tests were mocked; an Issues-write deployment secret is required to enable real GitHub alerts.
- Capacity: recheck intervals are scheduling targets, not full-universe freshness promises. Active series have priority; backlog is exposed. Provider retention and rate limits remain explicit. Direct crypto feeds and derived two-hour scanner snapshots are outside the eleven-interval lake scope.
- Review caught and fixed live/audit overwrite races, first-migration inventory race, notification transition race, source-revision calculation races, and retired-fundamentals false positives.


## Data-quality startup and priority follow-up (2026-09-20)

- [x] Confirm the fetch-window predicate uses the bigint index as a range.
- [x] Align the millisecond cutoff type with the indexed claim column.
- [x] Run PostgreSQL integration and Playwright/CDP operations checks.
- [ ] Review, commit, push, merge after checks, and clean task artifacts.

### Review

- PostgreSQL previously cast each indexed claim timestamp to numeric and filtered old requests after scanning them. Casting the cutoff to bigint enables an index range condition while retaining the two-minute priority window.
- The main data-quality service change was merged in PR #468 with all 11 CI checks passing; its task branch and worktree were removed. Existing user changes in the main checkout remain untouched.
- Follow-up verification: 35 data-quality tests/assertions passed against three isolated PostgreSQL databases with no skips. Playwright/CDP confirmed status, open incidents, recovery, and resolved history with zero runtime exceptions or failed requests. Service build and scoped ESLint passed. PostgreSQL EXPLAIN confirmed an index range condition; flooring the cutoff preserves the original fractional-millisecond boundary. Temporary test database and log artifacts were removed.

- [x] Diagnose production discovery timeout: one transaction rolled back over 409,000 inserted jobs.
- [x] Commit bounded discovery batches and preserve completed work across retry.
- [x] Verify failed-batch recovery, isolated maintenance recovery, and safe SQLSTATE diagnostics.
- Agent checklist for maintenance recovery: `todo-maintenance-recovery.md`.
- Startup follow-up verification: all 37 tests passed with real PostgreSQL and Playwright/CDP, including committed-batch survival after injected failure, complete/idempotent retry, cancellation, task-specific incident recovery, and SQLSTATE redaction. Build and scoped ESLint passed. Production evidence confirmed the original bulk insert timed out repeatedly with zero surviving jobs; deployment itself had succeeded.


## Scanner API connection isolation (2026-09-20)

- [x] Diagnose production readiness failure after stopping the faulty original auditor.
- [x] Reserve scanner API connections within the existing total connection budget.
- [x] Verify saturated background work cannot starve API health and queries.
- [x] Run scanner, data-quality, and Playwright/CDP regressions.
- [ ] Commit, push, merge after checks, deploy, and clean task artifacts.

### Review

- PR #469 passed CI and merged, but deployment failed before replacing data-quality because scanner readiness repeatedly exceeded three seconds.
- The original auditor was stopped cleanly to end its repeated bulk-insert rollback. No environment files or other services were changed by this recovery action.
- Production probes still showed intermittent scanner health: all five nonleader connections were occupied by background OHLC reads and metadata writes. API and background work shared a pool of six connections, including one reserved by leadership.
- Browser verification: 20 scanner cases passed; inspected 20 traces (1,640 actions and 512 requests) and screenshots. No page exceptions or HTTP 5xx; expected fixture responses were 401 for scanner preset storage and 404 for the intentionally missing logo. The unchanged quality service passed all 37 tests with three real PostgreSQL databases and Chromium/CDP operations checks.
- Final verification: all 268 scanner tests passed with every PostgreSQL suite enabled and no skips. Chromium/CDP confirmed HTTP 200 → 503 → 200 on leadership loss/recovery while four background connections stayed occupied; schema removal also returned 503. Service build passed. Scoped ESLint has only the existing console warnings in the startup file. Independent review found no pool routing or shutdown-order issues. Agent checklist: `todo-scanner-api-pool.md`.


## Candle audit numeric precision (2026-09-20)

- [x] Identify a production false gap from provider/storage numeric representation.
- [x] Align comparisons with canonical persistence and transport precision.
- [x] Verify repeated audits stay healthy while real small price/volume changes remain detectable.
- [x] Run PostgreSQL and Playwright/CDP quality checks, build, and lint.
- [ ] Commit, push, merge after checks, deploy, and clean task artifacts.

### Review

- Production scanner pool isolation passed six consecutive health probes in 4–8 ms under live background load. Bounded discovery committed over 37,000 jobs and candle audits began completing, including a healthy stock daily audit.
- Live bond audits exposed strict numeric comparison of stored `4.85599994659424` with provider `4.855999946594238`, repeatedly treating representational rounding as a revised candle.
- Fix: request `extra_float_digits=3` only within the existing serializable audit transaction. No tolerance, data rewrite, or global/session setting change. All three new regressions failed on old code and passed with the fix: unchanged stored bytes, a tiny real price correction, and a tiny volume mismatch protected by stronger provenance.
- Verification: all 40 data-quality tests passed against three isolated PostgreSQL databases with zero skips. Playwright/CDP verified issue recovery with zero runtime exceptions or failed requests; service build and scoped ESLint passed. Agent checklist: `todo-candle-audit-precision.md`.

- [x] Pace productive discovery batches to leave database capacity for foreground candle reads.
- The live rollout passed scanner readiness but later failed confirmed stock-candle reads with HTTP 502. Retained market-data logs show connection-pool acquisition timeouts; exact candle probes recovered after rollback stopped the auditor. No provider-rate-limit evidence was found. Discovery pacing now contains startup write pressure with a pause of at least five seconds or four times the previous batch's elapsed database work.
- Full quality verification passed all 44 tests with all three PostgreSQL databases and Playwright/CDP enabled, with zero failures or skips. The four added pacing tests cover committed-batch ordering, zero-insert pages, pause duration, and prompt cancellation without false recovery. Service build, source ESLint, and independent review passed; test files are outside the repository's typed ESLint project configuration. Pacing is per process, with no unsafe maintenance-lease renewal. Agent checklist: `todo-discovery-pacing.md`.
## Data-quality architecture review remediation (2026-09-21)

- [x] Review #468/#469 against the reported scanner symptom; publish `docs/reviews/2026-09-20-data-quality-architecture.md`.
- [x] Seed the migration-037 inventory at revision 0 so a populated database is not restated on the first audit tick.
- [x] Gate catalogue seeding by interval class and retire jobs an earlier catalogue-wide pass created.
- [x] Make the scanner readiness audit incremental, with a leased whole-inventory pass that alone resolves issues.
- [x] Index `priority_until` and keep a live-chart series prioritized through three failed attempts.
- [x] Add regression tests for all four, each verified to fail without its fix.
- [x] Report a measured sweep age on `/status` instead of implying `DATA_QUALITY_RECHECK_MS` is a cadence (finding 4).
- [x] Index `market_series_revisions(updated_at)` so the partial pass stops walking the full key range.
- [ ] Trading-session calendar and the provider-free candidate pass ("how I would build it") — not started.

### Review

- The migration bootstrap now writes `revision` 0. Every snapshot predating 037 carries `source_revision` 0, so 1 would have flagged the entire universe `scanner_snapshot_stale` on the first tick and requeued it. `on conflict do nothing` keeps the replay safe: a revision that has advanced is not reset.
- That insert is deliberately a no-op where the earlier form already ran. I first added an `update ... set revision = 0 where updated_at = to_timestamp(0)` to repair those rows and an adversarial review proved it fatal: the snapshot worker copies `revision` into `source_revision` and a rebuild is not a candle write, so a series the first wave already repaired sits at 1/1 still carrying the sentinel. The repair flipped exactly those converged rows to 0/1 and re-fired the restatement. Reproduced on a real PostgreSQL — it swapped which rows were stale — then removed. The test now asserts the invariant that matters: a replay cannot re-stale a converged database.
- `discoverAuditJobs` takes a second interval list. The catalogue seeds `1d`/`1w`/`1M`; everything shorter is seeded only where `market_ingestion_state` or `market_series_revisions` already holds the series, because seeding it from the catalogue is the full-universe intraday ingestion `backfill-us-market.sh` refuses without `ALLOW_LARGE_BACKFILL=1`. `retireUnseededAuditJobs` removes, in bounded pages and never under a live lease, what the previous behavior left behind. `/status` reports both sets.
- `auditScannerReadiness` takes `recentOnlyMs`. A partial pass reads only series whose revision moved and returns `complete: false`, which is what stops `resolveScannerIssuesExcept` from recovering a group it never examined — the one trap in this change. A non-positive window falls back to the full inventory rather than auditing nothing and calling it a pass. The whole-inventory pass holds a `scanner-full` lease, so its cadence survives restarts without new state.
- `prioritizeActiveSeries` promotes through `attempts <= 3`, overriding at most four minutes of the 30s/60s/120s/240s backoff, and its recheck floor is `15s * attempts` so a failing provider is not polled every fifteen seconds.
- Corrected two findings in the published review. The screenshot's message is already replaced by the existing progress disclosure, because `requiredTrendlineBars` is 15,000 + 100 warmup and the new cap is exactly 15,100. Reverting `DEFAULT_SNAPSHOT_INTERVALS` was withdrawn: `enqueueStaleSeries` selects from `market_candles`, so an interval with no candles produces no work, and reverting would only remove capability.
- The adversarial review also found three defects in the first cut, all fixed: `retireUnseededAuditJobs` deleted jobs without resolving their incidents, which nothing else can ever close, so they would re-notify forever; its `locked_until` guard sat inside an `in (select ... limit 10000)`, where `EvalPlanQual` re-checks only the key, so a job leased mid-pass was deleted under its worker — every qualifier now sits on the delete itself and the cap is gone, which also closes the 105-minute drain window; and the whole-inventory sweep booked its full cadence before running, so a sweep killed mid-flight blinded the audit for an hour. It now claims for one turn and records the cadence on success.
- Verification: data-quality 41/41 with PostgreSQL enabled (37 before), scanner 253/253 unchanged, both services typecheck, `eslint services/data-quality/src` clean. The migration and partial-pass tests were each re-run against the unfixed code and confirmed to fail. Provider coverage, GitHub credentials and production capacity are not claimed.


## Data-quality review remediation, second pass (2026-09-21)

- [x] Merge `origin/main` (#471, #472) and reconcile `discoverAuditJobs`, which gained a catalogue-interval argument here and a pacing callback there.
- [x] Report measured sweep age per mode/interval on `/status`; stop presenting the recheck interval as a cadence.
- [x] Add the `market_series_revisions(updated_at)` index the partial pass needs.

### Review

- The merge was the interesting part: #472 added a fourth positional argument to `discoverAuditJobs` while this branch added a third, and git resolved the text cleanly. Both parameters survive in the right order and the call site passes both, but #472's pacing fixtures still called the old signature and had to be moved onto the new one — a clean auto-merge said nothing about that.
- `/status` gains `coverage`: per mode and interval, the series count, how many were never reached, and `sweep_age_seconds` taken from the *least* recently checked series. It is null while any series in the group is unreached, because no sweep has finished. That is the honest figure the configured 15-minute recheck cannot be; at 13,012 symbols across eleven intervals the real tail sweep is a day or more.
- The partial scanner pass had no index behind its recency test, so it walked the whole primary-key range each tick to fill a page — measured at ~46ms and 17k buffers to find 500 rows. `market_series_revisions(updated_at)` closes that.
- One self-inflicted error worth recording: a scripted edit reused the same path variable for two files and wrote the README's contents into `db.ts`. The typecheck caught it immediately and `git checkout HEAD --` restored it; no bad state was committed.
- Verification: data-quality 48/48 with PostgreSQL enabled, scanner 256/256, both typecheck, eslint clean. The coverage query's two branches were checked against a real PostgreSQL before wiring it up.

## Session-derived gap candidates (2026-09-21)

- [x] Add `market_sessions`, a census of how many symbols hold a bar at each recent venue/interval time.
- [x] Suspect a series absent from a time its venue shares, bounded to the coverage that series actually has.
- [x] Promote suspects into the existing live-chart priority lane; never record a gap from local evidence.
- [x] PostgreSQL tests for the census, both false-positive guards, promotion scoping and repeatability.

### Review

- This is the "how I would build it" item from the architecture review, with the derived option chosen over a seeded holiday calendar. The lake already knows which times its venue traded; inferring sessions from it needs no external feed to maintain and degrades toward "ask the provider" rather than toward a false gap.
- The design point that makes it safe: it is a candidate filter, not a verdict. `prioritizeGapCandidates` only writes `priority_until`, the same lane `prioritizeActiveSeries` uses. The audit and the provider still decide, so the existing rule that absence is not evidence is untouched, and a series the census says nothing about keeps its ordinary turn rather than being deferred.
- Two guards carry the false-positive load, and both are tested against a case that would fail without them: a time needs three symbols and half the window's peak before it counts as a session (otherwise one symbol's stray print makes the whole venue look gappy — the test gives AAPL coverage spanning such a print), and a series is only measured against its `market_ingestion_state` range (otherwise every late listing looks like a hole). Weakening either threshold fails the suite.
- `recentTimes` is the cost knob and is documented as such: the candidate pass probes once per series per expected time, so widening the window multiplies probes across all eleven intervals at once. Default 32 — about six weeks on `1d`, half an hour on `1m`.
- The session suite needs its own database. It creates the real candle tables and applies a migration that commits, so sharing `DATA_QUALITY_SCANNER_TEST_DATABASE_URL` raced the scanner-audit file when the runner ran both in parallel — 50/50 only after splitting it out.
- Verification: data-quality 50/50 with PostgreSQL enabled, typecheck and eslint clean. Query semantics were prototyped against a real PostgreSQL 15 before any TypeScript was written.

### Review addendum — adversarial pass on the session census (2026-09-21)

Four lenses attacked the first cut and found one fatal defect and three majors. All fixed:

- **Fatal, measured:** `market_candles` has no index leading with `(venue, interval)` — the primary key, 024's calendar-period index and 030's adjustment-epoch index all lead with `(venue, symbol)` or `(symbol)`. The census asks a question none of them answer, so it read the whole lake sequentially: ~19s per call at the 3.4 GB production heap recorded in `docs/reviews/2026-09-06-chart-infrastructure.md`, against a 5-minute cadence. Migration 038 now adds `(venue, interval, time desc)` concurrently, which measured 245ms → 85ms on a 154 MB fixture and turns both scans into index scans; the gain grows with table size because a sequential scan is O(table) and the index is O(window).
- **Major:** the census ran on all eleven intervals. Intraday is wrong in principle — an untraded minute has no bar at all, so every thin symbol looks gappy — and weekly/monthly stored timestamps are the provider's own rather than canonical period keys, so one calendar week can sit under different times for different symbols. Scoped to `1d`, which also removes most of the cost above.
- **Major:** `prioritizeGapCandidates` had no checked-since guard. A permanent absence the provider agrees with is cleared by the audit, which resets `attempts` — the only guard there was — so the next census tick re-promoted it, turning the 15-minute recheck floor into a 5-minute cadence forever. It now skips a series checked within `recheckMs`.
- **Major:** suspicion reached times the promoted lane cannot fetch. Tail spans `max(8 days, 4 intervals)` while the census window was ~6 weeks, so most suspectable daily times were structurally unreachable — a provider round trip that could not see what it was sent for. Bounded by `SUSPECT_WINDOW_MS`.
- Also: `peak` and `expected` were unbounded over a table nothing pruned, so one oversized generation could pin the peak permanently; the census now prunes to its window. Added a per-venue try/catch so one venue cannot cost the other its census.
- Two test weaknesses the same pass found, both now load-bearing under mutation: the `limit` assertion ran after the only candidate was repaired, so it could not fail; and the fixture's peak of 6 made `ceil(6*0.5)` exactly equal the 3-symbol floor, so either constant could be deleted with the suite green. The floor is now covered by a small-venue (`indices`) case where half the peak falls below it — which is the real reason the floor exists.
- Verification: data-quality 51/51 with PostgreSQL enabled, typecheck and eslint clean. All four guards mutation-tested. The migration was applied and replayed twice through `psql` on a 037 database, which is how the deploy runs it — the `pg` client cannot, because a multi-statement query is an implicit transaction and `create index concurrently` refuses to run in one.

## Deferring the provider for unsuspected series (2026-09-21)

- [x] Suspect a series whose coverage stopped while its venue kept trading, bounded so a long-dead symbol is inactive rather than permanently suspect.
- [x] Defer the next tail check for a series the census finds complete, under a hard verification floor.
- [x] Fence deferral: never before a first audit, never while failing or charted, never on a thin census, never moving a check earlier, history untouched.
- [x] Disclose the deferral window and the floor on `/status`.

### Review

- This is the half of the review's proposal I had deliberately left out, now requested. It is the only place local evidence changes what the auditor *does* rather than only what it does first, so the fences carry real weight.
- The prerequisite nobody would notice until it bit: a series whose ingestion stalls has no expected session left *inside* its own coverage, so the interior-gap test could never suspect it — and deferral would then have parked exactly the broken series. `selectSessionGapCandidates` now also suspects a series whose `newest_time` trails the venue's latest session while still reaching into the window. Bounded that way so a symbol that stopped months ago is inactive, not a permanent suspect crowding the 500-candidate limit ahead of real ones.
- `DATA_QUALITY_UNSUSPECTED_FLOOR_MS` is a ceiling on the deferral, not an eligibility test — `least(now() + defer, checked_at + floor)`. The distinction matters: a series audited 20 hours ago may only be pushed to 24 hours after that audit, not a further 6. Mutation-tested both ways.
- The honest cost, stated in the README and on `/status`: the census sees missing bars and nothing else, so a restated close or an unapplied split on an unsuspected series is now detected up to the floor later than before. That is the trade the deferral buys, and the floor is what keeps it a latency trade rather than a coverage loss. Default 24h; lower it to trade the budget back.
- Five of six guards are load-bearing under mutation. The sixth — an explicit `checked_at is not null` — was provably dead, because the floor comparison already rejects a null, so it was collapsed into one clause rather than left as decoration.
- Merged `origin/main` first: #473 had squash-merged the first cut of this branch, so every file conflicted add/add and main was carrying the version with the missing index, the intraday census and the re-promotion loop. Resolved to this branch throughout, since it is that work plus the fixes.
- Verification: data-quality 53/53 with PostgreSQL enabled, typecheck and eslint clean.

## Data-quality runbook (2026-09-21)

- [x] Write `docs/runbooks/data-quality.md`: symptom-driven diagnosis for reported gaps and scanner readiness messages.
- [x] Cross-link it from the service README and ARCHITECTURE so it is reachable from both.
- [x] Execute every SQL command in it against the real 006+037+038 schema.

### Review

- The repo had no runbook of any kind, and the service README is a reference — what the service is, its endpoints, its configuration — not a procedure. The gap was the thing that started this whole task: a user hits a data problem and there is nowhere that says what to do about it.
- Written symptom-first, because that is how it gets used. The entry table maps each message a user can actually quote — "evaluated on the N most-traded", "Auto trend lines are being calculated", "The scanner is rebuilding", "does not cover the X timeframe" — to what it means and which procedure to run. The strings were lifted from `scan.ts` and `refine.ts` rather than paraphrased, so searching for what the user pasted finds the row.
- Every issue `kind` the service can write is documented, extracted from the source rather than recalled.
- A "wrong moves" section records the traps this work actually hit: restating `market_series_revisions` to resynchronise it (swaps which half is stale instead of fixing either), raising the trend-line snapshot cap to silence a partial search, reading `DATA_QUALITY_RECHECK_MS` as a freshness figure, and setting `DATA_QUALITY_ALLOW_LARGE_BACKFILL=1` without checking disk.
- Verification: all 12 SQL commands executed against a throwaway PostgreSQL 15 carrying migrations 006, 037 and 038 — 0 failures. All relative links resolve. Column names, config defaults (`SCANNER_TRENDLINE_MAX_SETS` 4, snapshot cap 15,100), endpoint behaviour (`/live` is genuinely database-independent) and the compose paths were each checked against the code rather than written from memory.

## Deploy hang on the census index (2026-09-21)

- [x] Diagnose the cancelled `deploy-vm.sh` run: it stopped at 038's `create index concurrently` on `market_candles`.
- [x] Reproduce the silent-regression trap an interrupted concurrent build leaves behind.
- [x] Take the build out of the migration, drop invalid leftovers, and gate the census on a valid index.
- [x] Document the one-time out-of-band build in the runbook.

### Review

- The deploy output ends after 038's second statement, and the next statement is the concurrent index on `market_candles`. Job timeout is 45 minutes; a first-time concurrent build on a 3.4 GB table does two passes and waits on open transactions, so it ran past the remaining budget and GitHub cancelled the job.
- The cancellation is not the real damage. Reproduced on PostgreSQL 15: an interrupted `create index concurrently` leaves an **invalid** index, `create index concurrently if not exists` then matches that name and prints `already exists, skipping` followed by `CREATE INDEX`, and the planner ignores an invalid index. So the next deploy goes green while the census sequentially scans the whole lake every five minutes, permanently, with nothing saying so. That is the exact defect the earlier review caught, re-entering through a door that looks like success.
- Fix: 038 no longer builds the index. It drops an invalid leftover so the name is free, and raises a notice. `hasCensusIndex` checks `indisvalid and indisready`, and the worker skips the census with `session_census_index_missing` when it is absent — which is safe, because no census means no suspicion and no deferral, i.e. the ordinary rotation. Building it is an operator step with no job timeout, documented in the runbook with the interrupted-build recovery.
- Validity is the part that matters in the guard: a presence check would pass on the invalid index and put us straight back in the silent state. Mutation-tested — weakening the guard to presence-only, or removing the migration's cleanup, each fails the suite.
- The test helper that applies migrations split on every `;`, which broke on the new `do $$ ... $$` block. It is now dollar-quote aware, matching what psql does. Production was never affected; only the helper was naive.
- 038 now applies in 0.07s against a 3.6M-row table and clears the leftover. Verification: 55/55 with PostgreSQL enabled, typecheck and eslint clean.

## Scanner readiness failure after #471's pool split (2026-09-21)

- [x] Diagnose the deploy that failed readiness and whose rollback failed identically.
- [x] Prove the release is innocent: #471 is an ancestor of both images.
- [x] Fix `/coverage` so one request cannot need more connections than its own pool.
- [x] Pin the invariant with a single-connection regression test.

### Review

- Both `sha-2d10b96` and `sha-3d4c92f` failed the scanner gate the same way, which per the deploy-health-gate notes is the tell that the release contents are innocent. `git merge-base --is-ancestor 1229b90` confirms it: #471's pool split is in both.
- #471 sets `apiConnections = Math.min(2, total - 2)`, and `DB_POOL_MAX` defaults to 6, so the API pool is **2**. `/coverage` ran its four reads under `Promise.all`, so one request needed **four** connections at once. Two got them, two waited out `connectionTimeoutMillis` (10s) and threw `timeout exceeded when trying to connect` — the logged failure is `selectVolumeZoneSweepCoverage` at `Promise.all (index 2)`, exactly the third of the four.
- The probe compounds it. `probe_scanner_service` curls `/health` **and** `/coverage` with `--max-time 3`, 15 attempts a second apart, while the server keeps each abandoned request waiting on the pool for the full 10s. So the retries add waiters faster than they drain: the probe manufactures the saturation that makes the probe fail. Every observed timeout was 3002ms, matching `SHARED_HEALTH_TIMEOUT_SECONDS=3`.
- Fix is the endpoint, not the arithmetic: the four reads run sequentially, so `/coverage` needs one connection and stays correct at any pool size. Rebalancing the split was rejected — background carries four workers plus the lifetime advisory-lock client, so there is nothing spare at `DB_POOL_MAX=6`.
- The test runs `/coverage` against a pool that refuses a second concurrent lease. It fails on the old code with `pool exhausted: 2 concurrent connections requested, capacity is 1`, and passes on the new.
- Not changed, reported instead: `/symbols` still runs two reads under `Promise.all`, which exactly equals the API pool, so one request is fine and two concurrent ones have no headroom. Not the proven failure and its queries are short, so it is left alone rather than widened into this fix.
- Verification: scanner 257/257, data-quality 55/55, both typecheck. Lint on the changed file is clean; the 25 pre-existing problems elsewhere are identical on `origin/main`.

## Candle history loading — performance review (2026-09-21)

- [x] Reproduce the reported slowness from the screen recording (HON 1D zoom-out) and measure it.
- [x] Measure `/api/stocks` historical page latency, cold vs warm, isolated vs concurrent.
- [x] Audit the server cold-fill path, the client paging/clamp path, caching, and render cost.
- [x] Write the design review at `docs/reviews/candle-loading-performance.md`.

### Review

Analysis only — **no code changed**.

- The dominant cost is not in the chart. A historical page the lake already holds answers in
  0.18–0.31 s; the same page when the lake lacks the rows takes 11.5–12.8 s, or 502s at a
  hard ceiling. Measured ~70x.
- The 14.17 s ceiling is `LAKE_TIMEOUT_MS = 14_000` (`app/procharts/lib/market-data.ts:8`),
  unset in deploy config, with no competing upstream timeout in Caddy.
- Worst finding: when that deadline fires, `createDisconnectSignal`
  (`services/market-data/src/server.ts:117`) can abort the lake's in-flight fill before
  `upsertCandles` runs, so the work is discarded and the next request is equally cold. Two
  regimes observed: HON recovered (502, 502, then 200 in 0.17 s), while PNR, DOV, CAT, MMM
  and ETN 502'd repeatedly — for those, deep history was unreachable through the chart for
  as long as I observed it. Which gap shapes fall into which regime is not established.
- Architectural mismatch: the chart request path does synchronously, on the critical path,
  the work `services/data-quality` exists to do out of band — and never hands off.
  `prioritizeActiveSeries` (`services/data-quality/src/db.ts:155`) filters `job.mode='tail'`,
  so a live chart waiting on 2022 never promotes the history lane.
- Client side is a ratchet, not a flat page constant: every zoom path clamps
  `candlesPerView` to `N + max(120, N/4)`, so max zoom-out from the 300-bar load is ~1.8x.
  Page size and clamp are one problem; fixing either alone is worth ~3x, both ~14x.
- Corrected two of my own initial claims under adversarial verification: the 120-bar page
  constant is not independently "dominant", and indicator recompute on prepend is ~0.5% of
  a cold page, not a cause.
- ~24.5 s of the 34.5 s recording is the chart frozen against the zoom-out wall. Blank-region
  widths (383/306/257 px) match the clamp formula's predictions for N = 300/420/~540 to
  within ~7%, which is what ties the stalls to the ratchet rather than to paint cost.
- Method: 5-10 fps frame analysis of the recording (blank-left width per frame), direct
  latency probes, and a 35-agent source audit where every finding was checked by an
  independent agent prompted to refute it. 16 of 31 findings survived; 15 were refuted.
- Probes were issued against production and were themselves load-generating — six
  concurrent cold fills pushed a warm page from 0.18 s to 4.1 s. Ratios and failure modes
  are the durable findings; absolute milliseconds are indicative.

## Candle history retry storm and premature exhaustion (C2/C3) — fix (2026-09-21)

- [x] Extract the history-backfill retry policy out of `chart-workspace.tsx` into a testable module.
- [x] Floor the retry after a failed or empty page, growing per consecutive failure.
- [x] Stop calling a single empty page proof of end-of-data.
- [x] Do not resurrect a backfill key that was reset while its page was in flight.
- [x] Unit tests + mutation pass; Playwright proof that each assertion fails without the fix.

### Review

Two of the 14 findings from `docs/reviews/candle-loading-performance.md`. Server findings
(S1-S6) and the page-size/clamp pair (R3+R5) are untouched and still open.

- **C2.** The `catch` set `{loading:false, exhausted:false}` with no delay, and the paging
  effect re-arms on every `chartPanes` change — which the quote poll and the cursor both
  produce continuously. Measured against the unfixed build: retries at **943ms** intervals,
  not growing. Against `/api/stocks` each of those is a request that can hold for the full
  14s client timeout before failing.
- **C3.** `exhausted` was set on `olderCandles.length === 0` and is never cleared for the
  session. A historical page is answered from the lake alone, so a window that has not been
  backfilled yet returns zero rows — indistinguishable from a real feed edge. Measured
  against the unfixed build: **one** empty page ended history for the session. Two empty
  *answers* are now required.
- **Caught in review of my own fix:** the first cut counted errors and empty pages on one
  counter, so a 502 followed by one empty page still exhausted the series — which is exactly
  the sequence prod produces today with S3 unfixed, and it contradicted the module's own
  docstring. Split into `failures` (drives the floor, both shapes) and `emptyPages` (drives
  exhaustion, empty answers only). An error neither increments nor resets the evidence, so
  it can never carry a series to a verdict, and the growing floor — not the verdict — is what
  stops a flaky series from retrying forever.
- The policy moved to `features/chart/lib/history-backfill.ts` as pure functions. It was
  unreachable by any test while it lived inside a 16k-line component, which is why both bugs
  survived. 14 unit tests; nine mutations fail the suite — six on the original guards (drop
  `exhausted` from the gate, drop the floor, reset failures on re-entry, exhaust on the first
  empty page, linear instead of exponential floor, remove the floor cap) and three on the
  counter split (exhaustion back on the shared counter, errors incrementing the empty count,
  errors resetting it).
- One soundness gap found while reviewing the diff and closed: a symbol switch deletes the
  backfill key to hand the series a clean slate, but a page still in flight wrote its state
  back afterwards, resurrecting the entry with a failure count from the abandoned run.
  Writes now go through `commitBackfillState`, which drops the write if the key is gone.
  Pre-existing, and worse before this change (one empty page was enough to resurrect an
  exhaustion verdict).
- **Not fixed: the blank region is still the only feedback during a stalled page (C4).** It
  needs a canvas-side treatment and the design system's `skeleton` is CSS/DOM, so it wants a
  `design/gallery` entry promoted to `design/DESIGN.md` first, per `docs/guidelines.md`
  precedence. Not attempted rather than invented outside the system.

### Verification

- `test:history-backfill` 14/14; `test:chart-history` 6/6, `test:bar-density` 18/18,
  `test:candle-loading` 94/94. Typecheck clean, eslint 0 errors.
- `tests/e2e/history-backfill-retry.spec.ts` (new, 3 tests) drives the real chart in
  Chromium with the opening load short of the pane's required depth, so paging runs without
  a gesture, and the cursor supplies the re-renders a quote poll would. **All three fail on
  the pre-fix component and pass on the fixed one** — gap 943ms vs the 1800ms floor, and
  1 request vs 2 in both exhaustion tests.
- Regression sweep: `bar-density`, `candle-startup`, `loading-states`, `candle-long-idle` —
  21 passed, 2 failed. Both failures reproduce identically on the pre-fix baseline
  (`bar-density` at 390px mobile; `candle-long-idle` "reload paints IndexedDB first"), so
  they are pre-existing and out of scope.
- Scope note: this was a targeted sweep of the chart-adjacent specs (26 e2e tests plus the
  unit suites), not the full Playwright suite.
- The worktree needed `app/procharts/node_modules` linked from the main checkout before
  typecheck resolved `react`; without it tsc reports hundreds of phantom errors.
- `.claude/skills/verify-procharting/features/chart.md` gains a `chart-history-paging`
  sub-feature and records the two pre-existing failures so the next run diffs by name.
## Scanner readiness gated on a data endpoint (2026-09-21)

- [x] Measure the live scanner instead of inferring: `/health` 200 in 4ms, `/coverage` times out at 25s.
- [x] Stop `probe_scanner_service` gating readiness on `/coverage`.
- [x] Pin it with an assertion on a probe that actually succeeds.

### Review

- The `sha-f30a944` deploy failed and its rollback failed too, which normally says the release is innocent. It is — but not for the reason the previous entry recorded. Migrations were `unchanged; already applied` this run, so nothing re-seeded the refresh queue, and it still failed.
- Measured on the VM: `/health` answers **200 in 0.0045s** while `/coverage?venue=stocks` never answers (25s abort). `probe_scanner_service` curled both, so readiness failed entirely on `/coverage` while the process was serving fine. Queue was 8,307 and draining, iowait 68%.
- `/coverage` runs four aggregates over the snapshot to answer "how much of the market is described". That is a data question, not a liveness one, and under a draining queue it takes tens of seconds. Worse, curl abandons at `SHARED_HEALTH_TIMEOUT_SECONDS=3` while the server keeps the request alive holding a pool connection, so fifteen retries a second apart starve each other until `/health` starts failing too — which is exactly what the `f30a944` logs show.
- Readiness now asks `/health` only. The data question already has a better gate: `gate_scanner_scan` runs a real `GET /api/scanner` pre-cutover and separates slow from broken. `/coverage` has no other caller in the repo — grep finds only this probe.
- The first version of the regression assertion was decoration: it sat after the `slow_shared_health` case, where the probe fails at `/health` and never reaches `/coverage`, so it passed either way. Moved to the succeeding `image_changed` deploy, where every probed URL reaches the log. Restoring `/coverage` to the probe now fails the suite with `Expected deploy log NOT to contain: 8090/coverage`.
- The `/coverage` fan-out fix from the previous entry stays: an endpoint must not need more concurrent connections than its pool can lend. It was real, just not what failed the deploy.
- Verification: `scripts/tests/deploy-vm.test.sh` passes, and fails when the probe is reverted.

## Migration replay re-seeds the whole scanner universe (2026-09-21)

- [x] Confirm the readiness fix worked and identify what the deploy now fails on.
- [x] Measure the box rather than infer: lake candle reads at 15.3s under I/O saturation.
- [x] Stop `021`'s bootstrap re-queueing series that already have a snapshot.

### Review

- The scanner gate now passes (`Scanner engine healthy`), so the `/health`-only probe fix did its job. The failure moved to `gate_stock_candles`, which 502s on a cold slot — and the rollback failed the same way, which again says the release is innocent.
- Measured on the VM: the live slot answers `/api/stocks` with **200 in 14.0s**, and the lake's own `/candles` read takes **15.3s** with `x-market-data-refresh: not-requested`. So it is not an upstream fetch; it is Postgres being I/O-bound — load 8.47, 47.7% iowait. A warm slot survives on its cached snapshot; a cold one has none, the lake cannot answer `fresh` inside the app's budget, and `/api/stocks` returns 502. Production was never down, only slow.
- The cause is the refresh queue draining. `021`'s seed says "everything already in the lake needs a **first** snapshot", but it queued every series unconditionally. The runner replays the whole phase whenever any migration's fingerprint changes, so editing an unrelated file re-seeded the universe — 7,135 rows on one run, 4,016 on another — and the snapshot worker then drained that against a 3.5 GB table for hours.
- The seed now honours its own wording with a `not exists` against `scanner_metrics`. Verified on a real PostgreSQL with 500 series of which 480 are snapshotted: the old statement queues **500** on replay, the new one queues **20**, a second replay queues **0**, and a fresh install with no snapshots still queues all **500**. That 20 matches what the scanner already reports at startup (`queued 196 series with no current snapshot row`), so the bootstrap and `enqueueStaleSeries` now agree instead of one undoing the other.
- No code change drains the queue that is already there. It was at 3,012 and falling 198/min when this was written, so roughly fifteen minutes; the next deploy after that should pass. This fix is about the next migration edit, not this one.

## Deploy gate fails on contention the deploy creates (2026-09-21)

- [x] Diagnose four consecutive `deploy-vm` failures, two of them on documentation-only commits.
- [x] Let the shared services quiet down before the app gate reads through them.
- [x] Keep the step advisory so it can only remove failures, never add one.
- [x] Cover it in `scripts/tests/deploy-vm.test.sh` and mutation-test the guards.

### Review

- Four runs in a row failed: `7523a524` and `2d10b967` are documentation-only and failed the
  same way, which is the deploy-health-gate tell that the release contents are innocent.
  Production was never affected — the blue/green gate refused to move traffic and kept
  serving `sha-3d4c92fd`, with `/api/ready` reporting every dependency ok throughout.
- The cause is ordering, and the timestamps in run 35592997945 show it. Scanner is recreated
  at 11:28:25 and spends 70s failing its own `/health` nine times while its boot work —
  `queued 217 series`, a fundamentals refresh, a symbol classification refresh — runs against
  `supabase-db`. Data-quality is recreated next and adds its own. The app slot starts at
  11:30:19 and is gated immediately, on the same database.
- Two symptoms, one cause. `/api/ready` gives each dependency `READINESS_TIMEOUT_MS` (3s) and
  probes market-data's `/health`, which is a real database round trip, so it reports
  `{"name":"market-data","status":"unreachable","detail":"timeout"}`. And
  `/api/stocks?confirm=true` reads through the lake, whose client deadline is
  `LAKE_TIMEOUT_MS` (14s) — the five candle probes landed 19-22s apart, which is that 14s
  plus the 5s retry delay.
- The script already carried the principle this needs: the `SHARED_HEALTH_TIMEOUT_SECONDS`
  comment records the 2026-09-15 rollback of `2b60af5e` and concludes "both sides must judge
  on the same budget". That check is correct but runs when each service is deployed, which is
  before the next one is recreated. `settle_shared_services` asks the same question again at
  the point it actually matters — after both engines are up, before the gate.
- Advisory by construction: it returns 0 on every path, so a service that will not settle is
  reported and then gated exactly as before. It cannot fail a deployment, only stop one
  failing for contention it caused. Mutating it to fail the deploy is one of the covered cases.
- Consecutive answers, not one, because a single reply can land between bursts. Spacing
  between successful probes is `HEALTH_RETRY_DELAY_SECONDS` (1s) rather than the failure
  backoff, so the step costs ~2s on a quiet VM; the suite is unchanged at 40s, against 79s
  when both delays were the 3s backoff.
- Not addressed here, and still open from `docs/reviews/candle-loading-performance.md`: the
  lake read answering 502 rather than a bounded partial when it times out (S1/S6) is what
  turns this contention into a hard gate failure rather than a slow one.
- Verification: `scripts/tests/deploy-vm.test.sh` passes; six new cases cover the settled,
  recovering, never-settling, flaky, busy-scanner and both-skipped paths. Three mutations —
  accepting one lucky answer, failing the deploy when unsettled, and not judging the scanner
  — each fail the suite.


## Stock prices and support scanner — 2026-09-21

- [x] Inspect META recording and reproduce initial price delay.
- [x] Trace chart initial history/quote refresh and data-quality interaction.
- [x] Fix chart buffering and scanner snapshot retry/write defects (agent checklists below).
- [x] Add focused regression coverage and verify browser actions with Playwright/CDP.
- [x] Update architecture and matching feature maps with findings.
- [x] Apply and verify tested, reloadable PostgreSQL WAL settings without changing .env.
- [ ] Commit, push, resolve conflicts, and follow merge/deployment checks.
- [ ] Confirm real scanner recovery after deployment; disk remains slow after WAL reload alone.
- [ ] Remove task-created browser artifacts and stop owned processes.

### Review

The recording and screenshots showed two separate symptoms: a current quote beside
stale candles, and an unavailable daily/weekly support-distance scanner. Production
META snapshots were still September 17 at $682.31 while current candles were near
$712.81. PostgreSQL writes waited on a saturated rotational disk with roughly
one-second writes/flushes. The data-quality initial audit and scanner calculations
were incomplete despite process health.

The chart now paints canonical streamed candles during full-history repair, keeps
them inside the viewport, rejects older opening responses, and withholds feed/alert
authority until confirmation. Scanner retries retain completed support snapshots;
unchanged rows avoid full tuple/JSON/index rewrites. Source/algorithm changes still
force a write and stale snapshots remain eligible for repair.

Verification: four weekly-price Playwright cases passed with Chromium Runtime and
Network evidence, including a new META regression that failed before the fix. Five
Auto Trend Line scanner browser cases passed. App typechecking passed; focused
stock route/stream and market-data gap/provider tests passed. Scanner PostgreSQL
regressions verify semantic writes, unchanged tuples, advancing watermarks, missing
geometry retries, completed no-line cases, and preserved leases.

The owned PostgreSQL WAL regression reduced a 3,000-row refresh from 5,526,840 to
4,585,280 WAL bytes, applied settings twice, and verified rows/settings after restart.
Production settings were applied using the existing cluster administrator and
verified in a fresh connection. Durability remains enabled and no restart was needed.
Immediate post-reload scans still timed out; this is not evidence of live recovery.

Agent evidence: `todo-chart-delay-review.md`, `todo-scanner-support-price.md`, and
`todo-live-price-diagnosis.md`. Browser fixtures do not prove provider accuracy.
Merge/deployment and final live verification remain pending.

# 2026-09-22 — Session volume profile chart type

Add TradingView's Session Volume Profile as a 21st `ChartStyle`, matching the
behaviour in the user's screen recording of BINANCE:BTCUSDT.

## Plan

- [x] `ChartStyle` += `session-volume-profile`; `CHART_STYLE_OPTIONS` row
- [x] `app/procharts/lib/sessionVolumeProfile.ts` — sessions, 24 rows, up/down split, POC, value area
- [x] Unit test pinned to the rows TradingView actually rendered
- [x] `use-session-volume-profile-sources.ts` — hourly source for panes coarser than 1h
- [x] `drawSessionVolumeProfile` in `painters/candles.ts`; switch case and paint env
- [x] `MenuOption.getUnavailableReason` + CSS so the row is inert above 1D
- [x] `.chart-type-glyph.session-volume-profile` (currentColor only)
- [x] Legend swaps its OHLC block for the hovered row's up/down/total
- [x] e2e spec driving the chart-type menu and reading canvas ink
- [x] ARCHITECTURE.md, candle-rendering-flow README, verify-procharting feature map
- [x] Full CI chain + typecheck

## Review

The recording is of a paid TradingView account, so the chart type's own defaults
were not readable from an anonymous session. Every rule below was instead measured
off the render itself, frame by frame, and then checked against live Binance data.

What the measurements settled:

- One profile per session, 24 equal-price rows across the session's high-low.
- Each source bar's volume spreads across the rows its high-low touches, in
  proportion to the overlap. The decisive evidence was a run of five consecutive
  rows of identical length — a flat plateau only an even spread produces. Against
  BTCUSDT 1h bars for 2026-09-21 this reproduced the rendered rows with a mean
  error of 0.61px and a maximum of 2.0px; putting the volume at each bar's close
  instead gave 15.93px.
- Up/down is TradingView's documented per-bar rule (`close >= open` sends the whole
  bar up), not aggressor volume. Using the feed's real taker-buy split scored
  15.93px against the same render, so the simpler documented rule is also the
  correct one — and it behaves identically on venues that cannot report aggressors.
- The value area stops *before* the running total would pass 70%, never after.
  The three sessions measured covered 66.8%, 67.3% and 69.2% — all just under.
- Saturated rows are exactly the value area; outside rows are the same two hues at
  45% alpha. Confirmed by sampling: rows 2..12 saturated, matching the computed
  value area for that session exactly.

A 1D bar cannot resolve 24 peaked rows on its own, and the recording clearly shows
it doing so. TradingView's lower-timeframe table explains it: every chart resolution
of 241 minutes and up reads 60-minute source bars. A new hook fetches that hourly
series independently of the pane's timeframe, modelled on the support-resistance
sources hook and sharing the same request pool. Panes at 1h and below use their own
bars. Coverage stops at 250 sessions, TradingView's ~6,000-row cap.

Above 1D the style is inert in the menu rather than silently wrong: a weekly bar
spans several sessions, which is the structural reason TradingView's own chart type
stops working there. `MenuOption` gained `getUnavailableReason` for this — unlike
`locked`, which stays clickable because a click opens the sign-in dialog, an
unavailable row has nothing a click could resolve. If a persisted layout restores
the style at 1w, the painter falls back to candles rather than leaving an empty
canvas, and the selection survives the round trip.

Deliberate divergences from the recording, all visible rather than silent:

- Colours are the recording's blue/gold, not the cyan/pink an anonymous TradingView
  session reports as the factory default. The recording is the reference the user
  gave, and their chart is evidently customised.
- Sessions are "All" only; the pre/post-market sub-session modes are not implemented.
- Panes at 1h and below profile their own bars where TradingView would drop to 1m
  or 5m. At 24+ bars per session the difference is not visible.
- At 1w/1M we paint candles; TradingView paints nothing at 3D. An empty canvas is
  worse than the series it replaced.

Verification: 13 unit assertions, including the row-by-row fixture above, now run in
CI. Four new Playwright cases cover painting profiles instead of candles, fetching
the hourly series, the 1w gate and round trip, and the legend readout — the first
spec in the suite to switch chart style at all, so the price-series painters had no
coverage before this. Ink is counted inside the plot only: the volume histogram and
the last-price badge share the canvas and paint in the bullish-candle green. The
same flow was driven through Selenium/Chrome as a second engine, where the legend
read 461.78 + 167.78 = 629.56. Side-by-side crops of the same session against the
recording match in row shape, value-area banding, colours, POC line and box; the
row gap was corrected to 12% of the row pitch to match the measured 5.5px bar in a
7.2px row. Full CI chain and typecheck pass.

Not verified: stock venues. The hourly path is venue-agnostic, but a cold lake can
answer a historical 1h page with zero rows, and that was not exercised.

### Addendum — review fixes

Three problems found on review, all fixed before the PR was finished:

1. **Session spans were built from visible bars only.** A session straddling the
   viewport edge took its anchor from the first *visible* bar, so the profile
   re-anchored and narrowed as you panned. Only visible at 4h/8h/12h, where a
   session spans several bars — every earlier check ran at 1D, where one bar is one
   session and nothing straddles. The painter now walks `renderCandles` outward from
   the two edge sessions to their true first and last bars; `xForIndex` returns an
   off-plot x and `drawChart` has already clipped. Confirmed by A/B at 4h: the
   straddling session's short rows now correctly fall off the left edge (edge ink
   1193 -> 856), because rows start at the session's real anchor.
2. **Intraday panes were slow.** `Intl.format` ran once per bar, costing 26ms of the
   40ms a 50,000-bar minute pane took to bucket — and the memo re-runs whenever
   `displayPanes` changes, i.e. every live tick. Every IANA offset is a whole
   multiple of 15 minutes, so local midnight always lands on a 15-minute boundary
   and a bucket of that size can never straddle two days. Caching one format per
   bucket took the pane to 16.9ms, with zero key mismatches over 500,000 timestamps
   spanning DST switches and a +05:45 zone.
3. **The legend fell back to OHLC whenever the pointer left the plot.** Any pointer
   position was read as a price, so over the price axis or an oscillator pane it
   named a price outside the session and the readout vanished. It now uses the
   pointer's price only when the hover index resolved, and otherwise the last
   price — the fallback measured from the recording.

Also verified after the fixes: dark theme (profiles legible on the dark canvas, SMA
overlay still drawn over them, so the style is correctly outside
`NON_STANDARD_CHART_STYLES`), and the settings dialog's chart-type control, which
now wraps 21 buttons cleanly.

### Addendum — TradingView factory colours

The first pass matched the recording's blue/gold. That chart was customised; asked for
stock TradingView colours, the palette moved to the factory values read from
TradingView's own chart model: `#26c6da` up, `#ec407a` down, 0.75 inside the value area
and 0.5 outside, the session box at 0.05, and the point of control in the theme's
foreground rather than red. The value-area step is deliberately milder than the
recording's — that is what the factory setting looks like.

Verified on real BTCUSDT data in both themes. The e2e colour constants were re-measured
off the canvas rather than computed: value-area rows land at `#59d3e3` and `#ee6f9b` over
the light canvas, rows outside at `#8de1eb` and `#f09ebb`, which the counting tolerance
keeps apart — so the assertions count value-area rows only.

# 2026-09-22 — menu-item -unavailable promoted to the design system

The Session Volume Profile work introduced an inert menu row (the chart-type row
above 1D) and shipped it straight to app code. The canvas painter was a legitimate
carve-out — DESIGN.md:1698 says so outright, because CSS custom properties cannot
reach a canvas — but the menu row was not: DESIGN.md already specifies
`menu-item -locked` as its own state, so a new sibling state belonged beside it.

## Plan

- [x] Draw `menu-item -unavailable` in `design/gallery/components/menus.html`
- [x] Style it in `design/gallery/preview.css` with no new tokens
- [x] Promote it into DESIGN.md § Menus, next to `-locked`
- [x] Align the app to the promoted spec
- [x] Verify in both themes and re-run the gates

## Review

The state is the mirror of `-locked`, and writing it down is what forced the
distinction to be stated: locked is a door the click opens, so it keeps its hover
surface and stays clickable. Unavailable has nothing behind it — the reason sits in
other chart state the user must change first — so it drops the hover surface, keeps
`cursor: default`, and carries no trailing glyph, because a lock would promise a
sign-in that would not help. Both keep the check column at `visibility: hidden` so
rows stay aligned, and neither uses `pointer-events: none`: the row has to stay
focusable or a keyboard user never meets the explanation.

Writing the spec also caught a real drift. The app had shipped the faded copy at 40%
while the design system's disabled ink level — used by `-locked` and named in the
Manage layouts entry — is 45%. That is exactly the kind of unjustified variant the
promotion step exists to catch, so the app moved to 45% rather than the spec bending
to the app.

No new tokens. The gallery specimen renders correctly in both themes; the
hardcoded-colour grep gate is clean on both changed stylesheets; design-token-parity,
the app typecheck and the four Session Volume Profile Playwright cases all pass.

Deliberately left alone: the other 20 chart-style menu rows and their 16px glyphs
still have no gallery entry. They predate this work and retro-fitting them is its own
cleanup, not this task's debt.

# 2026-09-22 — The forming 1W/1M bar stops tracking: a rejected write, not a slow auditor

Reported as "there is a gap between the price and it takes a long time to close, if at
all", with META still wrong on 1W after hours. The suggested cause was that the
data-quality service does not prioritise the charts users are actually looking at.

It does prioritise them, and that was not the problem. The write was being refused.

- [x] Reproduce from production rather than from the screenshots. META `1w` for the week
      of 2026-09-21 held `H 724.35 / C 724.33 / V 19.8M` while its own `1d` bars inside
      that same week held highs of 753.00 and 757.27 and volumes of 48.8M and 16.7M. A
      weekly high below the daily highs it contains is arithmetically impossible, so the
      bar was frozen, not merely late.
- [x] Rule out the obvious suspects. `market_fetch_windows` showed the live tail refresh
      claiming `(stocks, META, 1w, yahoo)` and returning 5 bars every ~10s, so the relay,
      the claim and the provider were all working. A parallel read of four independent
      angles eliminated canonicalisation, the read path, the tail window, the settlement
      guard, candle validation, the app-side snapshot cache and provider ranking.
- [x] Find the root cause: the 1w/1M forming-period guard in
      `services/market-data/src/db.ts` (commit 76d0250, "preserve richer forming
      periods"). It classified an incoming candle as regressive and dropped it from both
      the delete and the insert if any one of five exact float comparisons fired. One of
      them was `incoming.t = stored.time and incoming.o <> stored.open`.
- [x] Establish which clause fired, against Yahoo directly rather than by inference.
      Yahoo's live weekly response canonicalises to
      `O 680.2999877929688 / H 757.27 / L 679.5999755859375 / C 742.10 / V 67,012,346`.
      Only the open clause fires: Yahoo restated the forming week's open from
      `680.380004882812` to `680.2999877929688`, an 8-cent correction. Everything else was
      equal or richer. An earlier reading of this as a float32-versus-float64 artifact was
      wrong — both values are float32, the encoding cancels, and the low is identical.
- [x] Confirm the consequence is a latch, not a delay. The guard only applies inside the
      current calendar period, so the bar unfreezes when the period rolls: up to 7 days on
      1W and 31 on 1M. That is the "if at all".
- [x] Confirm why the auditor could not close it. `services/data-quality` writes through
      the same function, so its repair was rejected too; it reread unchanged, returned
      `unresolved`, and climbed to `attempts = 4`. `prioritizeActiveSeries` promotes only
      `attempts <= 3`, so the series was then barred from the live-chart lane it most
      needed and fell behind a FIFO the service's own README measures at ≥26.5 hours.
- [x] Fix the root cause: reject only the key move, and merge the fields instead. High and
      volume take the larger value, low the smaller — so the Monday-only partition 76d0250
      was written for still cannot narrow a richer bar, now per field rather than by
      discarding the candle. Open and close take the provider's latest word.
- [x] Reject the volume-gated close. Gating close on "the richer snapshot wins, measured by
      volume" looks right and is the same bug one level down: `canonicalizePeriodCandles`
      sums partitions across days, so a single double-counted response inflates the stored
      volume permanently and every honest refresh afterwards looks poorer. Verified by
      seeding a 2x volume and watching the close pin at a stale value. Nothing available at
      this layer orders two snapshots of a forming period, so close is not gated at all.
- [x] Prove it. Four new cases in the PostgreSQL-backed candle harness, keyed to the
      current calendar week at run time. Three fail against `HEAD` and pass with the change
      (restated open, poorer partition, and the inflated-volume latch); the key-move and
      settled-correction controls pass either way, so they are controls rather than
      tautologies. 15/15 there, 349/0 in market-data, 34/0 in data-quality, both services
      build, and both CI jobs are green on PR #489.
- [ ] Deploy and re-verify META 1W against production.
- [ ] Follow-up PR: the cross-timeframe containment detector and the `attempts <= 3`
      lockout (see the review below). Note the lockout is not purely cosmetic once this
      ships: META `1w` sits at `attempts = 4` in production, so after deploy the chart is
      correct on the first relay poll but the *auditor's* record for that series does not
      clear until it reaches the front of the ordinary FIFO, the period rolls, or someone
      runs the runbook's force-audit.

## Review

The user's diagnosis was inverted, and worth stating plainly because it is the
interesting part. Prioritisation was never the bottleneck. A 1W chart does register as
an active series — the relay claims a fetch window every 10 seconds — and
`prioritizeActiveSeries` did promote META. The auditor ran, correctly detected the
difference, attempted the repair, and the ingest guard refused the write. More
prioritisation would only have rediscovered that faster. Shipping a better detector
first would have produced more accurate incidents that still never closed.

The verification gap is the part worth keeping. Every test covering this guard was
mock-based and asserted the SQL *text*, so the predicate's behaviour had never once been
executed; `services/market-data/tests` imports no `pg` at all. The one PostgreSQL-backed
weekly test used a hardcoded past date, which means the forming branch — the only branch
where this guard does anything — was untested in every week but one. Both are addressed:
the SQL-text assertions now pin the new contract and the new cases derive the current
week from the clock.

The user's own suggestion is still worth building, and it is a real gap rather than a
nicety: nothing in the system can detect a stale 1W/1M bar without spending a provider
round trip, because the session census is deliberately restricted to daily bars. A
cross-timeframe containment check — a weekly bar must contain the daily bars inside it —
is free, arithmetically certain rather than heuristic, and would have caught this on the
first tick. It is held for a separate PR because it needs
`market_candles_venue_interval_time_idx`, which migration 038 deliberately does not build
on a 3.4 GB table, and bundling a lake-write fix with a worker task that may refuse to
start until someone hand-builds an index conflates two deploy risks. The `attempts <= 3`
lockout belongs with it, since it only matters once repairs can land.

Not this fix: the IBM 1D gap in the first screenshot. That pane was drawing Monday's
settled bar at the opening bell, which is the separate forming-daily-row behaviour, and
1D never reaches this guard at all.

Blast radius: 1W and 1M across all five lake venues. Crypto is unaffected. Any symbol
whose forming weekly or monthly open was restated by Yahoo — a routine correction — held
a frozen bar until the period rolled.

# Forming 1W/1M merge follow-ups from the PR #489 review (2026-09-23)

## Ask

Review PR #489, then fix what the review found.

## Findings that drove this change

- The upsert's change guard compared the stored row with the raw candle, not the merged
  values. A poorer forming snapshot rewrote identical values, reported `changed: 1` and bumped
  `market_series_revisions` (reproduced on a throwaway Postgres: revision 1 -> 2).
- The auditor's reread required exact equality. After a merge kept the larger high or volume,
  every repair read back as `unresolved` with `rejected = 0`, and attempts climbed toward the
  live-chart priority cutoff. Production after the #489 deploy: META 1M `unresolved`,
  attempts 3, stored close equal to the provider close; ~266 1M tail jobs unresolved only on
  the forming month. Cause: Yahoo's 1mo response omits the current week's earlier sessions
  until the weekend (META: provider 288.7M vs stored 309.3M; AAPL, NVDA the same shape).
- ARCHITECTURE.md still said an earlier period-open key needs a non-regressive envelope and
  that the richer row wins regardless of completion order. Both became false in #489.
- Not fixed here (separate PR): forex under BST, European and Asian indices, and thin US
  symbols still freeze the last 1W/1M bar. Yahoo keys periods at exchange-local midnight, the
  lake buckets by UTC, the live row is stored alone at its quote time, and the retained
  key-move rule refuses every later poll. USDTRY=X 1W was frozen at Monday 01:01Z's close
  after the #489 deploy; 17 of 20 audited forex 1w/1M jobs were `unresolved` with
  `rejected = 1`.

## Checklist

- [x] `db.ts`: compare the stored row against the merged high/low/volume in the change guard.
- [x] `candle-audit.ts`: compare a forming Yahoo 1w/1M bar one-sided (stored high/volume at
      least the provider's, low at most, open/close exact), in both the first read and the reread,
      so a merged bar is `healthy` in tail and history mode alike.
- [x] Postgres cases: a merge-back snapshot is not a write and does not bump the revision; the
      auditor accepts a stored bar holding the provider's extremes. Both fail without the fix.
- [x] Mock SQL assertion for the merged change guard.
- [x] ARCHITECTURE.md, runbook, data-quality README, repair-period comment, feature map.
- [ ] Off-UTC period anchors (separate PR, needs a production probe after deploy).

## Review

- Throwaway postgres:17: `candle-audit-postgres` 17/17. Without the fixes, the two new cases
  fail (db-only fix: 1 fails; audit-only fix: 2 fail, since the auditor case also asserts no write).
- market-data 349 pass / 0 fail / 1 skip; data-quality 55 pass / 0 fail / 7 skip with all three
  Postgres URLs; operations test in Chromium with `DATA_QUALITY_BROWSER_TEST=1` passes.
- `tsc --noEmit` clean for both services; prettier clean on every changed source file.
- The earlier-key path (an earlier key replaces a later-keyed row outright) is left as is and
  documented: it is the mechanism that recovers a live-quote-keyed row, which the off-UTC fix
  will rely on.
- Adversarial review (3 lenses, 2 skeptics each): 7 findings survived, all fixed — `before`
  used exact equality so history-mode audits labelled a merged bar `repaired` with `changed = 0`;
  the auditor test accepted `repaired`; ARCHITECTURE's open/close wording ignored refused
  writes; the runbook claimed the off-UTC freeze self-heals (the next period freezes again) and
  that a wider stored bar is always correct (not when volume was double-counted).

# Weekly/monthly periods for exchanges east of UTC (2026-09-23)

## Ask

Fix the remaining frozen 1W/1M bar found in the PR #489 review: forex under BST and European
and Asian indices showed two bars for the current period, the last one frozen.

## Cause

Yahoo keys a 1wk/1mo bar at the exchange's own midnight: Sunday 23:00 UTC for London under
BST, 22:00 for Frankfurt, 16:00 for Hong Kong, 15:00 for Tokyo. `canonicalizePeriodCandles`
grouped by the UTC day and UTC period, so the anchor went to the previous UTC week/month and
the live row was stored alone at its quote time. The retained key-move rule then refused every
later poll, and the next period repeated it. Production after the #489 deploy: USDTRY=X 1W last
bar keyed Monday 01:01Z and frozen; 17 of 20 audited forex 1w/1M jobs `unresolved`,
`rejected = 1`.

Rejected designs:
- A database-side offset (bucket by `time + gmtoffset`): index 024 is unique per UTC period,
  and at the spring DST switch London's Monday-00:00 and Sunday-23:00 anchors share a UTC week,
  so the second insert would violate it.
- Re-keying eastern periods to the UTC period open: stored history would carry mixed keys until
  rewritten, and any batch not reaching the present (history audits, chart scroll-back) would
  delete the next period's old anchor in the same UTC week.
- Exchange grouping without a final fold by UTC period (the first version of this change, caught
  in review): London's last GMT and first BST periods share a UTC period at the spring switch
  (week) and every March (month), so the batch violated index 024 and failed outright.

## Checklist

- [x] `exchangeDayStart` (intervals.ts): exchange-local calendar day as a UTC midnight.
- [x] `canonicalizePeriodCandles`: group days and periods by the exchange calendar
      (`meta.exchangeTimezoneName`, UTC when absent); the merged bar keeps the anchor's key; a
      final pass folds periods that share a UTC period (London's spring switch, March/April).
- [x] Forming merge (`db.ts`) and auditor (`isFormingPeriodKey`): outside the US-only stocks
      venue, a key whose next day is in the current period is forming, so eastern anchors get
      the per-field merge and their live changes are not reported as repairs.
- [x] The stale-row delete and the forming rule skip the stocks venue: a thin US symbol keyed at
      its last trade (AIIOW 20:00 UTC) on a month's last day would otherwise delete the next
      month's row and make the next month look forming.
- [x] `upsertCandles`: a Yahoo row keyed on the last UTC day of its period also deletes the
      series' rows in the following UTC period except on that period's last day (the stale live
      row; the last day holds the next exchange period's anchor).
- [x] Unit tests (London week/month, Tokyo week, New York and London-winter unchanged,
      restatements across UTC midnight, time zone fallback, fetch) and a Postgres case covering
      the stub cleanup and a batch that stops at an older week. Fails without the delete.
- [x] ARCHITECTURE.md, runbook, chart feature map.
- [ ] After deploy: USDTRY=X, EURUSD=X, ^GDAXI, ^HSI 1W/1M via `/api/stocks`: one row per
      period, last close equal to the quote; forex 1w/1M auditor jobs no longer `rejected`.

## Review

- Live Yahoo, old vs new canonicalization: META, GC=F, ^TNX identical. USDTRY=X, EURUSD=X,
  ^GDAXI, ^HSI 1W went from 6 rows (one a live-quote row) to 5, one per week, the last carrying
  the live close; 1M the same.
- Adversarial review (3 lenses, 2 skeptics each) of the first version: the spring-switch index
  024 violation (high, all lenses), the docs that called it unchanged, eastern forming bars not
  merged, and eastern live changes reported as repairs. All fixed; the three new Postgres cases
  fail on the first version (the London one with the same 23505).
- Second review of the fold (2 lenses, 2 skeptics each): the thin-stock month-end case (fixed,
  Postgres case fails without it); London's folded row treated as settled by the merge and the
  auditor (documented, needs index 024 to change); the eastern forming overlap of a few hours at
  rollover (documented).
- Not covered: a thin symbol whose Yahoo weekly response has no anchor row at all (AIIOW) is
  still stored at its quote time. London-zone March still absorbs April (1M), and the first BST
  week joins the last GMT week (1W), exactly as UTC grouping stored them; during those periods
  the folded row is replaced outright and its tail audits report `repaired`. Keying them apart
  needs index 024 to bucket by the exchange's calendar.
- `repair-period-candles` filters by `canonicalPeriodOpen(candle.time) === key.periodOpen`; its
  queue is drained, so the new grouping does not reach it.

# 2026-09-23 — Parallel channel, info line and regression trend match TradingView

Source: two screen recordings of tradingview.com (AVGO 1D). Ground truth was taken from the
frames (10–25 fps extractions, pixel measurements) and from TradingView's own shipped defaults
(`createProperties().state()` read from the site's JS; the regression formula verified on
TradingView's public charting-library demo to ~1e-13). The regression formula also reproduces
the recording exactly on AVGO daily closes: 30 Apr '25 → 23 Mar '26 gives 255.13 → 373.63,
R 0.738989956…

## Parallel channel
- [x] Width is a vertical offset in scale space; both rails end at the two anchor times
      (a parallelogram with vertical ends, not a perpendicular strip)
- [x] Third point is stored at the first point's time (TradingView `_correctLastPoint`)
- [x] Six handles: four corner circles, two rounded-square rail midpoints
- [x] Drag rules: a corner moves its side's pair and keeps the width; a rail midpoint moves
      only that rail so it passes through the pointer; the base midpoint moves the base only
- [x] `ns-resize` cursor over the rail midpoints
- [x] Dashed 1px midline on by default for new channels, full line colour
- [x] Default width stays TradingView's factory 2px (the recording's 1px is that user's
      remembered style, not the default)
- [x] Four price-axis labels when selected, one per corner
- [x] Placement preview: bare line after click 1, four corners and no midpoints after click 2
- [x] Retire the paint-only middle point on channels

## Info line
- [x] Three-row label: `Δ (Δ%), ticks` / `N bars (span), distance: P px` / `θº`, screen-space
      distance and angle, U+2212 in row 1, two rows at zero length
- [x] TradingView card: 12px text, 18px icons, 12px padding, 8px row gap, 4px radius, grey
      90% background, no border; anchored at the segment midpoint +12px, above when the line
      falls to the right
- [x] Live label during placement, handle only at the first point
- [x] Card colours promoted through the design system (gallery page, DESIGN.md, tokens,
      parity test)

## Regression trend
- [x] Two time anchors; least squares over closes of the inclusive bar range, bands at
      ±2 sample standard deviations of the residuals, Pearson's R = |r|
- [x] Anchors are stored as whole bars (time = the bar's open), never past the last bar;
      stored prices follow the fit
- [x] Blue 2px up/down lines, red dashed 1px base, blue upper fill and red lower fill at 30%
- [x] Pearson's R printed unrounded, centred under the start of the lower line, always shown
- [x] Handles on the base-line ends, small rings on the upper-line ends
- [x] Placement preview: grey guides at both bars and a grey segment, no channel
- [x] Price pane only; hit test, line probe and axis labels read the computed model
- [x] Old three-anchor drawings keep their first two anchors

## Verification and docs
- [x] Unit tests for the regression math, channel drag rules and info-line label
- [x] Browser check on AVGO 1D against the recording frames, both themes
- [x] ARCHITECTURE.md, verify-procharting drawings feature file, memory note

## Review

**What changed.** The parallel channel's width is now a vertical offset in price-scale space,
so its rails end at the anchor times, and it has TradingView's six handles and drag rules. The
info line (and a trend line with stats on) draws TradingView's three-row card. The regression
trend is a least-squares fit of the closes between two bars instead of a hand-placed channel.
New modules: `lib/parallel-channel.ts`, `lib/drawing-stats.ts`; the regression math is in
`lib/drawing-analytics.ts`.

**How it was established.** Five read-only agents built the spec:
- One agent per recording (10–25 fps frames, pixel measurements).
- A live TradingView probe. Anonymous drawing is gated, so the exact defaults were read from the
  site's own `createProperties().state()`, and the regression formula was checked on its
  charting-library demo.
- A code map of the old implementation.

The formula reproduces the recording on AVGO closes: 255.13 → 373.63 and R 0.738989956681922
(TradingView prints …6819221; only the last float digit differs, from summation order).

**Proof.**
- `test:drawing-tv-parity`: 18 unit tests on TradingView's own numbers.
- `tests/e2e/drawing-tv-parity.spec.ts`: 3 tests with real pointer input. They fail on the
  previous code and pass now.
- 34 drawing-related e2e tests pass: persistence, thickness, timeframe anchors, fib extension,
  undo/redo and the new spec.
- `test:design-token-parity`, `test:line-probe`, `test:drawing-storage` and `tsc` pass.
- Browser (Playwright, port 3300, AVGO 1D through a stub that proxies prod candles):
  - Placement stages match the recording.
  - Each channel drag rule holds to within pixel rounding.
  - The info card reads `−195.60 (−48.20%), −19,560 / 232 bars (337d)` at the recording's anchors.
  - Both themes render.

**Adversarial review** (4 lenses, a skeptic per lens) confirmed 16 distinct findings and
refuted 2. 15 were fixed and one was deferred (below). The fixed ones:
- A regression drag clamped and re-timed the end that was not dragged.
- A pending regression point was misread after backfill.
- Bar-centre times on the last intraday bar drifted onto new bars. Anchors are now stored as
  whole bars.
- An extended channel's other rail stopped where the base left the pane.
- A flat leftward angle read -180.
- Old info lines kept the `right` position.
- The card-width rounding.
- `º`.
- Mixed number locales.
- `center` was offered to tools that ignore it.
- Old regressions on indicator panes.
- Duplicate and Coordinates edits skipped the fit.
- Two clicks on one bar.
- Channel Coordinates edits.
- NaN on a log scale.

The browser re-check after the fixes: a regression whose start is older than the loaded history
keeps that start when its end is dragged.

**Left for follow-up** (global to every drawing tool, seen in the recordings, not changed here):
- Info-line and trend-line points are not snapped to bar centres, unlike TradingView, so the
  card's px distance and angle can disagree with its bar count on very short lines. This was the
  one deferred review finding.
- Handle radius 5.5/stroke 2 against our 4.5/1.6, the hover halo, thin rings on hovering an
  unselected drawing.
- Hiding the dragged handle and the floating toolbar during a drag.
- The selected-line width bump.
- Time-axis labels and axis bands for selected drawings.
- The toolbar button set per tool.
- A regression Inputs tab (deviation, source).
- The parallel channel fill uses a white tint, which reads paler than TradingView's 20% fill in
  the dark theme.
- The `SessionVolumeProfile` unused-import lint error predates this work.

# 2026-09-26 — Scanner: 8 per-share/market fields and 5 cash-flow filters

Picked from a re-verified shortlist of `tradingview-stock-screener-gap.md`. All 13 ride paths that
need no `SCANNER_ALGO_VERSION` bump and no migration.

Fetched on the 60s fundamentals POST (`FUNDAMENTAL_COLUMNS`, source version v2 → v3):
`earnings_yield`, `book_value_per_share_fq`, `revenue_per_share_ttm`,
`free_cash_flow_per_share_ttm`, `float_shares_percent_current`, `cash_f_operating_activities_ttm`,
`cash_f_investing_activities_ttm`, `cash_f_financing_activities_ttm`, `free_cash_flow_ttm`,
`neg_capital_expenditures_ttm`.

Derived at base-row assembly in `rows.ts` from lake values already stored: change from open
(`close − open`), volume change and volume change % (against `previous_values.volume`).

The gap doc's formulas were wrong for 4 of the 5 fundamentals. `price / priceToBook` and
`price / priceToSales` return the FY figures while TradingView uses FQ/TTM. `1 / peRatio` drops
every loss-maker. `price / priceToFreeCashFlow` loses negative-FCF stocks.

- [x] tradingview.ts: 10 columns + NUMERIC_FIELDS; fundamentals-worker.ts source version v3
- [x] rows.ts: FUNDAMENTAL_FIELDS + project `previous_values ->> 'volume'` + 3 derived fields
- [x] query.ts: ScannerRow, SCANNER_SORT_KEYS, SCANNER_FILTER_FIELDS, SCANNER_NUMERIC_FILTER_FIELDS
- [x] scanner-config.ts: labels (TradingView dialog names), catalog groups, input units, EY + volume change % presets
- [x] scannerTable.ts: not needed. The filters are filter-only; no table column or view was added
- [x] Unit tests: tradingview.test.mts mapping, rows.test.mts derivation, fundamentals storage fixture
- [x] e2e spec modeled on scanner-peg.spec.ts
- [x] Live verification against america/scan on the local scanner service + verify-procharting
- [x] Docs: gap doc rows + stale scorecard, stock-screener-filters.md, ARCHITECTURE.md, feature map
- [ ] Follow-up: Cash flow and Per share table views (TradingView's column sets)

## Review

**What changed.**
- `services/scanner/src/tradingview.ts`: 10 more columns on the 60s fundamentals POST (50 → 60).
  `fundamentals-worker.ts` source version is v3.
- `rows.ts` projects `previous_values ->> 'volume'` and derives change from open, volume change
  and volume change % at base-row assembly. No `scanner_metrics` key, no `SCANNER_ALGO_VERSION`
  bump, no migration.
- `packages/scanner-core/src/query.ts` registers the 13 ids in `ScannerRow`, `SCANNER_SORT_KEYS`,
  `SCANNER_FILTER_FIELDS` and `SCANNER_NUMERIC_FILTER_FIELDS`.
- `scanner-config.ts` adds TradingView's dialog names, two catalog groups (`Cash flow · Stocks`,
  `Per share · Stocks`), units and compact hints. Earnings yield has the six live-captured bands;
  Volume change % reuses the Change % bands, which TradingView's preset data shares.

**Choices.**
- Capex is `neg_capital_expenditures_ttm` (positive, as TradingView shows).
- The four 🟢 formulas in the gap doc were replaced by fetched columns. The formulas return
  fiscal-year per-share values, drop loss-makers, or lose negative free cash flow.
- Change from open and volume change are 1D only, which is TradingView's default resolution.
- No table views. That was the scope picked for this session.

**Proof.**
- `tsc --noEmit` is clean for `app/procharts` and `services/scanner`.
- Service tests: 356 pass, 9 skipped (the Postgres suites without a URL). App scanner unit
  suites and scanner-export pass.
- The fundamentals storage regression passes on a throwaway Postgres 17 at production row width
  (60 columns, 48 numeric values, ~1.6 KB); HOT updates stay above 0.9.
- Cost: on 11,484 local rows the average `scanner_fundamentals` tuple grows from ~1,150 to
  ~1,432 bytes (+25%). That writer rewrites every row each minute, so its WAL grows by about
  that much.
- e2e: `scanner-per-share-cash-flow.spec.ts` (6), `scanner-peg.spec.ts` and `scanner.spec.ts`,
  108 tests, all pass.
- Live, local scanner service after one v3 refresh:
  - 100 of 100 fundamental cells equal `america/scan` for 10 symbols.
  - 11 filter result sets over the 53-symbol local universe equal the sets computed from
    TradingView's values.
  - Change from open equals TradingView's `change_from_open_abs[1]` on all 10 symbols.
  - Volume change % matches `volume_change[1]` on 6 of 10. JPM, KO, TSLA and AMZN differ by
    0.003–0.05 points because Yahoo's volumes differ slightly from TradingView's.
- Browser pane, dev app against that service: `Add filter` → `Free cash flow` → `100B` → `Apply`
  sent `{"field":"freeCashFlow","operator":"gte","value":"100B"}` (200) and showed NVDA, AAPL,
  JPM and GS. That is the same set as TradingView's values. The Earnings yield panel showed
  `Trailing 12 months` and the six bands. The only console errors were a 401 on
  `scanner_presets` from the fabricated session and blocked analytics/logo requests.

**Adversarial review.** Four lenses with a skeptic per finding. 8 findings were confirmed, all in
docs or comments, and all fixed:
- A stale `query.ts` anchor.
- A false "banks return null cash lines" claim.
- Three stale shortlist counts.
- The `FUNDAMENTAL_SPECS` claim.
- The ARCHITECTURE wording on free float %.
- The unchecked checklist.

A rows.ts comment overstated that the absolute and percent change-from-open chips cover the same
rows. A single-bar snapshot has `open` but no `change_from_open`. The comment and the fixture now
match the real row shape, and the e2e missing-value check now uses a condition that would catch a
missing value read as 0.

**Local state touched.**
- `supabase.sh migrate` ran against the local Supabase, which lacked `scanner_volume_zone_settings` (036).
- 10 symbols were backfilled at 1d.
- The throwaway Postgres, dev server, scanner service, Playwright files, `.next` and the copied
  `.env.local` were removed.

# 2026-09-26 — Gap docs: make the remaining TradingView screener gap readable

`tradingview-stock-screener-gap.md` was patched row by row after #506, so it still read as the
2026-09-05 audit. It now opens with the current state.

- [x] *The gap today*: the 165 missing filters split by data path. 145 fetch, 16 snapshot math,
      3 undecided (ratings), 1 unconfirmed. Also the 🟡 narrower fields and the non-filter gaps.
- [x] *Ready to build next*: seven items with verified columns, costs and blockers. Taken from
      this session's research workflow; each claim carries its measurement.
- [x] *Parity defects in shipped fields*: EV is quarter-end, revenue / gross profit / net income
      are FY, young listings have no performance, all-time highs use lake history.
- [x] The old tiered shortlist is replaced by a shipped log.
- [x] `stock-screener-filters.md`: status summary per category, and the popular-screens section
      replaced with TradingView's 32 market-movers screens read from their pages.

## Review

Docs only. The counts were re-derived: the category rows sum to 165 missing, the path table sums
to 165, and the screen groups sum to 32. The market-movers list came from TradingView's own nav.
Five screens' sort columns were read from their pages: Pink sheet sorts by market cap, Most
expensive and Penny stocks by price, Best performing by 1Y performance, Most volatile by 1D
volatility. Pink sheet and Penny stocks stay "not checked" because their filters could not be
read.

# 2026-09-26 — Scanner: make the fundamentals HOT-update test deterministic

CI run 36232810911 (PR #508) failed `full refreshes reuse heap space and preserve symbol-specific
freshness` with `2250/2500 updates reused heap pages`. #508 does not touch the code under test.

- [x] Reproduce on `postgres:15-alpine` with the CI roles and databases.
- [x] Find what blocks HOT: per round, count rows whose ctid block changed, and log
      `pg_stat_activity` between rounds.
- [x] Fix the test, keeping the 0.9 threshold.
- [x] Prove the fixed test still fails for fillfactor 100 and for a secondary index.
- [x] Run the whole scanner suite repeatedly with every CI database set.
- [x] ARCHITECTURE.md: what frees the reserved space, and what blocks it.

## Review

**Root cause.** Each heap page holds 2 rows and room for one more generation. Round N is HOT only
if the dead generation from round N-1 has been removed. The test relied on its own reads to prune
it. A reader prunes only tuples older than its own snapshot's xmin, and that xmin is the oldest
transaction open anywhere on the server, in any database. `price-extremes-postgres` holds its
fixture transaction for its whole 3.5 s run (`begin` at line 33, `rollback` at line 251). In the
CI log it finished at 09:38:42.76, so it started about 09:38:39.3, inside the round loop that
ended at 09:38:39.56. An xid injected from another database before round 4 reproduces the exact
CI number, 2250/2500: one blocked round moves 250 rows, one per page. Injected before round 2, the
result is 1876/2500. A snapshot held in the same database gives the same numbers.

The brief suspected an autovacuum ANALYZE in the same database. That can block pruning too, but
the CI timeline points to the concurrent suite in another database. Waiting on `backend_xmin` in
this database would not have caught it: the blocker has an xid and no xmin, in another database.

**Fix.** `VACUUM (VERBOSE)` before each round. VACUUM's horizon counts only this database, and it
ignores itself. The VERBOSE report's `N are dead but not yet removable` is checked: while it is
non-zero (a snapshot in this database, e.g. an autovacuum worker passing through), wait 100 ms
and retry, up to 20 times, then fail with that count. The HOT assertion, its 0.9 threshold and
`n_tup_upd = 2500` are unchanged.

**Controls, fixed test, PG 15.**
- No injection: 2500/2500.
- Other-database xid before round 2 or round 4: 2500/2500 (1876 and 2250 before the fix).
- Same-database snapshot released after 450 ms: one reclaim waited 523 ms, then 2500/2500.
- Same-database snapshot never released: fails with
  `500 dead tuples stayed pinned by a snapshot in this database`.
- fillfactor 100: `8/2500`. An index on `market_cap`: `0/2500`. Both still fail.
- PG 16 and PG 17 with an other-database xid: 2500/2500, so the VERBOSE wording matches there.

**Suite, PG 15, all seven CI database URLs.** The whole suite reproduces the CI failure, but only
at some concurrencies. With the pre-fix test, `--test-concurrency` 2 and 3 passed 6/6, while 4 and
6 failed 6/6 (`2250/2500` or `2000/2500`). With the fix, concurrency 4 and 6 passed 10/10.
`npm test` (default concurrency, 13 here) and concurrency 2 passed 5/5 each. Every run: 372 pass,
1 skipped (the volume-zone URL, which CI does not set either).

A harness note: in zsh an unquoted `$files` holding a newline-separated file list is one
argument, so the first "whole suite" attempts ran the fundamentals file alone. Use an array.

# Two red tests on main: ratio-expression stale chip, scanner queue venue guard (2026-09-26)

## Ask

Two `app/procharts` tests fail on the default branch, independent of feature work:
`pane-stale.spec.ts` > "a ratio expression is never called stale", and
`test:multi-asset-venues` > "every write into scanner_refresh_queue is filtered to the venues its
CHECK allows". Find the root cause of each and fix the real defect.

- [x] Reproduce both on a clean worktree off `origin/main` (e56a218)
- [x] Ratio test: find what the chart really opens
- [x] Ratio test: open the expression through a saved-layout restore; tighten the title check
- [x] Queue test: decide between a bad migration and a stale parser
- [x] Queue test: verify migration 021 against a real Postgres holding forex/commodities/bonds rows
- [x] Mutation checks for both tests
- [x] Full `pane-stale.spec.ts` and `test:multi-asset-venues` green

## Review

**Ratio test.** It opened `/?symbol=AAPL%2FMSFT`. `asDeepLinkableSymbol` in `chart-workspace.tsx`
rejects symbol expressions by design (since 6b4a180, 2026-08-25), so the chart booted on the
default BTCUSDT. The test was added in #467 on 2026-09-20 and never opened the expression. On a
machine with network it passed vacuously: the legend title `BTC/USDT` satisfied
`toContainText('/')`, and a Binance pane opens no relay stream. With no network, the default
chart never loads and the test times out on `getByLabel(/ OHLC legend pane /)`, which is the
reported failure. Both were reproduced: a copy of the old spec with unstubbed `/api` and Binance
aborted fails with that error; the fixed spec passes under the same conditions.

Expressions stay out of `?symbol=`. The deep-link code documents that decision and no product
reason to change it came up. The test now opens the STRL chart, rewrites the active stored
layout's first pane to `STOCK:AAPL/STOCK:MSFT` (the form the symbol search persists), clears
`?symbol=`, and reloads. The reload also gives a fresh stream list, so the "never subscribed"
check reads only the expression page. The title assertion now requires `STOCK:AAPL/STOCK:MSFT`.
`openChart` lost its `symbol` parameter, which only this test used.

Mutation note: removing the `expression` venue guard in `isPaneTailStale` does not turn the e2e
red, because the pane fold never stamps a lapse on an expression (it has no transport). The
guard itself is covered by the unit test `candle-series.test.mts` > "replay and expression panes
are never called stale"; the e2e covers the wiring around it.

**Queue test.** Migration 021 is correct. #480 (1d30716, 2026-09-21) aliased the seed's source
table as `candles`, so its filter became `where candles.venue in ('stocks', 'indices')`. The
test's regex only accepted an unqualified `where venue in (`. The regex now takes an optional
`alias.` qualifier; the assertion and its message are otherwise unchanged. Mutations: an
unfiltered seed fails with the "no filter" message, and a seed filtered to `('stocks', 'forex')`
fails with `filter admits "forex"`.

Real-Postgres check (throwaway `postgres:15`, minimal `market_candles`/`scanner_metrics`): with
stocks, indices, forex, commodities and bonds candles in the lake, 021 applied twice without
error, the seed queued only `stocks:AAPL` and `indices:^GSPC`, and later forex/bonds/commodities
inserts, updates and deletes did not abort (only the new stocks row was queued).

Neither test runs in CI, which is why both sat on main for days: the `admin-security` job runs
a fixed list of 13 `app/procharts` node tests that does not include `test:multi-asset-venues`,
no job runs Playwright, and root `pnpm -r test` skips `app/procharts` (outside the workspace).

**Results.** `pane-stale.spec.ts` 8/8. `test:multi-asset-venues` 7/7. `tsc --noEmit` clean.

# CI: run the two formerly red app/procharts tests in admin-security (2026-09-26)

## Ask

Add `test:multi-asset-venues` and `tests/e2e/pane-stale.spec.ts` (fixed in #510) to the CI
`admin-security` job.

- [x] Add `npm run test:multi-asset-venues` to the job's node test list
- [x] Run `pane-stale.spec.ts` in the pinned Playwright image (runner has no sudo)
- [x] Run the job on migration-only changes too (new `migrations` area)
- [x] Rehearse the container step locally; run the resolver on #480's diff under bash 3.2
- [x] ARCHITECTURE.md CI section

## Review

**Node test.** `npm run test:multi-asset-venues` joins the list before the app typecheck.

**Trigger.** `admin-security` ran only on the `app` area. #480, the change that broke the queue
guard, touched only `infra/supabase/migrations/021_scanner_refresh_queue.sql` and `todo.md`, so
the job would not have run on it even with the test listed. A new `migrations` area
(`^infra/supabase/migrations/`) now also gates `admin-security`. It is separate from `app`
because `app` also gates `app-image`, a Docker build that does not contain the migrations, on a
runner whose disk has filled before. The `keys` and `patterns` arrays are positionally paired;
both got their entry appended at the end. The full resolver step, run under macOS bash 3.2 with
#480's diff, emits `app=false`, `migrations=true`, `market_data=true`, all other areas false.
This PR edits `.github/workflows/`, so its own CI runs every area and does not exercise the new
pattern.

**E2E spec.** The step reuses the `mobile` job's image line verbatim
(`mcr.microsoft.com/playwright:v1.60.0-noble@sha256:9bd26ad9...`). The manifest-list digest was
re-checked against the tag, and `app/procharts/package-lock.json` pins `@playwright/test`
1.60.0, the same version. Same flags as `mobile`: runner uid/gid, `--ipc=host`, `HOME=/tmp`,
`CI=true`. The `node_modules` from the job's `npm ci` is mounted as is. The config's webServer
readiness probe requests `/`, so `next dev`'s cold compile of the chart page happens inside the
120s webServer timeout, not inside a test.

**Rehearsal.** In a fresh worktree on this Mac (arm64 variant of the same manifest list),
`npm ci` inside the container then the spec: 8/8 passed in 32.4s including the dev server
start; Node 24.15.0 in the image. Files written to the mount are owned by the host user. This
proves the flags and mounts, not the amd64 runner's speed; the PR's CI run is the first
measurement on the runner.

# 2026-09-26 — VWAP: TradingView parity on the chart, and a configurable VWAP scanner filter

The user recorded TradingView's VWAP settings (`design/qa/2026-09-26-vwap/`) and asked for the
same configuration on our chart, plus a scanner filter that uses it. Our VWAP had one line, a
Source select and a UTC-day reset. TradingView's built-in (`STD;VWAP`, Pine v6, source saved as
`design/qa/2026-09-26-vwap/tv-vwap-builtin.pine`) has: Hide on 1D or above, Anchor Period
(Session, Week, Month, Quarter, Year, Decade, Century, Earnings, Dividends, Splits), Source
(8 price sources plus other indicators' outputs), Offset, Bands Calculation Mode (Standard
Deviation / Percentage), three bands with toggle + multiplier, Timeframe, Wait for timeframe
closes, and Style rows for VWAP, Upper/Lower Band #1-3 and Bands Fill #1-3.
TradingView's own study output for 13 settings combinations on NVDA 1D is the oracle:
`app/procharts/tests/fixtures/tradingview-vwap-nvda-1d.json`.

Decisions:
- Other indicators' outputs as Source: deferred. Our indicators compute independently per pane;
  Pine's source list is a language feature. The 8 price sources ship with TradingView's labels,
  including the missing (H + L + C + C)/4.
- Event anchors on the chart: dividends and splits from Yahoo's chart API
  (`range=max&interval=3mo&events=div,splits`; 56 NVDA dividends, 6 splits, dates match
  TradingView's reset bars). Yahoo returns no earnings. Earnings come from SEC EDGAR 8-K Item 2.02
  filing dates (NVDA: 2025-08-27, 2025-11-19, 2026-02-25, 2026-05-20, 2026-08-26, identical to
  TradingView's reset bars). With no events (non-stock venues) the VWAP accumulates from the first
  bar, as Pine does.
- Timeframe: "Chart" plus our chart timeframes. The pane's candles are aggregated into the
  calculation timeframe and mapped back without lookahead; options below the chart timeframe are
  disabled. Tick and second data do not exist here.
- Scanner: snapshot keys for (H+L+C)/3 across the calendar anchors (VWAP and its standard
  deviation, current and previous bar); band mode and multiplier are applied at evaluation time.
  `SCANNER_ALGO_VERSION` bump with the previous version kept compatible. Source is stated, not
  offered. Offset, Hide on 1D and Wait for timeframe closes have no meaning in a snapshot.
- The bare `VWAP` scanner column and `calculateVwapValues` stay bit-identical.
- VWAP is no longer a singleton; TradingView allows several.
- Generic Style-tab controls that are dialog-local today (precision, labels on price scale,
  visibility ranges) stay out of scope. VWAP's band toggles and colours persist in settings.

- [x] Extract the recording, capture TradingView ground truth (inputs, style, legend, math,
      MTF, offset, hide, screener), save QA frames and the oracle fixture.
- [x] Design: gallery specimens + DESIGN.md for the VWAP Inputs sections (section header, inline
      checkbox + number row with disabled state, info note), and the scanner VWAP settings.
- [x] scanner-core: `vwap.ts` (anchor resolver in exchange time, anchored VWAP + stdev in
      TradingView's accumulation order, timeframe aggregation + mapping), `hlcc4` source,
      settings fields. Oracle tests against the fixture.
- [x] Chart: definition + defaults, 7 fixed lines with hidden disabled bands, 3 fills, offset,
      hide on 1D+, legend "VWAP <anchor>", Timeframe/Wait, events context, singleton removed.
- [x] Chart dialog: VWAP Inputs sections in TradingView's order; Style rows for enabled bands with
      persisted colours.
- [x] `/api/stocks/events`: Yahoo dividends/splits + SEC earnings, cached, lenient parsing.
- [x] Scanner service: anchored VWAP keys in the snapshot, version bump, readiness marker.
- [x] Scanner query + UI: `vwapOptions` (anchor, bands mode, multiplier), `line` VWAP/upper/lower,
      presets, chip summary, seeding from the chart's VWAP, MCP allowlist and schema.
- [x] Tests: indicators oracle, scanner query, service keys, e2e for the dialog and the scanner.
- [x] Verify in the browser against the TradingView frames (Playwright + Selenium), both themes.
- [x] ARCHITECTURE.md, verify-procharting feature maps, review section below.

## Review

**What changed.**
- `packages/scanner-core/src/vwap.ts` (new) is the one VWAP engine for chart and scanner.
  - All ten anchors, with period boundaries in exchange time.
  - Pine's accumulation and band arithmetic in literal order.
  - Offset, including negative values.
  - Hide on 1D or above, judged on the calculation timeframe.
  - The calculation timeframe, built by aggregating the chart's own bars under a nesting rule, and
    mapped back without lookahead in both "Wait for timeframe closes" modes.
  - Weekly and monthly bar close dates for event anchors.
- `calculateVwapValues` and the bare scanner `VWAP` column are unchanged.
- **Chart:**
  - Seven plots at fixed indexes; a disabled band is hidden and has no fill.
  - Fills stop at gaps: Pine's `fillgaps` defaults to false.
  - Legend "VWAP <anchor>", and "VWAP · 1W" only when the values come from that timeframe. The
    default "VWAP Session" name, and so existing alert ids, are unchanged.
  - With no crosshair, the legend reads the latest computed value under an offset.
  - VWAP is no longer a singleton.
  - Style rows, colours and plot visibility persist in settings.
- **Settings dialog:** a VWAP-only Inputs block and Style layout, measured against TradingView's
  frames. Tall dialogs now move up instead of scrolling.
- **Events:** `GET /api/stocks/events` (`app/api/stocks/stock-events.ts`) returns dividends and
  splits from Yahoo, and earnings from SEC 8-K Item 2.02 filings. The client refetches hourly and
  retries partial or failed answers.
- **Scanner:**
  - New snapshot keys: `VWAP.sd`, `VWAP@<W|M|Q|Y|10Y|100Y|E>`, `VWAP.sd@…`, and the `VWAPOK`
    readiness marker.
  - Keys are written only when their period start is in reach.
  - `scanner-v12`, with v11 compatible.
  - Bands are derived at evaluation time.
  - Query fields `vwapOptions` and `line`; old bare chips are untouched.
  - The editor has presets, Manual setup with Plot, a VWAP settings disclosure, and seeding from
    the chart's VWAP.
  - The MCP allowlist and schema are updated.

**Corrections to the plan above.**
- Yahoo `range=max&interval=3mo` drops dividends (KO returned 137 of 259). The route uses daily
  bars with `period1`/`period2`.
- Earnings are dated by the 8-K's `reportDate` when its only items are 2.02 (+9.01), and by
  `filingDate` otherwise, not by `acceptanceDateTime`. Evening-before filers (PEP, DUK, DHR) made
  the acceptance date wrong. The rule was checked on 2,707 filings; NVDA's TradingView reset bars
  are unchanged.
- The scanner also serves Earnings, from `scanner_fundamentals.earnings_date`. Dividends and
  Splits are shown disabled there, with the reason.

**Evidence.**
- **Oracle:** TradingView's own study output for 13 settings combinations on NVDA 1D is matched
  with `===`, from the first boundary inside the window, on all 7 plots (`npm run test:vwap`,
  38 + 9). The plain `vwap ± stdev·mult` form mismatched 32-642 bars and `v*src*src` left 2.7e-6,
  so the literal Pine order is required.
- **Unit suites:** indicators 117,969 checks. test:snr 45, test:scanner 51, trendlines 19,
  volume-zones 6, scanner-export 17, chart-alerts 22, chart-layout-persistence 21,
  auto-trend-line-settings 7, stock-events 30, scanner-vwap 13, scanner-vwap-mcp 3, and
  design-token-parity. services/scanner: 395 tests, 386 pass, 9 skipped, build clean.
  data-quality: 62 pass, build clean. App `tsc`: 0 errors.
- **e2e against main e56a218**, measured in a detached worktree:
  - `chart-vwap-settings` 7/7 (14/14 with `--repeat-each 2`).
  - `scanner.spec` 103/103 (main: 101/101).
  - `snr-multi-timeframe` 16/16.
  - `signed-out-auth` fails the same 10 tests as main, by name.
  - `auto-trend-lines` fails "ON keeps one rising support" on main too.
  - `production-main-page-repairs` fails QA-03 on main too.
  - Plus custom-indicators, drawing-persistence, indicator-pane-sizes, mobile-chart-shell,
    undo-redo and stock-symbols, all green.
- **Live:**
  - The local scanner service (second instance on :8091) stored values equal to an independent
    Pine recomputation: 1,479 values, 0 mismatches. `POST /scan` result sets equal their
    predictions.
  - NVDA Year VWAP on 2026-09-25: 199.34725 against TradingView's 199.34765. The gap is feed
    volume.
  - `/api/stocks/events` for NVDA returned 94 earnings dates, 56 dividends and 6 splits.
- **Visual:** the dialog, the chart and the scanner editor were compared with TradingView's frames
  and the gallery, in Playwright and Selenium, dark and light, plus 390px for the scanner. The
  crops are `design/qa/2026-09-26-vwap/app-*.png` and `gallery-*.png`. All measured dialog
  geometry is within 0.6px of TradingView's.

**Known limits.**
- Other indicators' outputs are not offered as a Source.
- Tick and second timeframes, and timeframes below the chart's, are not available.
- The daily lake history is assumed complete for Decade and Century, as ATH/ATL already assume.
- Non-US indices use New York dates.
- A few filers' SEC earnings dates are wrong: non-quarterly 2.02 filings, wrong `reportDate`
  values, and 6-K issuers, which have no earnings list.
- The scanner Source is fixed to (H+L+C)/3.
- The first anchored period on a short intraday load is partial until older history loads.
- The shared dialog footer is 14px taller than TradingView's, and the dialog sits 34px lower at a
  1008px viewport.

**Local state touched.** The scanner agent rebuilt the local `scanner_metrics` to v12 and
backfilled NVDA 1d for 2026-09-25. A v11 scanner started from main will rewrite those rows.

# Scanner performance columns: TradingView's Perf.* definition (2026-09-27)

## Ask

`services/scanner/src/metrics.ts` computed `Perf.W/1M/3M/6M/Y` differently from TradingView's
columns of the same name. TradingView: last close against the **open** of the daily bar on or before
(last bar's exchange-local date − 7/30/90/180/365 days). Ours anchored on the **close** and used 91
and 182 days for 3M and 6M. Match TradingView, diff about 20 US stocks and ETFs, keep null for a
young listing, decide on a version bump, update tests and docs.

## Checklist

- [x] `performanceOver`: anchor on the open; windows in calendar days 7/30/90/180/365; compare
      exchange-local dates (`resolveExchangeDays`), not milliseconds
- [x] `computeSeriesMetrics` takes the exchange zone; the snapshot worker passes `VENUE_TIME_ZONES`
- [x] `SCANNER_ALGO_VERSION` → `scanner-v13`, v12 compatible, v13 in both accuracy lists
- [x] Tests: CRWV's six TradingView values from real lake bars, the 13:30Z/14:30Z DST stamp case,
      version pins in `candlestick-patterns` and `snapshot-keys`
- [x] Diff 24 symbols against `america/scan` (prod lake candles, then the local v13 service)
- [x] UI: `/scanner` Performance view on the local service
- [x] ARCHITECTURE.md, `verify-procharting/features/scanner.md`

## Review

**Change.** `performanceOver` now reads the anchor bar's open and finds it by exchange date:
`days = resolveExchangeDays(candles, timeZone)`, target = last day − N, anchor = last bar with
day ≤ target. `PERFORMANCE_WINDOWS` holds days, not milliseconds. YTD was already correct and is
unchanged. `computeSeriesMetrics(candles, allTime, timeZone)` gets the zone from the snapshot worker
(New York for both venues); without one it uses UTC, which gives the same dates for Yahoo's
13:30Z/14:30Z daily stamps.

**Version bump: yes.** The values move on the ordinary refresh path, and `enqueueStaleSeries`
only re-enqueues rows below the exact writer version, so halted or delisted symbols would keep the
old numbers forever and nothing would move before Monday's bars. The registry/sweep exception does
not apply: these keys are not registry-backed. v13 lists v12 as compatible, so the universe keeps
answering during the rebuild. v13 is in `SCANNER_ACCURATE_EXTREME_VERSIONS` and
`SCANNER_ACCURATE_CANDLESTICK_VERSIONS`, otherwise extremes and candlestick filters would go dark on
rebuilt rows. The performance family is not gated during the rebuild: old rows serve the previous
definition, which is a few points off, rather than blanks. Expect the usual post-deploy latency
brownout while the worker restamps the universe (v8 about 36 min, v9 about 54 min).

**Diff against TradingView** (`america/scan`, 2026-09-25 close; AAPL MSFT NVDA AMZN GOOGL META TSLA
AMD NFLX PLTR CRWV JPM XOM KO SOXX QQQ SPY IWM XLE TLT GLD DIA ARKK SMH; 144 values):
- Production lake candles through `/api/stocks`, run through the new code: max |ours − TV| 0.0152,
  143 of 144 within 0.005. The old formula on the same candles: max 10.29.
- The one residual is XLE Perf.Y. The lake stores the split-adjusted 2025-09-25 open as 45.17;
  TradingView's implied open is 45.165. The rule is the same; the price is rounded.
- CRWV: W 9.72, 1M 0.81, 3M −7.97, 6M 11.71, Y −32.66, YTD 18.48, all equal to TradingView
  (old: 7.66, −0.48, −9.31, 17.08, −30.85).
- Local end to end: backfilled the 24 symbols into the local lake and ran this branch's scanner
  service. All 24 daily rows restamped to `scanner-v13` within 5 s. `POST /scan` performance fields
  against TradingView: 144 values, max 0.0128.
- Filters on the local service: `performance3m < -8` no longer returns CRWV (the old −9.31 would
  have), and `< -4.5` now returns SOXX (the old −2.93 would not have).
- UI: `/scanner` on a local Next dev server (fixture session) → Performance → CRWV shows
  `+9.72% +0.81% -7.97% +11.71% +18.48% -32.66%`; SOXX shows
  `+9.56% +11.83% -4.78% +75.22% +85.60% +116.45%`. `/api/scanner` calls all 200. Console errors
  were the fixture token's 401s on `rest/v1/scanner_presets` and chart-page requests made before
  navigating, none from the scanner.

**Tests.** `services/scanner`: 397 tests, 0 failures, 9 skipped (Postgres-only). Both new
performance tests fail on the old formula. `services/data-quality`: 75 tests, 0 failures, 13
skipped. `tsc --noEmit` for `services/scanner` is clean.

**Known limits.**
- A listing younger than a window still gets no key; TradingView falls back to since-inception
  (already recorded in `tradingview-stock-screener-gap.md`).
- 1h/1w/1M rows also carry `Perf.*` under the new rule, but base rows read only `1d`.

**Local state touched.** The local `scanner_metrics` rows are now `scanner-v13`, and the 24 symbols
were backfilled from 2022-01-01. A v12 scanner started from main cannot read v13 rows and will
rewrite them to v12.

# Market breadth charts from 2026-09-26 not loading in production — 2026-09-27

The user saw `INDEX:S5FI` show "Market data unavailable / Market breadth data is temporarily
unavailable." and asked which other charts created on 2026-09-26 fail the same way. Those are the
78 breadth symbols of PRs #511, #513 and #515 (13 universes x 6 periods); the other merges of that
day add no chart symbols. A sweep of `/api/breadth` with 8 requests in flight found 76 of 78
failing, but that sweep was itself load: one request at a time, S5, ND and DI already loaded,
while S4, S6, S1, R1, R2, R3 and MM did not.

Causes, from `/breadth/status`, the market-data logs and `pg_stat_activity` on the VM:
- No universe had a stored build 7 hours after the deploy, so every read fell to the live kernel
  (at most 2 in flight, 429 beyond). The live read had no `statement_timeout`, and an abandoned
  one kept its slot, a connection of the 4-connection pool and the disk: a Russell 2000 read sat
  in `DataFileRead` for over 4 minutes while every other universe answered 429.
- The worker builds a universe only after its first request registers the list. The S&P 500's
  first build then failed after 463 s on the 60 s per-read timeout, and the Russell 2000's after
  2,683 s with no live read running. One slow 25-member read discards the whole build.
- `SYML:SP;MID`, `SYML:SP;SP600` and `SYML:SP;OEX` return 0 rows from TradingView's scanner, so
  S4, S6 and S1 never had a list ("constituents are unavailable right now"). Yahoo was checked at
  the user's request and has no list either: quoteSummary `components` is empty for `^MID`,
  `^SP600` and `^OEX`, its screener's `indices` filter knows only `^SPX`, `^DJI`, `^NDX`, `^RUT`
  and `^IXIC`, and its components pages say "not available". The user chose iShares ETF holdings.

## Checklist

- [x] Lake: run the live breadth read in its own transaction under a 20 s `set local
      statement_timeout`, so an abandoned read ends before the app's 25 s wait does.
- [x] Lake: an unbuilt universe reads live only up to 200,000 daily rows (names x lookback);
      larger reads answer "being prepared" instead of holding a slot. `BREADTH_MAX_SYMBOLS` keeps
      validating requests without a universe.
- [x] Worker: full builds read 10 members per statement (was 25), in `config.ts` and the class
      default.
- [x] App: S4, S6 and S1 read the latest holdings file of IJH, IJR and OEF
      (`ishares.com/.../latest-holdings.csv`, then BlackRock's `get-fund-document`); the body is
      checked (fund name on line 1, header columns, 360 / 540 / 90 floor).
- [x] Tests: server, worker and route tests; market-data suite against Postgres 17; e2e spec.
- [x] Docs: chartsgap.md, ARCHITECTURE.md, services/market-data/README.md, feature map.
- [ ] Deploy, then verify all 78 symbols in production one request at a time and in the chart.

## Review

- Production before the fix, with no competing live reads: Dow averages built in 10-90 s,
  Nasdaq 100 in 119 s, S&P 500 in 640 s (second attempt), Russell 1000 in 1,493 s. After those,
  all 36 S5/ND/DI/DT/DU/DC symbols answered 200 with 300 bars in under 2 s on 1D and 1W.
- The real IJH, IJR and OEF files through the route give 400, 603 and 101 names, including
  `MOG-A` and `BRK-B`; no cash, futures, money-market or collateral code gets through. The VM's
  app container fetched the OEF file (200, 17 KB).
- Tests: market-data `npm test` against `postgres:17-alpine` 446 pass, 0 fail, 2 skipped;
  `npm run build` clean; app `tsc` clean; `test:market-breadth` 14/14; Playwright
  `market-breadth.spec.ts` 3/3. Prettier drift in server.ts and server.test.mts equals HEAD's.
- Not changed: the app still shows one message for 429, 502 and "being prepared" (the lake's
  reason is dropped by `fetchLakeBreadth`), and a browser disconnect still does not cancel a lake
  read; the 20 s timeout bounds it.

# Asset details: accept Yahoo dash-class symbols (2026-09-27)

## Ask

`app/api/asset-details/route.ts` validated `symbol` and `base` with `/^[A-Z0-9.]{1,30}$/`, which has
no `-`. The chart sends Yahoo's dash form for class shares (`STOCK:BRK-B` -> `symbol=BRK-B`), so
production answered `400 INVALID_INPUT` and the details panel showed "Stock key stats" as em dashes
for every dash-class stock. Widen the pattern, confirm which form Finnhub wants and whether the
profile/metric identity match still passes, decide on `CACHE_VERSION`, add a route test, verify in
the browser with the e2e fixture session.

## Checklist

- [x] Probe Finnhub `profile2` and `metric` with dash and dot forms for 13 class shares
- [x] `SYMBOL_PATTERN` -> `/^[A-Z0-9][A-Z0-9.-]{0,29}$/` (leading alphanumeric, like the scanner's
      `SYMBOL_TOKEN`; no `^`, no `_`)
- [x] Route tests: BF-B 200 with fields, BRK-B 200 with no fields, leading `-`/`.` still 400
- [x] Browser: `/?symbol=STOCK:BF-B` and `STOCK:BRK-B`, fixture session, real route, before/after
- [x] ARCHITECTURE.md asset-details paragraph, `verify-procharting/features/chart.md`

## Review

**Change.** One line in the route: `SYMBOL_PATTERN = /^[A-Z0-9][A-Z0-9.-]{0,29}$/`. The symbol is
passed to Finnhub and Yahoo unchanged.

**Finnhub form.** Finnhub answers `BRK-B` and `BRK.B` identically (same profile, same 126 metric
keys) and always echoes the dot form. `BRKB`, `BRK/B` and `BRK B` return `{}`. So no rewrite is
needed; `stockSymbolsMatch` already treats `BF.B` and `BF-B` as one class. What Finnhub returns per
class, measured today:
- Same class, fields kept: `BF-B` -> `BF.B`, `MOG-A` -> `MOG.A`, `CWEN-A` -> `CWEN.A`.
- Sibling class, fields dropped by the identity guard: `BRK-B` -> `BRK.A`, `BF-A` -> `BF.B`,
  `LEN-B` -> `LEN`, `HEI-A` -> `HEI`, `GEF-B` -> `GEF`, `UHAL-B` -> `UHAL`, `BIO-B` -> `BIO`,
  `CRD-A` -> `CRD.B`. `LGF-A` has no profile.

**BRK-B still shows em dashes, by design.** It now gets `200` with `fields: {}` instead of `400`.
Finnhub's only Berkshire listing is Class A (52-week high 806,102.8, 1.44 M shares), and the guard
exists so those numbers never render on the Class B chart. The price row's currency label renders
only from `details.currency` for stocks, so the 400 had blanked it too; BRK-B's response now carries
`USD`.

**Cache.** `CACHE_VERSION` stays `v4`. Dash keys were never written (they 400'd), and normalized
output for existing keys is unchanged. `BRK-B` and `BRK.B` are separate keys, both valid.

**Tests.** `npm run test:asset-details`: normalizer suite passes; route suite 13 of 13 (was 10). The
Finnhub stub now echoes the dot form or a sibling class for BF-B/BRK-B, as the real API does, and
the BF-B test asserts both Finnhub calls and the Yahoo chart path received `BF-B`. All three new
tests fail with the old pattern restored. `eslint` on the route is clean.

**Browser.** Temporary Playwright spec (deleted) with `signInAsTestUser`, `/api/asset-details` left
real with `FINNHUB_API_KEY` exported, `/api/stocks` proxied to production because there is no local
`MARKET_DATA_URL`. The chart requests `venue=stocks&symbol=BF-B&base=BF-B`.
- Old pattern: BF-B and BRK-B both `400`, all eight key stats `—`, price without currency.
- New pattern: BF-B `200`, Market capitalization `12.07 B USD`, P/E `16.74`, EPS `1.5513 USD`,
  dividend yield `1.46%`, beta `0.2`, 52-week `31.92`/`22.61 USD`, shares `458.86 M`, price
  `26.16 USD`. BRK-B `200`, `fields: {}`, key stats `—`.
- Console/network errors, the same in both phases and unrelated: `503 /api/indicators` (no local
  indicator service) and `401 /rest/v1/chart_layouts` (fixture token).

**Premises that did not hold.** `hasAssetDetails` does not exist in `lib/assetDetails.ts`; venue
gating is the route's `ALLOWED_VENUES` plus the client's derived-venue/indices check in
`chart-workspace.tsx`. ARCHITECTURE.md did not list this as an open defect; it claimed dot/dash
aliases were equivalent, which the pattern contradicted. That paragraph now describes the pattern,
the Finnhub behavior and the sibling-class result.

**Out of scope, found here.** Binance COIN-M symbols contain `_` (`BTCUSD_PERP`), which the pattern
still rejects: production returns `400` for `venue=binance-coinm&symbol=BTCUSD_PERP&base=BTC`.

# Asset details: accept Binance's CJK listings; futures tick in the quote coin (2026-09-27)

## Ask

`/api/asset-details` answered `400 INVALID_INPUT` for the 11 Binance instruments with CJK names
(spot `币安人生U`, `币安人生USD1`, `币安人生USDC`, `币安人生USDT`, `牛来USDC`, `牛来USDT`; USD-M `哈基米USDT`,
`币安人生USDT`, `我踏马来了USDT`, `牛来USDT`, `龙虾USDT`), so their details panel was always empty.
Decide whether the route should accept them after checking what CoinGecko and fapi do with them,
and fix it if so. Lower priority: Bybit inverse labelled the tick size with `settleCoin`
(BTCUSD showed "0.10 BTC" for a USD tick).

## Checklist

- [x] Confirm the 11 symbols against production `/api/binance/tickers` and `/api/binance/futures/tickers`
- [x] CoinGecko `coins/markets?symbols=` for `币安人生` and `牛来`, with `include_tokens=all`, vs Binance price
- [x] fapi `ticker/24hr`, `premiumIndex`, `openInterest`, `exchangeInfo` for the 5 perpetuals
- [x] Client path: `getSymbolVenue`, fallback `base` for a bare CJK symbol
- [x] Pattern: `\p{Lo}` under `u`, stacked on #527 (leading-character rule and 30 cap kept)
- [x] Route tests: spot, perpetual with a lower-case suffix and a decoy contract, rejections
- [x] Bybit inverse tick: `priceCurrency` from the quote coin, unit test with the formatter
- [x] Trial merge with the COIN-M commit (`ffd8f451`, other worktree): clean, 1 + 16 tests pass
- [x] Browser before/after through Symbol search, real route and providers
- [x] ARCHITECTURE.md asset-details paragraph, `verify-procharting/features/chart.md`

## Review

**Decision.** Accept them. Both providers already handle the symbols; only the pattern stopped
them.
- CoinGecko lists `币安人生` (id `bianrensheng`, "BinanceLife") and `牛来` (id `niu-lai`) under those
  symbols, one coin each even with `include_tokens=all`. Prices were 0.4932 vs Binance 0.4936 and
  0.10568 vs 0.10571. `.toLowerCase()` leaves them unchanged.
- fapi answers `?symbol=%E7%89%9B%E6%9D%A5USDT` from all three per-symbol endpoints and echoes the CJK
  symbol. `exchangeInfo` carries the same string, so `normalizeFuturesDetails` finds the contract.

**Pattern.** `/^[A-Z0-9\p{Lo}][A-Z0-9\p{Lo}.-]{0,29}$/u`, built on #527's `/^[A-Z0-9][A-Z0-9.-]{0,29}$/`.
- `Lo` rather than `L`: none of the 141,062 `Lo` code points has a case mapping, so `.toUpperCase()`
  still folds every accepted string (`牛来usdt` -> `牛来USDT`). `\p{L}` would admit 777 lowercase
  letters it cannot fold (`ĸ`) and 102 whose upper case changes length (`ß` -> `SS`).
- The `u` flag is required. Without it `\p{Lo}` is a literal, and the CJK tests fail.
- With `u`, the 30 cap counts code points.
- Across all six production crypto catalogs, only COIN-M's 20 `_` symbols still fail; `_` belongs
  to the COIN-M change.
- `CACHE_VERSION` stays `v4`: CJK keys were never written.

**Tick label.** `AssetDetails.priceCurrency` comes from the contract's quote coin (Bybit `quoteCoin`,
Binance `quoteAsset`). The `priceCurrency` format uses it before `currency`.
- Quote and settle coin differ only on inverse contracts: 26 Bybit inverse and 30 Binance COIN-M,
  versus 0 of 885 Bybit linear and 0 of 907 USD-M.
- `CACHE_VERSION` stays `v4`. Futures entries live 15 s, and an older entry renders as before until
  it expires. A bump would evict every 15-minute stock entry.
- The code sits beside `tickSize` and after `fields`, away from the lines the COIN-M commit rewrites.
  `git merge-tree` against `ffd8f451` is clean.

**Tests.** `npm run test:asset-details`: unit suite passes and the route suite is 16/16, up from 13.
Each check was also run against a broken version to confirm it fails:
- #527's pattern: the spot and perpetual tests fail.
- `\p{L}`: the rejection test fails.
- No `u` flag: the spot and perpetual tests fail.
- Formatter reading only `currency`: the unit test fails with `0.10 BTC`.

`tsc --noEmit` is clean.

**Browser.** A throwaway Playwright spec (deleted) used `signInAsTestUser`, no market mocks, and the
real route and providers. It picked each instrument through Symbol search.
- Before (#527's code): `牛来USDT` spot, `币安人生USDT` spot, `牛来USDT` and `龙虾USDT` perpetuals all
  got `400 INVALID_INPUT` and every key stat `—`. BTCUSD showed "Minimum tick 0.10 BTC".
- After: all `200`.
  - `牛来` spot: market cap `106.72 M USD`, ATH `0.162447 USD`, supply `1.00 B 牛来`.
  - `币安人生` spot: `494.02 M USD`.
  - `牛来USDT` perpetual: OI `33.96 M USDT`, funding `0.01%`, tick `0.00001 USDT`, price and 24h
    high/low filled.
  - BTCUSD: "Minimum tick 0.10 USD", with volume `1.40 K BTC` and OI `5.50 K BTC`.
- Other 4xx/5xx appeared in both runs and are unrelated: `/api/indicators` 503 (no local service),
  `chart_layouts` 401 (fixture token).

**Still broken for these symbols (not in this change).** The same browser runs show these routes
answering `400` for every CJK symbol, so the chart has no candles and spot 24h high/low stay `—`:
- `/api/binance` (`/^[A-Z0-9]{6,16}$/`)
- `/api/binance/futures` (`/^[A-Z0-9]{3,24}$/`)
- `/api/crypto/quotes` (`/^[A-Z0-9_]{3,30}$/`)
- `/api/binance/ticker24` (`/^[A-Z0-9]{5,20}$/`)

The chart's `?symbol=` deep link (`DEEP_LINKABLE_SYMBOL_PATTERN`) also drops them.

**Merge order.** The branch contains #527's commit and must merge after it. After #527
squash-merges, drop its commit with `git rebase --onto origin/main origin/claude/hungry-banach-b15cba`.

# Snapshot day range: Yahoo's 0/0 for Treasury yields shown as 0.000 (2026-09-27)

## Ask

`GET /api/stocks/snapshots?symbols=%5ETNX` returned `highPrice: 0, lowPrice: 0`, locally and on
production, and the details panel's Market data band printed "Day high 0.000" / "Day low 0.000".
Find where the route reads Yahoo's day range, decide whether Yahoo sends 0/absent or our code maps a
missing field to 0, and make a missing range non-finite so the panel prints its em dash. Check the
other yields and the indices. Unit test in `tests/stock-snapshots.test.mts`.

## Checklist

- [x] Raw Yahoo `v8/finance/chart` (same URL shape as `createChartUrl`) for ^TNX ^TYX ^FVX ^IRX
      ^GSPC ^DJI ^IXIC ^VIX ^RUT GC=F EURUSD=X AAPL
- [x] `snapshots/route.ts`: `getDayRange()` returns null/null for a 0 or absent side
- [x] `chart-workspace.tsx`: the two snapshot readers map null to `NaN`
- [x] Tests: the four captured yields, an absent range, a real range with a negative low
- [x] Wire check on a local dev server; details panel through Playwright with the fixture session
- [x] ARCHITECTURE.md, `verify-procharting/features/watchlists.md`
- [x] Commit, push, PR (merge is the user's)

## Review

**Root cause: Yahoo sends the zeros.** The route parsed `meta.regularMarketDayHigh/Low` with
`toFiniteNumber`, which accepts `0`, and fell back to `lastPrice` only when the field was absent.
Yahoo's chart meta for the four CBOE Treasury yields (INDEX, America/Chicago) carries
`regularMarketDayHigh: 0.0, regularMarketDayLow: 0.0, regularMarketVolume: 0` and
`fiftyTwoWeekLow: 0.0` while the price is live (^TNX 5.184). Their hourly bars do have a real
2026-09-25 range (5.162 to 5.230), so the meta zeros are a placeholder, not a quote. ^GSPC ^DJI
^IXIC ^VIX ^RUT GC=F EURUSD=X AAPL all send a real range.

**Change.** `getDayRange()` in `app/api/stocks/snapshots/route.ts` returns `highPrice: null,
lowPrice: null` when either side is `0` or absent, else the two values. The `?? lastPrice` fallback
is gone: it drew a zero-width range at the last price. Negative lows pass (CL=F 2020-04-20). A real
low of exactly 0.000 would now print `—`, which is a missing value, not a wrong one.
`Ticker24Entry.highPrice/lowPrice` are `number | null`, which is also what JSON and the Redis copy
carry. Both snapshot readers in `chart-workspace.tsx` map null to `Number.NaN`, so
`WatchlistQuote.high/low` stay numbers and `formatWbPrice` prints `WB_NO_VALUE`. The crypto quote
reader and `lib/scannerProviders.ts` / `lib/assetDetailsProviders.ts` read Binance/Bybit tickers, not
this route; the mobile app does not read the range. No cache-key bump: old entries live 15 s and
the client handles both shapes.

**Tests.** `test:stock-snapshots`: 33 tests, 0 failures (27 before + 6 new). Against the old route
the 5 range tests fail: the yields give `0`, the absent range gives `363.46` (the last price).
`tsc --noEmit` for app/procharts is clean. Prettier flags `route.ts` lines 134-137 only, which is
HEAD drift outside this change and left alone.

**Verification.**
- Local `next dev`, `/api/stocks/snapshots` for the 11 symbols above: the four yields return
  `highPrice: null, lowPrice: null` with last and change unchanged; ^GSPC 7752.07/7693.08, ^VIX
  15.94/14.68, GC=F 4351.6/4289.2, EURUSD=X 1.1401/1.14 unchanged.
- Temporary Playwright spec (deleted) on the e2e web server, `signInAsTestUser`, unmocked snapshot
  route to live Yahoo: `BOND:^TNX` `^TYX` `^FVX` `^IRX` details show `Day high —` / `Day low —`
  with prices 5.184 / 5.504 / 5.007 / 4.070; `INDEX:^GSPC` shows `Day high 7,752.07` /
  `Day low 7,693.08`, `INDEX:^VIX` `15.94` / `14.68`. 6 passed. Console errors were the absent lake
  (503 on candles), 502/400 from unconfigured services and one DNS failure, none from the panel.
- Production `/api/asset-details` rejects `venue=bonds`, so the panel's 52-week rows for yields
  print `—`; Yahoo's `fiftyTwoWeekLow: 0.0` does not reach the UI.

**Not fixed (out of scope).** The same panel still prints `Volume (^TNX) 0`: Yahoo sends
`regularMarketVolume: 0` for the yields and also for ^VIX, ^RUT and FX pairs, and the route maps an
absent volume to 0 as well. Changing that touches the watchlist Volume column and `quoteVolume`.

# 2026-09-27 — Details widget: no asset-details request or key-stats band for forex, commodities and bonds

The right bar's details effect sent `/api/asset-details` for every venue except derived ones and
`indices`, and repeated it every 60s. The route serves only stocks, crypto spot and crypto
futures, and its symbol pattern also rejects `=` and `^`, so EURUSD=X, GC=F and ^TNX got a 400 on
every poll while the panel was open. `getAssetTypeForVenue` types those venues `stock`, so the
panel drew `Stock key stats` with eight em dashes.

- [x] Reproduce: production answers 400 for `venue=forex|commodities|bonds`; locally the
      old code sent `asset-details?...venue=forex` → 400 and drew the `STOCK KEY STATS` band.
- [x] Check TradingView's details widget: FX:EURUSD has no stats section (price, status, News,
      Performance, Seasonals, Technicals). COMEX:GC1! has `Contract highlights` (volume, open
      interest, contract size, front month) and TVC:US10Y has `Key terms` (coupon, maturity).
      No provider here carries those fields, so the band is dropped rather than relabelled.
- [x] `lib/assetDetails.ts`: `ASSET_DETAILS_VENUES`, the one list of venues with a provider.
      The route imports it in place of its own `ALLOWED_VENUES`.
- [x] `chart-workspace.tsx`: the details effect skips every venue outside the set and clears
      the loading flag, so nothing shimmers. This replaces the `isDerivedVenue || indices` check.
- [x] `watchlist-page.tsx`: the key-stats band is drawn only for venues in the set. This
      replaces `!isSelectedIndex`, so it also drops the all-dash `Crypto key stats` band that
      ratio expressions showed (they never had a quote or a details fetch).
- [x] Unit: `tests/asset-details.test.mts` pins the set and that forex, commodities, bonds,
      indices, breadth and expression are outside it.
- [x] e2e: `stock-symbols.spec.ts` "forex, commodity and bond details send no provider request
      and draw no key-stats band".
- [x] ARCHITECTURE.md (Asset Detail Standards, watchlist test coverage), DESIGN.md § Symbol
      details widget, verify-procharting `features/watchlists.md`.

## Review

**Change.** One set, three users: the route's venue gate, the client fetch gate and the band
gate. The route still answers 400 for unserved venues; the client no longer asks.

**Tests.**
- `stock-symbols.spec.ts` baseline before the change: 17/17. After: 18/18. `deep-link-symbol`
  6/6 and `pane-stale` 8/8 (they also stub asset-details).
- The new test was run against the unfixed client: it fails on the band assertion
  (`Stock key stats` present). With only the fetch change reverted it fails on the request
  count (`["forex", "commodities", "bonds"]`), so each half is guarded on its own.
- The e2e stub answers every venue with 200, so the test counts requests instead of looking
  for a 400. The default BTCUSDT request is the positive control, and a later AAPL request is
  the ordering barrier.
- `test:asset-details` (1 + 10) and `test:multi-asset-venues` (7) pass. `tsc` clean. ESLint on
  the touched files: one error, `SessionVolumeProfile` unused at `chart-workspace.tsx:76`,
  already on main.

**Browser (Chrome DevTools, `next dev` on 3100, e2e Supabase env, fabricated session).**
- Old client, `/?symbol=FOREX:EURUSD=X`: `GET /api/asset-details?base=EURUSD%3DX&symbol=EURUSD%3DX&venue=forex [400]`,
  and the panel ends in `STOCK KEY STATS` with eight `—`.
- Fixed client: EURUSD=X for 72s with the page visible (the 5s snapshot poll kept firing), then
  GC=F and ^TNX. None of them sent an `/api/asset-details` request, so there were no 400s. The only
  requests were the default layout's BTCUSDT ones, aborted when the deep link switched the
  symbol. The panel reads identity, `Forex · Spot` / `Commodities · Futures` / `Bonds · Rates`,
  the quote, the session, then `MARKET DATA` (Day high, Day low, Volume) and nothing after it.

**Not changed, seen on the way.**
- ^TNX showed `Day high 0.000` / `Day low 0.000`: `/api/stocks/snapshots` returned
  `highPrice: 0, lowPrice: 0` for it (production too). That was a snapshot-route problem, split
  off and fixed in #524.
- Forex rows show `Volume (EURUSD=X) 0`. TradingView shows no volume for a currency pair.

# Snapshot volume: Yahoo's 0 for symbols that publish none shown as 0 (2026-09-27)

## Ask

The details panel printed "Volume (^TNX) 0". `loadSnapshot` set
`volume = meta.regularMarketVolume ?? 0` and `quoteVolume = lastPrice * volume`, and Yahoo sends
`regularMarketVolume: 0` for symbols that publish no volume. Decide whether volume follows the #524
day-range pattern (null on the wire, `NaN` on the client, `—` in the UI), keeping a genuine 0 for
an untraded equity session. Check the watchlist Volume column, the Advanced view sort and its CSV
export for NaN/null. Tests in `tests/stock-snapshots.test.mts`. Stacked on #524.

## Checklist

- [x] Raw Yahoo 1h chart (5-day window) for 25 symbols: `instrumentType`, `regularMarketVolume`,
      nonzero hourly bars
- [x] `snapshots/route.ts`: `getVolume()` returns null for an absent field, or for 0 with no
      nonzero hourly bar; `quoteVolume` null with it
- [x] `chart-workspace.tsx`: both snapshot readers map null volume/quoteVolume to `NaN`
- [x] `watchlist-dialogs.tsx`: Advanced view sort treats non-finite as lowest; CSV cell blank
- [x] Tests: ^TNX ^VIX EURUSD=X (0 + zero bars), DX-Y.NYB (absent), an untraded session (0 kept),
      ^GSPC (real volume + quoteVolume)
- [x] Temporary Playwright spec against live Yahoo: details panel, Vol column, Advanced sort, CSV
- [x] ARCHITECTURE.md, `verify-procharting/features/watchlists.md`
- [x] Commit, push, PR (merge is the user's)

## Review

**Which symbols Yahoo zero-fills (2026-09-27, 1h bars, 5-day window).**
`regularMarketVolume: 0` and 0 on every hourly bar: ^TNX ^TYX ^FVX ^IRX (INDEX), ^VIX ^VVIX ^RUT
^SOX ^FTSE ^GDAXI ^N225 ^HSI (INDEX), EURUSD=X USDJPY=X (CURRENCY). Field absent and zero bars:
DX-Y.NYB (INDEX), VFIAX (MUTUALFUND). Real volume with nonzero bars: ^GSPC ^DJI ^IXIC (INDEX),
AAPL (EQUITY), SPY (ETF), GC=F CL=F ES=F (FUTURE), BTC-USD (CRYPTOCURRENCY). `instrumentType`
cannot be the rule: INDEX is on both sides. The hourly bars separate every case.

**Rule.** `getVolume()` in `app/api/stocks/snapshots/route.ts`: absent → null; 0 with no hourly bar
> 0 in the lookback → null; otherwise the value. A 0 with volume on an earlier bar is an untraded
session and stays 0. An equity with no prints for the whole 5 days (long halt) now shows `—`, a
missing value rather than a wrong one. `quoteVolume` is null when volume is. `Ticker24Entry.volume`
and `quoteVolume` are `number | null`. No cache-key bump (15 s TTL, the client handles both shapes).
The mobile app and `services/data-quality` do not read volume.

**Client.** Both snapshot readers in `chart-workspace.tsx` map null to `Number.NaN`, like the day
range. `formatWbCompact` already prints `—` for NaN. `WbValue` keys the skeleton on the poll's
settled flag, not the value, so a NaN volume does not hold a skeleton.

**Advanced view sort was already broken for NaN.** The comparator used `pick(row) ?? -Infinity`,
which does not catch NaN, so it returned NaN and each NaN row tied with every row. The
streamed-price fallback in `resolveWatchlistQuote` already set `volume: NaN`, so this predates the
change. With the observed volumes interleaved (AAPL, ^TNX, ^GSPC, ^VIX, MSFT, ^DJI) the old
comparator returned the list unsorted in both directions. It now maps any non-finite value to
`-Infinity` and returns 0 for equal values. The CSV exported `NaN` for such a cell; it is now blank.
The main watchlist has no sort.

**Tests.** `test:stock-snapshots`: 39 tests, 0 failures (33 + 6 new). Against #524's route the 4
zero-fill tests fail (volume 0 / absent → 0); the untraded-session and ^GSPC tests pass on both,
as guards. `tsc --noEmit` clean. ESLint on the route and dialog is clean; the `.mts` test is outside
the tsconfig, as on main. Prettier drift in `route.ts` (line 148) and `watchlist-dialogs.tsx` is
HEAD drift outside the changed hunks.

**Verification.** Port 3100 was held by another session's e2e server
(`.claude/worktrees/optimistic-bell-294fdf`), so a temporary config reused `playwright.config.ts` on
port 3217 with `NEXT_DIST_DIR=.next-e2e-volume`; spec and config deleted afterwards.
`signInAsTestUser`, watchlist seeded with ^TNX ^VIX EURUSD=X ^RUT AAPL ^GSPC MSFT ^DJI NVDA, snapshot
route unmocked to live Yahoo. 1 passed:
- Wire: `volume: null, quoteVolume: null` for ^TNX ^VIX EURUSD=X ^RUT; AAPL 29649787, ^GSPC
  2644756000, MSFT 37985485, ^DJI 390601297, NVDA 87931936.
- Details panel: `Volume (^TNX) —` next to `Day high —` / `Day low —`; ^GSPC `Volume 2.64 B`.
- Vol column (turned on through Settings → Volume): `—` for the four, `29.65 M` `2.64 B`
  `37.99 M` `390.60 M` `87.93 M` for the rest.
- Advanced view by Volume: asc ^TNX ^VIX EURUSD=X ^RUT AAPL MSFT NVDA ^DJI ^GSPC; desc ^GSPC ^DJI
  NVDA MSFT AAPL ^TNX ^VIX EURUSD=X ^RUT.
- Downloaded CSV: empty Volume cell for the four, integers for the rest, no `NaN`.
- HTTP errors were the absent candle lake (502 `/api/stocks`), 503 `/api/indicators`, 401 from the
  fake Supabase, 400 `/api/asset-details?venue=bonds` and navigation aborts; none from the snapshot
  route or the panel.
Screenshots inspected and deleted; `.next-e2e-volume`, `test-results` removed; the `tsconfig.json`
rewrite by `next dev` reverted.
- `watchlist-previous-close.spec.ts` (real snapshot route, mocked Yahoo with `regularMarketVolume:
  1_000_000` and 100k bars), run on 3100 once it was free: 1 passed. The other e2e specs stub the
  snapshot JSON, so the route change does not reach them.

# Market breadth: production verification of #522 — 2026-09-27

Closes the open "Deploy, then verify" item of the 2026-09-27 breadth entry above.

- The #522 deploy (run 36333443798) sat `queued` from 16:29 to 19:47 UTC: the `procharts-ci`
  runner service on VM 104 had been OOM-killed at 15:38 and its unit has `Restart=no` and
  `OOMPolicy=stop`. `sudo systemctl start` brought it back; the run then succeeded and released
  `sha-e2ba203` for both the app and market-data. The restart policy is a separate task.
- After the deploy, S1FI, S4FI and S6FI were opened one at a time to register their lists:
  `/breadth/status` stored 101, 400 and 603 names. First builds at 10-member chunks: sp100 217 s,
  sp400 529 s, sp600 772 s, with no statement timeout. Before the builds S4FI's live read was
  cancelled at 20 s as designed and S6FI answered "being prepared".
- Sequential sweep of all 78 symbols on 1D, 1W and 1M: 234 of 234 answered 200 with candles, none
  over 3 s.
- `verify-breadth --universe=all` in the market-data container: exit 0, 0 mismatches in all 13
  universes (R1, R3 and MM had candle changes the worker had not applied yet, reported as pending).
- In the production chart, INDEX:S5FI, S1FI, S4FI and S6FI render with 300 1D candles and no
  error panel (S5FI and S1FI screenshotted; S4FI and S6FI read from the DOM because the Browser
  pane was hidden).

- [x] Deploy, then verify all 78 symbols in production one request at a time and in the chart.

# Crypto routes and the deep link: accept Binance's CJK listings (2026-09-27)

## Ask

After #529, `/api/asset-details` accepted Binance's 11 CJK-named instruments, but a browser run
still showed `400` for every CJK symbol from `/api/binance` (spot candles), `/api/binance/futures`,
`/api/crypto/quotes` (spot 24h high/low stayed `—`) and `/api/binance/ticker24`. The chart's
`DEEP_LINKABLE_SYMBOL_PATTERN` dropped `/?symbol=牛来USDT`. Check what each upstream and any storage
does with a CJK symbol, widen each pattern with `\p{Lo}` under `u` keeping each route's length
rules, add route tests, and verify 牛来USDT spot and `BINANCE_FUTURES:牛来USDT` in the browser.

## Checklist

- [x] Build on #529 (`chart-details-key-stats` existed only there); replayed onto main after #529 merged
- [x] Upstreams: spot and fapi `klines`, spot `ticker/24hr?symbols=`, fapi full `ticker/24hr`, spot and fapi sockets
- [x] Storage: `services/market-data`, Redis keys, route-local caches
- [x] Length bounds vs every TRADING listing in both exchangeInfo payloads
- [x] Widen 4 routes + `DEEP_LINKABLE_SYMBOL_PATTERN`
- [x] Route tests `tests/crypto-cjk-symbol-routes.test.mts`, `test:crypto-cjk-symbols`, aggregate `test`, CI job list
- [x] e2e: CJK case in `deep-link-symbol.spec.ts`
- [x] Browser: live spec, no market mocks, spot + futures + BTCUSDT futures control + Symbol search pick
- [x] ARCHITECTURE.md, `verify-procharting/features/chart.md`
- [x] Chip for the spot length floor and `lib/mcp/candles.ts`

## Review

**Upstreams (measured 2026-09-27).** All take the percent-encoded symbol and echo the CJK string:
- `api.binance.com/api/v3/klines?symbol=%E7%89%9B%E6%9D%A5USDT` and the fapi equivalent: `200` with bars.
- Spot `ticker/24hr?symbols=["牛来USDT","BTCUSDT"]` returns both entries. fapi's full book
  contains all 5 CJK perpetuals.
- The spot socket acks `牛来usdt@kline_1m` and streams events with `s: "牛来USDT"`. fapi's socket
  acks but sends nothing from this network, BTCUSDT included, so a futures pane's live bar here
  comes from the quote-poll fallback.

**Storage.** None. These routes call Binance directly; `services/market-data` has no Binance code.
The symbol reaches only route-local `Map` keys and the Redis keys `crypto:quotes:...` and
`binance:ticker24:...`, stored as UTF-8 by node-redis.

**Patterns.** `\p{Lo}` added to each character class, `u` flag added, bounds unchanged:
`/api/binance` `{6,16}`, `/api/binance/futures` `{3,24}`, `/api/crypto/quotes` `{3,30}` (keeps
`_` for COIN-M), `/api/binance/ticker24` `{5,20}`, deep link `{1,40}`. COIN-M's route was not
touched: COIN-M lists no CJK symbols.

**Gap left open (chip spawned).** Spot `币安人生U` is 5 code points, so `/api/binance` still answers
`400` for it. The same floor refuses 81 of 1,368 spot listings our catalog offers, ASCII included:
production `/api/binance?symbol=BTCU` is `400` while `/api/crypto/quotes` for it is `200`. It is a
length defect, and the task said to keep length rules, so it is left for a separate change. The
MCP candle tool (`lib/mcp/candles.ts`) still uses ASCII `{6,16}` for both Binance markets; same chip.

**Tests.**
- `npm run test:crypto-cjk-symbols`: 10/10 pass. With the four route edits reverse-applied, 7 of
  10 fail; the 3 that pass are the rejection cases.
- Coverage:
  - encoded upstream URL for spot and futures klines;
  - `牛来usdt` folds to `牛来USDT`;
  - length bounds (`币安人生U` and `BTCU` refused on spot; `我踏马来了USDT` accepted and 25 code points
    refused on futures);
  - `яUSDT`, `éthUSDT`, emoji, `-` and space refused;
  - spot quotes' JSON `symbols=` list, futures quotes filtered from the full book, ticker24.
- `deep-link-symbol.spec.ts`: 7/7, including the new CJK case. It asserts the futures request
  carries `symbol=牛来USDT` and the URL keeps `BINANCE_FUTURES:牛来USDT` after the account layout
  restores.
- `test:candle-loading` 94/94, `test:asset-details` 1 + 16, `test:multi-asset-venues` 7/7,
  `test:symbol-expressions` pass. `tsc --noEmit` clean.

**Browser.** Throwaway Playwright spec (deleted), `signInAsTestUser`, no market mocks, real routes
and Binance:
- `/?symbol=牛来USDT`: `/api/binance` `200`, 19 daily bars (the pair is 19 days old). Quotes `200`,
  24h high 0.11432 / low 0.10168. Key stats filled. URL keeps `牛来USDT`.
- `/?symbol=BINANCE_FUTURES:牛来USDT`: `/api/binance/futures` `200`, 29 bars. 24h high 0.11450 /
  low 0.10196. Contract highlights filled.
- The older-history page returns 0 bars for both, which is correct: nothing older exists. SMA 20
  has no value on spot with 19 bars.
- Control `BINANCE_FUTURES:BTCUSDT`: 300 bars, same panel layout.
- Symbol search `牛来` lists spot USDC, spot USDT and the perpetual. Picking the perpetual writes
  `?symbol=BINANCE_FUTURES%3A%E7%89%9B%E6%9D%A5USDT`; the old pattern removed the param.
- Before: production answered `400` from spot klines, futures klines and quotes for `牛来USDT`.

**Base.** Built on #529's branch; #527 and #529 squash-merged to main during the work, so the two
commits were replayed onto main (a66feaae, same tree as #529's head) and the PR targets main.

# CI: GitHub-hosted runners until the free minutes run out, then VM 104 (2026-09-28)

Ask: run the CI checks on GitHub's compute until the account's included minutes are used up, then
return to VM 104. Owner's answers: GitHub blocks jobs at the limit (no paid overage), the plan
includes 1,000 Actions minutes a month, and `Detect changed areas` / `CI required` stay on VM 104.

- [x] `ci.yml`: the nine heavy jobs read `vars.CI_RUNNER`; `github-hosted` means `ubuntu-latest`, anything else VM 104
- [x] `ci-runner.yml` on VM 104 (hourly, after CI runs, dispatch) + `scripts/ci-runner-budget.mjs`
- [x] `scripts/tests/ci-runner-budget.test.mjs` (14 tests), run from the `market-data` job
- [x] Proof run on GitHub-hosted runners (PR #542, run 36409597586)
- [x] Re-run reads the current `CI_RUNNER` (attempt 2 of `python-runner` on `procharts-ci`)
- [x] Read-only review workflow (4 reviewers + 4 skeptics); confirmed findings fixed
- [x] ARCHITECTURE.md §1.0 Runner placement + runner isolation, `infra/github-runner/README.md`, feature map
- [x] Owner: created `CI_RUNNER_BUDGET_TOKEN` (account Plan: read, repo Variables: read and write)

## Review

**Design.** The heavy jobs' `runs-on` reads the `CI_RUNNER` repository variable, and unset means
VM 104, so the change does nothing until the variable says `github-hosted`. The monitor runs on
VM 104 because it has to run exactly when hosted minutes are gone. It switches CI to VM 104 at
`quota - reserve` (1000 - 100) from the account-wide billing usage summary for the UTC month. It
also switches when it finds a hosted job GitHub refused to start (`failure`, no runner, no steps;
`cancelled` only with a billing annotation). A refusal pins VM 104 until the month changes, and the
monitor re-runs the newest same-repository run of that branch.

**Measured.** September 2026 had 544 CI runs. A full run on VM 104 is ~28 job-minutes run one at a
time. On `ubuntu-latest` the nine heavy jobs ran in parallel and cost about 22 billable minutes;
`market-data` 213 s, `app-image` 188 s and `admin-security` 196 s against ~280/270/275 s on VM 104.
The two small jobs would bill ~2 minutes a run on GitHub (~1,100 a month), which is why they stay
on VM 104. At that rate 1,000 minutes last a few days of each month.

**Review findings fixed.** A run refused just before 00:00 UTC on the last day was never re-run.
The invalid-mode/quota tests passed with the validation deleted, and the log-injection test was
vacuous; mutation checks now kill all seven targeted mutants. ARCHITECTURE claimed a broken token
never leaves CI on GitHub; it does, because only that token can write variables, so the job now
names `gh variable set CI_RUNNER --body self-hosted`. Rejected: pagination beyond 100 runs a day
(max seen 87), a push race between list and re-run (seconds, recoverable).

**Live API smoke test (GET-only fetch, no writes possible).** `runMonitor` against the real
repository: the runs list accepted the millisecond `created>=` filter and returned 88 runs including
36409597586. The per-attempt jobs endpoint returned 200, and no refusals were found. The check-run
annotations endpoint answers for a job id (108892102351), so job id = check-run id. Browser: the
isolated browser gets `404` for the private run page (network `404`, one console error for that
load), as the feature map predicts; the proof is the authenticated `gh` output above.

**Token.** Fine-grained, account **Plan: read** (under the token page's *Account* tab) plus this
repository's **Variables: read and write**. A first token created with defaults got `403
plan=read` on usage and `404` on the variables endpoint (repository not selected). The working
token's real usage rows were `Actions actions_linux minutes 22 0` and
`Actions actions_storage gigabyte-hours 16.58 0`. That is the shape `summarizeActionsMinutes`
reads, and fed to `chooseRunner` it decides `github-hosted` (22 of 1000, switch point 900).

**VM 104 again.** Run 36413629141 (dadc4792) ran on VM 104 while `CI_RUNNER` was `self-hosted`,
and `admin-security`'s Playwright step was killed with exit 137, the known guest OOM. With the token
saved, `CI_RUNNER` went to `github-hosted` and `gh run rerun --failed` put `admin-security` on a
GitHub runner, where it passed in 232 s and `CI required` went green (attempt 2).

**Open.** The refused-job shape is inferred, not observed; the monitor logs every unstarted hosted
job with its annotation so the first real month-end confirms it. `deploy-vm.yml`'s build stays on
VM 104. The monitor first runs after merge; until then nothing moves `CI_RUNNER` back.

# Asset details route: pin the 400 for venues without a provider (2026-09-28)

PR #525 was opened as a fix for the bonds/forex/commodities `/api/asset-details` 400s. #523 landed
the same fix on main first (`ASSET_DETAILS_VENUES` gating the route, the client fetch and the
key-stats band), so merging main took #523's code, tests and docs in every file both touched.

What #525 still adds:

- [x] `tests/asset-details-route.test.mts`: indices, forex, commodities and bonds get a 400 from
      `GET` with no upstream request. The symbols are pattern-valid, so the venue alone refuses.
- [x] `verify-procharting/features/README.md`: the Watchlists row lists the details widget and
      `stock-symbols.spec.ts`.

## Review

Checks after the merge: `test:asset-details` 1/1 and 17/17, `tsc --noEmit` clean, and
`playwright test tests/e2e/stock-symbols.spec.ts` 18/18.

# CI runner: keep the listener through a job OOM and restart it on failure (2026-09-27)

## Ask

The `procharts-ci` runner (Proxmox VM 104) was OOM-killed at 15:38 UTC and its unit stayed
`failed (Result: oom-kill)` for four hours (`Restart=no`, `OOMPolicy=stop`). Add a tracked
drop-in with `Restart=on-failure`, a `RestartSec`, and an `OOMPolicy` decision, installed by
`infra/github-runner/install-cleanup.sh`, with test coverage. Find what used the memory and
recommend more RAM or build limits. Update the runner README and the feature map. Install on
VM 104 only with approval.

## Checklist

- [x] Kernel OOM table and unit journal on VM 104; match the job with `gh run list`/jobs API
- [x] Proxmox host memory, VM balloon state, auto-balloon target
- [x] `infra/github-runner/30-restart.conf` + installer (install and back up)
- [x] `scripts/tests/github-runner-cleanup.test.sh` covers the drop-in, installer wiring, and
      `systemd-analyze verify` of both drop-ins
- [x] Behavior under real systemd 255 (container, PID 1)
- [x] Measure the e2e step's memory
- [x] README, ARCHITECTURE.md, `verify-procharting/features/github-actions.md` + index row
- [x] Commit, push, PR #533 (merge is the user's)
- [x] Install on VM 104 (approved), read-only verification, restart proof (approved), remove staging copy

## Review

**What happened.** Run 36329561876 (PR #525, `claude/optimistic-bell-294fdf`): `app-image`
ended 15:33:31, `admin-security` started 15:33:34. Its "Run the stale-chip end-to-end spec" step
pulled the Playwright image (15:35:50-15:36:54) and started the container at 15:36:55. At 15:38:26 a
global OOM fired. The guest has 3.76 GiB managed (the balloon holds 4.24 GiB of the 8 GiB), no swap.
Resident at the first kill: `next dev` 1.41 GiB, `dockerd` 0.94 GiB, Playwright runner/worker and
`next dev` parent 0.57 GiB, Chromium 0.24 GiB, runner 0.17 GiB. Kill order: the step's `docker`
CLI client (8.7 MB, `oom_score_adj=500`), then `bash` (adj 500), then `next-server` (1.48 GB).
The first two freed nothing but sat in the runner unit's cgroup, so `OOMPolicy=stop` stopped the
unit: `Failed with result 'oom-kill'`, and the job was lost. It is the only OOM in the journal
(from 2026-08-31). The step arrived on 2026-09-26 (#512) and had passed 15 times on this runner.
The PR #525 diff is small TypeScript and not the spec CI runs.

**Why OOMPolicy=continue.** The runner sets `oom_score_adj=500` on job processes so the kernel
kills them before the runner. Those processes live in the runner unit's cgroup, so under `stop`
any global OOM takes the listener down. `continue` fails just the step (exit 137) and lets
the job-completed cleanup run. `kill` sets `memory.oom.group` and kills the listener too.
`Restart=on-failure` + `RestartSec=30s` covers a dead `runsvc.sh`/node or a failed start.
`TimeoutStartSec=200s` was added because each (re)start runs the 20-ci-cleanup ExecStartPre,
bounded at 190s, while the unit's default start timeout is 90s. Without it, a slow cleanup
would fail the start and loop. Clean exits (deregistration, session conflict, 10 retryable
listener failures) and `systemctl stop` stay final.

**Tests.** `bash scripts/tests/github-runner-cleanup.test.sh` passes on macOS (systemd part prints
SKIP) and on Ubuntu 24.04 / systemd 255.4-1ubuntu8.17 as a non-root `gha` user. 16 distinct mutations
were all caught, among them:
- OOMPolicy stop/kill, Restart=no, RestartSec 5s, a later override
- an empty `ExecStartPre=`
- TimeoutStartSec 90s, missing, `5min`, or a later override
- an unknown key or section, parsed by `systemd-analyze`
- the cleanup ExecStartPre removed
- the install or backup line removed

**Behavior (systemd 255 as PID 1 in a container, fixture shaped like runsvc.sh, KillMode=process).**
Without the drop-in, OOM-killing an adj-500 process in the unit's cgroup gives
`Failed with result 'oom-kill'` and the unit stays failed. That is the incident. With it, the unit logs
"A process of this unit has been killed by the OOM killer" and stays active with the same main
PID. `systemctl kill -s SIGKILL` gives `auto-restart`, a restart 30s later, `NRestarts=1`, and the
ExecStartPre stand-in ran again. `systemctl stop` stays stopped.

**Capacity recommendation.** More headroom, not a limit. Locally, the same Playwright image on
4 CPUs holds 2.25 GiB anon for the whole spec (8 passed). The kernel's table had the same processes
at 2.24 GiB, so the step was at its normal size. A `--memory` cap would not have prevented the
OOM. What swung was `dockerd`: 0.94 GiB at the kill, about 0.41 GiB afterwards. The "8 GB max"
never arrives: Proxmox 9.1.1 `pvestatd` grows balloons only below the node's 80%
`ballooning-target`, and the host is at about 85% (26.6 of 31.2 GiB, 639 MB of host swap in use).
VM 102 (production) is fixed at 18 GB and uses 16.5 GB. VM 101 (thefiscalwire) is fixed at 6 GB
and reports 3.3 GB free.

Options, for the user to choose:
1. Raise VM 104's balloon floor to 6 GB and give VM 101 a floor (e.g. 3 GB) so the host can
   reclaim from it.
2. As a stop-gap without host RAM, a 2 GB swap file in VM 104 (29 GB of disk free).

**Browser check.** No app route changed. As `verify-procharting/features/github-actions.md` step 5
expects, the Actions run page opened signed-out in the in-app browser returns HTTP 404 (private
repository), so browser evidence cannot show runner behavior. The proof is the systemd run above,
the kernel/unit journals on VM 104, and the `gh` API.

**Install (2026-09-27 20:49 UTC, approved).** The live cleanup scripts, `20-ci-cleanup.conf`
and the cleanup service/timer were already byte-identical to the tracked files, so the only change
was the new drop-in. The files were staged in `~/procharts-ci-install-f28a817a` and checksummed.
A transient root unit waited for no `Runner.Worker` and then ran `install-cleanup.sh`, so the SSH
session could not interrupt it. It ran at 20:49:12 and backed up to
`/var/backups/procharts-ci-cleanup/20260927T204912Z`. It printed `OOMPolicy=continue`,
`Restart=on-failure`, `RestartUSec=30s` and `TimeoutStartUSec=3min 20s`.

**Second OOM.** The idle gap it caught was not a normal one. At 20:48:45 the kernel OOM-killed
the stale-chip step's `docker` client (`oom_score_adj=500`) in job 108696665048 (run 36335345244,
PR #527, already merged). The old `OOMPolicy=stop` then shut the runner down (`oom-kill` at
20:49:13). The installer started it 2 s later with the new policy. This time the container held
2.52 GiB (`next dev` 1.69 GiB) and `dockerd` 0.68 GiB. The container lived until 20:49:14, 27 s
after its step failed.

**Read-only verification (workflow, 4 agents).** All four lenses passed:
- **Config.** Hashes and modes match; `NeedDaemonReload=no`; no other drop-ins or manager
  defaults override; `systemd-analyze verify` is clean.
- **Runtime.** The first two jobs after the install succeeded, and their "Complete runner" hook
  succeeded. That included an `admin-security` whose stale-chip step passed at 20:58. No OOM
  since.
- **Regression.** Hook line, timer, lock directory and backup contents check out, and
  `procharts-vm` is untouched.
- **Adversarial.** Four concerns taken into the README:
  - an OOM that kills only the `docker` client leaves the container running into the next
    job, because `cleanup.sh` keeps running containers;
  - listener exit 1 is also a clean, final exit;
  - a failing cleanup restarts every 30 s without escalation;
  - a rollback must delete `30-restart.conf`.

It also found a stale `/usr/local/sbin/procharts-ci-cleanup` from 2026-08-31 that nothing
references. It predates this work and was left alone.

**Restart proof (approved).** A transient unit waited for an idle runner and at 21:10:12 ran
`systemctl kill -s SIGKILL` on the unit (runsvc.sh, node, Runner.Listener; no job running).
Timeline:
- `Failed with result 'signal'`.
- 21:10:42: restart scheduled (counter 1) and the ExecStartPre cleanup reran.
- 21:10:43: started.
- Session conflict at 21:10:47, 21:11:19 and 21:11:52.
- 21:12:25: `Runner reconnected` and `Listening for Jobs`.
- 21:12:27: next job.

Offline 2 min 12 s, `NRestarts=1`, and the old PIDs are gone. The runner's diag logs show the
same conflict after the 2026-09-19/20 listener crashes, cleared in 1.5 to 3.3 min. The listener
gives up after 4 min with a clean exit, which `Restart=on-failure` does not repeat. That case is
now in the README.

**Cleanup.** The staging copy on VM 104 was removed. The transient install and proof units
collected themselves, and there are no failed units.

**Open for the user.**
- Capacity: raise the balloon floor to 6 GB plus a floor for VM 101, or add a 2 GB swap file in
  VM 104.
- Steer OOM kills at the e2e container (`docker run --oom-score-adj`), so a kill frees real memory
  and does not orphan the container. That is a separate change to `ci.yml`.

# CI runner: an OOM kills the e2e container, not the step's `docker` client (2026-09-28)

## Ask

Both OOMs on `procharts-ci` (VM 104) on 2026-09-27 killed the stale-chip step's 8 MB `docker`
client first. The runner starts step processes at `oom_score_adj=500` and Docker starts the
container's at 0. Killing the client freed nothing, failed the step with 137, and left the
container running into the next job (27 s at 20:48). Make the container's processes the first
victims, and check the `mobile` job. Verify: the flag works for the non-root `gha`, Chromium's own
`oom_score_adj` writes survive a base of 1000, a controlled OOM kills the container and not the
client (never on VM 104 or VM 102), and CI still passes. This is the open `ci.yml` item from #533.

## Plan

- [x] Branch from #533's head (`0aaafb97`), which has the README section and drop-in that `main`
  lacks. Open the PR against `main`: `ci.yml` only runs for PRs into `main`, so a PR based on
  #533's branch would get no CI.
- [x] `--oom-score-adj=1000` on the two Playwright `docker run`s in `ci.yml` (`admin-security`
  stale-chip spec, `mobile` specs). No other step runs a large container on `procharts-ci`:
  `publish-kubernetes-images.yml`'s `docker run` is on `ubuntu-latest`, and the `app-image`
  contract checks and the `python-runner` smoke container are small or capped at 128m.
- [x] Read VM 104 (read-only): kernel 6.8.0-139-generic, `docker.io` 29.1.3, containerd 2.2.1,
  runc 1.3.4, rootful, no `daemon.json`, socket `root:docker 660`, `gha` uid 1001 in `docker`.
  `dockerd` -500, `containerd` -999; the highest value on the idle guest is 100 (`systemd --user`).
- [x] Lab runs on 2026-09-27 (UTC), two passing and two under memory pressure (below).
- [x] actionlint 1.7.12 (with shellcheck): 0 findings before and after the edit.
- [x] README "Which process an OOM kills", ARCHITECTURE.md runner section, feature map item 5.
- [x] CI on VM 104: `admin-security` and `mobile` pass; container `oom_score_adj` read during the
  step.

## Review

**Why 1000.** The kernel scores a candidate as its RSS, swap and page tables plus
`oom_score_adj` thousandths of total memory (RAM plus swap; VM 104 has no swap). On 3.76 GiB the
client's 500 is worth 1.88 GiB, more than `next dev` at 1.4 to 1.7 GiB. At 1000 every container
process outranks every other process on the guest, and the largest one goes first. `--memory` is
not the tool here, for the reason #533 recorded: a cap at the step's own size fails the runs where
it grows.

**Non-root `gha`.** `dockerd` writes the value through runc as root, so the client's uid does not
matter. The lab ran the step as a non-root `docker`-group user.

**Chromium.** runc writes 1000 with `CAP_SYS_RESOURCE`, which also sets the process's
`oom_score_adj_min` to 1000. The container runs `--user` without that capability, so Chromium's
writes of 200 and 300 to its renderers fail with EACCES. Chromium logs
`zygote_host_impl_linux.cc:279] Failed to adjust OOM score of renderer with pid N: Permission
denied (13)` and carries on; the spec passes and the renderers stay at 1000.

**Lab.** `docker:29.1-dind` (Docker 29.1.5, containerd 2.2.0, runc 1.3.4), privileged, on Docker
Desktop's arm64 kernel 7.0.12, 4 CPUs (`--cpuset-cpus 0-3`), 3000 MiB with swap disabled. So the
OOM is a memory-cgroup OOM inside the lab, never a global one in Docker Desktop's VM, where the
local Supabase stack runs. A memcg OOM scores candidates with the same `oom_badness`, the limit in
place of total memory. Inside: `gha` uid 1001 in `docker`, `dockerd` and `containerd` at -500, the
step script identical to the `ci.yml` step, started at 500. `node_modules` came from `npm ci` in
`node:22-bookworm` on a volume holding `git archive HEAD`. A sampler read every process's
`oom_score_adj` and RSS each second, and a watcher timestamped `oom_kill` in `memory.events`. For
the pressure runs, 800 MiB of tmpfs that no process owns stood in for `dockerd`'s 0.7 to 0.9 GiB
at the production kills.

| Run | Result |
| --- | --- |
| P0: no flag | 8 passed (30.4 s). Container processes 0, renderers 200 and 300, no EACCES. |
| P: flag | 8 passed (29.9 s). `next-server` (peak 1407 MiB), Playwright runner and every `headless_shell` at 1000; step `bash` and `docker` 500; nine EACCES lines, one per renderer. |
| B0: no flag, 800 MiB | First kill `(docker) anon-rss:8252kB oom_score_adj:500`. The client exited 137 at +250.7 s and the container ran on for 118.3 s. 114 s after the client, the kernel killed `next-server` (1.31 GiB, 0) and a renderer (300). This matches the 15:38 incident. |
| B1: flag, 800 MiB | One kill `(next-server) anon-rss:1361160kB oom_score_adj:1000`. The table listed every container process at 1000, `bash`/`docker` at 500 and the daemons at -500. The client exited 1 3.4 s after the kill, with the container already removed. |

In B0, at 3000 MiB the client scored about 390k pages and `next-server` about 347k, the same
ordering as production. After `next-server` died in B1, every remaining test failed at once on the
dead web server, so the container ended within 3.4 s. If Chromium were the victim instead,
Playwright would relaunch it and finish the spec, and the attached client would wait for that too.

**Lab gotcha.** `echo 500 > /proc/self/oom_score_adj` in bash prints `write error: Invalid
argument` but still sets 500: the newline arrives as a second write, which the kernel rejects.
Use `printf 500`.

**CI on VM 104 (PR #535, run 36359285486).** All 11 checks passed. The stale-chip step printed
`8 passed (1.3m)` and the mobile step `40 passed (1.1m)`, both with `--oom-score-adj=1000` in the
command. Both jobs' "Complete runner" cleanup succeeded. A read-only watcher on VM 104 (`runner`,
reading `/proc/<pid>/oom_score_adj` every 2 s) recorded every `gha` process during both steps:

| Step | 1000 | 500 | 0 |
| --- | --- | --- | --- |
| mobile (2026-09-27 23:39 UTC) | Playwright runner (`MainThread`, peak 1027 MiB), `sh`, `dotslash`, Metro (`React Native De`), `chrome-headless` | step `bash`, `docker` | `runsvc.sh`, `node`, `Runner.Listener`, `Runner.Worker` |
| stale-chip (23:57 UTC) | `next-server` (peak 1356 MiB), Playwright runner (`MainThread`), `sh`, `chrome-headless` | step `bash`, `docker` | the same four runner processes |

So the value takes effect for the non-root `gha` on the real runner.

**Cleanup.** Removed the lab container, both volumes (`oomlab-ws`, `oomlab-docker`) and the
`docker:29.1-dind`, `rhysd/actionlint` and `alpine` images I pulled; the watcher left nothing on
VM 104.

**Not changed.** This adds no memory; an OOM still fails the step. The capacity decision (a 6 GB
balloon floor, or a swap file in the guest) stays with the user.

# CI: the stale-chip e2e runs against a production build (2026-09-28)

The `admin-security` stale-chip step (`tests/e2e/pane-stale.spec.ts` in the Playwright image) was
exhausting VM 104 (3.76 GiB, no swap): OOM kills on 2026-09-27 and 2026-09-28, and test-1 timeouts
on PRs whose diff could not reach the spec (#525). Stacked on #535 → #533.

## Checklist

- [x] Measure the step in a local lab (pinned Playwright image, container cgroup sampled every 1 s)
- [x] Find what holds the memory: `next dev`'s resident compiler; `next build` without the build worker
- [x] Rule out heap caps, `webpackMemoryOptimizations`, skipping the type check, Turbopack dev, `MALLOC_ARENA_MAX`
- [x] `E2E_NEXT_SERVER=production` in `playwright.config.ts`: `next build --no-lint && exec next start`
- [x] `NEXT_WEBPACK_BUILD_WORKER=1` gate in `next.config.ts` (production builds unchanged)
- [x] Compare build output with and without the worker
- [x] `infra/github-runner/memory-report.sh` around the CI step
- [x] Real-CI before (run 36383295194, `next dev`) and after runs on VM 104
- [x] Adversarial review (18 read-only agents; 10 of 14 findings survived, all addressed)
- [x] Runner README, ARCHITECTURE.md, verify-procharting github-actions map

## Review

**What held the memory.** Under `next dev` the dev server compiles the chart page on the first
request and keeps its compiler resident for the whole spec. On VM 104 (run 36383295194) the
container held 2.1-2.3 GiB (`next-server` 1.2-1.4 GiB, Chromium about 0.3, the Playwright processes
about 0.5), and dockerd grew from 0.40 to 0.97 GiB while pulling the 2.7 GB Playwright image, which
it pulls in every job because `cleanup.sh` prunes images. MemAvailable fell to 8 MiB. Nothing was
killed that time; the guest thrashed its page cache, and tests 1 and 8 timed out.

**Change.**
- `playwright.config.ts`: `E2E_NEXT_SERVER=production` swaps the webServer to
  `next build --no-lint && exec next start` (timeout 360 s; the x64 build takes about 2 min).
  Local runs keep `next dev`.
- `next.config.ts`: `experimental.webpackBuildWorker` is on when `NEXT_WEBPACK_BUILD_WORKER=1`,
  which the e2e webServer sets. nextra adds a custom `webpack` hook, and Next then compiles in the
  build's main process and keeps that memory through the type check. The lab build peaked at
  2886-2973 MiB without the worker and 1499-1684 MiB with it. Unset, the value stays `undefined`,
  so the Dockerfile and deploy builds are unchanged. With and without the worker the server output
  differs only in the per-build salted server-action ids (and the chunk and module ids derived from
  them); every other server chunk is byte-identical.
- `ci.yml`: the step sets `E2E_NEXT_SERVER=production` and runs inside `memory-report.sh`.
- `infra/github-runner/memory-report.sh`: samples MemAvailable, dockerd's RSS and the container
  cgroup's anonymous memory with its processes every 2 s from outside the container, and prints a
  timeline and summary when the step ends. The OOM count comes from `/proc/vmstat` before and after,
  because a kill during the build ends the container and `--rm` removes its cgroup first.

**Lab (arm64 Docker Desktop).** With a 4-CPU quota the step's peak fell from 2313 to 1598 MiB and
the tests ran at about 0.8 GiB. With 4 pinned CPUs the build's compile worker reached 2136 MiB and
the two peaks nearly met (2398 vs 2343 MiB); the quota numbers match VM 104's recorded `next dev`.
Under a 2000 MiB container cap `next dev` lost `next-server` to the OOM killer and 8/8 tests failed;
the production step passed 8/8. `NODE_OPTIONS=--max-old-space-size=1024` did not lower the compile
worker (over 1 GiB of it is native), and neither did `webpackMemoryOptimizations`, skipping the type
check, `next dev --turbopack` (2167 MiB) or `MALLOC_ARENA_MAX=2`.

**Verification.**
- `E2E_NEXT_SERVER=production playwright test tests/e2e/pane-stale.spec.ts` on macOS: 8 passed;
  `useBuildWorker: "true"` in the build diagnostics. Default mode: 8 passed on `next dev`.
- Lab, the exact CI command through `memory-report.sh`: 8 passed. A capped `next dev` run reported
  "OOM kills on the runner during this step: 1".
- `tsc --noEmit`, actionlint 1.7 (with shellcheck) and shellcheck: clean.
- VM 104, same day: run 36383295194 (`next dev`, before) against run 36388211852 (production
  server, after). Lowest MemAvailable 8 → 390 MiB; container peak 2295 → 1742 MiB, now during
  the build (compile worker 1571 MiB) instead of throughout the tests (0.5-0.7 GiB now); tests
  6 passed + 2 timed out → 8 passed (test 1 5.0 s); step 230 → 204 s; OOM kills 0 in both. dockerd
  grew by about 0.36-0.56 GiB during the image pull in both runs.

**Not changed.** This does not add memory to VM 104; the balloon floor or swap decision stays open.
The per-job pull of the Playwright image, and dockerd's growth during it, are a separate lever in
`cleanup.sh`.

# CI runner: keep the Playwright image across jobs (2026-09-28)

`cleanup.sh` pruned every image after each job, so both Playwright steps (`admin-security`'s
stale-chip spec, `mobile`) pulled the 2.7 GB image again in every job, and dockerd grew during the
pull (VM 104: 403 → 966 MiB in run 36383295194, 632 → 988 MiB in run 36388211852), in the step
that runs the guest out of memory. Stacked on #540 → #535 → #533.

## Checklist

- [x] Measure the pull on VM 104 from the #540 job logs (time, dockerd RSS)
- [x] Find VM 104's image store (containerd snapshotter, from the `app-image` job's `docker info`)
- [x] Lab on `docker:29.1-dind` (same store): dockerd RSS and Go heap during and after a pull, container start without a pull, `GOMEMLIMIT`
- [x] `cleanup.sh`: keep the newest `mcr.microsoft.com/playwright` image with a labelled, never-started keeper container and a `label!=` prune filter
- [x] Lab: the real cleanup against leftovers, twice, on a version bump, with no Playwright image
- [x] `github-runner-cleanup.test.sh`: keeper selection, replacement, filtered prune, the no-image run; three mutations caught
- [x] `memory-report.sh`: dockerd's Go heap (in use, freed but held) from `/debug/vars`
- [x] Runner README, ARCHITECTURE.md, verify-procharting github-actions map
- [ ] Install on VM 104 (host step, the user): `sudo bash infra/github-runner/install-cleanup.sh`
- [ ] Second CI run after the install: no pull; dockerd's size without it

## Review

**Change.** Before its prune, `cleanup.sh` finds the newest `mcr.microsoft.com/playwright` image
(`docker image ls` by creation date), replaces the `procharts-ci-keep-playwright` container with a
never-started one from that image labelled `procharts-ci.keep`, and runs the same
`docker system prune --all --force` with `--filter label!=procharts-ci.keep`. Prune never removes an
image a container uses, so the image stays; everything else is pruned as before. A Playwright bump
moves the keeper to the newer image and the old one goes in the same cleanup. The `--idle` startup
and timer cleanups do the same. Disk: one image, 3.72 GB under the containerd store.

**What the pull did to dockerd.** VM 104 uses the containerd image store, under which dockerd
fetches the layers itself. In the Docker 29.1.5 lab a pull took dockerd from 67 to 201 MiB (136 MiB
of Go heap in use); a container start from a present image added 1 MiB. The heap stayed in use until
Go's two-minute forced GC, and after it the runtime kept 66 MiB freed but unreturned (RSS 197 MiB).
Docker cannot be told to return it. `GOMEMLIMIT=120MiB` lowered the peak to 164 MiB and returned 57 MiB
after the GC (RSS 110 MiB), but only once the two minutes had passed, longer than the step; not
installed. The lab's growth is smaller than VM 104's; the no-pull figure on VM 104 comes from the
second CI run after the install.

**Verification.**
- Lab (`docker:29.1-dind`, containerd store, hostname `procharts-ci`, the real `cleanup.sh
  --job-completed`): removed a stopped container, a network, two unused images and 4 build-cache
  objects (so `label!=` is accepted for build cache); kept the Playwright image, an image used by a
  running container, and that container. A second run changed nothing. With a newer image in the
  repository the keeper moved to it and the 3.72 GB image was deleted. With no Playwright image, no
  keeper and exit 0.
- `bash scripts/tests/github-runner-cleanup.test.sh`: PASS. Removing the label filter, sorting the
  wrong way, or dropping the keeper each fails it.
- shellcheck: `cleanup.sh` and `memory-report.sh` clean.
- Step-time saving expected from the job logs: the 62-70 s pull, in each of the two Playwright jobs.

**Host step for the user.** On VM 104, with no job running:
`sudo bash infra/github-runner/install-cleanup.sh` from this branch's `infra/github-runner/`.
The first job after it still pulls; from the second job on the image is present.

# Market data: Yahoo placeholder zeros print as dashes (2026-09-27)

The right widget bar's details panel printed `Day high 0.000` / `Day low 0.000` /
`Volume (^TNX) 0` for `BOND:^TNX`, and `Volume (EURUSD=X) 0` for `FOREX:EURUSD=X`. Stacked on
#525 (the details-widget key-stats work, now #523 on main).

## Root cause

Yahoo's chart `meta` sends explicit `0` for figures it does not have, and
`/api/stocks/snapshots` passed them through (`?? 0` also turned a missing volume into `0`).
Measured live on 2026-09-27 against Yahoo directly:
- `^TNX` / `^TYX` / `^FVX` / `^IRX`: `regularMarketDayHigh: 0`, `regularMarketDayLow: 0`,
  `regularMarketVolume: 0`, last 4.07 to 5.50.
- Spot FX (EURUSD, GBPUSD, USDJPY, USDCNY) and `^VIX`, `^RUT`, `^N225`, `^FTSE`, `^GDAXI`: a
  real range, volume `0`. `DX-Y.NYB`: volume key absent. Hourly bars: zero volume on all of them.
- Real volume: `ZN=F` / `ZB=F` / `ZT=F` / `UB=F` (bonds venue), every commodity checked, `^GSPC`,
  `^DJI`, `^IXIC`, equities.

## Decision

- Fix in the snapshot route, so the watchlist rows, the advanced view and the details panel all
  get it. Null on the wire; the client maps null to the quote's existing `NaN` "unavailable".
- Day range: void both ends when a positive last price is outside `[low, high]` or a key is
  missing. Both ends together, because `^TNX`'s low `0` is below its last and passes a
  one-sided check. Zeros are not dropped as such (`^IRX` real 0, `CL=F` -37.63).
- Volume: null when missing, or `0` on `INDEX` / `CURRENCY`. Not per venue: bonds mixes
  volumeless yields with Treasury futures, indices mixes `^GSPC` with `^VIX`. Yahoo tags `ZN=F`
  `FUTURE` or `ALTSYMBOL` depending on the request, so the rule names the volumeless types.
- Details panel volume row: dashed per instrument for bonds and indices; absent for forex, the
  one venue where no instrument has volume (same reasoning as #525 removing the all-dash
  key-stats band). Label plain `Volume` for commodities and bonds too; `Volume (^TNX)` only
  repeated the ticker.
- Gallery/DESIGN.md: the market-index state said "no volume row" while the app rendered one
  and live `^GSPC` has 2.64 B. The gallery was the stale side: the index state gains its
  volume row, and new bond-yield and forex states are drawn.

## Checklist

- [x] Rebase onto #525 (`claude/optimistic-bell-294fdf`): its e2e test and watchlists.md section are extended here
- [x] Gallery `symbol-details.html`: index volume row, bond-yield state, forex state, spec note
- [x] `design/DESIGN.md` § Symbol details widget: the dash-vs-absent rule
- [x] Route: `resolveDayRange`, `resolveVolume`, explicit null `quoteVolume`, cache key `v4`
- [x] `chart-workspace.tsx`: null to `NaN` at the watchlist poll and the selected-symbol poll
- [x] `watchlist-page.tsx`: no volume row for forex; plain `Volume` for commodities and bonds
- [x] `watchlist-dialogs.tsx`: advanced-view sort and CSV treat a non-finite volume as missing
- [x] Unit: 10 cases in `tests/stock-snapshots.test.mts`
- [x] E2E: extend "bond, forex and commodity details" with a per-symbol snapshot stub
- [x] Live browser check against real Yahoo; gallery vs app comparison
- [x] ARCHITECTURE.md, verify-procharting watchlists map

## Review

**Change.** `app/api/stocks/snapshots/route.ts` returns `highPrice`, `lowPrice`, `volume`,
`quoteVolume` as `number | null`. `quoteVolume` is set null explicitly (`lastPrice * null` is
0). Cache key `v3` to `v4` so a blue-green neighbour's cached zeros are not served. A missing
day-range key now gives null instead of the old `?? lastPrice` (a fabricated zero-width
range). The native app reads only last price and change from this route.

**Tests.**
- `npm run test:stock-snapshots`: 37/37 (27 existing + 10 new). On the pre-fix route 6 of the
  10 fail (`^TNX`, `^IRX` zero range, `^FVX` zero low, `EURUSD=X`, low above last, absent
  keys); the other 4 guard against over-dropping (`CL=F` negative, `^GSPC` volume, `ZN=F`
  `ALTSYMBOL`, equity `0` volume).
- `tsc --noEmit` (app/procharts): clean. ESLint on the three source files: clean.
- `playwright test stock-symbols.spec.ts watchlist-previous-close.spec.ts stock-daily-change.spec.ts`:
  20/20. The extended test fails on the pre-fix `watchlist-page.tsx` (`Volume (^TNX)` row).
  It waits for `.wb-details-price` before reading rows, so a dash printed while the quote is
  still out cannot satisfy it.

**Live check** (`next dev` on 127.0.0.1:3100, e2e session, real `/api/stocks/snapshots` to
Yahoo, no market mocks):
- Before: `^TNX` rows `Day high 0.000`, `Day low 0.000`, `Volume (^TNX) 0`; `EURUSD=X`
  `Volume (EURUSD=X) 0`; `^VIX` `Volume 0`.
- After: `^TNX` `Day high —`, `Day low —`, `Volume —` (wire: all four null); `EURUSD=X`
  `Day high 1.14010`, `Day low 1.14000`, no volume row; `^VIX` `Volume —`; `ZN=F`
  `Volume 2.83 M`; `^GSPC` `Volume 2.64 B`; `AAPL` unchanged.
- Advanced view with `^TNX, EURUSD=X, AAPL, ^GSPC, ^VIX, ZN=F`: Vol descending
  `2.64 B, 29.65 M, 2.83 M, —, —, —`, ascending the reverse; the CSV volume cell is empty for
  the three, not `NaN`.
- Gallery vs app: `Market data` rows identical for the bond-yield and forex states.

**Known limit, not observed.** The range test compares two Yahoo fields that may update at
different instants; a live price crossing a stale day high would show `—` until a later poll.
Checked only on a closed market (Sunday).

**Merge order.** Stacked on #525: after #525 squash-merges, retarget this PR to `main` and merge
`main` in.

## Merge notes (2026-09-28)

- #524 landed on main first with a day-range rule of "null when either end is `0` or missing".
  The route keeps this PR's containment rule instead: #524's rule also blanks `^IRX`'s real 0
  range and a real `0` low. All of #524's test cases still pass (43/43 `test:stock-snapshots`).
- #523 landed the key-stats work on main and rewrote the "bond, forex and commodity details"
  e2e test (Symbol search picks, request counting). That test is kept exactly as main has it;
  this PR's Market data assertions moved to their own test, `market data prints the day range
  and volume Yahoo does not publish as dashes`. `selectedHasVolumeRow` now sits beside #523's
  `hasKeyStats` (`ASSET_DETAILS_VENUES`).
- #526 landed on main with a volume rule of "null when `0` and no hourly bar in the lookback
  traded". This PR's rule was "null when `0` on an `INDEX` or `CURRENCY`". Merged as both: a
  `0` is null only when the instrument is an index or currency pair AND no bar traded. Bars
  alone blank a halted stock's real `0`; the type alone blanks `^GSPC`'s real `0` at the open.
  Two new unit cases pin each side (each single-signal rule fails exactly one of them);
  `test:stock-snapshots` 50/50. The client halves were the same change, so
  `chart-workspace.tsx` and `watchlist-dialogs.tsx` now match #526 exactly.

# Binance spot: lower the klines floor to the shortest listing (2026-09-27)

## Ask

`/api/binance` refused spot symbols shorter than 6 characters (`^[A-Z0-9\p{Lo}]{6,16}$`), yet
`/api/binance/tickers` lists 81 of them, so picking `BTCU`, `TUSDT` or `币安人生U` in Symbol search
opened an empty chart. Remeasure the TRADING spot lengths, lower the floor on `/api/binance` and
`/api/binance/ticker24`, make `lib/mcp/candles.ts` consistent (it was ASCII `{6,16}` for both
Binance markets), flip the #530 test that asserted the refusal, and verify BTCU and 币安人生U charts
in the browser. Depends on #530 (open), so the branch starts from `claude/elated-mendeleev-c00549`.

## Checklist

- [x] Measure TRADING spot and USD-M lengths from both exchangeInfo payloads (`[...s].length`)
- [x] Check the production catalogs list the short symbols
- [x] `/api/binance` `{6,16}` -> `{3,16}`, `/api/binance/ticker24` `{5,20}` -> `{3,20}`
- [x] `lib/mcp/candles.ts`: one pattern per Binance market, matching its route
- [x] `crypto-cjk-symbol-routes.test.mts`: acceptance test (REU, BTCU, TUSDT, 币安人生U), refusal test, ticker24 case
- [x] `mcp-candles.test.mts`: spot, futures, refusals, and one `backtest_proscript` call
- [x] Browser: throwaway spec, no market mocks, before and after
- [x] ARCHITECTURE.md, `verify-procharting/features/chart.md`

## Review

**Measurement (2026-09-27, status TRADING).**
- Spot has 1,368 symbols of 3 to 15 code points. 81 are under 6: `REU` (3), 34 of 4 (`BTCU`,
  `BNBU`, `WTRY`, `SEUR`, `UIDR`) and 46 of 5 (`TUSDT`, `WUSDT`, `币安人生U`).
- USD-M has 775 symbols of 4 to 17. 16 are under 6 (`BTCU`, `ETHU`, `TUSDT`), and 3 have 17
  (`LGELECTRONICSUSDT`, `CSOPSKHYNIX2LUSDT`, `CSOPSAMSUNG2LUSDT`).
- The brief expected a spot minimum of 4. `REU` sets it at 3.
- ticker24's `{5,20}` refused 35 spot symbols: the 34 of 4 plus `REU`.
- Production `/api/binance/tickers` lists all 81 short spot symbols, and `/api/binance/futures/tickers`
  lists the three of 17. Neither catalog lists the quarterly `BTCUSDT_261225` contracts, which
  the futures route would refuse for their `_`, so that is not a user-facing gap.

**Changes.**
- `/api/binance` is now `^[A-Z0-9\p{Lo}]{3,16}$`. The 16 cap stays because no spot listing has more
  than 15 code points.
- `/api/binance/ticker24` is now `{3,20}`, with its cap unchanged.
- `lib/mcp/candles.ts` gets `BINANCE_SYMBOL_PATTERN`:
  - spot uses `{3,16}` and futures `{3,24}`, both `[A-Z0-9\p{Lo}]` under `u`, matching the routes;
  - one shared bound would have kept refusing the three 17-character perpetuals;
  - `backtest_proscript` declares no pattern of its own for `symbol`, so this is the only check on
    the MCP path.

**Tests.**
- `npm run test:crypto-cjk-symbols`: 12/12 pass. With the two old route floors put back, the spot
  acceptance test and the new ticker24 test fail and the other 10 pass.
- `npm run test:mcp-candles`: 9/9 pass. With the old ASCII `{6,16}` put back for both markets,
  the spot, futures and `backtest_proscript` tests fail. The refusal test passes either way,
  because it only covers what both versions refuse.
- `tsc --noEmit` is clean.
- CI's app job runs `test:crypto-cjk-symbols` but not `test:mcp-candles`, which only the aggregate
  `test` script runs.

**Browser.** A throwaway Playwright spec (deleted afterwards) used `signInAsTestUser` and no market
mocks, and opened `/?symbol=<symbol>` for each symbol. It ran on port 3101 because another
worktree's e2e server held 3100.
- **Before** (#530 head): every `/api/binance?symbol=BTCU` request (limit 1000, 300, and the
  299-bar backfill) returned `400`. `REU` and `币安人生U` showed "No candles returned" and "Feed degraded".
- **After:** every `/api/binance` request for BTCU, 币安人生U and REU returned `200` and the charts
  drew.
  - BTC/U closed at 84,554.49, and Binance's ticker read 84,560.
  - 币安人生U closed at 0.4996, the same close Binance returned for the day.
  - The older-history page is empty from each pair's first bar: BTCU 2026-01-20, 币安人生U
    2026-04-21, REU 2026-06-30. That is expected, since nothing older exists.
  - The 币安人生U request went out as `symbol=%E5%B8%81%E5%AE%89%E4%BA%BA%E7%94%9FU`.
  - Neither "No candles returned" nor "Feed degraded" appeared.

# 2026-09-28 — Asset details: COIN-M symbols reach the route, funding from the array premiumIndex, figures in USD

`/api/asset-details` answered `400` for every Binance COIN-M symbol, because its symbol pattern had
no `_` and every COIN-M symbol the chart lists is shaped like `BTCUSD_PERP` (production still
answers `400` for `venue=binance-coinm&symbol=BTCUSD_PERP&base=BTC`, read 2026-09-28). Commit
ffd8f451 (branch `claude/jovial-noyce-d40636`, never pushed) had fixed the normalizer side but not
the pattern, so on its own it was unreachable.

- [x] Cherry-pick ffd8f451: unwrap dapi's one-element `premiumIndex` array; label COIN-M `currency`
      and contract size with the quote asset (USD), settlement row stays BTC; drop funding on
      contracts with an expiry. Message reworded: the tick was already USD through
      `priceCurrency` (#529). One 104-column fixture line in its test hunk wrapped.
- [x] `route.ts`: `SYMBOL_PATTERN` is `^[A-Z0-9\p{Lo}][A-Z0-9\p{Lo}._-]{0,29}$`. `_` is in the
      continuation class only, with `-` last so it is not a range. `CACHE_VERSION` stays `v4`: no
      COIN-M key was ever written.
- [x] Route test: `venue=binance-coinm&symbol=BTCUSD_PERP&base=BTC` against stubbed dapi (live
      shapes from 2026-09-28) → 200, `currency` and `priceCurrency` USD, `contractSize` `100 USD`,
      `settlementAsset` BTC, funding rate, next funding, open interest and a volume that needs
      the unwrapped mark price; the three symbol requests go to dapi with `?symbol=BTCUSD_PERP`.
      `_PERP` and `_B` → 400.
- [x] ARCHITECTURE.md (asset-details labelling paragraph: the `_`, the array unwrap, COIN-M in USD
      against Bybit inverse in BTC), verify-procharting `features/chart.md`.

## Review

**Change.** One character class in the route plus the cherry-picked normalizer commit. USD-M,
Bybit and spot output is unchanged; the expiry rule changes nothing visible today, because the
Binance catalogs list only perpetuals and Bybit already sends an empty `fundingRate` for dated
contracts.

**Tests.**
- `npm run test:asset-details`: normalizer file 1/1, route file 18/18 (16 before the new tests).
- Mutation checks: with the old pattern the COIN-M route test fails (17/18); with origin/main's
  normalizer and the new pattern it fails on `currency` (`BTC` instead of `USD`).
- `npx tsc --noEmit -p .` clean. ESLint on `route.ts` and `assetDetailsProviders.ts` clean.
  Prettier drift left in `route.ts` and `asset-details.test.mts` is already on main.
- CI does not run `test:asset-details`.

**Browser (throwaway Playwright spec, `next dev` on 3102, `signInAsTestUser`, no market mocks).**
- `GET /api/asset-details?venue=binance-coinm&symbol=BTCUSD_PERP&base=BTC` → 200 from live dapi:
  `currency` USD, `contractSize` `100 USD`, `settlementAsset` BTC, `fundingRate` -0.000429.
- `/?symbol=BINANCE_COINM:BTCUSD_PERP`: the panel sent one
  `asset-details?base=BTC&symbol=BTCUSD_PERP&venue=binance-coinm` → 200. `Futures · Contract`,
  currency USD, Contract highlights: Volume (24h) 650.52 M USD, Open interest 1.22 B USD,
  Perpetual, Contract size 100 USD, Settlement asset BTC, Funding rate −0.0004%, Next funding
  Sep 28, 08:00, Minimum tick 0.10 USD, Expiry —.
- Other failed requests on the page were unrelated: `/api/indicators` 503 (no local service) and
  Supabase `rest/v1/chart_layouts` 401 (fabricated session).

**Not changed, seen on the way.**
- The panel prints the funding rate with four decimals, so a live -0.000429% shows as −0.0004%.
- The same rounding prints a live COIN-M rate of -0.000046% as "−0.0000%" (read 2026-09-28 in
  the review-fix run below). COIN-M rates are often that small.

## Review fixes (2026-09-28)

- [x] ARCHITECTURE.md quoted three symbol patterns in the present tense: the ASCII one (from
      before 2026-09-27) in the dash-class sentence, the `\p{Lo}` one without `_` in the CJK
      sentence, and the current one in the COIN-M paragraph. The first two no longer quote a
      regex; the COIN-M paragraph holds the only full pattern. Neither edited line is in a hunk of
      the open PRs #530 or #531: `git merge-tree` auto-merges `ARCHITECTURE.md` with both
      branches. `todo.md` and `features/chart.md` conflict with both, from 89698556 (both append
      at the end of `todo.md` and edit the same `chart.md` paragraph); the PR that lands second
      keeps both sides.
- [x] Reran the required checks. `npm run test:asset-details`: normalizer file 1/1, route file
      18/18. `npx tsc --noEmit -p .` and `npx tsc --noEmit -p . --incremental false`: exit 0.
- [x] Throwaway Playwright spec on 3102 (`signInAsTestUser`, no market mocks):
      `GET /api/asset-details?venue=binance-coinm&symbol=BTCUSD_PERP&base=BTC` → 200 from live
      dapi, `currency` USD, `contractSize` `100 USD`, `settlementAsset` BTC, `fundingRate`
      -0.000046; `_PERP` and `_B` → 400. `/?symbol=BINANCE_COINM:BTCUSD_PERP` panel rows: Volume
      (24h) 659.09 M USD, Open interest 1.22 B USD, Contract type Perpetual, Contract size 100 USD,
      Settlement asset BTC, Funding rate −0.0000%, Next funding Sep 28, 08:00, Minimum tick
      0.10 USD, Expiry —. Spec, config, screenshot and `.next-e2e` deleted afterwards.

# PostgreSQL WAL storage runbook — 2026-09-28

On September 21 a Codex session moved production WAL from the rotational `/dev/sdb1` disk to an
8 GiB NVMe logical volume, the same day as PR #483 (the migration ran 16:04:18 to 16:06:23 UTC;
#483 merged at 16:09:27 UTC). Its documentation was never committed, so ARCHITECTURE.md still put WAL
on `/dev/sdb1` with 26 GiB free in `vg_fast`. This lands that documentation from a snapshot of
the session's uncommitted files (`.git/cleanup-backup-2026-09-28/codex-scanner-recovery.*`). That
snapshot is a local backup on the machine that ran the branch cleanup; it is not pushed and will
be removed. The snapshot-calculation worker pool from the same session is a separate change and
is not here.

- [x] `docs/runbooks/postgres-wal-storage.md` from the snapshot, with the fixes below.
- [x] ARCHITECTURE.md "VM 102 storage topology": WAL volume, UUID, mounts, 18 GiB left in `vg_fast`.
- [x] ARCHITECTURE.md "Stock price and support scanner recovery (2026-09-21)": one sentence on
      the move, linking the runbook.
- [x] verify-procharting `features/data-quality.md`: "WAL storage recovery" section before
      "Shared database write pressure".
- [x] Check the runbook's repo-checkable claims against origin/main.
- [x] Review fixes: `/var/tmp` retention, rollback step 3 order, container identity, #483 order,
      snapshot citation.
- [ ] Host-only claims need a read-only check on the VM: the current fstab and drop-in contents,
      the retained directory, the retention values, and whether the `/var/tmp` evidence exists.

## Review

**Changes to the snapshot runbook.**
- The filesystem UUID, PostgreSQL system identifier and script SHA256 are now in the runbook.
  Before, verification pointed only at files under `/var/tmp/procharting-wal-migration/`.
  Upstream systemd ages `/var/tmp` after 30 days, but Ubuntu 24.04's packaged
  `tmpfiles.d/tmp.conf` comments that rule out, so the files stay unless a local rule or a manual
  cleanup removes them.
- The snapshot runbook named the reviewed script
  `/var/tmp/procharting-wal-migration/reviewed-migrate-postgres-wal.sh`; the same session's
  `todo-live-price-diagnosis.md` notes name `/var/tmp/procharting-reviewed-wal-migrate.sh`. Both
  are listed, and the runbook says to identify the script by hash.
- Rollback step 1 now gives `docker stop --timeout -1 supabase-db` and warns against
  `supabase.sh stop`/`restart`: the pinned upstream `run.sh` runs `docker compose down` or
  `up --force-recreate`, and the `db` service has no `stop_grace_period`, so Compose force-kills
  PostgreSQL after 10 s. Step 5 gives `docker start supabase-db`.

**Checked against origin/main (`bfe64123`).**
- Container name `supabase-db` and mount `./volumes/db/data:/var/lib/postgresql/data`: upstream
  `docker/docker-compose.yml` at the pinned ref `172a14fe` (`SUPPORTED_SUPABASE_DOCKER_REF` in
  `infra/supabase/scripts/supabase.sh`), fetched from GitHub.
- Runtime dir `/home/ooo/procharts-supabase/runtime`: the default in `scripts/deploy-vm.sh` and
  `infra/supabase/README.md`. With the mount above, the host data path and the container WAL
  path in the runbook table are right.
- `max_wal_size=2GB`: `infra/supabase/scripts/market-data-wal.sql`, which leaves `fsync` and
  `full_page_writes` alone.
- "No application `.env` or Compose file changed": no tracked file mentions `pg_wal` except a
  test's `pg_wal_lsn_diff`. Nothing in the repo reproduces the WAL mounts or the Docker drop-in,
  so the runbook is the only record of that host configuration.
- `scripts/deploy-vm.sh` and `.github/workflows/` never stop, restart or recreate `supabase-db`.
  They run Compose for the app, scanner, market-data and data-quality stacks, and
  `supabase.sh migrate`, which uses `docker compose exec -T db psql`.
- 18 GiB free = the 26 GiB ARCHITECTURE.md recorded minus the 8 GiB volume. 1 min 57 s =
  16:04:26 to 16:06:23 UTC in the session's timeline.
- Relative links from ARCHITECTURE.md and `features/data-quality.md` resolve (`test -f`).
- The production host runs Ubuntu 24.04.4 (`docs/benchmarks/2026-09-12/server-discovery.jsonl`).

**Checked against the reviewed script, not the host.** The Codex worktree's
`.cache/migrate-postgres-wal.sh` (read, not modified) has the runbook's SHA256 `ff97793c…`. It
confirms the drop-in name `20-procharting-postgres-wal.conf` and its `RequiresMountsFor` line,
ext4 (`mkfs.ext4`), the fstab comment plus UUID and bind lines now quoted in the runbook, the
`pg_wal.hdd-before-nvme-<UTC>` naming, the `/var/tmp/procharting-wal-migration` state directory
with `wal.uuid` and `identity` (`container_id`, `image_id`, `system_identifier`), and
`docker stop --timeout=-1` followed by `docker start`.

**Not checkable without the VM.** The current fstab and drop-in contents, the retained
`pg_wal.hdd-before-nvme-20260921T160418Z` directory, the replication and retention values at
migration time, and whether the `/var/tmp` evidence still exists. No SSH or production access
was used.

**Left alone.** `docs/reviews/2026-09-06-chart-infrastructure.md` still says 26 GiB unallocated;
it is a dated review. The "Operate" section of `infra/supabase/README.md` describes the WAL
settings without the NVMe move; a pointer there is a possible follow-up. The session's additions
to `todo-live-price-diagnosis.md`, `todo-chart-delay-review.md` and `todo-scanner-support-price.md`
and its rewrite of old `todo.md` checkboxes were not ported. The `todo-live-price-diagnosis.md`
hunk also rewrites an old checkbox in that file and ends with a four-CPU claim that
ARCHITECTURE.md contradicts (three CPUs) and that belongs to the worker-pool change. The
`todo-chart-delay-review.md` hunk mixes the WAL script review with unrelated sections. The
migration timeline is in the repo only as the values the runbook carries and the UTC times
above.

**Review fixes.**
- The first commit said systemd-tmpfiles can remove the `/var/tmp` evidence. That is upstream
  systemd's rule; Ubuntu 24.04's packaged `tmp.conf` comments it out. The host's own tmpfiles
  config was not read. Runbook and this entry corrected.
- Rollback step 3 unmounted the `pg_wal` bind while the Docker drop-in still listed it in
  `RequiresMountsFor`, without saying how. `RequiresMountsFor` adds `Requires=`, so
  `systemctl stop` on that mount unit would stop `docker.service` and every container. The step
  now removes the fstab lines and the drop-in, runs `daemon-reload`, checks `RequiresMountsFor`
  and `findmnt --verify`, then runs a plain `umount`, and forbids `systemctl stop` on the unit.
- Verification and rollback no longer require "the same container". The recorded `container_id`
  changes whenever `supabase.sh restart` or an image change recreates `supabase-db`; the system
  identifier and the `stat -c %d` device numbers decide the check.
- The move finished about 3 minutes before #483 merged, not after it.
- The snapshot path is marked as a local, unpushed backup.

**Tests.** Docs only. No app behaviour changed, so no Playwright or verify-procharting run
applies. `git diff --check` is clean.
