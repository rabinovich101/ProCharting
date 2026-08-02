# MCP backtest: honour `bars` and support arbitrary date windows

## Problem

`backtest_proscript` on `market: "yahoo"` cannot reach further back than a fixed
window ending at "now", and `bars` silently under-delivers.

Evidence from live MCP calls (2026-08-01):

| Symbol | TF | bars asked | bars got | range |
|---|---|---|---|---|
| MSFT | 1d | 1500 | 1255 | 2021-08-02 → 2026-07-31 |
| ^GSPC | 1w | 1500 | 261 | 2021-08-02 → 2026-07-27 |
| AAPL | 1h | 1500 | 289 | 2026-06-02 → 2026-07-31 |

Root cause — `lib/mcp/candles.ts:136`:

```ts
const { candles } = await fetchYahooChartData(symbol, timeframe);
return limitCandles(candles, bars)...
```

`bars` is never forwarded. `fetchYahooChartData` falls back to its defaults
(`app/api/stocks/_lib.ts:562-563`) of `endTime = Date.now()`,
`startTime = endTime - getLookbackMs(interval)` — a fixed 5y (1d/1w) or 60d
(intraday) window. `limitCandles` then only slices the tail, so `bars` can
shrink the window but never extend or move it.

## Scope and decisions

- **Do not touch the `*_LOOKBACK_MS` constants in `_lib.ts`.** They are shared
  with the chart app's stock API routes; changing them would alter app
  behaviour beyond this task. `fetchYahooChartData` already accepts
  `(symbol, interval, endTime, startTime)` — the MCP layer will compute an
  explicit window and pass it.
- **Derive the window from `bars × timeframe`, padded.** Calendar time is not
  bar count for equities (weekends, holidays, 6.5h sessions), so budget
  calendar-ms per bar with a safety factor and let `limitCandles` trim the
  surplus.
- **Clamp to Yahoo's real per-interval limits** so we never send a range Yahoo
  rejects: 60d for 5m/15m/30m, 730d for 1h/4h (both map to the `60m` feed),
  uncapped for 1d/1w.
- **`startDate`/`endDate` must work for crypto too.** They go on the shared
  tool schema, so Binance (`startTime`/`endTime`) and Bybit (`start`/`end`)
  need the pass-through as well, otherwise the parameter lies for 5 of the 6
  markets.
- **Semantics:** `bars` = max candles returned (tail of the resolved window);
  `startDate`/`endDate` = the window itself.

## Plan (checklist)

- [x] 1. Reproduce and root-cause the cap.
- [x] 2. Confirm `selectCompletedStrategyCandles` is safe for past-ending windows.
- [x] 3. `candles.ts`: add calendar-ms-per-bar and Yahoo per-interval cap tables.
- [x] 4. `candles.ts`: thread an optional range through `fetchMcpCandles`.
- [x] 5. `candles.ts`: Yahoo path computes and passes explicit start/end.
- [x] 6. `candles.ts`: Binance and Bybit range pass-through.
- [x] 7. `tools.ts`: `startDate`/`endDate` on the schema, parsed and validated.
- [x] 8. `tools.ts`: echo the requested window back in the response.
- [x] 9. Typecheck and rebuild the MCP bundle.
- [x] 10. Test that `bars` is honoured for the three capped cases above.
- [x] 11. Test arbitrary historical windows (GFC 2008, COVID 2020).
- [x] 12. Test crypto range pass-through and input rejection.
- [x] 13. Update `ARCHITECTURE.md`.
- [x] 14. Commit, push, clean.

## Review

### Changes

**`lib/mcp/candles.ts`**

- Added exported `McpCandleRange { startTime?, endTime? }`, threaded through
  `fetchMcpCandles` (defaulted to `{}`, so the signature stays compatible)
  into all three provider fetchers.
- `CALENDAR_MS_PER_BAR` converts a bar count into calendar time with padding
  for equity sessions: intraday x6 (24/6.5 session x 7/5 week is ~5.2, rounded
  up for holidays), daily x1.6 (365/252), weekly x1.1.
- `YAHOO_MAX_LOOKBACK_MS` clamps to what Yahoo really serves: 60d for
  5m/15m/30m, 730d for 1h/4h, uncapped for 1d/1w. Applied to caller-supplied
  starts as well, since an over-long intraday range 404s.
