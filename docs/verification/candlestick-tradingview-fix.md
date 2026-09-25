# Candlestick TradingView parity fixes

The fixes were deployed September 25, 2026 at revision
`38a7cb0e14ed3b2f2e0bb7d2e20ff34073c350e7`
([deployment 36138574484](https://github.com/rabinovich101/ProCharting/actions/runs/36138574484)).
After repair, **all 13,552 fresh candle-based pattern comparisons matched TradingView**.
The 13 targeted live scanner checks also matched all 15 flags with complete coverage.

## Changes and repair

The [original audit](candlestick-tradingview-audit.md) found comparison precision
and terminal-quote gaps. The detector now rounds comparison operands to nine
fractional digits while preserving full-precision arithmetic, including Pine's
midpoint and relative-shadow formulas. `scanner-v11` refreshes corrected flags;
older `Candle.*` fields are withheld while other compatible indicator fields remain
available.

Yahoo parsing now recognizes a terminal flat, zero-volume observation at the
provider-declared regular-session end even when the quote clock advances beyond
it. Historical trading periods handle metadata that already describes the next
session. This session-boundary rule preserves in-session rows; the existing exact
quote-clock check remains separate.

The separate `repair-terminal-quotes` command defaults to a dry run. It uses the
Alpaca calendar for confirmed US stock exchanges and native 1m/5m/15m/30m/1h rows.
Applying requires a new audit file, flushes original row data before deletion,
checks the full tuple and exact ingestion timestamp against concurrent rewrites,
and uses existing deletion triggers to advance source revisions and queue refreshes.

Production repair removed 910 observations across 108 symbols and 365 native
series: 124 initially, then 786 with lossless session precision, with no final
conflicts. PostgreSQL's existing `extra_float_digits=0` setting had rounded text
values and caused 786 false concurrency conflicts in the initial attempt.
Session-only `PGOPTIONS` preserved exact values for the second pass; no environment
file or server setting changed. Follow-up CLI hardening, verified in source but separate from the deployed
revision above, decodes `float8send` bytes independently of that setting and is
covered by the 11-case PostgreSQL-backed regression suite. The final dry run checked 86 remaining candidates and planned zero deletions.

## Saved comparison and tests

The final detector, including the Pine midpoint correction, was replayed against
immutable original captures. [Structured evidence](candlestick-tradingview-fix-evidence.json)
records source and payload hashes.

| Scope                                              | Comparisons | Before differences | After differences |
| -------------------------------------------------- | ----------: | -----------------: | ----------------: |
| 5,195 TradingView OHLC rows × seven shape patterns |      36,365 |                 14 |                 0 |
| 200 production daily histories × 44 patterns       |       8,800 |                  0 |                 0 |
| 12 symbols × nine other intervals × 44 patterns    |       4,752 |                 12 |                12 |

The last row deliberately retains the old marker rows. An audit-only copy that
removes the final flat, zero-volume 16:00 New York marker resolves all 12 differences.
This diagnostic is separate from the fresh production result below.

The actual corrected parser also handled both original Yahoo AAPL payloads without
metadata changes: five-minute output changed from 391 to 390 candles and hourly
output from 36 to 35. Both markers disappeared and preceding real candles remained.

The scanner suite passed 370 cases with no failures; its one skipped optional
PostgreSQL case passed separately, covering all 371 cases. Market data passed 389
cases with no failures and one skip because real `flock` is unavailable on macOS.
The repair suite passed 11/11, including the text-precision regression and conditional
deletion in PostgreSQL. Provider tests passed 106/106 after the final type annotation.
The market-data build and market-data/scanner/app TypeScript checks passed.

## Fresh production comparison

Collection ran at 13:21:05–13:22:59 UTC; scoped scanner retries finished at 13:26:35
UTC, before the US regular session opened. The verifier did not remove or modify
live candles.

| Scope                                                  | Comparisons | Differences |
| ------------------------------------------------------ | ----------: | ----------: |
| 200 stocks × 44 daily patterns                         |       8,800 |           0 |
| 12 stocks × nine other intervals × 44 patterns         |       4,752 |           0 |
| Prior ten precision-affected stocks, live scanner      |    12 flags |           0 |
| AAPL bearish Marubozu at 5/30/60 minutes, live scanner |     3 flags |           0 |

Six initial text searches included unrelated candidates still rebuilding. Five
absent negative flags were therefore unknown, rather than pattern mismatches;
XPON's returned flags already matched. Each retry used the supported `SYMBOL full
company name` query, first proving an unfiltered result containing only the intended
stock. All six filtered retries returned HTTP 200 with one candidate, one evaluation,
and complete coverage. Original broad queries remain in the evidence.

TradingView MCP `stock_prices` and `advanced_candle_pattern` were repeated at 13:07
UTC. The AEXA exchange was corrected from AMEX to NYSE. The MCP candle tool reports
consecutive growth and body ratios, not the 44 named flags; those came from the
read-only TradingView scan endpoint with OHLC and timestamps in the same response.

All 84 intraday/session-derived current OHLC tuples match TradingView exactly.
Daily OHLC matches within 1e-6 for 197/200 stocks. Weekly/monthly prices still differ
by provider, and period timestamps use midnight versus session-open anchors.
Matching flags do not establish general candle-data parity.

At 13:25 UTC all 412 comparison/repair target series had v11 snapshots, matching
source revisions and latest timestamps, with readiness flags present. No audited
deleted keys remained. A strict bitwise OHLC diagnostic differed in 240 snapshots
by at most 5.12e-13 due to ordinary worker text precision; this did not indicate
stale revisions or produce a sampled flag difference. The wider rebuild was still
running: 12,298 of 68,371 snapshots were v11 at 13:23 UTC. Older pattern fields
remain withheld until rebuilt; this report does not claim global coverage.

## Browser proof and artifacts

Both focused candlestick Playwright cases passed in 13.7 seconds. They check all
44 choices, intervals, OR selection, local saved-screen restoration, select/clear
all, independent interval chips, and the 390px layout. CDP recorded no runtime
exceptions or console errors and six scanner HTTP 200 responses. Neither trace
contained page, HTTP, or request failures.

The browser cases use three synthetic scanner rows and mocked account storage;
they prove UI wiring and local persistence. Screenshots were inspected and removed
with traces and test output. Port 3100 was released; pre-existing build directories
and TypeScript configuration were preserved.

Full captures and replay tools remain in `.cache/verification/candlestick-tv-fix/`.
Fresh results are in `live-postrepair-20260925-1320/`, with immutable broad queries
and scoped retries. Monthly filenames use `monthly` to avoid `1m`/`1M` collisions.
The saved observations are from the September 24 regular session; later bars may
produce different pattern results.
