# Backtester code editor — line numbers + inline syntax diagnostics

Route: `TEST/binance-chart-test/app/backtester/` (`/backtester`).
Ask: *"there is an IDE where we write code — add numbers for each row, and if there
is an error in the code it should auto-show on the exact line where the syntax
error is."*

## What exists today

- The editor is a bare `<textarea class={labStyles.source}>` in
  `app/backtester/BacktesterClient.tsx:1184`. No gutter, no validation.
- Styles come from the **shared** `components/strategy/StrategyLab.module.css`,
  which the inline Strategy Lab on `/` also loads — so `.source` must not be
  edited in place.
- `packages/proscript/src/index.ts` already throws `ProScriptError` with a
  `readonly line: number | null` on every syntax failure (`compileProScript`).
  Nothing on the client ever catches it: an invalid script is only discovered
  after a server round trip, as a failed run.

## Approach

A textarea cannot own a gutter, so wrap it: a fixed-line-height, no-wrap
textarea over a scroll-synced gutter column plus a single absolutely-positioned
error row. One new self-contained component, `ProScriptEditor`, consumed by the
backtester only — StrategyLab keeps its current editor (out of scope, and its
density differs).

Only one diagnostic can exist at a time (the compiler throws on the first
error), so the overlay is one `<div>`, not a per-line highlight layer.

## Checklist

- [x] **0 · Investigate** — editor markup, shared CSS module, compiler error shape.
- [x] **1 · Propose** — `design/proposals/code-editor.md`.
- [x] **2 · Draw** — `design/gallery/components/code-editor.html` + `.pc-code-*`
      recipes in `gallery/preview.css` + card in `gallery/index.html`.
- [x] **3 · Review** — Playwright screenshots of the gallery page, dark + light.
- [x] **4 · Promote** — `code-editor` / `code-editor-gutter` /
      `code-editor-gutter-error` / `code-editor-error-row` / `code-editor-diagnostic`
      entries in `DESIGN.md` frontmatter + `§ Code editor` prose. No new tokens.
- [x] **5 · Implement**
  - [x] `lib/proscriptDiagnostics.ts` — `readProScriptDiagnostic(source)` wrapping
        `compileProScript` in try/catch, returning `{ line, message }`.
  - [x] `components/strategy/ProScriptEditor.tsx` + `.module.css` — gutter,
        no-wrap source, scroll sync, error row, diagnostic strip, caret line.
  - [x] `BacktesterClient.tsx` — swap the `<textarea>` for `<ProScriptEditor>`,
        debounced diagnostic state.
- [x] **6 · Verify** — Playwright: gutter numbering, scroll sync, an error typed
      on a known line lands on that row, both themes, mobile width. Grep gate for
      hardcoded colors. `pnpm test`.
- [x] **7 · Sync** — `ARCHITECTURE.md`, this review section, commit + push, clean
      screenshots.

## Review

### What shipped

**`lib/proscriptDiagnostics.ts` (new).** One function, `readProScriptDiagnostic(source)`.
It runs the same `compileProScript` the service does, catches `ProScriptError`, and
returns `{ line, message }` — with the compiler's own `"Line N: "` prefix stripped,
because the UI renders the line number as its own element beside the message. A blank
source returns `null` rather than "Add a strategy declaration": an empty editor is not
a mistake yet. No parser logic was duplicated.

**`components/strategy/ProScriptEditor.tsx` + `.module.css` (new).** A controlled
editor taking `value` / `onChange` / `diagnostic`:

```
┌ gutter ┬ source ─────────────────────────┐
│    1   │ strategy "EMA crossover"        │
│    2   │ initial_capital = 10000         │
│ ●  8   │ fast = ema(clse, 12)            │  ← gutter marker + row wash
│   12   │ exit long when crossunder(…)    │  ← caret line, brighter number
├────────┴─────────────────────────────────┤
│ Line 8   Unknown series "clse". …        │  ← diagnostic strip (a button)
└──────────────────────────────────────────┘
```

Three decisions carry it:

1. **A hard 21px row height, not `line-height: 1.62`.** The gutter and the wash place
   rows by multiplying that number, so a computed 13 × 1.62 = 21.06px would drift a
   full pixel every ~17 rows and visibly desync the numbers from the code.
2. **The textarea does not wrap** (`white-space: pre`, `wrap="off"`). One logical line
   must be one visual row or the gutter is lying. Long lines scroll sideways instead.
3. **Scroll sync writes transforms through refs, not state.** `onScroll` sets
   `translateY(-scrollTop)` on the gutter body and the overlay directly — re-rendering
   400 gutter rows per scroll frame is the one thing that would make this feel cheap.

