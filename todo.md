# Task: adopt the Sentry design system — typography tier only

Reference: `https://getdesign.md/sentry/design-md` (spec ships in the `getdesign` npm
package as `templates/sentry.md`; the web page is a JS shell that renders it).

Scope for this pass: **typography only** — font families, sizes, weights, line-heights,
letter-spacing. The spacing/radius/component tiers of the Sentry spec are explicitly
out of scope and stay untouched.

## Why the current type looks wrong (root causes found)

1. **Rubik is never actually loaded.** `app/layout.tsx` imports only `Geist` and
   `Geist_Mono` from `next/font/google`. But `globals.css:23` and `--font-ui` both
   name `"Rubik"` first. With no `@font-face` for Rubik the browser silently falls
   through to Geist. The whole design system documents Rubik; the app has never once
   rendered it. **This is the primary "fonts don't satisfy me" cause.**
2. **Off-grid weights.** The app uses 450/500/520/560/600/620/650/660/680/700/720/760/
   800/850/860/900 — 17 distinct weights. `DESIGN.md` even rationalises them as
   "optical tuning". Sentry's system is a disciplined **400/500/600/700** ladder.
3. **Fractional and one-off sizes.** 22 distinct sizes including 10.4px, 11.5px,
   12.2px, 12.5px. Fractional px rasterises on half-pixels → visibly soft/blurry
   glyphs. Sentry's ladder is whole numbers only.
4. **No line-height or letter-spacing system at all.** 21 ad-hoc line-heights and 5
   ad-hoc letter-spacings, none tokenised. **This is the "distance" complaint.**
5. **No typography tokens exist.** `tokens.css` defines only `--font-ui`/`--font-mono`;
   every size/weight/leading in 8092 lines of `globals.css` is a hardcoded literal, so
   there is nothing to change centrally.

## Design decision (made per CLAUDE.md — expert judgement, no approval needed)

Sentry's published scale is a **marketing-site** scale: 16px body, 88px hero, body
line-height 2.0. ProCharting is a **data-dense trading terminal** whose chrome must sit
at 10–13px to match TradingView. Lifting chrome to 16px would destroy the layout.

So: adopt Sentry's **system** verbatim where the role matches, and extend it downward
with Sentry's own grammar for the dense terminal tier Sentry has no equivalent for.

- **Verbatim from Sentry**: every family, and every role from `micro-cap` (10px) and
  `caption`/`button-cap` (14px) up through `heading-*`, `display-*`, `code`.
- **Extended in Sentry's grammar**: the 11/12/13px terminal tier. Weights drawn only
  from Sentry's 400/500/600/700 set; tracking only from Sentry's 0 / 0.2px / 0.25px
  set; line-heights following Sentry's own dense ratios (1.14 / 1.29 / 1.43).
- **Mono stack**: Sentry's `Monaco, Menlo, Ubuntu Mono` first, then Geist Mono as a
  cross-platform fallback (Monaco/Menlo are Apple-only; Geist Mono keeps Windows and
  the price columns consistent).

## Checklist

### Design system (stages 1–4 of `design/WORKFLOW.md`)
- [x] Pull the real Sentry spec out of the `getdesign` package
- [x] Audit every size / weight / leading / tracking currently in the app
- [x] Add the typography token block to `design/tokens.css`
- [x] Rewrite the `typography:` frontmatter in `design/DESIGN.md` to the Sentry scale
- [x] Rewrite the `## Typography` prose section (family, hierarchy table, principles)
- [x] Redraw `design/gallery/components/typography.html` against the new scale
- [x] Move `design/gallery/preview.css` + all component pages onto the tokens

### Implementation (stage 5)
- [x] Load **Rubik** for real in `app/layout.tsx` (`next/font/google`, 400/500/600/700)
- [x] Mirror the typography tokens onto `:root` in `app/globals.css`
- [x] Migrate `globals.css` declarations to the tokens; kill fractional sizes and off-grid weights
- [x] Migrate the three `*.module.css` files (scanner, indicator editor, strategy lab)
- [x] Fix the stray non-system families (`Trebuchet MS`, bare `system-ui`, geist stacks)
- [x] Point canvas-painted text (axis labels, text drawings) at the same stack

### Verify (stage 6)
- [x] Grep gate: no literal `font-size`/`font-weight` left in any app CSS
- [x] Confirmed Rubik is the computed **and rendered** font at runtime (not Geist)
- [x] Playwright: chart chrome, watchlist, scanner + the gallery spec page
- [x] Automated clipped-text scan → 0 candidates
- [x] `pnpm test` (5 suites) + `tsc --noEmit` + `next build` all pass

