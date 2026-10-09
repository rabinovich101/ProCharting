# Financials view

A signed-in user opens a stock's financial statements over the chart from the details header's
Metrics menu. The view must read like TradingView's (design/DESIGN.md § Financials view), and it
must leave the chart exactly as it was on Back.

## Sub-features

- `financials-entry`: the details header's grid button is **Metrics**.
  - Stocks and depositary receipts get Financials live. Documents, ANALYSIS and ASSETS rows are
    unavailable.
  - Funds get Profile live, which opens the Profile shell; its two tabs are not built yet.
  - Crypto, forex, futures, commodities, bonds and indices get a disabled button titled "There
    are currently no metrics for this symbol".
  - Advanced view stays on the watchlist header.
- `financials-gates`: while the view is open:
  - the command bar's controls are hidden, and its dialogs (symbol search, sign-in) still open;
  - the rail and panes stay mounted, `visibility: hidden` and inert (the canvases keep their
    size);
  - the paint loop and chart hotkeys stop, and replay pauses;
  - Back to chart repaints.
- `financials-statements`: Income statement, Balance sheet and Cash flow, Annual and Quarterly.
  - The chart shows 7 periods per page with pagers. The table has a sticky header, a frozen label
    column and expandable rows.
  - YoY lines are coloured. Charted rows carry the series accent; in Quarterly they add "YoY
    growth".
  - SEC period names link to the filing index; TradingView periods are plain text.
  - Multi-class issuers' per-share rows carry the "TV" badge. ADR tables carry "USD · per ADR".
- `financials-states`: Loading skeleton, Preparing (202) and "Still preparing" with Retry after
  60 s, ready, the "No financials for this symbol" fact, Failed with Retry, and the signed-out
  card.

## How to get to it (user POV)

- Sign in, open `/?symbol=STOCK:AAPL` (or pick a stock), then click the grid button in the
  watchlist panel's details header (Metrics) → Financials.
- Back to chart is at the top right of the analysis area.

## Driving it with Playwright

Preconditions: `signInAsTestUser` plus the mocks in `tests/e2e/support/financials.ts`.
`/api/financials` answers from `tests/fixtures/financials/*-ready.json`, which Phase 1's real
normalizers built (`build-financials-fixtures.mts`). `/api/asset-details` carries `instrument`
for the Metrics gating.

- **Run:** `rtk pnpm --dir app/procharts exec playwright test tests/e2e/financials.spec.ts --trace on`
  (14 tests).
- **Entry and gates:** in `.wb-details`, click `Metrics`, then the `Financials` menuitem. Require:
  - the topbar `.fin-header` heading "Applied Optoelectronics, Inc.• Financials";
  - focus on `Back to chart`;
  - the `Financials sections` tabs, with Statements selected and Share disabled;
  - a hidden `Symbol search` button;
  - `.chart-stage canvas` with a non-zero width and `visibility: hidden`.

  Click `Back to chart` and require the canvas visible again.
- **Statements:** use the filing link on `2025` and the `Show Cost of goods sold breakdown`
  chevron. Then switch to `Quarterly` (columns "Q2 '26", "YoY growth") and to `Balance sheet`
  (no TTM column).
- **States:** a 202 followed by ready shows "Preparing financial data for AAOI" and then the
  table. A 503 shows an alert with Retry.
- **Proof:** the spec's assertions plus a screenshot of the view in both themes.

## App ↔ gallery parity

The approved design is `design/gallery/components/financials-statements.html` and
`financials-view.html`. Compare them with a throwaway spec (`tests/e2e/zz-*.tmp.spec.ts`, deleted
afterwards) that does the following:
- opens the view at a 1916×1038 viewport with a real stored document. AAPL's SEC and TradingView
  documents can be read from production with read-only psql
  (`public.financials_documents`);
- opens the gallery page over `file://` in a second tab of the same context;
- probes both with one structural `evaluate`: rects relative to the header's top-left corner,
  and computed styles.

Switch themes through the stored layout and a reload (Gotchas below), never by poking
`data-theme`. Expect differences only where the data differs (title width, the y-axis label
column, bar heights) and in the analysis-area width (1565 against 1566, the widget bar's own
width). For a second engine, open the gallery page in Selenium and compare its screenshot with
Playwright's.

## Gotchas

- **Theme.** Rewrite `theme` in `GUEST_LAYOUT_STORAGE_KEY` and `TEST_ACCOUNT_LAYOUT_STORAGE_KEY`,
  then reload.
- **Duplicate tabs.** The statement pills are tabs too: scope tab locators to the
  `Financials sections` navigation.
- **Disabled controls.** `aria-disabled` controls (the crypto Metrics button, the chart pagers)
  need `click({ force: true })` to prove that nothing happens.
- **What the mocks cannot prove.** They do not exercise `/api/financials` itself: its auth,
  admission and cache are covered by `npm run test:financials-route`. Live data needs a signed-in
  production session.
