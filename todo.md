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

---

## Task: give the e2e suite a signed-in session

`AuthGate` (added in `7e04e7c`) walls `/backtester` and `/scanner`, and the chart page
locks timeframes and indicators for guests. `playwright.config.ts` runs the dev server
with empty `NEXT_PUBLIC_SUPABASE_*`, so `getSupabaseBrowserClient()` returns `null`, every
visitor is a guest, and the gated specs time out on their first interaction.

### Approach

Hand the browser a real Supabase session rather than adding a bypass to product code. A
genuine session satisfies every gate uniformly — `AuthGate`, the timeframe lock, the
indicator lock — with zero changes under `app/`, `components/` or `lib/`.

- [x] 1. `playwright.config.ts`: point `NEXT_PUBLIC_SUPABASE_URL` at the app's own origin
      (`http://127.0.0.1:3100`) with a dummy publishable key, so a browser client exists
      and all of its traffic is same-origin and interceptable. Leave `SUPABASE_URL` and
      `SUPABASE_SERVICE_ROLE_KEY` empty so every server route stays unconfigured as today.
- [x] 2. Add `tests/e2e/support/session.ts` — `signInAsTestUser(page)` seeds the GoTrue
      storage key via `addInitScript` and route-mocks `**/auth/v1/**`, so nothing leaves
      the browser.
- [x] 3. Call it from the mock installers in `backtester.spec.ts`, `scanner.spec.ts` and
      `custom-indicators.spec.ts`.
- [x] 4. `admin-users.spec.ts:81`: drop the `NEXT_PUBLIC_SUPABASE_URL` missing-key
      assertion. The test is named for the service-role config and line 82 already
      asserts `SUPABASE_SERVICE_ROLE_KEY` is reported missing, which is what still holds.
- [x] 5. Verify `backtester.spec.ts` green, including the `-dense` token assertion that
      has never been able to run.
- [x] 6. Verify `scanner.spec.ts`, `custom-indicators.spec.ts` and `admin-users.spec.ts`.

### Review

`backtester.spec.ts` 26/26, `scanner.spec.ts` 25/25, `custom-indicators.spec.ts` 3/3,
`admin-users.spec.ts` 6/6. No product code was touched — the fix is entirely in the
harness.

**The session.** `tests/e2e/support/session.ts` writes a GoTrue session into
`localStorage` before the page loads. `getSession()` returns a stored session as long as
it carries `access_token`, `refresh_token` and an unexpired `expires_at` — there is no
signature check and no network call — so a stub is enough, and dating it a year out keeps
the auto-refresh ticker asleep. `**/auth/v1/**` is route-mocked anyway so a stray call
cannot fall through to the app's Supabase rewrite and hang.

The harness now sets `NEXT_PUBLIC_SUPABASE_URL` to the app's own origin, which is what
makes `getSupabaseBrowserClient()` return a client at all. The server-side `SUPABASE_URL`
and `SUPABASE_SERVICE_ROLE_KEY` stay empty, so `/api/*` and `/admin` still report Supabase
as unconfigured — the one visible consequence is that `/admin` no longer lists
`NEXT_PUBLIC_SUPABASE_URL` among its missing keys, so that assertion was dropped from
`admin-users.spec.ts`. The test is named for the service-role config and its
`SUPABASE_SERVICE_ROLE_KEY` assertion still carries the intent.

**Three stale assertions surfaced once the gate stopped masking them.** All three had been
unreachable, so none of them had ever run against the current markup:

- The trade ledger asserted `sideLong`/`sideShort`/`profit`/`loss`. Those classes do not
  exist; direction and P&L share one `toneUp`/`toneDown` scale, with `tradePnl` for the
  Net P&L emphasis. Asserted against the real classes.
- The mobile-containment loop checked `main.chart-terminal > header`. `<main>` has exactly
  one child, the workbench `<section>`, and the page's one command bar is already covered
  by the `header` entry. Removed the dead selector.
- The timeframe coverage note asserted `clientHeight > 20`. `.runContext` is a deliberate
  one-line `white-space: nowrap` ellipsised strip, so at the 11px dense label size it is
  15px tall and always will be — confirmed against the trace screenshot at 390px, where
  the note reads "Cache only—every completed cached provider bar is executed. The dat…".
  Now measured against the line box, so it tracks the type scale instead of a magic number.