The caret line marks its gutter number `--text-strong`; the error line marks it
`--negative-dense` with a `●` in the gutter's left slot and paints a `--negative` 9%
wash across the row. Clicking the strip focuses the textarea, selects the offending
line and scrolls it into view. `aria-invalid` + `aria-errormessage` tie the strip to
the field, and it is `role="status"` `aria-live="polite"` so the error is announced
without stealing focus mid-typing. The focus ring is an `outline` on the surface, not
a `box-shadow`: outlines paint after descendants, so the ring survives over the gutter
and source fills.

**`BacktesterClient.tsx`.** The `<textarea>` became a `<ProScriptEditor>`;
`handleSourceKeyDown` kept `Ctrl/⌘ Enter` and gave up `Tab` (the editor owns
tab-to-indent now). The diagnostic is computed in a 220ms debounced effect and
suppressed while a run is in flight. The pane header and footer are untouched.

### Verification

Playwright/CDP against `pnpm dev`, signed in. `/backtester` is a light-only page
(`data-theme="light"` on its `<main>`), so there is no dark polarity to check in the
app; the gallery page carries both.

| Check | Result |
|---|---|
| Gutter renders 1…N, mono, right-aligned, `tabular-nums` | pass — 14 rows for 14 lines |
| Gutter row 1 top == textarea top + padding-top; step == 21.000px | pass — 164.547 / 164.547, step 21 |
| `clse` typo on line 8 → `data-error` on row 8, wash top == row 8 top | pass — both 311.547 |
| Strip text, `aria-invalid`, `aria-errormessage` → strip id | pass — "Line 8 · Unknown series…" |
| Fix the typo → wash, strip and `aria-invalid` all clear | pass |
| Click strip → line selected, textarea focused, gutter caret moves to 8 | pass |
| 105-line source scrolled to the bottom | pass — transform −1730px, row 104 == wash top, strip "Line 104" |
| Long line: 933px content in a 320px well, `scrollLeft` 400 | pass — gutter x-offset 0, wash still aligned |
| Caret marker follows click / arrow keys / typing | pass — 11, 1, 15 |
| Frozen (run in flight) — `--surface-2` fill, caret transparent, ink `--text-strong` | pass |
| Focus ring — `2px solid rgb(106,95,193)` = light `--focus-ring`, offset −2px | pass |
| 1200 / 960 / 375 widths | pass |
| `grep -nE "#hex\|rgba?\(" ProScriptEditor.module.css \| grep -v "var(--"` | no matches |
| `npx tsc --noEmit`, `npx eslint` on changed files | clean |
| `pnpm test` | green (7 suites, exit 0) |
| `npx playwright test backtester.spec.ts strategy-lab.spec.ts` | 27 passed, 2 failed |

**The 2 e2e failures are pre-existing and unrelated.** Both are in
`strategy-lab.spec.ts` (the inline dock on `/`, which this work does not touch): the
"Strategy tester" button no longer reveals the lab region. Confirmed by stashing the
`BacktesterClient.tsx` change and re-running — the same two fail on the baseline.

**One pre-existing bug found while testing, not fixed here.** The backtester's saved
source does not survive a reload: the restore effect flips
`sourceStorageReadyRef.current = true` before its `setSource(saved)` has been
committed, so the persist effect — declared after it — writes `DEFAULT_PROSCRIPT_SOURCE`
over the saved value on the same mount, and StrictMode's second mount then re-reads the
default. Reproduced identically on the unmodified baseline, so it is not caused by this
work; raised as a separate task rather than folded in.

### Notes

- The Strategy Lab dock on `/` still uses the plain textarea. It is a different
  density (12px vs 13px) and was not part of the ask; `ProScriptEditor` takes its
  geometry from CSS custom properties, so adopting it there later is a swap.
- The Run button is deliberately **not** disabled on a diagnostic. Showing the error
  is the ask; blocking submission is a behavior change, and the server stays the
  authority on what compiles — a false clean or false error must never gate a run.
- Design flow: `design/proposals/code-editor.md` → `design/gallery/components/code-editor.html`
  + `.pc-code-*` in `preview.css` + a gallery card → promoted as 11 `code-editor*`
  entries and a `§ Code editor` prose section in `DESIGN.md`. No new tokens. The
  proposal file was deleted on promotion, per `design/WORKFLOW.md`.

---

# Bug — saved ProScript source lost on reload (mount-order race)

Pre-existing on the unmodified baseline, unrelated to the editor work above; it is
the bug raised at the end of that review, now fixed.

## Root cause

`BacktesterClient.tsx` restores the source in a mount effect and mirrors it back to
`localStorage` in a later `useEffect(…, [source])`, gated on `sourceStorageReadyRef`.
A ref written inside the restore effect already reads `true` when the persist effect
runs **in the same commit pass**, where `source` is still `DEFAULT_PROSCRIPT_SOURCE`
— so the mount pass writes the default over the saved script. Under StrictMode's dev
double-mount the second setup then re-reads that just-overwritten default, and the
user's script is gone for good.

