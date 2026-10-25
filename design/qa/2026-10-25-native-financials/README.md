# TradingView phone web Financials: native design reference (2026-10-25)

This folder is the reference for Phase 7 waves 3, 5 and 6 (the native design, then the screens). It was captured from TradingView's phone web pages, not the iOS app.

**How it was captured**
- Playwright 1.60 Chromium, `devices['iPhone 13']` at a 402×874 viewport (the native review size, an iPhone 17 Pro), DPR 3, iPhone user agent, `isMobile`, `hasTouch`. Locale en-US, America/New_York timezone, logged out. A first pass at 390×844 measured the rules below; every capture in this folder is the 402 re-run, so a few x positions and widths in this text are 12px narrower than in the PNGs and JSON, which are authoritative.
- Each page was scrolled to the bottom in 500px wheel steps until its height stopped changing. The script then waited for loaders to clear, returned to the top, and waited for three things: chart ink, sane axis labels, and the period tables to reach their auto-scrolled end.
- Measurements were taken in the same session, before the screenshot.
- Requests to `accounts.google.com` were blocked. Without the block, a Google One Tap sign-in iframe covers the page. Nothing was signed into.
- No cookie or consent dialog appeared, only a "Cookies Policy" footer link, so there was nothing to decline.
- PNGs use `scale: 'css'`: 1 image px = 1 CSS px = 1 iOS pt, 402 px wide.
- The JSON files are measured with `getBoundingClientRect` and `getComputedStyle`.
  - Coordinates are CSS px in document space, so `y` includes the scroll.
  - Colours are `rgb()`.
  - Negative `x` inside a horizontal scroller is content scrolled off to the left. Each scroller records `scrollLeft`, `scrollWidth` and `clientWidth`.
- The scripts are not in the repo. They live in this session's scratchpad, which is temporary: `/private/tmp/claude-501/-Users-olegrabinovich-Documents-ooo-ProCharting--claude-worktrees-finnish-financial-page-phases-0ee299/16b902ac-5fd4-4c32-acc2-06cdbdd82fa9/scratchpad/capture.mjs` (pages, settling, screenshots), `/private/tmp/claude-501/-Users-olegrabinovich-Documents-ooo-ProCharting--claude-worktrees-finnish-financial-page-phases-0ee299/16b902ac-5fd4-4c32-acc2-06cdbdd82fa9/scratchpad/measure.js` (in-page measurement) and `/private/tmp/claude-501/-Users-olegrabinovich-Documents-ooo-ProCharting--claude-worktrees-finnish-financial-page-phases-0ee299/16b902ac-5fd4-4c32-acc2-06cdbdd82fa9/scratchpad/summarize.mjs` (text digest).

## Captures

All captures: 2026-10-25, 402×874 @3x, logged out. Each JSON is named like its PNG.

