> Superseded deployment assessment: PR #378 caused stock chart loading failures
> and was rolled back on 2026-09-08. The original data investigation below remains
> useful, but its implementation and validation did not establish rollout safety.
> See [the incident record](stock-chart-recovery-2026-09-08.md).

# MNST candle integrity evidence — 2026-09-08

Status: root cause reproduced; implementation and isolated database/browser verification complete. Production deployment and reconciliation are outstanding.

## Finding

The low dots are real daily candles already adjusted for MNST’s **2-for-1 split effective 2026-08-11**. Most surrounding stored candles still use the previous price basis. Deleting low candles would delete valid market history and retain the stale data.

Yahoo’s chart response independently reports the split event at `1786455000` (2026-08-11 13:30 UTC). Its current historical OHLC and volume explain both price populations in the captured lake response.

## Comparison

The lake capture contains 5,000 daily rows, from 2006-10-18 through 2026-09-04. A fresh public Yahoo daily response covers the same range with 5,001 rows. Join by UTC trading date; compare every open, high, low, and close, not close alone.

- **4,956 rows:** lake OHLC is 2× current adjusted Yahoo OHLC; all 4,956 lake volumes are half the provider volume.
- **44 rows:** lake OHLC matches the current adjusted basis. These comprise **25 isolated pre-split candles** and **19 sessions on or after the split date**.
- **25 isolated candles:** each matches current adjusted OHLC while both adjacent lake rows use the stale 2× basis. This reproduces the screenshot’s low dots without involving rendering or indicator code.
- **0 rows:** unmatched or outside these two price classes. Classification tolerance is 0.2% relative to the expected factor; maximum observed relative OHLC error after accounting for the factor is approximately 0.026%.
- **2026-08-10 is absent from the lake** and present in the provider response. The capture alone does not establish why this separate session is missing.

The earlier 2015-onward Yahoo capture gives the same result: 2,935 overlapping rows, with 2,893 stale 2× rows and 42 current-basis rows, including 23 isolated candles. Extending the provider history confirms two additional isolated candles in 2010 and 2014.

## Concrete samples

| Trading date | Lake close | Current adjusted close | Interpretation |
| --- | ---: | ---: | --- |
| 2015-07-15 | 23.3533325195 | 11.6766672134 | Previous basis |
| 2015-07-16 | 11.6400003433 | 11.6400003433 | Valid adjusted candle; appears as a low dot |
| 2015-07-17 | 23.3433322906 | 11.6716670990 | Previous basis |
| 2026-08-05 | 94.4599990845 | 47.2299995422 | Previous basis |
| 2026-08-06 | 47.0800018311 | 47.0800018311 | Valid adjusted candle; appears as a low dot |
| 2026-08-07 | 90.3600006104 | 45.1800003052 | Previous basis |
| 2026-08-11 | 45.5299987793 | 45.5299987793 | First split-effective session |

[Compact raw evidence](mnst-candle-integrity-2026-09-08/mixed-split-basis.json) preserves full timestamp/OHLC/volume tuples for three neighboring-candle groups, all 25 isolated dates, split events, comparison counts, and source hashes. It contains public market data only; no credentials or account data. The full 5,000-row response is intentionally not committed.

## Method and limits

Source captures: `/tmp/mnst-investigation/lake.json` (existing live lake response), `yahoo-daily.json`, `yahoo-year.json`, and a fresh `yahoo-full.json` fetched on 2026-09-08. The public provider URL and exact source SHA-256 hashes are recorded in the compact evidence. Historical split events in the full response are 2012-02-16 (2:1), 2016-11-10 (3:1), 2023-03-28 (2:1), and 2026-08-11 (2:1).

This verifies a mixed adjustment basis at the data boundary. It does not by itself identify which writer originally introduced each stale row; that requires the code and runtime investigation. Small provider/feed differences remain possible: six of the 44 current-basis rows have volume differences, while every stale row has the exact split-related half-volume relationship. The evidence does not justify a generic outlier filter, dropping isolated sessions, or scaling all stored rows indiscriminately.