`custom-indicators.spec.ts` needed one behavioural update. Its publish test opened the
picker as a guest and expected "Publish new indicator" to raise the sign-up dialog, but
the whole picker is account-only now — a guest gets a locked trigger and never reaches
publish. The test now asserts the wall where it actually stands (locked trigger → "Sign up
to use indicators.", no picker, no publish, contained at 390px) and stays signed out;
`openApp` takes a `signedIn` flag for it.

### Still red — same commit, not addressed here

`signed-out-auth.spec.ts` (11), `stock-symbols.spec.ts` (6) and `strategy-lab.spec.ts` (2)
fail. Verified **not** caused by this pass: the identical 19 tests fail against a baseline
config with the Supabase env forced empty, so the failure sets before and after are
byte-identical. They are `7e04e7c` fallout of a different kind — the product changed under
them:

- `signed-out-auth.spec.ts` asserts the email/password signup form ("Secure password
  standard", "Generate secure password", the Name field) that the commit removed, expects
  drawing tools to be *hidden* from guests when drawing is now the free tier, and switches
  to 1m/4h timeframes that are now locked. It needs rewriting against the new free tier,
  not a session.
- `stock-symbols.spec.ts` and `strategy-lab.spec.ts` need the opposite: a session.
  `stock-symbols` selects the 30m timeframe; `strategy-lab` clicks "Strategy tester",
  which now opens the sign-up panel for guests. `strategy-lab`'s `openApp` also asserts the
  signed-out header, so it needs the same `signedIn` treatment `custom-indicators` got —
  a judgement call about what those specs should cover, left for a separate pass.

---

# Backtester type — raise `/backtester` to TradingView's reading tier

Route: `TEST/binance-chart-test/app/backtester/` (`/backtester`).
Reference: TradingView's own public full-page read-surfaces, measured live 2026-08-08.
Trigger: the page was hard to read. Flow per `design/WORKFLOW.md`.

## The measurement

Across `backtester.module.css` + `StrategyLab.module.css`, 87 `font-size`
declarations — **60 of them (69%) at 10px or 11px**: 27 `label-dense` (11), 25
`micro-cap` (10 caps), 8 `mono-dense` (11).

Cause was architectural, not sloppiness: `DESIGN.md § Workbench` prescribed the
*chart-chrome* tier for a *page* (data tables "11px mono", rail fields "28px at
label-dense (11px)", headers "10px caps"). Correct for chrome over a canvas you
glance at — and pixel-matched to TradingView. Wrong for a page you read.

TradingView, measured: screener table cells **14/400**, headers **14/700 sentence
case**, 41px rows; financials metric labels **14/600**, values 18/400, secondary
rows 13px. 11px appears only on mini-chart axis labels. Their 11px tier is canvas
chrome — they just never let a page inherit it. Their 28px filter pill carries 14px
text, so our 28px rail controls did not need to grow.

## Checklist

- [x] **1 · Propose** — `design/proposals/workbench-reading-tier.md` (deleted after promotion).
- [x] **2 · Draw** — workbench tier on `.pc-wb`/`.pc-density-wb` in `gallery/preview.css`;
      `pc-table thead th` and `pc-metric dt` re-typed; density class applied in
      `components/{data-table,metrics}.html`.
- [x] **3 · Review** — Playwright audit at 1440/1180/980/680/430, Overview + Trades.
- [x] **4 · Promote** — `DESIGN.md § Typography → "Two densities"` + three new roles
      (`cell-label` 14/600, `mono-cell` 13/500, `eyebrow-cap` 12/600 caps) in
      `DESIGN.md` + `design/tokens.css`; § Workbench `data-table`/`rail-field`/
      `metric-tile`/`command-bar` prose and the `components:` entries updated.
- [x] **5 · Implement** — `.page` in `backtester.module.css` restates the three canvas
      `-size` tokens as the workbench setting; precision rules drop caps and set 700/600
      on `.tradesTable thead th`, `.directionTable thead th`, `.metricGrid > div > dt`.
      `globals.css` gained the three new roles (**+17/−0, additive only**).
      `StrategyLab.module.css` untouched — it re-types by inheritance.
- [x] **6 · Verify** — see below.
- [x] **7 · Sync** — `ARCHITECTURE.md § Dedicated advanced backtester` Visual layer;
      this file.

## Review

**What changed on the page.** Nothing below 12px anywhere (was 60 declarations at
10–11px). Measured distribution on the completed-run Overview at 1440px:
13px/400 ×47, 14px/600 ×20 (metric labels), 12px/400 ×14, 16px/400 ×14,
13px/500 ×11, 12px caps ×20, 13px/700 ×9 (table headers), 20px ×9.
Hierarchy is now 12 eyebrow · 13 body/data · 14 metric label · 16 value · 20 anchor.

**Caps dropped** on metric tile labels and table headers — forced by the size, not a
separate opinion: uppercase at 0.25px tracking runs ~35% wider than the 10px caps it
replaced and would not survive the four-column metric grid. TradingView uses sentence
case for both. Caps survive on section eyebrows (`metricSectionTitle`, rail labels).

**Mono cells land at 13px, not TradingView's 14px** — ours are mono ("numbers are
mono" is a hard rule here and not there), and mono runs ~8% wider per glyph, so 13px
mono ≈ 14px proportional in measure and the numeric columns hold.

**Verification.**
- `backtester.spec.ts` — 26/26 pass.
- Audit at 1440/1180/980/680/430 × {Overview, Trades}: **0 elements under 12px, 0
  clipped text nodes, 0 sideways page scroll** at every width.
- `/` and `/scanner` unchanged, proven twice: app-code diff is exactly two files
  (a route-scoped CSS module + `globals.css` additive-only), and a live probe shows
  both routes still resolve the canvas tier — `micro-cap` 10px, `label-dense` 11px,
  `mono-dense` 11px, `control` 12px — and still render 10/11px text.

**Known follow-up.** `/scanner` has the same profile (9 `label-dense` + 7
`micro-cap`) and `DESIGN.md § Workbench` already names it as the next workbench. It
was deliberately left on the canvas setting for this pass and will read small until
it gets the same treatment.

**Environment note.** Running the e2e suite while another dev server was live on
:3000 corrupted the shared `.next` (both Next dev servers write the same build dir,
even on different ports) — the :3000 server now 500s on every route and needs a
restart. Clearing `.next` alone does not recover a running server.

---

# Backtester picker — index and market-cap filters

Filter the `/backtester` "Choose symbols" picker by index membership (S&P 500,
Nasdaq 100, Nasdaq, Russell 2000, Russell 3000) and by market-cap band, so a
comparison set can be built from a universe instead of typed one ticker at a time.

## The constraint that shaped it

The market-data catalog is symbols-only — every entry is literally
`{ symbol, name: symbol, exchange: 'US' }` (`services/market-data/src/universe.ts`).
There is no membership or cap metadata to filter on, and no point-in-time
constituent history anywhere in the repo. Rather than build a catalog pipeline,
the filters go through the same TradingView scanner `/scanner` already depends on.
Verified live before committing to it: `SYML:SP;SPX`→503, `SYML:NASDAQ;NDX`→102,
`SYML:TVC;RUT`→1,951, `SYML:TVC;RUA`→2,572, Nasdaq-listed→3,321, and
`market_cap_basic` composes with `symbolset` in a single request.

Two decisions were the user's, not mine: membership stays **live from TradingView**
(auto-current, same dependency the screener carries) rather than checked-in lists,
and the **500-symbol run cap stays** — "Add all" on Russell 2000 takes the largest
500 by market cap rather than lifting a cap that would multiply run length.

## Checklist

- [x] **1–4 · Design** — no proposal needed: `chip`/`chip-selected` and `segmented`
      were already promoted. Drew the composed *filter row* in
      `design/gallery/components/dialogs.html`, added `.pc-filter-row` to
      `gallery/preview.css`, promoted the prose into `DESIGN.md § Modal`.
- [x] **5 · Implement** — `lib/universeFilters.ts` (shared vocabulary),
      `lib/backtesterScreen.ts` (TradingView query + cache),
      `app/api/backtester/screen/route.ts`, plus the dialog, its API layer, and CSS.
- [x] **6 · Verify** — see below.
- [x] **7 · Sync** — `ARCHITECTURE.md § Dedicated advanced backtester`; this file.

## Review

**The default path is untouched.** With no chip selected the picker still calls the
proxied `/api/backtester/universe` exactly as before — the screen route is only
reached once a filter is on. That kept the regression surface at zero, and all 26
pre-existing backtester specs pass unmodified.

**Two bugs found by verifying against live data rather than fixtures.**

1. `requestJson` (`app/backtester/api.ts`) swallowed an abort raised *during body
   read* — `response.json().catch(() => null)` turned a cancellation into a null
   payload, which callers then reported as "Search failed. …invalid payload." It
   was latent: 50-row search responses close too fast to hit the window. A 60KB
   S&P 500 body made it reproducible on every fast filter switch. Fixed at the
   source so aborts propagate and the existing `AbortError` guard works.
2. Switching filters left the previous index's rows on screen under the new chip's
   label while the next set loaded, misreporting what "Add all" was about to do.
   Results now clear on a filter change (typing still keeps rows during debounce).

**One design-system back-port.** The drawn spec used a fixed 74px label column,
correct at the gallery's 10px micro-cap. The workbench deliberately runs micro-cap
two rungs up, where "MARKET CAP" wrapped to two lines. Replaced the magic number
with a shared `max-content` column — both groups join the parent grid via
`display: contents`, so labels align at any density — then back-ported that to
`preview.css` and `DESIGN.md` before shipping it.

**Verification.**
- `backtester.spec.ts` — 27/27 pass, including a new spec covering chip toggling,
  filter composition, paging, the 500-cap truncation notice, and the run payload.
- Live through the running app: 503 / 102 / 3,321 / 1,951 / 2,572 for the five
  indexes, 56 for S&P 500 + Mega, 91 for Mega with no index, 400 on a bad filter id.
- Class-share normalization end-to-end: TradingView `BRK.B`/`MOG.A` → `BRK-B`/`MOG-A`,
  and all of `BRK-B MOG-A BF-B HEI-A NVDA` return candles from the upstream Yahoo
  chart endpoint the engine reads.
- Gallery vs app screenshots compared until identical; forced-dark confirms the row
  is token-pure. Grep gate on the changed CSS: clean.

**Not verified.** A real end-to-end backtest run on a screened selection — this host
has no `MARKET_DATA_URL`, so run creation is 503 locally. The symbol contract was
verified instead at both ends: the service only pattern-checks selected symbols
(`backtests.ts:511`, no catalog membership check), and every normalized ticker
resolves upstream.

**Environment note (again).** The e2e suite's own dev server and a live preview
server share `.next` and corrupt it when run concurrently — this bit twice. Also:
`git stash push -- <pathspec>` silently deletes untracked files matching the
pathspec. It ate the three new files; they were rewritten from scratch.

## Follow-up — market cap became a typed condition

The band chips (Mega/Large/…) were replaced with the screener's **Manual setup**
control on the user's request: a **Condition** select (Greater than · Greater
than or equal · Less than · Less than or equal · Equal to · Between) and a
**Value** input, with Between relabelling it **From** and revealing **To**.

Wording, order, placeholder (`0, 1M, 1B…`) and the K/M/B/T hint are lifted from
`app/scanner/page.tsx`, and the value is parsed by that page's own
`parseScannerNumber` — imported, not copied, so the two surfaces accept exactly
the same grammar. `lib/scanner.ts` has no top-level side effects, so pulling it
into the picker's client bundle tree-shakes to the one function.

Server side, `capOp`/`capValue`/`capValueTo` replace the band id and map onto
TradingView's `greater`/`egreater`/`less`/`eless`/`equal`/`in_range`. Reversed
Between bounds are swapped rather than returning an empty set. Because the value
is now free text the screen cache is keyed on it, so the in-process map gained
insertion-ordered eviction at 64 entries.

**Verified live:** ≥200B → 56, >1T → 11, <10B → 10, between 10B–200B → 437,
reversed 200B–10B → 437, no index ≥500B → 25, Russell 2000 <300M → 273,
`abc` → 400. The first and fourth tie out exactly with the old Mega and Large
bands, which is the check that the operator mapping is right.

**One bug caught pre-ship.** Trimming trailing zeros with `/\.?0+$/` turned
`$500B` into `$5B`, because `toFixed(0)` output has no decimal point to anchor
on. The trim now only runs when the string contains `.`, and the formatter is
unit-checked across T/B/M boundaries and the sub-million fallback.

`Equal to` is offered for parity with the screener but market caps are
continuous, so it returns zero rows in practice.
