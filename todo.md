# Improve automatic trend lines from the META reference

Goal: make `Auto Trend Lines` recover the major active structures shown in the supplied META
recording by searching enough daily history and treating price movement through a line as a
volatility-scaled excursion instead of an immediate structural break. Pivot contacts must remain
precise, excursions up to `1.5 × ATR` must remain eligible but reduce line quality, and genuinely
deeper breaks must still invalidate the candidate.

## Checklist

- [x] 1. Expand the default structural lookback from 250 to 750 bars and its configurable maximum
  from 500 to 1500, migrate only unversioned saved instances still carrying the former default,
  and preserve the existing bounded pivot sampling and deterministic runtime.
- [x] 2. Decouple the tight ATR pivot-touch tolerance from line-break validation: keep exact
  multi-touch anchors, allow wick/body excursions no deeper than `1.5 × ATR`, score repeated
  excursions as lower integrity, and use the same allowance at the current candle.
- [x] 3. Add deterministic regression coverage for repeated recovered sub-`1.5 × ATR` META-like
  penetrations, a penetration beyond the boundary, the longer default history, normalized input
  limits/legend values, and continued rejection of a material breakout.
- [x] 4. Re-run the calculator against current META daily candles and compare selected line values,
  anchors, spans, and touch counts with the supplied hand-drawn structures before accepting the
  scoring behavior.
- [x] 5. Update `ARCHITECTURE.md` with the longer bounded search horizon and the separate
  touch-fit/maximum-excursion contracts.
- [x] 6. Run the indicator unit suite, TypeScript, targeted ESLint, focused Playwright coverage, and
  the production build; fix every task-related failure at its root cause.
- [x] 7. Verify the live META overlay and settings at desktop/mobile sizes in a DevTools-backed
  browser, inspect page/console errors, and remove the extracted video frames plus browser artifacts.
- [x] 8. Review the task-only diff, record the review below, commit, push, and confirm a clean,
  up-to-date worktree.

## Notes / boundaries

- `ATR tolerance` remains the narrow contact band used to decide whether a confirmed pivot is a
  meaningful touch. The fixed `1.5 × ATR` allowance is only the maximum permissible excursion;
  widening the touch band would manufacture weak contacts and false trend lines.
- Repeated tolerated crossings are soft negative evidence through the existing integrity score.
  They are not promoted to touches and cannot excuse a move beyond the hard excursion boundary;
  a sustained run of closes through the fixed recovery band still invalidates stale structure.
- This iteration continues to render trend lines that remain relevant at the latest candle. It does
  not add historical broken segments, parallel-channel cloning, or future-time projections.

## Review

- Expanded the real structural search horizon to 750 bars by default (1500 maximum) and fixed the
  registered computation path that previously re-capped the effective lookback at 500. Minimum
  anchor spacing now uses available history, so new listings still produce defensible structures.
- Separated exact pivot fit from structural validity. Wicks may recover inside the fixed 1.5 ATR
  boundary and reduce integrity score; a deeper wick or more than `min(5, pivot strength)`
  consecutive closes beyond the independent 0.35 ATR recovery band invalidates stale geometry.
- Versioned the new defaults and centralized active-indicator migration across saved layouts,
  cloud ingestion, snapshots, and indicator templates. Unversioned instances carrying the former
  250-bar default upgrade once to 750, while a versioned user-selected 250 remains unchanged.
- Current META daily data through 2026-08-14 still selects resistance at 674.90 and 676.95 plus
  support at 525.91 and 547.29; the latter closely follows the user's shallow hand-drawn support.
  Live desktop/mobile overlay QA and the final DevTools-backed META chart were nonblank and reported
  no browser warnings or errors. Temporary video and Playwright artifacts were removed.
- Verification passed: all 114,300 indicator checks, the complete `pnpm test` suite, TypeScript,
  targeted production ESLint, two focused Chromium scenarios, the optimized production build, and
  `git diff --check`. Two independent task-only reviews found no remaining P0–P2 issues after the
  sustained-break, widened-tolerance, equivalent-geometry, short-history, long-history competition,
  score-integrity, dispatcher, and template-migration regressions were added.