## Follow-up verification

- [x] Confirm split event and compare all overlapping OHLC tuples.
- [x] Preserve concise, sanitized, reproducible examples.
- [x] Record implementation and targeted regression-test results.
- [x] Record post-repair MNST data and browser/DevTools verification.


## Cause and prevention

The earlier HON correction changed SIP requests from split-only to
`split,spin-off`, but its historical repair covered SIP rows only. MNST's older
Yahoo/legacy history and retained client/server prefixes could survive that
repair. Ordinary refresh revisits only eight calendar days, which cannot bring
older split-adjusted history onto one basis.

The service now tracks effective split events and a per-symbol adjustment epoch.
A changed event set, or an unverified initial baseline that predates a split,
reconciles all stored intervals from authoritative provider tuples. Audits,
replacements, and the epoch publish atomically. Fetches capture and verify the
epoch before persisting; historical provider requests that omit recent events
trigger a fresh compact split check. Incomplete provider coverage and concurrent
changes fail closed. HTTP/SSE carry the epoch, and server/browser caches invalidate
all retained history on a change. No candle is hidden or removed because its price
looks unusual.

## Isolated real-data repair

The actual runtime repair was exercised against a disposable PostgreSQL database
seeded with the captured 5,000 MNST tuples and live Yahoo/SIP providers. It finished
in approximately 3.2 seconds, preserved all 5,000 timestamps, advanced the epoch
to 1, and left **zero isolated lower points**. The audit contained 4,983 whole-row
replacements. Final sources were 3,465 Yahoo, 1,518 SIP, and 17 unchanged legacy
rows; those remaining rows already matched canonical OHLCV. A second check kept
epoch 1 without repeating the repair.

The API capture does not expose stored provider tags. This simulation assigned
legacy provenance to the captured tuples; the resulting source counts are not an
audit of production provenance. The previously missing August 10 session remains
an independent coverage issue because adjustment repair preserves existing keys.

## Verification and release limits

- Final market-data suite: **310 passed**, three optional database tests skipped.
  The separate PostgreSQL adjustment suite passed **13 tests** with no skips,
  covering atomic repair, missing keys, concurrent checks/writes, metadata changes
  during staging, disconnected clients, historical event windows, HTTP epochs,
  and rejection of stale external ingest during the metadata cache interval.
- Repair tests exercise source precedence and all-or-none PostgreSQL updates.
  All **58 upstream tests** and **16 server tests** passed. Stock gateway/stream
  and browser candle-loading regressions also passed; the final gateway/browser
  review passed **48 focused tests**.
- Persistent Playwright regression covers a 1,500-bar cached prefix, a corrected
  1,000-bar response, late old HTTP/SSE responses, and same-epoch recovery after
  pending status. Final Chromium coverage also rejects two unconfirmed cached
  responses during repair, preserves a newer pending epoch, and ignores delayed
  older pending events. Temporary actual-data QA loads all 5,000 MNST candles, reloads
  IndexedDB, replaces the basis, and rejects a delayed obsolete epoch response.
- The recent chart and a 1,920-pixel historical view spanning 2013–2026 were visually
  inspected. Chrome DevTools reported zero runtime exceptions and console errors.
  Temporary browser screenshots and test files are removed after review.
- Market-data TypeScript build passed. App TypeScript remains blocked only by the
  pre-existing missing `mdx/types` declaration. Full-file backend lint exposes 12
  pre-existing errors (verified against the baseline); scoped changed modules pass without unrelated refactoring.

Deploy migration 029 before the new market-data service, then the website. The
service health check requires the new tables. First MNST access or backfill then
performs the audited repair; until its commit, affected reads remain retryable.
Production was not modified during this investigation.

The automatic repair stages at most 250,000 stored rows per symbol and requires
provider coverage for every stored interval. Unavailable or oversized historical
series remain pending for operator reconciliation. The event detector covers
stock splits; provider-policy changes such as spin-off adjustments still use the
explicit audited repair workflow.
