# Market data lake and stock data quality

How `services/market-data` stores and serves OHLCV for the Yahoo-served venues, the provider rules
that decide which bar is canonical, the repair CLIs, and how `services/data-quality` audits it.

## Scope and ownership

- The lake owns OHLCV for `stocks`, `indices`, `forex`, `commodities` and `bonds`. Crypto
  (Binance/Bybit) is not in the lake and keeps the app's direct-upstream routes.
- `fetchYahooCandles` is symbol-generic (`${YAHOO_CHART_BASE}/${encodeURIComponent(symbol)}`), so
  `EURUSD=X`, `GC=F` and `^TNX` use the same upstream with no new provider or credential.
- Alpaca is US equities only. `STOCK_SYMBOL_PATTERN` (`/^[A-Z]{1,5}(?:\.[A-Z])?$/`) rejects other
  shapes, so `getStockProviderMode` returns `'yahoo'` for them whatever the credentials (Alpaca has
  no futures, no historical fixed income, and bid/mid/ask rather than OHLC for forex).
- The app asks the lake first. The lake serves Postgres, fetches only missing head/tail ranges
  upstream, persists them, and grows into a full archive. A lake outage is an application error;
  nothing bypasses the lake with an unpersisted provider row.

## Schema

`infra/supabase/migrations/`, applied by `infra/supabase/scripts/supabase.sh migrate`. RLS on,
`service_role` only.

- `market_candles` (006): PK `(venue, symbol, interval, time)`, upsert-on-conflict so restated
  tails self-repair. Venue CHECK from 006, widened to the five venues by 026. Integrity CHECKs
  (013): finite OHLC, positive OHLC, non-negative volume, valid high/low envelope; 026 exempts
  `commodities`/`bonds` from positivity (negative crude and zero bill yields are real).
  `source_provider` (017): `legacy|external|yahoo|alpaca_sip`.
- `market_candles_quarantine` (013): immutable originals removed by integrity enforcement plus
  provider-repair status. It holds some valid prints (CL=F 2020-04-20, `^IRX`); restoring them is
  an open todo.md item.
- `market_fetch_windows` (006; `provider` 007; claim leases 016): provider-keyed certified-coverage
  log with cooldown (one upstream cannot suppress another), plus token-owned live leases.
- `market_ingestion_state` (006; tail progress 007): resumable bounds, provider-tagged tail
  progress, a bounded no-data retry marker.
- `market_candle_revisions` (018), `market_series_revisions` (037): revisions bumped by
  statement-level triggers on insert, rewrite and delete.
- 023/024: one `1w`/`1M` row per period; 024 is the partial unique index
  `market_candles_calendar_period_unique`, bucketed by UTC. 025: intraday live-quote cleanup. 029:
  stock adjustment epochs, in history but unused at runtime. 038: `market_sessions`.
- 026 limits the scanner-refresh enqueue triggers to `stocks` and `indices`.

## Service and HTTP API

Node 22 + TypeScript on `node:http` with no web framework. Runtime dependencies: `pg`, plus
`pdfkit` and `dejavu-fonts-ttf` for backtest PDF export. `tsc` builds the image; local dev and
tests use `node --experimental-strip-types`.

