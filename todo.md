# Backtester Trades ledger — sort every column by clicking its header

Route: `TEST/binance-chart-test/app/backtester/` (`/backtester`), **Trades** tab.
Ask: *"in /backtester page in Trades make option to sort each of fields in the
table by clicking on the field"*.

## What exists today

- `TradesPanel` (`app/backtester/BacktesterClient.tsx:1924`) renders a plain
  `<thead>` of 11 static `<th scope="col">` labels: Symbol, #, Side, Entry, Exit,
  Qty, Entry price, Exit price, Fees, Net P&L, Exit reason.
- The table is **server-paginated** — 100 rows a page out of a ledger that can
  hold thousands (`getBacktesterTrades` in `app/backtester/api.ts:852` →
  `/api/backtester/runs/[id]/trades` → market-data `/backtests/:id/trades`).
- Storage: `public.strategy_backtest_trades(run_id, symbol, trade_ordinal, trade
  jsonb)`. Every sortable field except Symbol and `#` lives inside the `trade`
  jsonb payload.
- Page order is fixed: `target.ordinal asc, trade.trade_ordinal asc` (run order).
- `services/market-data/tests/backtests.test.mts:1841` guards that the paging
  subquery **never touches `trade.trade`** — the default page must stay cheap.
- Neither this table nor the Symbols table has any sort affordance yet, and the
  design system (`design/DESIGN.md` § Data table) does not specify one.

## Approach

**Sort server-side, not client-side.** Sorting only the 100 rows currently on
screen would silently lie — "highest Net P&L" would mean "highest on page 3".
So `sort` + `direction` become real query parameters, whitelisted at every layer,
and changing a sort resets the page to offset 0.

The payload guard is kept honest: the paging subquery reads `trade.trade` **only**
when a payload column is the sort key. The default (unsorted) page emits exactly
the SQL it emits today.

Design-system flow is mandatory (`design/WORKFLOW.md`) — a sortable column header
is a new visual element, so it is proposed, drawn in the gallery and promoted into
`DESIGN.md` before any app code is touched.

## Checklist

### Design system (stages 1–4)
- [x] 1. Proposal `design/proposals/data-table-sort.md` — anatomy, states, tokens.
- [x] 2. Draw the sortable header in `design/gallery/components/data-table.html`
      (rest / hover / asc / desc / focus, both themes) + `.pc-th-sort` recipe in
      `design/gallery/preview.css`.
- [x] 3. Review against the gallery in Playwright, both themes.
- [x] 4. Promote: `data-table-header-sortable` (+ `-hover`, `-active`) into
      `DESIGN.md` frontmatter and a prose spec in § Data table. Delete proposal.

### Service (market-data)
- [x] 5. `backtests.ts`: `BACKTEST_TRADE_SORTS` whitelist (key → SQL expression),
      `BacktestTradeSort` / `BacktestSortDirection` types, `sort`/`direction` on
      `BacktestTradesPage`.
- [x] 6. `getBacktestTrades(db, id, offset, limit, query, sort, direction)` — stable
      total order (sort key, then `target.ordinal`, then `trade_ordinal`), payload
      column referenced only for payload sorts.
- [x] 7. `BacktestApi.trades` signature + `createBacktestApi` wiring.
- [x] 8. `server.ts`: parse/validate `sort` + `direction`, 400 on anything unknown.
- [x] 9. Unit tests: default SQL unchanged (payload guard holds), payload sort
      orders by the jsonb expression, invalid sort rejected, HTTP contract.

### App
- [x] 10. `api.ts`: `sort`/`direction` on `BacktesterTradesQuery`, sent as params,
      echoed back on `BacktesterTradesPage`.
- [x] 11. `BacktesterClient.tsx`: `tradeSort` state, offset reset on sort change,
      `SortableHeader` cell with `aria-sort` + a real `<button>`, sensible default
      direction per column type (text → asc, numbers/time → desc).
- [x] 12. `backtester.module.css`: `.sortHeader` states consuming the promoted
      tokens only. No new hex.
- [x] 13. Reset sort when a new run starts / the run is cleared.

