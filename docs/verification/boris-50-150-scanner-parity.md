# Boris Roitberg 50/150 scanner comparison

Checked on 2026-10-05 against the **published Community indicator**, as requested. The public
catalog calls it `Boris Roitbreg 50/150`, id `710cde01-38c7-47e7-b2f7-753ccf4a0169`, source hash
`f18a3415af9b`. Its authored language is Python; the stored ProScript is what both the chart and
scanner execute. The separate `SPREAD 50/150 v6` documentation example is not this indicator.

## Original rules

| Rule                     | Published expression                                         |
| ------------------------ | ------------------------------------------------------------ |
| Trend                    | SMA(close, 50) >= SMA(close, 150)                            |
| Slow average rising      | SMA150 > SMA(SMA150, 30)                                     |
| Pole                     | Highest close over 15 bars >= lowest low over 40 bars × 1.30 |
| Contraction              | ATR20 / ATR100 <= 0.90                                       |
| Price above slow average | Close >= SMA150                                              |
| Buy event                | The conjunction of those five conditions crosses above 0.5   |
| Sell event               | Close crosses below SMA150 × 0.90                            |

The periods are bars, so weekly settings use weekly bars. A buy is a false-to-true event, not
every bar satisfying the conditions. Sell events do not require an earlier buy, and a recent buy
does not prove a position is open or the setup remains true. The scanner searches for either
event within a calendar-day window, default 30, maximum 730.

## Confirmed mismatch and correction

The scanner previously ran the source twice, first on its full input and then after dropping
seven bars. It retained only events emitted on the same date by both runs. This changes the
published strategy rather than merely checking warm-up:

- A valid buy on zero-based bar 180 was discarded because the shifted SMA history first emitted
  a buy on original bar 185.
- A valid buy on bar 200 was discarded even after both runs had warmed up: dropping seven bars
  changed Wilder ATR seeds enough to fail the contraction gate.
- A valid sell on bar 151 and valid markers from short-history scripts were also discarded.

The worker now uses one run of the published source and preserves its latest marker of each
side. It retains the existing 1,500-bar cap. Readiness is versioned as `PSOK2@`; old `PSOK@`
snapshots are pending until the existing study sweep recalculates them. Source hashes, published
code, saved filters, and unrelated snapshot families keep their existing contracts.

## Live sample before the correction

Public daily buy/sell scans returned HTTP 200, no coverage warnings, and 22,963 evaluated
candidates. The buy scan reported 584 matches and the sell scan 3,921. These counts describe that
capture only. Six sampled stocks were recomputed locally from the published source and up to
1,500 lake bars ending at each scanner row's exact `asOf`:

| Symbol | Row date   | Original latest buy       | Original latest sell | Stored signals agree |
| ------ | ---------- | ------------------------- | -------------------- | -------------------- |
| BITO   | 2026-10-02 | 2026-09-23                | 2026-05-15           | Yes                  |
| BMNR   | 2026-10-02 | 2026-09-21                | 2026-08-10           | Yes                  |
| ORCL   | 2026-10-02 | None in evaluated history | 2026-09-24           | Yes                  |
| CRWV   | 2026-10-02 | None in evaluated history | 2026-09-14           | Yes                  |
| TWTR   | 2022-10-27 | 2022-10-27                | 2022-07-11           | Yes                  |
| SIVB   | 2023-03-09 | None in evaluated history | 2023-03-07           | Yes                  |

This sample confirms normal cases, not full-universe parity. The deterministic counterexamples
prove a real algorithm difference even though the sampled rows agree.

## Verification

- Fourteen calculation tests pin exact original buy/sell bars, first initialized signals,
  recursive ATR sensitivity, short histories, multiple same-side markers, and bounded history.
- Scanner-core assertions and 76 scan-service tests reject legacy readiness, request a new sweep, keep
  strict scans unavailable while pending, and accept recalculated values. PostgreSQL tests
  exercise coverage against the real registry tables in a disposable database (one test, no skips).
- Snapshot worker tests: 31 passed. Worker-pool and snapshot-key tests: 18 passed.
- Scanner and app TypeScript checks pass. Independent review found no actionable issues in marker
  indexing, cache reads, atomic snapshot replacement, or readiness/sweep recovery.
- Six Playwright strategy cases passed using the exact published source and fingerprint. Two
  additional instrumented entry checks passed with Chromium DevTools Protocol evidence: no
  console errors, runtime exceptions, or failed transport requests. The fixtures return empty
  scanner rows, so they prove picker/request/preset behavior, not live signal computation.
- The local preset endpoint returns 401 in this fixture; cross-device account synchronization
  is not verified. Browser screenshots and traces were inspected and removed, port 3100 was
  released, and the original app tsconfig was preserved.

Text captures, original source, sampled candles, and CDP evidence remain in the ignored
`.cache/verification/boris-50-150/` directory. No environment or agent instruction files changed.

## Follow-up: signal freshness

The initial calculation fix retained the window ending at each row's last daily candle. This
allowed TWTR's 2022 buy and SIVB's 2023 sell to qualify in the live 30-day scans. The follow-up
[signal freshness correction](scanner-signal-freshness.md) anchors the window to the scan time
for daily and weekly filters. That report records its separate tests and deployment baseline.

## Limits that remain

The scanner uses at most 1,500 bars. A chart using different history can initialize recursive ATR
differently. Exact parity requires the same source, candles, and timeframe. Forming candles and
snapshot refresh timing can also differ. The local correction and tests do not by themselves
prove deployment or completion of the production snapshot sweep.
