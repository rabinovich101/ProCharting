# Fix MACD scanner full-universe coverage — 2026-08-23

Reported warning:

> MACD 4-Bar Divergence 1D used completed candle 2026-08-21T13:30:00.000Z for
> 199 of 11,542 stocks; missing or stale histories were excluded.

## Root cause and behavior contract

- The stale-candle incident is fixed: August 21 is the correct latest completed daily candle.
  The remaining defect is interactive coverage. The Next.js resolver fetches at most 200 missing
  MACD histories per request, holds them for only 60 seconds, and caps the cache below the scanner's
  11,542-stock universe. A successful zero-match response therefore describes a small cohort while
  looking like a completed market-wide scan.
- The interactive scanner must evaluate every candidate for which the canonical lake has a fresh,
  sufficiently long history. Work that has not run is not missing history and must never be reported
  as a neutral value or a completed no-match result.
- Full candle histories stay inside the market-data service. The app receives only the selected
  completed candle, exact coverage, and one compact `-1 | 0 | 1` value per evaluated symbol.
- The service must preserve the chart's shipped close/12/26/9 EMA settings, strict four-bar detector,
  confirmation-index semantics, freshness rules, canonical stock symbols, and derived regular-session
  2-hour candles. These rules live in shared pure code rather than a service-side approximation.
- Every database batch is bounded and histories are discarded after evaluation. Any failed internal
  batch fails the whole request; only deterministically missing, stale, or short symbol histories may
  be excluded from an otherwise complete response.
- Identical full-universe requests share one in-flight computation and a bounded cross-request cache
  keyed by detector version, universe version, timeframe, settled cutoff, and candle revision. The
  Next process does not retain the full-universe candle arrays.

## Implementation decisions

- Add a dedicated internal `POST /screens/macd-divergence` market-data boundary. The service owns its
  validated US universe, loads 250 canonical bars per symbol (500 source `1h` bars for derived `2h`),
  chooses the newest best-covered fresh completed candle, and returns compact values only.
- Process fixed-size database batches with bounded concurrency. First-pass values are retained only as
  small symbol/time/signal records; symbols newer than the chosen common candle are selectively reread
  and aligned backward, preserving the existing cross-cohort semantics without retaining millions of
  candle objects in memory.
- Move the EMA-MACD scanner primitive, divergence event state machine, freshness policy, and canonical
  2-hour aggregation into the already shared ProScript source boundary. The chart/scanner adapters keep
  their public contracts and marker rendering unchanged.
- Replace only the MACD branch in `resolveScannerLocalSeries`; Alpaca-backed S/R, slope, trendline, and
  Supertrend behavior remains untouched. The scanner intersects the service universe with its own
  post-nontechnical-filter candidates and reports deterministic exclusions exactly.
- Serialize selected MACD timeframe requests behind the service's global cold-scan gate, skip the
  service entirely for a known-empty candidate set, and distinguish zero coverage, partial coverage,
  and a genuine fully evaluated no-match result in the scanner empty state.
- Invalidate cached scans with a durable statement-level insert/update/delete watermark. Skip
  byte-identical conflict updates, use stable completed-week/month cutoffs, retain pending promises
  until settlement, and drain active database workers before a failed cold scan releases its gate.

## Checklist

- [x] 1 · Reproduce the 199/11,542 result, trace the 200-symbol fetch/cache boundary, verify PR #253 is
      merged and fresh daily data exists, and select the compact service-side screening design.
- [x] 2 · Extract and test the shared MACD divergence calculation, freshness rules, and canonical 2-hour
      aggregation without changing chart marker behavior.
- [x] 3 · Add the bounded full-universe market-data screen, strict request/response contract, failure
      atomicity, in-flight deduplication, and bounded completed-result cache.
- [x] 4 · Add the app client and replace the partial MACD history resolver with compact full-universe
      values while preserving per-timeframe warnings and strict complete scans.
- [x] 5 · Add regressions for beyond-200 matches, stale plurality/newest-tie alignment, 43/44-bar
      eligibility, missing histories, 2-hour derivation, multiple timeframes, malformed payloads,
      cache identity/deduplication, and internal batch failure.
- [x] 6 · Update `ARCHITECTURE.md` and the market-data service documentation with the new ownership,
      resource, caching, and failure contracts.
- [ ] 7 · Run focused and full app/service tests, TypeScript, lint, builds, Docker/deploy validation,
      and final diff/conflict-marker checks.
- [ ] 8 · Verify a full scanner request with Playwright and browser DevTools: one browser scanner call,
      no browser candle fan-out, no partial table commit, correct coverage/date, and a clean console.
- [ ] 9 · Complete the review below, remove temporary artifacts, commit and push the task branch, open
      or update the pull request, and leave the worktree clean.

## Review

Pending implementation and verification.

---

# Resolve PR #253 merge conflict — 2026-08-23

Bring `codex/backtester-python` up to the latest `main` without rewriting published history. Preserve
both the MACD stale-cohort fix and the independently merged Admin Database Studio work; only reconcile
the documentation files changed by both branches.

## Checklist

