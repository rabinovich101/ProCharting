# Scanner Design QA

## Reference

- TradingView Stock Screener desktop at 1440 × 900.
- TradingView filter catalog, Market data category, and Price preset states.
- TradingView responsive screener at a 390px mobile viewport.

## Visual comparison

- Desktop reference and implementation were composited side by side at the same width. Both use a white canvas, compact title/universe hierarchy, shallow filter rows, anchored white filter menu, sticky table header, dense rows, muted dividers, and green/red market values.
- ProCharting intentionally retains its brand, four provider-backed asset types, saved presets, and normalized columns instead of copying TradingView branding or unsupported fundamentals.
- Mobile comparison confirms the page fits the viewport, asset controls remain touch-accessible, the filter editor fits inside the viewport, and the dense result table scrolls horizontally without expanding the document.

## Interaction checks

- Stocks are selected by default and every asset type can be combined.
- Filter discovery search narrows the catalog.
- Numeric and text filters can be added, edited, removed, and reset.
- Price exposes the captured TradingView-style quick presets plus manual condition/value setup.
- Active filters are visible as removable chips and survive saved-preset reload.
- Sorting, pagination, refresh, provider warnings, empty/error states, preset sync, and row-to-chart navigation remain usable.

## Accessibility and runtime

- Dialogs, searches, filter controls, sort headers, preset controls, rows, and pagination expose accessible names and states.
- Focused and full Playwright coverage passed at desktop and mobile sizes.
- Production build and TypeScript validation passed.

final result: passed
