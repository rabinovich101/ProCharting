# Watchlist columns must be resizable (TradingView parity) — 2026-08-23

Reported with a screen recording of tradingview.com/chart: *"as you can see in the video I
can resize this fields in TradingView — make it same on my project."* The fields being
resized are the **Watchlist widget's table columns** (Symbol / Last / Chg / Chg%), dragged
by the dividers in the column-header row.

## Reference behaviour (measured frame-by-frame from the recording)

Capture: 1918×1042 @75fps, watchlist widget cropped at x=1538. Column boundaries were read
off the header-label right edges; the guide line was read off raw pixel values.

| Observation | Measurement |
|---|---|
| Idle header | no separators at all (uniform `rgb(253,253,253)` between labels) |
| Pointer over the header | 1px separators appear at **every** column boundary (`rgb(238,238,238)` on a 253 ground) |
| Pointer inside a divider's grab zone | that separator turns **2px `#2962FF`** for the header row, and a **2px 12%-alpha** tint of the same blue runs down the *whole watchlist body* (crop y=40→573, i.e. header top → widget bottom) |
| Cursor | macOS `col-resize` double arrow |
| Hover ≠ drag | the blue guide is present at t=5.2s with no widths changing → it is a **hover** affordance, not drag-only |

**Redistribution model** (this is the part worth getting right — four drags isolated it):

| t | Last right edge | Chg right edge | Chg% right edge | reading |
|---|---|---|---|---|
| 0.0 | 170 | 246 | 311 | start |
| 4.7 | 167 | 243 | 311 | Last −3 |
| 8.5 | 167 | 235 | 311 | Chg −8 |
| 13.0 | 156 | 224 | 311 | Last −11 |
| 14.8 | 156 | 218 | 311 | Chg −6 |

- Dragging the `Last|Chg` divider moved **both** the Last and Chg right edges by the same Δ →
  Last's width changed, Chg's width did not, Chg%'s width absorbed the difference.
- Dragging the `Chg|Chg%` divider moved **only** Chg's right edge → Chg's width changed,
  Chg% absorbed.
- The table's right edge (Chg%'s right edge) never moved.

⇒ **A divider resizes the column to its left; the last visible column is the elastic one
that absorbs the delta.** Everything between them keeps its width and just shifts.

Since our Symbol track is `minmax(36px, 1fr)` (so panel-width drags feed the symbol column,
which is what we want), the identical result is produced by: `w[i] += Δ; w[last] -= Δ`, and
for the `Symbol|Last` divider simply `w[last] -= Δ`.

## Decisions

- **Not auth-gated.** Every other item in the ⋯ settings menu calls `requireWatchlistAuth()`
  because it mutates a TV *account* setting. A column width is local viewport layout — the
  same class as `.wb-resizer` (panel width), which is already ungated. Popping a signup wall
  on a divider drag would be wrong.
- **Persisted** in the existing `procharting:watchlist-display:v1` payload, so widths survive
  reload like the rest of the watchlist display settings.
- **Accent, not TV blue.** The app's drag-affordance grammar is already
  `.chart-pane-resize-handle:hover::before { background: var(--accent) }`. TV's guide is TV's
  accent; ours is `--accent`. No new hex in app CSS (design-flow grep gate).
- Min width 34px per numeric column, 36px for Symbol (matches the existing `minmax(36px,1fr)`).

## Checklist

- [x] 1 · Propose — `design/proposals/watchlist-column-resize.md`
- [x] 2 · Draw — `data-table-resizer` states in `design/gallery/components/data-table.html` + `.pc-th-resizer` recipe in `design/gallery/preview.css`, both themes
- [x] 3 · Review — gallery vs the recording's measurements
- [x] 4 · Promote — `data-table-resizer` into `design/DESIGN.md` (frontmatter + prose); delete the proposal
- [x] 5 · Implement
  - [x] `WatchlistColumnWidths` on `WatchlistDisplaySettings` (`features/chart/types/watchlist.ts`)
  - [x] defaults + `sanitizeWatchlistDisplaySettings` clamp (`ChartWorkspace.tsx`)
  - [x] `resizeWatchlistColumns` — pure, in `features/chart/lib/watchlist-columns.ts`; the pointer plumbing stays in `use-widgetbar-resize-controller.ts`
  - [x] header renders a `.wb-col-resizer` per boundary; grid template reads the stored widths (`watchlist-page.tsx`)
  - [x] `.wb-table-header:hover` separators, `.wb-col-resizer` grab zone, accent guide down the body (`globals.css`)