---

# Add an automatic trend-line indicator

Goal: add a built-in price-overlay indicator that identifies the strongest current support and
resistance trend lines from OHLC candles, favors confirmed multi-touch structure, adapts its
tolerance to volatility, rejects broken or duplicate candidates, and remains configurable and
testable through the existing indicator engine and settings UI.

## Checklist

- [x] 1. Add a bounded, deterministic automatic-trend-line calculator using confirmed high/low
  pivots, ATR-normalized tolerance, candle-body/wick validation, multi-touch scoring, recency and
  span ranking, and geometric deduplication.
- [x] 2. Register the calculator as the built-in `Auto Trend Lines` price overlay, expose focused
  inputs for pivot strength, history, minimum touches, lines per side, and ATR tolerance, and map
  resistance/support colors through the existing legend and settings contracts.
- [x] 3. Add deterministic unit coverage for rising/falling structures, touch strength, breakout
  invalidation, volatility scaling, candidate deduplication/caps, short/no-trend data, registry
  computation, labels, and finite output.
- [x] 4. Extend the focused Playwright indicator audit to add the new indicator, verify its legend
  and settings controls, and prove the rendered chart remains nonblank and error-free.
- [x] 5. Update `ARCHITECTURE.md` with the trend-line detection boundary, confirmation/scoring
  rules, runtime bound, and the distinction between active structural lines and historical signals.
- [x] 6. Run formatting, TypeScript, targeted ESLint, the indicator unit suite, focused Playwright,
  and the production build; fix every task-related failure at its root cause.
- [x] 7. Verify desktop and mobile behavior in a DevTools-backed browser, inspect settings and the
  actual overlay, check runtime errors, and remove temporary screenshots and test artifacts.
- [x] 8. Review the task-only diff, record the review below, commit, push, and confirm a clean
  worktree.

## Notes / boundaries

- A line is derived only from pivots confirmed by bars on both sides. Pair enumeration is capped
  to the most recent pivots inside a bounded lookback, so runtime stays predictable even when the
  chart contains dense one-bar swings.
- ATR-normalized tolerance makes the same defaults usable across instruments and price scales.
  Candle bodies may not break a candidate; small isolated wick probes are tolerated, while large
  or repeated violations invalidate it.
- Touch count is the primary rank. Span, recent confirmation, current-price relevance, and fit
  break ties; near-identical projections are collapsed before applying the per-side line cap.
- The overlay represents trend structure that is valid at the latest candle. It is not a trading
  signal or a guarantee of future support/resistance, and an invalidated line should disappear
  instead of being kept as a stale historical decoration.
- Existing drawings, manual trend-line tools, support/resistance indicators, persistence, pane
  layout, and renderer contracts remain unchanged.

## Review

- Added the built-in `Auto Trend Lines` price overlay. It enumerates bounded confirmed-pivot pairs,
  finds ATR-normalized multi-touch consensus, rejects structurally broken candidates, scores fit,
  span, recency, integrity, and price relevance, deduplicates equivalent geometry, and renders the
  strongest active support/resistance lines with touch-count labels and widths.
- Centralized defaults and limits across calculation, legend, settings, and saved layouts. The
  dialog preserves incomplete keyboard drafts, persists only normalized effective values, and
  raises the lookback minimum when stronger pivots or more touches need a wider feasible window.
  Strict OHLC validation rejects malformed candles while zero/negative futures or spread prices
  remain supported.
- Verification passed: the full `pnpm test` path (including 114,273 indicator checks), TypeScript,
  targeted production/test ESLint, the focused authenticated Chromium workflow, the optimized
  Next.js build, and `git diff --check`. The focused browser test proves live projected values,
  character-by-character numeric entry, exact bounds, cross-field normalization, desktop/mobile
  dialog fit, settings persistence, colors, a nonblank chart, and no page errors.