- `fetchYahooCandles` now passes explicit `endTime`/`startTime` into
  `fetchYahooChartData` — the actual fix.
- `resolveCryptoRange` narrows a bounded window from the left before hitting
  Binance/Bybit, because both return the *oldest* `limit` candles once a start
  bound is set while Yahoo returns the newest. Without it `bars` would have
  meant opposite things on different markets.

**`lib/mcp/tools.ts`**

- `startDate`/`endDate` on the schema; `parseDateInput` takes `YYYY-MM-DD` or
  a full ISO timestamp, resolves a bare end date to end-of-day, clamps future
  end dates to now, and rejects unparseable input and `startDate >= endDate`.
- Response gained `requestedRange` (only when a window was pinned) so a
  provider clamp shows up next to the actual `range` instead of being silent.

**`ARCHITECTURE.md`** — new "Candle windowing" subsection under the MCP
section covering the window resolution, the padding/clamp tables, and why the
`_lib.ts` defaults were left alone.

### Verification

Driven over stdio JSON-RPC against the rebuilt `packages/mcp/dist/index.js`,
so these exercise the shipped artifact, not the source.

`bars` now honoured — the three cases that were capped before:

| Case | Before | After |
|---|---|---|
| MSFT 1d, bars=1500 | 1255 bars, from 2021-08-02 | **1500**, from 2020-08-11 |
| ^GSPC 1w, bars=1500 | 261 bars, from 2021-08-02 | **1499**, from **1997-11-10** |
| AAPL 1h, bars=1500 | 289 bars, from 2026-06-02 | **1500**, from 2025-09-23 |

(^GSPC returns 1499 because the still-open weekly candle is dropped, as
intended.) Control: AAPL 1d bars=500 reproduces the pre-change result exactly
— 500 bars, 2024-08-02 → 2026-07-31, +4.66%, 7 trades. No regression.

Arbitrary windows, including ones ending years in the past:

| Window | Result |
|---|---|
| ^GSPC 1d 2007-01-01 → 2009-12-31 | 756 bars, ends 2009-12-31. −3.17% vs buy & hold −21.28% |
| AAPL 1d 2020-02-01 → 2020-06-30 | 104 bars, +27.09% vs b&h +18.19% |
| MSFT 1d 1999-01-01 → 2002-12-31 | 1004 bars, reaching **1999** |
| KO 1d, endDate only (2015-12-31) | 200 bars, start derived backwards to 2015-03-19 |
| BTCUSDT 1d 2021-01-01 → 2021-12-31 | exactly **365** bars — crypto honoured precisely |
| BTCUSDT 1d, no range | 299 bars ending today — control, unaffected |

The GFC and dot-com results are the expected shape for a trend filter through
a bear market (crossover exits to cash and beats a −21% hold), which is a
useful signal that the engine is running on genuine 2008/1999 data rather than
a silently-truncated recent window.

Validation and clamping:

- `startDate >= endDate`, `2020-13-45`, and a numeric `endDate` are each
  rejected with a specific message and no network call.
- 5m requested from 2020 clamps to the 60d ceiling and returns 1500 bars
  rather than 404ing; 1h from 2015 clamps to 730d. In both, `requestedRange`
  shows the original ask against the actual coverage.
- `endDate: 2099-01-01` clamps to now.

Also green: `npx tsc --noEmit` clean, all three unit suites pass
(`test:strategy`, `test:shared-indicators`, `test:symbol-expressions`), and
`next build` succeeds. `/api/mcp` (the hosted HTTP transport) inherits the
feature automatically through `callMcpTool`.

### Notes / limits left in place

- 5m/15m/30m remain capped at 60 days — Yahoo's own ceiling for those feeds,
  not ours. 1h/4h now reach 730 days instead of the previous 60.
- `bars` is still capped at `MCP_MAX_BARS` (1500) to bound response size. A
  wider window returns the most recent 1500 candles within it; the echoed
  `range` shows what was actually covered.
- No UI surface to this change, so there was nothing to verify in a browser;
  the JSON-RPC probe against the built bundle is the end-to-end equivalent.
