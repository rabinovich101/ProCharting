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

## The prerequisite, found while starting the follow-up (2026-09-20)

**`fresh-unverified` could not carry the live-dark signal as shipped, because two unrelated things
scored it and the wrong one dominated.** Besides "upstream answered and held no bars", the token
also covered a read that did no upstream work at all: one that lost the per-bucket tail-refresh
claim (`gapfill.ts`, the `tailClaimToken === null` return) or found the bucket recently completed.
Neither touches `tailRows`, so both fell through to the same verdict — pinned by the repo's own
test, *"a live tail that loses its claim is fresh-unverified, not fresh"*.

That is not a rare collision. `config.tailRefreshBucketMs` is capped at 10s and
`STOCK_STREAM_POLL_MS` is 10s, so for **any charted symbol** an ordinary `/api/stocks` read
routinely coincides with the relay and loses the claim. Acting on `fresh-unverified` in that state
would have parked alerts and marked panes unconfirmed for perfectly healthy symbols, constantly —
the regression this document already forbids, arriving by a different door.

Shipped instead: a fourth token, `deferred`, for "this request did no upstream work because a
concurrent one owns the claim". `fresh-unverified` now means only what it says. A deferral outranks
the empty reading when one request produces both, so the actionable token is only ever claimed on
direct evidence. `server.ts` collapses `deferred` onto `fresh` alongside `fresh-unverified`, for the
same mixed-version reason and with the same test. The `live tail refresh obtained no bars` warning
needed no change: it sits on the real fetch path, so after the split it covers exactly
`fresh-unverified` rather than undercounting a token that meant two things.

The app now reads `x-market-data-tail-state` — failing open in both directions, a missing header
being an older lake and an unrecognized token a newer one, both falling back to the legacy value
rather than to `degraded` — and re-emits it as `X-Candle-Tail-State` from `/api/stocks`. Reported,
not acted on.

## Open follow-up

The lake still cannot tell a delisted symbol from a live one whose upstream went transiently dark;
after the split both score `fresh-unverified`. For the live-dark case the stale rows are still persisted as canonical,
still drive alerts, and still advance `confirmedAt` -- that half of the defect is open.

The only signal that separates the two is `symbol_directory`, which lives in the app, not the lake
(TradingView `america/scan` returns `totalCount: 0` for all three of these tickers). That makes the
follow-up an app-side change: directory-absent means delisted and stays confirmed; directory-present
but unproven means dark and should not claim live authority. `x-market-data-tail-state` and the new
`[market-data] live tail refresh obtained no bars` warning are the instruments that will show how
often the dark case actually happens before anyone designs for it. Both only became trustworthy
with the split above; until then the header reported contention as darkness. The prevalence split
is one statement, since both services share the database:

    select (d.symbol is not null) as in_directory, count(*)
      from public.market_fetch_windows w
      left join public.symbol_directory d on d.symbol = w.symbol
     where w.venue = 'stocks' and w.provider = 'yahoo'
       and w.window_start = 0 and w.window_end = 0
       and w.bars = 0 and w.fetched_at > 'epoch'
     group by 1;

`in_directory = false` is the delisted population, which must stay confirmed. `in_directory = true`
is the dark population — the number the rest of this follow-up turns on. Take it twice, hours
apart, so a symbol that moves out of `bars = 0` is seen as transient.

Two design constraints already established for whoever picks this up. The presence probe cannot be
`fetchSymbolClassification`: `selectSymbolClassification` filters
`and (sector is not null or industry is not null)`, and identity refreshes on a 6h cadence against
classification's 48h, so a listed-but-unclassified symbol reads as absent. And the failure
asymmetry runs one way — a false "absent" costs nothing because it is today's behaviour, while a
false "present" is exactly the regression above — so every ambiguity (scanner down, cache cold,
row staler than ~2x the identity cadence) must resolve to absent.