- [x] 6 · Verify — Playwright: hover/active/drag in both themes, persistence across reload, `npm run lint` + unit + the watchlist e2e specs
- [x] 7 · Sync — ARCHITECTURE.md, back-port any drift into DESIGN.md, clean screenshots, commit

## Review

### What changed

| File | Change |
|---|---|
| `design/gallery/components/data-table.html`, `design/gallery/preview.css` | New `data-table-resizer` element: rest / header-hover / grab-zone / dragging states plus a live drag demo. |
| `design/DESIGN.md` | `data-table-resizer` frontmatter entry + a "Column resizer" prose section (the proposal file was deleted on promotion). |
| `features/chart/types/watchlist.ts` | `WatchlistColumnWidths`, added to `WatchlistDisplaySettings`. |
| `features/chart/lib/watchlist-columns.ts` (new) | The single owner of column geometry: order, defaults, 34–200px clamp, `visibleWatchlistColumns`, `watchlistGridTemplate`, and the pure `resizeWatchlistColumns`. |
| `features/chart/lib/use-widgetbar-resize-controller.ts` | `beginWatchlistColumnResize` (pointer plumbing + the `watchlistResizingColumn` lamp) beside the two existing drags. |
| `features/chart/components/ChartWorkspace.tsx` | Defaults, `sanitizeWatchlistColumnWidths`, and the ungated `startWatchlistColumnResize`. Additive only. |
| `features/chart/components/watchlist-page.tsx` | Header cells carry a resizer; the header and the list are now wrapped in `.wb-watchlist-table`. |
| `app/globals.css` | `.wb-watchlist-table`, `.wb-col-resizer(-grip)` + states. No new hex — grep gate clean. |
| `ARCHITECTURE.md` | New "Watchlist column widths" subsection under the widget bar. |
| `tests/watchlist-columns.test.mts`, `tests/e2e/watchlist-columns.spec.ts` (new) | The model, the clamps, and the four real-mouse behaviours. |

### Notes worth keeping

- **The handle hangs off its own header cell**, not off a computed `right` offset. The
  first cut computed each divider's distance from the table edge as "8px padding + the
  widths to its right", which is exact — right up until the tracks outgrow a narrow panel
  (Volume on at the 302px default). Then the grid overflows, the arithmetic stops matching
  the rendered boundary, and every handle sits ~11px off. Anchoring to the cell is
  measurement-free *and* correct under overflow.
- **The guide is stopped by `overflow: hidden` on the new wrapper.** That is the only
  reason the wrapper exists; the settings/⌄ menus live in `.wb-widget-header`, outside it,
  so nothing that needs to escape the widget is clipped (verified).
- **Clamping re-derives the delta** from the clamped elastic width, so the grabbed column
  stops the moment the elastic one floors. Without that the pointer walks away from the
  divider it is holding.
- **Not auth-gated**, unlike every option in the ⋯ menu — see the Decisions above.

### Verification

- `tests/watchlist-columns.test.mts` — the redistribution model, the grid template for
  0/3/4 visible columns, both clamp directions, integer widths. Registered in
  `pnpm test` as `test:watchlist-columns`.
- `tests/e2e/watchlist-columns.spec.ts` — 4 specs, all green, driving the real mouse:
  the model + the right edge holding still, the elastic column having no handle,
  persistence across reload, and rest → header-hover → grab-zone visual states.
- Full e2e: **145 passed / 19 failed**. All 19 are pre-existing or belong to another
  session's in-flight earnings work (custom-indicators, docs, signed-out-auth,
  strategy-lab, undo-redo, the earnings-marker spec). Spot-checked the one whose name
  mentions widget controls — it fails on an ambiguous "Chart type" locator introduced by
  the undo/redo buttons, nothing to do with this change.
- Browser: hover and drag verified in both themes at 1440×900, with Volume on and off,
  and with Table view off (no handles, compact rows unaffected).
