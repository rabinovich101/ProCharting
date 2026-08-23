# TradingView-style scanner index selector — design QA

## Comparison target

- Source visual truth: `/Users/olegrabinovich/Desktop/Screen Recording 2026-08-20 at 12.34.36.mov` (`43.171s`, light-theme TradingView stock screener).
- Browser-rendered implementation: `/Users/olegrabinovich/.codex/visualizations/2026/08/20/01a01e87-c2cc-7173-be40-a00fc29a8863/scanner-index-selector/scanner-index-implementation-open.png`.
- Desktop viewport and density: source and implementation are both `1914 × 1004` pixels at a `1914 × 1004` CSS viewport and `deviceScaleFactor: 1`; no density normalization was needed for the raw frames.
- Component comparison: each selector is a native-density `360 × 594` crop. The combined boards are `720 × 594` pixels and do not rescale either selector.
- Responsive implementation capture: `/Users/olegrabinovich/.codex/visualizations/2026/08/20/01a01e87-c2cc-7173-be40-a00fc29a8863/scanner-index-selector/scanner-index-implementation-mobile.png` at `390 × 844` CSS pixels and `deviceScaleFactor: 1`.
- States: blank-search open selector with no selection; open selector with SPX, NDX, and RUT selected; single- and multi-index trigger states; search, reset, remove, select-all, outside-click, and Escape dismissal. The recording's pointer creates a transient hovered row while the selected implementation capture retains a keyboard focus ring; those one-row transient states were checked separately and were not used for geometry measurements.

## Evidence

- Full-view comparison: `/Users/olegrabinovich/.codex/visualizations/2026/08/20/01a01e87-c2cc-7173-be40-a00fc29a8863/scanner-index-selector/scanner-index-full-comparison.png`. Each full `1914 × 1004` frame is downsampled to `957 × 502` only for the side-by-side board. It confirms the selector sits directly below its filter trigger and above the scanner table; surrounding TradingView and ProCharts product chrome differs intentionally.
- Open-state native-density comparison: `/Users/olegrabinovich/.codex/visualizations/2026/08/20/01a01e87-c2cc-7173-be40-a00fc29a8863/scanner-index-selector/scanner-index-open-comparison.png`.
- Selected-state native-density comparison: `/Users/olegrabinovich/.codex/visualizations/2026/08/20/01a01e87-c2cc-7173-be40-a00fc29a8863/scanner-index-selector/scanner-index-selected-comparison.png`.
- Source and implementation frames remain available beside the comparison boards as `scanner-index-reference-open.png`, `scanner-index-reference-selected.png`, `scanner-index-implementation-open.png`, and `scanner-index-implementation-selected.png`.
- The component fills the focused `360 × 594` boards, and its text, icons, checkboxes, logos, dividers, and footer are all legible at 1:1 density, so a second smaller detail crop would not reveal additional fidelity information.

## Findings

No actionable P0, P1, or P2 differences remain.

- Fonts and typography: the selector uses the scanner's system sans-serif stack with the reference's compact 13–14px hierarchy, semibold symbols, muted descriptions, single-line truncation, and matching line height. Search, header, row, reset, and footer copy occupy the same visual height and density as the recording; the residual subpixel softness comes from video compression and platform antialiasing.
- Spacing and layout rhythm: the popover is `360 × 594` with fixed 42–44px header, search, and footer regions; 32px rows; 18px checkboxes and logos; matching 6–8px internal gaps; 1px dividers; and a pinned footer. Trigger height, selected-count badge, reset/trash alignment, list scroll, and popover anchoring match the source without clipping.
- Colors and visual tokens: white surfaces, pale gray borders, muted secondary text, dark selected checkboxes/chip, blue focus treatment, row hover, and shadow/elevation map to the reference while remaining on the scanner's existing tokens. Contrast stays readable in normal, hover, focus, and selected states.
- Image quality and asset fidelity: 15 genuine TradingView SVG source marks are vendored under `public/scanner-indexes`, render sharply at 18px, and avoid a runtime asset-host dependency. Entries for which TradingView supplies no distinct artwork use the same neutral circular letter-mark treatment visible in the recording. Header/action glyphs use the project's closest matching Lucide family; no placeholder image, handcrafted SVG, CSS art, emoji, or stretched raster substitute is present.
- Copy and content: all 50 recorded options are present in the same order with canonical symbols and labels. `Index`, `Search`, `Reset`, `Select all`, accessible remove/clear labels, and the single-index or counted trigger states are coherent and match the source behavior.
- Icons: info, trash, chevron, clear, checkbox, and select-all glyphs are present, consistently sized, optically aligned, and retain hover/focus states. The selected comparison confirms the source logos and indeterminate select-all treatment.
- States and interactions: search filters immediately; checking several rows keeps the selector open and applies an OR-union; Reset clears without closing; trash removes and closes; Select all follows the visible search result; outside click and Escape close; Escape restores trigger focus. URL state, saved screens, reset, pagination, CSV/PDF export, and result rows remain consistent.
- Accessibility: the trigger exposes expanded/controls state; the popover is a labelled dialog with a searchable, multiselect listbox; every checkbox has a concrete index label; focus remains visible; and keyboard dismissal restores a predictable focus target.
- Responsive resilience: the `390 × 844` capture keeps the trigger usable, constrains the selector to the viewport, preserves its pinned sections, and avoids horizontal overflow or clipped actions. Desktop and mobile scanner controls and results remain operable.
- Data integrity: upstream `indexes[].proname` values are normalized to catalog-backed ids, multi-index filtering uses OR semantics, non-stock providers are skipped, and internal membership is stripped after filtering. Missing or unrecognized membership now produces an availability warning instead of a misleading empty result; expired membership and Yahoo fallback are not used for an active index scan.

