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
  - Shift+Tab onto a row control under the stuck header scrolls it clear of the header (WCAG
    2.4.11, Statements chevrons and Statistics Show definition buttons). Shift+Tab onto the
    header's own period links does not scroll vertically.
  - Tab and Shift+Tab along the header's filing links keep each focused link in view and clear of
    the frozen label column, ring included, at 1280 and 1100 wide. At 1100 Chromium centres a
    link under the label cell, so that width is the one that catches a bad sideways scroll. A
    mouse press on a link part under the column does not scroll.
  - YoY lines are coloured. Charted rows carry the series accent; in Quarterly they add "YoY
    growth".
  - SEC period names link to the filing index; TradingView periods are plain text over the
    month-anchored period end (TSM: "2025" / "Dec 2025"). TTM has no date line.
  - Multi-class issuers' per-share rows carry the "TV" badge. ADR tables carry "USD · per ADR".
- `financials-overview` (the tab the view opens on): Key facts with "Price as of {date}" in its
  head (absent on a TradingView capture close), "Not available yet" for Founded, CEO, Website and
  About, and Employees (FY) printed as TradingView prints it ("166 K", not "166.00 K"); Ownership
  and Summary donuts; Capital structure and Revenue to profit waterfalls; Valuation ratios,
  Performance, Debt level and Financial position cards with Annual/Quarterly toggles (a mode
  without data disabled); Earnings dot plots (Annual disabled); Dividends summary and history, or
  the non-payer quiet card; card and section unavailable lines, including the split-window line on
  Valuation ratios (MNST) and Dividend history; the Segment revenue placeholder.
- `financials-statistics`: six groups, Annual (37 rows) and Quarterly (34), the Current column
  over its price date (spoken "Price as of"), the guard note rows (KO: "Current uses Q1 '26, the
  latest quarter in SEC filings."; MNST: the 2-for-1 split note over empty share-based cells,
  wrapped to two lines), the P/E and P/CF chart without a unit, "TV" badges on the Current-only
  rows and on multi-class per-class rows, Number of employees and Number of shareholders with
  trailing zeros dropped ("166 K", "65.9 K"), the Show definition sheet (Close, or an Esc no other control took, returns focus
  from inside the sheet; focusing a control hidden under it closes it; a click on its own text at
  full width keeps it open), the TradingView table
  with "USD · per ADR" for a company without SEC statements (TSM), the price rows empty when the
  prices section is not ready.
- `financials-states`: Loading skeleton, Preparing (202) and "Still preparing" with Retry after
  60 s, ready, the "No financials for this symbol" fact, Failed with Retry (a poll that fails
  after a ready answer keeps the page), and the signed-out card. Overview and Statistics show per-source loading while TradingView or prices is pending and
  the hook polls (at most 12 ready answers).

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
  (15 tests), then `financials-statistics.spec.ts` (12) and `financials-overview.spec.ts` (13), one
  at a time (the e2e server port is fixed).
- **Clock:** the Phase 3 specs call `installFinancialsFixtureClock(page)`. Without it, a week after
  the fixtures' latest close the settled close is dropped and the price cells read "—".
- **Entry and gates:** in `.wb-details`, click `Metrics`, then the `Financials` menuitem. Require:
  - the topbar `.fin-header` heading "Applied Optoelectronics, Inc.• Financials";
  - focus on `Back to chart`;
  - the `Financials sections` tabs, with Overview selected and Share disabled;
  - a hidden `Symbol search` button;
  - `.chart-stage canvas` with a non-zero width and `visibility: hidden`.

  Click `Back to chart` and require the canvas visible again.
- **Statements:** select the `Statements` tab first (the view opens on Overview). Use the filing
  link on `2025` and the `Show Cost of goods sold breakdown` chevron. Then switch to `Quarterly` (columns "Q2 '26", "YoY growth") and to `Balance sheet`
  (no TTM column).
- **Focus under the sticky header:** `shiftTabOntoCoveredControl` (support file) scrolls a row
  control wholly under the stuck header, focuses the next one with `preventScroll`, and presses the
  real Shift+Tab. Never `locator.focus()` or `click()` the target: Playwright's own scroll would
  hide the bug.
- **Focus under the frozen label column:** focus the newest filing link with `preventScroll`,
  then press the real Shift+Tab to the oldest and Tab back. On each link, check
  `toBeInViewport()` and `readGapRightOfLabelColumn` ≥ 2 (support file), and check that head and
  body `scrollLeft` match.
- **States:** a 202 followed by ready shows "Preparing financial data for AAOI" and then the
  table. A 503 shows an alert with Retry.
- **Cash (SEC content revision 3):** NVDA's fixture counts its marketable equity securities, as
  TradingView does.
  - Statements → Balance sheet: click `Show Total assets breakdown`, then `Show Total current
    assets breakdown`. "Cash and short term investments" reads 62.56 B for 2026 and 99.37 B for
    Q2 '27.
  - Statistics: "Cash per share" reads 2.55 for 2026 and 4.09 for Current.
  - Overview: the Debt level and coverage chart's `img` name lists "Cash & equivalents 62.56 B USD"
    for 2026.
  - Quarterly book-value rows stay "—" outside Q4: NVDA's 10-Qs have no share count in
    companyfacts.
- **Proof:** the spec's assertions plus a screenshot of the view in both themes.

## App ↔ gallery parity

The approved design is `design/gallery/components/financials-statements.html`,
`financials-overview.html`, `financials-statistics.html`, `financials-charts.html` and
`financials-view.html`. Cover every drawn specimen in both themes, not only the default view. Compare them with a throwaway spec (`tests/e2e/zz-*.tmp.spec.ts`, deleted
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
