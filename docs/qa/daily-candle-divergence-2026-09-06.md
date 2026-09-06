# Production daily candle divergence — 2026-09-06

Both AAPL bars reported during PR #361 verification are still present in the production
lake. Direct database reads, a fresh public API response, a historical API request that
bypasses the current snapshot cache, and Playwright all return the same tuples. The
evidence supports stale, incomplete Yahoo daily observations left by the original
ingestion path. Current Alpaca IEX bars reproduce neither AAPL tuple.

The wider sample contains **9 high/low discrepancies in 11,592 matched daily bars
(0.07764%), across 8 of 46 symbols**. Eight have the incomplete-session pattern; the
ninth, QCOM, matches consolidated SIP exactly and is a separate provider disagreement.

## AAPL: fresh results

Prices below retain enough precision to distinguish actual differences from Yahoo's
float representation. The complete tuples are in the accompanying audit data.

| Session | Field | Production lake/API | Yahoo | Production − Yahoo |
|---|---|---:|---:|---:|
| 2026-08-07 | Open | 311.320007 | 311.450012 | −0.130005 |
| 2026-08-07 | High | 313.809998 | 314.809998 | −1.000000 |
| 2026-08-07 | Low | 310.739990 | 310.739990 | 0 |
| 2026-08-07 | Close | 313.190002 | 313.329987 | −0.139984 |
| 2026-08-07 | Volume | 6,422,600 | 34,437,200 | −28,014,600 |
| 2026-08-11 | Open | 307.750000 | 307.750000 | 0 |
| 2026-08-11 | High | 309.970001 | 309.970001 | 0 |
| 2026-08-11 | Low | 305.670013 | 302.790009 | +2.880005 |
| 2026-08-11 | Close | 306.234985 | 304.910004 | +1.324982 |
| 2026-08-11 | Volume | 7,448,060 | 37,476,700 | −30,028,640 |

The premise that these two closes agree does not hold for the fresh captures. Their
volumes are 18.65% and 19.87% of Yahoo's full-session totals. The other **62 of 64**
overlapping sessions in the requested Yahoo `range=3mo` response agree in every OHLC
field within one cent; that response actually spans **June 5–September 4, 2026**.

`/api/stocks?symbol=AAPL&interval=1d` returned 1,000 rows, September 12, 2022 through
September 4, 2026. Adding `endTime=1788557400000` returned an exactly equal array.
The historical branch in `app/procharts/app/api/stocks/route.ts` calls
`fetchLakeCandles` directly with `refreshTail: false`, bypassing the current snapshot
cache. The direct SQL check independently confirmed the stored values.

Both Yahoo chart hosts, `query1.finance.yahoo.com` and the adapter's
`query2.finance.yahoo.com`, agree on the target sessions.

## Where the bars came from

The direct read of `public.market_candles` found `source_provider = 'legacy'` on
the eight incomplete-session suspects and `alpaca_sip` on QCOM. AAPL's `ingested_at`
values are:

- August 7: `2026-08-07T14:21:33.912308Z`, **10:21:33 New York**, 51 minutes after open.
- August 11: `2026-08-11T14:18:10.322693Z`, **10:18:10 New York**, 48 minutes after open.

The other six low-volume discrepancies were also inserted during their sessions:
MSFT, AVGO, JPM, MA and PEP around 13:07 New York on August 7; META at 10:00 on
August 13. These timestamps, reduced volumes, narrower ranges and unfinished closes
fit stored intraday observations of a forming daily bar.

The original adapter in commit `2ae9933` (August 7) used Alpaca only for intraday
intervals. Its `ALPACA_INTRADAY_TIMEFRAMES` omitted `1d`; daily bars necessarily used
`fetchYahooCandles`. Although that old Alpaca path requested `feed=iex`, it was not
the original daily provider path. The same revision's gap fill requested the next
tail from `bounds.maxTime + 1`, explicitly excluding a later version of the last
stored key. Once another day's row existed, an incomplete daily bar became an
interior row that normal boundary gap filling would never revisit.

