# Automatic trend line historical validation

Run: 2026-09-12T12:43:43.584Z. Baseline: `99fe17b96a179eb5e9ebe5109ecfae8698fdf120`. Frozen public data: 9 symbols, daily and weekly, as of 2026-09-11.

Reproduce: `rtk proxy node --experimental-strip-types scripts/benchmarks/auto-trend-market-validation.mts`. Add `--fetch` only to replace the frozen market snapshots.

## Method and limits

Compare unchanged defaults (pivot 5, lookback 750, 3 touches, 3 lines per side, tolerance 0.35 ATR) on five historical cutoffs. Each call sees only bars available at the cutoff; a weekly bar is excluded until its Friday. Market snapshots can contain subsequent vendor corrections; this is a historical prefix test, not a point-in-time vendor backtest. This tests line selection, not trading returns.

The revised algorithm selects the eligible line with the most raw candle-edge contacts within each shared path. Path grouping uses symmetric swing-contact agreement and requires shared coverage of at least half the longer touched span; transitive candidates must also share the winning line's nearby swing evidence. These guards retain separate shelves and paths. The display budget then ranks path winners by the existing overall quality score. Minimum and maximum length settings constrain confirmed first-to-last touch span; projection to the latest candle is separate. Different candidate winners can change anchors, slopes, and line counts, so this does not promise unchanged geometry or fewer lines in every chart.

Trend context uses SMA and EMA 7/20/150/200. Structural direction votes on 150/200 averages; tactical direction votes on 7/20. For each of four averages, price position outside a 0.5% band and average slope outside a 0.25% band each cast one vote; 6 of 8 votes give up/down, otherwise sideways. Slopes cover 20 daily or 4 weekly bars. These explicit validation labels are not a new chart indicator or a universal definition of trend.

Independent candle contacts count each raw low (support) or high (resistance) within 0.35 Wilder ATR(14) of the rendered line from its first index. Raw bar contacts and unique contacted session dates are reported separately because the source contains duplicate daily sessions. Consecutive candle contacts are counted separately, while the indicator’s touches describe its swing-contact evidence. Fewer lines alone is not proof of better market predictions.

The API marked 10 of 18 captured responses as unconfirmed, including AAOI daily. That response reproduces all three screenshot lines and the closing price exactly, but the server flag is preserved as a data-quality limitation; confirmed and unconfirmed responses are not silently treated as equivalent. All fixtures passed finite OHLCV, price-range, ascending timestamp, and moving-average warmup checks.

Session-date audit found 5 duplicate session groups and 5 excess bars across the 18 fixtures: AAOI/1d (2026-09-08); AAPL/1d (2026-09-08); MSFT/1d (2026-09-08); NVDA/1d (2026-09-08); PFE/1d (2026-09-08). Distinct timestamps passed the ascending-timestamp check but represent the same exchange session. Raw bars are preserved to reproduce the screenshot, so raw ATR, bar-index line geometry, and SMA/EMA values also retain this source defect. The per-fixture enumeration, including every zero-duplicate fixture, is in `source-quality.json`. This validation does not repair the live candle feed.

Daily candles aggregated to weeks were compared against 2799 overlapping API weekly bars; 3 differed by more than 0.5% in at least one OHLC field. Details: [{"symbol":"NVDA","week":"2026-08-03","maximumOhlcDifferencePercent":0.893},{"symbol":"TGT","week":"2026-08-24","maximumOhlcDifferencePercent":1.6853},{"symbol":"KO","week":"2026-09-07","maximumOhlcDifferencePercent":0.521}]. Vendor data is preserved without silent repairs. AAOI has no differences above this threshold.

## Results (90 contexts)

Baseline computation: 207.2858 ms total. Revised computation: 246.3385 ms total. Single local run includes JIT warmup and is diagnostic, not a stable microbenchmark.

Historical line totals: 275 baseline versus 269 revised; 15 contexts have fewer lines, 10 have more, and 65 have the same count.

The separate 12-case stress benchmark uses 1500 oscillating bars, maximum display capacity, and five alternating timed rounds after warmup. Grouping considers candidate families before applying the line display cap, so its added work is visible especially on dense, permissive inputs. These local mean times are a performance tradeoff, not a guarantee across machines. Both reports reference source SHA-256 `6f70f10db0e0e8688ceb5472e7c046c913001efc3919ddbb2ad7db0f3acd6a58`. Reproduce with `rtk proxy node --experimental-strip-types scripts/benchmarks/auto-trend-performance.mts`; detailed median/maximum timings are in `performance.json`.

| Pivot bars | ATR tolerance | Baseline mean ms | Revised mean ms |
|---:|---:|---:|---:|
| 2 | 0.1 | 20.189 | 26.162 |
| 5 | 0.1 | 12.083 | 16.143 |
| 20 | 0.1 | 1.44 | 1.386 |
| 2 | 0.35 | 19.131 | 25.772 |
| 5 | 0.35 | 18.677 | 24.714 |
| 20 | 0.35 | 0.3 | 0.396 |
| 2 | 1 | 22.728 | 27.942 |
| 5 | 1 | 25.593 | 30.434 |
| 20 | 1 | 0.295 | 0.328 |
| 2 | 3 | 22.67 | 28.039 |
| 5 | 3 | 25.363 | 31.455 |
| 20 | 3 | 0.194 | 0.195 |

