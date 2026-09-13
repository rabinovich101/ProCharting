# Fix: drawings leak across symbols + Parallel Channel TradingView parity

Reported: "draw a parallel channel and lock it on one chart, go to another stock, the
channel is still there — this happens with all kinds of drawings. Also the parallel
channel itself doesn't behave exactly like TradingView."

## Root cause (verified)

`ChartDrawing` (`app/page.tsx:468`) carries **no instrument identity** — only `paneIndex`
and an optional `indicatorId`. So:

- `procharting.drawings` (`app/page.tsx:1009`) is one un-namespaced localStorage bucket.
- The hydrate effect (`app/page.tsx:11880`) has an empty dep array — it runs once on mount
  and never reacts to a symbol change.
- `selectSymbolSearchOption` (`app/page.tsx:20105`) swaps `pane.symbol` and has no drawing
  side effects at all.
- Every consumer filters on pane + timeframe only, never symbol: render `:18185`,
  hit-test `:14633`/`:14651`, object tree `:24559`, pane counts `:21766`/`:21768`.

**`locked` is a red herring.** Lock has zero effect on persistence or any render filter; it
only blocks the four *deletion* paths. So an unlocked stray can be erased after switching
symbols, while a locked stray answers every delete attempt with "Unlock drawing to delete
it" and visibly persists. Lock doesn't cause the leak — it removes the escape hatch from it.

## Plan

### Phase 1 — symbol-scope the drawings
- [x] Add `symbol: string` to `ChartDrawing`
- [x] Stamp it in `createChartDrawing` from `paneStatesRef.current[paneIndex]?.symbol`
- [x] Sanitize on load in `sanitizeSavedDrawings`
- [x] Add `shouldRenderDrawingForSymbol` next to the timeframe gate
- [x] Apply at all consumers, using each pane's own symbol (multi-pane safe)
- [x] Clear `selectedDrawingId` + `pendingDrawing` on symbol change
- [x] Lazy migration for symbol-less drawings on the `[chartPanes]` effect, which already
      waits for `pane.candles.length` so the symbol is settled

### Phase 2 — escape hatch
- [x] Wire the dormant `syncGlobally` field to a "Show on all symbols" row in the ⋯ menu

### Phase 3 — Parallel Channel parity
- [x] Rubber-band base-line preview from the second click (channels were the only
      multi-click tools rendering nothing until the final click)
- [x] Hide the dead arrow-end controls in both settings panels — the painter already
      suppresses arrow ends for channels, so the toggles did nothing
- [ ] **Blocked:** width-preserving endpoint drag · middle-line toggle + default ·
      extend left/right · background option · clickable interior.
      TradingView now gates the parallel channel behind "Join for free", so live ground
      truth could not be captured. These need TV's actual behaviour before implementing —
      guessing would be worse than leaving them.

### Phase 4 — verification
- [x] Symbol scoping verified in-browser: locked channel on BTCUSDT disappears on ETH
      (pane count 0), returns on BTC, survives reload
- [x] "Show on all symbols" verified both directions (pane count 1 ↔ 0)
- [x] Preview + removed arrow controls verified visually
- [x] `npm test` (exit 0) and `npm run build` both pass; `ARCHITECTURE.md` updated

## Review

**The reported bug is fixed and its cause was not what it looked like.** `ChartDrawing`
carried no instrument identity at all, so `procharting.drawings` was one global bucket
shared by every symbol; the hydrate effect had an empty dep array and the symbol-change
path had no drawing side effects. Every tool leaked, not just channels.

`locked` was a red herring — it has zero effect on persistence or any render filter. It
only blocks the four deletion paths, so a locked stray refuses "delete" on the wrong
symbol while an unlocked one can be erased. Lock didn't cause the leak; it removed the
escape hatch from it.

Fix: one `symbol` field, one predicate (`shouldRenderDrawingForSymbol`) mirroring the
existing `shouldRenderDrawingForTimeframe` gate, applied at each consumer against *that
pane's* symbol. The dormant `syncGlobally` field — already in the type, already
sanitized, already defaulted false, previously read only by a test attribute — became the
"Show on all symbols" opt-in.

Two traps worth recording. Migrating symbol-less drawings inside the hydrate effect would
have silently mis-tagged them: React runs effects in declaration order, so drawings
hydrate *before* the layout/`?symbol=` restore, when `pane.symbol` is still the default.
Stamping instead rides the `[chartPanes]` effect that waits on `pane.candles.length`.
And a `done` migration flag would have been worse than none — written during that same
first flush it would mark the migration complete having migrated nothing; the
`symbol === ''` test is self-limiting and needs no flag.

