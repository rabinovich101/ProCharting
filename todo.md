# Task: MCP backtest sweep — US large caps, July 2026

Run one long ("buy") and one short ("sell") ProScript v1 strategy on the 1D
timeframe over **2026-07-01 → 2026-08-02** for every US-listed stock with a
market cap of **$30B or more**, and emit the results as CSV.

## Constraints discovered

- `scan_market` reports **350** US stocks at `marketCap >= 30B`.
- Yahoo's newest completed daily bar is **2026-07-31** (today, 2026-08-02, is a
  Sunday), so the window holds **22 trading sessions**.
- `backtest_proscript` supports `startDate`/`endDate` server-side (commit
  e313a04) even though the cached client tool schema does not advertise them —
  the stdio runner sends raw JSON-RPC, so nothing strips the fields.
- Indicator warm-up is consumed inside the tested window: `ema(n)` yields its
  first value at bar `n-1`, `rsi(n)` at bar `n`. Long lookbacks (EMA 20/50)
  would never warm in 22 bars, so the strategies use short periods.
- No candle caching in `app/api/stocks/_lib.ts` — every tool call is a live
  Yahoo request, so the sweep needs bounded concurrency plus retries.
- Per-call responses embed a full equity curve; running 700 calls through the
  chat transcript is not viable, so the sweep drives the same MCP server over
  stdio.

## Checklist

- [x] Read the MCP tool contract (`lib/mcp/tools.ts`, `candles.ts`) and the
      ProScript grammar (`lib/strategy.ts`)
- [x] Confirm the scanner filter for US stocks at >= $30B market cap
- [x] Confirm `startDate`/`endDate` handling and Yahoo's last available bar
- [x] Author + `validate_proscript` the long strategy
- [x] Author + `validate_proscript` the short strategy
- [x] Write a stdio MCP client that pages the scanner and runs both strategies
- [x] Execute the sweep across all 350 symbols
- [x] Write `backtest-results.csv` (per symbol × strategy) and `trades.csv`
- [x] Verify the CSVs against a spot-checked MCP call
- [x] Review section

## Strategies

Both share `ema(3)`/`ema(8)` crosses gated by `rsi(5)`, sized at 100% of equity
with 0.10% commission and 0.05% slippage. Short periods are a deliberate
consequence of the 22-bar window, not a tuning choice.

**Buy — "Momentum Breakout Long"**

```
enter long  when crossover(fast, slow)  and momentum > 50
exit  long  when crossunder(fast, slow) or  momentum < 40
```

**Sell — "Momentum Breakdown Short"**

```
enter short when crossunder(fast, slow) and momentum < 50
exit  short when crossover(fast, slow)  or  momentum > 60
```

## Review

### What was built

Two scripts, no application code touched — the sweep is a read-only consumer of
the existing MCP surface.

- `scripts/mcp-backtest-sweep.mjs` — dependency-free stdio JSON-RPC client that
  spawns `packages/mcp/dist/index.js`, pages `scan_market` for the universe,
  then runs `backtest_proscript` per symbol per strategy with a bounded worker
  pool and backoff retries. Emits CSV + summary into
  `TEST/mcp-backtest-2026-07/`.
- `scripts/verify-backtest-sweep.mjs` — structural checks, cross-footing of the
  trade ledger against the results table, and a sample re-run whose figures are
  recomputed with arithmetic written separately from the sweep's.

### Two design decisions worth recording

**Warm-up moved outside the evaluation window.** Loading data from 2026-07-01
left `ema(8)`/`rsi(5)` cold for the first 8 of 22 sessions; a 3-symbol pilot
produced 3 trades across 6 runs. Loading from 2026-05-01 and scoping the
*reported* period to July raised the same pilot to 18 trades. Performance is
still measured strictly over 2026-07-01 onward.

**Scoping uses the engine's equity curve, not the top-level metrics.** The
metrics block covers the whole loaded run. Taking the equity at the close
before 1 July as the baseline gives an exact in-window return and correctly
attributes positions carried in from warm-up. `downsampleEquity` only thins
above 500 points, and these runs are ~62 bars, so the curve is one exact point
per bar.

### Results (2026-07-01 → 2026-07-31, 22 sessions, 350 symbols, 700 backtests)

| | Buy (long) | Sell (short) |
|---|---|---|
| Symbols with >= 1 closed trade | 343 / 350 | 338 / 350 |
| Trades closed | 698 | 645 |
| Trade-level win rate | 43.8% | 31.8% |
| Profitable symbols | 128 (36.6%) | 69 (19.7%) |
| Mean / median net profit | -1.74% / -1.90% | -2.52% / -3.69% |
| Aggregate P&L | -$68,855 | -$92,842 |
| Best / worst | PYPL +32.3% / CBRS -35.3% | BE +40.0% / CBRS -31.0% |

Universe buy-and-hold averaged +5.09% over the loaded window. Both sides losing
on average is the expected result, not a defect: a 3/8 EMA cross fires every few
bars, so 22 sessions pay two to four round trips (0.20% commission plus
slippage) against little sustained trend, and the short book faced a rising
tape. The dispersion — a 67-point spread on the long side — is the usable
output.

### Verification

- `pnpm test:strategy` (engine unit suite) — pass.
- Sweep: 700/700 backtests, 0 failures, 20s.
- `verify-backtest-sweep.mjs`: 13 structural/cross-foot checks plus 14
  independent recomputations across 7 symbols × 2 strategies — all pass.
- Hosted transport `POST /api/mcp` lists all three tools and advertises
  `startDate`/`endDate`, confirming the chat client's schema was merely cached.
- `tests/e2e/strategy-lab.spec.ts` — 2/2 pass in Chromium.

Two issues were found and fixed during verification:

1. `position_carried_in` read `inMarket` on the *first* July bar, so a position
   opened on 1 July was misreported as carried in. Now reads the bar before the
   window. The verification check was also made bidirectional.
2. The "every row has 22 sessions" assertion was too strict — `BACRP` has no
   2026-07-31 bar. That is real Yahoo data, so the check now accepts 21-22 and
   prints the exception.

### Caveats stated in the deliverable

- 22 sessions is a one-month sample, not a strategy validation.
- 346 of 1,343 trades were force-closed at the final bar (`end-of-data`).
- Shorts are plain reversals — no borrow cost or locate constraint.
- `scan_market` has no share-type filter, so the universe includes a few
  non-common listings such as `BACRP` (a Bank of America preferred).

### Incidental

The dev server on :3000 was already returning 500 on every route before this
task began (stale `.next`). It was cleared and restarted, then stopped again
before the Playwright run, since the e2e config builds into the same `.next`.