- DevTools-backed live QA rendered a 2358×1342 chart canvas in a 1280×720 CSS viewport, exercised
  chart navigation without console or page-error events, and confirmed the responsive shell after
  the earlier desktop/mobile pass. The optional local indicators service remained unavailable and
  authenticated E2E logged the expected local Supabase proxy warning; neither affected the chart.
- Two independent task-only reviews found no remaining P0–P2 issues after adding falling-channel,
  determinism, malformed/negative-price, isolated-wick, feasible-lookback, sequential-entry, and
  genuine multi-structure line-cap regressions. CodeGraph limits calculator impact to the indicator
  registry/compute path. A read-only Prettier check still flags the four touched legacy TypeScript
  files, which were already not repository-wide Prettier-clean; no unrelated broad rewrite was made.

---

# Make symbol artwork circular

Goal: render the command-bar symbol artwork as a true circle, matching the already-circular symbol
search and watchlist badges, without changing badge dimensions, logo identity handling, exchange
marks, or fallback behavior.

## Checklist

- [x] 1. Inspect every shared symbol-logo surface and confirm only the command-bar `.symbol-badge`
  still uses a rounded-square radius while result and watchlist containers are already circular.
- [x] 2. Change the shared command-bar badge radius to a circle with the smallest possible CSS edit.
- [x] 3. Add a focused Playwright assertion that the selected stock badge computes to a circular
  shape while its trusted logo remains loaded.
- [x] 4. Run formatting, TypeScript, targeted lint, focused Playwright, and production build checks.
- [x] 5. Verify desktop and mobile rendering in the DevTools-backed browser, inspect runtime errors,
  and remove temporary screenshots/test artifacts.
- [x] 6. Review the task-only diff, update this review, commit, push, and confirm a clean worktree.

## Notes / boundaries

- This is a presentation-only CSS adjustment. Symbol identity, data providers, React structure, and
  application architecture do not change, so `ARCHITECTURE.md` needs no update.

## Review

- Changed only the command-bar `.symbol-badge` radius from `6px` to `50%`; its existing square
  dimensions, inherited image radius, and overflow clipping now produce a true circle without
  changing search results, watchlists, exchange marks, or logo identity behavior.
- Added deterministic Playwright coverage for both the active badge container and a loaded stock
  image. TypeScript, targeted ESLint, two focused Playwright cases, and the production build pass.
- Live AAPL checks at 1440×900 and 390×844 confirmed a 22×22 badge with `50%` container/image radii,
  a loaded 56px-natural-width logo, and no page errors. Temporary screenshots and Playwright output
  were removed. The repository-wide style of the touched legacy files is not currently
  Prettier-clean, so the formatting check was kept read-only to avoid unrelated reformatting; all
  added lines follow the local style.
- An independent task-only diff review found no actionable issues and confirmed the selector affects
  only the command-bar symbol surface.
- The implementation was committed and pushed to `codex/backtester-python` as `5f0119e`.

---

# Restore stock logos and remove provider branding from the chart GUI

Goal: ensure the active stock never renders a crypto or stale reused-ticker company image—including
after a saved layout is restored—and uses a trusted issuer logo or safe stock fallback instead.
Remove the words "Yahoo Finance" from all chart UI labels and browser-visible stock-data errors
without changing the underlying market-data providers.

## Checklist

- [x] 1. Trace the stock search, logo enrichment, restored-symbol, and venue-label flows and
  confirm restored stocks used the crypto fallback/icon path while ticker-only logo providers can
  return stale artwork after a ticker is reassigned.
- [x] 2. Move identity enrichment to the active-symbol lifecycle, insert a safe stock fallback,
  restore the exact current listing through symbol search, cancel stale requests, and accept a
  search/profile logo only when its issuer identity matches.
- [x] 3. Replace provider-branded venue, index-description, fallback-exchange, and client-visible
  stock API error text with neutral stock/index market wording while leaving provider routing and
  internal technical documentation unchanged.
- [x] 4. Add focused regression coverage for the reused `P` ticker, restored international stocks,
  logo-identity validation, and open/closed GUI assertions proving provider branding is absent.
- [x] 5. Update `ARCHITECTURE.md` with the active-stock identity enrichment boundary and neutral
  presentation-label policy.
