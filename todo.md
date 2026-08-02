# Task: Remove the indicator-search leading icon

## Checklist

- [x] Locate the indicator picker search input and identify the icon implementation.
- [x] Remove the decorative icon markup and its unused CSS.
- [x] Restore balanced input padding after removing the icon.
- [x] Run focused static checks and verify the picker with Playwright and browser devtools.
- [x] Review, commit, push, and leave the worktree clean.

## Review

Removed the decorative magnifying-glass span from the indicator picker and deleted its desktop and
mobile CSS. The search input now uses symmetric 12px horizontal padding. All four project test suites
and `tsc --noEmit` pass. Playwright/devtools verified the empty input contains no glyph and retains the
expected padding at desktop and 390px mobile widths. The only console errors were unrelated environment
failures from Google Analytics and the unavailable local indicators API. No architecture changed, so
`ARCHITECTURE.md` did not require an update.

---

# Task: ADAPTIVE SWING ENGINE v6.0 — Pine → ProScript, backtest US large caps

Convert the user's Pine v5 `ADAPTIVE SWING ENGINE v6.0` into ProScript, run it over every
US-listed stock with market cap **≥ $5B**, evaluation window **2026-01-01 → 2026-08-02**,
and emit a CSV report.

## User decisions (asked and answered)

| Question | Answer |
|---|---|
| Backtest window (paste said `1.1.2026 → 1.1.2026`) | **2026-01-01 → today (2026-08-02)** |
| Exits (missing from the paste) | **initial stop `entry − 1.5×ATR_entry`, trailing stop `peak_close − 2.5×ATR_entry`** |
| ProScript can't express the strategy | **Extend the engine** |

## Bugs found in the Pine source (and how each is handled)

1. **No exit logic at all.** The paste ends mid-PHASE 6 at `peak_close := close[1]`. `entry_price`,
   `atr_entry` and `peak_close` are assigned but never read, and there is no `strategy.close` /
   `strategy.exit`. With `pyramiding=0` the strategy enters once and holds forever → it silently
   degenerates into buy-and-hold. **Fix:** implement the exit those three variables were staged
   for — frozen-ATR initial stop + trailing stop off the peak close (multiples per user).
2. **`in_envelope` is dead code.** Computed in PHASE 4, never referenced in `all_gates_pass`.
   Its thresholds (median ATR% 2.25–5.64, pullback p80 1.33–1.69 ATR, median ADDV ≥ $500M,
   ≥1255 bars) are a *symbol-eligibility* profile. **Fix:** AND it into the entry condition.
3. **`enough_history = bar_index >= 300` is 2 bars short.** The profiling loop reads `sma_50[252]`,
   which needs 302 bars; at bars 300–301 `sma_50[i]` is `na`, silently corrupting `trend_days` and
   `pb_p80`. **Fix:** natural NaN propagation — a ProScript percentile is `na` until its window is
   complete.
4. **`run_peak_close` never resets** — it is an all-time running max, so `curr_pb` measures the
   pullback from the all-time high. A p80 pullback band of 1.33–1.69 ATR only makes sense against a
   *rolling* peak; against the ATH virtually no symbol could ever pass. **Fix:** rolling
   `highest(close, 252)`.
5. **`volRatio` divides by zero** when `volAvg_20 == 0`. Pine guards it to `0`; ProScript yields a
   non-finite value, which comparisons reject — same outcome, no fix needed.
6. **`atr_entry := atr_14[1]` is correct and must be preserved.** Entries fill at the *next* bar's
   open (`process_orders_on_close=false`), so the ATR must be sampled at the signal bar, not the
   fill bar. Sampling the fill bar's own ATR would be lookahead.

## Language gap

ProScript v1 supports only `sma`/`ema`/`rsi`, comparisons, `crossover`/`crossunder`, `and`/`or`.
The strategy additionally needs arithmetic, bar offsets (`high[10]`), `atr`, `highest`, rolling
`percentile`, conditional masking, and stop / trailing-stop exits.

## Checklist

### Phase A — extend the ProScript engine (`TEST/binance-chart-test/lib/strategy.ts`)
- [x] Unify the value/condition grammars into one expression parser
      (`?:` > `or` > `and` > compare > `+ -` > `* /` > unary > `[offset]` > primary)
- [x] Tokenizer: add `+ - * / [ ] ? :`
- [x] Add `na` literal and truthiness rules (true ⇔ finite and ≠ 0); preserve the v1 behaviour that
      a non-finite operand makes a comparison false
- [x] Series definitions become expression-valued; materialise expressions to arrays with a cache
- [x] New functions: `atr(len)`, `rma(src,len)`, `highest(src,len)`, `lowest(src,len)`,
      `percentile(src,len,p)` (window must be complete; skips masked/NaN entries)