`legacy` is not an original provider receipt. `ingested_at` defaults to `now()`;
neither the upsert nor the table's six triggers updates it. It records first
insertion, not a complete write history. The precise original HTTP payload and any later revisions cannot be
reconstructed from these fields alone. The historical Yahoo path plus the database
timestamps and fresh provider comparisons make stale Yahoo observations the
supported explanation; they do not establish an exact original poll payload.

### Direct Alpaca comparison

Read-only requests used `timeframe=1Day`, `adjustment=split,spin-off`, August 1 through
September 5, with each feed selected explicitly. Alpaca's midnight New York daily
timestamps were aligned by session date, not compared directly with Yahoo's 09:30 keys.

| AAPL session | Feed | Open | High | Low | Close | Volume |
|---|---|---:|---:|---:|---:|---:|
| August 7 | SIP | 311.45 | 314.81 | 310.74 | 313.33 | 34,646,756 |
| August 7 | IEX | 311.395 | 314.785 | 310.76 | 313.29 | 1,073,989 |
| August 11 | SIP | 307.75 | 309.97 | 302.79 | 304.91 | 37,688,321 |
| August 11 | IEX | 307.665 | 309.91 | 302.86 | 304.885 | 1,321,762 |

SIP agrees with Yahoo's OHLC to the cent on both AAPL sessions; volumes differ
normally between providers. IEX matches neither bad production tuple. This current
IEX comparison does not support venue-only aggregation as the explanation.

## How widespread it is

The fixed sample covers 43 liquid US equities and three ETFs: AAPL, MSFT, NVDA,
AMZN, GOOGL, META, TSLA, AVGO, JPM, V, MA, UNH, XOM, WMT, COST, HD, PG, JNJ, ABBV,
BAC, KO, PEP, MRK, CVX, CRM, ORCL, NFLX, AMD, QCOM, INTC, CSCO, ADBE, DIS, NKE, MCD,
ABT, TMO, ACN, GE, CAT, GS, MS, WFC, SPY, QQQ, IWM.

Each symbol returned **252 matched completed sessions, September 5, 2025 through
September 4, 2026**. All 46 public API and Yahoo requests succeeded. There were no
duplicate session dates, null OHLC fields or missing sessions within the matched
span. Production had older history outside Yahoo's one-year response; those rows
were excluded from the denominator. The sample is not a random estimate of the
whole lake's error rate.

| Symbol | Session | High delta | Low delta | Production / Yahoo volume |
|---|---|---:|---:|---:|
| AAPL | 2026-08-07 | −1.000000 | 0 | 18.65% |
| AAPL | 2026-08-11 | 0 | +2.880005 | 19.87% |
| MSFT | 2026-08-07 | 0 | +0.389984 | 45.26% |
| META | 2026-08-13 | −6.099976 | +0.039978 | 18.60% |
| AVGO | 2026-08-07 | −0.019989 | 0 | 39.34% |
| JPM | 2026-08-07 | −0.915009 | +0.045013 | 41.57% |
| MA | 2026-08-07 | 0 | +1.294983 | 49.28% |
| PEP | 2026-08-07 | −0.610001 | 0 | 40.51% |
| QCOM | 2026-08-20 | 0 | +0.639996 | 99.98% |

Deltas are production minus Yahoo. There are five high differences and six low
differences; two bars have both, giving nine distinct bars. Strict `abs(delta) >
0.01`, a small float allowance (`> 0.01005`), and a difference greater than one
rounded cent all identify the same nine bars. Raw Yahoo quote OHLC is used, not
dividend-adjusted `adjclose`. Date matching uses `America/New_York`.

The wider OHLC check finds **15 differing bars across 13 symbols**, including seven
open differences and 14 close differences; 11 affected bars fall on August 7.
Thus a high/low-only repair list would miss six other price discrepancies.

### QCOM is a separate case

QCOM August 20 production is `[163.15, 165.11, 160.05, 160.74, 8508041]` for OHLCV.
That exactly matches a fresh SIP request. Yahoo reports low `159.41000366210938`
and volume `8509900`; its other OHLC fields agree to the cent. This row was inserted
on August 23 at `16:41:11.340118Z`, after the session had completed. IEX reports low
`160.07`, volume `213863`.

