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