Parallel channel: two divergences were fixable without TradingView (missing preview, dead
arrow controls). The rest genuinely depend on TV's behaviour, which is now behind a
signup wall — left unimplemented rather than guessed.

---

# Fix: drawings shift levels when the timeframe changes

Reported: "i draw a line in 1D VST chart then i switch to 4H chart and i see the line
[not] touch same levels on the graph. i need it will be touch in any time frame same
levels anytime."

## Root cause (measured, not inferred)

Anchors are already time-based (`ChartDrawingAnchor.time`) and `price` is absolute, so the
vertical anchor was never wrong. The horizontal one was. The x axis is a logical bar index,
so closed sessions never become slots — which means a bar advances far more wall clock than
its nominal interval. Measured on the live VST series:

| timeframe | bar times | nominal | real | error |
|---|---|---|---|---|
| 1d | 13:30Z daily, 72h over weekends | 24.00h | 34.76h | x1.448 |
| 4h | 12:00Z + 16:00Z only, 2/session | 4.00h | 17.15h | x4.288 |

Inside the loaded range `getTimeAtVirtualIndex`/`getLogicalIndexAtTime` interpolate real bar
times and are exact. Outside it they extrapolated at the nominal interval, so the two
timeframes disagreed by x2.96. A right anchor 50 bars past the last 1d bar re-projected to
147 sessions on 4h instead of 50; the line read 162.83 on 1d against 177.84 on 4h at the
same date — a 15-point, 9% error. Crypto was never affected (Binance opens are exact
interval multiples).

## Change

- [x] `getEffectiveBarSpacingMs(candles, intervalMs)` — trailing-window mean bar spacing,
      O(1), falls back to `intervalMs` below 2 bars. Returns exactly `intervalMs` for a
      continuous market.
- [x] `getTimeAtVirtualIndex`: use it for `index < 0`, the `candles[i + 1]?.time ?? …`
      last-bar fallback (the boundary into the future region), and the past-the-end return.
- [x] `getLogicalIndexAtTime`: use it for the before-first and after-last branches.
- [x] Both derive it from the same call so they stay exact inverses — drag and duplicate
      round-trip index -> time -> index through `attachAnchorTime`.
- [x] New `tests/e2e/drawing-timeframe-anchors.spec.ts` with a session-gapped fixture.
- [x] Repaired `signed-out-auth.spec.ts:1283` — it switched timeframe as a guest, which
      `updateActiveTimeframe` has refused since 7e04e7c, so it could not pass.
- [x] ARCHITECTURE.md.

## Review

Verified three ways. A node harness over the real VST bar times: cross-timeframe session
offsets went from x2.94 overshoot to agreement, line error 15.01 -> 0.34, round-trip
lossless to 1e-12, crypto spacing unchanged at x1.000. The new e2e test asserts 1d and 4h
agree within half a session and fails without the fix (it put the anchor at +41.7 sessions
against +13.9). Screenshots of the same drawing on 1d and 4h show the same start level, the
same path through the candles, and the same slope.

Ten tests in `signed-out-auth.spec.ts` fail, all pre-existing: an A/B run on the same tree
with only this change toggled produced an identical failure set. Most are stale assertions
left by 7e04e7c, which freed drawing tools for guests without updating the spec.

Two consequences worth knowing. Anchors that already sat outside the loaded range
re-position once, because their stored timestamp encodes a calendar instant that was never
where the user put it; the creating timeframe is not recorded, so there is nothing to
migrate from. And the 4h/8h/12h stock series, aggregated from Yahoo 60m bars, undershoot
the daily extremes by ~1 point, so a line drawn onto a 1d high still sits marginally off
that candle on those intervals — upstream data, not anchoring.

## Price-axis badge redesign (2026-08-30)

The live-price badge on the price scale looked wrong. Reading the paint code turned up
three defects, only two of which were cosmetic.

- [x] **Tick text overprinted the badge.** `drawPriceAxisLabels` paints before
      `drawAxisFrameAndTicks`, both align to the same outer inset, and the tick loop had
      no occlusion test — measured **746 pixels of `rgb(15,15,15)` tick ink inside the
      green badge** in one live frame. It came and went as price drifted against the tick
      grid, which is why it read as flicker rather than as a fixed bug.
