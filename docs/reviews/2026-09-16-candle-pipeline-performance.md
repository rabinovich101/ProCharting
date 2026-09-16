# Candle import, storage and serving review — 2026-09-16

Scope: the path a candle takes from a provider into Postgres and out to a chart, graded
against one goal — a user opens a chart and sees bars as fast as possible — plus the
question of whether a periodic service should check or update stored candles.

This is an assessment. No application code was changed.

## Verdict

The architecture is sound and needs no rewrite. Cache-first reads, one canonical
persistence boundary, the per-series fetch lease, provider ranking inside the upsert, the
pre-hydration preflight and the IndexedDB snapshot are all correct and already deliver a
~150 ms warm path.

The problem is not the design. It is that **the periodic service you are asking about
already exists and has never once succeeded.** `Maintain Daily Market Data`
(`.github/workflows/market-data-daily-tail.yml`) has failed on all 17 runs available,
2026-08-24 through 2026-09-15. Two consequences are live in production right now:

- `forex`, `commodities` and `bonds` abort immediately every night with
  `[backfill] fatal: Invalid --venue "forex"`. Those 46 symbols have never had a
  scheduled refresh.
- Sampling 16 untouched large-cap tickers, **8 were missing the 2026-09-15 settled bar** —
  F, KO, PFE, MRK, CVX, DIS, NKE and INTC still ended at 2026-09-14. Fifteen were sampled
  during the 09-16 session; INTC was sampled pre-market the same day. A single request
  repaired every one of them, timed at 0.65 s (F) and 0.72 s (KO), so the bars were at the
  provider the whole time.

`partial=true` is the web's opening request, so a user opening F saw a chart whose newest
candle was two days old. The dominant cost on the request path is not the database and not
rendering; it is the upstream provider round trip, which the lake schedules on **every**
live read regardless of whether the stored tail is already current
(`services/market-data/src/gapfill.ts:99-104`).

Fix and monitor the job you have before building a second one.

## Where the time goes

Measured 2026-09-16 from Europe through Cloudflare FRA, `curl --compressed`. Server time
is total minus ~0.16 s of DNS/TCP/TLS on a fresh connection; a browser reuses connections.

| Path | Observed total | Dominant cost |
|---|---|---|
| Stock, snapshot < 30 s old (reused connection) | 0.156 s | edge + tunnel only |
| Stock, snapshot < 30 s old (fresh connection) | 0.33–0.48 s | connection setup |
| Stock 1d, live refresh | 0.50–0.80 s | Yahoo round trip |
| Stock 1d, live refresh, slow case | 3.6 s | Yahoo round trip |
| Stock 1h, live refresh | 2.0 s | unexplained, see open questions |
| Stock 5m, live refresh | 0.87 s | Yahoo round trip |
| Stock, `partial=true` served from stored rows | 0.35–0.42 s | edge + DB read |
| Stock history page, first seen | ~0.5 s | non-tail upstream fetch |
| Stock history page, repeat | 0.15–0.27 s | 1 h fetch-window cooldown |
| Crypto, proxy miss | 0.60–0.70 s | exchange round trip |
| Crypto, proxy TTL hit | 0.38 s | edge + tunnel |

Database work is negligible by comparison: candle reads ~0.27 ms, writes ~0.30 ms,
fetch-window writes ~1.16 ms (`docs/benchmarks/2026-09-12/README.md`). Payloads are gzipped
end to end: stocks 4.9–7.3 KB per 300 bars, crypto 14.8–20.1 KB for the same bar count,
because the crypto proxies forward Binance's 12-field string klines verbatim. Nothing is
cached at the edge (`cf-cache-status: DYNAMIC` on every response).

The gap between 0.156 s and 0.80 s is the whole prize, and it is one provider call.

## The nightly job is broken

Evidence from run 35036218213 (started 2026-09-15T23:33:46Z, ran 3h42m):

