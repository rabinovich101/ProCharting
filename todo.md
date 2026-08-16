# Catch the trend lines Auto Trend Lines was missing

Goal: the `auto-trend-lines` indicator missed lines a trader draws by hand. A screen recording of
PM · 1W at shipped defaults (`Auto TL 5 750 3 2 0.35 ATR`) showed both halves of the problem: the
legend read `195.21 195.19` — two resistance lines two cents apart, one structure drawn twice,
consuming the whole per-side budget — and **no support line at all**, while the user drew the
obvious rising support off the Apr-2024 low by hand.

Reproduced headlessly before changing anything: the chart backfills history in pages and holds 962
weekly bars, and on that exact array the detector returned `195.21` / `195.19` and zero supports —
byte-for-byte the recording.

## Checklist

- [x] 1. Ground truth: pull the chart's real 962-bar PM array through `/api/stocks` and reproduce
  the recording's output headlessly.
- [x] 2. Count confirmation from local extremes at `max(2, ceil(pivotBars / 2))` instead of only
  from `pivotBars` pivots, reusing `calculatePivotPointsHighLow`. Anchors stay strict.
- [x] 3. Carry `touchIndices` on the candidate and add touch-overlap non-maximum suppression
  (≥60% of the smaller touch set, matched within `pivotBars`).
- [x] 4. ~~Widen the 6-ATR distance cap and the span/recency floors.~~ **Dropped — measured harmful.**
- [x] 5. `maxLinesPerSide` default 2 → 3 and ceiling 5 → 8; settings version 3 with a gated migration.
- [x] 6. Tests: two new regression fixtures, and update the expectations the change invalidates.
- [x] 7. `ARCHITECTURE.md`, this log, full suite, `tsc`, ESLint, production build.
- [x] 8. Browser verification on the real chart, before/after capture, cleanup, commit and push.

## Notes / boundaries

- **The 1.5-ATR single-wick kill and the consecutive-close recovery rule were left alone.** The
  recording gives no evidence they were the problem, they are what keeps broken lines off the chart,
  and `tests/indicators.test.mts` locks them deliberately.
- Item 4 was in the approved plan and was **removed after measuring it**. A/B across five real
  series (PM 1W, KO 1W, AAPL/NVDA/TSLA 1D) showed widening those gates bought only stale geometry —
  TSLA resistance 8.6 ATR above price last touched 195 bars ago, KO resistance last touched 225
  weeks ago — which then spends the per-side budget and *reduces* recall of relevant lines. The
  demonstrated missing line sits 1.9 ATR from the close, so the 6-ATR cap was never what blocked it.
- A right-edge one-sided pivot confirmation (so the live bar could confirm a line) was written and
  then **removed**: measurement showed it contributed nothing to the demonstrated fix — every
  contact on PM's recovered line is two-sided — while manufacturing a spurious touch from the last
  bar of any trend, which broke the two-touch and broken-support invariants. Dropping it also let
  the contact set reuse `calculatePivotPointsHighLow` instead of a bespoke scanner.
- Defaults are shared with the scanner's `trendlineResistanceDistance` / `trendlineSupportDistance`
  filters by design, so those inherit the better detection. Confirmed with the user before starting.

## Review

Two defects, both in `calculateAutomaticTrendLines` (`app/procharts/lib/indicators.ts`).

**Confirmation was counted at anchor strength.** Contacts came only from
`calculatePivotPointsHighLow(candles, pivotBars, pivotBars)`, so a bar confirmed a line only if it
was a full pivot. On PM the hand-drawn support touches bars 839, 918-920, 924-925 and 942-945 —
three clusters — but only 839 and 920 are pivot-5 lows, so it scored two touches and died on the
three-touch floor. The shelf around 942-945 has no pivot-5 low in it at all, because the region's
deepest bar sits below the contact band. Contacts are now taken at `ceil(pivotBars / 2)` while
anchors keep the strict two-sided pivot set, so a weaker swing can confirm geometry but never
define it — the property that keeps an unfinished right-edge swing out of the anchors is untouched.

**Non-maximum suppression could not see restatements.** The geometric test calls two candidates
duplicates only when both sampled projections agree, and PM's pair converged to 2¢ at the last bar
while fanning ~$5 apart at the older sample, so the `&&` failed and both were drawn. Candidates now
also collapse when they agree on ≥60% of the smaller touch set. That freed the budget: the same
chart now shows three genuinely distinct resistances instead of one drawn twice.

Verified against the real chart rather than fixtures. On PM · 1W at defaults the legend goes from
`195.21 195.19` (two lines, no support) to `195.21 205.76 198.65 176.35` — three distinct
resistances plus the rising support anchored on bar 839, the Apr-2024 low the user anchored on by
hand. Both captures were taken through the running app with the same seeded layout, the "before"
one against the stashed original file.

Cost is unchanged in practice: 2.8 ms/symbol in `tests/scanner-levels.test.mts` against its 120 ms
bound, and 2-11 ms/run across the five real series measured. Detection stays `O(2 · 40² · lookback)`
— the contact set is larger than the pivot set but the anchor cap, which bounds the pair loop, did
not move.

Two regression fixtures were added. One reproduces the shelf: it asserts the support is found *and*
that fewer than `minTouches` of its contacts are pivot-strength, so the line provably could not have
been found under the old rule. The other builds two anchor pairs that meet at the newest swing and
fan apart going back, asserting they stay far enough apart for the geometric test to call them
distinct and that exactly one line survives — it returns two lines with the touch-overlap test
disabled, so it genuinely exercises the new path rather than passing for the wrong reason.

One bug was introduced and caught by the suite: bumping the settings version re-triggered the v2
lookback promotion, silently resetting a deliberately chosen 250-bar lookback to 750. Each migration
step is now gated on the version that introduced it.