- [x] **The badge was a 30px slab** (38px with the countdown) where all six of its
      siblings — crosshair price, drawing labels, symbol name, previous close, visible
      high/low — are 22px.
- [x] **Its value sat ~2px above its own centre** (`top + Math.min(18, height - 7)`), and
      the band's centre is exactly where the dashed price line enters, so the line
      visibly passed *below* the digits it labels.

### Changes

- [x] New `features/chart/lib/painters/axis-badge.ts` — `AXIS_BADGE_HEIGHT` (22),
      `AXIS_BADGE_GAP` (2), `AXIS_BADGE_SLOT`, `AXIS_BADGE_TALL_HEIGHT` (36),
      `AXIS_FONT_SIZE`/`AXIS_FONT_SIZE_COMPACT`, and one `drawAxisBadge` painter that
      replaced six near-duplicate `fillRect` + `fillText` pairs.
- [x] Values centre on their own ink, not a per-call baseline. `textBaseline: 'middle'`
      alone still reads ~0.8px high (it centres the em box, which carries descender room
      digits never use), so the painter offsets by half the measured digit height, taken
      from a constant reference glyph — measuring the real value would bounce the price
      as `78,790.95` gains and loses its comma.
- [x] Ticks under a badge are omitted: `drawPriceAxisLabels` returns its painted bands,
      `drawAxisFrameAndTicks` takes them as a second argument and skips covered ticks.
- [x] `layoutPriceAxisLabels` gained `anchorOffset`, so the countdown badge anchors its
      **value row** on the price line and hangs the timer below instead of centring the
      block and pushing the price off the line.
- [x] Removed the magic baselines `+15 / +16 / +18 / +19 / +33` and
      `Math.min(18, height - 7)`, and the bare `24` (really `22 + gap`).
- [x] Design flow: new `design/gallery/components/price-axis.html`, `.pc-axis-*` recipe,
      gallery card, six new `--chart-*` tokens in `tokens.css` (both themes), and a
      promoted `### Price-axis badges` spec in `DESIGN.md`. `ARCHITECTURE.md` synced.
- [x] New diagnostics: `data-price-scale-badge-height`, `-last-price-height`,
      `-last-price-top`, `-axis-font-size`.

### Verification

Measured live against a running chart, before and after, at the same viewport:

| | before | after |
|---|---|---|
| tick ink on the badge (356px wide) | **746 px** | **0 px** |
| badge height | 30px | 22px |
| value off-centre vs the price line | −2.0px | −0.34 → +0.42px (sub-pixel) |
| countdown value row vs the line | n/a | −0.08px |
| left-side scale | — | 22px, 0 ink, 0.02px off-centre |
| dark theme (`#B8B8B8` ticks) | — | 22px, 0 tick-coloured px on badge |

- [x] `pnpm test` — all node suites pass.
- [x] `pnpm test:e2e signed-out-auth mobile-chart-shell` — 33 passed / 12 failed, and a
      stashed baseline run gives the **identical 12 failures by name**. No new failures.
- [x] `tsc --noEmit` and `next lint` clean on every touched file.

# Auto Trend Lines: lookback over every chart bar

Reported: the indicator's lookback maximum is 1500; make it cover all chart bars.

## Root cause

`normalizeAutomaticTrendLineOptions` clamped `lookbackBars` to
`AUTOMATIC_TREND_LINE_INPUT_LIMITS.lookbackBars.max` (1500) for every caller. The chart and the
scanner share that normalizer, so the chart could not scan more of the series it already holds,
while the scanner's bound cannot simply be raised with it: a scan reads `lookbackBars` of history
for every candidate against a flat per-symbol cost budget (`COST_PER_SYMBOL_MS.trendline`)
measured on the 1500-bar window.

## Plan

- [x] Add `AUTOMATIC_TREND_LINE_CHART_MAX_LOOKBACK_BARS` (50 000, the pane's
      `MAX_CANDLE_SERIES_LENGTH`) to `packages/scanner-core/src/indicators.ts`
- [x] Give `normalizeAutomaticTrendLineOptions` a `maxLookbackBars` parameter defaulting to the
      existing 1500 bound, so the scanner and its saved-scan parsing are untouched
- [x] Pass the chart ceiling from the chart's compute and legend paths
      (`app/procharts/lib/indicators.ts`)