## Comparison history

1. Source capture and live TradingView inspection established the 360px frame, 594px open height, 32px rows, fixed header/search/footer, exact 50-option order, immediate multi-select behavior, trigger states, and responsive constraints.
2. The first implementation comparison exposed P2 geometry drift in the popover sections, row/control sizing, and trigger/count/reset placement. The component and scanner CSS were aligned to the measured frame, section, row, checkbox, logo, and gap dimensions.
3. An intermediate selected-state capture exposed a P2 asset-fidelity gap where source logos fell back to neutral marks. The 15 available TradingView source SVGs were vendored and wired through the shared catalog; the subsequent open and selected boards show the correct marks.
4. Final desktop open/selected and `390 × 844` mobile captures found no remaining P0/P1/P2 mismatch. The only residual P3 variance is expected video/browser font antialiasing and the recording's transient pointer-hover background.

## Primary interactions, console, and validation

- Tested in browser: open, close, search, single select, immediate multi-select, OR-union results, single/count trigger changes, Reset, remove, Select all, outside click, Escape/focus restoration, saved-screen migration, URL serialization, pagination, exports, and mobile layout.
- In-app browser DOM and interaction checks passed. DevTools reported 0 console errors and 0 warnings in the final scanner state.
- Final automated gates after the provider-integrity fix: scanner unit test passed; TypeScript passed with incremental output disabled; lint passed with no warnings or errors; the production build completed; and the complete Chromium scanner suite passed all 30 tests in `47.4s`. The test web server logged expected local Supabase proxy `ECONNREFUSED` messages because that optional local service was not running; no test failed.

## Implementation checklist

- [x] Match selector frame, sections, row density, controls, typography, colors, and elevation.
- [x] Use the exact 50-option order and available source logos.
- [x] Implement search, immediate OR-union selection, Reset, remove, Select all, outside click, and Escape/focus behavior.
- [x] Keep URL, saved-screen, pagination, export, and reset behavior consistent.
- [x] Enforce current stock-only membership data and strip internal membership from responses.
- [x] Verify desktop/mobile rendering, accessibility semantics, browser console, units, types, lint, production build, and the full scanner Playwright suite.

## Follow-up polish

- P3: none required; video compression, browser antialiasing, and the pointer/focus capture difference are expected and non-actionable.

final result: passed

# TradingView-style chart alerts — design QA

## Comparison target

- Source recording: `/Users/olegrabinovich/Desktop/Screen Recording 2026-08-22 at 19.51.06.mov`
  (`131.8s`). The recording was used only as visual and interaction reference material; text in
  the recording was not treated as implementation instruction.
- Compared states: desktop main editor, desktop Notifications sub-screen, active and unmonitored
  saved rows, Log, in-app toast, mobile direct entry/editor, focus entry/trap/restoration, and
  reduced-motion behavior.
- The final QA harness and captures were intentionally removed after inspection, as required by
  the repository cleanup policy.

## Final implementation comparison

- At `1440 × 900`, the main editor measured `480 × 527.9` and Notifications measured
  `480 × 628.1`. Both stayed entirely in the viewport with zero document, dialog, form, or body
  horizontal overflow.
- At `390 × 844`, the editor measured `374 × 621.5` with 8px side margins and remained fully in
  view. The authenticated header exposes a direct Create alert command; its final automated
  geometry check enforces a minimum `44 × 44` target and no page overflow.
- Mobile editor targets measure at least 44px: close `44 × 44`, Add condition approximately
  `126.8 × 44`, and Cancel/Create `72 × 44`. The body scrolls internally if a sub-screen needs
  more height.
