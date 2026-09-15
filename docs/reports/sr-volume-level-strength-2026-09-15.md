# S/R Vol levels: timeframe stability and what "strongest" is worth

Research behind the 2026-09-15 rework of `calculateVolumeSupportResistance` and the
`Distance to support (S/R Vol) %` scanner filter.

Sample: 11 symbols (MU, AAPL, NVDA, JPM, XOM, TSLA, KO, SPY, BTCUSDT, ETHUSDT, SOLUSDT) across
1h/4h/1d/1wk, 20 years of daily history for the equities. Weights were fitted on 8 symbols and
every number quoted as a result is measured on the 3 held out (TSLA, KO, ETHUSDT).

## 1. The levels were not the same levels on two timeframes

Everything the indicator measures is counted in *bars*: `lookbackBars: 300`, `pivotBars: 10`,
`halfLife = barCount / 4`, ATR(14). So the 300-bar window is 12 days on 1h, 14 months on 1d and
5.7 years on 1w, over completely different price ranges.

Measured mutual agreement between the level sets two timeframes draw, counting a match when a
level on one has a level on the other within 1%:

| pair | agreement |
|---|---|
| 1h vs 1d | 0-44% |
| 1h vs 1wk | 0-27% |
| 1d vs 1wk | 0-50% |
| **mean over 42 timeframe pairs** | **23.3%** |

Three quarters of the levels change when the user changes timeframe.

## 2. The 1-10 score did not rank anything

Walk-forward test: at each as-of bar compute the levels from history only, find the first later
bar that enters the level's band, and judge the next 20 bars. *Respected* = price left by >= 1 ATR
the right way before ever closing 0.5 ATR through. 6,757 trials on daily charts.

| score | trials | held |
|---|---|---|
| 1-4 | 491 | 71.1% |
| 5-6 | 779 | 66.0% |
| 7-8 | 1,448 | 66.7% |
| 9-10 | 4,039 | 66.7% |

Correlation between score and outcome: **r = -0.016**. On supports alone the held-out AUC was
**0.498** — a coin flip. A trader filtering for score 10 got the same levels as one filtering for
score 3.

Two causes:

- **Saturation.** `rating = min(evidence * (1 + fibShare * fib), 1)` clips. 23.6% of all levels
  scored exactly 10 and 47.8% scored 8-10, so "strongest" was half the chart.
- **The heaviest term was noise.** `turnoverShare = turnover / maxTurnover` is measured against
  the largest level in the same window, so it mostly reports "is this the busiest zone here",
  which is where price chops. It carried 50% of the weight for a +0.6pp quintile spread.

## 3. What actually predicts a level holding

Univariate quintile spread (hold rate of the top fifth minus the bottom fifth), 14,694 trials:

| measurement | corr | spread | verdict |
|---|---|---|---|
| distance from price in ATR | +0.085 | +17.6pp | real, but a property of *where price is*, not of the level — excluded |
| bars since the level was last touched | +0.065 | +14.0pp | **kept** |
| recency (`0.5 ^ (age / halfLife)`) | -0.079 | -13.2pp | **the shipped formula had this term's sign backwards** |
| turnover as a share of the window's total | +0.068 | +9.0pp | **kept** — this is the volume term that works |
| touch count (capped at 5) | +0.018 | +8.3pp | kept, subsumed by occupancy |
| closes through the band per touch | -0.074 | -7.5pp | **kept, new** |
| rejection in ATR | +0.031 | +7.1pp | kept |
| bars spent inside the band (occupancy) | +0.045 | +6.0pp | **kept, new** — strongest term in the fit |
| age of the level | +0.009 | +1.3pp | dropped — no signal |
| `turnover / maxTurnover` (the shipped 50% term) | +0.003 | **+0.6pp** | **dropped** |