### Ship (stage 7)
- [x] Update `ARCHITECTURE.md`
- [x] Review section
- [x] Commit, push, clean temp screenshots

## Review

### The actual root cause

**Rubik was never loaded.** `app/layout.tsx` imported only `Geist` and `Geist_Mono`,
while `globals.css` and `--font-ui` both named `"Rubik"` first. With no `@font-face` for
it, every screen silently fell through to Geist — the app had never once rendered the
font its own design system documents. The gallery *did* load Rubik from the Google CDN,
so the design system and the app had been drifting invisibly the whole time; the
WORKFLOW's parity check never caught it because both looked plausible in isolation.

Verified fixed at runtime: Rubik 400/500/600/700 are loaded faces, `document.fonts.check`
passes, and canvas text measurement confirms Rubik renders a distinct face from both
Geist (195.1px) and Arial (187.4px) at 200.2px for the same string.

### What changed

**Typography became a token system.** 24 roles × 4 properties = 96 custom properties in
`design/tokens.css`, mirrored in `app/globals.css`. Previously *zero* type tokens
existed; all ~200 declarations across 8k lines of CSS were literals with nothing to
change centrally.

**The scale is Sentry's.** Sizes are now whole numbers only — the fractional ones
(10.4 / 11.5 / 12.2 / 12.5px) that rasterised on half-pixels and softened glyphs are
gone. Weights collapsed from **17** arbitrary values (450…900, incl. 620/650/660/680/
720/760/860) to Sentry's four: 400/500/600/700. `DESIGN.md` had rationalised the
off-grid weights as "optical tuning"; they were noise, and that claim is now replaced by
the two hard rules.

**"Distance" is now systematic.** Line-height and letter-spacing are tokenised for the
first time, replacing 21 ad-hoc leadings and 5 ad-hoc trackings. Uppercase caps labels
had been carrying three different weights (400/500/600) for the same role — all now
resolve to `micro-cap`.

**Canvas and DOM agree.** Axis labels and text drawings are painted on canvas and so
can't read CSS variables; they had their own hardcoded Trebuchet/system stacks.
`getUiFontStack()` now reads the resolved `--font-ui` off `:root` once and memoises it.

**One scoping trap fixed along the way.** `next/font` exposes its variable on whichever
element carries its class. With the class on `<body>` and `--font-ui` composed at
`:root`, `var(--font-rubik)` would have been out of scope — making the declaration
invalid at computed-value time and killing `font-family` app-wide. The font classes moved
to `<html>`, and every `var()` in the font stacks now carries an inline fallback.

### Deliberate deviations from the published Sentry spec

Documented in `DESIGN.md § Deviations` so they don't get "fixed" back:

1. **Dense tier added (11/12/13px).** Sentry jumps 14px → 10px with nothing between; a
   terminal's toolbars, legends and scale labels live exactly in that gap. Derived with
   Sentry's own grammar — weights from its four, tracking from its 0/0.2/0.25px set,
   leadings from its 1.14/1.29/1.43 ratios.
2. **`body-lg` leading 2.0 → 1.6.** Sentry's 2.0 is a marketing-page measure that strands
   list rows at terminal density.
3. **`display-hero` clamps** `clamp(44px, 7.5vw, 88px)` rather than a fixed 88px.
4. **Mono keeps Geist Mono as a tail fallback** behind Sentry's `Monaco, Menlo,
   Ubuntu Mono`, which are Apple/Linux-only — without it Windows drops to Courier and the
   price columns lose their alignment.

### Judgement call worth flagging

Sentry's published scale is a **marketing-site** scale (16px body, 88px hero, body
leading 2.0). Applying it literally to a data-dense terminal would have pushed chrome
from 12px to 16px and destroyed the TradingView-parity layout. So the *system* was
adopted verbatim — families, the four weights, the leading/tracking sets, the role
naming — and extended downward for the dense tier rather than transplanted wholesale.

### Two exemptions left in place, both commented in code

- `.drawing-settings-text-toolbar button:last-child` keeps `Georgia, serif` — it renders
  a serif italic "I" as the italic-toggle *icon*, TradingView-style. A letterform used as
  an icon, not body type.
- `font-size: 0` in one rule is a text-hiding trick, not a type declaration.

### Not done (out of scope, by request)

Sentry's spacing scale (2/4/8/12/16/24/32/96px) and radius scale (4/6/8/10/12/18px);
ours still run on a base-2 micro grid and a 4/6/8/pill/circle ladder. Component recipes
(buttons, inputs, menus) also untouched. Those are the natural next pass — the request
was "typography first".
