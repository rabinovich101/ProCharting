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