- [x] 1 · Fetch the current PR/base refs and identify the divergence and overlapping files.
- [x] 2 · Merge `origin/main` into the PR branch and resolve every conflict without dropping either
      task's architecture or review history.
- [x] 3 · Confirm there are no conflict markers or unintended code changes, then run proportional
      type, test, lint, build, and diff validation for the merged tree.
- [x] 4 · Smoke-test the merged app with Playwright/browser DevTools and clean temporary artifacts.
- [x] 5 · Complete the review below, commit and push the resolution, verify PR #253 is mergeable, and
      leave the branch clean.

## Review

- Merged all 67 base-branch commits without rewriting the published PR history. The only conflicts
  were `ARCHITECTURE.md` and `todo.md`: the resolution preserves the Admin Database Studio record,
  replaces `main`'s older pending MACD checklist with the completed production review, and retains
  the verified 360-minute maintenance timeout. Relative to `origin/main`, the staged tree contains
  only the original 13 MACD task files; no Admin Studio source or design file differs.
- Verification passed: the full Procharts test chain including 112,948 indicator checks and the
  Admin Studio suite; all 212 market-data tests (211 pass plus one expected host-only skip); root
  TypeScript; repository lint; market-data and Next production builds; focused MACD Chromium
  Playwright; and staged/unstaged diff checks.
- A separate isolated browser session loaded the merged scanner and captured the exact MACD buy/1D
  API request at HTTP 200 with no scanner 4xx/5xx, console errors, or page errors. The local app's
  configured service is still the pre-v2 production server, so the new client intentionally reported
  no common candle in that mixed-version smoke test; the service and app changes deploy together.
  The browser session, local server, and Playwright result artifact were removed afterward.

---

# Admin Database Studio — a Supabase Studio inside `/admin` — 2026-08-23

Goal: an operations-grade database console inside the existing ProCharting admin panel that
shows every table with its data, the relations between tables, and the full inventory of
Postgres/Supabase features backing them.

## Decision: native section, driven by the running `postgres-meta` service

Two options were on the table:

- **(A) Embed the self-hosted Supabase Studio** (`supabase-studio` container). Rejected: it is a
  second credential system (Kong `basic-auth` DASHBOARD user), it is deliberately not exposed on
  the production VM, and framing it would put a full read/write DDL console one iframe away from
  the admin cookie. It also cannot adopt the `--admin-*` design language.
- **(B) Build the console natively inside `/admin`, backed by `postgres-meta`.** Chosen.
  `postgres-meta` is the _same_ introspection engine Supabase Studio itself runs on, it is already
  up in `infra/supabase/runtime/docker-compose.yml`, and Kong already publishes it at
  `${SUPABASE_URL}/pg/*` behind `key-auth` + the `admin` ACL group, which the service-role key the
  admin panel already holds satisfies. Verified live against the local stack:
  `/pg/tables?included_schemas=public` → 12 tables with `columns`, `primary_keys`, `relationships`,
  `size`, `live_rows_estimate`, `rls_enabled`; plus `/pg/schemas`, `/pg/policies`, `/pg/indexes`,
  `/pg/triggers`, `/pg/functions`, `/pg/extensions`, `/pg/publications`, `/pg/types`, `/pg/roles`,
  `/pg/views`, `/pg/config`, `POST /pg/query`, and `/pg/generators/typescript` all return 200.

Consequences: **zero new runtime dependencies**, no direct Postgres port exposure, one admin
session, and the local Supabase Studio stays available untouched for power use.

## Behavior contract

- Every studio route sits behind the existing admin cookie gate (`requireAdminPageSession`) and the
  existing `/admin/:path*` no-store middleware. The service-role key never leaves the server; the
  browser never sees a Supabase credential or a raw `/pg/*` URL.
- The studio is **read-only by default**. Data browsing issues generated `select` statements only,
  built from identifiers validated against live introspection (never string-interpolated user
  input). The SQL console rejects anything that is not a single read statement unless
  `PROCHARTS_ADMIN_SQL_ALLOW_WRITES=1` is set on the deployment.
- Row counts use `live_rows_estimate` for large tables and an exact `count(*)` only under a bounded
  threshold, so `market_candles` (27 MB and growing) can never stall a page render.
- Missing configuration degrades the same way `/admin/users` already does: a config panel listing
  the exact missing environment keys, never a stack trace.
- The section covers all schemas the operator selects — `public`, plus Supabase's own `auth`,
  `storage`, and `realtime` — because "all the tables" includes the platform's.

## Surface