| File | URL | What it shows |
|---|---|---|
| `tv-symbol-aaoi.png` / `.json` | https://www.tradingview.com/symbols/NASDAQ-AAOI/ | Stock symbol page: app bar, breadcrumbs, name, exchange chip, quote, page tabs (Overview selected), price chart, key stats, upcoming earnings, company info, a Financials preview, news, ideas, FAQ. The PNG keeps the top 1400px (through the page tabs and the chart); the JSON covers the whole page |
| `tv-overview.png` / `.json` | …/NASDAQ-AAOI/financials-overview/ | Financials › Overview: key facts, about, ownership and summary donuts, capital structure, valuation, growth, segment donuts, revenue/earnings dot charts, dividends empty card, financial health |
| `tv-statements-income-annual.png` / `.json` (+ `-viewport-table.png`) | …/NASDAQ-AAOI/financials-income-statement/ | Statements › Income statement › Annual: chart, statement pills, Annual/Quarterly, sticky 200px label column with 2025 + TTM visible. The viewport shot shows the floating quote card and the table on screen |
| `tv-statements-income-quarterly.png` / `.json` (+ `-viewport-table.png`) | same URL, Quarterly radio clicked | Quarterly: 8 quarters in the chart with ‹ › pager, Q2 '26 + TTM in the table, "YoY growth" sublines |
| `tv-statements-balance-annual.png` / `.json` | …/financials-balance-sheet/ (pill href) | Balance sheet, Annual: 6 rows; the first 3 (Total assets, Total liabilities, Total equity) have chevrons |
| `tv-statements-cashflow-annual.png` / `.json` | …/financials-cash-flow/ (pill href) | Cash flow, Annual: 4 rows, all 56px |
| `tv-statistics-annual.png` / `.json` (+ `-viewport-table.png`) | …/financials-statistics-and-ratios/ | Statistics, Annual: an empty chart (AAOI P/E and P/CF are "—"), then a table with 6 sticky group titles and 2025 + Current |
| `tv-statistics-quarterly.png` / `.json` | same URL, Quarterly clicked | Statistics, Quarterly: Q2 '26 + Current |
| `tv-dividends-aaoi.png` / `.json` | …/NASDAQ-AAOI/financials-dividends/ | Dividends for a non-payer: full-page empty state |
| `tv-dividends-aapl.png` / `.json` (+ `-viewport-table.png`) | …/NASDAQ-AAPL/financials-dividends/ | Dividends for a payer: 4 key facts, bar + line chart, 3-row table, "Dividend payout history" table |
| `tv-earnings.png` / `.json` | …/NASDAQ-AAOI/financials-earnings/ | Earnings: 4 key facts, EPS and Revenue cards (Annual/Quarterly), bar charts with a hatched future, Reported/Estimate/Surprise tables |
| `tv-segments.png` / `.json` | …/NASDAQ-AAOI/financials-segments/ (the pill href; `financials-revenue/` redirects here) | Segments: By source and By country stacked bars, each with a table |
| `tv-spy-symbol.png` / `.json` | https://www.tradingview.com/symbols/AMEX-SPY/ | ETF symbol page (Overview tab): Price/NAV chart tabs, key stats, fund info, classification, Profile preview (sunburst, region, top 10). The PNG keeps the top 1400px; the JSON covers the whole page |
| `tv-spy-profile.png` / `.json` | …/AMEX-SPY/profile/ | ETF Profile: key stats, fund info, classification, returns table, "What's in the fund" sunburst + list, region map + list, top 10 holdings, dividends chart + payout history, AUM, fund flows, FAQ |
| `tv-spy-holdings.png` / `.json` | …/AMEX-SPY/holdings/ | ETF Holdings: "Fund composition", 10 rows (sticky symbol column), then the "Unlock more data" upsell |

### JSON keys (per file)
- **Header and quote.**
  - `header`: app bar items.
  - `symbolHeader.leaves`: every text, icon and logo between the app bar and the page tabs.
  - `compactQuoteBar`: the floating quote card, its style at scrollY 900, and opacity/translate per 25px of scroll.
- **Controls.**
  - `tablists[]`: page tabs, Financials pills, statement pills, square Annual/Quarterly tabs, chart tabs.
    - Each item records rect, font, box, pseudos, selected and href.
    - Each list also records its scroller, its gaps and its neighbour buttons.
  - `radiogroups[]`: the segmented Annual/Quarterly control.
- **Text blocks.**
  - `headings[]`: text ≥16px at weight ≥600.
  - `descriptions[]`
  - `keyFacts`: label/value pairs, columns and row pitch.
  - `statRows[]`: legend rows that carry values.
- **Charts.**
  - `domCharts[]`: div-based bar charts. Records columns, bars, stacks, circles, grid, scales, legend, lock, hatching and pager.
  - `charts[]`: canvas charts, with a `pixels` scan of runs, widths and colours at DPR 3.
  - `svgCharts[]`: donuts and the sunburst. `rings` holds the inner/outer radius per ray.
- **Tables and lists.**
  - `tables[]`: scroller, sticky column, sticky header, group titles, and every row. Each row records its flags, height, title font, chevron, accent, and its visible cells with value/change fonts and locks.
    - On statements and statistics pages, the period labels ("2025", "Q2 '26") are in `tables[].header.left`.
    - Only the date sublines ("Dec 2025") and "TTM"/"Current" are in `header.cells` with `visible: true`.
  - `holdings`: the ETF holdings rows.
- **States.**
  - `emptyStates[]`
  - `upsells[]`
  - `locks`: lock count, locked-range labels, tooltip.
- **Verification and fallback.**
  - `scrollStatesBefore/AfterScreenshot`: proves the PNG shows the same horizontal scroll positions as the JSON.
  - `outline[]`: a raw leaf list of the content band. Use it as a fallback for anything the structured keys miss.

## Phone layout rules, top to bottom

Global: white page (`rgb(255,255,255)`), system font (`-apple-system`), 20px side gutters, content width 350. Text colours:

