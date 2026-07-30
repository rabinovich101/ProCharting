# Fix ratio (pair) symbols: make `ANY/ANY` work for all stocks/crypto/indices

## Root cause (confirmed)

`AAPL/BTC` works, `MU/SKHY` does not. Both legs of `MU/SKHY` are real NASDAQ symbols
(verified on Yahoo: MU = Micron, SKHY = SK hynix). Three issues in
`TEST/binance-chart-test/lib/symbolExpressions.ts` + `app/page.tsx`:

1. **Short tickers rejected (the user's case).** `UNPREFIXED_SYMBOL_PATTERN` requires
   `{3,40}` chars, so bare 1–2 char tickers (`MU`, `GM`, `BA`, `KO`, `MS`, `GS`, `F`, `T`,
   `V`, `MA`…) fail `parseExpressionLeg` → `parseSymbolExpression('MU/SKHY')` returns `null`
   → app treats the whole string as a plain Binance symbol → Binance API "invalid symbol".
   `LEG_PATTERN`'s `{2,40}` also rejects 1-char prefixed legs (`NASDAQ:F`).
2. **Intraday mixed pairs silently wrong.** `fetchMarketCandles` uses `matchBy: 'utc-date'`
   for ALL timeframes whenever a Yahoo leg is involved. On intraday timeframes the
   denominator map keeps only the LAST bar of each UTC date, so every intraday numerator bar
   is divided by the day's last denominator bar → garbage ratios. Daily+ is fine (this is
   why it looked like it worked).
3. **Index legs unsupported.** `INDEX:^GSPC` venue exists in the app but the expression
   parser can't parse index legs (`^GSPC/BTC`).

## Design

All parsing/selection flows already funnel through `parseSymbolExpression`
(search dropdown 10889, Enter 25763, select 20052, venue 977, fetch 6778), so the fix is
centralized in `lib/symbolExpressions.ts` plus the match-mode choice in `fetchMarketCandles`.

- `UNPREFIXED_SYMBOL_PATTERN` `{3,40}` → `{1,40}`; `LEG_PATTERN` rawSymbol `{2,40}` → `{1,40}`.
  Precedence inside `parseExpressionLeg` is unchanged (quoted-crypto → common-crypto →
  1–5 letter stock → Binance fallback), so 1–2 letter bare legs resolve as stocks — correct
  for every real 1–2 letter ticker; explicit prefixes (`BINANCE:`, `NASDAQ:`…) unchanged.
- Add INDEX legs: explicit `INDEX:^GSPC` prefix (own pattern allowing `^`) and bare
  `^GSPC` leg support. Fetches already work (indices venue → `/api/stocks`).
- `buildRatioCandles`: add `matchBy: 'forward-fill'` + `maxGapMs`. Two-pointer walk: each
  numerator bar takes the latest denominator bar with `time <= numerator.time`, skipped when
  the gap exceeds `maxGapMs`. Exact matches win naturally.
- `fetchMarketCandles` match-mode choice:
  - no Yahoo leg → `'time'` (unchanged, aligned crypto bars)
  - Yahoo leg + daily-or-longer (`1d`/`1w`/`1M`) → `'utc-date'` (unchanged, handles
    exchange-timezone day-bar timestamps)
  - Yahoo leg + intraday → `'forward-fill'` with `maxGapMs = timeframeToMilliseconds(timeframe)`
    (fixes 1h `:30`-offset stock bars vs `:00` crypto bars; weekend/holiday gaps stay gaps
    like TradingView)

## Checklist

- [x] 1. Parser: relax min lengths, add INDEX leg support (`INDEX:` prefix + bare `^…`).
- [x] 2. `buildRatioCandles`: add `forward-fill` mode + `maxGapMs` (extract shared ratio builder).
- [x] 3. `fetchMarketCandles`: pick `time` / `utc-date` / `forward-fill` per above.
- [x] 4. Extend `tests/symbol-expressions.test.mts`: MU/SKHY, 1-char legs, prefixed 1-char,
       INDEX legs, forward-fill (incl. tolerance skip), regression: 3-part expressions still null.