- [x] Pass it from the settings dialog and use it as the `Lookback bars` field maximum
      (`features/chart/components/indicator-settings-fields.tsx`)
- [x] Widen the calculator's own defensive re-normalize so a chart-sized window is not cut back
- [x] Update the legend bound assertion in `tests/indicators.test.mts` to the new ceiling and
      cover a lookback past the scanner bound

## Review

`lookbackBars` on the chart now accepts up to 50 000 bars — every bar one pane can hold — while
the scanner keeps its 1500-bar bound. The window still resolves to
`min(lookbackBars, candles.length)`, so the study reads exactly the history the pane has loaded
and grows as the trader scrolls back; no extra candles are fetched.

Files changed:

- `packages/scanner-core/src/indicators.ts` — new chart ceiling constant; `maxLookbackBars`
  parameter on the normalizer; the calculator's re-normalize takes the widest ceiling.
- `app/procharts/lib/indicators.ts` — re-export the constant; chart compute and legend paths pass
  it.
- `app/procharts/features/chart/components/indicator-settings-fields.tsx` — field maximum and both
  normalizer calls use it.
- `app/procharts/tests/indicators.test.mts` — legend bound assertion updated; new assertion that a
  9000-bar lookback survives on the chart.
- `ARCHITECTURE.md` — documents the per-surface lookback ceiling.

### Verification

- Cost measured before committing to 50 000: 1500 bars 78–112 ms, 10 000 bars 61–130 ms,
  50 000 bars 196–532 ms (default and worst-case settings, smooth and random-walk series).
- `tests/indicators.test.mts` (119 320 checks), `automatic-trend-consensus`,
  `automatic-trend-origin`, `shared-indicators`, `scanner`, `scanner-extreme-options`,
  `scanner-trendline-options`, `scanner-trendline-editor`, `scanner-export` — all pass.
- `tsc -p app/procharts/tsconfig.json --noEmit` clean; eslint reports only the 10 pre-existing
  errors in `packages/scanner-core/src/indicators.ts` (identical on a stashed tree).
- Playwright against the running app: the dialog offers `max="50000"`, accepts and persists 50 000
  and 9000 across a reload, clamps 60 000 to 50 000, and both trend lines still draw.
  `auto-trend-lines.spec.ts -g "length bounds"` passes every functional assertion; its only
  failure is the sandbox blocking external logo CDNs (`net::ERR_TUNNEL_CONNECTION_FAILED`).

# Auto Trend Lines: the scanner takes the same bound

Follow-up: raise the scanner's lookback from 1500 to the same maximum as the chart.

## Plan

- [x] `AUTOMATIC_TREND_LINE_INPUT_LIMITS.lookbackBars.max` → 50 000 for both surfaces
- [x] Drop the per-surface ceiling added in the previous commit: no `maxLookbackBars` parameter,
      no `AUTOMATIC_TREND_LINE_CHART_MAX_LOOKBACK_BARS`, chart call sites back to one argument
- [x] Scale the scanner's trend-line cost estimate with the history each request reads, so the
      1.5 s latency budget stays true past the window it was measured on
- [x] Size the history batch by the same request, so one batch cannot hold millions of candles
- [x] Tests: raised bounds in `indicators.test.mts` and `scanner-trendline-editor.test.mts`; two
      new `services/scanner/tests/refine.test.mts` cases for the cost and batch scaling

## Review

One shared bound again: `lookbackBars` accepts 30–50 000 on the chart and in the scanner. The
normalizer has no per-surface parameter, so the diff against the pre-change tree is the limit
itself plus the two scanner budgets that the raise makes necessary.

Files changed:

- `packages/scanner-core/src/indicators.ts` — `lookbackBars.max` is 50 000; the per-surface
  parameter and chart constant are gone.
- `services/scanner/src/refine.ts` — `COST_PER_SYMBOL_MS.trendline` is charged per requested bar
  (`requiredTrendlineBars / TRENDLINE_COST_REFERENCE_BARS`, never below 1); `historyBatchSize` is
  `BATCH_CANDLE_BUDGET / widest requested bars`, clamped 1–100.
- `app/procharts/lib/indicators.ts`, `features/chart/components/indicator-settings-fields.tsx` —
  reverted to their pre-change form.
- `app/procharts/tests/indicators.test.mts`, `tests/scanner-trendline-editor.test.mts`,
  `services/scanner/tests/refine.test.mts` — bounds and new coverage.
- `ARCHITECTURE.md` — one shared bound; the candidate budget and history batching sections.

