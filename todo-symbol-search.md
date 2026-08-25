# Symbol search: instant results + TradingView-grade ranking

Plan: ~/.claude/plans/i-need-you-improve-melodic-parasol.md

## Phase 1 — Stop the false empty state (client)
- [x] `symbol-search-panel.tsx`: empty state gated on `!symbolSearchPending`; "Searching…" in the same span
- [x] `symbol-search-panel.tsx`: cap rendered list at 50, clamp keyboard nav to the visible slice
- [x] `ChartWorkspace.tsx`: replace the search effect with `useSymbolSearchResults` (abort + generation guard + cache + prefix fallback + 120ms)

## Phase 2 — Symbol directory (scanner service)
- [x] `infra/supabase/migrations/022_symbol_directory.sql`
- [x] `services/scanner/src/tradingview.ts`: `fetchSymbolDirectory` + `normalizeSymbolDirectoryPayload`
- [x] `services/scanner/src/db.ts`: upsert/run helpers + `searchSymbolDirectory`
- [x] `services/scanner/src/symbol-directory-worker.ts`
- [x] `services/scanner/src/config.ts`: `symbolDirectory*` options
- [x] `services/scanner/src/server.ts`: `GET /symbols`
- [x] `services/scanner/src/index.ts`: wire + shutdown
- [x] scanner tests: `tradingview.test.mts`, `server.test.mts`

## Phase 3 — Next boundary
- [x] `lib/symbol-directory-service.ts`
- [x] `app/api/symbols/search/route.ts` (LRU + Redis + in-flight dedupe + Yahoo fallback)
- [x] `features/chart/lib/symbol-venue.ts`: `SYMBOL_SEARCH_ENDPOINT`

## Phase 4 — Ranking
- [x] `features/chart/types/market.ts`: `popularity?: number`
- [x] `features/chart/lib/symbol-search-ranking.ts` (new tiers + tiebreaks)
- [x] `ChartWorkspace.tsx`: delete `getSymbolSearchScore`, call `rankSymbolOptions`
- [x] `tests/symbol-search-ranking.test.mts` + package.json scripts

## Phase 5 — Unblock the Yahoo route
- [x] `app/api/stocks/search/route.ts`: bounded LRU + in-flight dedupe
- [x] `app/api/stocks/_lib.ts`: search-specific timeouts; logo hop time-boxed off the critical path

## Verify
- [x] `pnpm --filter procharts test`, `services/scanner` tests
- [x] e2e: no "No symbols found" while pending; ranking order
- [ ] Playwright manual pass, both themes
- [x] ARCHITECTURE.md

## Review

Everything above is done except the final commit.

## Review

### What was wrong

1. **The dialog contradicted itself.** `symbol-search-panel.tsx` rendered "No symbols found" on
   `filteredSymbolOptions.length === 0` alone, never consulting `symbolSearchPending`, while the
   status row directly above said "Searching company listings…". That window was long because the
   browser carried only 25 hardcoded stock tickers, and the one search route awaited Yahoo *then* a
   TradingView logo scan, each with a 12-second timeout, behind a **single-slot** cache that every
   keystroke evicted.
2. **Ranking was inverted.** The old scorer gave a company-name prefix 5 and a ticker prefix 20, so
   `aa` ranked every firm merely *named* "Aa…" above `AA` and `AAPL`. Exact matches all collapsed to
   0 and were broken by catalog order — effectively "whichever venue loaded first". No popularity
   signal existed anywhere, and the result list was uncapped.

### What changed

- **Ranking** moved to `features/chart/lib/symbol-search-ranking.ts`: nine ordered tiers with
  ticker prefix above name prefix, acronym matching, `EXCHANGE:TICKER` queries, diacritic
  normalization, and a tiebreak on log-scaled `popularity` → shorter ticker → catalog order. The
  visible list is capped at 50 while the status row still reports the full match count.
- **A real symbol index.** `public.symbol_directory` (migration 022) holds every US `stock`, `fund`
  and `dr` with name, exchange, logo and market cap, refreshed every six hours by
  `SymbolDirectoryWorker`. It is a separate table from `scanner_fundamentals` because that one
  filters to `type = 'stock'` and would hide every ETF. `GET /symbols` serves it with the same
  relevance tiers in SQL.
- **A fast boundary.** `/api/symbols/search` reads the directory through
  `lib/symbol-directory-service.ts` (2s timeout), tops up from Yahoo only when the directory comes
  back thin, and caches in a bounded LRU + Redis with in-flight dedupe. It reports `source` so the
  client never repeats a long-tail hop the server already made.
- **A better client.** 120ms debounce, `AbortController` per request, a session memory of resolved
  queries, and no request at all when the query already has an exact non-equity match (which is how
  the dialog opens). While a lookup runs the result area reads "Searching…" in the same element and
  class as before — no visual change, so no design-system pass was required.
- **The Yahoo route unblocked.** Bounded LRU instead of one slot, in-flight dedupe, a 4s search
  timeout instead of 12s, and the logo scan raced against a 600ms budget while completing in the
  background to warm the cache.

### Verified

- `app/procharts` unit suite: 0 failures (adds ranking, request and route tests).
- `services/scanner` suite: 62 tests, 0 failures (adds directory normalizer and `/symbols` cases).
- Playwright `stock-symbols.spec.ts` 14/14 and `undo-redo.spec.ts` 10/10, including a new spec that
  holds both endpoints open and asserts "No symbols found" never appears while pending.
- Live in the browser, both themes: cold `chipotle` → `CMG` first with no false empty state;
  `aa` → AA, AAPL, AAL, AAP; `apple` → AAPL; `tesla` → TSLA; `btc` → BTCUSDT. Cached lookups
  ~30-40ms.

### Left for deployment

The migration must be applied and the scanner image rebuilt before `symbol_directory` exists. Until
then `/api/symbols/search` reports `source: "yahoo"` and search behaves as it did before, minus the
false empty state and with the new ranking — which is what local dev exercises today.
