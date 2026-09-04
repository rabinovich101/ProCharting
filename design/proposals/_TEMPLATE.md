# Proposal: <element name>

- **Slug:** `<slug>` (gallery page will be `design/gallery/components/<slug>.html`)
- **Date / author:** YYYY-MM-DD · <who>
- **Status:** draft → drawn → approved (delete this file after promotion to DESIGN.md)

## Purpose

What is this element, where does it live in the app, and why does it exist?

## Reference

Screenshot / link / written intent this must match (e.g. a TradingView capture
recorded under `design/qa/<date>-<slug>/`, a mockup, or a described behavior).

## Anatomy

- Parts (container, label, icon, value, …)
- Sizes (heights, paddings — must land on the 2/4/6/8 spacing grid)
- Type roles used (`{typography.control}`, `{typography.price-mono}`, …)

## States

| State | Fill | Ink | Border | Notes |
|---|---|---|---|---|
| rest | | | | |
| hover | `--surface-2` | `--text-strong` | | universal grammar |
| active/selected | `--accent-soft` | `--text-strong` | 40% accent | universal grammar |
| focus (keyboard) | | | `--focus-ring` | |
| disabled | | | | 45% opacity |

## Tokens

- Existing tokens consumed: …
- **New tokens requested** (name, dark value, light value, justification): none / …

## Open questions

- …

## Checklist (flow stages)

- [ ] Drawn in `design/gallery/components/<slug>.html` (all states, both themes, tokens only)
- [ ] Recipe added to `design/gallery/preview.css` (`.pc-<slug>`), card added to gallery index
- [ ] Reviewed vs reference with Playwright screenshots
- [ ] Promoted: `DESIGN.md` frontmatter + prose (+ `tokens.css` if new tokens)
- [ ] Implemented in app using the same tokens
- [ ] Verified app ↔ gallery parity in both themes; no hardcoded colors
- [ ] Docs synced; this proposal file deleted
