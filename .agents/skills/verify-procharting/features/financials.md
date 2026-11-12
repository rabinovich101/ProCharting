# Financials view

A signed-in user opens a stock's financial statements over the chart from the details header's
Metrics menu. The view must read like TradingView's (design/DESIGN.md § Financials view), and it
must leave the chart exactly as it was on Back.

## Sub-features

- `financials-entry`: the details header's grid button is **Metrics**.
  - Stocks and depositary receipts get Financials live. Filings, ANALYSIS and ASSETS rows are
    unavailable.
  - ETFs and ETNs get Profile live (`financials-profile`). Closed-end funds and unit trusts get
    Financials; mutual funds are not listed.
  - The view follows the answer's view kind both ways, header included: a listing opened as
    Financials whose answer is a fund (its asset details failed) becomes a Profile.
  - A fund whose directory row has no typespecs yet has no `instrument`, so it gets Financials.
    The scanner answers 202 (Preparing, then "Still preparing") with a 10-minute retry, registers
    nothing and asks SEC nothing, until the directory's next pass types it.
  - Crypto, forex, futures, commodities, bonds and indices get a disabled button titled "There
    are currently no metrics for this symbol".
  - Advanced view stays on the watchlist header.
- `financials-gates`: while the view is open:
  - the command bar's controls are hidden, and its dialogs (symbol search, sign-in) still open;
  - the rail and panes stay mounted, `visibility: hidden` and inert (the canvases keep their
    size);
  - the paint loop and chart hotkeys stop, and replay pauses;
  - Back to chart repaints;
  - the view's frame rounds its top-right corner 4 against the widget bar's gutter, as
    TradingView's (`0px 4px 0px 0px` on `section.fin-view` and the `.fin-header` overlay, which
    draws it); at a window of 767px or less the corner meets the window edge and is square.
- `financials-type`: the view, its header and its chart tooltip render in TradingView's font
  (`--fin-font`, SF Pro on macOS) with tabular, lining figures on every text and
  `text-rendering: auto`; the pills match TradingView's widths (Income statement 162.58, Balance
  sheet 133.97, Cash flow 103.13 on macOS). Every y label column is its widest label as rendered:
  the Statements chart's "−200.00 M" is 61.09, TradingView's. A card's y labels track 0.4px and
  its x and category labels none, as TradingView's: "−200.00 M" 60.19, "−76%" 32.83, "6.40" 27.84,
  "680.00 M" 52.8. Each column is that width rounded up to a layout unit (a 64th of a device
  pixel), as Chromium sizes TradingView's: 60.1875 and 32.828125, so Debt level and coverage's plot
  is 634.8125 at a 1566 area and Performance's starts at 48.828125, TradingView's to the unit.
  A Revenue to profit conversion label wraps inside its column less 2px a side: at a 451 area
  "Expenses &" / "adjustment" / "s", TradingView's lines. A Statements, Statistics or Earnings
  period label wraps at its space once its width + 10 passes the pitch: Quarterly "Q4" / "'24"
  at a 451 area, the chart 179 tall; one line at 551 and wider, and years never.