```
[us-backfill] venue stocks: 12815 symbols x 1 intervals; order: 1d
[backfill] stocks:AACIW 1d failed: Yahoo Finance returned an incomplete chart for AACIW.
[backfill] stocks:BBAI-W 1d failed: No candles available in the current tail window.
[us-backfill] interval 1d completed with failed series; continuing
[daily-tail] stocks failed with status 10
[backfill] fatal: Invalid --venue "forex".
[daily-tail] failed venues: stocks(10) forex(2) commodities(2) bonds(2)
```

Three separate defects:

1. **Non-stock venues never run, and the cause is a one-line image mismatch.** The CLI in
   the container rejects `--venue=forex`, `commodities` and `bonds`, though the current
   source accepts all five (`services/market-data/src/types.ts:1`, checked at
   `services/market-data/src/backfill.ts:128-129`). `scripts/deploy-vm.sh:982` starts the
   lake with `MARKET_DATA_IMAGE=<pulled registry tag>`, but neither the nightly workflow nor
   `services/market-data/scripts/backfill-us-market.sh` sets that variable, so
   `services/market-data/docker-compose.yml:57` falls back to its default
   `procharting-market-data:local` — a stale locally built tag predating commit `5491933`,
   which is what added the three venues. That is why the running lake serves `GC=F` and
   `EURUSD=X` correctly while `docker compose run` inside the nightly job resolves an older
   image. Fix: pass the released image to the sweep.

2. **Exit 10 is permanent, so the red run carries no signal.** The failing symbols are
   warrants, units and rights (`AACIW`, `AACOW`, `BBAI-W`, `ALUB-U`, `APACR`) that Yahoo has
   no data for. The NASDAQ Trader universe will always contain thousands of them, so the job
   can never exit 0 and nobody notices a real regression underneath.

3. **Large caps stay stale even when the sweep reports success.** The run covered the
   alphabet (last symbol `ZYME`) and logged `[backfill] stocks:F 1d: done, 1 rows written`
   and `stocks:KO 1d: done, 0 rows written`, yet both were still missing the 09-15 bar
   eighteen hours later. The tail loop (`services/market-data/src/backfill.ts:330`) does not
   log the window it fetched, so the cause is not visible in the log. `MAX_WINDOWS=1` is not
   a sufficient explanation: one daily window spans far more than a two-day gap. This is
   independent of defect 1 and is the one I could not root-cause.

Confirm the image mismatch on the VM:

```bash
docker compose -f services/market-data/docker-compose.yml ps -q market-data | xargs docker inspect --format '{{.Image}}'
docker images procharting-market-data:local --format '{{.ID}} {{.CreatedAt}}'
```

Defect 3 needs the database, which I could not reach from this session:

```sql
select s.symbol, s.newest_time, s.tail_cursor, s.updated_at, max(c.time) as stored_max
  from public.market_ingestion_state s
  join public.market_candles c using (venue, symbol, interval)
 where s.venue = 'stocks' and s.interval = '1d'
   and s.symbol in ('F','KO','PFE','MRK','CVX','DIS','NKE','INTC')
 group by 1,2,3,4;
```

## Do you need a periodic candle service?

| Job | Build it? | What it buys |
|---|---|---|
| Fix + monitor the existing daily tail sweep | **Yes, first** | It is the only universe-wide refresh and it has never worked. Prevents the two-session-stale first paint proven above. |
| Post-close settlement is already covered | No new job | The same nightly sweep, once healthy, upgrades settled bars. `USE_ALPACA=1` only if a scanner volume filter needs consolidated tape. |
| Read-only freshness audit | **Yes, cheap** | One indexed count of `market_ingestion_state` rows whose `newest_time` predates today's session key. Milliseconds, appended to the same workflow, thresholded so a real regression is visible. |
| Top-N tail warmer during market hours | **Optional, after the above** | Removes the provider round trip from first load for hot series. But an open chart is already a warmer: the SSE relay refreshes every subscribed series every 10 s and merges into the snapshot store, so this only helps series nobody is watching. Lower value than it looks. |
| Split/adjustment sweep | **Yes, nightly and event-driven** | Migrations 029/030 exist but nothing references `stock_adjustment_state` — the code was rolled back after PR #378 broke chart loading. Split-basis mixing is permanent until repaired by hand (`docs/qa/mnst-candle-integrity-2026-09-08.md`: 4,956 MNST rows on a stale 2× basis). Yahoo already returns `events=div,splits` on every request and nothing consumes it. Never at request time — that is exactly what caused the outage. |
| Full-universe intraday sweep | **No** | 12,690 × 11 = 139,590 series. Throttled, one pass exceeds 12 h per interval, saturates the 4-connection lake pool and keeps the scanner queue permanently dirty. It would remove no latency, because the request path refetches the tail regardless of stored freshness. |
| Provider-refetching integrity crawler | **No** | The request-time correction window already self-heals any viewed series. Audit with counts, repair by hand. |