- [x] Add `bar_index` base series
- [x] Add `stop_loss` / `trailing_stop` statements (`N * series` or `N%`)
- [x] Engine: frozen unit sampled at `entryIndex − 1`, peak-close trail, intrabar stop fill at
      `min(open, stop)` for longs; new `exitReason: 'stop'`
- [x] Keep v1 scripts compiling unchanged (back-compat)

### Phase B — verify the engine
- [x] New `tests/strategy-expressions.test.mts` covering each function and stop/trail fills
- [x] `pnpm test` green (4 suites), `tsc --noEmit` clean
- [x] Playwright: Strategy Lab runs both the v1 default and a new-syntax script (280 trades, all
      `stop` exits); language guide renders the new sections

### Phase C — convert the strategy
- [x] `TEST/mcp-adaptive-swing-2026/adaptive-swing-v6.proscript`
- [x] `validate_proscript` clean — 25 series, 1 rule, both risk exits parsed
- [x] Gate values hand-checked on 8 symbols; every profile value finite and plausible

### Phase D — universe + sweep
- [x] `scan_market`: 1,166 US stocks at `marketCap >= 5B`
- [x] Bar budget calibrated: 1255 + 145 = 1,400 bars puts the first eligible bar on 2026-01-02
- [x] Sweep run — 2,332 backtests in 86s, 1 data failure (HUBB)
- [x] `backtest-results.csv`, `trades.csv`, `summary.json`, `README.md`

### Phase E — wrap up
- [x] `ARCHITECTURE.md` updated with the expression grammar and protective-exit semantics
- [x] Review section below
- [x] Commit, push, clean up artifacts (merged to `main` as PR #92, `34ce579`)

## Review

### What changed

**Engine (`lib/strategy.ts`).** ProScript v1 could not express this strategy — no arithmetic, bar
offsets, ATR, `highest`, percentile, or stops. Rather than bolt on isolated features, the value and
condition grammars were merged into one expression parser. A condition is now just an expression
read for truthiness, and comparisons evaluate to 1/0, so boolean gates become ordinary named series
that later rules reuse. That single change made most of the strategy expressible; the rest was five
new functions and two statements. Expressions materialise to arrays once per run, cached by AST node
identity. All v1 scripts still compile — the existing test suite passed untouched.

**Protective exits.** `stop_loss` and `trailing_stop` are resting orders: they trigger inside the
bar, and a bar that gaps through fills at the open. The unit series is sampled at the bar *before*
the fill, which is both Pine's `atr_entry := atr_14[1]` and the only lookahead-free choice, since
the order is placed at the fill bar's open. A dedicated test pins this: the unit series is the bar
range, the signal bar's range is 2 and the fill bar's is 40, so reading the wrong bar would place
the stop out of reach and the test would fail.

**Surfaces updated alongside.** The MCP tool description now documents the grammar, and the backtest
response carries `seriesLast` so a caller can see why a gate never opened. Strategy Lab's language
guide gained Expressions / Functions / Protective exits sections.

### What the results say

`GATES_ONLY` — the strategy as the Pine source actually runs — traded 916 of 1,165 symbols, 2,583
trades, 32.6% win rate, mean +0.72% and median −3.06% per symbol, +$662k aggregate on $116.5M. A
textbook breakout distribution: mostly small stops, carried by a thin tail (INTC +153%, AAOI +111%).

`ENVELOPE` took 8 trades across 3 symbols. The cause is quantified in the README: `env_pb` passes
for 3.2% of the universe, and universe-median `pb_p80` is **6.01 ATR** against a required ceiling of
**1.69**. The band is roughly 4× too tight, and it pulls against the same envelope's demand for
≥2.25% median ATR. Note this is *not* caused by the rolling-peak fix — the original all-time peak
yields larger pullbacks still, so it would admit even fewer names.

### Judgement calls worth flagging

- **Ran both envelope readings** instead of picking one. The envelope was dead code; wiring it in is
  the defensible fix, but doing so alone would have returned 8 trades and no usable report.
- **Rolling 252-bar peak** replaces the never-resetting running max. The 1.33–1.69 ATR band only
  describes a rolling statistic; against an all-time high it is unreachable by construction.
- **Envelope kept as a bar-level gate** rather than a pre-filter, so eligibility is evaluated
  point-in-time with no lookahead.
- **`bar_index >= 1255` retained in both variants**, which pins the first tradeable session to
  2026-01-02 and isolates the envelope as the only difference between them.

### Not done

- The `1.5×` / `2.5×` ATR stop multiples are the reconstruction the user approved, not the original
  author's numbers — the Pine paste was truncated before its exit logic.
- No walk-forward or parameter sweep; this is a single pass on the strategy as specified.
