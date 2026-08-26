# Fix: the watchlist "+" never adds anything

Reported 2026-08-26: "on main page on a watchlist i clicking + sign and try to add some
assets but it doesn't work — make it work like tradingview".

## Root cause (verified)

The "+" in the watchlist header is wired straight to the chart's own symbol picker.

- `features/chart/components/watchlist-page.tsx:292` — `onClick={openSymbolSearch}`.
- `ChartWorkspace.tsx:15608` — `openSymbolSearch()` seeds the query with the *charted*
  symbol and opens the modal with no notion of a target.
- `ChartWorkspace.tsx:15618` — `selectSymbolSearchOption()` swaps the pane's symbol and
  closes the modal.

**No watchlist symbol mutation exists anywhere in the repo.** The only two things that
ever put a symbol into a list are the hardcoded seed (`createDefaultWatchlistList`) and
"Upload list…", which creates a *new* list. So the button has never added anything — it
just changes the chart.

## Plan

### Design system (first, per design/WORKFLOW.md rule 1)
- [x] `design/gallery/preview.css`: `.pc-row-action` recipe (hover-revealed row action)
- [x] `design/gallery/components/panels.html`: draw rest / row-hover / action-hover
- [x] `design/DESIGN.md`: promote `row-action` under "Panels"

### Code
- [x] `features/chart/lib/watchlist-symbols.ts` (new, pure): `addWatchlistSymbol`,
      `removeWatchlistSymbol`, `watchlistSymbolSet`, `upsertWatchlistSymbolMeta`,
      `sanitizeWatchlistSymbolMeta`
- [x] `ChartWorkspace.tsx`: `symbolSearchMode` state, `openWatchlistSymbolSearch`,
      `addSymbolToActiveWatchlist`, `removeSymbolFromActiveWatchlist`,
      `handleSymbolSearchSelect`, `activeWatchlistSymbols` memo,
      `resolveWatchlistSymbolOption`, persisted symbol-meta cache + hydration
- [x] `symbol-search-panel.tsx`: `symbolSearchMode` / `addedSymbols` / `watchlistName`
- [x] `watchlist-page.tsx`: "+" → `openWatchlistSymbolSearch`, safe resolver, row remove
- [x] `watchlist-dialogs.tsx`: advanced view uses the safe resolver
- [x] `app/globals.css`: `.wb-row-remove`

### Tests & docs
- [x] `tests/watchlist-symbols.test.mts` + `test:watchlist-symbols` in the `test` chain
- [x] `tests/e2e/watchlist-add-symbol.spec.ts`
- [x] `ARCHITECTURE.md`

### Verify
- [x] unit tests green
- [x] Playwright pass in the running app, both themes
- [x] grep gate: no new hardcoded hex/rgba in `app/globals.css`

## Review

### What was wrong

The "+" was wired to `openSymbolSearch` — the chart's own picker. It opened seeded with
the *charted* symbol and carried no notion of a target, so `selectSymbolSearchOption`
swapped the pane's symbol and closed the modal. Nothing was ever added, because **no
add-to-watchlist function existed in the repo at all**: the only two writers of
`section.symbols` were the hardcoded seed and "Upload list…", which makes a new list.

### What changed

1. **`features/chart/lib/watchlist-symbols.ts`** (new, pure, 10 unit tests). TradingView's
   model — an ordered set with section dividers — so a new symbol appends to the **last**
   section, is never duplicated, and un-collapses the section it lands in.
2. **One dialog, two verbs.** `symbolSearchMode` (`'chart' | 'watchlist'`) names which.
   Only `handleSymbolSearchSelect`, the dialog's own handler, branches; watchlist rows and
   the advanced view keep charting on click. In watchlist mode the dialog opens on an empty
   query, stays open with the query cleared after each add, and titles itself
   `Add symbol to "<list>"`.
3. **Already-added rows** re-point the existing `data-current` mark at list membership.
   DESIGN.md already reads that inset accent bar as "committed", so this needed no new CSS.
4. **Remove**, per the user's scope call: a 20px ghost overlaying the row's right edge,
   revealed on row hover or its own focus. It is a *sibling* of the row — the row is itself
   a `<button>`, and its grid template is computed from the user's column widths, so the
   control could be neither nested nor given a track.
5. **`procharting:watchlist-symbol-meta:v1`.** Remote search results merge into
   `symbolSearchOptions` in memory only and the bundle ships just a seed of tickers, so a
   reload could not resolve most added stocks — and the row rendered `null`, i.e. a saved
   symbol that silently vanished. The cache keeps name/exchange/logo, and
   `resolveWatchlistSymbolOption` falls back to `createFallbackSymbolSearchOption` so a row
   can never disappear again.
6. **Scroll to the new row.** Adds append, so on a list long enough to scroll the row lands
   below the fold — which reads as another add that did nothing.

### Verified

Unit suite green (whole chain). `watchlist-add-symbol.spec.ts` 5/5; the neighbouring
`watchlist-columns` + `stock-symbols` specs 18/18. Driven by hand in the running app in
both themes: added NVDA/AAPL/TSLA off the "+", chart stayed on BTCUSDT throughout, prices
arrived on the new rows, the already-added mark showed on re-search, a reload kept both
rows with names and logos, and the hover × removed TSLA. Gallery and DESIGN.md carry the
new row-action state; no new hardcoded colors in `app/globals.css`.

Full Playwright suite: 173 passed / 15 failed. Settled against a stash-measured baseline of
the same tree rather than the recorded count — `signed-out-auth.spec.ts` fails **12** without
this change (`:793 :903 :1344 :1357 :1431 :1496 :1573 :1603 :1731 :1792 :1833 :1856`) and
**11** with it (the same minus the flaky `:1431`). Zero new failures. One full-run failure,
`indicator-pane-sizes:435`, was self-inflicted: a dev server was left running while the suite
spawned its own and they corrupted the shared `.next`. On a clean `.next` that spec passes
2/2 — see the trap noted in the e2e baseline memory.

### Known, not caused by this change

`/api/stocks?symbol=…` 502s in this environment (upstream Yahoo), so charting a stock shows
"Market data unavailable". `/api/stocks/snapshots` — what the watchlist rows use — is fine.