## Prioritized changes

Top three are marked. Each keeps the documented invariants: never serve an unpersisted
provider row, SIP outranks Yahoo, fail closed when the lake is down, one 10 s lease per
series.

- [x] **#1** Fix the nightly job's three defects. **Done 2026-09-16.** The runner now resolves
      the deployed image off the running lake container instead of Compose's stale `:local`
      default, and fails rather than silently using an older build
      (`services/market-data/scripts/backfill-us-market.sh`); the workflow separates a fatal
      status from the permanent per-series noise, so red means something again; and a new
      bellwether freshness audit gates the run
      (`services/market-data/scripts/audit-tail-freshness.sh`). Verified with 322 passing
      service tests, 9 of them new. Still unproven in production: the next scheduled run is
      the real test, and defect 3 below may survive the image fix.
- [ ] **#2** Skip the upstream tail fetch when the market is closed and the stored tail
      already equals the settled end time. `services/market-data/src/gapfill.ts:99-104`
      currently schedules it unconditionally; `services/market-data/src/candle-batch-settlement.ts`
      already knows sessions, DST and the SIP delay but is only used by the batch endpoint.
      Every pre-market "fresh" refresh in my probe returned the same bar it already had.
      Must be venue-aware: forex, commodities and bonds keep different sessions. One clause
      is load-bearing — an off-hours live read is currently how a Yahoo row gets upgraded to
      SIP inside the 8-day correction window, so skip only when the stored tail is already
      SIP-sourced or the venue has no SIP, otherwise move that upgrade to the nightly sweep
      with `USE_ALPACA=1`. Without it this quietly weakens provenance. Gain: removes
      0.5–0.8 s from off-hours first loads. S, medium risk (session logic).
- [ ] **#3** Mobile: send `partial=true` for stocks (`app/mobile/features/chart/api/chart-api.ts:79`),
      add a bounded module-level last-series cache so a screen remount does not blank the
      plot, and poll the tail every 10 s while mounted and foregrounded. Mobile currently
      fetches once and never refreshes — no cache, no stream, no confirmation follow-up —
      so a stale or forming bar stays wrong until the user changes timeframe. S each.
- [ ] Cache the Alpaca trading calendar. `services/market-data/src/upstream/stocks.ts:785`
      fetches `/v2/calendar` on every Alpaca bar fetch, making an intraday tail refresh three
      serial upstream calls instead of two. The calendar changes yearly. S.
- [ ] Stop refetching Alpaca on every winning tail cycle when the SIP window cannot have
      changed; `wasWindowFetchedRecently` already exists. S.
- [ ] Raise the session-chart TTL above the poll interval. `app/procharts/app/api/stocks/session-chart.ts:16`
      is 9 s against a 10 s poll, so every cycle misses and refetches a 24 h 1-minute Yahoo
      chart per symbol to re-derive a label that changes twice a day. S.
- [ ] Give the SSE relay one poller per series instead of one per connection.
      `app/procharts/app/api/stocks/stream/route.ts:98-117` coalesces only overlapping
      in-flight polls, so N viewers of one symbol cost N lake round trips per 10 s. M.
- [ ] Announce the 14-minute stream rollover so the client does not treat it as an outage.
      Today every tab flashes offline and fires a confirmed repair per pane every 14 minutes. S.
