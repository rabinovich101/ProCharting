# Mobile chart shell — phone layout for `/`

## Context

The chart page has no phone layout. On a ~393px viewport today the command bar
wraps to two rows, the shell is sized in `100vh` (so mobile Safari hides the
bottom of the chart behind its own UI), the page scrolls instead of behaving like
an app shell, the right widget bar still eats width, and the signed-in account
button is hidden entirely. The user-supplied TradingView-on-iPhone capture defines
the target: **one 38px command row · a 44px left drawing rail · no right widget
bar · the chart filling every remaining pixel.**

No new features. This is placement and sizing of chrome that already exists.
Scope, confirmed with the user: the chart page only.

### Measurements taken off the reference (image px → CSS px at 393pt)

| Element | Reference | Spec |
|---|---|---|
| Command bar | ~88 img → ~38 | 38px, one row, never wraps |
| Left rail | ~98 img → ~42 | 44px, 38px button pitch |
| Right widget bar | absent | hidden ≤ 767px |
| Chart | the remainder | `100dvh − 38px` × `100vw − 44px` |

## Checklist

- [x] Propose — `design/proposals/mobile-chart-shell.md`
- [x] Draw — `design/gallery/components/mobile-shell.html` (+ `.pc-mshell` recipe, index card)
- [x] Review the drawing vs the reference (Playwright, both themes)
- [x] Promote — `design/DESIGN.md` § Responsive Behavior + § Grid & Chrome anatomy,
      `frame.*` constants, `--chart-topbar-height` / `--chart-rail-width` in `tokens.css`
- [x] App: `viewport` export in `app/procharts/app/layout.tsx`
- [x] App: `.chart-terminal` → `100dvh` + frame tokens + `overscroll-behavior`
- [x] App: new `@media (max-width: 767px)` shell block (rail 44px, widget bar hidden,
      rail scrolls, legends/menus re-clamped)
- [x] App: rewrite the ≤560px header rules — grid → one nowrap flex row
- [x] App: ≤900px keeps the account button; auth pills compact and pinned
- [x] App: delete the dead `.chart-canvas` min-heights and the `overflow-y: auto`
- [x] Verify: `tests/e2e/mobile-chart-shell.spec.ts` — 9 assertions, all passing
- [x] Verify: Playwright + Selenium screenshots vs the reference, both themes
- [x] Verify: app ↔ gallery parity; no new hardcoded colors
- [x] Sync: `ARCHITECTURE.md`, delete the proposal, commit/push, clean screenshots

## Review

### What changed

CSS only, plus one Next `viewport` export. **No component file changed** — the
reference asks for placement, not features, and every control in the phone bar is
the same control the desktop bar renders.

| File | Change |
|---|---|
| `app/layout.tsx` | `viewport` export: `viewportFit: "cover"` (so `env(safe-area-inset-*)` resolves) and `userScalable: false` (the canvas owns pinch) |
| `app/globals.css` | `--chart-topbar-height` / `--chart-rail-width` frame tokens; `100dvh` shell + `overscroll-behavior: none`; a new `@media (max-width: 767px)` block **last in the file**; the ≤560px header grid replaced by one nowrap row; ≤900px keeps the account button |
| `design/*` | proposal → `gallery/components/mobile-shell.html` + `.pc-mshell` recipe → promoted into `DESIGN.md` § Responsive Behavior and § Grid & Chrome anatomy, `frame.*` in the frontmatter, `--chart-topbar-height`/`--chart-rail-width` in `tokens.css` |
| `tests/e2e/mobile-chart-shell.spec.ts` | new — 9 specs pinning the frame at 393×852 |
| `tests/e2e/chart-alerts.spec.ts` | the mobile alert entry now fills the 38px bar instead of being 44px square (see below) |

### Measured result at 393×852

Bar **38px** · rail **44px** · canvas **349 × 814** starting at y=38 · document
`scrollHeight === innerHeight` · widget bar `display: none` · command row
`scrollWidth === clientWidth` (fits down to 320px, signed in and signed out).

### Two decisions worth knowing

- **The ≤767px block is last in the file** because `.wb-container { display: block }`
  is declared ~1,800 lines later. Equal specificity, so source order is what wins —
  not `!important`, not an inflated selector.
- **The mobile alert entry is no longer 44px square.** The reference bar is 38px,
  and a 44px child inflates it — every pixel the bar gains, the chart loses. The
  button now fills the row edge to edge (38 × 37), which is the largest target the
  frame allows; above 767px the bar still has the padding to carry the full 44px,
  and still does. `chart-alerts.spec.ts` was updated to assert the frame instead of
  the old constant.

### Regression status

Full suite: **161 passed / 17 failed**. Measured against a stashed baseline of the
same specs, 15 of those 17 fail identically without this change (12 ×
`signed-out-auth`, 2 × `strategy-lab`, 1 × `undo-redo` — the known Supabase-on-:8000
set). The 16th was the alert spec, now fixed; the 17th (`macd-divergence`) passes on
re-run and was a flake. **No regressions.**

`strategy-lab` › *stays within a 390 by 844 viewport without page overflow* is still
failing — it was failing before this change, and Strategy Lab is outside the
confirmed scope (chart page only), so it is left as found.