- [x] 5. `npx tsc --noEmit` clean + `node --experimental-strip-types` test run green.
- [x] 6. Browser verify (Playwright): AAPL/BTC 1d, MU/SKHY 1d, mixed intraday (AAPL/BTC 1h),
       stock/stock intraday (MU/SKHY 15m) render; console clean.
- [x] 7. Update ARCHITECTURE.md (symbol-expressions section), write Review section here,
       clean screenshots/artifacts. Ask user before git commit/push.

## Review

### What changed
- `TEST/binance-chart-test/lib/symbolExpressions.ts`
  - `UNPREFIXED_SYMBOL_PATTERN` min length 3 → 1 and `LEG_PATTERN` rawSymbol min 2 → 1:
    bare 1–2 char tickers (`MU`, `GM`, `BA`, `F`, `T`, `V`…) and prefixed 1-char legs
    (`NASDAQ:F`) now parse. Leg precedence unchanged (quoted-crypto → common-crypto →
    1–5 letter stock → Binance fallback), so short alphabetic legs resolve as stocks.
  - INDEX legs: explicit `INDEX:^GSPC` prefix and bare `^GSPC` resolve to the indices
    venue (`/api/stocks`), completing any/any pairs (stocks, crypto, indices).
  - `buildRatioCandles` gained `matchBy: 'forward-fill'` + `maxGapMs` (two-pointer walk,
    latest denominator bar ≤ numerator bar, skip when older than one timeframe step).
    Shared per-pair math extracted into `buildRatioCandle`; `time`/`utc-date` paths
    behave exactly as before.
- `TEST/binance-chart-test/app/page.tsx` (`fetchMarketCandles`)
  - Match mode is now chosen per timeframe: crypto-only → `time` (unchanged);
    Yahoo leg + `1d`/`1w`/`1M` → `utc-date` (unchanged); Yahoo leg + intraday →
    `forward-fill` with `maxGapMs = timeframeToMilliseconds(timeframe)`. Previously
    `utc-date` was used for ALL timeframes, which collapsed each intraday denominator
    series to its last bar per date — silently wrong ratios on every intraday
    stock-involving pair.
- `TEST/binance-chart-test/tests/symbol-expressions.test.mts`
  - Fixed the pre-existing broken import (`../lib/symbolExpressions` → `.ts`; the file
    was never wired into npm scripts), added cases: `MU/SKHY`, `F/T`, `NASDAQ:F/NYSE:MU`,
    `MU/BTC`, `INDEX:^GSPC/BTC`, `^GSPC/AAPL`, forward-fill matching incl. tolerance
    skip, unlimited gap, and no-early-denominator.
- `TEST/binance-chart-test/package.json`: `test:symbol-expressions` script added to `pnpm test`.
- `ARCHITECTURE.md`: Mixed Crypto Stock Expression Note updated (short tickers, index
  legs, per-timeframe bar alignment).

### Verification
- `pnpm test` — all three suites green; `npx tsc --noEmit` clean.
- Playwright against `next dev` (console free of any pair-related errors; only the
  pre-existing gtag/Supabase-offline noise):
  - `MU/SKHY` (the reported failure): appears in Symbol search as a ratio expression,
    renders on 4H and 1D (~5.84, matches MU/SKHY price ratio).
  - `AAPL/BTC` regression: 1D long history OK; 1H renders correct forward-filled
    intraday ratio — spot-checked 331.98/64774.00 = 0.00513 vs chart.
  - `F/T` (single-char tickers): 1H renders (~0.64, matches F/T price ratio).

### Notes
- No server route, provider credential, saved-layout schema, or renderer package changed;
  the whole fix is the app-local parser + pure ratio helpers.
- Ambiguity rule is unchanged in spirit: bare 3–5 letter legs that are not in the common
  crypto list resolve as stocks; users can always force a venue with an explicit prefix
  (`BINANCE:…`, `NASDAQ:…`, `INDEX:…`).
- Git commit/push intentionally left for the user to confirm.
