# FONR / CCRN / ZEUS: delisted symbols served as `confirmed: true`

Investigated 2026-09-19, from the 43-symbol production sweep of 2026-09-17.

## Summary

The premise that these are "real, currently-trading US listings" is wrong. All three are
**correctly delisted**, each series stopping on exactly its delisting date. The directory and
search behave correctly. The real defect is that `/api/stocks` still serves their history and
labels it `confirmed: true` / `cache: fresh` / `refresh: fresh`, because **`fresh` means "the
refresh call did not throw", never "the tail advanced"**.

| Symbol | Corporate action | Delisted | Last bar held |
|---|---|---|---|
| ZEUS | Olympic Steel → Ryerson merger | 2026-02-13 | 2026-02-12 (+ a synthetic flat row on 02-13) |
| FONR | Take-private, FONAR LLC | 2026-06-03 | 2026-06-02, on a 5.6x volume spike |
| CCRN | Knox Lane take-private @ $13.25/sh | Q3 2026 | 2026-07-20, pinned at exactly 13.25 |

Corroboration, independent of each other:
- TradingView `america/scan` (the universe `symbol_directory` is built from) returns
  `totalCount: 0` for all three; `AAPL` returns 1.
- Tail signatures: CCRN pinned flat at the $13.25 deal price for weeks then a settle bar;
  FONR's final session at 958,240 shares vs a ~170k norm (arb close-out); ZEUS ending on a
  fabricated `O=H=L=C=47.86, V=0` row.