- [x] 6. Run formatting, TypeScript, ESLint, focused unit tests, and focused Playwright coverage.
- [x] 7. Verify the running chart at desktop and mobile widths in a real browser, inspect the
  restored stock logo and neutral labels visually, and confirm DevTools has no runtime errors.
- [x] 8. Review the task-only diff, remove temporary browser/test artifacts, commit, push, and
  confirm the worktree is clean.

## Notes / boundaries

- The remote chart/search/candle provider remains unchanged; this task changes identity
  enrichment timing and presentation copy only.
- Trusted search/Finnhub logo URLs remain preferred. Reused-ticker mismatches are deliberately
  rejected; the generated company-initial stock badge is the safe fallback when no trusted logo
  is available.
- Crypto, futures, expression, saved-layout, authentication, and candle-routing behavior stay
  outside this change.

## Review

- Added an active-stock identity lifecycle that restores the current issuer before using artwork,
  rejects conflicting reused-ticker logos, aborts stale requests, supports class-share and
  international symbols, and leaves a company-initial stock fallback when no image is trustworthy.
- TradingView and Finnhub artwork is now checked against the current company identity. Regression
  coverage includes the stale `P`/Pure Storage case plus `T`, `MMM`, `HPQ`, `XOM`, `PG`, `F`, `U`,
  `BRK.B`, and `APC.DE` identity formats.
- Removed provider-branded words from stock/index labels and browser-visible errors while keeping
  internal provider routing unchanged. An independent final diff review found no remaining
  actionable issues.
- Verification passed: TypeScript, targeted ESLint, stock-provider tests, production build, all 11
  stock-symbol Playwright tests, and a final focused reused-ticker Playwright run. Live desktop and
  390×844 DevTools-backed browser checks confirmed `P` uses `EV` with no image, AAPL/XOM load their
  trusted logos, provider wording is absent, task-relevant requests succeed, and no page errors are
  reported. Expected unrelated local warnings remain for multiple lockfiles, deprecated Turbopack
  configuration, the unavailable test Supabase proxy, and the optional indicators service.
- The implementation was committed and pushed to `codex/backtester-python` as `08b48a4`; temporary
  Playwright and live-browser screenshots were removed before handoff.

---

# Remove the hover price-line plus button

Goal: remove the crosshair-adjacent plus button and its price-action menu so hovering or
focusing the chart never adds a control beside the price line. Keep the existing crosshair,
price labels, price-scale settings, and drawing tools unchanged.

## Checklist

- [x] 1. Remove the price-scale plus preference from the normalized pane appearance model and
  from the Price scale settings menu, while continuing to normalize older saved layouts safely.
- [x] 2. Remove the plus overlay state, hover/focus target calculation, menu positioning,
  horizontal-line action entry point, and rendered overlay from `ChartWorkspace.tsx`.
- [x] 3. Remove the unused plus-button/menu CSS and update the focused Playwright coverage to
  assert that chart hovering exposes no price-action plus control.
- [x] 4. Update `ARCHITECTURE.md` to record the simplified price-scale overlay boundary.
- [x] 5. Run formatting/static checks and the focused price-scale Playwright tests.
- [x] 6. Verify the running app in a browser at desktop and mobile widths, inspect the hover
  interaction visually, and confirm the DevTools console has no errors.
- [x] 7. Review the task-only diff, remove temporary browser/test artifacts, commit, push, and
  confirm the worktree is clean.

## Notes / boundaries

- Existing saved layouts may still contain the historical `showPlusButton` key. The normalized
  `PriceScaleAppearance` object intentionally ignores unknown legacy keys, so no migration is
  required and all supported appearance fields continue to restore normally.
- The horizontal-line drawing tool remains available from the drawing toolbar; only the hover
  shortcut and its menu are removed.
- This is an interaction subtraction, so no new visual tokens or replacement control is added.

## Review

- Removed the crosshair price-action plus feature end to end: pane appearance preference,
  normalization, React state/effects, mouse/focus targeting, menu positioning and rendering,
  horizontal-line shortcut, canvas diagnostics, settings row, and dedicated CSS.
