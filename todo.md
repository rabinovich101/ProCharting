# Task: Let the scanner pick more moving-average lengths (SMA / EMA)

The scanner's SMA length dropdown jumps `... 40, 50, 100, 200` — there is no 150. The same
dropdown backs EMA, SMA Cross and EMA Cross, so all four are affected.

## Investigation

- Root cause: `MOVING_AVERAGE_LENGTHS` in `TEST/binance-chart-test/lib/scanner.ts` is a
  hard-coded 22-value whitelist. It is the single source of truth — the `<select>` options
  in `app/scanner/page.tsx`, the `isScannerFieldFilter` validation, and the `scan_market`
  MCP tool all derive from it. So one constant fixes every surface.
- Second, harder constraint (verified against the live TradingView scanner, which is where
  every scanner indicator value comes from): TradingView serves MAs only on a **fixed grid**
  and returns `null` for anything else.
  - Supported: `2 3 5 6 7 8 9 10 12 13 14 15 20 21 25 26 30 34 40 50 55 60 75 89 100 120
    144 150 200 250 300` — identical for SMA and EMA, and identical on every timeframe
    (probed `|5`, `|60`, `|1W`).
  - **150 is supported** — the app simply never listed it. Also missing: 55, 60, 75, 89,
    120, 144, 250, 300.
  - Not obtainable: 33, 175, anything > 300 or < 2. There is no parameterized column syntax
    (`SMA(33)`, `SMA#33`, `{name,params}` objects were all rejected), and history offsets
    stop at `[2]`, so an arbitrary length cannot be derived from the served columns either.
- RSI (`2 3 4 5 7 9 10 14 20 21 30`) and ATR (14 only, sent as the bare `ATR` column) were
  probed too and already match TradingView exactly — no gap there.
- Chart-side indicators are unaffected: `app/page.tsx` renders periods as free
  `<input type="number">`, so any length already works there.

## Decision

Extend the whitelist to TradingView's full supported grid. Values stay exact, work on every
timeframe and across the whole ~20k-symbol universe, with no new data source. Truly
arbitrary integers (33, 175) would require computing MAs locally from Alpaca bars — a
separate subsystem — and were explicitly out of scope for this task.

## Checklist

- [x] Probe the live TradingView scanner for the real supported SMA/EMA/RSI/ATR lengths
- [x] Confirm the grid is timeframe-independent
- [x] Confirm `MOVING_AVERAGE_LENGTHS` is the only source of truth for UI + validation + MCP
- [x] Add the 9 missing lengths (55, 60, 75, 89, 120, 144, 150, 250, 300) in numeric order
- [x] Add a regression test pinning the list to the provider grid
- [x] Verify in the browser: 150 selectable for SMA, EMA and both Cross filters, and a
      150-based scan returns correct rows

## Review

**Change:** one constant — `MOVING_AVERAGE_LENGTHS` in `lib/scanner.ts`, 22 → 31 lengths,
adding 55, 60, 75, 89, 120, 144, 150, 250 and 300. Because the `<select>` options, the
filter validation and the MCP tool schema all read from it, no other production file
needed touching. `ARCHITECTURE.md` records the provider grid and why it bounds the list.

**Tests:** `tests/scanner.test.mts` now pins the list to the TradingView grid for `sma`,
`ema`, `smaCross` and `emaCross`, and asserts `length: '150'` validates while `'33'` is
rejected. Full unit suite, `tsc --noEmit`, ESLint and the 12-test `scanner.spec.ts` e2e
suite all pass.

**Verified live in the browser:** every Length / Fast length / Slow length dropdown now
lists 31 options ending `… 120, 144, 150, 200, 250, 300`.
- `EMA 150 1D ≥ 500` → 180 rows; TradingView independently returns 183 for the same
  predicate, and 0 of the 180 fail it.
- `SMA 150 1D ≥ 1000` → 59 rows; TradingView returns 61, again with 0 false positives.
- Both gaps are the same pre-existing, deliberate normalization: preferred-share tickers
  (`WFC/PL`, `BAC/PL`, `USB/PA`) are rejected by the symbol regex in
  `normalizeTradingViewStockRows`. Unrelated to lengths — SMA 200 behaves identically.
- No console errors.