- Public filings confirm all three dates:
  [Olympic Steel completes merger and delists](https://www.tipranks.com/news/company-announcements/olympic-steel-completes-merger-and-delists-from-nasdaq),
  [Fonar to delist June 3 2026](https://www.tradingview.com/news/tradingview:6cdc1183f5ef6:0-key-facts-fonar-to-delist-june-3-2026-secures-35m-loan/)
  ([Nasdaq corporate action](https://www.nasdaqtrader.com/TraderNews.aspx?id=ECA2026-372)),
  [Cross Country acquired by Knox Lane at $13.25](https://www.businesswire.com/news/home/20260506144806/en/Cross-Country-Healthcare-to-be-Acquired-by-Knox-Lane-in-All-Cash-Transaction-Valued-at-$437-Million).

### Sweep-vs-now divergence

The 2026-09-17 sweep recorded 256/0/0 bars; on 2026-09-19 the same endpoints return 1000/1000/951
with identical stale tails. Head backfill ran in between; the tail did not advance by a single bar.
Consistent with upstream holding nothing newer for any of the three.

## Not the directory

`symbol_directory` is not implicated. `/api/symbols/search` (directory-backed) returns empty for
FONR and CCRN, which is the prune working as designed once TradingView's US universe drops them.

Note the sweep used `/api/stocks/search`, which is **Yahoo-only** — it never consults the
directory. Yahoo dropping a delisted US ticker while retaining foreign namesakes is why `ZEUS`
returns only `ZEUS.CN` / `ZEU.AX` (different companies: Zeus North America Mining, Zeus Resources).
The "search is broken" framing is an artifact of probing the Yahoo endpoint.

## Root cause of `confirmed: true` (the correctness defect)

The live tail resolves to **Yahoo**, not Alpaca: `getStockProviderMode` requires
`isAlpacaSipRangeComplete`, which for `1d` asks whether `endTime + 6.5h <= now - SIP_DELAY`. The
live refresh passes `endTime = Date.now()`, so that is always false and the mode falls back to
`yahoo`.

Chain — step 1 proven by executing the real parser, steps 2-4 read from source:

1. `services/market-data/src/upstream/stocks.ts` — `parseYahooCandles` converts three
   delisted-shaped Yahoo responses into `return []` rather than an error. Proven empirically:

   | Response shape | Result |
   |---|---|
   | explicit `"No data found, symbol may be delisted"` | returns 0 rows, does **not** throw |
   | result shell with empty quote arrays + empty timestamps | returns 0 rows |
   | timestamp omitted, quote object empty | returns 0 rows |

2. `gapfill.ts` — an empty-but-fulfilled tail fetch leaves `failed === 0` and `degraded === false`.
3. `gapfill.ts:502` — `refresh: !refreshTail ? 'not-requested' : failed > 0 || degraded ? 'degraded' : 'fresh'`
   therefore yields **`fresh`**.
4. `app/procharts/app/api/stocks/route.ts` (`refreshedResponse`; line 156 when this was
   written, line 183 after PR #458 moved it) — `confirmed = refreshed.refresh === 'fresh'`, and
   `confirmedAt = Date.now()`.

Nothing anywhere compares the newest bar's timestamp to the session that should exist. A months-old
tail is indistinguishable from a current one in the response contract.

**This is not limited to delisted symbols.** Any live symbol for which upstream returns the empty
chart shape — a transient Yahoo fault, a bad range, a throttle — is branded `confirmed: true`
with a stale tail by the same path. The delisted symbols are only how it surfaced.

The most damning step is (1): Yahoo *explicitly says the symbol is delisted*, and that signal is
discarded into a silent empty success.

### Precedent in-repo

`services/market-data/scripts/audit-tail-freshness.sh` already exists because the nightly sweep
"logs per-series success and still leaves large caps behind". Its header notes the universe carries
"thousands of warrants and rights Yahoo has no data for, which pin the sweep at status 10
permanently" — the same no-data-vs-failure conflation, worked around out-of-band with a hardcoded
bellwether list rather than fixed in the request path.

## A second, independent path to `fresh`

`gapfill.ts:300-363`: when the tail refresh lease is already held by a concurrent request,
the fetch returns `0` — a **fulfilled** promise with zero rows. `failed` stays 0 and `degraded`
stays false, so `refresh` is again `fresh`. A request that performed **no upstream work at all**
is therefore also reported `confirmed: true`. This is independent of the parser behaviour above
and would survive fixing it.

## Why nothing ever repairs these rows

The nightly sweep iterates a checked-in file, `services/market-data/symbols/us-stocks.txt`
(12,691 symbols, added in a single commit and not maintained since). FONR, CCRN and ZEUS are all
absent from it — as is RYI, the acquirer ZEUS merged into — so the sweep and the repair jobs never
touch them. Their rows are reachable only by on-demand tail fetches, which return `[]` and are
scored `fresh`. Nothing in the system will ever revisit or correct them.

This is the honest answer to the `symbol_directory` framing: the directory is not a coverage gap,
and the sweep universe is not the directory either.

## Two data artifacts, both pre-fix debris

Both sit on the final session, and both predate the guards that would now prevent them — so they
are frozen debris that was never repaired, **not** live leaks through those guards:

- **CCRN holds a duplicate daily bar**: two rows for 2026-07-20, canonical `13:30:00Z` plus
  off-grid `20:00:01Z`. `realignYahooDailyLiveQuote`, which moves Yahoo's off-phase daily
  live-quote row back onto the session phase, landed in `d29922f` on **2026-09-02** — six weeks
  after CCRN stopped trading.
- **ZEUS holds a flat `O=H=L=C=47.86, V=0` row** on 2026-02-13, its delisting date. This is
  Yahoo's own final-session placeholder, which ingest accepted — we did not synthesise it.
  `isFlatZeroVolumeCandle` recognises the signature, but `omitYahooIntradayLiveQuote`
  (`f924ef7`, 2026-08-27) applies it only to intraday intervals, and post-dates the delisting.

FONR's series is clean — no duplicate, no off-grid row, no flat row.

## The fix, as shipped

Implemented 2026-09-19. **The recommendation this document originally carried was wrong on two of
its three steps**, and the design pass that preceded implementation is what showed it:

- Original step 3 said "have the route stop reporting `confirmed: true`". That is the regression the
  investigation itself forbids. `x-candle-confirmed: false` makes
  `candle-response-authority.ts` return false for every Yahoo venue, which drives
  `failStockRepair` -> `feedStatus: 'degraded'` (re-fired on every `online` event and tab focus),
  silently disables alert evaluation (`canEvaluateCandleAlerts` hard-requires `confirmed === true`),
  suppresses IndexedDB persistence so the symbol shows a loading skeleton on every switch, and
  freezes `confirmedAt` so every request burns the 1.5s stale-snapshot grace. For a delisted symbol
  whose series is **complete and correct**, `confirmed: true` is the right answer, not the defect.
- Original step 1 said "stop discarding the delisted signal in `parseYahooCandles`". Yahoo has
  **three** empty-but-fulfilled shapes, and only one of them is the explicit delisted message.
  Wiring a classifier to that one brands any symbol answering in the other two as degraded. Which
  shape FONR/CCRN/ZEUS actually return could not be captured -- Yahoo rate-limits this network hard
  -- so shipping that classifier would bet the forbidden outcome on an unverified assumption.

What shipped instead is step 2 alone, done properly: **the lake stops claiming a freshness it never
observed.** `services/market-data/src/gapfill.ts` counts the bars a `refreshTail` leg actually
returned and scores the result `fresh-unverified` when that count is zero:

    refresh: !request.refreshTail ? 'not-requested'
      : failed > 0 || degraded ? 'degraded'
      : tailRows > 0 ? 'fresh' : 'fresh-unverified'

One counter covers both defects: an empty-but-fulfilled upstream adds zero, and a read that loses
the tail claim returns before the counter is reached. It counts provider rows, never `upserted` (an
unchanged restatement reports zero affected rows) and never timestamps (a same-key volume
restatement is legitimately fresh). It cannot misfire on a healthy symbol: the tail correction
window always spans the stored maximum -- eight calendar days for `1d` -- so a weekend or holiday
still returns the bar already held.

`services/market-data/src/server.ts` collapses `fresh-unverified` onto `fresh` on
`x-market-data-refresh` and emits the true state on **`x-market-data-tail-state`**. The collapse is
load-bearing, not cosmetic: the app is a separately deployed image whose `parseLakeRefreshState`
coerces any unrecognized token to `degraded`, so emitting the raw token would brand every delisted
symbol stale for as long as the two images disagree. Both deploy orderings are safe.

Nothing under `app/procharts` changed. The browser contract is deliberately frozen.

## Separating delisted from upstream-dark: evaluated and rejected (2026-09-19)

The follow-up above proposed using `symbol_directory` to tell a delisted symbol from a live one
whose upstream went dark. **That was investigated and is not sound.** Every candidate signal was
measured against real payloads and real code; all of them fail, and the cost of failing is
asymmetric -- a wrong "dark" verdict on a delisted symbol produces permanent `Feed degraded`,
silently disabled alerts and a loading skeleton on every symbol switch, which is the outcome this
work exists to prevent.

### `symbol_directory` absence is not evidence of delisting

- The prune is a **hard delete with no hysteresis**: `delete from public.symbol_directory where
  source_version <> $1 or fetched_at < $2` (`services/scanner/src/db.ts:817`). A ticker missing
  from **one** successful payload is deleted in that same run. There is no grace period and no
  N-consecutive-runs confirmation. The only guard is global (`minPruneRows`, default 5,000), which
  protects the table, not a symbol.
- There is **no tombstone and no history**: the table has no `delisted_at` or `last_seen_at`
  (`infra/supabase/migrations/022_symbol_directory.sql`), and `symbol_directory_runs` stores counts
  only. It can answer "was this ticker in the most recent successful refresh" and nothing else --
  not "when did it stop" or "for how many runs".
- The scan is `range: [0, 25_000]` sorted by market cap descending
  (`services/scanner/src/tradingview.ts:306`), and `totalCount` is read nowhere. A universe that
  grows past 25,000 **silently truncates its smallest-cap tail, and the prune then deletes exactly
  those rows.**
- Coverage is US-only, `type in (stock, fund, dr)`, with a ticker-shape guard that drops anything
  containing `/`, `+`, `$`, a space or lowercase. Crypto, forex, commodities, bonds, international
  listings, warrants, rights and units are all legitimately absent.
- The app reads it over HTTP with a 2s timeout, and a scanner outage is invisible to the caller --
  the request still returns 200 with Yahoo results. `asOf` is returned by the scanner and then
  discarded, so the app cannot tell whether the directory is 6 hours or 6 weeks stale, and
  directory freshness appears in no `/health`.

### Upstream's own message is not an assertion of delisting

Captured live 2026-09-19 from `query1.finance.yahoo.com/v8/finance/chart`, `interval=1d`:

    FONR, ZEUS, SMLR  ->  HTTP 404
    {"chart":{"result":null,
              "error":{"code":"Not Found","description":"No data found, symbol may be delisted"}}}

The bogus ticker `ZZQQXX9` returns that body **byte-identically**. Yahoo is saying "I have no data
for this symbol", which covers delisted, never-listed, renamed -- and the warrants and rights
`scripts/audit-tail-freshness.sh` already documents Yahoo as never carrying, which are **live
instruments**. Classifying on it would brand those stale. The other two empty shapes carry no
assertion at all, and one of them is what a fully live AAPL returns for a weekend-only window.
That payload is now pinned, with the bogus-ticker negative beside it, in
`services/market-data/tests/stocks-upstream.test.mts`.

### The premise itself does not hold for CCRN

CCRN returns **one bar** today and scores `fresh`, not `fresh-unverified`. Upstream keeps answering
it with a frozen quote row. So "delisted implies an empty tail" is false for one of the three
symbols that motivated this work, and any classifier built around emptiness misses that class
entirely. **This is a real gap in the shipped fix**, not a limitation of the rejected design.

### What shipped instead

The lake's verdict now reaches the response. `x-market-data-refresh` still collapses
`fresh-unverified` onto `fresh` for the mixed-version contract, and the true state is echoed
verbatim on **`X-Market-Data-Tail-State`** by `/api/stocks`. Nothing branches on it and no client
reads it; it exists so the distinction is measurable from outside the cluster. Before this, the
state was visible only in the lake's own logs -- the earlier claim that it was "observable in
production" was an overstatement, since a public probe of FONR could only establish "not degraded".

### Still open, in priority order

1. **The CCRN class**: a months-stale tail that upstream keeps answering. Catching it needs an age
   floor on the returned bar, which collides with the rule that a same-key restatement is
   legitimately fresh -- CCRN's returned row *is* the stored maximum key.
   `AUDIT_MAX_AGE_DAYS=5` in `scripts/audit-tail-freshness.sh` is precedent for a fixed floor.
2. **A better delisted signal than bare "Not Found"**: `market_candles.source_provider` is stored
   per row (`infra/supabase/migrations/017_market_candle_provenance.sql`), so *"Yahoo 404s a series
   whose stored maximum bar Yahoo itself supplied"* is a materially stronger statement than "Yahoo
   404s this ticker" -- it excludes every instrument Yahoo never carried, which is the false-positive
   class that sinks the naive version. Needs a design pass; do not ship it on intuition.
3. **Latent, not live**: in a deployment with Alpaca credentials, an Alpaca leg that *throws* for a
   delisted symbol sets `providerLegRejected` and the result is scored `degraded`, i.e. the
   forbidden outcome. Production currently returns `fresh` for FONR, so this is not firing today,
   and it cannot be exempted without the classifier that does not exist.
4. **Directory hardening** (scanner work): prune hysteresis, surface `asOf` to callers, expose
   directory freshness in `/health`, and detect the 25,000-row truncation.

## The instrument above needed one more split to be trustworthy (2026-09-20)

`X-Market-Data-Tail-State` exists so the dark-upstream case is measurable. As first shipped it
could not be: **`fresh-unverified` had two producers, and the wrong one dominated.**

Besides "upstream answered and held no bars", the verdict also covered a read that did no upstream
work at all -- `gapfill.ts` returns early when the per-bucket tail-refresh claim is already held
(`tailClaimToken === null`), and when the bucket was recently completed. Neither path touches
`tailRows`, so both fell through to the same verdict. The repo's own test pinned it as intended:
*"a live tail that loses its claim is fresh-unverified, not fresh"*.

That collision is the normal case, not a rare one. `config.tailRefreshBucketMs` is hard-capped at
10s and `STOCK_STREAM_POLL_MS` is 10s -- two constants configured independently in different
services and equal by coincidence -- so for **any charted symbol** an ordinary `/api/stocks` read
routinely coincides with the relay and loses the claim. An operator reading the new header would
have counted that contention as darkness, and anything built on the reading would have inherited
the error.

Shipped: a fourth token, `deferred`, for "no upstream work, a concurrent request owns the claim".
`fresh-unverified` now means only what it says. A deferral **outranks** the empty reading when one
request produces both, so the actionable verdict is only ever claimed on direct evidence.
`server.ts` collapses `deferred` onto `fresh` alongside `fresh-unverified`, for the same
mixed-version reason and pinned by the same shape of test. The `live tail refresh obtained no bars`
warning needed no change -- it sits on the real fetch path, so it now covers exactly
`fresh-unverified` instead of undercounting a token that meant two things.

With the verdict separated, the prevalence split is one statement, since both services share the
database:

    select (d.symbol is not null) as in_directory, count(*)
      from public.market_fetch_windows w
      left join public.symbol_directory d on d.symbol = w.symbol
     where w.venue = 'stocks' and w.provider = 'yahoo'
       and w.window_start = 0 and w.window_end = 0
       and w.bars = 0 and w.fetched_at > 'epoch'
     group by 1;

The join is for splitting a population to count it, not for deciding a verdict -- the section above
rules that out -- and it inherits every caveat listed there about what directory absence means.

## The `confirmedAt` half, closed (2026-09-20)

Separate from the delisted/dark question, and unblocked by it. `fresh-unverified` is the lake
stating it obtained no bars; nothing infers a symbol's status from that, so acting on it is not
the classification the section above rejects.

The stamp was the durable part of the original defect. `x-market-data-refresh` collapses
`fresh-unverified` onto `fresh`, so `/api/stocks` minted `confirmedAt = Date.now()` for a refresh
that returned nothing -- written into Redis for seven days by the snapshot store
(`confirmedAt: confirmed ? storedAt : (existing?.confirmedAt ?? null)`) and re-stamped by the SSE
relay on every poll. `lakeTailRefreshWasProven` now gates the three sites that write it: the
route's `storeSnapshot`, its snapshot read-back, and the relay's `mergeTail`.

It treats `deferred` as unproven alongside `fresh-unverified`, per the section above: a read
that lost the tail-refresh claim called no upstream and proved nothing either. Without
that, the split would have quietly reopened this defect for exactly the common case --
`deferred` is what a charted symbol's `/api/stocks` read reports whenever it races the
relay, and a bare `!== 'fresh-unverified'` test would have re-dated the stamp on every
one of them. An unrecognized verdict still counts as proven, matching the collapse.

Everything else is unchanged on purpose. The rows are still served, still persisted, and still
reported `confirmed: true` -- withholding any of those is the cascade this document forbids, and
for a series that has simply ended `confirmed: true` is the correct answer. What changes is only
that the confirmation keeps its real date instead of being re-dated by a request that confirmed
nothing, and that the last real date is no longer erased.

One consequence worth naming: a symbol whose upstream has gone dark now ages past the 30s
immediacy gate in `/api/stocks`, so it takes the grace branch where the running refresh still
reports `confirmed: true`. That costs the request latency, never authority.

**Still open.** Both items from the section above survive: a delisted symbol is still
indistinguishable from a dark one, and alerts still evaluate on a dark tail, because
`canEvaluateCandleAlerts` hard-requires `confirmed === true` and the only lever is the forbidden
cascade. A targeted gate keyed on the tail verdict rather than on the confirmation boolean remains
the shape that would close it.

## The verdict now reaches the legend, on both replicas (2026-09-20)

The split above made `fresh-unverified` mean one thing, but only the request that held the
tail-refresh claim ever produced it. `procharting-app` runs two replicas, their relays poll on
the same 10s period the claim buckets use, and poll phases are stable -- so with two relays
charting one series the same one loses the claim on every bucket and reports `deferred` for
ever. Its viewers never observe the empty answer a dark upstream gives the winner.

`getLakeCandles` now consults a **shared receipt** on a deferred refresh of a populated
series: `wasWindowFetchedRecentlyWithBars` over the stable `(0, 0)` claim row, `bars > 0`
required, inside three buckets. No completion with bars in that window means nobody has
obtained a row for the series lately, whichever replica held the claim, and the deferral is
reported as `fresh-unverified`. The predicate is deliberately not `wasWindowFetchedRecently`:
that one has no `bars` clause, and the outage completes the bucket too -- with zero rows.
Both tokens were already in the app's `UNPROVEN_TAIL_STATES` and both collapse onto `fresh`
on the legacy header, so no existing consumer moves and either image may deploy first.

The relay then carries `tailState` **beside** `state` on its `status` event -- never as a
third `state` token, which would recolour the toolbar feed dot and move alert gating -- and
the chart's instrument legend lights its `Stale` chip once a pane's feed has stopped
vouching for it for a delivery grace while its newest bar's interval has closed
(`docs/architecture/quotes-and-symbols.md` -> "Pane freshness"). The two open items above are
unchanged: a delisted symbol is still indistinguishable from a dark one on the wire (the chip
separates them by
the tail's own age and goes dark after seven days), and alerts still evaluate on a dark tail.
