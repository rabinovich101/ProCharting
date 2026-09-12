# AAOI: weekly uptrend with daily correction

Implementation snapshot: `99ced53` on a separate result worktree. Data through 2026-09-11.

The weekly structural direction is up and the daily tactical direction is down. Daily structural signals are mixed/sideways, so this is a correction-context result rather than evidence of an established daily structural downtrend. No new trading strategy or orders are created.

The indicator retains one rising support at **99.3249** while the latest close is **105.36**. The line contacts **31 distinct sessions**, including the earlier advancing phase and later correction.

| Frame | Average | Value | Slope % |
|---|---|---:|---:|
| weekly | SMA7 | 117.4529 | -0.1809 |
| weekly | SMA20 | 138.595 | -4.6166 |
| weekly | SMA150 | 42.6982 | 6.8636 |
| weekly | SMA200 | 33.2713 | 6.9426 |
| weekly | EMA7 | 114.8793 | -10.58 |
| weekly | EMA20 | 120.9307 | -4.3459 |
| weekly | EMA150 | 56.3331 | 5.5482 |
| weekly | EMA200 | 47.2867 | 5.7619 |
| daily | SMA7 | 106.5129 | -21.1375 |
| daily | SMA20 | 113.8195 | -1.3572 |
| daily | SMA150 | 126.6551 | 8.5793 |
| daily | SMA200 | 103.6879 | 9.1606 |
| daily | EMA7 | 106.7412 | -20.6827 |
| daily | EMA20 | 111.4837 | -10.3429 |
| daily | EMA150 | 114.8798 | -0.4701 |
| daily | EMA200 | 106.2109 | 1.4956 |

Slopes use four weekly or twenty daily bars. Thresholds and classification details are in `docs/benchmarks/auto-trend-consensus-2026-09-12/README.md`; frozen vendor revisions, unconfirmed daily responses, and duplicated sessions are disclosed there. The raw data is preserved to reproduce the screenshot, not silently repaired.

Length controls are available in Auto TL settings: 0/0 automatic; 20/60 for short structures; 150/0 for long structures. A weekly bar and a daily bar represent different time durations.
