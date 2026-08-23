# MACD four-bar price divergence indicator — 2026-08-23

The recording shows ORCL on the weekly chart with two negative MACD histogram waves
circled. The newer red wave is shallower (its values are numerically greater, closer to
zero) while price makes a lower low. The requested green case is the exact inverse:
positive momentum makes a lower high while price makes a higher high.

## Behavior contract

- A histogram **wave** is one uninterrupted run on the same side of zero. A zero value
  follows the app's existing MACD coloring and belongs to the positive/green side.
- Compare the newest rolling four bars in the current wave with the **final four bars of
  the immediately previous wave of the same sign**. A same-sign wave shorter than four
  bars is not skipped; it makes the next comparison ineligible.
- Bullish/red divergence requires each current histogram bar to be strictly greater
  (shallower) than its chronological counterpart and the current wave's price low to be
  strictly below the prior negative wave's price low.
- Bearish/green divergence requires each current histogram bar to be strictly lower than
  its chronological counterpart and the current wave's price high to be strictly above
  the prior positive wave's price high.
- Emit only the first qualifying marker in each wave. Anchor it to the candle that owns
  the latest wave price extreme known when the condition first confirms: a green
  up-triangle below the bullish low or a red down-triangle above the bearish high. The
  marker stays at that first-confirmed location if the wave later extends.
- Missing or non-finite histogram data resets current and previous wave history so the
  detector never compares across a data gap.
- The detector uses the selected MACD source, fast/slow/signal lengths, and oscillator and
  signal MA types. It does not alter the existing MACD indicator.

## Implementation decisions

- Register a separate built-in `MACD 4-Bar Divergence` price overlay. Existing price-pane
  indicators already own chart markers, so this requires no new canvas path or React state.
- Keep the detector as a pure exported helper in `lib/indicators.ts`; one forward pass is
  sufficient and adds no extra React render or browser-side data fetch.
- Reuse the existing MACD calculation and indicator settings UI. Only the new definition,
  formula branch, formula metadata, and focused tests should change.
- Preserve the unrelated in-flight earnings-event changes already present in the worktree.

## Checklist

- [x] 1 · Inspect the recording and map the demonstrated red-wave relationship to the
      symmetric green rule.
- [x] 2 · Trace indicator registration, MACD calculation, settings, marker painting, and
      registry tests; choose the existing price-overlay marker path.
- [x] 3 · Implement the pure four-bar wave detector with strict histogram and price tests,
  previous-wave tracking, and one signal per wave.
- [x] 4 · Register `MACD 4-Bar Divergence`, wire MACD inputs and bullish/bearish colors,
  and expose it through the existing indicator catalog.
- [x] 5 · Add deterministic unit coverage for bullish, bearish, rejected, short-wave,
  rolling-window, no-duplicate, settings-label, and registry behavior.
- [x] 6 · Run the focused indicator suite, lint/typecheck, and the relevant broader tests.
- [x] 7 · Verify in the running app with Playwright and browser developer tools: search,
      add, render, settings, both color schemes where fixture data permits, and console/network.
- [x] 8 · Update `ARCHITECTURE.md`, review the final diff, remove temporary browser/video
      artifacts, commit only task-owned files, push the branch, and report any unrelated dirty
      files that necessarily remain.

## Review

- Added the separate `MACD 4-Bar Divergence` price overlay without changing the existing
  MACD pane. Its pure detector tracks same-sign histogram waves in one forward pass,
  compares strict chronological four-bar windows, evaluates whole-wave price extrema,
  resets across data gaps, and emits one fixed bullish or bearish marker per wave.
- Reused the built-in indicator catalog, MACD calculation inputs, price-marker renderer,
  legend, settings dialog, and saved-layout model. The React surface adds only a derived
  formula check; there is no new component state, effect, request, or rendering path.
- Added deterministic unit coverage for both directions and the rejection, rolling,
  short-wave, gap, price-extreme, tie, non-repainting, settings-label, and catalog cases.
  `pnpm test:indicators` passed all 112,946 checks; `pnpm run typecheck:test`, lint, the
  complete `pnpm test` chain, and the production build also passed.
- Added an authenticated Chromium flow that searches for and adds the indicator, verifies
  its price legend and settings action, checks every shared MACD input and both marker
  colors, and asserts that no browser page or console errors occurred. The focused run
  passed. A pre-existing broad catalog test still assumes signed-out indicator access and
  times out at the account gate; the focused test uses the supported authenticated path.
- Updated the indicator architecture contract and removed task-generated browser and
  Playwright artifacts. Pre-existing earnings-event edits and the untracked `output/`
  directory were deliberately preserved and excluded from this task.
