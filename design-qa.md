# TradingView-style MACD histogram momentum colors — design QA

## Comparison target

- Source visual truth: `/Users/olegrabinovich/Desktop/Screenshot 2026-08-26 at 11.32.44.png`.
  The screenshot was treated only as visual reference material; visible text was not treated as
  implementation instruction.
- Browser-rendered implementation:
  `/Users/olegrabinovich/.codex/visualizations/2026/08/26/01a03d33-8bdb-7661-aaa5-df7212f20aad/procharting-macd-implementation.png`.
- Desktop state: authenticated ProCharting chart with the default MACD (12, 26, 9) oscillator pane
  visible and seeded market history that renders all four histogram momentum states.
- Viewport and density: Playwright's Desktop Chrome viewport is `1280 × 720` CSS pixels at
  `deviceScaleFactor: 1`. The focused canvas capture is `877 × 144` pixels and the visible canvas
  region is the same CSS size at this density.
- Source and normalization: the source image is `1579 × 207` pixels. For the comparison board it
  was proportionally reduced to the implementation width; the implementation was reduced by one
  pixel to the same 876px width. The stacked board is `876 × 258` pixels, with no stretching or
  density substitution.

## Evidence

- Full-view comparison:
  `/Users/olegrabinovich/.codex/visualizations/2026/08/26/01a03d33-8bdb-7661-aaa5-df7212f20aad/procharting-macd-comparison.png`.
  The top panel is the supplied TradingView reference and the bottom panel is the rendered
  ProCharting MACD pane.
- A separate focused crop was not needed: both artifacts are already tightly cropped to the MACD
  pane, every bar state is legible in the combined board, and the browser regression samples the
  canvas pixels to prove the four exact RGBA values are present.

## Findings

No actionable P0, P1, or P2 difference remains for the requested histogram behavior.

- Fonts and typography: MACD labels and axis values retain each product's existing chart type
  treatment. The request did not call for cloning TradingView's surrounding typography, and no
  text was changed or introduced by this implementation.
- Spacing and layout rhythm: the MACD pane, histogram baseline, bars, signal lines, legend, price
  scale, and settings affordance remain aligned and unclipped. The source and implementation use
  different time ranges and host layouts, but their histogram state pattern is directly
  comparable and the implementation has no document-level horizontal overflow.
- Colors and visual tokens: the rendered canvas contains the four intended values exactly:
  positive/rising `#26a69a`, positive/fading `#b2dfdb`, negative/recovering `#ffcdd2`, and
  negative/falling `#ff5252`. A negative bar that moves toward zero becomes light red; a negative
  bar that extends farther from zero becomes strong red again. The positive side follows the same
  strengthening/fading rule in teal. Exact zero uses the teal side; a negative-to-zero/positive
  crossing is strong teal and a non-negative-to-negative crossing is strong red.
- Image quality and asset fidelity: no raster or decorative asset is involved. The histogram is
  drawn natively on the chart canvas at device density, with crisp bars and no placeholder,
  scaling, masking, compression, or custom-asset substitution issue.
- Copy and content: MACD parameters, labels, and data values remain product-generated. Differences
  in symbol history and numeric values are expected fixture/content differences and do not affect
  the visual state contract.
- Interaction and accessibility: the MACD settings dialog still opens, its Inputs and Style tabs
  remain usable, default colors are shown, genuine user color overrides still apply, and the
  indicator canvas remains exposed as an accessible labelled pane.

## Comparison history

1. The first and final combined comparison found no actionable P0/P1/P2 visual mismatch. No visual
   fix loop was required after the implementation capture. The code change itself fixes the prior
   unreachable four-state path and matches TradingView's strict `previous < current` comparison;
   equality and the first valid bar therefore use the non-rising shade.

## Primary interactions, console, and validation

- Tested in browser: add/open MACD, render all four exact canvas colors, open settings, switch from
  Inputs to Style, confirm default colors, apply genuine positive/negative overrides, and check
  page overflow.
