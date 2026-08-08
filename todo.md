# Backtester page — design pass against the ProCharting/Sentry system

Route: `TEST/binance-chart-test/app/backtester/` (`/backtester`).
Reference: `getdesign.md/sentry/design-md`, which is already the source of
`design/tokens.css` and `design/DESIGN.md`. This was not a re-theme — it brought one
drifted page back onto the system, and added the workbench vocabulary the system was
missing. Flow per `design/WORKFLOW.md`: propose → draw → review → promote → implement →
verify → sync.

## Checklist

- [x] **1 · Propose** — `design/proposals/backtester-workbench.md` (deleted after promotion).
- [x] **2 · Draw** — `design/gallery/components/{workbench,data-table,metrics}.html`,
      `.pc-*` recipes in `gallery/preview.css`, three cards in `gallery/index.html`.
- [x] **3 · Review** — Playwright screenshots of each gallery page, dark and light.
- [x] **4 · Promote** — 14 `components:` entries + § Workbench prose in `DESIGN.md`;
      new tokens `--positive-dense`/`--negative-dense`/`--warn-dense` and `--scrim` in
      `DESIGN.md` + `design/tokens.css` (both polarities); three new "Don't" rules.
- [x] **5 · Implement** — `backtester.module.css` rewritten; markup-only edits in
      `BacktesterClient.tsx`; `globals.css` gained the radius/space/elevation/scrim
      tokens the app had never declared. `StrategyLab.module.css` untouched.
- [x] **6 · Verify** — signed-in Playwright pass at 1440/1024/680/375, both themes,
      with stubbed run/results/trades payloads; grep gate clean; radius + 11px-floor
      audit clean; rendered face proven to be Rubik by canvas `measureText`;
      `pnpm test` green; `/` unchanged. **The e2e suite is red on this branch and was
      already red before this work** — see below.
- [x] **7 · Sync** — `ARCHITECTURE.md § Dedicated advanced backtester` gained a
      "Visual layer" paragraph; this file; commit.

## Review

### What was wrong

Verified against `DESIGN.md`, not taste:

| Violation | Rule |
|---|---|
| `--focus-ring` (blue) driving the progress bar and the running status | blue is keyboard focus only |
| 5 raw hex/rgba literals in the page CSS | every colour must resolve to a token |
| 2px / 3px / 5px / `7px 7px 2px 7px` radii | scale is 4/6/8/pill/circle |
| 10px on buttons, inputs, selects and both ledger tables; 8px and 9px in media queries | 11px floor for anything interactive |
| eight ungrouped controls in the rail | bars are clusters split by `divider` |

Plus: no hierarchy (the `<h1>` rendered at 13–14px, the same class as a pane label);
zero accent moments on a page whose only accent was a *disabled* button; 101px of
stacked chrome before the first control; a results pane that was ~60% empty at 1440px
with two lines of grey text in it; a sticky symbol column sharing its fill with the
body so it smeared under horizontal scroll; and a source pane that grew to 1000px on a
wide screen.

### What changed

Three anchors, one per region — the Sentry scarcity rule applied to a data page.

1. **Command bar.** The 56px brand strip and the 45px title strip became one 48px band:
   brand · divider · title at `--type-heading-sm` (20/600) · badge · status · **Run**
   (the page's only filled accent) · Back as a ghost. ~50px of data room reclaimed.
2. **Rail.** Same eight controls, three clusters deep, split by the system's
   1px × 24px `divider`. Controls went 25px/10px → 28px/11px. The scope switcher now
   uses the universal committed state (`--accent-soft` + 40% accent hairline) instead of
   a one-off accent tint. The context line truncates to one line instead of wrapping.
3. **Results.** The progress band became a 20px headline; the Performance section
   carries `data-emphasis="primary"` and renders its values at 20px while the other
   three stay at 16px. Tables: caps header on a `--surface-2` wash closed with
   `--border-strong`; sticky first column with its own 1px cast; row hover plain
   `--surface-2`; one lead column (Net return) at weight 600. The empty results pane
   became a framed dashed card with a **Choose symbols** action wired to the existing
   `setSelectorOpen` handler.

Also: source pane capped at 520px; below 1180px the redundant History column is dropped
rather than the type shrunk; the ≤430px 8/9px rules are gone.

### Bugs found and fixed on the way

- **The universe dialog was never centred.** Tailwind's preflight zeroes `margin` on
  every element, which kills the `margin: auto` that centres a modal `<dialog>`; it had
  been pinned to the top-left corner. Fixed with an explicit `margin: auto`.
- **The dev server could not compile at all** (every route 500, `/` included, before any
  of this work). Turbopack infers its root from the nearest lockfile and was picking a
  stray `package-lock.json` in `$HOME`, which broke the relative imports into
  `packages/` — `lib/strategy.ts` → `packages/proscript`. Pinned `turbopack.root` to the
  monorepo root in `next.config.ts`.
- The backdrop scrim was a light-theme wash (`--surface-0` at 72%), which brightened the
  page behind a dialog instead of dimming it.

### Known-red: the backtester e2e suite

`tests/e2e/backtester.spec.ts` fails 25 of 26. **Not caused by this pass** — verified by
stashing every change and reproducing the identical failure on the unmodified tree. The
`AuthGate` added in `7e04e7c` renders the page inside `aria-hidden inert` when signed
out, and `playwright.config.ts` starts the dev server with empty `NEXT_PUBLIC_SUPABASE_*`
values, so every `getByRole` query finds nothing and each test times out on its first
click. The suite needs a signed-in fixture; tracked separately.

One assertion in that file *was* stale because of this pass and has been corrected: the
"uses the light terminal theme by default" test asserted `--positive/--negative/--warn`
held `#0f6f5d/#ad285b/#7a5a00`, which were the page-local hex overrides. Those values now
live on the `-dense` siblings, and the test asserts both pairs. It cannot run until the
gate is unblocked.

### Not touched

No behaviour, data, API or state changes. `components/strategy/StrategyLab.module.css`
is shared with `/`'s inline lab and was deliberately not edited — the backtester module
loads after it and overrides by import order, which is the pattern the file already
used. `app/scanner/` keeps its own off-system palette (`#2962ff`/`#089981`/`#f23645`)
and is the origin of the skewed brand mark; systematising it is a separate job.