| Use | Colour |
|---|---|
| Body | `rgb(0,0,0)` |
| Muted | `rgb(112,112,112)` |
| Link | `rgb(41,98,255)` |
| Positive | `rgb(8,153,129)` |
| Negative | `rgb(242,54,69)`, or `rgb(204,47,60)` for the quote change |

Hairlines are `rgb(242,242,242)` and borders `rgb(235,235,235)`. No page scrolls sideways: `scrollWidth` is 390 on every capture.

### Shared chrome (every symbol page)
1. **App bar**: 64px, sticky.
   - Menu 40×40 at x9.
   - Logo 36×28 at x57.
   - Search 40×40 at x188.
   - "Get started" 122×40 at x248: black, white text 16/500.
2. **Breadcrumbs** at y80: 14/400/18 in `rgb(112,112,112)`.
   - Dividers "/" in `rgb(235,235,235)`.
   - The current crumb is `rgb(184,184,184)`.
   - The row scrolls sideways.
3. **Name row** at y118: logo 56×56 (round) at x20, then the name 28/600/36 at x88, 282 wide, up to 2 lines.
4. **Listing chip** 302×34 at y206: ticker 16/400, an 18px exchange logo, the exchange name 16/400, an 18px primary-listing icon and a caret.
5. **Badges** at y248: two 34×34 rounded badges (market status, then the data-source badge).
6. **Quote.**
   - Price 32/700/40 at y303, then "USD" 16/400.
   - Change and % 20/600/24 in `rgb(204,47,60)` at y344.
   - "At close on Oct 23, 19:59 GMT-4" 16/400 in `rgb(140,140,140)` at y375.
7. **Page tabs** at y424 (y382 on ETFs): an underline tab row in a scroller 370 wide (padding 2/10).
   - Tabs are 16/600/24 black whether active or not, with padding-bottom 8 and a 24px gap.
   - Track: the scroller's `::before` is a 4px `rgb(242,242,242)` bar, radius 2, at top 30, spanning 350.
   - Active tab: a 4px `rgb(26,26,26)` bar, rounded, the width of the tab text, drawn over the track (pixels at y452–455).
   - The row scrolls sideways and has no "More".
   - Stock tabs: Overview | Financials | Filings | News | Community | Technicals | Forecasts | Seasonals | Options | ETFs | Bonds.
   - ETF tabs: Overview | Profile | Holdings | News | Community | Technicals | Seasonals | Options.
8. **Floating quote card**, on scroll.
   - It fades and slides in between scrollY 250 and 325 (opacity 0→1, translateY −72→0).
   - It pins at client y72, 8 below the app bar.
   - Box: 350×48, radius 36, `rgba(255,255,255,0.6)` with `backdrop-filter: blur(6px)`, 1px `rgb(235,235,235)` border.
   - Contents: ticker 14/600 over price 14/600 + "USD" 12/400 + change 14/600 red. On the right, "See on Supercharts" is a 28×28 black circle.

### Financials, shared header (all six pages)
1. **"Fundamentals and stats"**: 24/600/32. The block is 390×88 with padding 32/20/24.
2. **Pill row** at y544.
   - A round search button comes first: 34×34, white, 1px `rgb(235,235,235)` border, radius 17, 28px icon.
   - Then a sideways scroller, 335 wide, padding 4/20, holding 7 pills:
     - Each pill is 34 tall, radius 17, padding 0/15, text 16/400/24, gap 8.
     - Active: `rgb(26,26,26)` fill, white text.
     - Inactive: `rgb(242,242,242)` fill, black text.
   - The row auto-scrolls the active pill into view (scrollLeft: Statistics 150, Estimates 259, Dividends 369, Earnings and Segments 473).
3. **Page intro** (every page except Overview), 32 below the pills.
   - h1 16/600/24.
   - Then a summary 16/400/24 clamped to 3 lines (72px).
   - "Show more" 16/600 `rgb(41,98,255)` sits at the right end of line 3 on a white backing.

### Overview (`tv-overview`)
1. **"Key facts".**
   - Section title 20/600/24 at y610.
   - One column of 8 facts, pitch 62:
     - Label 14/600/18. Labels that link carry a chevron.
     - Value 18/400/28, with the unit "USD" at 11/400.
   - The website value has an 18px external icon.
