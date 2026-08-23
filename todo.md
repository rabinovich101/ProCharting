# MACD 4-Bar Divergence scanner signals — 2026-08-23

Add the chart's existing `MACD 4-Bar Divergence` detector to the stock scanner so a
filter can select a bullish buy signal or bearish sell signal that confirms on the
latest bar of a daily, weekly, or monthly scanner timeframe.

## Behavior contract

- Reuse the chart indicator's strict four-bar, same-sign-wave detector and default MACD
  settings: close, 12/26/9, EMA oscillator, and EMA signal. The scanner must not carry a
  second approximation of the divergence rule.
- `Buy signal now` means the bullish divergence first confirms on the latest available
  bar; `Sell signal now` means the symmetric bearish divergence first confirms there.
- Confirmation time and marker position are different facts. A chart marker may stay on
  an earlier price extreme, so the shared detector will expose the confirmation index as
  metadata while preserving its current non-repainting marker output.
- A filter is unique per supported higher timeframe (`1D`, `1W`, or `1M`). Editing its
  buy/sell direction updates that chip; another timeframe may have its own independent chip.
- The event is rebuilt from stock OHLCV history through the scanner's existing bounded,
  cached Alpaca local-series path. No TradingView pseudo-column, client-side calculation,
  extra React request, or non-stock implementation is introduced.
- Presets and URL filters retain the normal `ScannerFieldFilter` shape with
  `operator: "is"`, `value: "buy" | "sell"`, and the chosen timeframe.

## Implementation decisions

- Add a dedicated local scanner field rather than adding the event to
  `SCANNER_INDICATOR_FIELDS`; that list maps to numeric TradingView columns, while this is
  a locally computed current-bar event.
- Extend the shared chart detector to return divergence events containing direction,
  confirmation index, and marker. Keep `calculateMacdFourBarDivergenceMarkers` as a thin
  compatibility projection so existing chart behavior and consumers do not change.
- Put scanner calculation in a small pure adapter alongside the existing local S/R and
  Supertrend adapters, then let `resolveScannerLocalSeries` fetch one candle series per
  requested timeframe and attach one synthetic signal value.
- Reuse the current scanner editor layout and state. The new field needs only a signal
  select, timeframe select, concise explanation, validation, summary wording, and catalog
  entries; no new component or effect is warranted.
- Keep intraday choices out of this local event filter. Live verification showed Alpaca's
  batched hourly response paginates aggregates by their underlying minute records, exhausting
  the scanner's bounded page budget on a broad scan. Supporting that safely needs a precomputed
  batch candle source; increasing the request allowance would make the interactive path
  unbounded.

## Checklist

- [x] 1 · Trace the chart detector, scanner field validation/evaluation, local historical
      series path, filter catalog/editor, persistence shape, tests, and architecture notes.
- [x] 2 · Expose shared divergence confirmation events without changing chart markers.
- [x] 3 · Add the local scanner field, validation, identity, request collection, latest-bar
      matching, and candidate-filter stripping.
- [x] 4 · Calculate default MACD divergence signals from cached scanner candles and wire
      them into the bounded per-timeframe local-series resolver.
- [x] 5 · Add `MACD 4-Bar Divergence` to the scanner catalog and quick rail with
      `Buy signal now` / `Sell signal now` and daily/weekly/monthly timeframe controls.
- [x] 6 · Add focused regression coverage for confirmation timing, both directions,
      validation (including rejected intraday payloads), deduplication, persistence,
      timeframe isolation, and row matching.
- [x] 7 · Run focused tests, the relevant scanner/indicator suites, typecheck, lint, and a
      production build.
- [x] 8 · Update `ARCHITECTURE.md`, complete this review, and verify the live scanner with
      Playwright plus browser console/network inspection.
- [x] 9 · Remove temporary browser artifacts, review the final diff, commit only this
      task's files, push the branch, and report the unrelated worktree changes left intact.

## Review

- Added a shared divergence-event result carrying `confirmedIndex`, direction, and the existing
  non-repainting marker. The chart keeps consuming the marker projection unchanged; the scanner
  matches only when confirmation occurs at the latest candle index.
- Added the validated local scanner filter, synthetic `M4D[|timeframe]` values, request
  collection, local-filter stripping, matching, catalog/rail entry, signal editor, persistence,
  and independent per-timeframe chip identities. MACD remove controls now include timeframe and
  signal after the field name, keeping parallel chips distinct for assistive technology without
  colliding with the editable chip name.
- Limited this filter to `1D`, `1W`, and `1M`. A real 1h scan exposed Alpaca's underlying-minute
  pagination and failed the four-page completeness guard; daily, weekly, and monthly complete on
  the existing bounded batched path. The validator drops forged/legacy intraday payloads instead
  of letting them reach a known-incomplete provider path.
