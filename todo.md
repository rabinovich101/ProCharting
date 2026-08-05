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

## Round 2 — the MU chart had no support at 800

The user looked at MU (last 917) and saw no level anywhere near 800, and assumed the
indicator had a hole. It did, and a bigger one than "misses some levels". Diagnosed against
600 real MU daily bars rather than from the screenshot.

### What the data showed

Every confirmed pivot in the 300-bar window:

    L103  H129  H130  L193  L222  H261  L311  L358  L364  H456  H471  H1255

The highest pivot below the 917 close is **471**. MU ran 471 -> 1255 without printing a
single 10-bar pivot, so there was no candidate within 400 points of the price. The 800 level
was not scoring low — it did not exist.

Three defects, each verified rather than assumed:

1. **Candidates were pivots only.** Fixed by adding volume-profile high-volume nodes.
2. **Pivots are structurally never where the volume is.** Zero of the top six volume nodes
   had a pivot within 1%. A pivot is a swing *extreme*; volume accumulates in the *middle*
   of the consolidations between swings. So volume-weighted scoring over a pivot-only
   candidate set could never surface the levels the indicator claims to rank.
3. **Share volume is not comparable across a 10x move.** MU's $121 node holds 1149M shares
   against 108M at $918 — but $139B against $99B in traded value. Switched to turnover.

A fourth fell out of it: with touches counted only at pivots, **every** level on real data
came back with `touches=1`, so the 20% touch weight was dead. Touches are now any bar
entering the band.

### On the Pine script the user asked about

It would not have fixed this. Its candidates are also exclusively `ta.pivothigh` /
`ta.pivotlow`, so it has the identical blind spot and would show nothing at 800 on MU either.
Its touch-counting on band entry is the good idea and is now adopted. Its `maxVolEver` never
decays while `volAt` is measured over a rolling window, so Absolute-mode scores drift down
permanently; and its Relative mode forces a uniform 1-10 spread, which makes 10 mean "best of
what is currently shown" rather than "strong". Neither was copied.

### Two problems the fix created, and their fixes

- **A ladder of near-identical levels.** Volume-profile plateaus put a local maximum in
  nearly every bin, so one consolidation ate all six slots (1090/1076/1062/1048/1035/1021,
  all scoring 7) and pushed 800 off the chart again. Fixed with separation-based selection
  plus alternating support/resistance.
- **Aliasing invented levels.** At one merge-distance a bin is the same order as the tick
  step, so bins caught one price or two depending on where their edge fell — a 100% ripple
  read as volume nodes. Caught by a deliberately featureless test fixture. Fixed by widening
  the bins to several merge-distances and smoothing before peak detection.

### Result on MU (917.98 close)

    R 4  1255.00     the high
    R 9   942.10     immediate overhead
    S 7   804.23  <- the level that was missing
    S 4   728.50
    S 6   455.50 / S 7 418.72 / S 6 363.90 / S 5 357.67

`Max levels` default raised 6 -> 8. Four new regression tests lock the defects: a
consolidation with provably zero pivots must still produce a level, selected levels must be
distinct zones, a featureless profile must invent nothing, and the touch count must exceed 1
where price kept returning.

## Round 3 — Fibonacci confirmation

> can you combine the Fibonacci to confirm the support and resistance levels

Retracements (0.236 / 0.382 / 0.5 / 0.618 / 0.786) and extensions (1.272 / 1.618) of every
significant swing, each leg weighted by its size. A level's confluence is the stacked weight
of the ratios near it, applied to the score as a multiplier so it lifts what other evidence
already backs. Confirmed levels carry a trailing `·`. Dialled by a new `Fib confirmation %`
input (default 30, 0 disables).

### Ratios confirm; they do not create — measured, not assumed

Letting Fibonacci propose candidates of its own was implemented and reverted. It genuinely
filled gaps: MU's 0.236 retracement at 1057 and 1032 sit in a zone neither pivots nor volume
nodes reach, and both came back with real turnover and three touches each. But on an even
oscillation between 100 and 119.5 the mid-range ratios measured **2774 turnover against 2364
at the actual high** — price crosses the middle of a range twice per cycle and reaches its
edges once, so the middle always wins on turnover. No threshold can separate a ratio price
paused at from one it merely passes through, and range-bound markets are common enough that
this would invent levels constantly. Two gates were tried (above-average turnover, then a
1.35x margin) before concluding the discriminator does not exist. A test now asserts
Fibonacci changes scores and never the set of levels.

### A second pre-existing bug found

`calculateZigZagSeries` deadlocks. Once it records a pivot, its extreme index only advances
when a fresh extreme prints, so a reversal within `depth` bars followed by a trend away
leaves `extremeIndex - lastPivot.index >= depth` permanently unsatisfiable. Instrumented on
MU's window: **279 of ~280 reversals blocked**, four pivots emitted, walk stops at bar 59 of
300, never sees the run to 1255. The shipped ZigZag indicator draws a few lines at the start
of any trending chart and nothing after. Not fixed here — it is a separate indicator and
changing its output is its own change. Swings for Fibonacci are chained from the pivots this
indicator already computes instead.

### Known limitation, unchanged

Volume nodes are strict peaks, so a monotonic *shoulder* never becomes a level: MU's
1000-1150 distribution zone still has no line, because the profile declines steadily from 942
to 1255 with no peak between. Fibonacci-as-confirmation cannot fill it, and
Fibonacci-as-candidate was the fix that had to be reverted. Prominence-based node detection
would address it properly.

### Deliberately not done

Zones (a band per level rather than a line) would need two lines plus a fill each, putting
12+ entries in the legend for 6 levels; the ask was lines. Alert triggers on a level touch,
and persisting a level as an editable drawing, are separate product workflows.