### Verify
- [x] 14. `pnpm --filter market-data test` (service unit + HTTP tests).
- [x] 15. Playwright e2e: sort request contract, `aria-sort`, direction toggle,
      offset reset — `tests/e2e/backtester.spec.ts`.
- [x] 16. Playwright visual: app header vs gallery spec, both themes; grep gate for
      hardcoded colors; clean screenshots.
- [x] 17. `ARCHITECTURE.md` sync + review section below.

## Review

### What changed

**Server-side sort, whitelisted end to end.** The Trades ledger pages at 100 rows
on the server, so a client-only sort would have reordered the visible page and
called it the ledger. Instead `sort`/`direction` travel as query parameters from
the header click down to one `order by` in Postgres:

- `services/market-data/src/backtests.ts` — `BACKTEST_TRADE_SORTS` maps the 11
  column keys to fixed SQL expressions (`trade.symbol`, `trade.trade_ordinal`, and
  nine `trade.trade->>'…'` casts). Nothing outside that map can reach an
  `order by`. `getBacktestTrades` composes
  `<key> <dir> nulls last, target.ordinal asc, trade.trade_ordinal asc` — the
  trailing pair makes every ordering a *total* order, without which two trades
  holding the same net P&L could appear on both page 1 and page 2.
- The paging subquery still selects only the primary-key columns when no payload
  sort is asked for, so the default page emits the SQL it emitted before and the
  existing "no `trade.trade` in the paged subquery" guard still passes. When a
  payload sort is requested, a `row_number()` computed under the sort carries the
  order out to the outer payload join.
- `server.ts` validates both parameters and answers 400 on anything unknown — a
  sort the service quietly dropped would page the reader through the ledger in an
  order the screen is not showing.

**The header.** `SortableHeader` renders each `<th>` with `aria-sort` and a real
`<button>` filling the cell, so every column is operable by keyboard and announced
correctly. First click takes the column's natural direction — text ascending
(A→Z), numbers and timestamps descending, because nobody opens "Net P&L" looking
for the smallest loss — and a second click flips it. Changing the sort resets
`tradeOffset` to 0 (page 3 of "by date" is not page 3 of "by net P&L"), and
starting a new run clears the sort entirely.

**Design first.** The sortable header did not exist in the design system, so it
was proposed, drawn in `design/gallery/components/data-table.html` and promoted
into `design/DESIGN.md` as `data-table-header-sortable` before any app CSS was
written. It follows the universal state grammar: hover `--surface-2`, sorted
`--accent-soft` + `--text-strong` + a 40% accent hairline, focus `--focus-ring`.
The caret is a CSS triangle in `currentColor` — crisp at this size, no icon font —
laid out with `visibility` so sorting never reflows a column.

### Verification

- `services/market-data`: `tsc --noEmit` clean, 116 tests pass (2 new SQL/whitelist
  tests, HTTP contract extended for `sort`/`direction` and the two 400s).
- App: `tsc --noEmit` and eslint clean; 29/29 `tests/e2e/backtester.spec.ts` pass,
  including two new specs (server sort contract, offset reset, direction toggle,
  all 11 columns, reset on new run).
- Design parity: computed styles captured from the running app match the gallery
  exactly in **both** themes — th padding 0, button `8px 10px`, gap 6px, rest
  `--text-muted` with the caret hidden, hover `--surface-2` with the caret at
  0.45, sorted `--accent-soft` + inset 40% accent hairline + accent caret, and
  keyboard focus resolving to `#6a5fc1` (`--focus-ring`) with `:focus-visible`
  matching after Tab. Rubik renders (not a fallback face). Grep gate: no new
  hardcoded colors in `backtester.module.css` or `preview.css`. Screenshots
  deleted.

### Notes

- Sorting is per-run UI state, not persisted; a reload returns to run order.
- While a re-sort is in flight the rows are withheld exactly as they are during
  paging and search — the previous order is not a preview of the new one.
- The Symbols table was deliberately left alone: separate endpoint, its own status
  filter, and the ask was scoped to Trades.