- `GET /live` (dependency-free) and `GET /health` (database- and compiler-aware).
- `GET /candles?venue&symbol&interval&limit&endTime&startTime&refreshTail`: oldest-first
  `[ms,o,h,l,c,v]` tuples (the app's `/api/stocks` shape) with `X-Market-Data-Source:
  db|mixed|upstream`, `X-Market-Data-Refresh: not-requested|fresh|degraded` (a cross-deploy token
  set, see Refresh verdicts), `x-market-data-tail-state` and `x-market-data-bars`.
- `POST /ingest` for external producers; an invalid batch gets 400. A nonempty ingest clears a
  stale unsupported marker, but its unproven extrema never move the certified resumable anchor.
- `POST /candles/batch/v2`: at most 200 symbols, 500 bars, 50,000 symbol x bar rows. A
  regular-session settlement cutoff keeps Yahoo forming rows from becoming "signal now"; tails come
  back in request order. `asOf` is diagnostic (best-covered real `latestTime`, newest on a tie)
  and never truncates newer minority tails. `POST /candles/batch` keeps the original cohort query
  plus an indexed `limit`-row read ending at its `asOf`, for older apps during service-first
  deploys.
- Both batch routes are read-only (never replace stale history with a provider result),
  private/no-store, run at most four distinct reads, share one promise per identical versioned
  read, and answer excess work with a retryable 429.

## Candle validation boundary

One validator: positive safe-integer timestamp, finite OHLC (positive unless
`venueAllowsNonPositivePrices`), finite non-negative volume, valid envelope. Gap-fill and backfill
drop bad bars individually with a logged reason and keep neighbours; `upsertCandles` asserts the
same rules as the final boundary; the 013 CHECKs mirror them. Zero volume is valid. Rejected bars
become gaps; prices are never fabricated or clamped.

## Gap-fill and live tail refresh (`services/market-data/src/gapfill.ts`)

- Coverage is boundary-based (head/tail against the window), never interior density, so weekends
  do not cause refetch loops. A tail is stale after `min(intervalMs, TAIL_STALE_CAP_MS)`.
- A missing range is fetched (unless a recent fetch-window row for the configured provider covers
  it), upserted, re-read and returned. The log records the provider's certified coverage, not the
  request. Writes widen the single contiguous `market_ingestion_state` anchor only when coverage
  connects; disjoint clusters stay cached without moving resumable progress.
- `refreshTail=true` re-fetches a rolling correction window that spans the stored maximum: at
  least SIP delay + one candle + polling jitter, and eight calendar days for daily bars.
- Live refreshes claim one `market_fetch_windows` lease per series per ten-second bucket.
  Populated series use a stable sentinel window identity; empty-series bootstraps use stable
  negative identities from the explicit start or implicit limit, so a narrow request cannot
  suppress a wider one and the table does not grow every bucket.
- Completing or releasing needs the claim's unique token; both are owner-conditional and never
  delete evidence. A release clears the bucket for an immediate retry; the 20 s lease
  (`tailRefreshLeaseMs`) lets a later owner recover from a dead worker.
- Zero-bar live evidence suppresses repeats only for its bucket, and `waitForClaimedBootstrap`
  waiters use the same horizon. Historical evidence keeps a one-hour cooldown.
- A live provider operation is capped at 8 s, below the relay cadence. The response is always a
  final Postgres re-read after any upsert, even when a post-upsert metadata write fails.

### Refresh verdicts

- `degraded`: a failed range, or one failed leg of a Yahoo/SIP hybrid. Never `fresh`.
- `fresh-unverified`: completed without a single bar. On the live tail an empty answer means
  upstream stopped serving the series (a delisted symbol, whose stored rows stay the complete
  series), never "market closed", because the window spans the stored maximum.
- `deferred`: another request held the claim, so no upstream call happened. It outranks the empty
  reading. It exists because the bucket and the SSE poll are both 10 s, so ordinary `/api/stocks`
  reads routinely lose the claim.
- The receipt: when two or more relays chart one series (Kubernetes app replicas, or both
  blue-green slots during the drain), poll phases are stable, so the same relay loses the claim
  every bucket and never observes an empty answer. On a deferred refresh of a populated series
  `getLakeCandles` therefore asks `wasWindowFetchedRecentlyWithBars` about the shared `(0, 0)`
  claim; no bar obtained in three buckets (`3 × tailRefreshBucketMs`) reports `fresh-unverified`.
  It must test bars, not completions: `wasWindowFetchedRecently` has no `bars` predicate and reads
  an outage's zero-row completion as a fetch. An empty-series bootstrap keeps `deferred`.
- A deferred read of a populated series polls `isFetchWindowClaimHeld` every 50 ms, bounded by
  `liveTailFetchTimeoutMs` and the request signal, before re-reading; otherwise the chart's opening
  read could serve the bar the owner is replacing. A failed owner releases; a timeout serves
  stored rows. A killed owner holds the claim until the 20 s lease expires, and meanwhile each
  waiter spends up to 8 s before serving the stored rows it would otherwise have served at once.
- `X-Market-Data-Refresh` collapses `fresh-unverified` and `deferred` onto `fresh` because the
  separately deployed app coerces unknown tokens to `degraded`. `x-market-data-tail-state` carries
  the precise state; `/api/stocks` echoes it and omits it when an older lake sends none.
- The app re-dates a confirmation only when `lakeTailRefreshWasProven` accepts the verdict
  ([chart-data-loading.md](chart-data-loading.md#stock-current-tail-route-apistocks)).

## Upstream adapters (`services/market-data/src/upstream/stocks.ts`)

Ported from `app/procharts/app/api/stocks/_lib.ts`; the duplication keeps the lake independently
deployable. Transient connection, body, 429 and 5xx failures get up to three attempts.

### Yahoo

- 4h/8h/12h aggregate the 60m feed. Retention (`YAHOO_MAX_LOOKBACK_MS`) and span
  (`YAHOO_MAX_REQUEST_SPAN_MS`) differ: 1m keeps ~30 days in 7-day pages, 5m/15m/30m 60 days,
  1h-derived ~730 days, daily and up uncapped. A six-hour margin stays inside Yahoo's now-relative
  caps; expired windows return exhausted without a 422; out-of-range ticks are filtered.
- A live weekly/monthly partition stamped seconds past the frozen `period2` survives until period
  canonicalization, whose key stays inside the caller's range.
- Only canonical empty forms mean exhaustion: an explicit no-data error, `timestamp: null`/`[]`
  with an empty quote, or the pre-listing shape (`meta`, empty `indicators.quote[0]`, no
  `timestamp`). They give a successful empty page and cache the coverage. A missing timestamp
  beside price arrays, or a missing quote payload, throws.
- Results carry the actual provider and proven wall-clock coverage, so a retention-clamped Yahoo
  fallback cannot pass as contiguous Alpaca history.

### Alpaca SIP

- US `1m`-`12h` and `1d` use `feed=sip`, `adjustment=split,spin-off` (cash dividends excluded).
  IEX is never canonical (one exchange). Split-only adjustment leaves spikes at spin-offs (HON
  2021-06-02 at 461.48 against 228.08), so spin-offs must accompany splits.
- Pagination overshoot narrows coverage to the earliest retained candle.
- Live ranges merge whole candles: Yahoo owns forming rows; an Alpaca row replaces the tuple only
  once its close is at least `ALPACA_SIP_DELAY_MS` (15 min) old. Intraday rows are checked against
  the authenticated trading calendar, so pre/post and post-early-close rows never enter.
- `1h`-`12h` use `30Min` source bars: hourly rows from the 09:30 New York open, then
  Yahoo-compatible UTC-floor keys for higher intervals. A partial final bucket settles 15 minutes
  after the actual close.
- Daily SIP keys normalize from New York midnight to the 09:30 session-open key (stable across
  DST). Daily history before `ALPACA_DAILY_CANONICAL_HISTORY_START_MS` (2020-07-27) stays Yahoo.
- Providers can differ on ordinary history; no client-side jump filter alters data.

### Provenance ranking

Rows keep their whole-row source through validation, dedupe, repair and persistence. The upsert
ranks `alpaca_sip` > `yahoo` > `legacy` > `external`, allows settled same-source restatements, and
never lets a Yahoo fallback downgrade a settled SIP row. Exception: a Yahoo restatement of a
stored Yahoo row of a US stock's intraday interval keeps the larger volume, because for NYSE and
NYSE Arca listings Yahoo re-serves the minute 15 minutes back with volume zeroed (and every bucket
holding it). SIP still replaces the row when settled. The auditor reads provenance through
`selectRangeSourcedCandles` and applies the same rule.

### Dot-form keys

The lake stores keys as spelled. Class shares and units exist as `BRK.B`/`AAC.U` (directory,
fundamentals, data-quality discovery, chart seeds) and as `BRK-B` (the nightly NASDAQ Trader
sweep). Alpaca serves the dot form up to 1d; Yahoo answers it `Not Found`. On a symbol-level
`Not Found` for `^[A-Z]{1,5}\.[A-Z]$`, `fetchYahooCandles` retries once as `X-Y` (`X-UN` for
units) and caches the spelling per process; stored keys and real suffixes (`LI.V`, `VOD.L`) are
unchanged. The two keys stay separate scanner rows (only the dot key joins fundamentals).
`fetchYahooChartData` in `app/procharts/app/api/stocks/_lib.ts` applies the same retry. Warrants
and rights get no 1w/1M: Yahoo has no history and Alpaca no weekly timeframe here.

## SIP daily bad prints (`verifySipDailyCandles`)

A SIP `1Day` bar can carry an extreme its own intraday bars never reach (SPY 2026-02-02 low
69.005). SIP extremes outside the 30-minute bars are mostly real auction prints, and Yahoo is poor
on thin names, so neither reference decides alone.

- `resolveSipDailyExtremeClaims` refuses a settled extreme only when Yahoo and SIP's 30-minute
  bars both miss it by more than 1%. Yahoo is scaled onto SIP's basis by the ratio of closes
  (SIP also removes spin-offs). The 30-minute reach includes the bar's open and close.
- A refused extreme is clamped to SIP's intraday reach, so the row stays one provider's. Only
  disputed sessions cost the 30-minute request; settled verdicts are cached per process.
- Best effort: if Yahoo is unreadable, SIP passes unchecked and the result is degraded; a failed
  30-minute request serves Yahoo's whole row; a live deadline keeps Yahoo's result.
- `unclampedSipDaily` (`upsertCandlesWithExecutor`, `services/market-data/src/db.ts`) keeps a
  repair: a same-source SIP daily update with equal open, close and volume and only wider extremes
  is not applied. Adjustments move every price, so they pass. `repair-adjustments` and the audit
  treat such a row as holding the provider's bar.
- Left as sent: prints SIP's intraday bars also carry (reported as `provider_disagreement`),
  sessions Yahoo lacks, and bad opens or closes (the consistency sweep reports those).
- Gotcha: the data-quality candle audit fetches through this same provider path, so a bad bar the
  path accepts compares equal to itself and reads `healthy`. Anything this check does not refuse
  (bad opens and closes, prints SIP's intraday bars also carry) still reads `healthy` to the
  audit; the provider-free consistency sweep reports some of those.

## Yahoo intraday live quotes

- Active Yahoo `1m`/`5m`/`15m`/`30m`/`60m` payloads end with an extra flat, zero-volume quote keyed
  at `meta.regularMarketTime`, the last-trade clock rather than a bucket start. Kept, each ~10 s
  poll would add a new `(venue, symbol, interval, time)` key whose flat row displaces real history
  and feeds false samples to indicators, alerts, scans, backtests, exports and MCP.
- `omitYahooIntradayLiveQuote` drops the terminal row only when it is flat with `volume === 0` and
  is keyed exactly at `regularMarketTime` (`omitYahooTerminalLiveQuote`) or, once the quote clock
  has passed it, exactly at a declared regular-session end outside every session (the quote clock
  then shows a later closing trade). Session ends come from historical `tradingPeriods` when
  `currentTradingPeriod` already describes the next day. The two checks are separate and both
  apply; flat zero-volume rows matching neither, in-session rows included, are kept.
  `repair-terminal-quotes` removes stored session-end rows (see Repair CLIs).
- **Read filter** (`canonicalCandlePredicate`, `services/market-data/src/db.ts`). Stored rows lack
  the response metadata, so every persisted-candle selector for `1m`-`1h`
  (`LEGACY_YAHOO_INTRADAY_INTERVAL_MS`) learns the phases of non-flat Yahoo/legacy rows in the full
  series and hides only flat zero-volume Yahoo/legacy rows outside them. It fails open when the
  series has no non-flat Yahoo/legacy row, and a flat row on a known phase stays visible even
  beside a proven artifact, because its provenance is ambiguous. It runs before ordering and
  pagination, has no over-read cap, never classifies `external` or `alpaca_sip`, and covers
  charts, bounds, scans, backtests, exports and service consumers. For `1d`, `1w` and `1M` the
  predicate is `true`.
- **Migration 025** applies the same off-phase rule to stored `1m`-`1h` rows, copying each deletion
  with its reason to `market_candles_intraday_quote_audit`. Ambiguous `poll_cluster` rows are
  restored and never freshly deleted; restores are conflict-safe. It scans only the flat-zero
  candidates and their series by PK prefix, under a 5 s lock timeout, 10 min statement timeout and
  an idle-transaction timeout, and runs only after the canonicalizing service passes readiness.

## Yahoo daily keying

`parseYahooCandles` applies these to `1d` in order: `omitYahooTerminalLiveQuote`,
`realignYahooDailyLiveQuote`, the weekend filter, `omitYahooNextSessionDailyRow`. Stored daily
rows have no read-side filter; they depend on this chain and on `repair-daily`.

- **Terminal live quote.** The intraday test (flat, `volume === 0`, keyed exactly at
  `regularMarketTime`) runs defensively; Yahoo's `1d` is not observed to emit that row. It must run
  before the realign, which would otherwise re-key the quote onto the session open, where it is
  indistinguishable from a real untraded session. Yahoo publishes those as flat zero-volume rows
  at the open, and no repair may delete them.
- **Realign.** While a session is open Yahoo can key the forming day (real OHLCV) at
  `regularMarketTime`. `realignYahooDailyLiveQuote` re-keys it to
  `currentTradingPeriod.regular.start`, failing closed on missing or inconsistent metadata (DST
  edges). On an existing key: original open, envelope, latest close, max volume.
- **Earlier-session quote row.** New York's period rolls at local midnight and thin names are
  served as one row at their last print, so the period can be later than the row. An
  `America/New_York` listing whose period opens at 09:30 gets the row at 09:30 on its own New York
  date; anything else is dropped (FX weekend ticks; futures key special days at 09:30, so no key is
  provable without a calendar).
- Yahoo keys by window: a single-session window gets the quote-clock key until its evening
  restatement (~01:20Z), a multi-session window gets the open. The nightly sweep's window is
  single-session on Mondays, after holidays, and when `tail_cursor - 1d` skips a session.
- **No New York weekend bars.** `isWeekendKeyForNewYorkListing` drops a `1d` row on a New York
  Saturday or Sunday when `exchangeTimezoneName` is `America/New_York`;
  `recoverFormingDailyCandle` skips such periods. Futures reopen Sunday 18:00 for Monday while
  Yahoo's period still describes the New York day (04:00Z-03:59Z), so Monday's forming row can
  reach the Sunday key through the period-start key, the realign, or the minute rebuild of a null
  placeholder; the filter covers all three. Yahoo re-keys the session on Monday, so nothing is
  lost. New York only: Tadawul trades Sunday to Thursday.
- **No next-session evening rows.** `isNextSessionTimeForNewYorkPeriod` is true when a New York
  period starts at midnight and the quote clock is at or past 18:00 New York that date (stock and
  index periods start at 09:30). `omitYahooNextSessionDailyRow` then drops the terminal row at the
  period start. `repair-evening-daily` restores rows stored that way. The Sunday and evening rules
  rest on weekday payloads; a Sunday-evening payload is not captured yet (todo.md).

## Forming daily bar recovery (`recoverFormingDailyCandle`)

- Yahoo publishes the running session as a null-filled placeholder that `parseYahooCandles`
  drops, so without recovery the last candle at the bell is yesterday's. Recovery folds Yahoo's
  own 1m bars into the row keyed at `currentTradingPeriod.regular.start`, from candles only
  (`meta` has no open). Volume is a floor; the provider row corrects it.
- It also rebuilds a session row with invalid OHLCV (open above high), replacing only that row.
  Invalid minute OHLCV fails recovery; a failure, or an invalid row with no usable minutes, marks
  the result degraded so the old tail is not confirmed fresh.
- It runs only while the session is open and the caller's window wants that key. No prints means
  no bar. The filled daily row, and later the settled SIP row, supersede it.
- The venue's positivity policy is passed into recovery and persistence. No ticker allowlist.
  Tests cover MCD, AAPL, NVDA, STRL, BRK-B, 7203.T, 9988.HK and a synthetic index. Bounded by
  `FORMING_CANDLE_RECOVERY_TIMEOUT_MS` (2.5 s). Evidence:
  `docs/verification/opening-bell-candle-audit.md`.

## Weekly and monthly candles

### Sources

- Base: Yahoo `1wk`/`1mo`, calendar-canonicalized (Alpaca has no weekly or monthly timeframe).
- Why SIP rebuilds: Yahoo's period bar can be wrong while its dailies are right (SPY, QQQ, IWM, XLE
  and UVXY open the week of 2024-09-02 at an unadjusted 2024-08-29 close), or inherit a bad Yahoo
  daily. Yahoo keeps serving both, so a refetch or a Yahoo-path repair fixes neither.
- Settled periods of a New York stock with Alpaca access are rebuilt from SIP dailies
  (`rebuildSettledPeriodsFromSip`, `rebuildSettledPeriodCandles`), fetched through
  `fetchStockCandlesWithProvider(symbol, '1d', ...)`, the same path and bad-print check as the
  lake's 1d rows: first open, max high, min low, last close, summed volume.
- Yahoo's bar stays for: periods before 2020-07-27 and July 2020; the forming New York period; a
  period not covered whole or with a non-SIP day; a period with a session Yahoo's
  `referenceCandles` holds and SIP lacks (an untraded day 1D keeps as Yahoo's flat row); symbols
  without Alpaca access; non-New-York listings with a US-shaped key (`VOD.L`).
- A period holding a session the SIP check disputes beyond 1% plus a cent (Yahoo quotes whole
  cents) also keeps Yahoo's bar, whatever the verdict: there the SIP day is the suspect (busted
  opening trades that SIP's own 30-minute bars confirm), and a rebuild would copy a wrong 1D into
  a right 1W and silence the consistency sweep.
- The daily request for a period ends at 15:00 UTC on its last date (`periodDailyEnd`), so it
  counts as settled right after New York midnight.
- A rebuilt bar is keyed at New York midnight of the first date (Yahoo's US key, immune to Yahoo
  anchoring weeks on another weekday when a request starts near January 1) and stored as
  `alpaca_sip`, so a later Yahoo row for the period is rejected.
- A degraded, failed or timed-out daily request rebuilds nothing and marks the result degraded;
  stored rebuilt bars stand. The leg runs after the period request and forming recovery with the
  caller's remaining `timeoutMs` (8 s live tail, 12 s audit, per request for backfill) less 0.5 s,
  and is skipped under 1 s, so a slow Alpaca leg costs the rebuild, never Yahoo's forming bar.
- Cost per 1W/1M live-tail poll or audit: Alpaca calendar and 1Day bars plus Yahoo's 1d reference,
  and a 30-minute request per disputed session. The tail re-derives three or four settled periods
  each poll. During an Alpaca outage 1W/1M tails are degraded, like 1D.
- Stored history converges as data-quality history mode re-walks each stock 1w/1M series every
  `DATA_QUALITY_HISTORY_RECHECK_MS`.

### Canonicalization (`canonicalizePeriodCandles`)

- Yahoo returns a forming period as the settled part keyed at the period open plus a row at
  `regularMarketTime`; without the collapse every poll would add a key.
- Two levels: the last snapshot per exchange-local day wins (snapshots are cumulative), then days
  merge across the exchange's calendar period (days add). Zone from `meta.exchangeTimezoneName`,
  UTC when absent. The bar keeps the group's earliest provider timestamp, so settled history is
  never re-keyed. Periods anchor to Monday or the 1st, never `floor(time / INTERVAL_MS)`.
- A null-OHLC row at the native period start keeps its raw timestamp as the anchor; OHLCV comes
  only from valid rows.
- `getLakeCandles` re-applies the collapse on read, over-reading first, because `POST /ingest`
  accepts arbitrary timestamps.

### East of UTC and the UTC period index

- An eastern exchange's midnight falls on the previous UTC day; grouping by exchange calendar
  keeps anchor and live row together. Index 024 still buckets by UTC, so when `upsertCandles`
  writes a Yahoo row keyed on its UTC period's last day, it deletes the series' rows in the next
  UTC period except on that period's last day. `stocks` is excluded (no eastern anchors; a thin
  symbol keyed at its last trade can land on a month's last day).
- The same "key plus one day" test (non-stocks) marks an eastern anchor as forming for the upsert
  merge and the auditor.
- Gap: zones at UTC+0/UTC+1 (London, Dublin, Lisbon) put two of their periods in one UTC period at
  the spring switch; they fold into the earlier key (March absorbs April, the last GMT week
  absorbs the first BST week) and are treated as settled while forming: replaced outright on every
  write, and a tail audit that sees the close move reports `repaired`. The fix is index 024
  bucketing by exchange calendar (todo.md).

### Persistence rules (`upsertCandles`, `1w`/`1M`)

- Stale in-period rows are deleted so a moved key restates instead of doubling. Delete and insert
  share one transaction and a per-series advisory lock.
- Under the lock each incoming row is classified against stored rows in its period. A row is
  rejected only for a lower-ranked provider or a later key inside the current Yahoo week/month.
  Rejected ordinals leave both arrays so the rest persists; the rejection count reports only those
  cases.
- Forming fields merge instead: high and volume take the larger, low the smaller, open and close
  the latest. High, low and volume converge whatever order concurrent writes complete in; open and
  close belong to whichever accepted write the lock serializes last, and a refused later-keyed or
  lower-ranked candle changes nothing. Rejecting on a regressive-looking field would freeze the
  forming bar for the period (Yahoo restates opens), and gating close on volume fails the same way
  because the collapse sums days.
- The merge applies to an exact key; an earlier period-open key replaces a later-keyed stored row
  through the stale-key delete. The change guard compares merged values, so a poorer snapshot is
  not a write and fires no triggers. The auditor's reread is one-sided: stored high, low and
  volume that contain the provider's verify.
- Historical Yahoo corrections are unrestricted. Callers inside a transaction (quarantine
  restoration) use the in-transaction entry point. Migration 023 records only the duplicate set it
  found, so ledgerless replays cannot delete a later-restored candle.

### Forming period recovery (`recoverFormingPeriodCandles`)

Yahoo serves the running week or month as a null placeholder too. Recovery runs only when today's
exchange-day row is missing, the session is open, and the quote clock shows a print in it
(`regularMarketVolume` carries the last session forward). It fetches Yahoo `1d` for the period
(with daily recovery), replaces the period's rows with those days, and lets the canonicalizer key
them at Yahoo's anchor (or the first session open). One 2.5 s deadline; a failure costs only the
forming bar.

## Repair CLIs

Defaults differ. `repair-adjustments`, `repair-weekend-daily`, `repair-evening-daily` and
`repair-terminal-quotes` only print a plan unless `--apply`. `repair-daily` and `repair-period`
write unless `--dry-run`. `repair-quarantined` has no dry-run mode and always writes. The runtime
image has only `dist/`: run `node dist/services/market-data/src/<name>.js`. Runbook:
`services/market-data/README.md`.

- `repair-candle-adjustments` (`repair-adjustments`): re-fetches stored SIP keys after an
  adjustment-policy fix; `--symbols=`, `--intervals=` narrow it. `--apply` requires
  `--audit-file=PATH`, which it creates exclusively, fsyncing original tuples first. Keyset pages
  and bounded windows avoid the 10,000-bar cap. Only valid SIP tuples at exact stored keys qualify;
  updates compare original OHLCV and provider and never insert or delete. Misses and conflicts exit
  nonzero. Deploy the corrected provider first.
- `repair-daily-candles` (`repair-daily`, `--venue=V`): re-keys daily rows off the session phase.
  Yahoo/legacy phases vote; `alpaca_sip` phases are the only anchors when present; other external
  rows neither vote nor mutate. Orphans merge (open, envelope, latest close, max volume); a
  volume-bearing twin replaces its day's flat Yahoo placeholder. Commodities and bonds keep the
  nearer-neighbour projection.
- `repair-daily` fails closed per series: ambiguous Yahoo-only models (ties, weak pluralities) are
  skipped; repeated off-canonical non-hour phases are mutable only when every occurrence has a
  canonical twin, else the series is skipped as a possible real schedule; a one-hour sibling is
  canonical only with repeated, newest-tail or SIP evidence; a lone same-day twin is deleted only
  when its canonical key exists; an unoccupied seasonal singleton is never re-keyed. The scan is
  uncapped and reports a `skipped` total, so zero planned mutations is not read as a clean lake.
  Apply locks the table, replans each series in its transaction, and reports the locked plan, not
  the earlier preview.
- `repair-daily` deletes forex orphans and never re-keys them: Yahoo keys FX only at London
  midnight Monday-Friday. A per-series weekday calendar was rejected because the lake's one stray
  DX-Y.NYB Sunday row would teach it a phantom Sunday. Ingest keys the current session's quote row
  at the period start and drops an earlier session's, so weekday quote rows do not become orphans.
- `repair-weekend-daily-candles` (`repair-weekend-daily`): deletes stored New York weekend `1d`
  rows after re-proving each against Yahoo (no valued row at the key, valued rows either side).
- `repair-evening-daily-candles` (`repair-evening-daily`, `--venue=V`): restores a weekday
  New-York-midnight `1d` row holding the next session's evening where Yahoo serves that day absent
  or null (GC=F 2026-09-28). It requires the row to be a prefix of the settled next session and one
  futures contract within twelve months (GCZ26.CMX) to have a valid row at the key and equal the
  continuous series on the nearest valued rows either side; it writes the contract's daily row.
  Under `stocks` only `=F` symbols are read.
- `repair-period-candles` (`repair-period`): refetches the `1w`/`1M` periods migration 023 touched,
  from its audit table, and lets `canonicalizePeriodCandles` rebuild each bar.
- `repair-quarantined-candles` (`repair-quarantined`): restores an unresolved 013 key only from a
  valid provider bar at the exact key, recording every attempt; anything else stays an unresolved
  gap.
- `repair-terminal-quotes`: deletes stored Yahoo session-end rows (see Yahoo intraday live quotes)
  against an authoritative US calendar. Only Yahoo/legacy native intraday rows (`1m`-`1h`) on
  confirmed US exchanges qualify, and only at an exact Alpaca calendar close outside all regular
  sessions; `--symbols=` narrows it. `--apply` requires a new `--audit-file=PATH`, which gets each
  row's full tuple and microsecond ingestion time before its conditional delete. Numerics compare
  as `float8send` bytes, so session text precision cannot raise false concurrency conflicts; a text
  or numeric comparison would bring back spurious conflict skips. Concurrent rewrites are
  preserved, and delete triggers advance source revisions and queue snapshot refreshes.

Stored-data caveats:

- Correctly keyed legacy daily rows can hold old forming-session OHLCV. Tail correction revisits
  only eight days; repair must re-fetch full tuples through canonical persistence
  (`docs/qa/daily-candle-divergence-2026-09-06.md`).
- There is no symbol-wide adjustment gate: it would make daily charts wait on every interval's
  repair. A replacement must prove cold-rollout chart availability and scanner/backtest coverage
  (`docs/qa/stock-chart-recovery-2026-09-08.md`).

## App integration

- The app's lake client, the `/api/stocks` route with its Redis snapshot envelope, and the SSE
  relay are in [chart-data-loading.md](chart-data-loading.md#stock-current-tail-route-apistocks).
- `lakeVenueForSymbol` (`app/procharts/lib/market-data.ts`): seed catalog
  (`app/procharts/lib/marketCatalog.ts`) first, then `^` means `indices`, else `stocks`. Shape
  cannot decide (`GC=F` commodities, `ZN=F` bonds, `DX-Y.NYB`). Deriving it from the symbol keeps
  the route, SSE stream, MCP bridge and Redis snapshot cache on one partition.

## Configuration

- Lake: `LIVE_TAIL_FETCH_TIMEOUT_MS` (default and max 8,000), `TAIL_REFRESH_BUCKET_MS` (default and
  max 10,000), `TAIL_REFRESH_LEASE_MS` (20,000), `TAIL_STALE_CAP_MS` (4 h). SIP credentials:
  `ALPACA_API_KEY`/`ALPACA_API_KEY_ID` and `ALPACA_SECRET_KEY`/`ALPACA_API_SECRET_KEY`.
- App: `MARKET_DATA_URL`, `MARKET_DATA_TIMEOUT_MS`.

## Backfill and scheduled maintenance

- `services/market-data/src/backfill.ts`: `--symbols` or a validated `--symbols-file`; walks
  five-year windows back from `--to` toward `--from`, refreshes the tail forward on reruns, resumes
  from `market_ingestion_state`. It writes through `upsertCandles` directly against Postgres, not
  through `/ingest`, so the same validation and provenance rules apply. Empty Yahoo suffixes cache
  the certified range for 30 days. A non-contiguous tail cursor retries from `newest_time`; a
  contiguous one advances through certified no-trade windows. Only a default full-history probe
  writes the 24-hour unsupported marker. Connectivity and schema are checked before the loop;
  database errors are fatal.
- `--tail-only=1` (`TAIL_ONLY=1`) never enters the older-history loop: an existing series gets at
  most the configured recent-tail windows (`MAX_WINDOWS`), a new series one window of at most 500
  bars.
- `backfillSeries` reads the clock only through an injectable `now`, because retention is measured
  back from the present (`clampStockHistoryStart`). Backfill tests must pin `now` or they stop
  testing their case as time passes.
- `services/market-data/scripts/fetch-us-symbols.mjs` writes the NASDAQ Trader directory in Yahoo
  spelling atomically. `services/market-data/scripts/backfill-us-market.sh` is the `flock`ed,
  resumable runner: `VENUE`, `INTERVALS` (all 11, sequential), `REFRESH=0|1`, `TAIL_ONLY`,
  `MAX_WINDOWS`, `MIN_FREE_GB`, `USE_ALPACA=1` (credentials from `PROCHARTS_ENV_FILE`). Exit 0
  complete, 10 partial series failures, other statuses fatal (a build status 10 maps to 2).
- `BUILD_IMAGE=0` reuses the image a successful deployment produced, which avoids daily build-cache
  growth on the VM. It uses `MARKET_DATA_IMAGE` or the running lake container's image and refuses
  to run without one, since the compose default `procharting-market-data:local` can be stale.
  Production pins an immutable GHCR `sha-` tag.
- Universe intraday runs need `ALLOW_LARGE_BACKFILL=1` and a disk preflight (~12,700 symbols).
  Universe-wide intraday, weekly and monthly maintenance needs a capacity-approved producer.
- `.github/workflows/market-data-daily-tail.yml` ("Maintain Daily Market Data") is the only
  scheduled candle sweep: `1d` at 21:30 UTC weekdays (after 16:15 New York settlement),
  `TAIL_ONLY=1`, `MAX_WINDOWS=1`, `BUILD_IMAGE=0`, `USE_ALPACA=0`, 2 GiB disk floor, the deploy
  concurrency group, 360 min. It loops `stocks`, `forex`, `commodities`, `bonds` (not `indices`).
  Status 10 is partial and does not fail the job (warrants, units and rights Yahoo cannot serve
  keep stocks at 10); fatal statuses do.
- It then runs `services/market-data/scripts/audit-tail-freshness.sh`, which ranks bellwethers
  against the newest bar any of them holds and fails at two sessions behind or a newest bar older
  than five days, since the sweep can log success while large caps miss the last bar.
- Otherwise freshness is request-driven (gap-fill on open, the relay every 10 s) plus the
  data-quality auditor's cadence.

## Data-quality service (`services/data-quality`)

Private worker on port 8095: liveness, health, `/status`, issue history, Prometheus metrics, JSON
logs. The VM and Kubernetes release paths both deploy and validate it. Config and rollback:
`services/data-quality/README.md`. Diagnosing a gap or scanner readiness message:
`docs/runbooks/data-quality.md`.

### Candle audits

- Migration 037: series revisions, scanner `source_revision`, token-owned jobs, incident history,
  maintenance leases, GitHub mappings. Triggers precede the inventory bootstrap; the scanner reads
  the revision before the candles, so a racing write leaves its snapshot detectably stale. The
  bootstrap seeds revision 0 (what an absent row reads as); seeding 1 would restate every
  snapshot.
- The catalogue seeds `1d`, `1w`, `1M` for the five venues; shorter intervals only where the
  series exists, unless `DATA_QUALITY_ALLOW_LARGE_BACKFILL=1`. Discovery retires jobs for absent
  series and commits keyset pages of 100 instruments separately (at most 2,200 jobs for eleven
  intervals), so a statement timeout cannot roll back the whole inventory.
- After a productive discovery batch a worker yields at least 5 s and four times the preceding
  database time; conflict-only pages skip the pause. Pacing is per process. Workers stay abortable
  while waiting and committed batches survive shutdown. Overlapping expired discovery leases stay
  idempotent through the job primary key; there is no lease renewal.
- Bounded provider windows compare OHLCV exactly. Each audit transaction sets `SET LOCAL
  extra_float_digits = 3`, because Supabase may otherwise return only 15 significant digits and
  an exactly matching stored value would read as a discrepancy.
- Confirmed discrepancies go through canonical persistence and are reread; revision fencing
  rejects a stale audit. Forming-bar changes are not incidents. Failures keep cursors and back
  off; provider absence is not proof of completeness. Crypto is not covered, and the worker does
  not derive the scanner's two-hour snapshots.
- Recent `market_fetch_windows` claims promote matching tail jobs (bigint ms cutoff matching the
  index), and two of every four turns try active jobs first. `prioritizeActiveSeries` stops
  promoting a job once its attempts exceed `PRIORITY_MAX_ATTEMPTS` (3).
- `/status` reports measured sweep age per mode and interval (null while any series is unreached);
  recheck intervals are floors, not freshness guarantees. Each task owns its incident state;
  diagnostics keep SQLSTATE but no raw queries. An optional secret enables grouped GitHub issues
  (dedupe, recovery close, recurrence reopen); tokens never reach the browser.

### Session census (migration 038)

`market_sessions` counts symbols holding a bar at each recent daily time per venue. A series absent
from a time its venue shares (three symbols and half the window's peak), or whose coverage stopped
while the venue traded, joins the priority lane; the census never records a gap. Daily only,
within the tail lane's reach, not re-promoted inside the recheck interval. A complete series has
its next check deferred, capped by `DATA_QUALITY_UNSUSPECTED_FLOOR_MS`, because the census sees
missing bars, not wrong values. Its `(venue, interval, time desc)` index is built out of band (a
concurrent build outlasts a deploy and a cancelled one stays invalid); the migration drops an
invalid leftover and the census refuses to run without a valid index.

### Scanner audits

Check Auto Trend Lines and S/R Vol completion, source revisions, missing snapshots, algorithms and
fundamentals over series whose revision moved, plus a whole-inventory pass on its own lease (only
it can prove recovery). Repairs insert missing queue entries without resetting leases. Trend-line
settings up to 15,000 bars fit the 15,100-bar snapshot budget. All eleven intervals are maintained.
See [scanner-engine.md](scanner-engine.md).

### Lake consistency sweep (`services/data-quality/src/lake-consistency.ts`)

Provider-free, report-only, daily over every stock series: `period_extreme_mismatch` (1w/1M
extremes against daily bars, 5%), `period_close_mismatch` (an adjustment-basis step or a missing
last session, shown by `sessions` and `lastDailyTime`), `duplicate_daily_session`. A period is
compared only when daily history covers it from day one and has a later session. Period keys are
read one hour later so New York-midnight and last-trade keys land in their period. One-hour lease;
the cadence is booked only on completion. Repairs come from audit windows or
`repair-adjustments --symbols=... --intervals=1d`.

### Daily quote baseline and integrity

- `/api/stocks/snapshots` takes the regular price and explicit `meta.previousClose` from one hourly
  response; `chartPreviousClose` belongs to the history window and must not supply a daily return.
  Daily provenance is fetched in parallel over five days; its failure only removes provenance,
  while a missing official baseline fails the symbol. Empty candle arrays with valid metadata are
  usable.
- Entries carry `quoteTime`, `previousCloseTime`, `previousClose`, exchange timezone and instrument
  type. `previousCloseTime` is set only when the preceding raw session row closes at the official
  close after float32 rounding; otherwise (and for undated fallbacks) null. The parser keeps raw
  timestamps, so an incomplete row cannot be skipped to date the baseline with an older candle.
  Sessions use the regular quote's exchange-local date; futures keep raw labels. The cache is
  versioned. Watchlist and details share this return; extended-hours moves stay relative to the
  last regular close.
- The monitor checks the real snapshot response. For US equities and ETFs, Alpaca's calendar names
  the prior session and a Yahoo daily request must hold its unadjusted close; date, value, dollar
  and percent change are compared within half a cent and 0.005 points. Missing evidence or an
  unresolved split basis is unavailable, never healthy.
- A leased five-minute pass checks 19 sentinels (`DATA_QUALITY_QUOTE_SYMBOLS`); other stocks follow
  their daily tail audit (no five-minute guarantee for every stock; `/status` shows scope, cadence
  and the last batch). Each symbol is leased before its snapshot is requested, and writes verify
  the unexpired lease in one statement, so a delayed result cannot overwrite a newer audit.
  Mismatches and unavailable evidence share `service/quote_consistency/stocks`; only a verified
  healthy result resolves one; worker failures use separate keys. Evidence:
  `docs/verification/watchlist-percentage-audit.md`,
  `docs/verification/watchlist-percentage-browser-proof.md`.
- Limit: Yahoo and TradingView feeds can differ in observation time, and rounded FX metadata can
  differ slightly.

## Deployment, migrations and host

Release flow: [deploy-and-infra.md](deploy-and-infra.md).

- `services/market-data/docker-compose.yml` joins `supabase_default`, publishes
  `127.0.0.1:${MARKET_DATA_PORT:-8080}`, probes `/health`, keeps three 10 MB logs, and points
  `DATABASE_URL` at `supabase-db:5432`. The app gets `MARKET_DATA_URL=http://market-data:8080`
  (the service name; loopback in a container is the container).
- The release steps for the lake (image pull, canonicalizer probe, readiness, service reuse) are in
  [deploy-and-infra.md](deploy-and-infra.md#release-sequence), the host disks in
  [VM 102 storage topology](deploy-and-infra.md#vm-102-storage-topology).
- The image copies the root `package.json` so NodeNext compiles ProScript as ESM, then imports it
  to verify `compileProScript`. CI's Node 22 market-data job runs tests, build, the release-gate
  harness and the production Docker build.
- Supavisor publishes pooler ports on localhost with the same log bound. Local dev
  (`services/market-data/scripts/local-env.sh`) uses pooler port 54320 and user
  `postgres.procharting-local`.
- Migration fingerprints: `infra/supabase/scripts/supabase.sh` keeps one per phase in
  `procharting_internal.migration_phase_fingerprints`, hashed over the phase SQL plus the runner,
  so editing any historical migration or the runner replays the whole phase. The row is written
  only after every selected file and the PostgREST schema reload succeed, each checked explicitly
  rather than left to `set -e`: under a skip-ledger a missed failure would mean "never applied
  again" instead of "replayed next deploy".
- A replay reads no `market_candles` rows: 013 scans only while an integrity check is missing or
  unvalidated; 018, 021 and 037 seed only while their table is empty (for 021 the scanner's
  `enqueueStaleSeries` then queues every series without a current snapshot); 023 runs only while
  024's index is missing or invalid; 026 re-adds a constraint only when it lacks the widened
  venues, since re-adding holds ACCESS EXCLUSIVE through a whole-lake validation.
  `infra/supabase/tests/market_candles_replay.test.sql` (via
  `scripts/tests/supabase-migrations.test.sh`) demands zero scans of `market_candles`, unchanged
  rows and OIDs, and no reseeding; new migrations on that table must keep it green.
- `run_supabase_migrations` (`scripts/deploy-vm.sh`) runs a phase again on `deadlock detected`, up
  to three attempts in total, 10 s apart (`PROCHARTS_MIGRATION_DEADLOCK_RETRY_SECONDS`). That is
  safe because every file is replayable and the victim's transaction has rolled back; any other
  failure fails the phase at once.
- Editing `supabase.sh` replays the post-market-data phase, whose 025 sweeps the whole lake and has
  hit its 10-minute timeout; keep changes out of `supabase.sh` until that replay is cheap.

## Known gaps and open items

- History fills run in the request path: `prioritizeActiveSeries`
  (`services/data-quality/src/db.ts`) promotes only `mode = 'tail'` jobs, so a cold `/api/stocks`
  page with `endTime` fetches and upserts synchronously (~12 s, or a 502 at the app's 14 s), and a
  timed-out fill can be lost before `upsertCandles`. See
  `docs/reviews/candle-loading-performance.md` and [chart-data-loading.md](chart-data-loading.md).
- AMC's 1d series steps at 2020-07-27 (Yahoo 40.00 on 2020-07-24, SIP 24.63 on 2020-07-27; Yahoo is
  1.632x SIP, which adjusts for the 2022 APE distribution). 1W shows the same step. Open in todo.md.
- New York futures daily keying (`services/market-data/src/upstream/stocks.ts` weekend and evening
  rules) awaits captured weekday-evening and Sunday payloads (todo.md).
- Production runs of `repair-weekend-daily` and `repair-evening-daily`: open items in todo.md.
- SIP bad opens and closes cannot be refused by `resolveSipDailyExtremeClaims`.
- Thin stocks' anchorless Yahoo 1wk/1mo rows (AIIOW) are not keyed at the New York period start.
- ~214 US warrant and right keys have no 1w/1M series.
- The Alpaca request rate of the 1W/1M SIP rebuild is unmeasured.
- Mixed split bases (MNST) need a cold-rollout-safe reconciliation; a symbol-wide gate is ruled out
  (see Stored-data caveats).
- Related review: `docs/reviews/2026-09-16-candle-pipeline-performance.md`.