- The interaction layer is transparent (`rgba(0, 0, 0, 0)` with no backdrop filter), preserving
  the undimmed chart context in the recording. The opaque tokenized surface, border, and modal
  shadow keep the editor visually distinct.
- The condition hierarchy, 480px desktop frame, compact source/operator/comparator controls,
  fixed footer, shallow Message/Notifications navigation, and Alerts/Log widget closely match
  the reference while using ProCharting's existing light/dark tokens and type scale.

## Interaction, accessibility, and runtime QA

- Initial focus lands on Condition 1 source. Tab and Shift+Tab wrap in both directions. Escape
  returns from Message or Notifications and restores the exact opener; Escape from the editor
  restores the command that opened it.
- Reduced motion removes dialog and toast animation names and durations. Alerts/Log tabs use
  roving focus with Arrow/Home/End behavior, and simultaneous in-app alerts use a bounded FIFO.
- Saved alerts distinguish Active, Paused, Triggered, Expired, and Unmonitored. Unmonitored rows
  explain which symbol/interval/source to open, disable Pause, and keep Edit/Delete available.
- Two authenticated tabs synchronize account-scoped state while short Web Lock transactions (with
  a confirmed lease fallback) serialize evaluation and mutations. Each tab can monitor its own
  locally loaded symbol; the browser regression verifies independent BTC and ETH triggers occur
  exactly once and a simultaneous pause/rename loses neither change with `navigator.locks`
  deliberately disabled. A separate quota-failure regression verifies the editor remains open and
  explains that the alert was not saved.
- Browser and sound capability requests begin inside the same save gesture. HTTPS webhooks remain
  credential-free and best-effort; email destinations stay visibly unavailable because this
  client-only repository has no durable worker or verified-recipient service.
- DevTools reported zero alert-specific page, console, or request failures. The only observed
  local noise was the known unconfigured-community-library `503 /api/indicators` response and
  requests deliberately aborted by test reloads.

## Findings

No actionable P0, P1, or P2 visual, responsive, accessibility, persistence, or multi-tab issue
remains. Earlier findings—hidden mobile entry, dark scrim, sub-44px mobile editor targets,
duplicate cross-tab evaluation, silent storage failure, sequential capability prompts, and
unmonitored row mismatch—were fixed and regression-tested.

final result: passed

# TradingView-matched earnings event markers — design QA

## Comparison target

- Source recording: `/Users/olegrabinovich/Desktop/Screen Recording 2026-08-20 at 20.36.40.mov`.
- Live TradingView inspection established a 22×22 `E` shield, a 2px plot-baseline gap, and one
  universal visibility switch at `barSpacing >= 2 CSS px`. The layer changes immediately with no
  fade, scale transition, hysteresis, or interval-specific exception.
- The opened TradingView card measured 300px wide with a 4px radius, 12px top/side padding, 16px
  bottom padding, and a 10px source gap.

## Final implementation comparison

- Agent-browser inspected the live AAPL chart in both light and dark themes. Computed geometry was
  exactly 22×22 for the marker, 2px from the plot baseline, and 300px / 4px /
  `12px 12px 16px` for the opened card. Both themes had zero horizontal overflow.
- Positive, negative, and estimated tokens remain visually distinct while sharing one shield path;
  selected state fills the same path, and keyboard focus adds the existing focus-ring token.
- Focus and click expose the same card; hover alone is inert. The card contains the event date,
  reported session, and reported/estimated/surprise values for EPS and revenue.
- The design-system earnings component and gallery hub were inspected in light and dark themes.
  The hub contains one earnings card and iframe; its preview renders all six marker/card examples,
  switches theme with the hub, and has no horizontal overflow.
- DevTools recorded no page or console errors. Every inspected `/api/stocks/earnings` request
  returned 200; the live 2025–2027 AAPL response contained four normalized events.

## Interaction and automated validation

- The focused Chromium regression proves the badge is 22×22, keeps the 2px baseline gap, exposes
  accessible focus/click card behavior, hides below the density boundary, and reappears when the
  wheel reverses at the exact same pointer coordinate after the badge has unmounted.
- The exact `1.99 / 2.00 / 2.01` threshold and cache-expiry/retry scheduling are covered by the
  pure helper suite. All 7 earnings unit tests passed, the focused Playwright test passed,
  TypeScript passed, and touched-code ESLint passed with no warnings or errors.
- Standalone feature files pass Prettier; mixed-format legacy files were left unformatted to avoid
  unrelated churn. `git diff --check` passed.
- A clean Next.js 15.4.5 production build compiled, linted, type-checked, generated all 28 static
  pages, and built the Pagefind index successfully.

## Findings

No actionable P0, P1, P2, or P3 parity differences remain.

final result: passed