This audit establishes a Yahoo-versus-SIP disagreement, not which source's trade
eligibility or subsequent correction caused it. Do not blindly overwrite this SIP
tuple with Yahoo or group it with the incomplete AAPL observations.

## Why they remain, and the repair boundary

Commit `d318d9c` (August 22) added canonical daily SIP ingestion, whole-tuple
settlement checks and overlapping corrections. The running market-data image is
`sha-c00cb7ce1464daa7f9682d6e8e59b22ecfdb02d5`, which includes that change, the daily
timestamp fix `e9f7e17`, and adjustment fix `4ebc571`. Recent AAPL September 2–4
rows carry `alpaca_sip` provenance, confirming current SIP writes in the lake.

Current `tailCorrectionStart` in `services/market-data/src/gapfill.ts` only reaches
eight calendar days back from the newest stored daily key. With September 4 as
the latest daily bar, that starts August 27. All nine discrepancies are older.
`planGapFill` is boundary-based; existing interior values are not validated against
an upstream. The repaired live path therefore does not retrospectively repair this
historical residue.

Existing repair commands have different scopes: `repair-daily` repairs timestamp
phase anomalies, while `repair-adjustments` re-fetches existing `alpaca_sip` rows.
The eight correctly keyed `legacy` tuples do not qualify for either repair; QCOM is
already the tuple that a SIP re-fetch returns. PostgreSQL's
whole-row source ordering allows fresh SIP to replace legacy data if the affected
range is explicitly re-fetched.

The appropriate follow-up is an audited, bounded historical reconciliation through
the canonical adapter and persistence path. Record original and replacement tuples;
replace full OHLCV rows, not only highs/lows; include the other OHLC discrepancies;
keep QCOM's source disagreement explicit. Check revision/scanner refresh after any
repair. This investigation performed no repair, deploy, restart or direct data write.

As an indicator sanity check, the standard HLC3 CCI(20) on the fresh September 4
tail is **104.144764** using production versus **103.821380** using Yahoo. A fresh
TradingView scanner POST returned **103.823685** and close **319.97**. The remaining
small Yahoo/TradingView difference is not explained by this audit; the larger
production difference demonstrates why the input tuples matter. The frozen
`services/scanner/tests/fixtures/aapl-daily.ts` was left unchanged.

## Evidence and verification

- [Reproduction script](daily-candle-divergence-2026-09-06/reproduce-daily-audit.py):
  standard-library Python, bounded public GET requests, exchange-date matching,
  explicit completed-date cutoff, and offline replay of saved raw responses.
- [Comparison data](daily-candle-divergence-2026-09-06/comparison.json),
  [high/low CSV](daily-candle-divergence-2026-09-06/discrepancies.csv), and
  [all OHLC differences](daily-candle-divergence-2026-09-06/all-ohlc-discrepancies.csv)
  include exact tuples, denominators and per-symbol QA. The summary is an offline
  replay of public responses captured within 34 seconds starting at 11:26:02 UTC.
- [Provider/provenance evidence](daily-candle-divergence-2026-09-06/provenance.json)
  records direct lake observations, explicit SIP/IEX results and deployment facts
  without credentials or server connection details.

Run a new audit with:

```sh
rtk proxy python3 docs/qa/daily-candle-divergence-2026-09-06/reproduce-daily-audit.py \
  --output-dir /tmp/procharting-daily-audit-new
```

The full raw response archive is retained locally as
`~/.codex/artifacts/daily-candle-audit-2026-09-06/raw-captures.zip`; its hash is recorded
in the comparison data. To reproduce this exact audit without current network data,
extract the archive and add `--replay /path/to/extracted/raw --as-of 2026-09-06`,
using a new output directory. The script writes `summary.json` (archived here as
`comparison.json`), detailed CSVs and per-source quality findings.

Playwright navigated to the production API and repeated a same-origin `no-store`
fetch: HTTP 200, 1,000 rows, the same two AAPL tuples, and no browser console errors
or warnings. Browser network diagnostics confirmed the request; the browser was
closed without retaining screenshots. The targeted existing market-data upstream
and gap-fill regression suites passed (79 tests). A separate audit independently
recalculated the sample counts from the raw captures.