2. **"About"** 16/600. The text is 16/400/24, clamped to 3 lines, with "Show more".
3. **"Ownership"** card.
   - Title 16/600 + 18px info icon in `rgb(184,184,184)`.
   - Donut 160×160, centred, ring radius 56–80 (24 thick). The centre value is 16/400.
   - Legend rows, pitch 24:
     - Marker 8×8, radius 4.
     - Label 13/400.
     - Value 13/600, right-aligned, "80.53 M (94.85%)".
4. **"Capital structure"**: a 3-column waterfall (columns 116.7 wide, bars 40), then 4 value rows, pitch 24. "Enterprise value" is 13/600.
5. **Section pattern** (Valuation, Growth and Profitability, Segment revenue, Earnings, Dividends, Financial health).
   - Title 20/600/24 + a 6×11 chevron (a link).
   - Description 14/400/18, 8 below.
   - About 49px between sections.
   - About 34px between cards.
6. **Card pattern.**
   - Title 16/600/24 + info icon on the left. It wraps to 2 lines at 203 wide when tabs share the row.
   - Square tabs on the right (x223–370):
     - "Annual" and "Quarterly", 28 tall, radius 6, padding 0/8, gap 4, text 14/18.
     - Active: `rgb(242,242,242)` fill, weight 600.
     - Inactive: no fill, weight 400.
   - Chart plot: 129 tall, 5 grid lines 32.5 apart, 1px `rgb(242,242,242)`.
   - Axis labels 11/400/16. The zero label is 11/700.
   - Legend under the chart, centred and wrapping: marker 8×8 round, label 12/400/16 `rgb(112,112,112)`, 28px between items.
7. **Summary** (Valuation): a donut ring 48–80 on a `rgb(242,242,242)` track, centre 16/400, inline legend, then P/E and P/S value rows, pitch 24.
8. **Valuation ratios**: canvas line chart 306×145, right axis 28 wide.
9. **Performance**: a left % axis 33 wide and a right value axis 60 wide.
   - Bars 13.2 wide in pairs: revenue `rgb(68,138,255)`, net income `rgb(77,208,225)`.
   - Corners: 2px on the top when positive, 2px on the bottom when negative.
   - A net margin line on canvas in `rgb(245,127,23)`.
10. **Revenue to profit conversion**: waterfall, 5 columns 54.8 wide, bars 40.
    - Revenue `rgb(36,178,155)`.
    - Costs `rgb(255,64,129)`.
    - Profits `rgb(49,121,245)`.
    - X labels 11px, wrapping to 64 tall.
11. **Segment revenue**: two cards, "By source/business" and "By country".
    - "Period : 2025" sits on the right: 13/400 muted label, black value.
    - Donut 160, ring 56–80.
    - Legend centred and wrapping.
12. **Earnings**: Revenue and Earnings dot charts, columns about 56 wide.
    - Dots are 16×16.
    - Actual: filled `rgb(36,178,155)` on a beat, `rgb(247,82,95)` on a miss.
    - Estimate: a hollow circle with a 1px `rgb(112,112,112)` outline.
    - The Earnings card shows "Next : Feb 25, 2027" (13/400) under its title.
13. **Dividends empty card**: 350×138, `rgb(249,249,249)`, radius 12, padding 12/12/16.
    - Icon about 35×33.
    - "No dividends" 14/600.
    - "AAOI has never paid dividends and has no current plans to do so." 14/400 muted.
14. **Financial health.**
    - Debt level: 3 bars a year, 11.7 wide: debt `rgb(240,98,146)`, FCF `rgb(0,188,212)`, cash `rgb(91,156,246)`.
    - Financial position: 2 columns, bars 62.3 wide: assets `rgb(68,138,255)`, liabilities `rgb(38,198,218)`.
15. **Footer** at y5369.

### Statements (`tv-statements-*`)
1. **Intro.** On Income statement it is 2 lines plus the summary.
2. **Chart** 350×202 at y762.
   - Plot 273×129, right axis 61 wide 12/400/17, x labels 12/400/17. On Quarterly the labels are two lines ("Q4 / '24").
   - Locked history: a box 78 wide at the left of the plot reading "Locked" beside an 18px lock icon, 12/400 muted, labelled "2010 – 2020" below.
   - Annual: 7 columns 39 wide, 5 bars a year about 4.2 wide in the series colours:
     - Total revenue `rgb(68,138,255)`
     - Gross profit `rgb(77,208,225)`
     - Operating income `rgb(245,127,23)`
     - Pretax income `rgb(179,136,255)`
     - Net income `rgb(251,192,45)`
   - Quarterly: columns 41.8 wide, bars 4.7. The plot scrolls sideways (auto-scrolled to the end) and has ‹ › pager buttons: 28×28 circles with a 1px `rgb(235,235,235)` border, at the plot's left edge (x20) and right edge.
   - Legend under the chart, wrapping to 2 rows.
