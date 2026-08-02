# Task: Design System Flow — design first, implement second

Create a professional design-system workflow for ProCharting, modeled on the DESIGN.md
convention popularized by getdesign.md (reference: https://getdesign.md/sentry/design-md).
Every UI element is **drawn and approved in the design system first**, and only then
implemented in the app (`TEST/binance-chart-test`).

## Deliverables

1. `design/DESIGN.md` — machine-readable token frontmatter (colors / typography / rounded /
   spacing / components) + human documentation (overview, color roles, type hierarchy,
   elevation, component specs, do's & don'ts, responsive rules, iteration guide).
   Tokens are **extracted from the real app CSS** (`app/globals.css` `.chart-terminal`
   custom properties), not invented — the system documents reality.
2. `design/tokens.css` — the canonical CSS custom properties (dark default + light
   override), same variable names the app already uses (`--surface-0…3`, `--text-strong`,
   `--accent`, …) so gallery previews and app code share one vocabulary.
3. `design/gallery/` — the "drawing board": token-pure, self-contained HTML previews of
   every foundation and component, with dark/light toggle and all interactive states
   rendered side by side. Open `design/gallery/index.html` in a browser (no build step).
4. `design/WORKFLOW.md` — the flow itself: Propose → Draw → Review → Promote → Implement
   → Verify → Sync, with rules, naming, and a definition of done.
5. `design/proposals/_TEMPLATE.md` — the starting point for any new element.

## Checklist

- [x] Study the getdesign.md DESIGN.md format (sentry example) and extract its structure.
- [x] Extract the app's real design language: CSS variables, radius scale (4/6/8/999),
      type scale (10–14px UI core, Rubik variable weights), component patterns
      (toolbar triggers, menus, modals, inputs, legends, widget bar).
- [x] Write `design/tokens.css` (dark + light) mirroring app variable names.
- [x] Write `design/DESIGN.md` with full token frontmatter + documentation body.
- [x] Build `design/gallery/index.html` + shared `preview.css`/`preview.js`.
- [x] Build foundation previews: colors, typography, spacing & radius & elevation.
- [x] Build component previews: buttons, menus, dialogs, inputs, chips & status,
      legends, panels (widget bar frame).
- [x] Write `design/WORKFLOW.md` (the flow) + `design/proposals/_TEMPLATE.md`.
- [x] Test the gallery with Playwright: render index + every page in dark and light,
      assert zero console errors, visually inspect screenshots.
- [x] Update `ARCHITECTURE.md` with the new design-system layer.
- [x] Fill the Review section below; commit, push, clean temp artifacts.

## Review

Created the repo-root `design/` layer and the design-first flow. Tokens were **extracted
from the live app CSS** (`.chart-terminal` in `app/globals.css`), so the system documents
reality: violet-midnight surface ladder `#150f23→#362d59`, lime `#c2ef4e` as the only
action/positive accent, pink `#fa7faa` as the only counter/negative, `#9dc1f5` keyboard
focus as the only blue, Rubik 10–14px heavy weights + Geist Mono for numbers, radii
4/6/8/pill/circle, menu/modal shadows with the faint lime "powered edge".

Files: `design/DESIGN.md` (getdesign.md-style: YAML token frontmatter — colors,
colors-light, 10 typography roles, rounded, spacing, 22 component/state entries — plus
full prose spec with do's/don'ts, elevation, responsive rules, iteration guide);
`design/tokens.css` (dark default + `[data-theme=light]`, same var names as the app);
`design/WORKFLOW.md` (7-stage flow with mermaid diagram, per-stage rules, grep gate,
"Rules for AI sessions", definition of done); `design/proposals/_TEMPLATE.md`;
`design/gallery/` — `index.html` hub + `preview.css` (token-pure `.pc-*` recipes) +
`preview.js` (theme toggle, postMessage sync into `file://` iframes) + 10 spec pages
(colors, typography, layout/shape/elevation, buttons, menus, dialogs, inputs,
chips-status, legends, panels), each rendering every state statically in both themes.

Testing: Playwright rendered all 11 pages × 2 themes — 22/22 clean, zero console errors
(fonts/network noise filtered). Visually inspected index, buttons, menus, colors-light,
panels, and the scrolled hub; all correct. One capture artifact investigated and ruled
out: Chromium fullPage screenshots don't rasterize offscreen iframes — a scrolled
viewport shot confirmed every card paints for real users. Removed `loading="lazy"` from
hub iframes.

Docs for future sessions (per user request, without touching protected CLAUDE.md/
AGENTS.md): `ARCHITECTURE.md` gained a "Design System Layer (design/)" section, root
`README.md` repository layout lists `design/`, and the auto-loaded Claude memory got a
`design-system-flow` entry with the token/state-grammar cheat sheet. The canonical rules
live in `design/WORKFLOW.md` § "Rules for AI sessions".

No app code changed — `TEST/binance-chart-test` is untouched except nothing; the flow
governs future UI work. Temp Playwright scripts/screenshots lived in the session
scratchpad and were deleted after review.