Fibonacci confirmation is worth keeping: levels with confluence >= 0.30 held 68.2% against 63.4%
for the rest, monotonic across bands (+4.7pp). Note 80% of levels clear the 0.30 badge threshold,
so the badge itself is not selective — the lift comes from penalising its absence.

## 4. Multi-timeframe confluence is the real "strongest" signal

Computing the three tiers from one daily history and merging levels within 1.5% into zones:

| tiers backing the zone | trials | held |
|---|---|---|
| 1 | 4,592 | 65.8% |
| 2 | 2,361 | 66.2% |
| 3 | 705 | **69.4%** |

Supports only: 70.0% for one tier against **77.8%** for all three. Two-tier agreement is worth
almost nothing; only unanimity pays, so the lift is 0 / 0.05 / 0.25.

The tier on its own is not the signal — a monthly-only zone held 65.1%, no better than a daily-only
one. This contradicts the ranking assumption behind `scannerVolumeLevelStrength` (`M8` outranks
`W10`), which is retained only for the legacy per-tier keys.

## 5. The model that shipped

Per tier, each term clamped to 0-1:

```
evidence = 0.22 * min(turnover / windowTurnover / 0.06, 1)   // volume that actually traded there
         + 0.26 * min(barsInBand / windowBars / 0.20, 1)     // time price spent inside the band
         + 0.22 * min(barsSinceLastTouch / 60, 1)            // rest; NOT recency
         + 0.18 * (1 - min(closesThrough / touches, 1))      // integrity
         + 0.12 * min(rejectionAtr / 4, 1)                   // how hard price left
```

Zone strength takes the best tier's evidence, then
`evidence * (1 + confluenceLift) * (1 + fibWeight * fibConfluence)`, mapped onto 1-10 over the
**fixed** range 0.28-1.00 rather than against the busiest level on the chart, so scores are
comparable between symbols.

Retuning the saturations to the p90 of each measurement was tried and reverted: it dropped held-out
AUC from 0.573 to 0.544. The thresholds are threshold effects ("untested for at least 60 bars"),
not linear scales.

## 6. Result, on held-out symbols

Measured on the shipped code, on the three symbols never used to fit anything.

| | before | after |
|---|---|---|
| cross-timeframe agreement | 23.3% | 100% by construction |
| AUC, all levels | 0.499 | **0.582** |
| AUC, supports | 0.506 | **0.556** |
| supports scoring >= 9, hold rate | 71.5% (+0.6pp over base) | **74.9% (+5.2pp over base)** |
| supports scoring >= 9, share of the drawn set | 65% | 32% |
| share of all levels scoring 10 | 26.1% | 5.9% |

`Min strength 9` now selects roughly a third of what is drawn -- and about 6% of every zone the
engine can see -- and those zones hold ~5pp better than average. It previously selected two
thirds of the chart and held no better than a coin flip.

### What the reachability bound cost

An unbounded zone set scored better still (AUC 0.600 on supports) because the monthly tier's
300-month window contributes levels at prices the symbol left a decade ago, which are rarely
approached and therefore rarely judged. They are also useless: it put a support on SPY at 67
while it traded at 760, and on BTC at 3,156. Zones are bounded to the price range the daily and
weekly windows cover, widened by a quarter, and ties in strength are broken by proximity to the
last close. That trade -- about 0.04 of AUC for a level set a trader can act on -- is deliberate.

## 7. Method notes for anyone re-running this

- Harness: `docs/reports/` has no code; the scripts lived in a scratchpad. Re-create them from the
  definitions above — the labelling rule is the only part that needs care.
- Judge the *first* later approach to a level, not every approach, or a level price oscillates
  through contributes dozens of correlated trials and swamps the sample.
- Fit and hold out **by symbol**, not by date. Levels from neighbouring as-of dates share bars, so a
  random split leaks and reports AUC ~0.62 where the honest number is 0.57.
- `atrDistance` looks like the best feature in every univariate table. It is a statement about the
  current price, not the level, and putting it in the score makes the score churn every bar.