- [ ] Crypto: add a partial/opening cache tier. `LIVE_TAIL_CACHE_MS` is 2 s, so essentially
      every opening load is a proxy miss at ~322 ms when the socket reconciles the tail
      anyway. Consider trimming the 12-field klines to 6 fields — crypto payloads are 3×
      the stock equivalent. M.
- [ ] Reintroduce split-adjustment repair as a nightly, event-driven step using the
      `events=div,splits` data Yahoo already returns. Never at request time. M.
- [ ] Do **not** build a full-universe intraday sweep or a provider-refetching integrity
      crawler. Reasons in the table above.

## Keep as is

- The persistence boundary: every row stored before it is served, callers fail closed.
- Provider ranking inside the upsert (`services/market-data/src/db.ts:306-325`) makes every
  writer order-independent. Any new job must go through `upsertCandles`.
- The 10 s per-series lease and its fast path for the loser.
- The request-time tail correction window — no cron is needed to finalize a viewed series.
- The pre-hydration preflight, the IndexedDB snapshot, and `CandleRequestPool` dedupe.
- The scanner is write-triggered, not polling. Do not add a scheduled scanner sweep.
- Crypto liveness stays in the browser over exchange sockets. Do not move it server-side.
- The crypto proxy's cache key is the exact upstream URL, and Bybit's HTTP-200-with-error
  is excluded from caching.

## Not verified / open questions

- **Root cause of nightly defect 3** (large caps stale despite a successful sweep). Needs the
  query above; SSH to the VM is not available from this session. Defect 1 is root-caused to
  the `MARKET_DATA_IMAGE` fallback, pending the one-command confirmation above.
- **Whether the web self-heals a stale opening load.** Per code reading it does: an
  unconfirmed stock batch sets `candlesConfirmed: false` and schedules no follow-up
  (`chart-workspace.tsx:8125`; only `expression` panes force a confirmation), so the SSE
  relay's first poll corrects it within ~10 s. Not observed in a browser.
- **Why AAPL 1h cold cost 2.0 s against 0.5–0.8 s for 1d.** Could be the correlated `EXISTS`
  subqueries in the intraday canonical predicate (`services/market-data/src/db.ts:43-80`),
  which run per candidate row and do not apply to 1d, or the extra Alpaca legs. Needs
  `EXPLAIN ANALYZE`.
- **Redis.** `services/market-data/README.md` states canonical candle arrays never enter
  Redis, but `app/procharts/lib/stock-candle-snapshot-cache.ts` writes snapshots to
  `redisJsonCache` when `REDIS_URL` is set. One of the two is wrong. Production had no
  Redis configured as of the 2026-09-12 benchmark, so the 30 s immediate-serve window is
  per-process and dies on every blue/green cutover. Resolve the contradiction before
  treating "enable Redis" as an option.
- **Verification depth.** The lens findings behind the SSE relay, crypto, mobile and
  scheduler items come from a single review pass; the adversarial verification stage did not
  run. Items I read the code for myself are marked by file and line above. Treat the rest as
  unverified leads.
- **Probe side effects.** The ~45 read-only requests used here repaired the tickers they
  touched; all eight stale ones were re-read afterwards and every one had advanced to the
  2026-09-16 bar. Touched: F, KO, PFE, MRK, CVX, DIS, NKE, INTC, AAOI, CSIQ, PLUG, AAPL, T,
  XOM, BAC, VZ, WFC, ABT, UPS, CAT, EURUSD=X, GC=F. Use different symbols to reproduce the
  stale-tail finding.

## Method

Read-only. Source reading across `services/market-data`, `app/procharts/app/api/stocks`,
`app/procharts/lib`, `app/procharts/features/chart`, `app/mobile`, and the candle
migrations; the 2026-09-12 benchmark; `gh run` logs for the nightly workflow; and two HTTP
probe passes against production (pre-market 12:42–12:47 UTC, and during the session
17:43–17:46 UTC on 2026-09-16), paced 1.5–3 s apart with no rate-limit rejections.