A ref cannot fix this. Refs survive the simulated remount, so a "skip the first run"
ref still writes on the second setup — which also runs before any re-render. Gating on
the *value* fails for the same reason: every mount-pass setup sees the stale `source`.
The flag has to be **state**, because only a state change forces a new render, and the
persist effect's first run is then guaranteed to carry the restored source.

## Checklist

- [x] **0 · Investigate** — confirm the ordering and the StrictMode amplification.
- [x] **1 · Fix** — replace `sourceStorageReadyRef` with `sourceRestored` state, set
      in the restore effect's `finally`; the persist effect returns until it is true.
- [x] **2 · Audit `RUN_STORAGE_KEY`** — same mount path, different mechanism.
- [x] **3 · Verify** — dev server: edit → reload survives; Restore example → reload
      survives; baseline re-checked to prove the test can fail.

## Review

### The change

Three lines, one file, `app/backtester/BacktesterClient.tsx`:

```diff
-const sourceStorageReadyRef = useRef(false);
 const [source, setSource] = useState(DEFAULT_PROSCRIPT_SOURCE);
+const [sourceRestored, setSourceRestored] = useState(false);

 // restore effect
-} finally { sourceStorageReadyRef.current = true; }
+} finally { setSourceRestored(true); }

 // persist effect
-if (!sourceStorageReadyRef.current) return;
+if (!sourceRestored) return;
-}, [source]);
+}, [source, sourceRestored]);
```

`setSource(saved)` and `setSourceRestored(true)` are batched into the same render, so
when the gate opens `source` is necessarily the restored value — the first write is a
no-op rewrite of what storage already holds, and the default is never written over a
saved script. Both effect declarations stay where they were; the ordering stops
mattering. A comment on the state records *why it is state and not a ref*, since a ref
is the obvious-looking simplification that silently reintroduces the bug.

### `RUN_STORAGE_KEY` is not affected — and structurally cannot be

The two keys use different persistence mechanisms:

| | `…proscript.source.v1` | `…backtester.current-run.v1` |
|---|---|---|
| Written by | a mirror effect on `[source]` | `persistCurrentRunId(…)`, called inline |
| When | after a render, from a possibly stale value | at the moment of the transition |
| Mount-pass write? | yes — that was the bug | no |

Every run-id write is event-driven: `startRun` (`:716`, `:730`, `:733`, `:742`, `:745`)
and `clearCurrentRun` (`:481`), whose six call sites are all user actions each guarded by
`if (activeRun || runRestorePending) return;`. The only mount-path write is the restore
effect's own definite-failure branch (`:532`), which removes an id the server rejected —
intended cleanup, not a stale mirror. There is no `useEffect(…, [run])`, so no window
exists in which a stale render value can be written back. Confirmed live: a fresh mount
with no saved run leaves the key absent rather than writing to it.

### Verification

Dev server (`pnpm dev`, StrictMode on — Next defaults `reactStrictMode: true`), signed in,
`/backtester`. Edits driven through the native value setter + `input` event so React's
value tracker sees a real user edit.

| Check | Result |
|---|---|
| Edit → storage holds the edit | pass |
| Edit → reload → editor **and** storage still hold the edit | pass |
| Second consecutive reload (the StrictMode-permanent case) | pass — `initial_capital = 4242` intact |
| "Restore example" → storage holds the default | pass |
| "Restore example" → reload → default survives | pass |
| Seeded run id → mount → cleared **only** via "Saved run could not be restored. Invalid backtest run id." | pass — intended branch, and the source key was untouched throughout |
| Fresh mount, no saved run → run key stays absent | pass |
| `npx tsc --noEmit` | clean |
| Console | no React errors; only 503/DNS failures from the offline market-data upstreams ("Universe unavailable") |

**Sensitivity check.** A passing test proves nothing if it cannot fail, so the file was
reverted to its pre-fix version (`git checkout 4d971a2 -- BacktesterClient.tsx`) and the
identical steps re-run: `# BASELINE PROBE …` was in storage before the reload and both
storage and editor came back as `# ProScript v1 — EMA crossover` after it. The harness
detects the bug; the fix is what makes it pass. File restored from `HEAD` afterwards and
the full pass re-run green.

### Note on the commit

The fix was swept into `335aca2` ("feat(backtester): give the ProScript editor a gutter
and inline diagnostics") by a concurrent commit in another session while the edits were
in the working tree. The change is correct and committed, but it is filed under an
unrelated message — worth a `git notes` or a mention in the PR body, since a later
bisect for this bug will not find it by subject.
