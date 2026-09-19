# Watchlists

Users add and remove symbols in the chart's right panel and expect list contents and
panel layout to remain after a reload.

## Sub-features

- `watchlist-add`: add symbols without changing the charted market.
- `watchlist-duplicate`: prevent adding a listed symbol twice.
- `watchlist-remove`: remove a symbol from its row.
- `watchlist-persistence`: retain symbols, collapse state, width, and split after reload.

## How to get to it (user POV)

- Open `/` and use the watchlist in the right panel.
- Choose `Add symbol`; to remove a symbol, hover its row and use its remove control.
- Collapse a section or drag a panel divider to change the panel layout.

## Driving it with Playwright

Preconditions: the existing suites use `signInAsTestUser` and saved-watchlist fixtures.
Symbol-add tests use the bundled catalog and stub remote search responses.

- **Run:** `rtk pnpm --dir app/procharts exec playwright test tests/e2e/watchlist-add-symbol.spec.ts tests/e2e/watchlist-layout-persistence.spec.ts --trace on`.
- **Add:** click the button `Add symbol`, fill `Search symbols` with `MSFT`, and click
  the matching `.symbol-search-result`. Require a visible `.wb-row-name` of `MSFT`,
  one stored `STOCK:MSFT`, and an unchanged `Symbol search` button on the chart.
- **Duplicate:** search for `MSFT` again. The existing row is marked current; choosing it
  must leave only one stored occurrence.
- **Reload:** close the dialog with Escape and reload. Require the same single MSFT row.
- **Remove:** hover the MSFT row, click `Remove MSFT from Watchlist`, and require both
  the row and its stored symbol to disappear while the chart selection remains unchanged.
- **Layout:** click `.wb-section-row`, or drag `.wb-resizer` / `.wb-widgethandle` using
  their measured bounding boxes. Reload and verify collapse state or retained geometry.
- **Proof:** capture the action, visible rows, unchanged chart, and post-reload result.
  Use the suite's `watchlistSymbols` read as corroborating storage evidence.

## Gotchas

- `Add symbol` and `Symbol search` share a dialog but have different user outcomes.
- Remove controls appear on hover; assert their accessibility label after hovering.
- Browser-local persistence does not prove another device receives the update. For sync
  changes also inspect `watchlist-account-sync.spec.ts` and report its mocked boundary.
