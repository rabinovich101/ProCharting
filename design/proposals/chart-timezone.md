# Proposal: chart time zone — clock trigger + zone picker

- **Slug:** `chart-timezone` (gallery page `design/gallery/components/chart-timezone.html`)
- **Date / author:** 2026-09-05 · Claude
- **Status:** draft

## Purpose

The chart labels every stamp in UTC and offers no way to change that. This adds a display
time zone: a live clock docked at the bottom-right of the time axis whose click opens a
picker of every zone the terminal supports. The same preference is also reachable from
Chart settings → Symbol, where a dead `Timezone / UTC` text row sits today.

Two new drawn elements:

- **`chart-clock`** — the docked trigger. Reads `17:05:44 UTC`, ticks once a second.
- **`chart-timezone-menu`** — a tall, scrolling check-list of 99 rows.

## Reference

TradingView chart, measured live 2026-09-05 (`[data-name="time-zone-menu"]`):

- Trigger: a flat transparent button in the axis chrome, 14px/400, `padding: 0 6px`, no
  radius, no fill at rest; label is `HH:MM:SS UTC`.
- Menu: 259px wide, rows 32px tall, one row per zone, a leading checkmark gutter that is
  filled only on the selected row, and the whole list scrolls (3180px of content in a
  682px viewport). No search field, no section headers.
- Rows read `UTC`, `Exchange`, then 97 cities as `(UTC-4) New York` — the offset prefix is
  computed live, so a DST changeover relabels the row.

## Anatomy

**chart-clock** — sibling of the existing price-scale gear in the axis chrome.

- container: inline-flex, height 28px (matches `.chart-scale-settings-trigger`), radius
  `{rounded.sm}`, padding `0 {spacing.s2}`
- label: `{typography.price-mono}` (12px/500) in the UI face with `tabular-nums` — the
  clock ticks, so it takes the "anything that ticks" role, and tabular figures stop the
  label jittering once a second. Face is Rubik, not a mono family: the axis chrome around
  it is Rubik, and matching the siblings beats matching the token's name

**chart-timezone-menu** — reuses the docked-menu grammar already drawn for `menu`.

- container: `{colors.surface-1}`, 1px `{colors.border-subtle}` edge, `{rounded.md}`,
  `{shadow-menu}`, `padding: 4px 0`, width 260px, `max-height` clamped to the viewport,
  `overflow-y: auto`
- row: 32px tall, `grid-template-columns: 36px minmax(0, 1fr)` — the 36px gutter is the
  checkmark column, so labels align whether or not a row is checked
- label: `{typography.input}`, `{colors.text-strong}`

## States

| State | Fill | Ink | Border | Notes |
|---|---|---|---|---|
| clock rest | transparent | `--text-muted` | — | reads as chrome, not a control |
| clock hover | `--surface-2` | `--text-strong` | — | universal grammar |
| clock open | `--surface-2` | `--text-strong` | — | `aria-expanded="true"` holds the hover fill |
| clock focus | — | — | `--focus-ring` 2px outline | keyboard only |
| row rest | transparent | `--text-strong` | — | |
| row hover | `--surface-2` | `--text-strong` | — | universal grammar |
| row selected | `--accent-soft` | `--text-strong` | — | plus a `--accent` checkmark in the gutter |

The selected row keeps the accent wash *and* the tick: the wash alone is invisible once the
list is scrolled away from the selection, and the tick alone is what the reference uses.

## Tokens

- Existing tokens consumed: `--surface-1`, `--surface-2`, `--border-subtle`, `--text-muted`,
  `--text-strong`, `--accent`, `--accent-soft`, `--focus-ring`, `--shadow-menu`,
  `--radius-sm`, `--radius-md`, `--font-mono`, `--type-input-*`, `--type-mono-dense-*`
- **New tokens requested:** none.

## Open questions

- None. The reference has no search field and 99 rows scroll acceptably, so the picker
  stays a plain list.

## Checklist (flow stages)

- [x] Drawn in `design/gallery/components/chart-timezone.html`
- [x] Recipe added to `design/gallery/preview.css`, card added to gallery index
- [x] Reviewed vs reference
- [x] Promoted: `DESIGN.md` frontmatter + prose
- [x] Implemented in app using the same tokens
- [x] Verified app ↔ gallery parity in both themes; no hardcoded colors
- [x] Docs synced; this proposal file deleted
