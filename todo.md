# Volume-scored Support & Resistance indicator

## The ask

> I want to build a trading indicator that draws support and resistance as vertical lines on
> the chart. It should score each level from 1 to 10 based on historical trading volume —
> higher past volume means a stronger rating.

Two decisions confirmed with the user before starting:

1. **Orientation → horizontal.** Support and resistance are price levels, so they render as
   horizontal lines running from the bar that formed the level out to the right edge. A
   vertical line would mark a point in *time*, which is a different concept and does not fit
   "score each level".
2. **Scoring → composite, volume-dominant.** Raw volume alone rates a single fat bar the
   same as a level retested five times, so volume keeps half the weight and three cheap
   corrections take the rest.

## Did it already exist? No.

`lib/indicators.ts` ships `pivots-hl` (raw swing labels), `pivots-std` (floor-trader pivots)
and `zigzag`. None of them cluster pivots into levels, none look at volume traded at a
price, and none rate a level. The closest primitive is `calculatePivotPointsHighLow`, which
this reuses rather than reimplements.

## Design

**Formula id** `vwsr`, **definition id** `sr-volume`, price pane, category Trend (next to
the two Pivot Points entries, which is where someone hunting for S/R looks).

### Algorithm

1. **Candidates** — `calculatePivotPointsHighLow(candles, pivotBars, pivotBars)`. Each swing
   high and swing low is a candidate, tagged with its direction.
2. **Cluster** — sort candidates by price and agglomerate greedily while the next price sits
   within `mergePercent` of the running centre. The centre is **volume-weighted**, so a level
   settles where the trading actually happened. Highs and lows cluster *together*: a broken
   resistance that later holds as support is one level, which is how price actually behaves.
3. **Band volume** — for every bar, the fraction of its range overlapping the level's band,
   times its volume. This is a mini volume profile at the level, far stronger evidence than
   the pivot bars' own volume, and it stops one wide-range bar donating full volume to every
   level it crosses.
4. **Score** — `1 + 9 × (0.50·volume + 0.20·touches + 0.15·recency + 0.15·rejection)`,
   rounded and clamped to 1–10:
   - volume: band volume as a share of the strongest level's
   - touches: separated retests (two pivots closer than `pivotBars` count once, so a
     consolidation is not five touches), capped at 5
   - recency: `0.5 ^ (age / halfLife)`, halfLife = quarter of the loaded history, min 20 bars
   - rejection: furthest move away from the level within `pivotBars` bars of a touch,
     measured in ATR(14), capped at 4
5. **Select** — drop below `minScore`, sort by score, keep the top `maxLevels`, then re-sort
   by price so the legend reads top-down like the chart. Classify each against the last close.

Cost is O(bars × levels) with a small constant; `computeIndicatorSeries` is memoised on
candle-array identity, so it recomputes once per new bar.

### Rendering

One line per level, `null` before its first touch and flat at the level price after it, so a
level is never drawn before it existed. Line width steps 1 → 2 → 3 at scores 5 and 8, making
strength readable without looking at a number. A `label` marker at the last touch bar carries
`R 9` / `S 6`. The legend lists every level's score and price regardless of scroll position.

### Settings (all free — the settings dialog derives its inputs from `defaults`)

| Key | Label | Default |
| --- | --- | --- |
| `period` | Pivot lookback bars | 10 |
| `period2` | Max levels | 6 |
| `period3` | Min score | 1 |
| `percent` | Merge distance % | 0.5 |
| `color` | Resistance | `#f23645` |
| `secondaryColor` | Support | `#089981` |

## Checklist

- [x] Add `'vwsr'` to the `IndicatorFormula` union
- [x] Add `calculateVolumeSupportResistance` beside the other pivot maths
- [x] Add the `case 'vwsr'` branch to `computeIndicatorSeries`
- [x] Add the `sr-volume` catalog entry
- [x] Add the legend-suffix case and the setting/colour label overrides
- [x] Extend `tests/indicators.test.mts` with clustering, scoring and ordering checks
- [x] `npx tsc --noEmit` and the indicator test suite
- [x] Verify on a live chart in the browser (level lines, badges, legend, settings)
- [x] Update `ARCHITECTURE.md`
- [x] Commit, push, clean up

## Review

### What changed

`lib/indicators.ts` — the whole indicator. `'vwsr'` joins the formula union,
`calculateVolumeSupportResistance` sits beside the existing pivot maths, a `case` in
`computeIndicatorSeries` maps levels onto the existing line and marker contracts, and the
`sr-volume` catalog entry plus legend-suffix and label overrides finish the wiring. The
settings dialog needed no code: it derives its inputs from whichever `defaults` keys a
definition declares, so all five inputs and both colour rows appeared for free.

`app/page.tsx` — one line. The chart legend keyed its value spans by line label, which only
worked because every indicator until now had distinct labels. Two S/R levels can rate the
same score, which produced React duplicate-key errors; the spans are now keyed by position.

`tests/indicators.test.mts` — a triangle-wave fixture whose pivot set is known exactly, so
volume is the only thing separating its two levels. Swapping which level carries the volume
must swap which rates higher, which is what actually pins the requested behaviour. Plus
range/ordering/merge-distance invariants, the lookback bound, index mapping, and the
rendering contract. 104,394 checks pass; the full suite is green.

### Two things found while building

**Two decisions were confirmed up front** (orientation, scoring weights) and are recorded at
the top of this file.

**The history bound was not in the original plan.** The first working version ran over every
loaded candle, and on a 40-year AAPL daily chart it rated its top six levels at ~$0.37
against a $309 last price — correct arithmetic, useless output, because split-adjusted share
volume in the 1980s is enormous and price dwelt in a very narrow absolute band down there.
Bounding candidate levels to the last `History bars` (default 300) fixes it and keeps volume
comparable across the levels being ranked. This is standard for S/R implementations and is
now covered by a test.

### Deliberately not done

Zones (a band per level rather than a line) would need two lines plus a fill each, putting
12+ entries in the legend for 6 levels; the ask was lines. Alert triggers on a level touch,
and persisting a level as an editable drawing, are separate product workflows.