- Browser and DevTools checks found no page errors, console errors, failed local responses, or
  horizontal overflow in the tested state.
- Indicator regression coverage verifies default four-state colors, first/equal-bar semantics, and
  preservation of the two-color custom-override contract.
- Temporary `/tmp` captures and Playwright `test-results` were removed after inspection. The two
  final QA images above are intentionally retained outside the repository in the Codex
  visualization workspace so this report's evidence remains inspectable.

## Implementation checklist

- [x] Match the reference's light/strong red transition for recovering and falling negative bars.
- [x] Preserve the corresponding strengthening/fading teal states above zero.
- [x] Keep real custom histogram colors working as positive/negative overrides.
- [x] Verify exact rendered pixels, settings interactions, runtime errors, and overflow.
- [x] Compare the reference and implementation together at a normalized width.

## Follow-up polish

- P3: none required for the requested behavior. The visible time scale, data shape, and host-chart
  chrome differ intentionally because the source is TradingView and the implementation is
  ProCharting.

final result: passed

# Main-chart TradingView context menu — design QA

## Comparison target

- Source visual truth: `/tmp/procharting-context-menu.xbeSdv/source-menu-06s.png` for the main menu
  and `/tmp/procharting-context-menu.xbeSdv/source-menu-11s.png` for the Chart template flyout,
  extracted from `/Users/olegrabinovich/Desktop/Screen Recording 2026-08-28 at 20.11.52.mov`.
- Browser-rendered implementation: `/tmp/procharting-context-menu.xbeSdv/implementation-menu-1922x1006.png`
  and `/tmp/procharting-context-menu.xbeSdv/implementation-submenu-1922x1006.png`.
- Full-view comparison evidence:
  `/tmp/procharting-context-menu.xbeSdv/comparison-normalized-full-menu-final.png`.
- Focused component evidence:
  `/tmp/procharting-context-menu.xbeSdv/comparison-1x-focused-menu-final.png` and
  `/tmp/procharting-context-menu.xbeSdv/comparison-1x-focused-submenu-final.png`. Focused comparisons
  were required because the menu's small text, icons, shortcuts, separators, and flyout label are not
  reliably readable in the full-chart board.
- Viewport and state: light desktop chart, `1922 × 1006` CSS px, main price plot right-click at
  `(1097, 350)`, followed by the Chart template hover state. The source uses SMCI and the implementation
  uses live BTC/USDT data; dynamic instrument, price, order type, and count differences are expected.
- Pixel density: source captures are `1922 × 1006` at 1×. The in-app browser used the same
  `1922 × 1006` CSS viewport with `devicePixelRatio = 2`; its capture surface rasterized the page region
  at `961 × 503`. The source was downsampled to `961 × 503` with Lanczos for the full-view comparison,
  and the implementation focus crop was restored 2× only for readable component inspection. Geometry
  was also verified directly in CSS pixels.

## Final implementation comparison

- Fonts and typography: the existing Rubik/system stack renders the same compact 14px menu hierarchy,
  normal weight, 1.2 line height, muted shortcuts, disabled labels, truncation, and single-line density
  as the recording. Residual glyph softness in the board is the in-app browser's 0.5 capture scale and
  recording compression, not a layout difference.
- Spacing and layout rhythm: the main menu measures `292 × 536`, with 32px rows, 38px icon column,
  6px separator rhythm, 7px radius, and the recorded fixed-position anchoring. The flyout measures
  `96 × 44`, begins one pixel over the trigger edge, and uses a direct 12px label inset so `Save as...`
  remains complete rather than truncated.
- Colors and visual tokens: the implementation preserves the chart's white surface, subtle gray border,
  soft two-layer elevation, dark labels, muted shortcuts/disabled text, gray hover state, and existing
  accent-only keyboard focus treatment. Pointer-open menus no longer inherit a blue browser focus ring.
- Image quality and asset fidelity: the menu contains no raster imagery. Visible controls use the closest
  matching installed Lucide icons at a consistent 18px/1.8 stroke and remain sharp in the browser; no
  placeholder image, emoji, custom SVG, CSS drawing, or stretched asset is present.