Coverage: {"up":37,"down":28,"sideways":25}. Additional checks passed: 54 parameter/determinism cases, 36 price-unit scaling cases, and 108 length-limit cases. Length cases cover automatic bounds, 20-60 bars, 150+ bars, maximum-only 40 bars, normalization of minimum 80 / maximum 40, and 1000-1500 bars; every emitted line's confirmed touch span obeys its normalized limits. Empty output is allowed when the requested span has no valid structure. Every historical case checks finite output, line geometry, confirmed anchor bounds, minimum touch count, and per-side limits. AAOI explicitly asserts exact screenshot reproduction, one revised support near the selected middle path, and more candle contacts than every baseline support.

| Symbol | 1W structural / tactical | 1D structural / tactical | Current daily phase | 1W structural up + 1D tactical down |
|---|---|---|---|---|
| AAOI | up / down | sideways / down | down near-term trend | yes |
| AAPL | up / up | up / up | up near-term trend | no |
| MSFT | up / up | up / sideways | consolidation / mixed signals | no |
| NVDA | up / up | up / sideways | consolidation / mixed signals | no |
| PFE | sideways / up | up / sideways | consolidation / mixed signals | no |
| TGT | up / up | up / sideways | consolidation / mixed signals | no |
| KO | up / up | up / sideways | consolidation / mixed signals | no |
| SPY | up / up | up / sideways | consolidation / mixed signals | no |
| TSLA | up / sideways | down / up | rebound within long-term downtrend | no |

## AAOI screenshot reproduction

Latest close: 105.36; 1500 bars.

| Version | Side | Projected latest value | Swing touches | Raw bar contacts | Unique contacted sessions | First contact | Last touch |
|---|---|---:|---:|---:|---:|---|---|
| baseline | support | 99.4078 | 4 | 16 | 16 | 2026-01-26 | 2026-09-03 |
| baseline | support | 108.4206 | 4 | 27 | 26 | 2025-11-21 | 2026-08-24 |
| baseline | support | 86.4952 | 6 | 14 | 14 | 2025-11-14 | 2026-07-29 |
| revised | support | 99.3249 | 5 | 31 | 31 | 2025-11-14 | 2026-09-03 |

## Historical output matrix