Scanner behaviour by requested lookback (1D, cost model and batch math):

| lookback | bars read | cost/symbol | candidates resolved | symbols/batch |
|---|---|---|---|---|
| 750 (default) | 850 | 3.3 ms | 454 | 100 |
| 1500 | 1600 | 5.3 ms | 284 | 53 |
| 5000 | 5100 | 16.8 ms | 200 (floor) | 16 |
| 50 000 | 50 100 | 165 ms | 200 (floor) | 1 |

Every scan at or under a 900-bar lookback is charged and batched exactly as before.

### Verification

- Measured per-symbol geometry cost against bars read: 850 → 11-39 ms, 5100 → 24 ms,
  10 100 → 50 ms, 20 100 → 92 ms, 50 100 → 222 ms. Linear past ~5 000 bars, which is what the
  cost estimate now assumes.
- `app/procharts` full suite (`npm test`) and `services/scanner` suite (172 pass, 2 pre-existing
  skips) green; both typecheck clean; eslint reports only the 10 pre-existing
  `packages/scanner-core/src/indicators.ts` errors.
- Playwright: `scanner.spec.ts -g "Auto Trend Line"` — 3 passed. Against the running app, the
  chart dialog offers `max="50000"` and clamps 60 000; the scanner editor accepts 50 000, marks
  50 001 invalid with Apply disabled, and applies a 20 000-bar geometry (its result column reads
  `P5 · 20000 bars · 3 touches`).
- Remaining factor, unchanged by this work: `MIN_INTERACTIVE_SYMBOLS` (200) is a floor the latency
  budget cannot shrink past, so a max-lookback scan still spends 200 symbols' worth of geometry on
  the request path — seconds, bounded by the history the lake actually holds for that timeframe.

# Auto Trend Lines: the length bounds take the same ceiling

Reported: "Maximum line length (bars) 1500 even if i change i want be able to increase it to max
candles in a chart."

## Plan

- [x] Name the shared ceiling once: `AUTOMATIC_TREND_LINE_MAX_BARS` (50 000, the pane's
      `MAX_CANDLE_SERIES_LENGTH`)
- [x] `minLengthBars` and `maxLengthBars` take it, alongside `lookbackBars`
- [x] Update the bound assertions in `automatic-trend-consensus.test.mts` and the dialog clamp in
      `auto-trend-lines.spec.ts`

## Review

All three settings measured in bars — lookback, minimum length, maximum length — now share one
ceiling of 50 000, on the chart and in the scanner. `maxLengthBars` is what the report named;
`minLengthBars` came with it because the two are the ends of one span filter, and leaving the
minimum at 1500 would have made a long span expressible only from one side.

Zero still means what it did: minimum 0 uses Auto, maximum 0 allows any length. Contradictory
limits still collapse to one feasible interval (`maxLengthBars = max(minLengthBars, requested)`),
and a length bound longer than the loaded series simply retains no lines, as before.

Files changed:

- `packages/scanner-core/src/indicators.ts` — `AUTOMATIC_TREND_LINE_MAX_BARS` replaces the three
  separate literals in `AUTOMATIC_TREND_LINE_INPUT_LIMITS`.
- `app/procharts/tests/automatic-trend-consensus.test.mts` — the bounded-length assertion reads the
  limit instead of 1500.
- `app/procharts/tests/e2e/auto-trend-lines.spec.ts` — 9999 is now kept; 60 000 clamps to 50 000.
- `ARCHITECTURE.md` — the ceiling covers all three bar settings.

### Verification

- `app/procharts` full suite green (`npm test`, exit 0); `services/scanner` 172 pass, 0 fail, 2
  pre-existing skips. Typecheck clean; eslint unchanged at the 10 pre-existing
  `packages/scanner-core/src/indicators.ts` errors.
- The scanner's generic limit loop in `scanner-trendline-options.test.mts` covers `minLengthBars`
  and `maxLengthBars` at `limit.max + 1` and `limit.min - 1`, so the raised bound is enforced on the
  saved-scan parse path too.
- Playwright `auto-trend-lines.spec.ts -g "length bounds"`: every functional assertion passes,
  including the dialog keeping 9999 and clamping 60 000 to 50 000. Its only failure remains the
  sandbox blocking external logo CDNs (`net::ERR_TUNNEL_CONNECTION_FAILED`) at the closing
  `expect(errors).toEqual([])`.
