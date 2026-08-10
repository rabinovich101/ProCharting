# ADAPTIVE SWING ENGINE v6.0 — US large-cap sweep, 2026 YTD

Pine Script v5 strategy converted to ProScript and backtested through the ProCharting MCP
server over every US-listed stock with a market cap of **$5B or more**.

| | |
|---|---|
| Universe | 1,166 US stocks, `marketCap >= $5B` (`scan_market`) |
| Window | **2026-01-02 → 2026-07-31** (145 sessions; 2026-08-02 is a Sunday) |
| Timeframe | Daily, Yahoo Finance |
| Capital | $100,000 per symbol, 100% position size, 0.10% commission, 0.05% slippage |
| Exits | Initial stop `entry − 1.5 × ATR₁₄`, trailing stop `peak close − 2.5 × ATR₁₄` |
| Backtests run | 2,332 (1,166 symbols × 2 variants) in 86s |

## Files

| File | Contents |
|---|---|
| `backtest-results.csv` | One row per symbol per variant — 41 columns of performance plus the PHASE 2–4 profile |
| `trades.csv` | Full trade ledger, 2,591 trades with entry/exit dates, prices, P&L and exit reason |
| `summary.json` | Aggregates per variant, run parameters, failures |
| `adaptive-swing-v6.proscript` | The converted strategy, with every deviation from the Pine source commented inline |

## Two variants

The Pine source computes `in_envelope` in PHASE 4 and then **never reads it**. Rather than guess,
both readings were run. They share warm-up, window and risk model — the only difference is the
envelope.

| Variant | Entry condition |
|---|---|
| `GATES_ONLY` | `bar_index >= 1255 and all_gates` — what the Pine source actually executes |
| `ENVELOPE` | `in_envelope and all_gates` — the envelope wired in, as the dead code implies was intended |

## Results

| | `GATES_ONLY` | `ENVELOPE` |
|---|---|---|
| Symbols that traded | 916 / 1,165 | 3 / 1,165 |
| Total trades | 2,583 | 8 |
| Trade win rate | 32.6% | 0% |
| Symbols profitable | 373 / 916 (40.7%) | 0 / 3 |
| Mean return per traded symbol | **+0.72%** | −18.18% |
| Median return per traded symbol | **−3.06%** | −11.47% |
| 10th / 90th percentile | −14.33% / +18.85% | — |
| Aggregate P&L | **+$662,733** on $116.5M deployed (+0.57%) | −$54,540 |
| Mean max drawdown | 12.06% | 19.04% |
| Median exposure | 22.8% of sessions | 6.2% |
| Trades per traded symbol | 2.82 (max 9) | 2.67 |
| Exits by stop | 2,369 | 8 |
| Still open at 2026-07-31 | 214 | 0 |

`GATES_ONLY` shows the classic breakout signature: a low win rate carried by a thin tail of
large winners. Two thirds of trades are stopped out for small losses, and the mean is positive
only because of names like INTC (+153%), AAOI (+111%) and CORT (+92%).

**Best / worst (`GATES_ONLY`):** INTC +153.12%, AAOI +110.83%, CORT +92.09%, DDOG +83.31%,
MU +77.60% · QBTS −47.08%, HRI −39.48%, DNTH −34.14%.

INTC's headline trade was verified against raw Yahoo data: entry $50.91 on 2026-04-06, exit
$122.18 on 2026-05-12 via the trailing stop. The price series is continuous through that run
(a +23.6% session on 2026-04-24), so it is a real move, not a split artifact.

## Why the envelope takes almost nothing

Envelope legs passing as of the final bar, across all 1,165 symbols:

| Leg | Threshold | Passing |
|---|---|---|
| `env_atr` | median ATR% in 2.25–5.64 | 780 (67.0%) |
| `env_addv` | median ADDV ≥ $500M | 198 (17.0%) |
| `env_pb` | **p80 pullback in 1.33–1.69 ATR** | **37 (3.2%)** |
| all three | | **2 (0.2%)** |

The pullback band is the binding constraint, and it is not close: the universe median `pb_p80`
is **6.01 ATR** against a required ceiling of **1.69**. Only 42 symbols in 1,165 sit below 1.69
at all. Requiring a stock to spend 80% of its uptrend days within 1.7 ATR of its 252-day peak
selects for a relentless, shallow-pullback grinder, which pulls against the same envelope's
demand for ≥2.25% median ATR. The two survivors are FIX (ATR% 4.54, pb 1.38) and MS (ATR% 2.39,
pb 1.68), and both fail the $500M ADDV floor at the final bar.

This is not an artifact of the conversion. The Pine source measured the pullback from an
all-time running peak, which produces *larger* values than the rolling 252-day peak used here,
so the original thresholds would admit even fewer names. If the envelope is meant to be live,
`pb_p80` needs recalibrating — a band around 2–4 ATR would select roughly the top decile by
trend quality instead of almost nothing.

## Column notes

- `eligible_bars` — sessions on which the strategy was allowed to trade. The strategy requires
  `bar_index >= 1255`, so 1,400 bars are loaded to put the first eligible session on 2026-01-02.
  151 symbols listed for fewer than 1,400 sessions clear that bar later and get a shorter window;
  `eligible_full_window = no` flags them, and recent listings (RDDT, SNDK, SPCX) get 0.
- `net_profit_pct`, `max_drawdown_pct` — taken from the engine directly. Equity sits flat at the
  initial capital until the first fill, so these are already scoped to the window.
- `buy_hold_loaded_range_pct` — buy-and-hold over the **full 1,400 loaded bars** (≈2021→2026),
  not the 2026 window. It is context for the warm-up range, not a benchmark for the result.
- `atr_pct_med`, `pb_p80`, `addv_med_usd`, `vol_gate` — the PHASE 2–4 adaptive profile as of the
  final bar, so a zero-trade symbol can be read against the thresholds rather than guessed at.
- Every trade falls inside 2026-01-05 → 2026-07-31; nothing leaks outside the requested window.

## Failure

1 symbol of 1,166 failed both variants: **HUBB** — Yahoo returned a bar whose high/low range is
invalid, and the candle validator rejected the dataset rather than silently backtesting bad data.

## Reproducing

```bash
pnpm --filter procharting-mcp build
node scripts/mcp-adaptive-swing-sweep.mjs --concurrency 6
```

`--limit N` caps the universe for a quick check.