| Symbol | Interval | Cutoff | Structural / tactical | Baseline lines | Revised lines |
|---|---|---|---|---:|---:|
| AAOI | 1d | 2024-06-28 | down / down | 2 | 2 |
| AAOI | 1d | 2024-12-31 | up / sideways | 3 | 3 |
| AAOI | 1d | 2025-04-08 | down / down | 3 | 3 |
| AAOI | 1d | 2025-10-31 | up / up | 4 | 3 |
| AAOI | 1d | 2026-09-11 | sideways / down | 3 | 1 |
| AAOI | 1w | 2024-06-28 | sideways / down | 2 | 1 |
| AAOI | 1w | 2024-12-31 | up / up | 0 | 0 |
| AAOI | 1w | 2025-04-08 | sideways / down | 3 | 3 |
| AAOI | 1w | 2025-10-31 | up / up | 4 | 4 |
| AAOI | 1w | 2026-09-11 | up / down | 1 | 1 |
| AAPL | 1d | 2024-06-28 | up / up | 2 | 2 |
| AAPL | 1d | 2024-12-31 | up / sideways | 3 | 3 |
| AAPL | 1d | 2025-04-08 | down / down | 0 | 0 |
| AAPL | 1d | 2025-10-31 | up / up | 1 | 1 |
| AAPL | 1d | 2026-09-11 | up / up | 3 | 3 |
| AAPL | 1w | 2024-06-28 | up / up | 4 | 5 |
| AAPL | 1w | 2024-12-31 | up / up | 3 | 3 |
| AAPL | 1w | 2025-04-08 | up / down | 5 | 6 |
| AAPL | 1w | 2025-10-31 | up / up | 4 | 4 |
| AAPL | 1w | 2026-09-11 | up / up | 4 | 4 |
| MSFT | 1d | 2024-06-28 | up / up | 6 | 5 |
| MSFT | 1d | 2024-12-31 | sideways / sideways | 3 | 3 |
| MSFT | 1d | 2025-04-08 | down / down | 0 | 0 |
| MSFT | 1d | 2025-10-31 | up / sideways | 1 | 1 |
| MSFT | 1d | 2026-09-11 | up / sideways | 3 | 2 |
| MSFT | 1w | 2024-06-28 | up / up | 3 | 3 |
| MSFT | 1w | 2024-12-31 | up / up | 5 | 6 |
| MSFT | 1w | 2025-04-08 | up / down | 3 | 2 |
| MSFT | 1w | 2025-10-31 | up / up | 2 | 3 |
| MSFT | 1w | 2026-09-11 | up / up | 6 | 6 |
| NVDA | 1d | 2024-06-28 | up / sideways | 3 | 3 |
| NVDA | 1d | 2024-12-31 | up / down | 6 | 6 |
| NVDA | 1d | 2025-04-08 | down / down | 0 | 0 |
| NVDA | 1d | 2025-10-31 | up / up | 4 | 4 |
| NVDA | 1d | 2026-09-11 | up / sideways | 5 | 5 |
| NVDA | 1w | 2024-06-28 | up / up | 0 | 0 |
| NVDA | 1w | 2024-12-31 | up / sideways | 1 | 1 |
| NVDA | 1w | 2025-04-08 | up / down | 4 | 4 |
| NVDA | 1w | 2025-10-31 | up / up | 2 | 1 |
| NVDA | 1w | 2026-09-11 | up / up | 4 | 3 |
| PFE | 1d | 2024-06-28 | down / sideways | 4 | 3 |
| PFE | 1d | 2024-12-31 | down / sideways | 6 | 6 |
| PFE | 1d | 2025-04-08 | down / down | 4 | 5 |
| PFE | 1d | 2025-10-31 | sideways / sideways | 3 | 4 |
| PFE | 1d | 2026-09-11 | up / sideways | 6 | 5 |
| PFE | 1w | 2024-06-28 | down / sideways | 3 | 3 |
| PFE | 1w | 2024-12-31 | down / down | 4 | 4 |
| PFE | 1w | 2025-04-08 | down / down | 4 | 4 |
| PFE | 1w | 2025-10-31 | down / sideways | 3 | 3 |
| PFE | 1w | 2026-09-11 | sideways / up | 1 | 1 |
| TGT | 1d | 2024-06-28 | sideways / sideways | 2 | 2 |
| TGT | 1d | 2024-12-31 | down / up | 4 | 4 |
| TGT | 1d | 2025-04-08 | down / down | 0 | 0 |
| TGT | 1d | 2025-10-31 | down / sideways | 2 | 3 |
| TGT | 1d | 2026-09-11 | up / sideways | 6 | 6 |
| TGT | 1w | 2024-06-28 | down / down | 3 | 3 |
| TGT | 1w | 2024-12-31 | down / down | 5 | 5 |
| TGT | 1w | 2025-04-08 | down / down | 2 | 3 |
| TGT | 1w | 2025-10-31 | down / sideways | 4 | 5 |
| TGT | 1w | 2026-09-11 | up / up | 1 | 1 |
| KO | 1d | 2024-06-28 | up / sideways | 3 | 3 |
| KO | 1d | 2024-12-31 | down / down | 3 | 3 |
| KO | 1d | 2025-04-08 | up / down | 6 | 5 |
| KO | 1d | 2025-10-31 | sideways / sideways | 6 | 6 |
| KO | 1d | 2026-09-11 | up / sideways | 6 | 5 |
| KO | 1w | 2024-06-28 | up / up | 3 | 2 |
| KO | 1w | 2024-12-31 | sideways / down | 3 | 3 |
| KO | 1w | 2025-04-08 | up / up | 3 | 3 |
| KO | 1w | 2025-10-31 | up / sideways | 4 | 4 |
| KO | 1w | 2026-09-11 | up / up | 2 | 1 |
| SPY | 1d | 2024-06-28 | up / up | 4 | 4 |
| SPY | 1d | 2024-12-31 | up / down | 4 | 4 |
| SPY | 1d | 2025-04-08 | down / down | 0 | 0 |
| SPY | 1d | 2025-10-31 | up / up | 4 | 4 |
| SPY | 1d | 2026-09-11 | up / sideways | 4 | 4 |
| SPY | 1w | 2024-06-28 | up / up | 3 | 3 |
| SPY | 1w | 2024-12-31 | up / up | 3 | 3 |
| SPY | 1w | 2025-04-08 | up / down | 4 | 4 |
| SPY | 1w | 2025-10-31 | up / up | 3 | 2 |
| SPY | 1w | 2026-09-11 | up / up | 3 | 3 |
| TSLA | 1d | 2024-06-28 | sideways / up | 1 | 1 |
| TSLA | 1d | 2024-12-31 | up / sideways | 3 | 3 |
| TSLA | 1d | 2025-04-08 | down / down | 1 | 1 |
| TSLA | 1d | 2025-10-31 | up / up | 3 | 3 |
| TSLA | 1d | 2026-09-11 | down / up | 4 | 5 |
| TSLA | 1w | 2024-06-28 | down / up | 2 | 2 |
| TSLA | 1w | 2024-12-31 | up / up | 1 | 1 |
| TSLA | 1w | 2025-04-08 | sideways / down | 2 | 2 |
| TSLA | 1w | 2025-10-31 | up / up | 1 | 1 |
| TSLA | 1w | 2026-09-11 | up / sideways | 4 | 4 |

Full SMA/EMA levels, slopes, line anchors, contact dates, data response headers, and fixture SHA-256 hashes are in `results.json`. Frozen unmodified OHLCV arrays are in `fixtures/`.