- `financials-select`: as TradingView's in-chart view (re-measured 2026-11-01, AAOI and SPY at
  windows 1101 and 1916), no text in the view, its header or its chart tooltip selects, except the
  company About text (a fund's description does not). The content shows the arrow (`cursor:
  default` on `.fin-scroll`); every button keeps it when hovered (pills, segments, card toggles,
  pagers, Back to chart, search, share, Show more, the `•••` menu's items) and only links take the
  pointer (the fact-label links, the section chevrons, the website link, See all holdings). The
  symbol search dialog the view opens is the app's: its field keeps the I-beam and takes typing
  and selection (`financials-overview.spec.ts`). At a window of 767 or less the view follows
  TradingView's phone pages (re-measured at 402): text, the header included, selects with the
  I-beam (`auto`), but charts, chart legends and table bodies show the arrow over text that still
  selects (a fund's sunburst keeps the I-beam); the pills take the pointer and other buttons keep
  the arrow; the pills, card toggles, Show more, the Forecast label, the range buttons, See all
  holdings and the holdings list select no text (`financials-phone.spec.ts`, AAOI and SPY).
  Selected text paints on `rgb(187, 217, 251)` in light and `rgb(20, 58, 135)` in dark and keeps
  its ink, in the view and its header only (`financials-overview.spec.ts`).
- `financials-palette`: the view takes TradingView's inks in both themes. Light: the title, the
  resting pills and the committed segment label in `rgb(0, 0, 0)`, the segment's resting label `rgb(70, 70, 70)`,
  pills on `rgb(242, 242, 242)` (hover `rgb(235, 235, 235)`) and the committed pill
  `rgb(26, 26, 26)` with white ink, unchanged on hover. The chart tooltip is `rgb(43, 43, 43)` with
  white ink in both themes; so is the fund AUM and Fund Flows tooltip, which adds a 0 2px 4px
  shadow (20% black in light, 40% in dark), padding 6 12 and its date in `rgb(184, 184, 184)` at
  11/14, 4px under the value (48 tall). The Overview Earnings list tooltip is `rgb(219, 219, 219)`
  on 17px lines (80 tall with four). Tooltip rows are 18 tall (30, 48, 66, 84, 102 for 1 to 5), the
  unit tracked 0.4px; the box fades in over 150ms on first show and on each new column, and leaves
  at once. The donut and sunburst tooltips show at once, as TradingView's pie tooltip does. Dark is
  TradingView's black theme: the page `rgb(0, 0, 0)` with `rgb(184, 184, 184)` ink; pills on
  `rgb(34, 34, 34)` (TradingView's `--color-cold-gray-800` since early November, re-measured
  2026-11-07; every dark fill below that was `rgb(26, 26, 26)` moved with it), hover
  `rgb(43, 43, 43)` with white ink, the committed pill `rgb(242, 242, 242)`
  with black ink; the segment's pressed label white on a `rgb(70, 70, 70)` thumb with a black
  `0 0 6px` shadow, its resting label `rgb(184, 184, 184)`, the track `rgb(34, 34, 34)`; the search
  ring and tab bar divider `rgb(70, 70, 70)`; charted rows `rgb(19, 32, 66)` over a
  `rgb(19, 19, 19)` rule (the row above one too), plain rows ruled `rgb(48, 48, 48)` with no hover
  band, as the payout history rows; holdings rows hover `rgb(34, 34, 34)`; the column band
  `rgba(26, 26, 26, 0.5)`; a black seam; donut centre figures white; the legend's total rule
  `rgb(43, 43, 43)` (`rgb(235, 235, 235)` in light); the define glyph `rgb(85, 85, 85)`, hover
  `rgb(140, 140, 140)` (light `rgb(219, 219, 219)`, hover `rgb(112, 112, 112)`); a hovered More
  menu row `rgb(201, 201, 201)` on `rgb(34, 34, 34)`; the fund About's Show more and See all
  holdings `rgb(91, 156, 246)` (See all hovers `rgb(49, 121, 245)` on `rgb(20, 46, 97)`, light
  `rgb(30, 83, 229)` on `rgb(227, 239, 253)`, a box 10px past the line each side and 4px above and
  below, with no underline); the fund Home page link and glyph hover `rgb(30, 83, 229)` in both themes, while
  Key facts' Website hovers `rgb(41, 98, 255)`; the Website link spans its cell (335.5 × 30 at a
  1566 area), so a point past its glyph turns host and glyph blue, and the Home page link has
  padding 2 and margin −2 (107 × 28 for ssga.com, its 2px rim hovers too) with the host where it
  was; every chart grid rule (`rect.fin-grid`) is `rgb(242, 242, 242)` in light and
  `rgb(34, 34, 34)` in dark, under the `rgb(48, 48, 48)` statement and payout row rules; the fund
  rows (Returns, Top 10, What's in the fund, Breakdown by region, Holdings) are ruled
  `rgb(34, 34, 34)` in dark and `rgb(242, 242, 242)` in light, the Holdings head
  `rgb(70, 70, 70)` / `rgb(235, 235, 235)`; the letter logos (header 20px, Issuer 18px, holdings
  and Top 10 24px) are 11/700/16, `rgb(255, 255, 255)` on `rgb(235, 235, 235)` in light and
  `rgb(99, 99, 99)` on `rgb(34, 34, 34)` in dark, the header's the ticker's first letter ("A" for
  AAOI, "K" for KO, as TradingView's) under the symbol's image, with the widget bar logo's own fallback hidden; the Overview card toggle 14/18, its committed and
  hovered label white on `rgb(34, 34, 34)` (black on `rgb(242, 242, 242)` in light), the resting
  one `rgb(184, 184, 184)`, each button the bold label's width committed or not (a hidden 600
  copy), so neither moves when the other is chosen; the fund range buttons the same inks at 16/24
  inside a 1px border in the fill's colour (transparent at rest), the committed one unchanged
  under the pointer; the Dividend summary's series-coloured centre figure at 700; the fund payout Show more button white in a `rgb(70, 70, 70)` ring (black in
  `rgb(235, 235, 235)` in light), its hover filling it and its ring `rgb(34, 34, 34)`
  (`rgb(242, 242, 242)`). The widget bar keeps the brand ladder. The segment's label line is 18px. The fund copy button is an
  18 × 18 box (radius 4) around its 18px glyph, `rgb(112, 112, 112)`, black under the pointer with
  no fill (in dark `rgb(140, 140, 140)` at rest and white under the pointer); its hit area reaches
  3px past the box (24 × 24) and stops short of "+2 more". A chart
  tooltip prints a ratio bare: AAOI's Valuation ratios reads "P/S 0.24" (83.77 × 30), while the
  Summary keeps "14.49x".
- `financials-menus`: the Metrics menu is TradingView's: white (`#131313` in dark), radius 10, a
  0 2px 4px shadow, padding 6, 24px eyebrows (11/16, 0.4px, `rgb(112, 112, 112)`), 32px rows of
  black 14/18 hovering `rgb(242, 242, 242)`, every glyph in the row ink (an unavailable row's too,
  at 45%), sections split by a 1px `rgb(235, 235, 235)` line,
  the open view's row `rgb(26, 26, 26)` with white ink; 129.8 wide for AAOI, its second row
  "Filings". In dark its rows are `rgb(184, 184, 184)` (an unavailable row's glyph too), its
  eyebrows `rgb(140, 140, 140)` and its separators `rgb(70, 70, 70)`; a hovered row is
  `rgb(34, 34, 34)` with the ink unchanged. On a desktop window it opens flush under the Metrics
  button, 2px in from its left
  edge (36.2 from the window's right edge at every width); at phone width 6px under it,
  right-aligned. The `•••` pill is 52 × 34 with a 28px three-dot glyph. Its menu: white, radius
  6, padding 6 0, a "MORE" title in `rgb(128, 128, 128)`, 32px rows of black 14px, flush under
  the pill at its left edge; the `•••` pill stays `rgb(26, 26, 26)` while its menu is open,
  pointer over it or not.
- `financials-statements`: Income statement, Balance sheet and Cash flow, Annual and Quarterly.
  - The chart shows 7 periods per page with pagers when the history holds more than 7; a history
    of 7 or fewer (NVDA's six years, KO's seven) has no pagers and its periods divide the whole
    plot, as TradingView's. Its value axis covers every column, so paging never moves it. The table has a sticky header, a frozen label column and expandable rows.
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
  - Multi-class issuers' per-share rows (TradingView's) and ADR tables are drawn as TradingView
    draws them: no "TV" badge, no "USD · per ADR" note row (only "Currency: USD" in the head).
  - No rule under a table's last row (Earnings and Segments keep it under a 958 analysis area, as
    TradingView's: AAOI's Surprise at 801, none at 1916); in Quarterly every YoY row carries "YoY
    growth", charted or not (JPM's Total liabilities & equity, AAOI's Total equity), and after a
    chevron it starts under the label (x 56 at 1916, 36 at 801). Its box is as wide as the label
    (Total assets 76.78, capped at 152 after a chevron in a 200 column), and it stays 400 under an
    expanded row. The chevron is TradingView's arrow, a 1px stroke with butt caps and miter joins.
  - A row's cells sit 0.5 above its box (every period table; group captions stay on whole pixels):
    at a device ratio of 2 every fill and rule is one device row higher (a 40px row's rule on
    device rows 77-78 from its top), at 1 nothing moves. In Statistics, Number of shareholders
    keeps the highlight rule above P/E (`rgb(19, 19, 19)` in dark).
  - Under a 548 analysis area (a desktop window under 898) every period table's label column is
    200: at 801 JPM's and AAOI's tables show the newest columns beside it; at 898 it is 370.
  - Scrolled off its oldest end, a period table's frozen label column casts TradingView's seam: an
    even shade down each row and over its rule (a 5px strip at the column's edge with a `0 0 6px`
    shade, clipped to the 20px past it and to the row), the head's between its two rules; a
    Statistics group caption has none. At the oldest end there is none.
  - **Banking template** (SEC content revision 6). A company whose quote's `report_type` is
    `banking` and whose SEC document has the banking rows (JPM's fixture) draws TradingView's
    banking rows: Income statement opens on Net revenue, Net interest income (› Interest income,
    Interest expense), Non-interest income, Provision for credit losses, Net revenue after
    provisions, Non-interest expense, Net operating profit… down to Diluted shares outstanding (32
    of TradingView's 50 rows with SEC figures; Interest income's lines are Interest Income - loans
    and Other interest income, as the concept test leaves the rest empty); the chart legend is Net revenue, Net revenue after
    provisions, Net operating profit, Pretax income, Net income, and only Net revenue and Net
    income carry YoY. Balance sheet charts Total assets and Total liabilities (YoY on them and
    Total liabilities & equity); Cash flow charts its three totals. JPM FY2024: Net revenue
    177.56 B (TradingView 177.33 B, FactSet's), Net interest income 92.58 B, After tax other
    income/expense −344.00 M and Net income 58.13 B (TradingView's; −2.32% for 2025), Total
    deposits 2.41 T, Loan losses (actual) 10.52 B, Issuance/retirement of stock −26.18 B and of debt
    102.58 B, Miscellaneous funds 0.00. Quarterly leaves out TradingView's annual-only rows
    (Interbank placements & reverse repos and its two lines, the loan-loss rows). Change in
    deposits (under Cash flow from financing activities) prints 3.30 B and 153.17 B and — under
    TTM, as TradingView's.
    While the quote is pending or unavailable, and for every other `report_type`, the industrial
    rows show (Total revenue first). `financials.spec.ts` proves it on JPM.
  - Statement row (a desktop window, TradingView's in-chart row): the pills and Annual | Quarterly
    share one row, the segment at its right end, 40 or more past Cash flow; when they do not fit
    together (under a 680.68 area on macOS, TradingView's threshold: 680 wraps, 681 does not) the
    segment takes its own row 16 under the pills, at the left. A pill that does not fit the row
    joins the `More statements` pill whole, 8px after the last visible pill (Cash flow under
    455.68: 455 in the menu, 456 in the row); the menu opens it, the `•••` pill is
    then committed and the first pill keeps the tab stop. TSM (no pills) keeps its segment at the
    right end.
- `financials-overview` (the tab the view opens on): Key facts with "Price as of {date}" in its
  head (absent on a TradingView capture close), and Employees (FY) printed as TradingView prints it
  ("166 K", not "166.00 K"); Ownership and Summary donuts; Capital structure and Revenue to profit
  waterfalls; Valuation ratios, Performance, Debt level and Financial position cards with
  Annual/Quarterly toggles (a mode without data disabled); the Segment revenue donut cards;
  Dividends summary and history, or the non-payer quiet card ("AAOI paid no dividends in fiscal
  years 2013 to 2025 and has not announced one."; TradingView's card: radius 12, padding 12 16,
  `#f9f9f9`, `#131313` in dark, 68 tall); card and section unavailable lines, including
  the split-window line on Valuation ratios (MNST) and Dividend history.
  - **SEC rules of content revision 5.** In the specs: JPM has no current assets, so its free
    cash flow stays empty when it tags no capex and its Financial health stays one line
    (`financials-overview.spec.ts`); KO's equity-method income is the Pretax equity in earnings
    row, two levels under Non-operating income (total), 1.44 to 2.03 B for 2021–2025, and its
    Equity in earnings row is all empty and hidden, as TradingView prints — (`financials.spec.ts`).
    VKTX, GE, SNA and EBS have no app fixture; the scanner's `financials-company-facts.test.mts`
    proves their rules on real or crafted companyfacts, and their production figures are under
    [Check by hand](#check-by-hand). BRK.B's Pretax equity in earnings is in the same unit test.
  - **Profile facts** from the quote document: Founded in slot 5 ("1997"), CEO in slot 7 as sent
    ("Chih Hsiang Lin") and Website in slot 8, one link to the stored URL in a new tab
    (`rel="noopener noreferrer"`) printing the host ("ao-inc.com") with the external glyph inside
    the link. A field the document does not send prints "—".
  - **About** under the grid: collapsed to three 24px lines (72px), "Show more" a button with
    `aria-expanded` and `aria-controls`; expanded, "Show less" sits 8px under the text and keeps
    focus from the keyboard. A text that fits has no button. Its width follows the analysis area
    (window − 350) as TradingView's: the content's width under 958 (411 at a 801 window), 632 from
    958, 592 from 1214, 664 from 1374, 828 from 1854, 1148 from 2494 (the fixture's text then fits:
    no button).
  - Profile states: loading draws a 120 × 20 skeleton in each of the three slots and three About
    lines while the rest of Key facts renders; a revision-1 document not being refreshed prints
    "Not available yet" in each slot and under About; no quote document prints "Not available
    right now".
  - **Segment revenue**: "By source/business" and "By country" cards with "Period: 2025", a 160px
    donut of the newest period's values above zero, largest first and coloured by rank, no track
    and no centre text, and chips for exactly the drawn segments. Hovering an arc shows its value,
    unit and TradingView's percent (AAOI Data Center 195.65 M USD, 42.93%). One breakdown
    missing: that card's line ("Revenue by source isn't in this company's TradingView figures.")
    and the chevron stays. Both missing: one section line, "Segment revenue isn't in this
    company's TradingView figures.", and no chevron. A revision-1 document: "Segment revenue isn't
    available for this company yet." Loading draws two donut skeletons.
  - The Earnings dot plots open on Annual, as TradingView's logged out (re-measured 2026-11-06),
    and on Quarterly while Annual is disabled; Quarterly has a Date on every reported quarter from
    the quote document. Annual shows the quote document's four newest reported years and the next one,
    dated; it is disabled without the quote document (an older scanner) or in another currency.
  - "Dividend yield (indicated)" opens Dividends; the Earnings and Dividends section titles carry
    a chevron to their tabs, and Segment revenue to Segments while either card has data.
  - Revenue to profit conversion on a desktop window follows TradingView's in-chart rule on the
    analysis area: five columns (Revenue, COGS, Gross profit, Expenses & adjustments, Net income)
    under 548px and at 958–1213, eight at 548–957 and from 1214. A phone window: `financials-phone`.
  - Grouped bars on a desktop window take TradingView's in-chart bar spacing by analysis area:
    column gap 24 and inset floor 1 at 300–701, 32 and 2 at 702–957, 48 and 2 from 958. At 451
    (an 801 window) Performance draws 14.609 and 14.594 bars in 57.203 and 57.188 columns, not the
    desktop rule's 1px: TradingView's boxes to the layout unit.
  - The columns and bars are Chromium's flex layout of TradingView's in layout units
    (`lib/column-layout.ts`), so every card bar edge paints on TradingView's pixel, edge for edge
    at 801, 901, 1101, 1301 and 1916, KO at 1301 and a real DPR 2 (2026-11-01). Revenue to profit
    conversion's dashed connectors and hatched subtotals equal TradingView's pane pixel for pixel
    at the same widths, both themes: the connector is an anti-aliased dashed line from its
    column's centre, 3 on with the gap fitted to its length (`line.fin-connector`'s
    `stroke-dasharray`, no `crispEdges`); the hatch is a `div.fin-hatch` on the painted bar with
    TradingView's `repeating-linear-gradient`, one crisp stripe pixel a row (`#bbd9fb` on
    `#3179f5`, `#0c3299` in dark).
- `financials-statistics`: six groups, Annual (43 rows) and Quarterly (40) with the quote document
  ready, 37 and 34 without it (the six forward rows are absent, never skeletons), the Current column
  over its price date (spoken "Price as of"), the six forward rows after Enterprise value to EBITDA
  ratio, drawn plain like every row (AAOI Current: P/S 4.91,
  EV/revenue 4.80, EV/EBITDA 26.07, EV/EBIT 32.69, P/B "—", P/E 42.89 where TradingView shows 49.62
  on the previous session's close), the rows arriving mid-visit when the quote document lands, the guard note rows (KO: "Current uses Q1 '26, the
  latest quarter in SEC filings."; MNST: the 2-for-1 split note over empty share-based cells,
  wrapped to two lines), the P/E and P/CF chart without a unit, no source badge on the
  Current-only rows or on multi-class per-class rows, Number of employees and Number of shareholders with
  trailing zeros dropped ("166 K", "65.9 K"), the Show definition sheet (Close, or an Esc no other control took, returns focus
  from inside the sheet; focusing a control hidden under it closes it; a click on its own text at
  full width keeps it open), Show definition taking no space at rest and shown on row hover from a
  768 window (at 801 the 200 column holds Total common shares outstanding in 168 with an ellipsis,
  144 plus the button on hover), the TradingView table with no ADR note row for a company without
  SEC statements (TSM), the price rows empty when the prices section is not ready.
- `financials-earnings` (the Earnings tab):
  - Key facts: Next report date, Report period, EPS estimate, Revenue estimate.
    - The date carries "≈ " (spoken "approximately") for an unconfirmed date (publication type 10),
      a sun glyph before the open (11), a moon after the close (12), and no mark for 13. The glyph
      sits 4px after the date, on its line.
    - The marks show only when the quote document's next date equals the scan document's.
    - Under 7 New York calendar days the value is "Today", "Tomorrow" or "In N days", in red.
  - Two blocks, EPS (adjusted) and Revenue, each with its own Annual | Quarterly segment and page.
    The tab opens on Annual.
    - The view holds each metric's mode, so a switch made in the loading frame is kept. Another
      tab or a new symbol opens Earnings on Annual again.
    - Annual: every reported year and at most 4 forecast years, from the quote document.
    - Quarterly: every reported quarter and the next 4 forecasts, from the scan document.
  - The chart pages 7 periods and opens at the newest page, under the forecast hatch and the
    FORECAST chip centred on it. The table holds every column, scrolled to the newest.
  - A paged chart is TradingView's strip: every column a seventh of the plot floored to a layout
    unit, the strip scrolled by whole device pixels (to its end on the newest page, back seven
    columns a page). With TradingView's ten logged-out years (2019 to 2028) at 1916, 2022 starts
    0.375 left of the plot and its bars paint 27–94 and 100–167 from the plot's left, as
    TradingView's; every bar edge matches at 801, 901, 1101, 1301 and 1916 and a real DPR 2.
  - The tooltip: Date, Reported, Estimate, Surprise with its percent. A forecast year has its Date
    and Estimate; columns older than the 8 report dates have no Date.
  - Annual: loading shape while the quote document is pending (Quarterly renders), with the
    status "Loading annual EPS (adjusted)"; disabled without it. A focused Annual that is disabled
    hands focus to Quarterly.
  - States: the loading frame, the TradingView-unavailable line, no analyst coverage, one metric
    missing.
    - The frame's titles and segments are live; the rest is inert. A switch made there is the
      block's mode once the figures arrive.
    - When the frame gives way with a segment button focused, the same metric's button for the
      same mode takes focus. Focus outside the frame stays.
- `financials-rules`: every chart rule (cards, large charts, Capital structure, the fund chart)
  paints one crisp row, as TradingView's 1px rule boxes do: 7 / 40 / 72 / 105 / 137 from the SVG
  top, the fund chart's too (Capital structure 0 / 33 / 65 / 98 / 130),
  39.5–40.5 and 104.5–105.5 at a real DPR 2. Check with GPU raster (Playwright `channel: 'chrome'` or Selenium's
  system Chrome): the headless shell rasterizes in software and hid the two half-tone rows a
  `crispEdges` line painted at a ratio of 1.
- `financials-dividends` (the Dividends tab):
  - A non-payer gets the "No dividends" fact, 67px down, with the shared sentence.
  - A payer gets:
    - the top stats (Last ex-dividend date, Last payment date, Dividend amount USD, Dividend yield
      TTM);
    - the annual chart (Dividends per share bars, Dividend yield (FY) line) over the Metrics table;
    - the payout history: every distribution the source holds, newest first, amounts at three
      decimals.
  - The payout history's source order:
    - the quote document loading: skeleton rows;
    - a Yahoo document: Ex-date and Amount, — elsewhere, under the Yahoo note;
    - the quote document's rows;
    - Yahoo loading: skeleton rows;
    - otherwise the block is omitted.
  - JPM shows the untagged line in place of the chart and Metrics; TSM's table has no ADR note
    row.
  - The payout history (and the fund Profile's) is at least 774 wide, 604 under a 548 area: at
    1101, 901 and 801 it scrolls inside the area (751 / 551 / 451 over 774 / 774 / 604) with no
    scrollbar; Ex-dividend date stays on one line; text at +14 / +10 in the head, +9 / +11 in a
    row.
- `financials-segments` (the Segments tab, from the quote document's `segments` block):
  - Two blocks, "By source" then "By country", each a paged stacked chart, its chip legend and a
    table of every fiscal year the document holds (AAOI 2010–2025), opened at the newest columns.
    Each block pages on its own ("Earlier periods" / "Later periods", `aria-disabled` at either
    end), and the axis never moves (AAOI 0–480 M by 120 M).
  - Bars: one per year, clamp(3, pitch − gap, 116) wide and centred (116 at a 1916 window, 49.2
    at 750px of analysis area on macOS: the gap follows the area, 32 at 702–957), segments bottom-up in series order, only the stack's top corners
    rounded (2px).
  - The tooltip lists the hovered year's segments that have a value, in series order with the
    currency, centred on the column 4px above the top rule; no Period, total or "—" row.
  - The legend lists every series, historic ones included (AAPL 13 chips on two lines, KO 14 with
    the 14th in `viz-series-14`, `rgb(247, 82, 95)`).
  - A negative value is no value (JPM's Reconciling Items): not drawn, not in the axis (JPM
    0–200 B) or the tooltip, "—" in the table; zero prints "0.00".
  - States: the loading frame (both titles, five rules, skeleton chips, the table frame, status
    "Loading segments") while the quote document is pending or a revision-1 document is being
    refreshed; the tab lines "Segment revenue isn't available for this company yet." (revision 1,
    not refreshing), "TradingView data isn't available for this company right now." (no quote
    document) and "Segment revenue isn't in this company's TradingView figures." (neither
    breakdown); one breakdown missing shows its title over its line, 5px under it.
  - At 750px of analysis area (a desktop window) the Segments pill sits in the `•••` menu; it
    joins the row from an 898 area, where TradingView's own row fits its Segments.
- `financials-profile` (Phase 6): a fund's Profile, Overview and Holdings, no search or Share.
  - Overview in TradingView's order: Key stats (AUM and Fund flows 1Y with USD), Fund info (only
    the rows sent, Identifiers with copy and "+2 more" (Escape from inside it returns focus to the
    tag; an outside click closes it); under a 702 area ISIN, CUSIP and FIGI as their own stats,
    each with copy, instead; CFI code with copy) with the About 24 under
    it (line breaks kept), Classification (our own labels; an unknown code hides its row), Returns
    (1 month to 5 years, every period), What's in the fund (the holdings date, the exposure list
    beside the sunburst, whose member arcs alone show a tooltip and darken (off the member ring,
    both go), Breakdown by region as seven rows with Cash dropped, Top 10 as 6 + 4 with
    the weight bar and "See all holdings"), Dividends (the newest seven distributions, seven history
    rows and Show more for all), AUM and Fund Flows.
  - AUM and Fund Flows: the 1M range opens; the value axis is 72 on SPY's AUM and 46 on its Fund
    Flows (TradingView's lightweight-chart width); the last value's badge is 67 × 17 at the plot's
    edge, its fill an SVG path rounded 2 outside, 12px text 10 in, the value with trailing zeros
    dropped ("166.5 B", as the tooltip's "825.3 B"); the axis and time labels are #000 in light and
    #dbdbdb in dark, a period tick ("Oct") 700; the chart is its box floored to an even px (710
    of 711 at 1101); the range row sits 24 under the chart and does not wrap. While the AUM session is open when the chart loads (09:30–16:00 New York on a weekday)
    AUM's last point is a 3px disc (`.fin-series-last`); the fixture clock (a Saturday) has none.
    Hover draws a 1px crosshair at the slot centre, AUM's
    dot, and the value over "dd Mon 'yy" 12px right of the pointer (flipped near the edge); the
    chart takes focus and Left/Right/Home/End move the point (a keyboard focus opens on the last
    point; a click or tap focuses without moving it); a range whose start precedes the
    series is disabled (5Y on the 300-session fixtures), ALL never is. SPY on 06 Oct '26 reads
    814.28 B and −4.18 B.
  - Holdings: every stored row by Weight % descending; each column sorts (same column flips,
    another opens largest first, Symbol A–Z); BND ends "Showing the 1,000 largest of 17,397
    holdings."; a row without a symbol has no ticker badge. The columns follow the area: 460 +
    three of at least 120, TradingView's flex rows (460 + 161.41 / 161.39 / 168.2 at 1301, 460 +
    353.25 / 353.25 / 359.5 at 1916; 820 scrolls at 1053 and 1101), 160 + three of at least 140
    under 702 with the name hidden (160 + 178.28 / 178.27 / 184.45 at 1051; 580 scrolls at 801 and
    901). The
    Symbol cell is sticky at every width; its seam shows once the table has scrolled 5px. The
    table shows no scrollbar and never scrolls down (`scrollHeight` equals `clientHeight` with the
    seam shown). Every head keeps its 18px arrow laid out, hidden until sorted, 4 before the title
    (after "Symbol"); "Market value" takes two lines in a 120 cell (1053, 1101).
  - ETN (VXX): Key stats, Fund info, Returns, AUM, Fund Flows only; the Holdings tab is the "No
    holdings" fact. An ETF answered without holdings gets "{SYMBOL}'s holdings aren't in its
    TradingView data."
  - States: a fund answers 202 (Preparing) until its scan document is stored; the fund document's
    sections and the charts keep their own loading shapes; an unavailable document keeps each
    title over "TradingView data isn't available for this fund right now."; a fund answer without
    its scan document (an older scanner) stays Preparing and polls. No lock or upgrade prompt.
- `financials-phone` (a window of 767px or less, design/DESIGN.md § Financials view, Phone): the
  entry is ☰ Menu → Watchlist (the widget drawer) → the details header's Metrics; choosing a row
  closes the drawer and the view fills 390 × 806 under the 56px header, with no sideways page
  scroll.
  - Metrics (in the drawer) and Back to chart are 44 × 44: a press 21px out from the centre on
    every side lands on the control. Metrics stacks over the split handle above it; Back
    overhangs its row 5px and the header stays 56px, and its × ends 23 from the header's right
    edge (the 20 gap + 3, where the 34 × 34 button has it).
  - Statements (every period table): the frozen label column is 200px; along Total revenue the
    label answers at x 100, 2025 at 240 ("455.71 M") and TTM at 340 ("595.97 M"), and both
    period names sit wholly right of the column.
  - Paged charts: the pagers sit in a row under the x labels (‹ at x 20, › ending at 370) and the
    plot is 350 wide. AAOI's seven Annual year labels stay on one line 2px or more apart (the chart
    162 tall); its Quarterly labels wrap to "Q4" / "'24" (the chart 179) and stay 2px apart;
    grouped bars are at least 3px (4.21 at a 38.99 pitch). Every pager (Statements, Statistics,
    Earnings, Segments, TSM's Dividends tab) is a 44 × 44 touch target, and the legend starts
    under the pager row. AAPL's six dividend years draw no pager.
  - Tab pills (Phase 7 decision 6): all six sections in one row, no `More sections` and no Share
    link shown. The search button is at x 20, the row spans x 63–390 with `overflow-x: auto`, and
    Overview starts at 75. A sideways wheel moves it; scrolled to its end Segments ends at 370 and
    takes a tap. Choosing a pill not wholly in view centres it at x 205 (TradingView's resting
    place): a tap on Statistics' visible part, ArrowRight from Statements, or Valuation's chevron.
    A tap on a pill already in view leaves `scrollLeft` as it was. SPY's Profile: Overview and
    Holdings from x 20, `scrollWidth` equal to `clientWidth`.
  - Statement pills: the row spans x 0–390 with `overflow-x: auto` (Income statement at x 20); a
    sideways wheel moves it; scrolled to its end Cash flow ends at 370 and takes a press. From
    there two ArrowLeft presses bring Income statement back in whole at x 20 (Chromium's own focus
    scroll would leave it at −57). Annual | Quarterly sits at x 20, 16 under the pills.
  - Overview cards (AAOI): Performance bars at least 13 (13.17), Debt level and coverage at least
    11.5 (11.75); Financial position's Assets and Liabilities touch (62.3 each). The fund
    Profile's amount per distribution bars (SPY) are at least 25 (25.45).
  - Revenue to profit conversion (AAOI, 2025): five columns at 390, named "… Gross profit 136.91 M
    USD, Expenses & adjustments −175.14 M USD, Net income −38.23 M USD"; labels break as
    TradingView's ("Expenses" / "&" / "adjustme" / "nts"), every line 2px or more from its
    neighbour and over the plot. Resized to 600 the card draws all eight.
  - Returns (SPY): columns 200 + 6 × 144 (scrollWidth 1,064) under the 390 table; no header or
    value overflows its cell; scrolled to its end, Price performance and NAV total return stay at
    x 0 (200 wide) over the periods, and 5 years ends at 390.
  - Dividend payout history (SPY's Profile and AAPL's Dividends tab): scrollWidth 604 under the
    390 table, a 50px head, no cell clipped, Ex-dividend date on one line; text edges at 20 / 132.8 / 249.6 / Amount ending
    426.3 / Frequency 499.2, as TradingView's.
  - What's in the fund (SPY): the first exposure row (Stocks) starts 232 under the sunburst's top
    (the 200 circle and 32), at x 20.
  - Holdings (SPY): the sticky Symbol cell is 160 wide and shows the logo and the ticker, which
    is wholly inside and answers a hit test; the name is visually hidden (1px) but named for
    screen readers ("NVDA NVIDIA Corporation"). Scrolled to its end, each Market value's unit
    ends inside its cell's 20px inset (370). No seam at rest or at scrollLeft 4; from 5 the cell's
    `::after` strip draws it (`.is-scrolled`).
  - Sunburst (SPY Overview): the SVG is 200 × 215 at x 95; its five labels sit between x 20
    and 370.
- `financials-states`: Loading skeleton, Preparing (202) and "Still preparing" with Retry after
  60 s, ready, the "No financials for this symbol" fact, Failed with Retry (a poll that fails
  after a ready answer keeps the page), and the signed-out card.
  - Overview, Statistics, Earnings, Dividends and Segments show per-source loading while
    TradingView, prices, the quote or Yahoo dividends is pending and the hook polls. That poll
    stops after 12 ready answers, one count shared by every reason.
  - An answer without the Phase 4 keys (an older scanner, a pre-deploy cached body) renders as
    Phase 3 plus the two tabs: Annual disabled, no forward rows, no payout history.
  - A quote document below content revision 2 (no `profile` or `segments` block) loads the
    profile, Segment revenue and Segments while it is being refreshed and the hook polls;
    otherwise it reads "Not available yet" in Key facts and "Segment revenue isn't available for
    this company yet." on the Overview and the Segments tab. Every Phase 4 view still reads it.
- `financials-mcp` (Phase 7 waves 1 and 2): the local stdio MCP tool `get_financials`
  (`lib/mcp/financials.ts`), listed only with `PROCHARTING_API_URL` (HTTPS or loopback) and
  `PROCHARTING_ACCESS_TOKEN`, never on hosted `/api/mcp`.
  - `overview`, `statements`, `statistics` and `dividends`, SEC-sourced: values equal the
    Overview's six SEC cards, the Statements and Statistics tabs and the Dividends FY table,
    without the rows from another source than the table's (the models' `badgeSource` and
    `badge`, drawn plain on the tabs: BRK.B's EPS rows; free float, employees, shareholders; the
    forward rows; a multi-class issuer's weighted-share rows). `omittedRows` lists those rows by
    id, never their values. The Overview's TradingView cards are left out.
  - Column labels are the screen's, TradingView's numbering, and ids SEC's: NVDA's dividends
    column `FY2026` reads "2025" and its statistics `currentPeriod` `2027-Q2` reads "Q2 '26".
  - TradingView's documents are read only to withhold SEC figures as the screen does and to
    choose `omittedRows`. In a split window (MNST) the share-based figures are null where the
    screen shows —, Valuation ratios (and a payer's Dividend history and dividends section)
    answer `split-window`, and the statistics `notes` say "SEC filings through Q2 '26 predate a
    stock split. Share-based figures are withheld until the next filing.": no split factor, which
    is TradingView's share count over SEC's. KO's `notes` carry the screen's SEC-lag line ("Current
    uses Q1 '26, the latest quarter in SEC filings."). Every statistics answer names the SEC period
    Current is computed from in `currentPeriod`. A test checks that the answers send nothing that
    changes without the scan document, only nulls and the guards' lines.
  - TradingView sections answer `unavailable` `source-not-offered` with `source: 'tradingview'`:
    `earnings`, `segments` and `holdings` on every symbol (the route is asked only for the kind:
    `viewKind` `company`, `fund`, or `null` without an answer; a route `not-listed` passes
    through), a fund (SPY, VXX) for every section with `viewKind: 'fund'`, and TSM-type answers
    (`statementSource: tradingview`). No answer says "not offered yet".
  - A sentinel test plants a unique value in every TradingView field the screen shows (G3a, free
    float, employees, shareholders, every Key fact's input, the profile, the forward ratios and
    NTM estimates), checks that the screen shows them, then that no answer carries one or a split
    factor (`-for-`) and each answer equals the unplanted one.
  - A non-payer (no dividend paid or declared in SEC's rows: AAOI, BRK.B, MNST) answers the
    dividends section and the overview's Dividend history `no-dividends`: "AAOI's SEC statements
    show no dividends paid or declared in fiscal years 2014 to 2025." The screen shows "No
    dividends" with TradingView's years (2013 to 2025) and "has not announced one". An untagged
    payer (JPM) answers `no-data` with the screen's line ("Dividends per share aren't tagged …").
  - A 202 or a pending input is a normal `pending` result with `retryAfterSeconds`; without SEC
    statements, overview, statistics and dividends also wait while TradingView is pending and no
    source is chosen, then answer `source-not-offered` (TSM) or, with no source, `no-data`. 401,
    429, 502 and 503 are errors with their recovery step. Proof: `test:mcp-financials` (mocked
    route).
    A live check needs a fresh access token (see [MCP](#mcp-get_financials)).

- `financials-native-data` (Phase 7 wave 4): the Expo app's data layer, no screen yet
  (`app/mobile/features/financials`).
  - `STOCK:<SYM>` keys for stock and ETF rows only; the kind from `/api/asset-details` (directory
    spelling as `symbol` and `base`), the answer's `viewKind` winning.
  - The poll loop on 2, 2, 3, 5, 8, then 15 s, each wait max(backoff, `Retry-After`,
    `retryAfterMs`); ETag revalidation (304); one `refreshSession()` per 401; paused in the
    background.
  - The website's statement, overview and fund Profile models, imported by relative path.
  - Proof: [Native data layer](#native-data-layer).

- `financials-native-screens` (Phase 7 wave 5): the symbol page's tabs, a stock Overview |
  Financials and a fund Overview | Profile | Holdings (`app/mobile/features/financials/components`).
  - `/api/asset-details` on open names the tabs; `/api/financials` only once a Financials,
    Profile or Holdings tab opens, kept after that.
  - Financials: "Fundamentals and stats" and six pills, each with its charts (wave 6): Overview's
    sections and cards, Statements, Statistics, Dividends, Earnings and Segments.
  - Profile: Key stats, Fund info, Classification, Returns, What's in the fund (sunburst, lists,
    region, Top 10), Dividends (chart and payout history), AUM and Fund Flows with their range
    rows; Holdings: Fund composition and the holdings table. An ETN has none of Classification,
    What's in the fund, Dividends or holdings.
  - Charts: tap to select a column, arc, member or point; one selection at a time; a second tap,
    another chart, a pill or tab change, or the page scroll dismisses it.
  - States: spinner and copy, Sign in, Retry; no skeleton figures.
  - Proof: [Native screens](#native-screens).

## How to get to it (user POV)

- Sign in, open `/?symbol=STOCK:AAPL` (or pick a stock), then click the grid button in the
  watchlist panel's details header (Metrics) → Financials.
- For a fund, open `/?symbol=STOCK:SPY` (BND for the 1,000-row cut, VXX for an ETN) → Metrics →
  Profile.
- Back to chart is the × at the top right of the analysis area, above Share.
- On a phone (a window of 767px or less): ☰ Menu (top left) → Watchlist opens the widget drawer,
  then Metrics in the details header → Financials or Profile. "More chart actions" (QA-03's path)
  is hidden at 390px.

## Driving it with Playwright

Preconditions: `signInAsTestUser` plus the mocks in `tests/e2e/support/financials.ts`.
`/api/asset-details` carries `instrument` for the Metrics gating. `/api/financials` answers from
`tests/fixtures/financials/*-ready.json`, built by the real normalizers
(`build-financials-fixtures.mts`).

- **The quote document.** Every fixture carries its ticker's quote document at content revision
  3, with `sections.quote: 'ready'`, `yahooDividends: null` and `sections.yahooDividends:
  'unavailable'`. Its Phase 4 fields come from the 2026-10-11 websocket capture
  (`services/scanner/tests/fixtures/financials/tradingview-quote-frames.json`); its `profile` and
  `segments` blocks from the 2026-10-12 capture (`tradingview-quote-frames-revision-2.json`); its
  revision-3 `nextReport.annualExactReleasedAt`, `layout`, `capitalStructure` and `history` from
  the 2026-10-31 capture (`tradingview-quote-frames-revision-3.json`), the `history` block with
  that capture's own period labels (KO, JPM, GOOGL and TSM: history to 2026-Q3, forward block to
  2026-Q2); its About from
  `tradingview-symbol-descriptions.json`. No view reads the revision-3 fields yet (G3a stores
  them; the screens are G3e, G3k, G3m, G3o, G4g and G6c), and the scan document's five G3a
  scalars (`dividend_payment_date_upcoming`, `ebitda_ttm`, `free_cash_flow_ttm`,
  `capital_expenditures_ttm`, `net_revenue_ttm`) likewise. Those scalars sit on each row's own
  capture date, beside its other TTM values: TSM's TTM column is TradingView's before its Q3
  report (EBITDA 101.93 B, diluted EPS 13.86), JPM's net revenue is 199.28 B, and KO has no next
  payment date; TSM is the upcoming payer (ex-date 2026-12-10, payment 2027-01-07). The fund fixtures are at fund content
  revision 2: `info.issuerStockSymbol` (SPY `NYSE:STT`, BND `null`, VXX `LSE:BARC`),
  `info.issuerLogoId` and `holdings.logoIds`, read by no view yet (G4i). Every description in those captures is a
  stand-in of the same length (AAOI's starts "Applied Optoelectronics, Inc. names the company in
  this specimen"), never TradingView's text.
- **The revision-1 variant.** `aaoi-quote-revision-1-ready.json` is AAOI whose quote document is
  as a Phase 4 worker stored it: no `profile`, `segments` or revision-3 block,
  `contentRevision: 1`. The unit
  suites load it; the e2e specs build the same body with `readQuoteRevisionOneFixture('aaoi')`.
- **The Yahoo variant.** `aapl-yahoo-dividends-ready.json` is AAPL whose quote answer has no payout
  fields (`groups.dividends: 'absent'`), with Yahoo's document from `yahoo-dividends-aapl.json`
  and `sections.yahooDividends: 'ready'`.

The support helpers:

| Helper | Answer |
| --- | --- |
| `readPrePhase4FinancialsFixture(name)` | A scanner older than Phase 4, or a body cached before its deploy: no `quote`, `yahooDividends` or their sections |
| `readOldScannerFinancialsFixture(name)` | A scanner older than Phase 3: no `prices` and no Phase 4 keys either |
| `readPendingFinancialsFixture(name, section)` | Takes `'tradingview' \| 'prices' \| 'quote' \| 'yahooDividends'`. For `quote` and `yahooDividends` it also sets `refreshing: true`, as the scanner only reports those pending while the symbol refreshes |
| `readQuoteRevisionOneFixture(name)` | A quote document as a Phase 4 worker stored it: no `profile`, `segments` or revision-3 block, `contentRevision: 1`. Spread `refreshing: true` over it for the answer the worker is refetching at the current revision |
| `readQuoteWithoutSegmentsFixture(name, breakdown)` | Takes `'bySource' \| 'byCountry' \| 'both'`: that breakdown reads `absent` with no periods or series, as when TradingView does not send the field |

- **Run.** `rtk pnpm --dir app/procharts exec playwright test tests/e2e/financials.spec.ts --trace on`
  (20 tests), then the next specs one at a time (the e2e server port is fixed):
  `financials-statistics.spec.ts` (15), `financials-overview.spec.ts` (25),
  `financials-earnings.spec.ts` (15), `financials-dividends.spec.ts` (7),
  `financials-segments.spec.ts` (12), `financials-profile.spec.ts` (11, one with touch) and
  `financials-phone.spec.ts` (17, at 390 × 844 with `isMobile` and `hasTouch`), then
  `financials-device-pixel-ratio.spec.ts` (1, a real device pixel ratio of 2 at 1916 × 1038).
  `financials.spec.ts` declares 19 `test(` calls; one of them runs at two widths, hence 20.
- **Clock:** the specs from Phase 3 on call `installFinancialsFixtureClock(page)` (2026-10-10).
  Without it, a week after the fixtures' latest close the settled close is dropped and the price
  cells read "—", and the Earnings tab's next report distances move.
- **Entry and gates:** in `.wb-details`, click `Metrics`, then the `Financials` menuitem. Require:
  - the topbar `.fin-header` heading "Applied Optoelectronics, Inc.• Financials";
  - focus on `Back to chart`;
  - the `Financials sections` tabs, with Overview selected and Share disabled;
  - a hidden `Symbol search` button;
  - `.chart-stage canvas` with a non-zero width and `visibility: hidden`.

  Click `Back to chart` and require the canvas visible again.
- **Statements:** select the `Statements` tab first (the view opens on Overview). Use the filing
  link on `2025` and the `Show Cost of goods sold breakdown` chevron. Then switch to `Quarterly` (columns "Q2 '26", "YoY growth") and to `Balance sheet`
  (no TTM column). NVDA at 1916 (`financials.spec.ts`): six Annual years and no pager, the SVG
  from the frame's left edge, labels at (i + 0.5) × plot / 6; on Quarterly (26 quarters) the
  pagers return and the SVG is 72 narrower. NVDA's columns read TradingView's labels: Annual
  2020 to 2025 (SEC's FY2021 to FY2026, each over its "Jan" date line, the chart named "Income
  statement, annual, 2020 to 2025") and Quarterly ending "Q1 '26", "Q2 '26" (SEC's 2027-Q1 and
  2027-Q2), as TradingView's Statements and our Earnings tab. A date line is the month TradingView
  files the period under: NVDA's Q1 '21, Q2 '21 and Q1 '22 (quarters to 2021-05-02, 2021-08-01 and
  2022-05-01) read "Apr 2021", "Jul 2021" and "Apr 2022", KO's Q1 '26 (to 2026-04-03) "Mar 2026",
  on Statements and Statistics.
- **Focus under the sticky header:** `shiftTabOntoCoveredControl` (support file) scrolls a row
  control wholly under the stuck header, focuses the next one with `preventScroll`, and presses the
  real Shift+Tab. Never `locator.focus()` or `click()` the target: Playwright's own scroll would
  hide the bug.
- **Focus under the frozen label column:** focus the newest filing link with `preventScroll`,
  then press the real Shift+Tab to the oldest and Tab back. On each link, check
  `toBeInViewport()` and `readGapRightOfLabelColumn` ≥ 2 (support file), and check that head and
  body `scrollLeft` match.
- **Phone window, no overflow menu:** open at 1100×900 (Segments in `More sections`), resize to
  390×844: `More sections` is gone, all six tabs show, and no pill has `data-clipped` or
  `data-overflow`. Back at 1100×900 the pill returns and Segments is hidden again.
- **Overflow menu:** at 801×1038 (451px of analysis area) and 1101×1038 (751px), open
  `More sections`. The menu lies inside `section.fin-view`, its right edge on the pill's right
  edge and its top 6px below the pill, and `elementFromPoint` just inside its right edge hits the
  menu, not the widget bar.
- **States:** a 202 followed by ready shows "Preparing financial data for AAOI" and then the
  table. A 503 shows an alert with Retry.
- **Narrow tab bar:** at 801×1038 (451px of analysis area) only Overview and Statements show, and
  the `More sections` pill starts 8px after Statements. At 1101×1038 (751px) Statistics, Dividends
  and Earnings are back, with the pill 8px after Earnings. Go to 451 first: a pill the menu took
  must come back at 751. At 1247×1038 (897) Segments is still in the menu; at 1248×1038 (898)
  all six pills show and the `More sections` pill is gone, TradingView's step (its row carries
  an Estimates pill).
- **Side gap** (`financials.spec.ts`): windows 1563, 1564, 2203 and 2204 (areas 1213, 1214, 1853
  and 1854) pad the header row and the tab bar 20, 40, 40 and 100; the header logo, the search
  button and the Key facts heading start at the gap, Overview 55 past it, and Share ends at the
  area less the gap, as TradingView's do, and so does the × (Back to chart) above it. The Key facts heading's top is 25 under the tab bar
  (its 9px margin + 16) at 1213 and 33 (9 + 24) from 1214; every tab's first content steps the
  same way (TradingView's `--v-rhythm-header-3-space`). The gap between the first two Overview
  sections is 48 at 1213, 64 at 1214 and 1373 (window 1723) and 80 from 1374 (window 1724).
- **Back to chart ×** (`financials.spec.ts`): at windows 1916 and 801, both themes, the button is
  TradingView's icon-only × (one evenodd path, no text), 34 × 34, padding `0px 2px`, radius 8px,
  in Share's column (same left and right edges), 40 and 20 from the area's right edge; at rest
  transparent with `rgb(0, 0, 0)` ink (`rgb(184, 184, 184)` in dark), hovered `rgb(242, 242, 242)`
  with black ink (`rgb(26, 26, 26)` with white in dark). The header letter is the ticker's: KO
  ("The Coca-Cola Company") shows "K".
- **Section title arrow** (`financials-overview.spec.ts`): Valuation's arrow is TradingView's 6 × 11
  path (viewBox `0 0 6 11`) with 6px on each side of it, starting 6 after the title's text box, on
  `vertical-align: middle`, inside the 24px title, in the title's ink. On macOS its top is 8.2 under
  the title's top, as TradingView's.
- **Rhythm on the other tabs** (`financials.spec.ts`): at areas 1213, 1214, 1373 and 1374
  Earnings' facts and Segments' first block sit 25, 33, 33 and 33 under the tab bar, Statements'
  chart 8 lower from 1214 than at 1213, Earnings' table 16, 24, 24 and 24 under its chart legend,
  and the two Segments blocks, and each Segments table under its legend, 32, 40, 40 and 48 apart.
- **Donut cards under 958** (`financials-overview.spec.ts`, `financials-phone.spec.ts`): at areas
  451, 547 and 957 (windows 801, 897 and 1307) Summary and the Dividend summary (AAPL) stack as
  Ownership does (Key facts' steps, below): the donut centred 32 under the card's top, the chips
  in one centred row 8 (Summary) or 16 (Dividend summary) under it, the list across the card 12
  or 20 under the chips; the cards 276 and 300 tall. At 958 the list sits beside the donut at
  x 200. Every `.fin-sub` is 14px/18px under 958 and 16px/24px from it. At 390 (phone) Ownership
  stacks (252 tall) and the description is 14px/18px.
- **Widget bar column:** on the chart at 1916×1038 the `.wb-container` is 350 wide at x 1566,
  `.wb-resizer` 4px at 1566, `.wb-pages` 302 at 1569 with a transparent 1px left border and
  `margin-left: -1px`, the rail at 1871; pixels 1566 to 1569 are the gutter's colour and 1570
  the page's, as TradingView's gap and border. In dark the 4 pixels are one colour too
  (`background-clip: padding-box` on `.wb-pages`). The right border at x 1870 is an inset
  `--wb-edge` shadow on a 1px padding over the page: `#e0e0e0` in light and `#3a334c` in dark.
  `elementFromPoint` at x 1566 to 1569 is the
  resizer and at 1570 the page (`watchlist-layout-persistence.spec.ts`). A closed bar is 49. The
  handle, its cursor and the right border's colour are not TradingView's yet (DESIGN § Panels).
- **Narrow statement row** (`financials.spec.ts`): the spec reads the pills and the segment at
  1917×1038 and derives every width from them (the system font differs by platform); on macOS the
  areas are 450, 470, 680, 681 and 750. Under the pills' fit (450) Income statement and Balance
  sheet show, `More statements` 8px after Balance sheet, no pill past the row's right edge,
  Annual | Quarterly at x 20 and 16 under the pills. Choose Cash flow from the menu: its table
  shows, the `•••` pill has `is-active` and focus, Income statement has `tabindex="0"`; ArrowRight
  from Income statement reaches Balance sheet, then wraps. Past the fit (470), coming from 450,
  all three pills show and the menu is gone: the row does not depend on the widths it came from.
  One px under the row's fit (680) the segment is on its own row, at the fit (681) beside the
  pills; at 750 it shares the pills' top and ends at 730.
- **Type** (`financials.spec.ts`, "the view takes TradingView's font…"): on Statements, the view
  and its pills compute `"lnum", "tnum"` and `text-rendering: auto`; canvas text in the view's
  family measures differently from the body's Rubik; "1111" and "0000" are equally wide in a pill;
  the chart's y label column equals its widest label as rendered (rounded up to a layout unit, a
  64th of a px) plus 16;
  the hovered tooltip (outside the view) takes the same family and figures.
- **Revenue to profit conversion by analysis area** (`financials-overview.spec.ts`): windows 801,
  1101, 1307, 1308, 1563 and 1564 (areas 451, 751, 957, 958, 1213 and 1214) draw 5, 8, 8, 5, 5
  and 8 columns, and the chart's accessible name lists the same steps.
- **Bar spacing by analysis area** (`financials-overview.spec.ts`, `financials-profile.spec.ts`,
  `financials-segments.spec.ts`):
  - Windows 801, 1051, 1052, 1101, 1307 and 1308 give areas 451, 701, 702, 751, 957 and 958.
    There Performance, Debt level and coverage and Financial position analysis match the rule at
    their own pitch: gap 24, 24, 32, 32, 32, 48; floor 1, 1, 2, 2, 2, 2.
  - SPY's amount per distribution follows the fund rule. Windows 801, 829, 830, 1101, 1118 and 1330
    give gap 16, 16, 24, 24, 32, 48. At 801 its labels wrap as TradingView's (text + 10 past the
    52.67 pitch): "Mar '25", "Sep '25", "Dec '25", "Mar '26" and "Sep '26" on two lines,
    "Jun '25" and "Jun '26" on one, the SVG 179 tall (`financials-profile.spec.ts`).
  - Segments draws pitch − 32 at 750 (a 1100 window; 49.2 on macOS) and pitch − 24 at a 900
    window (a 550 area).
  - Read the widths from `rect.fin-mark` `getBBox()` (a rounded bar's painted box is its
    `clip-path` rect; the waterfalls keep `path.fin-mark`) against `layoutBarColumns` on the plot the
    label columns leave (each label column its widest label rounded up to a 64th).
  - To compare against TradingView:
    - Open `https://www.tradingview.com/chart/?symbol=NASDAQ%3AAAOI` at 1916×1038, click the
      details header's grid button at (window − 150, 566), then Financials at (window − 93, 631),
      then resize. TradingView's area is the window − 350.
    - Read the `detailsChartBreakpoint` element's `tabletLandscape` / `tabletVertical` classes,
      and the `column-` / `emptySpace-` / `bar-` rects.
    - The cards render lazily: scroll each into view first.
    - For the fund rule, use `AMEX%3ASPY` and its Profile.
- **Earnings** (`financials-earnings.spec.ts`, AAOI):
  - Select the `Earnings` tab. Both blocks open on Annual.
  - The key facts read "≈ Nov 5, 2026" (the "≈" `aria-hidden`).
  - The hatch starts at 2026, with the FORECAST chip centred on it. The `›` pager is disabled and
    the table sits at its newest columns.
  - Hover 2025 and 2026 for the tooltips.
  - EPS on Quarterly returns to its newest page while Revenue stays on Annual.
  - `readPrePhase4FinancialsFixture`: Annual is disabled, and there is one request after 3 s.
  - A pending quote: the Annual loading shape and its status, then it fills with no Retry.
  - A pending quote that then fails while Annual has focus: Annual is disabled and Quarterly is
    pressed and focused.
  - A switch to Quarterly in the loading frame, with TradingView pending and while preparing, is
    the block's mode once it loads. Overview and back opens Earnings on Annual again.
  - Focus handover: the spec's own `installHeldFinancialsSequence` holds each answer until the test
    releases it. Quarterly focused in the tab's frame is focused in the block; focused in the
    view's frame, it carries to the tab's frame and then to the block. With focus moved to the
    Earnings tab pill first, the pill keeps it.
  - KO's sun: `display: inline`, 4px after the date, inside the 30px value line.
- **Dividends** (`financials-dividends.spec.ts`):
  - AAOI's non-payer fact, 67px from the scroller top.
  - AAPL's stats, the chart named "Dividend history, annual, 2020 to 2025" with no pager (six
    years divide the whole plot, the SVG as wide as `.fin-paged`), the Metrics table and the
    payout rows.
  - The tooltip above the 2021 column, and a payout row's hover fill.
  - The Yahoo variant's note and — columns.
  - JPM's untagged line.
  - The loading frame, and a pending quote filling the payout history.
- **Statistics forward rows** (`financials-statistics.spec.ts`):
  - The AAOI Annual table has 43 rows.
  - A pending quote shows 37 rows, then 43 once it lands, with no skeleton.
  - `readPrePhase4FinancialsFixture` shows 37 and 34.
  - The Shift+Tab pair now runs from "Enterprise value to EBITDA ratio" to "Price to sales
    forward".
- **Chart frame** (`financials.spec.ts`, `financials-overview.spec.ts`; TradingView's DetailsChart
  pane, re-measured 2026-11-01): values map onto the 129px pane between the outer rules, value
  rows 8 / 40.25 / 72.5 / 104.75 / 137 on cards and large charts. On Statements (AAOI Annual,
  zero on the 4th rule) every bar of both signs starts on 104.75, painted from row 105: every bar
  and stack edge snaps to a whole device pixel, as Chromium paints TradingView's CSS bar boxes
  (the path's `d` starts `M… 105`), and the card rules are centred on 40 and 105 as Statements'.
  Judge DPR 2 only with `--force-device-scale-factor=2` and `viewport: null`: Playwright's
  `deviceScaleFactor` emulation paints TradingView's boxes on whole CSS pixels.
  `financials-device-pixel-ratio.spec.ts` runs that way (its own context, since the project's
  device sets the factor): AAOI's Performance bars end on TradingView's DPR-2 rows (70.5 / 105,
  105 / 113.5, 69 / 105, 105 / 115.5, 69.5 / 105), every Overview card and Statements bar edge sits
  on a half pixel and Performance's y label column rounds up to a 128th. Every chart label is
  TradingView's HTML line box (16px on a card, 17px on a large chart): a y label's box starts 8
  above its value row (0 / 32.25 / 64.5 / 96.75 / 129), the x labels' at 145, and each `text`'s
  `y` is its box top plus the offset an HTML line box with the label's font measures at the
  window's ratio (12 on a card and 13 on a large chart on macOS, at 1 and 2). The specs read that
  offset in the page, never a constant, since the Linux runner's font has its own. The glyphs
  land on TradingView's pixel rows: a card's y labels ink 4–11 / 36–43 / 69–76 / 101–108 /
  133–140 and its x labels 149–156 under the pane's top at a ratio of 1 (8–24 … 266–282, 298–314
  at 2), a large chart's 4–12 … 133–141 and 149–157; the Earnings FORECAST chip 116–123. Grouped bars take
  slot / 22 a side (Earnings 66.77 at 1916, TradingView 66.76); a 0 or a value under a pixel
  draws a 1px bar (AAOI's 2019 operating cash flow).
- **Overview Earnings** (`financials-overview.spec.ts`):
  - The EPS card's zero is the middle rule. Quarterly (−0.16 … 0.16, the default) draws it as the
    ink baseline at 72 with a bold 0.00; Annual (−1.20 … 1.20) draws five grid rules and a regular
    0.00, as TradingView's arithmetic lands one on exactly 0 and not the other
    (`boldRuleIndex`). The Revenue card's zero, the bottom rule, is always the ink baseline with a
    bold 0.00.
  - A card switches to Annual: the four newest years and the next, dated.
  - Without the quote document Annual is disabled and Quarterly is dated as in Phase 3.
- **Overview profile and Segment revenue** (`financials-overview.spec.ts`, AAOI):
  - Key facts' eight values in order, ending "1997", "4.69 K", "Chih Hsiang Lin", "ao-inc.com".
    The Website link has `href` `http://www.ao-inc.com/`, `target="_blank"`, the `rel` and one
    `svg.fin-ext`; it is its cell's width and one value line tall (28 at the default 930 area, 30
    from a 958 area), and a point 6px inside the cell's right edge turns it and its glyph
    `rgb(41, 98, 255)`.
  - Key facts' steps (TradingView's breakpoint classes): one per row at a 547 area, two at 548
    and 957, four at 958; under 958 the label 14px/18px and the value 18px/28px, the Website item
    46 tall, its link 28 with the glyph 6 under the link's top; at 958 16px/24px, 20px/30px, 54,
    30 and 7. About's label stays 16px/24px. The cards beside them are one column at 547, 548 and
    957 and two at 958; Capital structure stacks at 547 (the waterfall at the card's width, the
    legend 12 under it, rows 24, 24, 24 and 25, the card 272 tall at 451 as TradingView's) and
    sits beside its legend from 548 (244 + 20 + 244 there). Under 958 Ownership stacks: its donut
    centred 32 under the card's top, the list 12 under it from the card's left (the card 252
    tall); at 958 the list is at x 200 beside the donut (192 tall). Every fact label is one line;
    at 958 the long ones end in an ellipsis.
  - The fund stat grids (`financials-profile.spec.ts`, SPY): one per row at a 701 area (gap
    20px, values 16px, the Home page link 98.95 wide), two at 702 and 957, three at 958 and 1213,
    four at 1214, five at 1854 (values 18px, the link 107); the link is 28 tall and its glyph 4
    under the value line's top at every step. Under 1214 Top 10 is one list of ten under one
    head, rows 49 apart (the right table's head is visually hidden); from 1214 the two tables sit
    side by side, as TradingView's. From the title's top the 40px head is at 36, the first row at
    76, each row's 1px rule on its top, the weight row's rule at 566 (272 with two tables) and its
    caption 41 under it.
  - About: the text box is 72px tall. Focus "Show more" and press Enter: "Show less" is focused,
    `aria-expanded="true"`, 8px under the text; click it to collapse. An `about` of "A short
    text." has no button.
  - Hover the By source/business donut at (12, 79) inside its SVG, Data Center's middle at
    9 o'clock on the 68px ring. The tooltip's text matches `/195\.65\sMUSD \(42\.93%\)/`: the
    unit is its own span, so the text content has no space before it.
  - `readPendingFinancialsFixture('aaoi', 'quote')` twice, then the ready fixture: three slot
    skeletons, three About lines and two donut skeletons while the scan facts render, then "1997".
  - `readQuoteRevisionOneFixture('aaoi')`: "Not available yet" in the three slots and under About,
    the Segment revenue line, and no Segments chevron.
  - `readQuoteWithoutSegmentsFixture('aaoi', 'bySource')` and `('aaoi', 'both')` for the card line
    and the section line.
- **Segments** (`financials-segments.spec.ts`):
  - Select the `Segments` tab in the `Financials sections` navigation; the view opens on
    Overview. The wide tests run at 1916×1038 (a 1566px analysis area, as TradingView's).
  - The blocks are regions named "By source" and "By country"; each chart is the `img` named
    "By source revenue, stacked by segment, 2019 to 2025".
  - A year's stack is the `g[clip-path]` centred on its year label (within half a pixel: its
    edges snap). AAOI 2025 By source: clip rect y 15 (TradingView's 14.53 top, painted from row
    15), width 116, height 126, rx 2; three segments from the zero value row at 137 (71 / 19 /
    15), the 0.32px Fiber-to-the-Home segment snapped away as on TradingView, no "Other".
  - "Earlier periods" pages one block (2012–2018, then 2010–2016) while the other stays, and the
    axis labels stay 480.00 M … 0.00.
  - Hover a column for the tooltip. By country's box bottom sits 4px above the top rule (SVG
    y 3.5); By source's sits lower because `ChartTooltip` keeps every tab's first chart's
    tooltip inside the scroller.
  - AAPL's axis tops at 440.00 B with 13 chips; KO's 14th chip and its row accent are
    `rgb(247, 82, 95)`; JPM's axis tops at 200.00 B, Reconciling Items is chip 8 and draws nothing
    in 2025.
  - Loading: a pending quote, and `{ ...readQuoteRevisionOneFixture('aaoi'), refreshing: true }`,
    each followed by the ready fixture.
  - The lines: one mock answering per chart key, AAOI at revision 1, AAPL with `quote: null` and
    `sections.quote: 'unavailable'`, KO with both breakdowns missing, JPM without By country.
  - 750px: a 1101×1038 window; the `More sections` menu holds Segments and the bars are the pitch
    less 32 (49.2px on macOS).
  - Seven years (AAOI By source cut to 2019–2025): no pager, seven labels at (i + 0.5) × plot / 7;
    one year (ACHR-shaped): one 116px bar centred on the plot.
- **Cash (SEC content revision 3):** NVDA's fixture counts its marketable equity securities, as
  TradingView does.
  - Statements → Balance sheet: click `Show Total assets breakdown`, then `Show Total current
    assets breakdown`. "Cash and short term investments" reads 62.56 B for 2025 (SEC's FY2026)
    and 99.37 B for Q2 '26 (SEC's 2027-Q2).
  - Statistics: "Cash per share" reads 2.55 for 2025 and 4.09 for Current.
  - Overview: the Debt level and coverage chart's `img` name lists "Cash & equivalents 62.56 B USD"
    for 2025.
  - Quarterly book-value rows: see Share counts (SEC content revision 5) below.
- **Share counts (SEC content revision 5):** NVDA's 10-Qs show the quarter-end count only in the
  equity statement, which the worker reads from the 10-Q's XBRL instance; the fixture reads the
  committed excerpts of the two 10-Qs the worker picks from the trimmed submissions file
  (2026-07-26, then 2025-10-26).
  - Statistics → Quarterly: "Total common shares outstanding" reads 24.15 B for Q2 '26, 24.22 B
    for Q1 '26, 24.30 B for Q3 '25 and 24.51 B for Q3 '24; "Book value per share" reads 9.48,
    8.07, 4.89 and 2.69, TradingView's figures under TradingView's labels.
    Q1 '24 (SEC's 2025-Q1) stays "—": its 10-Q is older than the trimmed submissions file.
  - "Net current asset value per share" reads 4.39 for Q2 '26 where TradingView prints 0.45: its
    quarterly NCAV is not its annual formula and is not reproducible (financials.md, Known limits
    of the ratio tabs).
  - Current: "Book value per share" 9.48. "Total common shares outstanding" reads 24.10 B, the
    10-Q cover's count, as TradingView's Current. AAOI's Current reads 84.57 M, its cover
    (TradingView's own 84.91 M).
  - META has no app fixture. In production its cover counts Class A and Class B: "Total common
    shares outstanding" reads the Class A count (2.19 B for Q4 '24 to 2.21 B for Q3 '26), and the
    per-share rows divide by both classes (book value per share 72.07 to 106.57), TradingView's
    figures (its 106.56 at Q3 '26 divides by the cover's classes). ABNB and EZPW the same.
  - XOM has no app fixture. In production its Statements read Exxon Mobil Corp's years and the
    holding company's 10-Q (FY2007–FY2025, quarters through Q2 '26) with `statementSource` `sec`;
    TradingView's net income for 2021–2025 is 23.04, 55.74, 36.01, 33.68 and 28.84 B, TTM
    32.76 B. "Diluted shares outstanding" reads XOM's basic count (4.31 B for 2025), as
    TradingView, and the weighted per-share Statistics rows have values. Total revenue (285.64 B
    for 2021 against 280.51 B), total debt and some balance rows differ, and gross profit and
    EBITDA are hidden: financials.md, Known limits (XOM on the SEC statements).
- **Debt (SEC content revision 4):** AAOI's fixture counts its convertible notes as long-term
  debt, as TradingView does.
  - Overview (an 801 × 1038 window): the Debt level and coverage chart's `img` name lists "2025:
    Debt 214.72 M USD" on the ±400 M axis TradingView draws, and Quarterly "Q2 '26: Debt 264.54 M
    USD". TradingView shows 248.08 M for 2025; the rest is AAOI's bank acceptances, a figure
    companyfacts do not hold.
  - Statements → Balance sheet: click `Show Total liabilities breakdown`, then `Show Total
    non-current liabilities breakdown`. "Long term debt" reads 147.85 M for 2024 and 177.22 M for
    2025, and "Other non-current liabilities" 0.00.
  - Statistics: return on invested capital reads −5.94 for 2025, as TradingView
    (`financials-statistics-engine`).
- **Phone** (`financials-phone.spec.ts`): the drawer path above for AAOI and SPY. At 390 every
  section is a pill in the sideways row; tap or click it (Playwright scrolls a pill in before it
  presses it). To prove a
  regression test catches the old layout, revert the app files and run it: on #663's pre-fix code
  its five defect tests fail (label column 370, labels −0.63px apart, Symbol cell 117.5, the
  sunburst 320 wide at x 35, Metrics 38) and the path test passes. On #663's code the next eight
  fail: the pill row at x 18 and 354 wide, Returns' 73/52.8px columns with every value
  overflowing, every payout cell clipped (scrollWidth 390), Performance bars 1px, the fund's
  amount bars 1px, eight waterfall steps, the list 648 above the sunburst's foot, pagers 28.
- **Proof:** the spec's assertions plus a screenshot of the view in both themes.

## Check by hand

The specs cannot prove these:

- **SEC content revision 6 in production**, after each bank's rebuild: JPM, BAC, WFC, GS and USB
  (each tags deposits, net interest income and non-interest income) show TradingView's banking
  rows once their quote is ready; SCHW (`report_type` `other`, no non-interest income total), AXP
  (`other`, though its document has banking rows) and BRK.B stay industrial. Compare JPM's Income statement against TradingView's in-chart table (the
  equal and the FactSet-moved rows are listed in financials.md, Known limits, Banking template
  figures).
- **SEC content revision 5 on filers without an app fixture**, after the revision 5 rebuild in
  production, against TradingView's in-chart Statements: VKTX's Free cash flow equals its operating
  cash flow (2024 −87.79 M); GE's 2021 revenue is 74.20 B, not the restated 56.47 B; SNA's 2025
  total debt is 1.29 B with its notes payable; EBS's 2022 short-term debt is 963.1 M, not 1.92 B;
  BRK.B's equity-method income is Pretax equity in earnings (TTM −4.55 B). The cutoff's per-share
  guards: FCX's 2008 diluted EPS is −14.86 on 763.00 M diluted shares (not −29.72 on 382.00 M),
  and BALL's 2009 diluted shares are 379.96 M (not 379.96 K). Both were read in the app from
  answers built from their cached companyfacts; `financials-company-facts.test.mts` holds the
  rules. HEI's FY2016 and FY2017 diluted EPS are 1.17 and 1.37 (TradingView 1.1731 and 1.3696),
  its FY2017 quarters 0.30, 0.34, 0.34 and 0.39; PSA's 2008 diluted EPS is 4.18, not −0.04.
  Amendments repeating a filing from before a split: YYAI's FY2022 diluted EPS is −10,768 (not
  −269.2) and GNLN's 2022 Q2 diluted shares are 66,750 (not 6,675).
- **Axis ticks against TradingView's pages.** Every chart follows TradingView's step rule over
  every column it holds. For example AAOI Annual EPS reads 12 / 8 / 4 / 0 / −4 on TradingView,
  AAPL Quarterly income 0–160 B by 40 B, and AAPL's Performance net margin
  20 / 22 / 24 / 26 / 28%. Where our history is longer than TradingView's logged-out window, the
  axis can be coarser than its page (KO Quarterly cash flow: ±16 B here, ±7 B there).
  `tests/financials-bounded-scale.test.mts` pins 88 measured axes (the 86 distinct Statements,
  Statistics and card axes, MRNA's two); re-measure with the chart's own props (walk the React
  fiber up from a `[class*=verticalScale-]` element to the props holding `seriesArray`).
- **Forecast hatch and chip geometry** in both themes. No unit test can render it: the plot has
  no measured width server-side.
- **The red relative dates and the other session glyphs.** The spec checks only KO's sun; the rest
  is unit-tested. At the fixture clock, JPM reads "In 3 days" in red with a sun and TSM "In 5 days"
  in red with no mark. AAPL's date has a moon.
- **The forward rows arriving mid-visit** (37 → 43), and their Current against TradingView's
  Statistics page (P/E forward differs by design).
- **Focus handed from the loading frame, then Annual disabled.** Annual focused in the frame, the
  block arriving with the quote pending, then the quote failing: focus should land on Quarterly.
  No spec runs that sequence.
- **Live data after a deploy.** Use the first-deploy check in `docs/architecture/financials.md`
  § Operations: the quote status row, `financials_runs.quote_sessions`, and a ready
  `tradingview-quote` document for a viewed symbol. For the profile and segments, use the content
  revision 2 check there: the revision, block-status and `aboutSource` queries. The mocks never
  open a socket, call the symbol description endpoint or ask Yahoo.
- **About against TradingView's chart.** The fixtures hold stand-ins, so only live data proves the
  text. On a signed-in production session, compare the About's length with the in-chart About on
  TradingView (KO 793 characters, JPM 1540) and check that Show more appears.
- **Fund sources after a deploy.** The fund health queries in `docs/architecture/financials.md`
  § Operations: both fund status rows enabled and beating, `financials_runs.fund_sessions` and
  `fund_series_sessions` rising, a ready `tradingview-fund` and `tradingview-fund-series` document
  for a viewed ETF. The mocks never open the fund session or the chart socket.
- **AUM against TradingView's chart.** Hover SPY's AUM on a recent session and compare the value
  with TradingView's Profile tooltip; the series is TradingView's own, so they must agree.
- **Colours past the fourteenth series.** No fixture has more than 14 labels. The 19-colour cycle
  (series 20 takes colour 1) is unit-tested in `financials-segment-series.test.mts`; a company
  with more labels needs a live document.

## App ↔ gallery parity

The approved design is `design/gallery/components/financials-statements.html`,
`financials-overview.html`, `financials-statistics.html`, `financials-charts.html`,
`financials-earnings-dividends.html`, `financials-segments.html` and `financials-view.html`. Cover every drawn specimen in both themes, not only the default view. Compare them with a throwaway spec (`tests/e2e/zz-*.tmp.spec.ts`, deleted
afterwards) that does the following:
- opens the view at a 1916×1038 viewport with a real stored document. AAPL's SEC and TradingView
  documents can be read from production with read-only psql
  (`public.financials_documents`);
- opens the gallery page over `file://` in a second tab of the same context;
- probes both with one structural `evaluate`: rects relative to the header's top-left corner,
  and computed styles.

Switch themes through the stored layout and a reload (Gotchas below), never by poking
`data-theme`. Expect differences only where the data differs (title width, the y-axis label
column, bar heights). The app's analysis area is the window − 350, as TradingView's, so a
1916 window gives the gallery's 1566. For a second engine, open the gallery page in Selenium and
compare its screenshot with Playwright's.

- **Segments and the Overview's Phase 5 specimens.** The gallery draws them from the committed
  fixtures' data, so the app matches cell for cell. Open the app at 1916×1038: that gives the
  gallery's 1566px area.
- **Phone frames** (`financials-view.html`, `financials-statements.html`, `financials-overview.html`,
  `financials-profile.html`, the "phone — a 390px window" sections; every frame is a true 390
  window, its edge an outline or ring): open the app at 390 × 844 with `isMobile` and
  `hasTouch` through the drawer, and probe the gallery's `.pc-fin-frame.is-phone` with rects
  relative to the frame (Statements: the header; Holdings: the table; the sunburst: its box). On
  2026-10-19 every probed rect matched within 1px in both themes. Known differences: the header
  logo (the app draws the symbol's logo), the 2025 cell's box (the specimen trims it to the 74px
  beside the column; its text ends at 274 in both), and the table thumb (the app's sticks to the
  scroller's bottom). For Selenium, render the gallery section in a standalone page and the app
  snapshot inside a 390 × 844 iframe (headless Chrome will not size a window under 500).
  The second round (the overview cards, the pill row and pagers, Returns, the payout history and
  What's in the fund) probes each card's SVG relative to itself (bars, rules, points, labels with
  their size, weight and fill, the head and legend), the `.fin-subtabs` row relative to itself,
  and each table relative to itself; on 2026-10-19 all matched within 1px, colours equal. Two
  readings are noise, not differences: a `<line>` inside the hatch `<pattern>` has no layout box,
  and Returns' empty corner cell has no text box. A standalone gallery page in Selenium can be
  shot before a skeleton's 140ms fade-in; take the screenshot again once the page has settled.
- **The fund Profile** (`financials-profile.html`): open SPY at 1916×3400 (sections fit, so element
  screenshots are not clipped by the scroller) and pair `.fin-*` with `.pc-fin-*` per section,
  rects relative to each element's `section`. The SPY fixture's 1M AUM and flows window is the
  specimen's, so the chart labels and bars match. For Selenium, serialize the rendered page (CSS
  rules inlined, font URLs as data URIs, scripts dropped) and render that file in both engines.
  Known Profile differences: the Issuer has no
  chevron link (there is no issuer page); the Dividend payout history title carries its 8px as
  padding instead of margin (same text position); the "Stocks" arc label follows the arc's middle.
- Known differences, so nobody chases them:
  - the app's By source tooltip sits 27.5px lower than the specimen's (box bottom at SVG y 31.0
    against 3.5), because `ChartTooltip`
    keeps the first chart's tooltip inside the scroller;
  - in the gallery, the table thumbs of lower Segments blocks stick to the bottom of the browser
    window (`position: sticky`); the app places them correctly;
  - a live pager carries `aria-disabled="false"` in the app and no attribute in the gallery.

## MCP: `get_financials`

- Unit proof, no network: `npm --prefix app/procharts run test:mcp-financials`. It mocks
  `/api/financials` and drives the tool through `callMcpTool` and an in-memory MCP client in both
  scopes.
- Bundle proof: `node packages/mcp/build.mjs`, then run `packages/mcp/dist/index.js` over stdio
  with `PROCHARTING_API_URL` set to a loopback stub that answers the committed fixtures
  (`app/procharts/tests/fixtures/financials/<name>-ready.json`). `tools/list` must include
  `get_financials`; AAPL statements and overview, BRK.B statistics and KO dividends answer
  `ready`, TSM and SPY `source-not-offered`. MNST statistics send 19 all-null share-based rows and
  the note "SEC filings through Q2 '26 predate a stock split. …", MNST overview's Valuation ratios
  answers `split-window`, KO statistics carry the SEC-lag note, and no answer contains "-for-".
- Live proof needs a fresh `PROCHARTING_ACCESS_TOKEN` (Supabase access tokens last about an hour):

  ```bash
  npx -y @modelcontextprotocol/inspector --cli \
    -e PROCHARTING_API_URL=https://procharts.thefiscalwire.com \
    -e PROCHARTING_ACCESS_TOKEN="$PROCHARTING_ACCESS_TOKEN" \
    node packages/mcp/dist/index.js \
    --method tools/call --tool-name get_financials --tool-arg symbol=AAPL
  ```

  Expect `ready` with `source: "sec"`, then repeat with `section=statistics`, `section=overview`,
  `section=dividends` (KO), `symbol=BRK.B`, `symbol=TSM` and `symbol=SPY` (the last two
  `source-not-offered`). `symbol=JPM` answers its SEC banking rows (`bank-` ids, Net revenue first), the
  same answer whatever TradingView's `report_type` is: the tool never reads it. `symbol=AXP`
  answers banking rows too, while its screen shows the industrial ones. A symbol nobody opened recently answers `pending` first; call again after
  `retryAfterSeconds`.

## Native data layer

- Unit proof, no network: `cd app/mobile && pnpm typecheck && pnpm test`. The `financials-*`
  suites drive the poll loop on a hand-moved clock, the API clients against mocked `fetch`, and the
  shared models from plain Node (which resolves imports as Metro does). `financials-shared-models`
  deletes `Intl.DisplayNames` to run the Hermes fallback. `metro-proxy.test.mts` pins the web
  preview's financials and asset-details proxying. In `app/procharts`,
  `financial-number-format-half-even.test.mts` (part of `test:financials-view`) runs the
  formatter on a half-even Intl, Hermes's tie rounding, and expects the website's digits.
- Hermes proof (the app's real engine; findings in
  [mobile.md](../../../../docs/architecture/mobile.md#financials-data-layer-featuresfinancials-phase-7-wave-4)).
  Taps cannot reach the Simulator here, so make a temporary probe the entry (`index.ts`) that
  renders the shared builders' results on the committed fixtures, plus `fetchStockInstrument` and
  `startFinancialsPoller` against production. Then `expo prebuild --platform ios` (run
  `pod install` with `LANG=en_US.UTF-8`), build Release for the Simulator with `xcodebuild`,
  screenshot with `xcrun simctl io <udid> screenshot`, and delete the probe. A bogus token must end
  `signed-out` after token reads `[false, true]`; SPY's instrument is `fund`/`etf`.
- The Expo web suite (`app/mobile` `playwright test`) proves Metro still bundles with the extra
  `watchFolders`, and runs the screens below.

## Native screens

- `cd app/mobile && npx playwright test tests/financials*.spec.ts` (Expo web at 402 × 874): the
  tabs and states, Profile, Holdings, the Statements chart, Statistics, Earnings, Dividends,
  Segments, the Overview charts and cards, the fund charts and series. `tests/financials-route.ts` signs in
  against stubbed account services (the UI login), lists AAOI, SPY and VXX, and answers
  `/api/asset-details` and `/api/financials` from `app/procharts/tests/fixtures/financials` by
  path.
- Parity with the gallery: RN-web renders to DOM, so read the same boxes in Expo web and in
  `design/gallery/components/native-financials.html?view=<view>` (section titles, pills, table
  head and rows). The app's header sits 6px higher than the gallery's (the gallery's price row is
  44 tall, the app's 38); compare below the tab row. Serve `design/` (not `design/gallery`), or the
  page's `../../tokens.css` 404s. Chart widths hanging on an axis label differ by up to about 3px
  (the gallery measured Rubik); heights, rows and gaps are exact.
- `onScrollBeginDrag` does not fire on react-native-web: dismissal on scroll, and tooltips hanging
  over earlier siblings, are proven only in the iOS Simulator.
- "Price as of" depends on the clock: the Overview drops a close too old to price the page, so a
  fixture captured weeks ago shows no meta.
- On iOS, taps cannot reach the Simulator here: prove the native rendering with a Release build
  and an `index.ts` probe (see [Native data layer](#native-data-layer)).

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
