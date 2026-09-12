# Auto Trend Lines improvement

The AAOI screenshot's three support lines at 99.41, 108.42, and 86.50 now resolve to one at 99.32. It follows the November base and repeated lows, matching the user's drawing closely. The selected line contacts 31 distinct daily sessions; the previous candidates contacted 16, 26, and 14 distinct sessions.

![AAOI with one selected support](aaoi-improved.png)

## Length settings

Open **Auto TL → Settings → Inputs**. The new fields are present by default and saved with the indicator:

| Desired structures | Minimum line length | Maximum line length |
|---|---:|---:|
| Automatic selection | 0 | 0 |
| Short, 20–60 bars | 20 | 60 |
| Long, at least 150 bars | 150 | 0 |
| A specific range | 150 | 250 |

Length is the bar-index distance from the first confirmed touch to the last, with inclusive limits. The projected tail does not count. Minimum 0 uses automatic sizing; maximum 0 has no upper bound. The limits filter genuine structures instead of cropping a long line into a shorter one. **Lookback bars** separately controls the history searched. If no valid structure meets the criteria, no line is forced. Contradictory positive limits raise the maximum to the minimum. Scanner filters retain built-in defaults, independently of custom chart settings.

![Indicator length settings](indicator-length-settings.png)

## Verification

- All 119,311 existing indicator assertions and 17 new focused tests pass, including mirrored fans, clean/recovered/broken support, parallel shelves, acceleration after gaps, sideways ranges, historical prefixes, rescaling, and length boundaries.
- Chart/scanner level parity and shared indicator helpers pass. The scanner's measured detection check is approximately 3.5 ms per symbol on its fixture.
- Three focused Playwright scenarios pass: rising/falling/sideways drawing, editable/persisted length bounds, and the real AAOI fixture. Four adjacent canvas scenarios also pass. Console/runtime errors were checked; settings were visually reviewed in both themes.
- The historical runner passes 288 cases across nine stocks on daily and weekly data, with SMA/EMA 7/20/150/200 trend context. Twelve dense 1,500-bar performance cases measure the additional grouping cost. See [method, results, timing, and source limitations](README.md).
- Targeted TypeScript checks pass for the new test and validation scripts. Changed app files pass ESLint. Full app typecheck remains blocked by the original missing `mdx/types`; baseline and updated shared-source lint have the same ten existing errors, with no new findings.

An exploratory synthetic comparison retained both reference geometries in 95 of 97 qualifying cases. Representative selection can still change a preferred hand-drawn fit, and the change does not guarantee fewer lines on every chart or predict investment returns. The source audit preserves five duplicate daily sessions and provider confirmation/cross-timeframe discrepancies instead of silently repairing the screenshot data.

## Weekly uptrend / daily correction

AAOI is a weekly structural uptrend with a daily tactical decline in the validation snapshot. Daily long-term averages are mixed, so its daily structural classification is sideways, not an established structural downtrend. The separate result worktree is `/Users/olegrabinovich/Documents/ooo/ProCharting-auto-trend-1W-up-1D-down`; its `correction-result.md` isolates the evidence and the exact tested implementation. The weekly SMA150/200 and EMA150/200 are rising; daily price is below the declining SMA7/20 and EMA7/20. This explains why a rising major support remains useful during the current correction.

## Delivery

Implementation worktree: `/Users/olegrabinovich/Documents/ooo/ProCharting-auto-trend-consensus`.

Branch: `codex/auto-trend-consensus-20260912`. This is a source-code delivery; production deployment remains pending.

Implementation commit: `99ced53`. The separate correction result is committed as `43e0a35` on `codex/auto-trend-1w-up-1d-down-20260912`; its calculation was rerun in that worktree and verified to return the same single AAOI support. Both branches are pushed, and task-owned temporary files and processes are cleaned.
