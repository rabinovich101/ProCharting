# ALAB daily-change quote audit

Observed at 2026-09-23T10:45:44.949707+00:00.

## Checklist

- [x] Capture production snapshot prices and percentages for the screenshot tickers.
- [x] Compare Yahoo quote metadata with dated daily candles.
- [x] Identify affected tickers and calculate the correct stock daily changes.
- [x] Check metadata availability and representative non-stock venue limitations.
- [x] Record results without credentials.

## Finding

All 17 stock symbols returned by the production snapshots endpoint had the same failure at this observation time. Each regular-market price matched Yahoo metadata, but the percentage used the September 18 close instead of the September 21 close. Yahoo supplied the September 22 quote price in metadata while the September 22 daily candle had a null close. After discarding that incomplete candle, the penultimate valid daily candle was September 18.

ALAB details:

- Regular quote: September 22, 2026, 20:00:01 UTC (16:00:01 America/New_York), $363.46.
- September 22 daily candle close: `null`.
- September 21 daily candle close: `340.739990234375` (market price $340.74).
- September 18 daily candle close: `303.25`.
- Incorrect result: `(363.46 - 303.25) / 303.25 * 100 = 19.854905193734535%`.
- Correct daily result: `(363.46 - 340.739990234375) / 340.739990234375 * 100 = 6.667843639367725%`, displayed as **+$22.72 (+6.67%)**.
- Yahoo quote metadata independently reports `regularMarketChangePercent: 6.668`.

The screenshot chart is weekly: its +17.55% legend is a weekly candle comparison and is a different measure from the daily stock details/watchlist change.

## Affected screenshot stocks

The source previous closes below preserve Yahoo binary floating-point values. Display percentages are rounded to two decimals. All regular quote dates are September 22; all correct previous closes are September 21.

| Symbol | Regular price | Production change | Correct previous close, raw | Correct change | Correct daily % |
| --- | ---: | ---: | ---: | ---: | ---: |
| ALAB | 363.46 | +19.85% | 340.739990234375 | +22.72 | +6.67% |
| SPY | 773.38 | +1.53% | 773.5 | -0.12 | -0.02% |
| QQQ | 747.46 | +3.61% | 741.469970703125 | +5.99 | +0.81% |
| IWM | 287.21 | +1.09% | 285.5799865722656 | +1.63 | +0.57% |
| APP | 328.73 | +6.71% | 330.1700134277344 | -1.44 | -0.44% |
| VST | 140.41 | -0.18% | 140.77999877929688 | -0.37 | -0.26% |
| STRL | 516.57 | -0.41% | 512.6400146484375 | +3.93 | +0.77% |
| NVDA | 228.87 | +2.97% | 227.3800048828125 | +1.49 | +0.66% |
| CRM | 233.28 | -1.95% | 236.4199981689453 | -3.14 | -1.33% |
| SKHY | 195.37 | +4.20% | 188.86000061035156 | +6.51 | +3.45% |
| MU | 1096.16 | +7.91% | 1043.9599609375 | +52.20 | +5.00% |
| AAOI | 107 | +1.74% | 108.66999816894531 | -1.67 | -1.54% |
| MRNA | 182.56 | +18.51% | 172.94000244140625 | +9.62 | +5.56% |
| META | 736.595 | +10.64% | 741.25 | -4.65 | -0.63% |
| SMCI | 41.54 | +6.27% | 41.20000076293945 | +0.34 | +0.83% |
| AMZN | 254.98 | +0.50% | 258.45001220703125 | -3.47 | -1.34% |
| WDC | 464.6 | +5.27% | 448.1700134277344 | +16.43 | +3.67% |

Six rows had the wrong direction as well as the wrong magnitude: SPY, APP, STRL, AAOI, META, and AMZN.

`SKHYNIX` was omitted from the stock snapshot response, and Yahoo returned 404 for that literal symbol. The screenshot alone does not identify its canonical provider symbol. Local literal references include `SKHYNIXUSDT` as a Binance Futures instrument; this row is not counted among the 17 verified affected stocks. No claim is made about its percentage.

## Source and metadata checks

- Production: `https://procharts.thefiscalwire.com/api/stocks/snapshots?symbols=ALAB,SPY,QQQ,IWM,APP,VST,STRL,NVDA,CRM,SKHY,MU,AAOI,MRNA,META,SMCI,AMZN,WDC,SKHYNIX`.
- Yahoo: `https://query1.finance.yahoo.com/v8/finance/chart/<symbol>?interval=1d&range=5d`, fetched directly with bounded concurrency.
- Also checked ALAB using `period1 = request time - 5 days` and `period2 = request time`, matching the production route window. Both request forms returned September 18/21 valid closes and a September 22 null close.
- `regularMarketPreviousClose`, `previousClose`, and `regularMarketChange` were absent from ALAB metadata in both request forms.
- `chartPreviousClose` was 252.54 for `range=5d`, but 293.56 for the custom five-calendar-day window. It describes the beginning of the requested range, not the prior session of the current quote. It must not be treated as the latest daily comparison baseline.
- Across the 17 verified stocks, the production implied baseline `lastPrice - priceChange` exactly equals the penultimate non-null daily candle. All latest regular prices equal Yahoo `regularMarketPrice`. The freshly calculated percentages agree with Yahoo `regularMarketChangePercent` within 0.001 percentage points.

These results describe a single premarket observation on September 23, 2026. Prices and source candle completeness can change; the audit does not establish that every ticker is always affected. It establishes that all 17 returned screenshot stocks were affected by the same data condition at this time.

## Representative venue caveats

Additional custom-window observations at approximately 10:46 UTC:

| Symbol | Metadata daily change % | `regularMarketChange` | `previousClose` / `regularMarketPreviousClose` |
| --- | ---: | --- | --- |
| ALAB | +6.668 | absent | absent |
| AAPL | +0.227 | absent | absent |
| GC=F | -0.528 | absent | absent |
| EURUSD=X | -0.3652 | absent | absent |
| ^N225 | +1.376 | absent | absent |

AAPL showed the same missing-latest-daily-close condition as ALAB. For gold futures, the exchange-local prior-day candle close produces a result consistent with the quote percentage at this observation time. EUR/USD quote metadata used a reference that differed from the prior daily candle close, so stock candle-based semantics should not be assumed to match every venue. Nikkei metadata still referred to September 18 and the five-calendar-day request contained only that same-day candle, so the window was insufficient to calculate an earlier-session comparison. These venue observations are limitations of the shared fallback design, not additional verified screenshot stock rows.

## Review

The corrected `getPreviousClose` helper was replayed against all 17 captured stock
quotes. Every selected baseline exactly matched the dated September 21 close,
and every resulting percentage matched the table above.

This report records a read-only production/provider comparison. No application code, production data, or credentials were changed. The application fix and regression/browser verification are tracked by the parent task.
