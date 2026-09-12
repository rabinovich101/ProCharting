# Automatic trend line generalization validation

Run 2026-09-12T14:01:15.688Z; baseline `80c3230a3e21e123ae25842ef26117a942acfb52`; revised source SHA-256 `632190e30359c2824ea315045f6b4de45ef1a756ed23655faf8f02bf1cbd867e`.

**1679 checks passed:** 599 historical contexts, 120 repeatability, 240 price-unit scaling, and 720 length-bound cases. The frozen sample covers 60 instruments (57 US equities across sectors plus SPY/QQQ/IWM), daily and weekly, through 2026-09-11. Tactical regimes: 181 up, 264 down, 154 sideways.

## User examples

| Symbol / frame | Baseline projected values | Revised projected values |
|---|---|---|
| WDC 1d | support: 445.7727, 385.6 | resistance: 441.242; support: 445.7727, 385.6, 424.23 |
| WDC 1w | support: 21.0348 | support: 409.5513 |
| VST 1d | resistance: 157.0503, 161.3769, 160.3321; support: 135.662, 136.3943, 135.0687 | resistance: 160.3321, 161.2125; support: 135.662, 136.3943, 135.3839 |
| VST 1w | resistance: 237.0946; support: 144.0424, 152.0567 | resistance: 141.099; support: 144.0424, 152.0567, 114.671 |
| AAOI 1d | support: 99.3249 | resistance: 142.503; support: 99.3249 |
| AAOI 1w | support: 12.5273 | none |

WDC weekly now has rising support at 409.5513, with first confirmed touch 2025-11-17. Its current value alone does not establish an exact reproduction of the user-drawn August 2025 origin near $75. WDC daily's two established support geometries and VST daily's three approved green paths are preservation checks; converging endpoints alone do not make those paths duplicates.

VST weekly baseline resistance at 237.0946 had a 413-week interior gap and maximum 104.88 ATR separation from candles. The approved daily green supports also had long gaps, but their maximum separation was about 7.50–15.39 ATR. This explains why temporal gaps must be assessed together with price separation. All actual anchors, changed paths, contact distributions, and pair distances remain inspectable in `results.json`.

## Broad results and limits

Displayed line totals: 1978 baseline / 1976 revised; 182 contexts fewer, 201 more, 216 unchanged. Every emitted line passed finite geometry, confirmed anchor bounds, minimum touches, and configured side/length limits. Fewer lines are not automatically better, and this varied sample does not prove every stock or path is correct. The 20 most price-separated long gaps remain visible in `gap-audit.md` for further interpretation.

Default calculations across the historical matrix took 1419.2922 / 1953.3369 ms (baseline / revised), including JIT warmup. The separate 12-case stress run matched this exact source hash; revised mean times ranged 0.303–37.218 ms. All 12 rows are in `performance.json`. These are local diagnostics, not timing guarantees.

The separate threshold ablation compares 20 ATR with 12 ATR on the revised algorithm, not with baseline 80c3230. Across 120 raw chart tails it removed 55 lines and added 35 replacements; the removed lines include unannotated DIS daily support 96.93 and ORCL daily support 115.14. This is a selectivity tradeoff. See `detachment-20-vs-12-audit.json`; its raw ABBV tail differs from the conservative historical-cutoff treatment.

## Trend context and source quality

SMA and EMA 7/20/150/200 were calculated on both timeframes. 21 current instruments have weekly structural uptrends alongside daily structural declines and/or tactical corrections. VST is weekly structural up / daily structural down; WDC remains structurally up on both frames while its near-term direction declines. `correction-regimes.md` contains their MA levels and the complete conflict list for the separate correction-result worktree; `regimes.md` lists all instruments.

68/120 source responses were unconfirmed; 48 session groups contain 48 excess bars. Raw bars are preserved, including their effects on bar-index geometry, ATR, and moving averages. Daily-derived/API weekly comparisons found 42 discrepancies above 0.5% across 18334 overlapping weeks. Headers, timestamps, hashes, duplicate enumeration, and discrepancies are retained; source data was not silently repaired. ABBV has 715 Tuesday-labelled weekly buckets; the other 59 weekly fixtures are Monday-labelled. The generic historical-cutoff rule requires a full seven-day interval for non-Monday labels, so ABBV’s last ambiguous bucket is excluded from Friday comparisons.

## Reproduce

- `rtk proxy node --experimental-strip-types scripts/benchmarks/auto-trend-generalization-performance.mts`
- `rtk proxy node --experimental-strip-types scripts/benchmarks/auto-trend-generalization.mts`

Use `--fetch --fetch-only` only for missing snapshots; two workers pause between requests. `--refresh` explicitly replaces captures. `--baseline-only --focus=WDC,VST` audits the baseline without executing revised math. Detailed metric definitions, historical cutoff rules, and limitations are in `methodology.md`.
