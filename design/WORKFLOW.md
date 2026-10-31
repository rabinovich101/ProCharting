# ProCharting Design Flow — design first, implement second

**The rule:** no UI element ships in the app until it has been drawn and approved
in this design system. The app (`app/procharts`) renders only what
`design/DESIGN.md` already specifies.

```mermaid
flowchart LR
    A[1 · Propose\nproposals/slug.md] --> B[2 · Draw\ngallery/components/slug.html]
    B --> C{3 · Review\ngallery vs reference}
    C -- changes --> B
    C -- approved --> D[4 · Promote\nspec into DESIGN.md]
    D --> E[5 · Implement\napp code, tokens only]
    E --> F{6 · Verify\napp vs gallery parity}
    F -- drift --> E
    F -- matches --> G[7 · Sync & ship\ndocs, commit, push]
```

## File map

| Path | Role |
|---|---|
| `design/DESIGN.md` | **Source of truth** — tokens + component specs. Promotion into this file = approval. |
| `design/tokens.css` | Canonical CSS variables (dark + light). Same names the app uses. |
| `design/gallery/index.html` | The drawing board — open in any browser, no build step. |
| `design/gallery/preview.css` | Token-pure `.pc-*` component recipes (the drawn reference). |
| `design/gallery/components/*.html` | One spec page per component/foundation, all states, both themes. |
| `design/proposals/*.md` | In-flight specs (from `_TEMPLATE.md`). Deleted after promotion. |

## The stages

### 1 · Propose
Copy `design/proposals/_TEMPLATE.md` → `design/proposals/<slug>.md`. Fill in
purpose, anatomy, states, tokens touched, and the reference (TradingView
screenshot, mockup, or written intent). **If the element needs a token that
doesn't exist, this is where you argue for it.**

### 2 · Draw
Build the element in `design/gallery/components/<slug>.html`:
- Use **only** `var(--token)` values from `../../tokens.css` — a preview with a
  raw hex value is rejected.
- Render **every state statically** (`.is-hover`, `.is-active`, `.is-focus`,
  `.is-disabled` forced-state classes) next to the interactive version.
- It must look correct in **both themes** (toggle button, `?theme=light`).
- Add its recipe to `gallery/preview.css` under a `.pc-<name>` namespace and a
  card for it in `gallery/index.html`.

### 3 · Review
Open the gallery and compare against the reference **with Playwright
screenshots side by side** (this project's standing rule: compare until
identical). Iterate on the preview — *not* on app code. Cheap changes happen
here; that is the whole point of the flow.

### 4 · Promote (= approval gate)
When the drawn element is right:
- Add its tokens/values to `DESIGN.md` frontmatter (`components:` entry; states
  as `-hover` / `-active` siblings) and a prose spec in the body.
- Add any new tokens to **both** `DESIGN.md` and `tokens.css` (dark AND light).
- Delete the proposal file. The gallery page stays forever — it is the living
  spec.

### 5 · Implement
Only now touch app code. Rules:
- Consume the **same variable names** (`--surface-2`, `--accent-soft`, …); the
  app defines them on `.chart-terminal`, the gallery on `:root` — values must
  stay identical.
- No new hex values in app CSS. If you need a color, it exists in tokens or it
  doesn't ship.
- Match the recipe in `preview.css` (padding, radius, state fills) exactly.

### 6 · Verify
- Playwright: screenshot the app element and the gallery spec page; compare
  states (rest/hover/active/focus) and both themes until identical.
- Grep gate — new hardcoded colors in app styles are a failure:
  `grep -nE "#[0-9a-fA-F]{3,8}|rgba?\(" <changed css> | grep -v "var(--"`.
- Undeclared-token gate — `pnpm --filter procharts test:design-token-parity` fails if
  `app/globals.css` reaches for a `var(--token)` it never declares. A bare `var()` naming
  nothing is *invalid at computed-value time*: the declaration is dropped and an inherited
  property like `color` quietly falls back to `inherit`, so a typo can look right for
  months. `--text-bright` did exactly that in six rules.
- Run the app test suites as usual.

### 7 · Sync & ship
If implementation forced a change (a padding, a mix percentage), **back-port it
to DESIGN.md + tokens.css + the gallery page first**, then commit. The system
and the app must never drift. Update the matching `docs/architecture/` file if structure changed.
Commit, push, clean temp screenshots.

## Rules for AI sessions (read this first)

1. Any task that adds or visually changes UI **starts at stage 1, not at app
   code** — even for "small" elements. Bug fixes that don't change appearance
   skip the flow.
2. `design/DESIGN.md` defines every color, size, radius, shadow and state you
   are allowed to use. Read it before styling anything.
3. The state grammar is universal and non-negotiable:
   rest = quiet (muted ink, near-transparent fill) · hover = `--surface-2` ·
   committed/selected = `--accent-soft` (+ 40% accent hairline) · keyboard
   focus = `--focus-ring` · disabled = 45% opacity. (The Financials view's
   pills and its Metrics menu row commit as TradingView's inverted pill:
   DESIGN.md § Financials view.)
4. Two accents only: lime (action/positive) and pink (counter/negative). The
   light theme swaps values, never roles. No new colors, ever, without a token
   promoted through this flow.
5. Numbers that tick are always mono (`--font-mono`); chrome speaks Rubik
   12px/700 (the Financials view and its Metrics menu speak TradingView's system
   font, `typography-financials.fin-font`); radii are 4/6/8/pill/circle (the
   Financials view keeps TradingView's radii off this scale, DESIGN.md
   § Shapes); docked
   chrome is square and flat, only floating chrome rounds and shadows (the
   Financials view's frame corner aside, DESIGN.md § Shapes).
6. Definition of done: gallery page updated · DESIGN.md updated · app matches
   gallery in Playwright in both themes · no hardcoded colors · docs synced.
