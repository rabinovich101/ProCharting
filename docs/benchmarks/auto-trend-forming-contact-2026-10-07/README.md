# Auto trend lines: forming contact (2026-10-07)

`fixtures/COST-1w.json` is COST weekly as the chart pane held it on 2026-10-07: 2,101 bars from
1986-07-07 to the week of 2026-10-05, then still in progress, paged backwards from production
`/api/stocks` until history ran out. With settings 8 / 15000 / 3 / 3 / 0 / 15000 / 0.4 (dialog
order: pivot strength, lookback, minimum touches, lines per side, minimum and maximum length, ATR
tolerance) the detector before this change reproduced the reported legend (1.02K, 939.84, 914.31).
The reported line runs through the lows of 2024-08-05 (793.00), 2025-12-15 (844.06) and
2026-09-21 (883.10). The last low had two candles after it, while a contact at pivot strength 8
needs four, so the line had two touches.

`tests/automatic-trend-forming-contact.test.mts` pins the case: with Lines per side 4 the chart
draws 939.84, 914.31 and 874.26 (the reported line, anchored on the first two lows); one bar
earlier it does not.

## Method

- Corpus: the 122 frozen fixtures in `../auto-trend-generalization-2026-09-12/fixtures/` (1,500-bar
  caps), each at its last 27 cutoffs, comparing the detector before and after the change, for the
  shipped defaults (5 / 750 / 3 / 3 / 0 / 0 / 0.35) and the reported settings.
- Two lines are the same when they are on the same side, their values agree within 0.5 ATR after
  projecting one along its slope to the other's cutoff, and their slopes differ by at most 1 ATR
  across the shorter span.
- "Shown before baseline" counts first appearances that baseline lacks and draws at a later cutoff.
  "Short-lived" counts first appearances baseline never draws that last at most 1 of the next 3
  cutoffs. "Missing" counts baseline lines absent from the new output at a cutoff.

## Results (reported settings / defaults)

| Measure | Reported | Defaults |
| --- | --- | --- |
| Lines shown before baseline shows them | 67, mean lead 2.3 bars | 96, mean lead 1.5 bars |
| Short-lived lines baseline never shows | 15 | 11 |
| Baseline lines missing at a cutoff | 108 | 97 |
| ...of those still missing 2 cutoffs later while baseline keeps them | 0 | 0 |
| Charts whose final line set changes | 7 of 122 | 6 of 122 |

All 44 existing trend-line tests pass, and resistance mirrors support on every snapshot. A
one-candle version (count the swing with one candle after it) failed three ON consensus tests and
had about twice as many short-lived lines, so the rule waits for two. The comparison scripts were
scratch work and are not committed.

Known costs, from rendered samples: some short-lived lines swap a clean line for one wicks pierce
(KO, GE, BA and SO daily), and a line whose forming swing is taken out disappears instead of being
drawn as broken.