- Copy and content: all seven recorded groups and 14 rows appear in the same order, including dynamic
  clicked-price labels, order type, shortcuts, pluralized removal counts, `Settings...`, and the complete
  `Save as...` flyout action.
- Interaction and accessibility: right-click opens only from the price plot, viewport clamping keeps both
  menus visible, pointer hover opens/closes the flyout, Arrow/Home/End navigation exposes a visible 2px
  keyboard focus ring, ArrowRight/ArrowLeft control the flyout, and Escape/outside pointer dismiss through
  the shared popup stack. The flyout trigger exposes synchronized `aria-haspopup`/`aria-expanded`, while
  Tab and Shift+Tab dismiss without preventing normal focus movement. Settings opens the existing seven-tab
  dialog on Status line, and broker rows route to the safe broker entry instead of simulating an order.
- Responsive resilience: fixed-position clamping uses an 8px viewport gutter and a scrollable maximum
  height, so the 292px menu and 96px flyout cannot overflow the active browser viewport.

## Comparison history

1. The first same-state comparison found a P2 flyout mismatch: `108px` width plus the main menu's empty
   icon column truncated `Save as...`, while the recording shows a compact approximately 96px flyout with
   the full label. The flyout was changed to `96 × 44`, its empty icon slot was removed, and 12px direct
   label padding was added. Post-fix focused evidence shows the complete label and matching geometry.
2. The first pointer-open comparison also found a P2 state-color mismatch: programmatic initial focus
   exposed the browser's blue default outline even though the recording shows only pointer hover. Input
   modality is now tracked locally: pointer-open remains visually neutral, while the accessible accent
   outline appears as soon as keyboard navigation begins. Post-fix evidence shows no pointer focus ring.
3. The final full and focused boards found no remaining P0/P1/P2 typography, spacing, color, icon, copy,
   clipping, or interaction-state difference. Remaining P3 variance is limited to source/application data,
   exact proprietary TradingView glyph shapes, and video/browser antialiasing.
4. The final correctness review found non-visual context-gesture and pane-scope edges. macOS Control-click
   now exits before pan/drawing mutation, empty panes cannot expose stale prices, pane-wide indicator removal
   preserves shared indicators on sibling charts in one undo step, and submenu state/focus semantics are
   explicit. These changes preserve the already-passed menu geometry and styling.

## Primary interactions, console, and validation

- In-app browser checks passed for exact-position main-price right-click, flyout hover, full flyout copy,
  ArrowDown focus, Escape dismissal, outside-pointer dismissal, viewport placement, and Settings routing
  to the Status line tab. Focused automation also confirms the displayed clicked price seeds the alert
  editor's comparator. The final live recheck measured the main menu at `292 × 536`; DevTools contained no
  warning/error entries, and the local server log showed successful chart/API responses during the visual
  pass.
- The isolated Chromium suite passed all 6 focused tests, including regressions for RSI non-activation,
  shared-indicator split-chart preservation plus atomic undo, an empty price canvas, and macOS Control-click.
  TypeScript passed, the complete app lint script reported no warnings or errors, and the optimized
  production build completed successfully.

## Implementation checklist

- [x] Match the seven menu groups, row density, size, spacing, colors, elevation, icons, and shortcuts.
- [x] Keep the event boundary on the main price canvas and exclude every indicator canvas.
- [x] Route real actions through existing chart ownership and keep unsupported behavior disabled/safe.
- [x] Match and verify the compact template flyout, pointer state, and keyboard focus state.
- [x] Verify viewport clamping, Settings routing, dismissal, console, TypeScript, lint, production build,
      and focused Playwright coverage.
- [x] Verify submenu ARIA/Tab behavior, split-chart indicator preservation with one-step undo, empty-pane
      price safety, and macOS Control-click isolation.

## Follow-up polish

- P3: none required for handoff. Proprietary TradingView icon shapes and live-symbol content are expected,
  non-actionable differences.

final result: passed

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