| Route                              | Shows                                                                                                                                                                            |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/admin/database`                  | Overview: server version, database size, schema picker, every table with size, row estimate, column count, RLS state, and relation count                                         |
| `/admin/database/[schema]/[table]` | One table: columns (type, nullable, default, identity, PK/FK/unique badges), incoming + outgoing relations, indexes, RLS policies, triggers, and a paginated, sortable data grid |
| `/admin/database/relations`        | Server-rendered ERD of the FK graph, plus a constraint table                                                                                                                     |
| `/admin/database/sql`              | Read-only SQL console with result grid and guard explanation                                                                                                                     |
| `/admin/database/features`         | The "everything that comes with it" inventory: extensions, functions, triggers, policies, publications/realtime, roles, enum types, views, and generated TypeScript types        |

## Checklist

- [x] 1 · Design stage: proposal in `design/proposals/`, artboard
      `design/gallery/components/admin-database-studio.html` covering the studio table grid, column
      badges, ERD node/edge, and console states, promoted into `design/DESIGN.md`.
- [x] 2 · `lib/admin-pg-meta.ts` (server-only): one authenticated transport to `${SUPABASE_URL}/pg`,
      typed introspection readers, config resolution shared with the users page, and error shaping.
- [x] 3 · `lib/admin-studio-sql.ts` (pure): identifier quoting, `select` builder, sort/pagination
      clamps, and the single-read-statement guard. No `server-only` import so it stays testable.
- [x] 4 · `lib/admin-studio-erd.ts` (pure): FK graph → layered node placement + edge geometry.
- [x] 5 · Routes for overview, table detail, relations, SQL console, and feature inventory.
- [x] 6 · Wire `Database` into `AdminShell` navigation with a studio sub-nav; add `admin-studio-*`
      CSS to `app/globals.css` using the existing `--admin-*` and `--type-*` tokens only.
- [x] 7 · Regression tests for the SQL guard, identifier quoting, pagination clamps, and ERD layout;
      add the script to the `procharts` test chain.
- [x] 8 · Verify: typecheck, lint, the new tests, then drive the live console with devtools
      (console + network clean, no credential in any client payload) and remove artifacts.
- [x] 9 · Update `ARCHITECTURE.md`, complete the review below, then commit, push, and clean.

## Review

**What shipped.** `/admin/database` is a four-surface database console inside the existing admin
boundary: **Tables** (schema picker, per-table size/rows/columns/RLS/relation cards over a
database summary), **table detail** (columns with PK/FK/unique/identity badges, a sortable and
paginated data grid, in/out relations with their delete rules, RLS policies, indexes, triggers),
**Relations** (server-rendered SVG ERD plus the constraint table), **SQL** (read-only console),
and **Features** (extensions, realtime publications, roles, policies, functions, triggers, views,
custom types).

**How it reads the database.** Through `postgres-meta`, which the Supabase Docker runtime already
runs and Kong already publishes at `${SUPABASE_URL}/pg/*` behind `key-auth` + the `admin` ACL
group. The service-role key the admin panel already holds satisfies that group, so the studio adds
**no runtime dependency**, opens no Postgres port, and leaves the `supabase-studio` container
untouched and unexposed. Embedding that container was rejected: it is a second credential system,
it is deliberately not published on the production VM, and it cannot speak the `--admin-*` design
language.

**Two data-correctness findings, both fixed.**

1. `postgres-meta`'s `table.relationships` is not a list of a table's foreign keys. It reports
   relations in _both_ directions on every table and expands a composite key into the
   cross-product of its columns — `strategy_backtest_results` returned 8 entries for what is one
   outgoing and one incoming constraint, and the column badges pointed at the wrong target
   columns. `listForeignKeys` now reads `pg_constraint` directly, returning one row per constraint
   with the column pairs in their real order plus update/delete rules.
2. Planner row estimates read 0 for every table on a database that has never been analyzed, so
   every card said `~0`. The overview now counts all tables at or under 64 MB in one batched
   `union all` (bounded to 60 tables) and keeps the estimate only for larger ones —
   `market_candles` shows its real 162,448 rows.

**Read-only by contract.** The console guard masks comments and string literals before checking
that the input is a single read statement, then wraps it in a 500-row cap; writes, DDL, session
changes, `into`, multi-statement scripts and host-reading functions (`pg_read_file`, `pg_sleep`,
`dblink`, …) are rejected before Postgres sees them. Verified live against the running database:
reads, aggregates and `explain` ran, `select * from public.market_candles` came back capped at 500
rows, and all ten hostile inputs were refused. Data browsing never interpolates request input into
SQL — identifiers are validated against live introspection and quoted. Password hashes and
one-time token columns render as `••••••••` (26 masked cells on `auth.users`). The SQL server
action re-verifies the admin session itself, because server actions are their own endpoints.

**Design flow.** Proposal → artboard (`design/gallery/components/admin-database-studio.html`) →
promotion into `design/DESIGN.md` (new "Admin console" chapter, `colors-admin` + `components-admin`
frontmatter, two new tokens `--admin-select` and `--admin-mono-ink`) → app code. The console is
recorded as a deliberately single-theme system, separate from the terminal palette. Both grep
gates pass on the new CSS: no hardcoded colors and no raw `font-size`/`font-weight` — everything
resolves through `--admin-*` and `--type-*`. App ↔ gallery parity was measured, not eyeballed:
computed background, border, radius, height, size and weight match on every shared selector, and
the _rendered_ mono face is identical in both (canvas `measureText` 122.4px), which is the check
the font blind spot in this repo requires.

**Verification.** `tsc --noEmit` and `eslint` clean. New `tests/admin-studio.test.mts` (wired into
the `procharts` test chain as `test:admin-studio`) covers identifier quoting, the row/count/batch
builders and their clamps, literal masking, 17 rejected statements plus the allowed forms,
sensitive-column masking, cell/byte/row formatting, and ERD layout including composite-key merging,
self-references, cross-schema targets, label containment and empty input. All five routes render
200 against the live stack with real data.

**Not done / notes.** Visual verification used server-rendered snapshots of the authenticated
pages (assets rewritten to the dev origin) rather than a logged-in browser session: injecting the
admin session cookie into the automated browser was blocked by the sandbox, and typing the admin
password into the login form is not something this session will do. Everything asserted above was
measured on the real rendered output. The studio is read-only; no write path was built, and
`PROCHARTS_ADMIN_SQL_ALLOW_WRITES` was intentionally _not_ implemented — the guard has no bypass.

---

# Fix MACD 1D cross-batch stale-cohort collapse — 2026-08-23

Reported warning:

> MACD 4-Bar Divergence 1D used completed candle 2026-08-06T13:30:00.000Z for
> 0 of 11,542 stocks; missing or stale histories were excluded.

## Root cause and behavior contract

- Production 1D candle ingestion had stopped after August 6. The scanner then split the universe
  into bounded batches, the market-data endpoint truncated every series to each batch's local
  best-covered candle, and the app aligned all batches to the oldest local `asOf`. One stale cohort
  could therefore pull otherwise current histories backward; the separate freshness check correctly
  rejected that date and collapsed broad coverage to zero.
- The batch endpoint must return each symbol's real bounded tail through the shared settled cutoff.
  Its `asOf` and `coverage` remain useful diagnostics, but must not destroy newer candles.
- The app must remove stale and too-short histories before choosing one global best-covered completed
  candle from the actual returned histories, preferring the newest candle on a coverage tie. A stale
  plurality must not suppress a smaller current cohort.
- `2h` continues to derive from canonical `1h` rows; voting uses the final derived candle time.
- Complete export/MCP scans retain their strict all-symbol requirement. The interactive scanner
  remains bounded and performs no provider fallback or extra client-side request.
- Production freshness is a separate operational prerequisite. Daily maintenance must update only
  recent tails and must never reopen the older-history bootstrap loop.

## Checklist

- [x] 1 · Trace the warning through scanner candidate resolution, MACD lake caching, the batch API,
      settlement cutoff, database cohort query, validation boundary, tests, and production ingestion.
- [x] 2 · Add regressions proving one stale batch or stale plurality cannot pull a current cohort
      backward, while stale/missing histories and strict complete scans still fail closed.
- [x] 3 · Add `/candles/batch/v2` with real settled per-symbol tails while preserving the exact v1
      cohort contract with a full second tail read for service-first rollout compatibility.
- [x] 4 · Select the global best-covered final candle after freshness/length filtering, including
      canonical `2h` aggregation, and preserve exact usable-coverage warnings.
- [x] 5 · Add a locked weekday daily-maintenance workflow that reuses the deployed image and runs in
      explicit tail-only mode, including a bounded 500-bar seed for newly listed symbols.
- [x] 6 · Run focused scanner/market-data suites, the full service suite, TypeScript, lint, builds,
      shell validation, and diff checks.
- [x] 7 · Update `ARCHITECTURE.md` and complete the implementation review below.
- [x] 8 · Verify the scanner flow with targeted Playwright plus browser console/network inspection.
- [x] 9 · Finish the bounded production 1D recovery, validate the final cohort and representative
      symbols, rerun the production scanner, and remove temporary recovery/browser artifacts.
- [x] 10 · Review and stage only this task's files, commit, push, and leave unrelated work intact.

## Review

- Added a versioned batch boundary that preserves real symbol tails. Legacy `/candles/batch` still
  performs its original cohort query and then reads a complete bounded history through that `asOf`,
  while `/candles/batch/v2` uses one indexed per-symbol tail read and derives diagnostics afterward.
- Scanner resolution now stores each symbol's real final candle, excludes stale or sub-44-bar
  histories before global voting, prefers the newest cohort on ties, and slices only usable histories
  through the chosen candle. The exact raw diagnostic date remains visible when no cohort is usable.
- Added `--tail-only=1`, `TAIL_ONLY`, and `BUILD_IMAGE=0`. Existing series refresh only their bounded
  recent cursor window; a cold series receives one bounded 500-bar window; neither path enters older
  history. The weekday workflow shares the deployment lock, starts after New York settlement, reuses
  the deployed image, preserves partial-failure exit status 10, and uses GitHub's 360-minute maximum
  timeout based on the measured roughly 220-minute full-universe Yahoo run.
- Verification is green: both focused MACD app suites, the full app chain, 212 market-data tests
  (211 pass and one expected host-only `flock` skip), root/service TypeScript, lint, service and
  isolated Next production builds, runner shell syntax, and `git diff --check`. The focused MACD
  Playwright flow and a separate browser inspection returned HTTP 200 with no browser errors.
- Production recovery completed as one locked Yahoo-only 1D producer over all 12,752 symbols from
  2026-08-05: 12,543 completed and 209 failed. The failures were exhaustively classified as 195
  no-data/unsupported symbols plus 14 Yahoo incomplete-chart responses. One bounded retry of only
  those 14 reproduced the same response for every symbol; no second retry or overlapping producer
  ran. The missing wrapper status sidecars were recorded as an artifact anomaly, but both normal
  terminal summaries and the deterministic partial-failure contract identify exit 10.
- The final database frontier has 12,318 symbols on August 21, including 12,162 at the canonical
  `13:30Z` key. Legacy `/candles/batch` returned HTTP 200 and `3/3` coverage for AAPL, MSFT, and NVDA;
  each returned 60 candles through `2026-08-21T13:30:00.000Z`. Service health remained HTTP 200,
  no producer remained, and disk headroom finished at roughly 4.85 GiB.
- The signed-out production page correctly showed its OAuth gate, so the isolated browser session
  issued the exact scanner request from the production origin after the already-passing local UI
  Playwright flow. `macdFourBarDivergence` buy/`1D` returned HTTP 200 with the completed candle
  `2026-08-21T13:30:00.000Z` and positive `199/11,542` coverage, rather than August 6 and zero.
  Browser inspection found no scanner 4xx/5xx, console errors, or uncaught page errors; only the
  task browser session and recovery artifacts were removed.

---

# MACD 4-Bar Divergence scanner — all timeframes — 2026-08-23

Extend the scanner condition added in the previous task from higher timeframes only to every
timeframe the scanner already supports: `1m`, `5m`, `15m`, `30m`, `1h`, `2h`, `4h`, `1D`,
`1W`, and `1M`.

## Behavior contract

- Use the single shared `SCANNER_INDICATOR_TIMEFRAMES` catalog as the source of truth so MACD
  choices cannot drift from other scanner indicators.
- Keep one independent MACD chip per timeframe. Each chip still selects either `Buy signal now`
  or `Sell signal now`, and matching remains limited to a divergence that first confirms on the
  latest completed candle for that timeframe.
- Keep the chart's shipped close/12/26/9/EMA/EMA settings and shared strict four-bar detector.
- MACD filters must use canonical, regular-session candles from the market-data lake. They must
  not reuse the scanner's direct-Alpaca cache because its hourly candles include different
  sessions/buckets and broad intraday requests exceed the provider pagination guard.
- Every batch is evaluated at one explicit best-covered completed candle time. A missing or stale
  symbol fails closed instead of being interpreted as a neutral/no-signal result.
- URLs, presets, exports, and MCP queries must validate and preserve every supported timeframe,
  while unknown timeframes must still be rejected.

## Implementation decisions

- Replace the MACD-only higher-timeframe subset with the scanner's canonical timeframe tuple and
  derive the MACD timeframe type from that tuple. This is the smallest change and automatically
  follows future scanner timeframe additions.
- Add a bounded internal `POST /candles/batch` lake endpoint backed by the existing indexed
  `selectBestCoveredCandleTime` and `selectLatestCandlesForSymbols` queries. Its response carries
  `asOf`, exact coverage, per-symbol latest time, and compact candle tuples; invalid or oversized
  work is rejected at the service boundary.
- Add one server-side app client request per MACD timeframe and keep its cache distinct from the
  existing direct-Alpaca series cache. Scanner `120` derives regular-session 2-hour candles from
  canonical `1h` candles because the lake has no native `2h` interval.
- Use the canonical symbol encoded in `ScannerRow.id` (`STOCK:BRK-B`) rather than the display
  symbol (`BRK.B`) when addressing persisted Yahoo-normalized stock histories.
- Exercise short and long intraday intervals, 2-hour aggregation, stale/missing fail-closed
  behavior, the complete option order, and the all-timeframe validation matrix. Live verification
  must inspect the batch request, response `asOf`, UI result, and browser console/network state.

## Checklist

- [x] 1 · Trace the canonical scanner timeframe catalog, MACD validation/identity/persistence,
      local historical-series resolver, Alpaca timeframe mapping/chunk guard, UI, and tests.
- [x] 2 · Make MACD divergence accept the canonical scanner timeframe set without duplicating it.
- [x] 3 · Update editor guidance and preserve independent, accessible per-timeframe chips.
- [x] 4 · Add the bounded canonical lake batch endpoint, cohort `asOf`/coverage contract, strict
      validation, and service tests.
- [x] 5 · Add the app batch client, canonical stock-symbol mapping, isolated MACD history cache,
      latest-bar fail-closed checks, and canonical 2-hour aggregation.
- [x] 6 · Expand unit and Playwright coverage for every option, intraday validation,
      serialization, matching, editing, removal, aggregation, and stale/missing histories.
- [x] 7 · Run focused suites, scanner regressions, market-data service tests, indicator parity,
      TypeScript, lint, and build.
- [x] 8 · Verify real intraday behavior with Playwright and browser DevTools/network inspection,
      including the batch response `asOf`/coverage and a clean console.
- [x] 9 · Update `ARCHITECTURE.md` and complete the review below.
- [x] 10 · Remove browser artifacts, review/stage only task files, commit, push, and confirm the
      unrelated `output/` worktree remains untouched.

## Review

- MACD divergence filters now accept the scanner's complete canonical timeframe tuple and keep a
  distinct `M4D[|timeframe]` value and editable chip for each choice. The editor, validator, URL,
  preset, export, and MCP paths all preserve the same ten values; unknown values still fail closed.
- Scanner calculation uses completed regular-session candles from a strict, bounded
  `POST /candles/batch` lake boundary. Requests and responses are validated at both services,
  identical reads deduplicate, distinct reads are capped, forming rows are excluded, cross-chunk
  cohorts align before evaluation, and stale, short, or missing histories never become a neutral
  no-signal result. `120` derives canonical 2-hour candles from the stored 1-hour series.
- Focused MACD, resolver, scanner regression, export, full market-data, TypeScript, lint, build,
  112,948-case indicator parity, and the complete Chromium scanner suite passed. A separate live
  browser/DevTools run verified all ten option labels and values, Sell + `120` serialization, the
  `2h` chip/removal label, HTTP 200, and zero console, JavaScript, or failed-request errors.
- The production audit found no continuous full-universe candle producer. The existing
  `backfill-us-market.sh` runner is manual and resumable, but was not active or scheduled; current
  intraday/weekly/monthly coverage is sparse. The feature therefore exposes exact coverage warnings
  and fails closed. A capacity-approved bulk bootstrap plus a locked scheduled tail producer remains
  a deployment prerequisite for reliable broad-universe “signal now” scans; this task deliberately
  did not launch the potentially hundreds-of-millions-row backfill.

---

# MACD 4-Bar Divergence scanner signals — 2026-08-23

Add the chart's existing `MACD 4-Bar Divergence` detector to the stock scanner so a
filter can select a bullish buy signal or bearish sell signal that confirms on the
latest bar of a daily, weekly, or monthly scanner timeframe.

## Behavior contract

- Reuse the chart indicator's strict four-bar, same-sign-wave detector and default MACD
  settings: close, 12/26/9, EMA oscillator, and EMA signal. The scanner must not carry a
  second approximation of the divergence rule.
- `Buy signal now` means the bullish divergence first confirms on the latest available
  bar; `Sell signal now` means the symmetric bearish divergence first confirms there.
- Confirmation time and marker position are different facts. A chart marker may stay on
  an earlier price extreme, so the shared detector will expose the confirmation index as
  metadata while preserving its current non-repainting marker output.
- A filter is unique per supported higher timeframe (`1D`, `1W`, or `1M`). Editing its
  buy/sell direction updates that chip; another timeframe may have its own independent chip.
- The event is rebuilt from stock OHLCV history through the scanner's existing bounded,
  cached Alpaca local-series path. No TradingView pseudo-column, client-side calculation,
  extra React request, or non-stock implementation is introduced.
- Presets and URL filters retain the normal `ScannerFieldFilter` shape with
  `operator: "is"`, `value: "buy" | "sell"`, and the chosen timeframe.

## Implementation decisions

- Add a dedicated local scanner field rather than adding the event to
  `SCANNER_INDICATOR_FIELDS`; that list maps to numeric TradingView columns, while this is
  a locally computed current-bar event.
- Extend the shared chart detector to return divergence events containing direction,
  confirmation index, and marker. Keep `calculateMacdFourBarDivergenceMarkers` as a thin
  compatibility projection so existing chart behavior and consumers do not change.
- Put scanner calculation in a small pure adapter alongside the existing local S/R and
  Supertrend adapters, then let `resolveScannerLocalSeries` fetch one candle series per
  requested timeframe and attach one synthetic signal value.
- Reuse the current scanner editor layout and state. The new field needs only a signal
  select, timeframe select, concise explanation, validation, summary wording, and catalog
  entries; no new component or effect is warranted.
- Keep intraday choices out of this local event filter. Live verification showed Alpaca's
  batched hourly response paginates aggregates by their underlying minute records, exhausting
  the scanner's bounded page budget on a broad scan. Supporting that safely needs a precomputed
  batch candle source; increasing the request allowance would make the interactive path
  unbounded.

## Checklist

- [x] 1 · Trace the chart detector, scanner field validation/evaluation, local historical
      series path, filter catalog/editor, persistence shape, tests, and architecture notes.
- [x] 2 · Expose shared divergence confirmation events without changing chart markers.
- [x] 3 · Add the local scanner field, validation, identity, request collection, latest-bar
      matching, and candidate-filter stripping.
- [x] 4 · Calculate default MACD divergence signals from cached scanner candles and wire
      them into the bounded per-timeframe local-series resolver.
- [x] 5 · Add `MACD 4-Bar Divergence` to the scanner catalog and quick rail with
      `Buy signal now` / `Sell signal now` and daily/weekly/monthly timeframe controls.
- [x] 6 · Add focused regression coverage for confirmation timing, both directions,
      validation (including rejected intraday payloads), deduplication, persistence,
      timeframe isolation, and row matching.
- [x] 7 · Run focused tests, the relevant scanner/indicator suites, typecheck, lint, and a
      production build.
- [x] 8 · Update `ARCHITECTURE.md`, complete this review, and verify the live scanner with
      Playwright plus browser console/network inspection.
- [x] 9 · Remove temporary browser artifacts, review the final diff, commit only this
      task's files, push the branch, and report the unrelated worktree changes left intact.

## Review

- Added a shared divergence-event result carrying `confirmedIndex`, direction, and the existing
  non-repainting marker. The chart keeps consuming the marker projection unchanged; the scanner
  matches only when confirmation occurs at the latest candle index.
- Added the validated local scanner filter, synthetic `M4D[|timeframe]` values, request
  collection, local-filter stripping, matching, catalog/rail entry, signal editor, persistence,
  and independent per-timeframe chip identities. MACD remove controls now include timeframe and
  signal after the field name, keeping parallel chips distinct for assistive technology without
  colliding with the editable chip name.
- Limited this filter to `1D`, `1W`, and `1M`. A real 1h scan exposed Alpaca's underlying-minute
  pagination and failed the four-page completeness guard; daily, weekly, and monthly complete on
  the existing bounded batched path. The validator drops forged/legacy intraday payloads instead
  of letting them reach a known-incomplete provider path.
- Verification passed: focused MACD scanner tests; scanner core, Supertrend, levels, slope, and
  export suites; all 112,948 indicator checks; TypeScript; task-file and repository ESLint; and
  the production build. The complete 35-case Chromium scanner suite passes, including the focused
  MACD add/edit/remove flow and legacy filter accessibility behavior. A separate live browser run
  confirmed the three editor choices, buy/1D plus sell/1W request serialization, a real scanner
  HTTP 200, distinct accessible removal names, no page errors, and no failed final scanner request.

---

# Remove the chart earnings-event feature — 2026-08-23

Roll back everything introduced by `9e61b1a feat(chart): add TradingView-style earnings
markers` (plus its follow-up `187247e` and the uncommitted edits still sitting on top of
it), so the chart no longer fetches, renders, or documents stock earnings events.

## Scope decisions

- **Removed:** the `/api/stocks/earnings` route, the `earnings-events` pure helpers, the
  `useStockEarningsEvents` hook, the `EarningsEventMarkers` overlay and its ChartWorkspace
  wiring, `STOCK_EARNINGS_ENDPOINT`, the `chart-earnings-*` CSS, the `--chart-event-*`
  tokens, the unit suite and its package script, the Playwright earnings specs and their
  route mock, and the earnings design-system entry, gallery card, gallery preview, QA
  section, and architecture chapter.
- **Kept:** the scanner's `earningsDate` / `earningsNextDate` filters and columns, the
  TradingView `price_earnings_ttm` / `earnings_per_share_*` fundamentals, and the `fund-pe`
  indicator. Those belong to the screener, predate this feature, and were untouched by it.
- **Kept:** the wheel listener now attaching to `.chart-pane-stack` instead of the raw
  canvas. It is zoom-behavior code that later commits build on; only its earnings wording
  is dropped.

## Checklist

- [x] 1 · Delete the earnings-only source, route, test, and gallery files.
- [x] 2 · Unwire ChartWorkspace: imports, pane inputs, hook call, and overlay render.
- [x] 3 · Drop `STOCK_EARNINGS_ENDPOINT` and the `chart-earnings-*` CSS block.
- [x] 4 · Drop the `--chart-event-*` tokens and the gallery preview CSS block.
- [x] 5 · Remove the package.json test script and the earnings Playwright specs/mock hook.
- [x] 6 · Remove the ARCHITECTURE, DESIGN, gallery index, and design-qa sections.
- [x] 7 · Verify: grep clean, lint, typecheck, full unit suite, production build.
- [x] 8 · Verify in the running app with Playwright + devtools that stock charts render
      with no earnings markers, no `/api/stocks/earnings` request, and no console errors.
- [x] 9 · Clean artifacts, commit, push.

## Review

- Deleted the six earnings-only files: the `/api/stocks/earnings` route, `earnings-events.ts`,
  `use-stock-earnings-events.ts`, `earnings-event-markers.tsx`, `earnings-events.test.mts`, and
  the `design/gallery/components/earnings-events.html` artboard.
- Unwired ChartWorkspace back to its pre-feature shape: both imports, `earningsPaneInputs`,
  the `useStockEarningsEvents` call, and the marker branch in `renderPaneOverlays` are gone, so
  that helper is again a plain arrow returning `<PaneOverlays />`. The wheel listener still binds
  to `.chart-pane-stack`; only its earnings wording was dropped, because later zoom work builds
  on that binding and reverting it would regress unrelated behavior.
- Removed `STOCK_EARNINGS_ENDPOINT`, the 179-line `chart-earnings-*` CSS block, the six
  `--chart-event-*` declarations in `app/globals.css`, the three in `design/tokens.css`, the
  `test:earnings-events` script and its place in the `test` chain, the two Playwright earnings
  specs with their `getEarningsEvents` mock hook and route, the `earnings-event-*` design-system
  entries, the gallery card, the gallery preview CSS, the `design-qa.md` section, and the
  `## Stock Earnings Events` architecture chapter.
- Left the screener's earnings surface untouched: `earningsDate` / `earningsNextDate` filters and
  presets, the TradingView `price_earnings_ttm` and `earnings_per_share_*` fundamentals, and the
  `fund-pe` indicator. Those predate this feature and were not part of its commit.
- Verified: `pnpm -w run typecheck` and lint clean, the full `pnpm test` chain exits 0, and the
  production build succeeds with `/api/stocks/earnings` absent from the route manifest. The live
  route now 404s and the running app fires no earnings request, renders no earnings DOM, and
  resolves no `--chart-event-*` token.
- Playwright: all 11 remaining `stock-symbols.spec.ts` tests pass (13 before; the 2 earnings tests
  were removed), and `indicator-pane-sizes`, `dismiss-layer`, `drawing-timeframe-anchors`,
  `undo-redo`, and `bar-replay` pass. The one failure seen there — `undo-redo` stock navigation
  picking `MSFTUSDT` over `MSFT` — reproduces identically at `HEAD`: it is a pre-existing
  cold-`.next` race in the spec's `selectStock` helper, where the first-hit compile of
  `/api/stocks/search` lets a crypto option win the `hasText` match.
- Browser and Playwright artifacts were removed. The untracked `output/` directory is unrelated
  and left in place.

---

## MACD Divergence indicator (oscillator pane with BUY/SELL signals)

Goal: a new `MACD Divergence` indicator that stacks below the price chart like RSI or the
regular MACD, plots MACD/signal/histogram, draws the divergence connector between the two
oscillator pivots, and prints a BUY / SELL badge on the confirming pivot.

Design decisions (made from existing project patterns, no new architecture):
- One indicator belongs to exactly one pane, so the signals live in the indicator's own
  oscillator pane. The existing `macd-four-bar-divergence` already covers price-pane markers.
- Divergence is measured on the MACD line (not the histogram), so the connector lands on the
  plotted blue line and reads the way TradingView's Divergence Indicator does.
- Regular divergence only: bullish = price lower low + MACD higher low; bearish = price higher
  high + MACD lower high. Pivot rule reuses the project's Pine-equivalent asymmetric comparison.

Checklist:
- [x] Read the indicator engine, painter, legend, and settings-dialog contracts
- [x] `IndicatorSegment` type + `segments` on `IndicatorComputedSeries` (index/value connectors)
- [x] `calculateMacdDivergenceSignals` in `lib/indicators.ts` (pivot finder + divergence rules)
- [x] `macd-divergence` formula + registry definition (oscillator pane, Momentum)
- [x] Legend suffix, setting labels, colour labels for the new formula
- [x] `drawIndicatorSegments` painter + markers/segments drawn in `drawOscillatorPanes`
- [x] Pane value padding so the BUY/SELL badges are not clipped by the pane
- [x] Settings dialog: MACD length fields for the new formula
- [x] Unit tests in `tests/indicators.test.mts` against an independent reference implementation
- [x] Playwright verification of the pane, the connector, and the BUY/SELL badges
- [x] ARCHITECTURE.md update

### Review — MACD Divergence indicator

Changes:
- `app/procharts/lib/indicators.ts`: new `macd-divergence` formula and registry definition
  (oscillator pane, Momentum, `MACD Div` short name); `calculateMacdDivergenceSignals` plus the
  nullable-series `findOscillatorPivots` helper; new `IndicatorSegment` type and the `segments`
  field on `IndicatorComputedSeries`; legend suffix, setting labels and colour labels.
- `app/procharts/features/chart/lib/painters/indicators.ts`: `drawIndicatorSegments` (index→index
  connectors in value space) and `getIndicatorPaneValueBounds` (the pane's min/max, now with
  pixel-solved room for visible badge markers); `drawOscillatorPanes` draws segments and markers.
- `app/procharts/features/chart/components/ChartWorkspace.tsx`: the live indicator-pane canvas
  painter uses the shared bounds helper and draws segments + markers; the price-pane overlay loop
  draws segments too, so the new field renders on either pane kind.
- `app/procharts/features/chart/components/indicator-settings-fields.tsx`: the new formula gets the
  MACD fast/slow/signal/MA-type inputs.
- `app/procharts/tests/indicators.test.mts` and `tests/e2e/macd-divergence.spec.ts`: coverage.
- `ARCHITECTURE.md`: new `## MACD Divergence` chapter and an updated `painters/indicators.ts`
  paragraph.

What the indicator does: MACD(12,26,9) with its signal line and four-colour histogram in its own
lower pane; regular divergence measured on the MACD line against price, with a connector between
the two pivots and a BUY (green, under a pivot low) or SELL (red, over a pivot high) badge on the
confirming pivot. Inputs: pivot lookback left/right (5/5) and min/max lookback range (5/60).

Verification: `pnpm run typecheck:test`, `pnpm run lint` and the full `pnpm test` chain are clean
(115,120 indicator checks). `tests/e2e/macd-divergence.spec.ts` passes; `indicator-pane-sizes.spec.ts`
passes (16/16 with `custom-indicators.spec.ts`). Screenshots confirmed the pane, the legend values,
the connectors and both badges.

Known pre-existing flake, not caused by this work: `custom-indicators.spec.ts`'s two "shared
ProScript indicators" tests fail when the file runs as a whole because the spec never mocks
`/rest/v1/chart_layouts`, so the layout sync's 401 lands in its `runtimeErrors` assertion; each test
passes in isolation. `macd-divergence.spec.ts` mocks that route for exactly this reason.