- Retained the normal horizontal-line drawing tool and all remaining price-scale behavior.
  Historical saved layouts remain compatible because unknown appearance keys are ignored.
- Updated Chromium coverage to assert that hover, canvas focus, and the settings menu expose no
  price-action plus control. The two focused price-scale tests passed.
- TypeScript and `ChartWorkspace.tsx` ESLint checks passed. Whole-spec ESLint remains blocked by
  the pre-existing unused `priceScaleLabelCountBeforeIndicators` variable at line 871, outside
  this task's diff.
- In-app-browser QA passed at 1440×900 and 390×844. The chart and crosshair rendered normally,
  no plus control appeared, the setting was absent, and DevTools contained no warnings/errors.

---

# Introduce the first scoped Zustand workspace state slice

Goal: make the first low-risk step toward decomposing `ChartWorkspace` by moving four
low-frequency, cross-workspace UI values into a feature-local Zustand store without changing
chart rendering, persistence, authentication gates, or user-visible behavior.

## Checklist

- [x] 1. Add Zustand as a direct `app/procharts` dependency and keep the existing lockfile
  dependency graph deduplicated with `nextra-theme-docs`.
- [x] 2. Add a per-mounted vanilla Zustand store and React provider for `activePaneIndex`,
  `chartStyle`, `cursorTool`, and `widgetbarPage`, including value and functional setter support.
- [x] 3. Migrate only those four `ChartWorkspace` state declarations to selector-based store
  reads/actions; leave candles, replay buffers, canvas/pointer refs, network state, persistence,
  dialogs, and server data in their current owners.
- [x] 4. Add focused unit coverage for defaults, direct updates, functional updates, and store
  instance isolation; add focused Playwright coverage for the migrated controls.
- [x] 5. Update `ARCHITECTURE.md` with the scoped client-state boundary and explicit exclusions.
- [x] 6. Run TypeScript, ESLint, focused unit tests, and focused Playwright tests.
- [x] 7. Verify the chart in a real browser at desktop and mobile widths, exercise all four
  migrated controls, and inspect DevTools for runtime errors or hydration warnings.
- [x] 8. Review the task-only diff, remove temporary browser/test artifacts, commit, push, and
  confirm the worktree is clean.

## Notes / boundaries

- The store is created once per mounted `ChartWorkspace`, not as a module singleton. This
  preserves the previous reset-on-unmount behavior and avoids sharing mutable state across
  Next.js requests or chart instances.
- Store actions retain React-setter-compatible functional updates because pane clamping and
  widget-bar toggles currently depend on them.
- This first slice deliberately creates an extraction seam; it does not claim a rendering
  optimization while `ChartWorkspace` remains the sole consumer of all four fields.

## Review

- Added `zustand@5.0.15` as a direct app dependency, deduplicated with the existing
  `nextra-theme-docs` dependency, and kept the lockfile change limited to the root declaration.
- Added a vanilla store factory plus React provider scoped to each mounted chart workspace.
  Selector reads and updater-compatible actions now own active pane, chart style, cursor tool,
  and widget-bar page; every existing consumer, saved-layout path, and auth gate remains intact.
- Added a plain Node store regression test and an authenticated Chromium workflow covering
  two-pane activation, chart-style selection, cursor selection, widget-page switching, and the
  functional widget collapse update. The complete app unit suite, TypeScript check, focused
  production ESLint, focused Playwright test, and optimized Next.js build passed.
- In-app browser QA passed at 1440×900 and 390×844. Chart style and cursor state remained
  synchronized through the responsive transition, the layout rendered correctly, and DevTools
  reported no warnings or errors. The temporary viewport, browser tab, server, and Playwright
  result file were cleaned up afterward.
- Whole-file ESLint for `signed-out-auth.spec.ts` remains blocked by the pre-existing unused
  `priceScaleLabelCountBeforeIndicators` variable outside this diff. Existing Next.js warnings
  about multiple lockfiles and `experimental.turbo` also remain unchanged.
