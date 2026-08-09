# Port LuxAlgo "Support and Resistance Levels with Breaks"

Add the Pine v4 script as a built-in indicator. Per the user's decisions: keep the existing
`sr-volume` untouched and add this alongside it, and reproduce the script exactly — including
the `offset=-(rightBars+1)` that stops the level lines short of the current bar.

## Checklist

- [x] Add `srbreaks` formula token, `showBreaks?: boolean` on `IndicatorSettings`,
      `breakBefore?: boolean[]` on `IndicatorLineSeries`, `textColor?: string` on `IndicatorMarker`
- [x] Implement `case 'srbreaks'` reusing `calculatePivotPointsHighLow` and
      `exponentialMovingAverageValues`
- [x] Register the `sr-breaks` definition + legend suffix, input labels and colour labels
- [x] Honour `breakBefore` in `drawIndicatorSeriesLine`
- [x] Draw `label` markers with a `textColor` as filled badges in `drawIndicatorMarkers`
- [x] Add the `Show Breaks` checkbox to the Inputs tab
- [x] Fix `.indicator-settings-panel > label` so a checkbox row is not forced into the label grid
- [x] Unit tests against an independent transcription of the Pine source
- [x] Browser verification (levels, gaps, right-edge truncation, badges, legend, settings,
      toggle, persistence, console)
- [x] Update `ARCHITECTURE.md`

## Review

**What was added.** One new catalog entry, `sr-breaks` (formula `srbreaks`), in
`TEST/binance-chart-test/lib/indicators.ts`. `sr-volume` and its maths and tests are untouched;
there is no legacy alias, so both appear in the picker.

Settings map onto the existing closed struct: `period` = Left Bars (15), `period2` = Right Bars
(15), `percent` = Volume Threshold (20), plus four colours — Resistance `#FF0000`, Support
`#233DEE`, Bullish break `#4CAF50`, Bearish break `#FF5252` (Pine's own `color.green` /
`color.red`).

**Three Pine details the port turns on.** The pivot series is deliberately lagged by
`rightBars + 1`, and break detection uses that lagged value, so a break is never judged against
a level the chart could not yet have drawn. The plot offset drags each level back onto the bar
that formed it, which is also why the lines stop 16 bars short of the last candle. And
`change() ? na` hides only the segment joining two levels, so the old run keeps its last bar and
the new one starts on its pivot.

**Two small additive renderer changes,** both no-ops for every existing indicator:
`IndicatorLineSeries.breakBefore` widens one existing flush condition in
`drawIndicatorSeriesLine`; `IndicatorMarker.textColor` adds a filled-badge branch to
`drawIndicatorMarkers` so break labels match Pine's `shape.labelup` / `shape.labeldown`.

**One pre-existing CSS defect found and fixed.** `.indicator-settings-panel > label` applied the
two-column label grid unconditionally, while only the `.indicator-settings-section` variant
excluded `.indicator-settings-checkbox-row`. The new checkbox therefore rendered with its label
220px away. Fixed by applying the same exclusion that already existed on the sibling selector.

**Verification.** `tests/indicators.test.mts` gained a naive transcription of the Pine source and
assertions covering the level series, the right-edge truncation, `breakBefore` in both
directions, every marker field, the `showBreaks` toggle and the volume-threshold gating —
including a hand-built fixture that fires all four label branches, since the random walk does not
produce a `Bull Wick` reliably. All 107,223 checks pass.

In the browser, on live BTC/USDT: max vertical span of the level colour is 2px across 692
columns, so no connecting segments are drawn; the level lines stop **16.14 bars** before the last
candle against a 16-bar setting; the legend reads `S/R Breaks 15 15 20` with exactly two value
rows; toggling `Show Breaks` off takes the badge pixels to zero and leaves the levels alone, and
survives a reload; no console errors.

**Not in scope.** Pine's two `alertcondition` declarations are not wired into the app's alerts
panel — that panel is manual price alerts today, and indicator-condition alerts are a separate
feature.