- Verification passed: focused MACD scanner tests; scanner core, Supertrend, levels, slope, and
  export suites; all 112,948 indicator checks; TypeScript; task-file and repository ESLint; and
  the production build. The complete 35-case Chromium scanner suite passes, including the focused
  MACD add/edit/remove flow and legacy filter accessibility behavior. A separate live browser run
  confirmed the three editor choices, buy/1D plus sell/1W request serialization, a real scanner
  HTTP 200, distinct accessible removal names, no page errors, and no failed final scanner request.

---

# Remove the chart earnings-event feature — 2026-08-23

Roll back everything introduced by `9e61b1a feat(chart): add TradingView-style earnings
markers` (plus its follow-up `187247e` and the uncommitted edits still sitting on top of
it), so the chart no longer fetches, renders, or documents stock earnings events.

## Scope decisions

- **Removed:** the `/api/stocks/earnings` route, the `earnings-events` pure helpers, the
  `useStockEarningsEvents` hook, the `EarningsEventMarkers` overlay and its ChartWorkspace
  wiring, `STOCK_EARNINGS_ENDPOINT`, the `chart-earnings-*` CSS, the `--chart-event-*`
  tokens, the unit suite and its package script, the Playwright earnings specs and their
  route mock, and the earnings design-system entry, gallery card, gallery preview, QA
  section, and architecture chapter.
- **Kept:** the scanner's `earningsDate` / `earningsNextDate` filters and columns, the
  TradingView `price_earnings_ttm` / `earnings_per_share_*` fundamentals, and the `fund-pe`
  indicator. Those belong to the screener, predate this feature, and were untouched by it.
- **Kept:** the wheel listener now attaching to `.chart-pane-stack` instead of the raw
  canvas. It is zoom-behavior code that later commits build on; only its earnings wording
  is dropped.

## Checklist

- [x] 1 · Delete the earnings-only source, route, test, and gallery files.
- [x] 2 · Unwire ChartWorkspace: imports, pane inputs, hook call, and overlay render.
- [x] 3 · Drop `STOCK_EARNINGS_ENDPOINT` and the `chart-earnings-*` CSS block.
- [x] 4 · Drop the `--chart-event-*` tokens and the gallery preview CSS block.
- [x] 5 · Remove the package.json test script and the earnings Playwright specs/mock hook.
- [x] 6 · Remove the ARCHITECTURE, DESIGN, gallery index, and design-qa sections.
- [x] 7 · Verify: grep clean, lint, typecheck, full unit suite, production build.
- [x] 8 · Verify in the running app with Playwright + devtools that stock charts render
      with no earnings markers, no `/api/stocks/earnings` request, and no console errors.
- [x] 9 · Clean artifacts, commit, push.

## Review

- Deleted the six earnings-only files: the `/api/stocks/earnings` route, `earnings-events.ts`,
  `use-stock-earnings-events.ts`, `earnings-event-markers.tsx`, `earnings-events.test.mts`, and
  the `design/gallery/components/earnings-events.html` artboard.
- Unwired ChartWorkspace back to its pre-feature shape: both imports, `earningsPaneInputs`,
  the `useStockEarningsEvents` call, and the marker branch in `renderPaneOverlays` are gone, so
  that helper is again a plain arrow returning `<PaneOverlays />`. The wheel listener still binds
  to `.chart-pane-stack`; only its earnings wording was dropped, because later zoom work builds
  on that binding and reverting it would regress unrelated behavior.
- Removed `STOCK_EARNINGS_ENDPOINT`, the 179-line `chart-earnings-*` CSS block, the six
  `--chart-event-*` declarations in `app/globals.css`, the three in `design/tokens.css`, the
  `test:earnings-events` script and its place in the `test` chain, the two Playwright earnings
  specs with their `getEarningsEvents` mock hook and route, the `earnings-event-*` design-system
  entries, the gallery card, the gallery preview CSS, the `design-qa.md` section, and the
  `## Stock Earnings Events` architecture chapter.
- Left the screener's earnings surface untouched: `earningsDate` / `earningsNextDate` filters and
  presets, the TradingView `price_earnings_ttm` and `earnings_per_share_*` fundamentals, and the
  `fund-pe` indicator. Those predate this feature and were not part of its commit.
- Verified: `pnpm -w run typecheck` and lint clean, the full `pnpm test` chain exits 0, and the
  production build succeeds with `/api/stocks/earnings` absent from the route manifest. The live
  route now 404s and the running app fires no earnings request, renders no earnings DOM, and
  resolves no `--chart-event-*` token.
- Playwright: all 11 remaining `stock-symbols.spec.ts` tests pass (13 before; the 2 earnings tests
  were removed), and `indicator-pane-sizes`, `dismiss-layer`, `drawing-timeframe-anchors`,
  `undo-redo`, and `bar-replay` pass. The one failure seen there — `undo-redo` stock navigation
  picking `MSFTUSDT` over `MSFT` — reproduces identically at `HEAD`: it is a pre-existing
  cold-`.next` race in the spec's `selectStock` helper, where the first-hit compile of
  `/api/stocks/search` lets a crypto option win the `hasText` match.
- Browser and Playwright artifacts were removed. The untracked `output/` directory is unrelated
  and left in place.
