# TradingView-exact OHLC legend + right-click status-line menu

## Goal
Make the OHLC legend in `TEST/binance-chart-test` look and size **exactly** like TradingView,
and add the same right-click context menu on the legend with the same working toggles.

## TradingView spec (measured live on tradingview.com)

### Legend
- Position: absolute, 4px from pane top/left. No background pill, no border, no shadow — plain text on chart.
- Font: `13px`, weight 400, family `-apple-system, "system-ui", "Trebuchet MS", Roboto, Ubuntu, sans-serif` (NOT mono).
- First line: `[status dot] Symbol 16px · timeframe` then OHLC values on the SAME line (13px).
- Each field: letter `O/H/L/C` in muted text color + value in bar-direction color
  (TV: `#089981` up / `#F23645` down → we use the app's candle palette colors, theme-aware).
- Bar change: `+8.50 (+2.63%)` (close−open, direction color), 6px between fields.
- Optional inline `Vol 62.97 M` item (direction-colored, compact format) — off by default.
- Optional `Last day change values` item `+11.36 (+3.53%)` (vs previous UTC day close) — off by default.
- Buy/Sell buttons below the legend (34px tall): SELL `#F23645`, BUY `#2962FF`, price + label, spread between.

### Right-click menu (on the legend)
- Opens at cursor. White/surface bg, 6px radius, shadow `0 2px 4px rgba(0,0,0,.2)`.
- Rows 32px tall, 14px font. Check icon cell on left (~32px). Unchecked = empty cell (same indent).
- Separators: 13px (1px line + 6px vertical padding).
- Items (per captured reference menu `tv-legend-menu-reference.png`): Symbol title / Chart values /
  Bar change values / Volume / Last day change values ─ Show Buy/Sell buttons ─ Indicator titles /
  Indicator inputs / Indicator values ─ Settings… (gear icon).
- Click on a toggle: applies immediately and menu CLOSES (verified live).
- Settings… → opens chart settings dialog on the Status line tab.
- Closes on outside click / Escape.

## Files touched
- `TEST/binance-chart-test/app/page.tsx` — legend render, context menu, settings state, indicator legend toggles
- `TEST/binance-chart-test/app/globals.css` — TV-exact legend/menu/button styles
- `TEST/binance-chart-test/tests/e2e/signed-out-auth.spec.ts` — legend assertion updated to new markup
- `ARCHITECTURE.md` — legend/menu section updated

## Checklist
- [x] 1. Extend `ChartSettingsState` + `DEFAULT_CHART_SETTINGS` (new keys: showSymbolTitle,
       showBarChangeValues, showVolumeValue, showLastDayChange, showBuySellButtons,
       showIndicatorLegendTitles, showIndicatorLegendInputs). Saved-layout apply already merges
       `{ ...DEFAULT_CHART_SETTINGS, ...layout.chartSettings }` (page.tsx:20161). The separate
       "Open market status" key was dropped: the captured TV reference menu has no such row, so the
       status dot is part of the Symbol title.
- [x] 2. Rewrite `renderInstrumentLegend` to TV structure/style (13px system font, no pill,
       direction-colored values, Vol + day-change items, market dot, symbol title).
- [x] 3. `getPaneLegendSnapshot`: add day-change (vs previous UTC day close) computation.
- [x] 4. Buy/Sell buttons overlay under legend (TV style, last close price, opens broker dialog).
- [x] 5. Legend context menu component (portal, TV metrics, working toggles, Settings… opens
       settings dialog at Status line tab, outside-click/Escape close, viewport clamping).
- [x] 6. `onContextMenu` on legend overlay (pointer-events: auto, user-select: none).
- [x] 7. Indicator legend rows: honor titles/inputs/values toggles (values-only / title-only /
       hidden combinations); reflow top position when Buy/Sell buttons hidden.
- [x] 8. Settings dialog Status tab: full TV-parity toggle list.
- [x] 9. Typecheck pass (`npx tsc --noEmit` clean).
- [x] 10. Playwright visual test: legend vs TV, menu open, each toggle, Settings…, Buy/Sell,
        dark+light themes. Screenshots reviewed.
- [x] 11. Cleanup test artifacts (screenshots), update ARCHITECTURE.md.

## Review

### What changed
- `page.tsx`
  - `ChartSettingsState` + `DEFAULT_CHART_SETTINGS`: 7 new toggles (defaults match TV: Volume and
    Last day change off, everything else on).
  - `legendMenu` state + document pointerdown/Escape close effect (same pattern as the scale
    settings menu).
  - `getIndicatorLegendParts` helper splits indicator name into title + inputs suffix so the
    titles/inputs toggles work independently; `getIndicatorLegendName` untouched for other callers.
  - `getPaneLegendSnapshot` now also returns `legendDayChange`/`legendDayChangePercent` (legend
    candle close vs the close of the last candle before that candle's UTC day; candle.time is ms).
  - `renderInstrumentLegend` rewritten: status dot, 16px symbol title, 13px OHLC letters+values
    (direction colors from `PALETTES[theme]`), bar change, optional Vol + day-change items,
    `onContextMenu` opens the menu at cursor, Buy/Sell outline buttons (latest close, `0.00`
    spread, click opens the existing broker dialog via `setHeaderPanel('trade')`).
  - `renderLegendContextMenu`: portal to `.chart-terminal`, TV menu metrics, 9 `menuitemcheckbox`
    toggles + `Settings…` (gear icon) which opens the settings dialog on the Status tab. Toggles
    apply immediately and close the menu, exactly like TV.
  - Indicator legend: gate changed to "any of titles/inputs/values on"; rows render title (title
    and/or inputs per toggles) and values (values toggle) independently, row hidden when all off;
    price-pane overlay top reflows (64/28/44/8px) based on legend line + Buy/Sell visibility.
  - Settings dialog Status tab now lists all 9 toggles in TV-parity order.
- `globals.css`
  - `.instrument-legend-*` rewritten: no pill, 4px inset, 13px system font, `pointer-events: auto`,
    `user-select: none`; old light-theme pill override and `-symbol`/`.positive/.negative` rules
    removed.
  - New `.buy-sell-*` styles (65×34 outline buttons, SELL `#f23645`, BUY `#2962ff`).
  - New `.legend-context-menu*` styles (213px min-width, 32px rows, 32px check cell, separators),
    `z-index: 95` so the menu never slides under the topbar (z 90).
  - Mobile media query updated for the pill-less legend.
- `tests/e2e/signed-out-auth.spec.ts`: legend assertion updated (`.instrument-legend-symbol` →
  `.instrument-legend-title`, text `BTC/USDT· 1m`).

### Verification
- `npx tsc --noEmit` — clean.
- Playwright against `next dev`: legend renders TV-exact (screenshot compared with live TV
  capture); right-click opens the menu at the cursor with correct default checks; every toggle
  applies immediately and closes the menu (Volume, Last day change, Buy/Sell off→indicator overlay
  reflows to 28px, Symbol title off, Indicator values off, titles+inputs off → rows hidden);
  `Settings…` opens the dialog on the Status tab with all 9 toggles; BUY opens the broker dialog;
  hover over historical candles updates OHLC/change while Buy/Sell prices stay at latest close;
  dark + light themes verified by screenshot; menu renders above the topbar.
- `npx playwright test -g "lowercase minute timeframe"` — 1 passed.
- Console clean during all interactions (only the pre-existing external gtag network error).
