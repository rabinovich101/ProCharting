# Scanner New High / New Low production audit — 2026-09-06

The scanner's available high/low values and preset matches agreed with independently aggregated stored daily candles across all **12,741 stock candidates** in the captured production snapshot. This establishes accuracy against the stored source data at each symbol's snapshot time. It does not establish complete listing history, complete coverage of every trading session, or current market quotes for every stock.

## Scope and method

- Production site: `https://procharts.thefiscalwire.com/scanner`.
- Snapshot captured at **2026-09-06 09:53:18 UTC**; daily metric writer version: `scanner-v5`.
- The screenshots showed 12,578 candidates. The captured production universe contained 12,741; counts can change as ingestion and snapshot refresh progress.
- Read-only PostgreSQL transactions inspected every stock's daily snapshot, the source candle at that timestamp, earliest/latest stored daily timestamps, and independently calculated `max(high)` / `min(low)` over the requested ranges. Calendar-month/year boundaries used PostgreSQL calendar arithmetic; day/week boundaries used elapsed milliseconds.
- Historical aggregates used sequential bounded batches and statement timeouts. No database data, scanner caches, service state, environment files, or deployment configuration were changed.
- Full-universe production `/scan` requests checked both New High and New Low for every preset. Four custom requests returned the levels for 1D, 1W, 50W and 1Y before final pagination.
- Coverage thresholds were independently checked for every allowed custom count: 1–3,650 days, 1–520 weeks, 1–120 months and 1–10 years (**4,300 count/unit combinations**). This is a coverage audit for every count, not a claim that every one of those values was issued as a separate live API request.

## Source-value and match results

**209,262 available high/low values compared; zero mismatches.** This comprises 116,970 preset values and 92,292 custom values. The comparisons cover every candidate with sufficient history for the five presets and the four representative custom windows below. The 4,300-period coverage check is separate from this representative-window source-value audit.

For every stock, the scanner's daily high, low and close exactly matched its source candle at `asOf`; no invalid daily snapshot OHLC relationships were found. Every snapshot had a source candle at the same timestamp, and no symbol had a later stored daily candle than its scanner snapshot during the capture.

| Period | Eligible stocks | Missing history | New High matches | New Low matches |
| --- | ---: | ---: | ---: | ---: |
| 52W | 10,315 | 2,426 | 442 | 265 |
| 1M | 12,340 | 401 | 1,336 | 1,100 |
| 3M | 11,821 | 920 | 851 | 568 |
| 6M | 11,268 | 1,473 | 631 | 360 |
| All stored history | 12,741 | 0 | 563 | 315 |

Preset result sets had **zero false positives and zero false negatives** against independent source-based membership. New High uses the current daily candle's high; New Low uses its low. The period includes the current candle. The table's eligible count describes available period history; stocks with insufficient history are explicitly excluded.

| Custom period | Eligible stocks | Missing history | High/low values compared |
| --- | ---: | ---: | ---: |
| 1D | 12,740 | 1 | 25,480 |
| 1W | 12,704 | 37 | 25,408 |
| 50W | 10,391 | 2,350 | 20,782 |
| 1Y | 10,311 | 2,430 | 20,622 |

Custom requests used a nonnegative distance below the high to return all eligible candidates. Both the returned high and low levels were compared with the independent source aggregates. These custom candidate sets had zero false positives or false negatives against independently calculated history eligibility.

## Why the screenshot showed zero results and a warning

The screenshot selected **Above high → Greater than → 1%**. The high for a period already includes the current daily candle. A valid daily close cannot be more than 1% above that same period's highest high. The equivalent positive **Below low** direction is also impossible. These directions are unsuitable choices for this inclusive-period filter; removing them from the editor is appropriate. A prior-period breakout would need a separately defined baseline that excludes the current session.

The one missing 1D stock was **TRBG**:

| Evidence | Value |
| --- | --- |
| Scanner snapshot | 2026-09-03 20:00:00 UTC |
| Earliest stored daily candle | 2026-09-03 13:30:00 UTC |
| Latest stored daily candle | 2026-09-03 20:00:00 UTC |
| Candles in `[asOf − 1 day, asOf]` | 2 |
| Source candle at exact snapshot timestamp | Present |
| Candle on/before the prior-day boundary | Absent |

This was an actual history shortage. The request evaluated every candidate it could; it was not truncated to a most-traded candidate cap. The previous generic “most-traded” / “narrow the other filters” explanation misidentified the cause. A history notice should state how many candidates lack the requested history without implying that narrowing the scan repairs their data.

Longer periods legitimately exclude more candidates. In the captured universe, 1W lacked 37 histories, 1M lacked 401, 3M lacked 920, 6M lacked 1,473, 52W lacked 2,426 and 10Y lacked 8,220. The fixed-period keys were absent exactly where the independently calculated boundary coverage was missing. They were not invented from shorter histories.

## Freshness and interpretation limits

| Daily snapshot date (UTC) | Stocks |
| --- | ---: |
| 2026-09-04 | 5,485 |
| 2026-09-03 | 7,045 |
| 2026-09-02 | 32 |
| 2026-09-01 | 28 |
| 2026-08-31 | 23 |
| 2026-08-28 | 6 |
| 2026-08-27 | 31 |
| 2026-08-26 | 16 |
| 2026-08-25 | 7 |
| 2026-08-24 | 4 |
| 2026-08-21 | 8 |
| 2026-08-14 | 1 |
| 2026-08-07 | 1 |
| 2026-08-06 | 52 |
| 2026-07-20 | 1 |
| 2026-07-17 | 1 |

These are snapshot dates, not proof that every older row should have traded on the next session. The audit did not independently query an exchange or market-data vendor for every symbol. In particular, it cannot certify that all candidates reflect the latest market session.

“All Time” means **all available stored daily history**. The lake does not prove coverage back to each security's listing date, so it cannot certify a lifetime record. A truthful label/help text must retain that qualification.

For a finite period, the current coverage contract requires a stored candle on/before the beginning and a candle at the snapshot timestamp. That establishes the outer boundaries; it does not prove that no trading sessions are missing inside the window. The audit verified the implementation and its available stored data, and did not expand into repairing or independently certifying the ingestion universe.

Custom days/weeks are elapsed calendar periods, not a count of trading bars. Fifty-two weeks means 364 days and can differ from a calendar year. Calendar months/years clamp month-end and leap-day boundaries.

## Performance observation

After all audit SQL had stopped, a public `/api/scanner` request for **10Y** returned **HTTP 200 in 8.394 seconds** at approximately **2026-09-06 10:13 UTC**. It reported 12,741 candidates, 4,521 evaluated/matching candidates, 8,220 with insufficient history and a 20-row page. The app's 20-second proxy timeout was not reproduced in this observation.

This was the audit's first successful 10Y request. No caches were cleared, and the preceding historical audit may have warmed database pages; this is not a cold-disk benchmark. A Python HTTP client attempt was rejected with HTTP 403 before returning scanner data; the curl request above successfully exercised the public path. An earlier 50W internal-service request took approximately 44 seconds while historical audit SQL was running, so that observation describes concurrent audit load and is not an idle baseline.

The proposed query optimization was validated separately in the local PostgreSQL test environment: candidates without boundary history skip the range aggregate. It was not deployed as part of this read-only production audit. No additional heavy production checks were run after the idle request.