3. **Statement pills** at y992: Income statement, Balance sheet, Cash flow. Same style as the Financials pills, sideways scroll (max 66).
4. **Annual/Quarterly segmented control**, 16 below the pills.
   - Track 185×34, `rgb(242,242,242)`, radius 8, padding 3.
   - Options 88×28, radius 5, text 14/500.
   - Active: white with shadow `rgb(235,235,235) 0 0 6px`.
   - Inactive: text `rgb(70,70,70)`.
5. **Table** (scroller 390 wide, auto-scrolled to the end).
   - **Header** row, 48px. It is sticky: `position: sticky; top: 124px`, under the floating card.
     - 34×34 search button, then "Metrics" 14/400 muted over "Currency: USD" 14/400 black.
     - Period header "2025" 14/400 muted with an 18px document icon, then "Dec 2025" 12/400 muted below. "TTM" is right-aligned.
   - **Label column**: sticky, 200 wide, padding-left 20. Its right edge carries a 5px shadow, `rgb(235,235,235) 0 0 6px`.
     - Labels 14/400/18 black, truncated with "…".
     - Expandable rows: a 22×22 chevron at x12, and the label shifts to x36.
   - **Value columns**: 80 wide, stride 96. Values are right-aligned 14/400/18.
   - **Visible periods**: exactly 2, at x194–274 and x290–370.
     - Income statement and Cash flow: last FY + TTM (Quarterly: Q2 '26 + TTM).
     - Balance sheet has no TTM column; it shows the last two FYs (2024 + 2025).
   - **Row heights**: 40, or 56 for `withChange` rows. Those rows add a YoY % line 13/400 under the value, green or red.
     - Quarterly also adds "YoY growth", 13/400 italic, under the label.
   - **Highlighted rows** are the series plotted in the chart.
     - Fill `rgb(227,239,253)` across the whole row.
     - A 4px left accent: `inset 4px 0 0` box-shadow in the series colour.
     - A 1px white separator. Plain rows use a 1px `rgb(242,242,242)` bottom border.
   - **Rows.** Income: 24 rows (15 at 40px, 9 at 56px). Balance: 6. Cash flow: 4.
   - **Locked cells**: a 28×28 lock button with an 18px icon, 11 of 17 cells a row (Annual) or 24 of 33 (Quarterly).

### Statistics (`tv-statistics-*`)
1. Intro "Key financial stats and ratios".
2. A "Statistics" row: 16/600 on the left, the segmented control on the right (x185–370).
3. Chart: P/E `rgb(68,138,255)` and P/CF `rgb(77,208,225)`. It is empty for AAOI: grid, lock box (100 wide) and legend only.
4. Table.
   - The header row has no search button: "Metrics / Currency: USD", then "2025 / Dec 2025", then "Current".
   - Group titles are sticky, 16/700/22, padding 9/20, 40 tall: Key stats, Valuation ratios, Profitability ratios, Liquidity ratios, Solvency ratios, Per share metrics.
   - 43 rows (Annual) or 40 (Quarterly), all 40px. P/E and P/CF are highlighted.

### Dividends (`tv-dividends-*`)
- **Non-payer (AAOI)**: a full-page empty state with no chart and no table.
  - Illustration 99×94, centred, at y712.
  - "No dividends" 18/600/24, centred, at y836.
  - "AAOI has never paid dividends and has no current plans to do so." 16/400/24, centred.
- **Payer (AAPL).**
  1. Intro.
  2. 4 key facts, pitch 62: Last ex-dividend date, Last payment date, Dividend amount, Dividend yield TTM.
  3. Chart 350×186.
     - Bars 18.5 wide in `rgb(68,138,255)`, plus a yield line on canvas in `rgb(77,208,225)`.
     - Axes on both sides: % on the left, amount on the right.
     - Lock box 73 wide, "2006 – 2020".
  4. A 3-row table: Dividends per share (FY) and Dividend yield (FY) % highlighted, then Payout ratio. Showing 2024 + 2025.
  5. "Dividend payout history": heading 16/600, padding 9/0/9/20.
     - A grid table with rows of 40.
     - The ex-date column is sticky at 116.8. The other columns are 100.8 wide: Record date, Payment date, Amount, Frequency.
     - It starts at scrollLeft 0; Amount and Frequency are off to the right.
     - Newest first.

### Earnings (`tv-earnings`)
1. Intro "EPS and revenue snapshot".
2. Key facts: "Next report date ≈ Nov 5, 2026", "Report period Q3 2026", "EPS estimate 0.14 USD", "Revenue estimate 268.11 M USD".
3. **EPS card**: title 16/600 + segmented control. Chart 350×186:
   - Columns 45.7 wide, each with a pair of bars 13.5 wide. Reported `rgb(49,121,245)`, Estimate `rgb(235,235,235)`; the Estimate legend marker is `rgb(168,168,168)`.
   - Future periods sit on a hatched layer: `repeating-linear-gradient(-45deg, transparent 0 6px, rgb(242,242,242) 6px 7px)`.
   - ‹ › pager. Lock "2017 – 2020".
   - Below it a 3-row table: Reported and Estimate highlighted, Surprise plain. Showing 2027 + 2028, where Reported is "—".
4. **Revenue card**: the same, with Reported in `rgb(255,152,0)`.

### Segments (`tv-segments`)
1. Intro "Top segments and regional performance".
2. **"By source"**: a full-width title, padding 0/20.
   - Stacked bar chart, columns 40.1 wide, stacks 24.1 wide, top corners 2px. Series colours in order:
     1. `rgb(68,138,255)`
     2. `rgb(77,208,225)`
     3. `rgb(245,127,23)`
     4. `rgb(179,136,255)`
     5. `rgb(251,192,45)`
   - Lock box 80 wide.
   - A table with every row highlighted, showing 2024 + 2025.
3. **"By country"**: the same, 3 series.

### ETF Overview and Profile (`tv-spy-symbol`, `tv-spy-profile`)
- **Section titles** are 24/600/32. Most are h2; "Fund info" is the page's h1.
- **Price/NAV chart tabs** (symbol page only): round pills 34 tall.
- **Key stats.**
  - One column, pitch 70.
  - Label 16/400 + 18px info icon. Value 16/600/24 + unit.
  - AUM, Fund flows (1Y), Dividend yield, Discount/Premium to NAV, Shares outstanding, Expense ratio.
- **Fund info** and **Classification** use the same pair style, pitch 70.
  - Identifier rows add a copy icon.
  - The description paragraph is 18/400/28 with "Show more".
- **Returns** (Profile): a table with a 200px sticky first column ("Price performance", "NAV total return").
  - Period columns 144 wide: 1 month, 3 months, YTD, 1 year, 3 years, …
  - Header 14/400 muted; values 14/400, green or red; rows 41.
- **"What's in the fund"** + "As of October 21, 2026" (16/400).
  - Sunburst 200×200: inner ring radius 62.5–81.5 (pale tints such as `rgb(255,224,178)`), outer ring 82–100 (`rgb(255,145,0)`, `rgb(124,77,255)`).
  - Centre label "Exposure type" 12/600. Arc labels 10/400 outside the ring.
  - Then a list: group rows 14/600 (Stocks 99.71 %) with an 8px dot; sector rows 14/400, value right-aligned, pitch 40.
- **"Breakdown by region"**: a map SVG 350×141 (`rgb(106,27,154)`, `rgb(206,147,216)`, `rgb(235,235,235)`), then region rows, pitch 40.
- **"Top 10 holdings"** (16/600).
  - Header "Symbol / Weight" 14/400 muted.
  - Rows pitch 49: logo 24 (a real image; a letter avatar sits behind it as fallback), name 14/400, ticker chip, weight 14/400 right-aligned.
  - Ticker chip: 12/600, `rgb(242,242,242)`, radius 6, padding 4/8.
  - Then a purple progress bar with "Top 10 weight 37.83%" (the value in `rgb(149,117,205)`), "505 total holdings" 14/500, and "See all holdings ›" 16/600 link.
- **Dividends** (Profile): a bar chart, columns 44, bars 25.4, `rgb(68,138,255)`, with x labels "Mar / '25". Then the payout history table, as on AAPL.
- **AUM** and **Fund Flows** are canvas charts, not DOM.
  - The pane is 278×240 (AUM) or 304×240 (flows), with a 72px price-axis canvas and a 28px time-axis canvas.
  - Flows bars are 12 wide, stride 13: green `rgb(8,152,128)` and red `rgb(240,48,64)`.
  - In `tv-spy-profile.json`, the `hScale`, `vScale` and `legend` entries on the Fund Flows canvas belong to the Dividends card above it. Use `pixels` for these charts.

### ETF Holdings (`tv-spy-holdings`)
1. **"Fund composition"** 24/600, then "As of October 21, 2026" 16/400.
2. **Table**, scroller 390 wide (max scrollLeft 190).
   - The Symbol column is sticky, 160 wide, white. It holds a 24px logo + ticker chip. The company name is `display: none` at this width.
   - Columns: Weight % (sorted, 14/500 black, with a ↓ 18px sort icon), Shares, Market value (with "USD" 10/400). Other headers are 14/400 muted.
   - Rows are 40 + a 1px `rgb(242,242,242)` border (pitch 41).
   - About 1.4 columns beyond Symbol are visible.
3. **Logged out**: 10 rows, and the 10th fades out.
4. **Upsell**:
   - Crown illustration 97×91.
   - "Get deeper insights with ETF data" 24/700/28, centred.
   - Copy 16/400/24.
   - "Unlock more data" button 350×48, black, white 16/500.

## Surprises
1. **There are 7 Financials pills, not 6.** Estimates (`financials-estimates/`) sits between Statistics and Dividends.
2. **The page tab is "Filings"**, href `/documents/`, not "Documents".
3. **The Segments pill URL is `financials-segments/`.** `financials-revenue/` lands there with HTTP 200.
4. **ETFs have no Financials tab.** `/symbols/AMEX-SPY/financials-overview/` returns 404.
5. **Locks when logged out.**

   | Where | Locked range | Locked cells |
   |---|---|---|
   | Annual charts and tables | 2010 – 2020 | 11 of 16–17 per row |
   | Quarterly | Q3 '18 – Q2 '24 | 24 of 33 per row |
   | AAPL dividends | 2006 – 2020 | 15 of 20 |
   | Earnings | 2017 – 2020 | — |
   | Estimates | almost all cells | — |

   - Lock tooltips read "Upgrade to get full access to financial data", or "…forecast data" on Estimates.
   - The visible two periods are never locked.
6. **Every period table opens scrolled to its right end**, so the newest periods show first.
   - The exceptions are payout history and Returns, which start at scrollLeft 0 (newest first by row).
   - On Earnings, the table's right end holds estimate years (2027, 2028), so Reported shows "—".
7. **Responsive state differs between early and settled loads.**
   - About 4s after domcontentloaded, the pill row on Statements, Earnings and Dividends was clipped at 261px. It had a hidden "More" pill and a 34×34 icon button at x336.
   - The Earnings Quarterly radio carried a `disabled` class, and all four Earnings key facts read "—".
   - After settling, every page had the 335px scrolling pill row, Quarterly was enabled, and the facts were filled.
   - Design from the settled state, as the PNGs and JSON show.
8. **"Next" dates differ by mode, and that is consistent.** The Overview Earnings card says "Next: Feb 25, 2027" in Annual mode, which is the next annual report. In Quarterly mode it says "Nov 5, 2026" (`earningsCardQuarterlyProbe` in `tv-overview.json`), matching the Earnings page and the symbol page.
9. **The Holdings "As of" date moves between loads.** It read October 22, 2026 in an earlier load today and October 21, 2026 in the capture. todo.md has October 15.
10. **The AAOI Statistics chart is blank.** Both plotted series (P/E, P/CF) are "—" because earnings and cash flow are negative. Only the grid, the lock box and the legend draw.
11. **The two dividends empty states differ.** The Overview has a compact grey card (14px type, 35px icon); the Dividends page has a full-page centred illustration (18/16px type, 99px art). The copy is the same.
12. **Financials charts are DOM divs, not canvas.** Bars, stacks and dots are divs. Only the line overlays (P/S, net margin, dividend yield) and the Estimates chart use canvas, as do AUM/flows on ETFs.
13. **The statement table header and the statistics group titles are sticky.** The header sticks at 124px. A native table needs a pinned header under the floating quote card.
14. **The holdings company name is hidden at 390px.** Only logo + ticker show. Top 10 on Profile does show names.
15. **No consent banner was shown.** A Google One Tap iframe ("Über Google in TradingView anmelden") overlays logged-out pages unless `accounts.google.com` is blocked.
