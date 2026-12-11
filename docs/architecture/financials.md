# Financials (SEC statements, TradingView history and quote, Yahoo payouts)

How company financials reach the app. The scanner's financials worker fetches four sources and
stores one document per entity and source:

- SEC companyfacts;
- TradingView's statement history (the `america/scan` REST);
- TradingView's quote websocket: annual estimates, report dates, forward ratios, payout history,
  the company profile and segment revenue. The quote step also asks TradingView's symbol
  description endpoint for the About text;
- Yahoo's dividend events, the payout fallback;
- for funds (Phase 6): the quote websocket's fund session (fund info, classification, exposure,
  regions, up to 1,000 holdings, payouts) and TradingView's chart websocket (daily AUM and fund
  flows) ([Fund Profile](#fund-profile-phase-6)). The fund step also asks TradingView's
  `global/scan` REST for the holdings' and the issuer's logo ids.

The scanner serves them on `GET /financials`. The app's `GET /api/financials` puts an account
check, per-account limits and a cache in front, and adds the lake closes the ratio tabs need
([Ratio data](#ratio-data)). The Financials view in the chart workspace reads it
([The view](#the-view)). Its design is `design/DESIGN.md` § Financials view.

- Phase 2 built the shell and the Statements tab.
- Phase 3 built the Overview and Statistics tabs.
- Phase 4 built the Earnings and Dividends tabs, the quote and Yahoo sources, the Overview Earnings
  cards' Annual mode and the Statistics forward rows.
- Phase 5 built the Segments tab, the Overview's Segment revenue cards and the Key facts profile
  (Founded, CEO, Website and About), all from the quote document's content revision 2.
- Phase 6 built the fund Profile (Overview and Holdings) for ETFs and ETNs, with its own sources:
  the fund scan, the fund session and the fund series ([Fund Profile](#fund-profile-phase-6)).
- Phase 7 wave 1 added the MCP tool `get_financials`: SEC statements and statistics only. Wave 2
  (G6d) added the Overview's SEC cards and the Dividends FY table, `omittedRows`, and the
  `source-not-offered` reason for every TradingView section
  ([MCP: `get_financials`](#mcp-get_financials-phase-7-waves-1-and-2)).

## Data path

```
SEC: ticker map, submissions, companyfacts ───────┐
TradingView america/scan history columns ─────────┤
TradingView quote websocket (data.tradingview.com) ┼─> financials worker (scanner leader only)
TradingView chart websocket (fund AUM and flows) ──┤
TradingView symbol description (About, REST) ─────┤
TradingView global/scan (fund logo ids, REST) ────┤
Yahoo v8 chart dividend events (payout fallback) ──┘
  -> financials_* tables (migrations 044, 045 and 046)
  -> scanner GET /financials?symbol=BRK.B  (+ period-end and settled closes from market_candles)
  -> app GET /api/financials?symbol=STOCK:BRK-B (Bearer session, admission, memory + Redis cache)
  -> the view computes Statistics and the Overview in the browser (features/financials/lib/)
```

- A page view never calls a provider. It reads what is stored. When a document it needs is missing
  or older than a day, it raises a request that the worker serves.
- Shared code lives in `packages/scanner-core/src/financials/`. The scanner and the app import it by
  relative path:
  - `document.ts`: the stored documents. Series run oldest to newest, and a missing value is `null`,
    never `0`.
  - `identity.ts` and `sec-identity.ts`: identity helpers.
  - The normalizers, `concept-map.ts`, `period-derivation.ts`, `tradingview-fields.ts`,
    `tradingview-quote-fields.ts` and `read-tradingview-symbol-description.ts`.
- The wire contract is `app/procharts/types/financials.ts` (`FinancialsResponse`: Ready, Pending or
  Unavailable). `services/scanner/src/financials-endpoint.ts` mirrors those types, because the
  scanner image does not contain the app.

## Sources per section

Each table or chart in the view has one source. A row from any other source is drawn plain, as
TradingView draws every row (G2e dropped the "TV" badge); the view models keep the row's source
(`badgeSource` on a statement row, `badge` on a Statistics row), because `get_financials` leaves
such rows out (`design/DESIGN.md` § Financials view, Row sources). The worker stores six documents: SEC
statements, the TradingView scan document (a company's history, or a fund's scan document), the
TradingView quote document, the Yahoo dividends document, and for a fund its fund document and its
series document.

| Surface | Source | Stored today | Rows that differ, and their treatment |
| --- | --- | --- | --- |
| Statements (10-K/10-Q filers) | SEC companyfacts | Yes | Per-share rows of multi-class issuers (BRK.A/B, GOOG/L): TradingView per class (the model's `badgeSource`). The response flags these issuers with `multiClassIssuer`, and their SEC document leaves the per-share and share-count rows empty |
| Statements (20-F, ADR, OTC, no CIK) | TradingView headline history | Yes | No note row for ADRs: TradingView's head reads only "Currency: USD", its figures already per ADR |
| Statistics (10-K/10-Q filers), the Current column included | Computed in the browser: SEC statements, SEC share counts (`supplementaryRows`), lake closes (`prices`) | Inputs; the forward rows Yes | Free float, Number of employees, Number of shareholders: Current only, from the stored TradingView scalars, badged; history shows —. Multi-class issuers: P/E and the weighted per-share rows on TradingView's per-class figures, badged. The six forward rows are TradingView's own forward ratios from the quote document, badged; their Current is re-priced at the settled close ([Forward rows](#forward-rows)) |
| Statistics (20-F, ADR, OTC, no CIK) | Computed: TradingView headline history and scalars, lake closes | Inputs | Only the rows that history supports; Current-only rows show — in history; no forward rows; no badges; the "USD · per ADR" note row for ADRs |
| Overview: Key facts, Ownership, Capital structure, Valuation summary, Earnings, Dividend summary | TradingView, price values re-priced at the settled close | Yes | Key facts Founded, CEO, Website and About read the quote document's `profile` block; About is TradingView's symbol description text. The Earnings cards' Annual mode reads the quote document's annual EPS and revenue; every reported quarter's Date comes from its report dates |
| Overview: Valuation ratios, Performance, Revenue to profit conversion, Dividend history, Financial health | SEC, plus lake closes for ratios | Yes | A company without SEC statements gets Valuation ratios, Performance, Dividend history and Debt level from TradingView history; the other two cards show the unavailable line |
| Overview and Segments tab: Segment revenue | The quote document's `segments` block (`revenue_seg_by_business_h`, `revenue_seg_by_region_h`) | Yes | Values as TradingView publishes them, in the quote document's currency. A negative value is shown as no value ([The view](#the-view), Segments tab) |
| Earnings tab | Quarterly: the scan document (`earnings_fq_h`, `revenues_fq_h`). Annual, forecast years and report dates: the quote document | Yes | EPS is adjusted, on a consensus basis, titled "EPS (adjusted)". It differs from Statements' GAAP EPS by design |
| Dividends tab: top stats | TradingView scalars | Yes | — |
| Dividends tab: FY chart and Metrics table | SEC dividends declared per share, the engine's diluted EPS, lake closes; without SEC statements, TradingView's annual dividends per share and EPS | Yes | — |
| Dividends tab: payout history | The quote document's payouts, else Yahoo's dividend events (ex-date and amount only) | Yes | One source per table, never merged. Yahoo rows print — for record date, payment date and frequency, under a source note |
| Fund Profile: Key stats, Returns | The fund scan document (`america/scan`, `FUND_SCAN_COLUMNS`) | Yes | — |
| Fund Profile: Fund info, About, Classification, What's in the fund, Top 10, Holdings, Dividends | The fund document (the quote websocket's fund session, `tradingview-fund`) | Yes | Classification codes print our own labels; a code we have no label for hides its row. An ETN draws no Classification, exposure, holdings or dividends |
| Fund Profile: AUM, Fund Flows | The series document (the chart websocket, `tradingview-fund-series`) | Yes | AUM keeps every session, flows the last 400 days |

Decisions behind the table:

- **TradingView quote websocket.** A leader-only adapter in the scanner's financials worker
  ([TradingView quote websocket](#tradingview-quote-websocket)). Funds have sources of their own
  (`tradingview-fund`, `tradingview-fund-series`), each with its own size cap, pause and failure
  counts ([Fund Profile](#fund-profile-phase-6)). It is an unofficial protocol, so it runs paced,
  budgeted and behind a circuit, outside the claim that TradingView's scan and SEC settle.
- **Yahoo dividend fallback.** Payout history falls back to Yahoo's dividend events (ex-date and
  amount) for a payer whose quote document does not cover its payouts, never for a depositary
  receipt ([Yahoo payout fallback](#yahoo-payout-fallback)).
- **Profile and segments from the quote document.** Founded, CEO, Website, About and both segment
  breakdowns come from the quote websocket the worker already opens, so they need no migration, no
  new wire section and no new source. About is the text TradingView's own chart shows. That text
  comes from its symbol description endpoint and differs from the websocket's
  `business_description` for most companies (KO 793 characters against 349, JPM 1540 against 970)
  ([TradingView symbol description](#tradingview-symbol-description)).
- **Entry point: Metrics.** The details-header grid button becomes Metrics, as on TradingView, and
  replaces that button's Advanced view action. Advanced view stays on the watchlist header.

## Identity

One stock has five spellings (`identity.ts`):

| Spelling | Example | Used by |
| --- | --- | --- |
| Chart key | `STOCK:BRK-B` | The app route's `?symbol=`. Only the `STOCK:` form is a stock: a bare key belongs to another venue (`AAPL` is Binance spot) |
| Directory key | `BRK.B` | `symbol_directory.symbol` and every financials table; `toFinancialsSymbol` turns a dash class share into it and rejects anything that cannot be one |
| SEC ticker | `BRK-B` | `company_tickers_exchange.json` (`toSecTicker`) |
| TradingView ticker | `NYSE:BRK.B` | The scanner request and the quote session (`toTradingViewTicker`; TradingView accepts the dot form) |
| Yahoo symbol | `BRK.B`, then `BRK-B` | The Yahoo chart request (`toYahooSymbols`). The directory key is asked first; a dot class share's dash form (`BRK-B`, units `AAC.U` → `AAC-UN`) is asked once, only after Yahoo answered Not Found, because the dot shape is also a Yahoo exchange suffix (`VOD.L`). Ported from the app's `yahooDotSuffixAlternative`, which the scanner image cannot import |

- **View kind** comes from the directory row (`resolveFinancialsViewKind` in `financials-db.ts`):
  - `fund` for ETFs, mutual funds and ETNs. This is `isFundListing`, TradingView's own ETF rule, the
    same one `app/procharts/lib/asset-performance.ts` uses.
  - `company` for stocks, depositary receipts and other funds (closed-end funds file statements).
  - `none` for anything else, which `/financials` answers as `unsupported-instrument`.
  - `untyped` for a `fund` whose `instrument_typespecs` is NULL: no directory pass has written
    them, so an ETF cannot be told from a closed-end fund. The written empty array is an answer and
    still resolves to `company`. `/financials` answers 202 without registering the symbol, and a
    pass that claims an existing row fetches nothing and stores it as `none`
    ([Scanner endpoint](#scanner-endpoint), [Worker](#worker)). `untyped` is never stored.
- **CIK.** It comes from SEC's ticker map and is resolved only for the `company` view kind. A
  symbol with no CIK gets its statements from TradingView.
  - `identity_checked_at` records that the lookup ran. A checked row without a CIK means SEC lists
    no filer for the symbol.
  - While SEC is disabled the lookup does not run, so a company's identity is left as it was
    (unchecked for a new row). Once SEC is enabled, a view, the viewed-stale trigger and the
    prewarm trigger all ask for the lookup.
- **Multi-class issuer.** More than one listed common class reports under one CIK (BRK.A/BRK.B,
  GOOG/GOOGL; not AAPL).
  - The candidates are the CIK's tickers in SEC's map, minus OTC and exchange-less rows and
    preferred, warrant, unit and rights suffixes.
  - The symbol directory then confirms which candidates are common stock or depositary receipts.
    SEC lists notes under the company's CIK (Alphabet's `GOOGM`, Southern Co's `SOJD`), and
    TradingView types them as preferred.
  - For such an issuer the view takes per-share rows from TradingView, per class (Sources per
    section above).
  - The SEC document itself leaves every per-share and share-count row empty and
    `sharesOutstanding` `[]`, because the filer's figures belong to one class (BRK's are Class A).
    The worker passes the flag to the normalizer (`multiClassIssuer` option).
- **Successor filers.** SEC's ticker map can move a ticker to a new holding company before its
  history moves. `findSecPredecessorCik` (`sec-identity.ts`) maps such a filer to the CIK its
  history is filed under: XOM's ExxonMobil Holdings Corp (0002115436, one 10-Q, filed
  2026-08-03) to Exxon Mobil Corp (0000034088). The worker downloads both companyfacts bodies and
  the normalizer reads them as one filer ([SEC statements](#sec-statements)). The document and
  its row keep the successor's CIK. The map is written by hand: a new holding company needs an
  entry.
- **`sec-identity.ts`** holds `toHyphenClassShare`, `findSecCik` (the parser for EDGAR's entity
  search) and `findSecPredecessorCik`. `app/api/stocks/stock-events.ts` imports and re-exports
  the first two. The worker resolves CIKs from the ticker map, not from entity search.

## SEC statements

`normalizeCompanyFacts` (`normalize-company-facts.ts`) turns one companyfacts body into a
`SecStatementsDocument`. The output is deterministic for a given body (fixed row, period and concept
order, no clock), so the worker can compare hashes.

- It returns `null` when the filer has no us-gaap statement facts in 10-K or 10-Q filings. That
  covers 20-F and IFRS filers such as TSM, and funds. The worker stores `null` as an `empty`
  document.
- **Successor splice** (`predecessorCompanyFacts`, content revision 5). A successor filer's body
  is read with its predecessor's as one filer's: every successor fact, and the predecessor's facts
  filed before the successor's first 10-K or 10-Q. Where both carry a period the latest filed
  wins, as for any filer, so the successor's comparatives replace the predecessor's figures. XOM
  then has FY2007–FY2025 and its quarters through 2026-Q2, whose cash flows are the successor's
  half year less the predecessor's first quarter. Its net income (23.04 B for 2021, TTM 32.76 B),
  operating and free cash flow and total assets are TradingView's; the rows that differ are in
  [Known limits](#known-limits).
- **Forms.** Only 10-K, 10-Q, their amendments and transition reports count. A proxy statement or an
  S-1 may repeat a figure, but it is not the filer's statement.
- **Periods.** A period is the `(start, end)` of a fact, never the filing's `fy`/`fp`. When several
  filings carry the same concept and period, the latest filed wins, so amendments and restated
  comparatives replace what they correct.
  - Restatement cutoff (content revision 5). A flow fact of fiscal year Y counts only from filings
    that report through the end of Y+1: the 10-K for Y, the 10-Qs and the 10-K for Y+1, and their
    amendments. A year is as the next 10-K states it, which is what TradingView keeps: GE's 2021
    and 2022 revenue is 74.20 and 58.10 B (TradingView 74.17 and 58.12 B), not the FY2023 10-K's
    restated 56.47 and 29.14 B. Quarters take the same cutoff, so they add up to their year. A
    concept and period no filing inside the cutoff tags keeps its later filings, so a concept a
    filer first tags in a later 10-K keeps its value. Balance-sheet instants, the calendar, the
    splits, each period's filing and the supplementary rows still read every filing. Judged on a
    sample of real filers against TradingView's annual and quarterly history: it lost no exact
    cell of the filers checked by name (AAPL, MSFT, WMT, NVDA and BRK among them), and over the
    wider sample it moved about four cells closer for each one it moved farther, a few of those
    once exact.
  - Per-share figures and weighted share counts take the cutoff with three guards, because a
    figure it holds back can be on another basis than the latest filing's, or tagged in the wrong
    unit or with the wrong sign:
    - **Split basis** (`findRebasedPeriods`). In a period whose per-share figure a filing after the
      cutoff restates by a split ratio (an exact multiple, as the [split ledger](#sec-statements)
      reads one), every per-share and share row reads the latest filing. The ledger rescales a held
      figure only for the splits it finds. It misses FCX's 2-for-1 of 2011, which one period shows
      and whose rounded counts (382M to 763M) are not an exact 2, and GOOGL's 20-for-1 of 2022, as
      GOOGL tags no company-wide count. FCX's 2008 diluted EPS is −14.86 on 763M shares
      (TradingView −14.84), not −29.72 on 382M; GOOGL's FY2020 is 2.93 (TradingView 2.9307), not
      58.61. The per-share figure decides, and the counts follow it, so one period keeps one basis.
    - **Scale slips** (`findScaleSlips`, `dropScaleSlips`). A count times EPS is net income, so a
      per-share or share figure about 1000 times off what its own filing's other two imply is
      tagged in the wrong unit: a count in thousands, EPS in thousandths. It never wins over
      another filing's figure for the period on the scale its own filing implies, filed earlier
      or later. BALL's 2009 diluted shares come from its FY2011 10-K (379.96M on today's basis),
      not from the FY2010 10-K, which tagged them in thousands (379,956). HMN's 2015 count is the
      FY2015 10-K's 42.42M, not the FY2016 10-K's 42,424,806,000.
    - **Sign slips** (`findScaleSlips`). A per-share figure whose sign its own filing's net income
      contradicts, both beyond half a cent, loses to another filing's figure for the period on the
      same net income with the sign that net income has. PSA's FY2009 10-K tagged 2008's diluted
      EPS as −0.04 beside 935.2M of net income; it is the FY2010 10-K's 4.18 (TradingView 4.19).
      MUX's 2011 basic EPS is −4.2 on today's basis, not the FY2012 10-K's +0.42 (TradingView
      −4.2964). A filing with another net income restated the period, and a diluted figure can
      differ in sign from net income by its own adjustments (DLPN's 2022 Q2: −0.01 on 178,687 of
      net income, TradingView −0.0115), so neither is a correction.
  - A 10-K's quarterly-data note whose four quarters do not add up (within 1%) to the same
    filing's year is not read. GE's 10-K filed in 2017 tagged segment-sized 2015 quarters.
- **Fiscal calendar** (`period-derivation.ts`):
  - It is derived from the filer's reported year ends.
  - A year is 330 to 380 days and a quarter 80 to 100, so 52/53-week years work.
  - Labels follow the fiscal year a period ends in. AAPL's quarter ending in late June is Q3.
  - Only a year end a 10-K reported gets an annual column. A 10-Q's year-to-date start or
    balance-sheet comparative does not: ExxonMobil Holdings, with one 10-Q, has quarters and no
    year.
- **Quarters.**
  - The fourth quarter is the year minus nine months (`fy-minus-nine-months`).
  - Cash-flow quarters are differences of year-to-date figures (`ytd-difference`).
  - Every quarterly value records its derivation. Per-share and share rows are never derived by
    subtraction; they stay `null`.
  - A subtraction uses inputs on one basis only: no input restated after the earliest input was
    filed, or all of them restated. Otherwise the quarter uses the inputs as they stood on an
    earlier filing day of its total, newest first, or stays `null`.
- **Balance sheet.** Balance-sheet rows are instants at the period end.
- **Splits.** When a later filing restates a weighted share count by a clean ratio, every earlier
  per-share and share figure is put on today's basis. Companyfacts keeps the pre-split figures for
  periods the new filings do not repeat. A split this ledger misses still sets the basis of a
  period a later filing restates by its ratio (Restatement cutoff, Split basis, above).
  - A split takes effect with the first filing on its new basis (`dateStockSplits`). The first
    filing seen restating a period by the split's factor alone is the latest it can be. The
    earliest is the filing after the last one that states a period it restates on the old basis,
    and not before the split before it. Inside that window, the date is the filing that the most
    restatements of a per-share or share figure between two consecutive filings agree with, a
    ratio being the product of the splits between them, and a tie keeps the later filing. HEI's two
    5-for-4 splits of 2018 first showed together (×1.5625), so the second was dated 2019-05-30,
    after the 10-Q of 2018-08-31 and the FY2018 10-K that already show it. It is that 10-Q now, and
    FY2016 and FY2017 diluted EPS are 1.1712 and 1.37 (TradingView 1.1731 and 1.3696).
  - The earliest date comes from the split's own evidence. Without it, later filings that repeat
    pre-split figures unrestated could outvote the restatements and date the split at the filer's
    first filing, before every figure, which erased it: a synthetic 2-for-1 split whose 10-Qs of the
    next year repeat the old year's quarters as first filed. The evidence is the restatements at
    the first restating filing only, because a group can take in the next split of the same factor
    (HEI's quarter to 2018-01-31 joins the first 2018 split's group).
  - A later filing can repeat a pre-split figure after the split: an amendment repeats the filing
    it amends, and a 10-Q can leave a comparative unrestated. So a figure an earlier filing of the
    period already stated is a repeat, never a restatement, and a split's evidence window opens at
    the first filing with the pre-split figure (`collectSplitEvidence`, `findStockSplits`). Opened
    at the repeat, the next restatement was a second split of the same factor, which scaled every
    earlier figure twice: CNVS's 10-Q/A of 2016-11-04 and the 10-Q of 2017-02-14 made a second
    1-for-10, and so did a synthetic 10-K/A filed after a 2-for-1 split (FY2014 EPS 2.265, not
    4.53) and synthetic 10-Qs of the next year repeating the first half unrestated before a 10-K's
    quarterly note restated it.
  - An amendment's figures are on the basis of the filing it amends (`findAmendmentRepeats`). For
    an amendment period whose share counts all repeat earlier filings, the dating skips its facts
    and the adjustment reads them as of the day those counts were first filed; the period's
    per-share figures follow its counts. Without it, the evidence rule above finds GNLN's 1-for-10
    reverse split of 2023 at the 10-Q of 2023-08-14, but the unchanged figures of its 10-K/A of
    2024-01-05 and 10-Q/As of 2024-01-08, which repeat filings from before the split, date it at
    the FY2022 10-K of 2023-03-31, before the 10-Q of 2023-05-15 that is still on the old basis,
    and stay on the old basis themselves (FY2021 diluted EPS −126.8, not −1,268). Matched by value
    alone, a per-share figure can equal one on another basis after rounding (AGIG's −0.01 for the
    third quarter of 2024 on 10.9M and on 31.8M shares), so counts decide.
  - Over the 544 companyfacts bodies of the G6a gate, the dating moves 30 of the 142 ledgers, each
    to an earlier filing. Restatements the ledger explains go from 29,436 to 29,691, and those
    still a split ratio or two apart from 868 to 614, with no filer's count going up (the
    restatements without the amendments' repeats). At 890cf764 it moved 31, CNVS's phantom among
    them (30,413 to 30,681 and 902 to 635 over every restatement). The repeats move three ledgers
    against 890cf764: CNVS loses its second 1-for-10 (Known limits), GNLN's 1-for-10 of 2023 is
    found at the 10-Q of 2023-08-14, not 2024-01-09, and YYAI's 1-for-40 of 2023 is dated at the
    10-Q of 2023-10-05, not the FY2023 10-K of 2023-09-14, which is on the old basis. Over the
    restatements without the amendments' repeats, those three ledgers explain 9 more and leave 9
    fewer a split ratio or two apart.
- **Trailing twelve months.** Flow rows sum the last four consecutive quarters. Balance-sheet rows
  take the latest instant. Per-share and share rows have none.
- **Concept map** (`concept-map.ts`):
  - Rows follow TradingView's order and labels, with kebab-case ids and `parentId` children.
  - For each period, the first source with a value wins. A source is a concept, a formula over
    rows and concepts, or the largest of several concepts.
  - Each concept takes its latest filing on its own. A formula marked `sameFiling` adds an
    optional term only when its figure comes from the filing of the required terms' figures, so
    two concepts that tag one amount in different filings are not summed.
  - Signs follow TradingView, so costs and outflows are negative.
  - A row the filer never tags stays all-null and is kept; the view hides it.
  - Short-term borrowings read `ShortTermBorrowings` before the sum of its components
    (commercial paper and other borrowings), so nothing is counted twice.
  - Current lease liabilities alone count as short-term debt only beside a known long-term debt
    (META has no current debt but has current leases).
  - Total debt needs long-term debt. When long-term debt is untagged, total and net debt are
    `null`, not the short-term part.
- **Banking template** (`BANK_ROW_DEFINITIONS`, content revision 6). TradingView draws a bank's
  statements from another template, picked by its own per-symbol `report_type` (the quote
  document's `layout.reportType`, stored since quote revision 3): JPM, COF, USB and GS `banking`,
  SCHW and AXP `other`, PGR and MET `insurance`, everything else industrial; TradingView's
  industry is not the rule. Its rows, labels, order and parents are the `fundViewMode` `banking`
  tree of the public `/financial/fundamentals_config_v2/` (4,319 field definitions), which NYSE:JPM's
  in-chart Statements draw row for row (2026-11-01): 50 income, 81 balance sheet and 43 cash-flow
  rows.
  - The banking rows have their own `bank-` ids. A row reads a us-gaap concept, an industrial row
    by id (pretax income, taxes, net income, EPS, shares, the cash-flow totals, goodwill), or a
    formula over both: Net revenue is net interest plus non-interest income
    (`RevenuesNetOfInterestExpense` as fallback), Net revenue after provisions adds the provision,
    Net operating profit adds non-interest expense, Non-operating income (expense) is pretax
    income less it, Total revenue is interest income plus non-interest income, and Other interest
    income and expense are remainders. The "other" lines of investing and financing read the
    filer's own concepts (`PaymentsForProceedsFromOtherInvestingActivities`,
    `ProceedsFromPaymentsForOtherFinancingActivities`), not remainders, which for JPM would hold
    its deposit and borrowing flows. Net income from continuing operations is before
    non-controlling interests, as TradingView's row: the including-NCI continuing concept, else
    `ProfitLoss` less discontinued operations, else the industrial row (44 of the 45 bank-years
    below). Preferred stock reads the carrying values before the par line and takes a zero as no
    figure (`zeroIsEmpty`: PNC's par is 0.00 against TradingView's 5.75 B), and Common equity is
    shareholders' equity less it, or shareholders' equity alone in a period without preferred
    dividends (`whereRowZeroOrEmpty`: AXP 2010-2013, between its preferred issues). Preferred
    dividends print positive, as TradingView's banking template does.
  - The concept test (2026-11-07, this branch's normalizer over the ten banks' companyfacts
    against the TradingView histories read on 2026-11-06, `_fy_h`, 2021-2025, or the full history
    for a concept with no figure there): a breakdown row of the income statement or the balance
    sheet reads a concept only if, on no sampled bank it feeds, most of the years it supplies miss
    TradingView's figure in kind (TradingView 0.00 against a filed figure, the opposite sign, or
    a gap over 10%). Such a concept is another line on that bank, so it is not read, even where it
    is TradingView's figure on other banks: `LitigationSettlementExpense` was refused this way for
    MS. TradingView's top-level rows keep the filer's total and the cash-flow lines the filed
    lines, which FactSet restates and rearranges for every bank (Known limits). Refused:
    - interest income: resale agreements (JPM 18.30 B against 27.51 B, WFC 4.02 B against 0.00,
      2024), investment securities (USB, PNC and FITB, 0.00 on TradingView in every year) and
      deposits with banks (WFC 9.18 B against 0.00, 2024);
    - realized gains (C −323 M against +328 M, GS 187 M against 9.98 B, BAC against 0.00),
      principal transactions as trading income (C 11.11 B against 6.04 B), the trust and fee
      concepts (last tagged 2014-2017; WFC's trust 14.28 B against 3.39 B, JPM's fees 4.11 B
      against 33.32 B in 2014), the filer's other non-interest income (BAC −1.81 B against 78 M,
      FITB 20 M against 72 M) and occupancy as equipment expense (BAC 7.29 B against 5.18 B, PNC
      0.95 B against 1.57 B);
    - the balance sheet: cash and due from banks (JPM 23.37 B against 49.47 B), securities borrowed
      as the resale line (GS 194.65 B against 374.71 B; it stays in Interbank placements, which is
      the resale agreements plus the securities borrowed), the fed funds fallback (C 20 M against
      257.04 B, 2013), the allowance with lending commitments (WFC 13.79 B against 12.49 B, 2021),
      interest receivable (MS 4.21 B against 0.00), the net deferred tax assets (BAC 23.33 B
      against 16.36 B) and liabilities (WFC 7.05 B against 20.38 B, 2016), the AFS adjustment (BAC
      3.10 B against −685 M, 2011) and the undivided deposit splits (WFC 527.75 B non-interest
      bearing against 993.63 B demand, 2021).
  - Where SEC figures give TradingView's own arithmetic, the banking rows follow it (verified
    2026-11-06 against TradingView's histories of JPM, BAC, WFC, C, GS, MS, USB, PNC and FITB,
    2021-2025, read from one quote session):
    - After tax other income/expense is the earnings allocated to participating securities
      (`ParticipatingSecuritiesDistributedAndUndistributedEarningsLossBasic`, else the undistributed
      share), negative, and Net income adds it to the industrial net income: JPM 2024 −344 M and
      58.13 B, TradingView's, as USB's and PNC's after-tax line in every year.
    - Issuance/retirement of stock is common and preferred stock issued less common, preferred
      and redeemable preferred stock repurchased, without option or award proceeds (JPM 2024
      −26.18 B; JPM, BAC, WFC, C, GS, USB and FITB in every year).
    - Issuance/retirement of debt is what the deposits, stock, dividends and other financing lines
      leave of the financing section, as TradingView's lines add up (JPM 2024 102.58 B; JPM, BAC
      and WFC in every year). It takes any difference in those lines with it (C, GS, MS, PNC).
    - Miscellaneous funds is what the three sections and the exchange rate effect leave of the
      net change: 0.00 in 44 of the 45 bank-years, as on TradingView. The exchange rate effect
      also reads the disposal-group variant GS and USB tag.
    - Loan losses (actual) and Net loan losses are the year's write-offs before and after
      recoveries, flow concepts on balance-sheet rows (`measure: 'flow'`): TradingView's figures
      wherever they are tagged (JPM 2024 10.52 B and 8.64 B).
  - Rules measured and not taken, because a concept gave a figure TradingView does not show for a
    bank that tags it: Unusual income/expense as the legal expense (`LitigationSettlementExpense`:
    JPM's and BAC's every year, MS's not, TradingView 0.00), the stock line's two child rows (PNC's
    issuance and redemptions are partly untagged) and Common dividends paid as the total (GS). The
    concept test above refuses the rest; JPM loses figures that were TradingView's with them
    (deposits with banks 22.30 B, realized gains −1.02 B, equipment −5.03 B, securities borrowed
    219.55 B, deferred tax assets 17.60 B, 2024), as BAC, C and GS their resale-agreement interest
    and WFC, GS, MS and USB their cash and due from banks.
  - Rows TradingView's template has no quarterly field for (`annualOnly`, `BANK_ANNUAL_ONLY_ROW_IDS`:
    Foreign exchange income, the securities and interbank lines, Lease financing loans, Notes
    payable, Other short term debt, ESOP debt guarantee, Revaluation reserves, the two loan-loss
    rows and Federal home loan advances) get empty quarters and TTM, so the Quarterly tables leave
    them out as TradingView's do (JPM: 49, 64 and 42 rows there, 2026-11-06).
  - Change in deposits and Change in loans have no TTM (`noTrailing`, `BANK_NO_TRAILING_ROW_IDS`):
    TradingView prints their years and quarters and — under TTM, and puts the change's trailing
    figure on Increase in deposits (JPM 236.54 B, BAC 36.55 B; both Annual and Quarterly,
    2026-11-07), a line no us-gaap concept carries. The config's TTM fields do not predict this:
    it lists none for either row, nor for Sale/maturity of investments, which prints one.
  - Rows no us-gaap concept carries, or none passes the concept test for, have no source and stay
    empty: the security, loan and borrowing breakdowns, Unusual income/expense, Litigation & other
    operating provisions, five of the seven regulatory capital rows and the refused rows above.
  - Built after the statements, on their periods (`createBankConceptReader`): the banking
    concepts are read with the restatement cutoff on a scratch ledger, as the supplementary rows
    are, so they never vote in the calendar, the splits or the period list, and the statements,
    periods and supplementary rows are byte for byte the same with or without them (a test
    deletes them on JPM). A multi-class issuer's per-share and share rows stay empty, as its
    industrial ones.
  - Written to `bankStatements` only for a filer with a value in total deposits (`Deposits`), net
    interest income and non-interest income (`BANK_TEMPLATE_ANCHOR_ROW_IDS`); every row is written,
    empty ones included. In SEC's 2024 frames 364 filers tag all three, each a bank, a
    broker-dealer or a lender (AXP, GS, MS, SoFi, SLM; AXP's own document has the rows, while
    TradingView draws AXP with its `other` template); `Deposits` alone is also a customer-deposit
    liability (GoPro, Vail Resorts), and net interest income a non-operating line of many
    industrial filers. SCHW tags no non-interest income total and gets none. JPM's document grows
    from about 140 KB to about 410 KB with its full history (the committed fixture's two years:
    151 KB of answer); every other filer's document is unchanged.
  - The view draws them when the template is banking (App route, The view); the computed tabs,
    the Overview and the Dividends tab read the industrial rows, so they are unchanged.
  - Long-term debt is the larger of the total the filer tags and the sum of the long-term notes it
    tags, each with the non-current leases. The notes are the parts of `LongTermNotesPayable` in
    the us-gaap 2025 classified balance sheet; the convertible part is
    `ConvertibleLongTermNotesPayable`, else `ConvertibleDebtNoncurrent` (CYRX tags both for the same
    notes). `largest` takes row ids for this, read in the row's own sign.
    - AAOI's `LongTermDebtNoncurrent` (0 at 2025-12-31) covers its bank notes only. Its balance
      sheet shows 129.83 M of convertible notes beside them, so long-term debt is 177.22 M, as
      TradingView's `long_term_debt_fy`.
    - A total that holds its parts is kept, and parts with no total leave the row `null` (JPM).
    - Checked on 159 filers (2026-10-25): 112 that tag convertible notes plus 47 that tag other
      long-term notes, against TradingView's `total_debt_fy_h` from 2019. 66 cells moved closer to
      TradingView and 13 farther; 11 became exact and 2 stopped being exact. The farther cells are
      in [Known limits](#known-limits). Adding the convertible notes to every total instead counted
      them twice for most filers: 84 exact cells lost.
  - Free cash flow is operating cash flow plus capex (negative). A filer whose capex row has no
    value in any period and whose current assets have one gets its operating cash flow
    (`whenRowEmpty`, `whenRowFilled`), as TradingView counts a capex never tagged as zero:
    VKTX's 2024 is −87.79 M on both rows, TTM −418.44 M. A filer without current assets (banks,
    business development companies, insurers, REITs) keeps the row empty: TradingView rearranges
    a bank's operating cash flow ([Known limits](#known-limits)). A capex missing from some
    periods only leaves those periods empty. Judged on filers with no capex in any period
    against TradingView's free cash flow history: those with current assets mostly match it,
    those without (banks, trusts) mostly do not.
  - Short-term borrowings read `NotesPayableCurrent` last, only when no borrowings concept is
    tagged, never added to them: FUL tags one amount under it and
    `ShortTermBankLoansAndNotesPayable`. SNA tags only it (16.2 M at 2026-01-03), and its total
    debt is TradingView's to the 0.1 M for 2022–2025 (1,269.0 to 1,293.3 M). A period where it
    equals `LongTermDebtCurrent` is that current portion tagged twice and is not read
    (`distinctFrom`): EBS tags 957.3 M under both at 2022-12-31, and TradingView's 1,426.4 M total
    debt holds it once. SNA's `LongTermDebtCurrent` of 0 at 2026-01-03 leaves its notes in. Added
    to the components formula instead, the notes moved fewer filers closer to TradingView.
  - Equity in earnings has a value only in periods whose pretax income is the concept that leaves
    it out (`…BeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments`) and the
    including one is untagged. Two hidden helper rows read the two concepts; the row `requires`
    the first and `excludes` the second (no value in a period where that row has one). As
    TradingView: CAT 109 M below 11.54 B of pretax income for 2025; — for KO and BRK, whose
    pretax income includes it (BRK tags both; its 110.38 B for 2024 is the including one).
    - Pretax equity in earnings (under Non-operating income, excl. interest expenses, as in
      TradingView) holds the same concept in the other periods
      (`excludes: ['equity-in-earnings']`), so the two rows hold what one row held at revision 4,
      and no period loses its only flow value. KO 1.44 to 2.03 B for 2021–2025, BRK.B TTM
      −4.55 B, both TradingView's.
    - Judged on a sample of equity-method filers against TradingView's row, the rule fixed about
      three cells for each one it broke; the misses are in [Known limits](#known-limits).
  - Diluted shares outstanding reads the basic weighted count last, for a period with no diluted
    count (`WeightedAverageNumberOfSharesOutstandingBasic`). XOM has tagged one weighted count
    since 2014, the basic one; TradingView's `diluted_shares_outstanding_fy_h` for it is that
    count (4,052M, 4,298M and 4,305M for 2023–2025; 4,174M for 2026-Q2). Where it differs, it
    differs about as often as a tagged diluted count does: TradingView's reverse-split scale for
    small filers (GNPX, CELZ, DRMA).
  - Dividends paid also reads `PaymentsOfOrdinaryDividends` (GE, and DUK from FY2023).
  - Total assets falls back to `LiabilitiesAndStockholdersEquity` (LEN's latest 10-Q tags only
    that).
  - Short-term investments read, after the totals (`ShortTermInvestments`,
    `MarketableSecuritiesCurrent` and the rest, which can include equity securities),
    `DebtSecuritiesCurrent` plus `EquitySecuritiesFvNi` when both are in the same filing
    (`sameFiling`). `EquitySecuritiesFvNi` is the current part in the taxonomy and holds no debt
    securities, so the sum counts nothing twice.
    - NVDA's FY2026 10-K tags its "Marketable securities" line in its own namespace. Its 10-Qs from
      FY2027 Q1 show "Marketable debt securities" and "Marketable equity securities" with these two
      concepts and restate 2026-01-25 the same way. Cash and short-term investments are 62,556M
      (FY2026) and 99,369M (2027-Q2), as TradingView.
    - Xencor (547.733M FY2025, 456.452M 2026-Q2) also matches TradingView. In SEC frames at
      2022-12-31, 2024-12-31 and 2026-06-30, NVDA is the only filer stored in production that tags
      `DebtSecuritiesCurrent`.
    - The `sameFiling` case: Alset's 10-K filed 2023 tags 6,288,236 of debt securities at
      2022-12-31, and its 10-K filed 2024 tags the same 6,288,236 as equity securities. The row
      keeps the debt figure alone.
  - The indefinite-lived part of intangible assets reads
    `IndefiniteLivedIntangibleAssetsExcludingGoodwill`, else `IndefiniteLivedTrademarks` (KO from
    FY2024), through a hidden helper, so a filer that tags both is counted once. Tangible book
    value per share needs it (KO FY2025: 0.96, as TradingView).
- **`sharesOutstanding`** is `dei:EntityCommonStockSharesOutstanding`, summed across classes per
  cover date. It is empty for a multi-class issuer.
- **Supplementary rows** (`supplementaryRows`, content revision 2). Rows the ratio tabs read and no
  statement table renders:
  - `common-shares-outstanding`: `CommonStockSharesOutstanding` at each period end, else issued
    minus treasury (`TreasuryStockCommonShares`, else `TreasuryStockShares`). Treasury is required:
    issued shares alone would give KO 7.04 B instead of 4.3 B. Q4 is the FY instant.
    - No treasury tag does not prove issued equals outstanding. Of 2,689 filers in SEC frames at
      2026-06-30 that tag issued and outstanding counts and no treasury concept, 71 report two
      different counts (KLA 2,817M issued against 1,307M outstanding, VeriSign 355.9M against
      90.4M).
    - Last, the 10-Q equity statement's count (`instanceShareCounts`, content revision 5), for a
      period no companyfacts source fills: see below.
  - `dividends-per-share-declared`: `CommonStockDividendsPerShareDeclared`, else
    `CommonStockDividendsPerShareCashPaid`; reported periods only.

  - **Equity statement counts** (`sec-xbrl-instance.ts`, content revision 5). Some filers show the
    quarter-end count in their 10-Qs only in the equity statement, as a fact on
    `StatementEquityComponentsAxis` = `CommonStockMember`, and companyfacts keeps no fact with a
    dimension. NVDA: 24,147M at 2026-07-26, so book value per share is 228,984M / 24,147M = 9.48,
    TradingView's `book_value_per_share_fq` 9.48292.
    - The worker reads such a 10-Q's XBRL instance, the `<primary document>_htm.xml` EDGAR
      extracts beside an inline 10-Q (one request; the submissions file names the document).
    - The count is `CommonStockSharesOutstanding` or `SharesOutstanding` on an instant whose only
      dimension is that member, else `CommonStockIncludingAdditionalPaidInCapitalMember` (META's
      combined column). A context with a second dimension (a share class, a legal entity) is
      skipped, and so is a count that is not positive.
    - Where the balance sheet counts one class (`CommonStockSharesOutstanding` on
      `StatementClassOfStockAxis`), that count, to the share, is the date's count: Cineverse's
      equity statement column holds the 21,363,000 issued at 2026-03-31, its balance sheet
      20,532,531 outstanding, TradingView's.
    - Beside a `TreasuryStockCommonMember` column (`TreasuryStockCommonShares` or
      `TreasuryStockShares`), the Common Stock column counts issued shares for some filers and
      outstanding ones for others, so the treasury count comes off it only when that is nearer the
      instance's company-wide cover count on the newest date with both columns
      (`countsIssuedShares`), and always when the instance has no such count. FCX: 1,630M less 194M
      at 2026-06-30 against its cover's 1,436M, TradingView's 1,436M. Cineverse (CNVS): 19,428,000
      with 830,000 in treasury at 2025-12-31 against its cover's 19,569,866, so 19,428,000 stays
      (TradingView 19,427,699; less treasury it was 4% low).
    - Which 10-Qs: `pickNextInstanceRead`, newest first, takes a first-to-third quarter among the
      last 12 (`INSTANCE_SHARE_COUNT_QUARTERS`, so TradingView's 11 widest quarterly columns get
      counts) that has no count, no count from an instance read before, and an unread inline 10-Q
      reporting on it in `filings.recent`. One 10-Q's equity statement shows four quarter ends
      (its quarter, the one before, and both a year earlier), so NVDA reads four instances at the
      revision 5 rebuild and one per new 10-Q after it. A build stops at an instance without its
      own quarter's count: a filer whose equity statement has no such column (DE, BWA) costs one
      request per new 10-Q.
    - A cover that counts each class and not the company (META, ABNB, EZPW; `sharesOutstanding`
      empty): TradingView's Total common shares outstanding is the listed class, and its per-share
      rows divide by every class. META at 2025-12-31: 2,187M Class A, book value per share
      217,243M / 2,530M = 85.87.
      - The reader names the listed class from the cover's one 12(b) common title ("Class A Common
        Stock" → `CommonClassAMember`) and returns that class's balance-sheet counts
        (`listedClassCounts`). The equity statement's count of every class then fills
        `common-shares-outstanding`, and the listed counts fill `listed-class-shares-outstanding`,
        which Total common shares outstanding shows. A period without a listed count takes the
        balance-sheet count companyfacts tags, never the equity statement's.
      - Such a filer reads one instance first and stops when it names no listed class. Each
        first-to-third quarter then needs its own 10-Q, the one balance sheet with its listed
        count: META reads 8 at the rebuild (its submissions file reaches back to 2024-06-30).
      - A multi-class issuer (BRK, GOOGL) reads none: its ratio rows are TradingView's per-class
        figures.
    - Each instance is read once: the document keeps every read in `instanceShareCounts`
      (accession, filing date, counts, an empty list included), and a rebuild starts from the
      stored ready document's list (`selectSecFilerRefreshState`).
    - A companyfacts count always wins. Instance counts take the splits the statements found (NVDA's
      2,459M at 2024-04-28 is 24,590M, TradingView's count).
    - Judged on filers whose recent quarters had no count, against TradingView's quarterly
      `total_shares_outstanding_fq_h` and `book_value_per_share_fq_h`: most filled cells equal
      TradingView's; the ones that differ are in
      [Known limits](#known-limits-of-the-ratio-tabs).

  They are built with the statement rows' slots and splits but kept out of the row list, so they
  never vote in the fiscal calendar, split detection or Statements. Both rows are all null for a
  multi-class issuer.
- **Golden test** (`sec-statements-golden.json`). For every companyfacts fixture it pins two
  hashes, as the revision 2 normalizer gave them: `periods`, `statements` and `sharesOutstanding`,
  and `supplementaryRows`. Revision 3 lists its expected diffs: the fixtures that tag
  `EquitySecuritiesFvNi` beside `DebtSecuritiesCurrent` (Alset, NVDA, Xencor) differ in cash and
  short-term investments, other current assets and net debt. Without that concept they give the
  revision 2 hash. Revision 4 lists the AAOI fixtures, which carry AAOI's real long-term notes
  facts: they differ in long-term debt, other non-current liabilities, total debt and net debt, and
  without the notes concepts they give the revision 3 hash. Revision 5 changes rules, which no
  deleted concept undoes: each fixture pins its new hash, the rows (and BRK 2008's periods, whose
  figures now come from the FY2009 10-K) it changes, and the revision 4 hash of everything else
  (`revision4Hash`). Every fixture lists the new `pretax-equity-in-earnings` row. The revision 4
  and 3 steps still run on the AAOI, Alset, NVDA and Xencor fixtures: deleting their concepts
  changes the same rows, and the result without the revision 5 rows hashes as the revision 4
  normalizer's did without those concepts (`revision3Hash`, `revision2Hash`).
- **Content revision.** `SEC_STATEMENTS_CONTENT_REVISION` (6) is stamped on each document. It marks
  optional fields: an older document stays valid, and the worker downloads companyfacts once more at
  the next refresh of a ready document below it ([One pass](#worker)). A schema bump would have made
  every document read as missing and rotated the app cache.
  - 2 added `supplementaryRows`.
  - 3 adds no field. It rebuilds the stored documents for the short-term-investments change above.
  - 4 adds no field. It rebuilds the stored documents for the long-term debt change above.
  - 5 adds `instanceShareCounts` and `listed-class-shares-outstanding`. It rebuilds the stored
    documents for the restatement cutoff (with its split-basis, scale-slip and sign-slip guards,
    each split dated at the first filing on its basis, and an amendment's repeats on the basis of
    the filing it amends), free cash flow without capex, notes
    payable, equity in earnings, the Pretax equity in earnings row, diluted shares from the basic
    count, the successor splice and the equity statement counts above.
  - 6 adds `bankStatements`, TradingView's banking template for a bank filer (Banking template,
    above). No other part of any document moves: every revision 5 golden hash holds, and JPM's
    banking rows have their own hash (`revision6.bankHashes`). The rebuild wave and its SEC cost
    are under [SEC budget](#sec-budget).

### Known limits

Measured against TradingView's fiscal-year history for 24 filers (revenue, net income, total
assets, total debt and free cash flow, five years each):

- **Successor CIKs.** The predecessor map is written by hand ([Identity](#identity)). A ticker
  SEC moves to a new holding company that is not in it gets the successor's filings alone: one
  10-Q, quarters and no fiscal year, so `statementSource` is `tradingview`, as XOM's was until
  content revision 5.
- **XOM on the SEC statements.** XOM's statements are SEC's (the successor splice). Its net
  income, pretax income, total assets, operating cash flow, capex and free cash flow equal
  TradingView's in-chart table, and other rows follow XOM's own tagging:
  - Its history starts at FY2007, the oldest year in Exxon Mobil Corp's companyfacts;
    TradingView's starts at 2006.
  - Total revenue is `Revenues`, XOM's total revenues and other income, which hold its
    equity-affiliate and other income: 285.64 B for 2021 against TradingView's 280.51 B, 1 to 10%
    above in 15 of 17 years. No filed concept or signed pair of its 109 annual concepts gives
    TradingView's figure for any of 2021 to 2025, and no signed triple gives it for more than one
    year. For 2015 it is `Revenues` less
    `ExciseAndSalesTaxes` (259.49 less 22.68 B, 236.81 B; ours 259.49 B).
  - XOM tags no cost of goods sold and no operating income, so cost of goods sold, gross profit,
    operating income, EBIT and EBITDA have no value and are hidden (TradingView 2021: cost of goods
    sold −212.91 B, gross profit 67.60 B, operating income 27.79 B, EBITDA 48.40 B), and the
    Overview's Revenue to profit conversion shows its unavailable line. Only TradingView's own
    statement rows can give them.
  - Total debt: XOM tagged no operating lease liabilities before FY2021, so 2019 and 2020 are
    46.92 and 67.64 B against 52.77 and 72.94 B; from 2021 ours is 0.12 to 0.14 B lower (52.89
    against 53.03 B).
  - XOM tags basic weighted shares only; diluted shares read them (4.31 B for 2025, as
    TradingView), so the weighted per-share Statistics rows have values: operating cash flow,
    free cash flow and capex per share equal TradingView's annual columns, total debt and cash
    per share are within 0.03 (the debt and cash concepts). Revenue per share follows the revenue concept (77.17 against
    75.24 for 2025). Its equity-method income is untagged in us-gaap after 2023 (TradingView's
    Pretax equity in earnings 6.19 and 5.06 B for 2024 and 2025).
  - Inventory reads `EnergyRelatedInventory` (14.52 B for 2021); TradingView's 18.78 B adds
    materials and supplies (`InventoryPartsAndComponentsNetOfReserves`, 4.26 B). Long-term
    investments read `LongTermInvestments` (138 M); TradingView's 45.20 B is
    `LongTermInvestmentsAndReceivablesNet`. Changes in working capital leave out XOM's
    receivables change (`IncreaseDecreaseInAccountsAndNotesReceivable`): 16.79 B for 2021, 4.69 B
    with it, against TradingView's 3.48 B. Each concept is a map candidate to judge on a frames
    sample, not a change for one filer.
  - TradingView's own table disagrees with itself and with the filing: accounts payable 36.05 B
    in the 2025 column and 58.96 B (with accrued liabilities) for Q4 '25; quarterly long-term
    investments 0.00; cash from investing and financing −10.67 and −34.99 B for 2021 against the
    filed −10.24 and −35.42 B.
- **Company-extension concepts.** Figures a filer tags only in its own namespace are not in
  companyfacts. Debt is where it shows:
  - BRK's and JPM's long-term debt, so their total and net debt are `null`;
  - AAOI's bank acceptances, which TradingView counts as short-term debt (33.36 M at 2025-12-31,
    19.26 M a year earlier). AAOI's 2025 total debt is 214.72 M against TradingView's 248.08 M;
  - Realty Income's (O) term loans and credit facility;
  - LEN's senior notes until FY2024.

  Those rows are under-counted or `null`.
- **Long-term notes beside a narrower total.** Long-term debt takes the larger of the two, never
  their sum:
  - AAOI's 10-Qs for 2019-03-31 and 2026-06-30 tag their non-current bank notes (17.54 M and
    1.66 M) only in `LongTermDebtNoncurrent`, so the convertible notes win and the bank notes are
    left out. Revision 3 left the convertible notes out instead;
  - AAOI's 0.29 M of current convertible notes at 2023-12-31 (`ConvertibleDebtCurrent`) are not in
    short-term debt.

  Filers that tag the notes with the wrong scope are over-counted:
  - OPK FY2024 tags notes due within a year with the long-term concepts: 923.6 M against
    TradingView's 504.4 M;
  - TYGO tags its convertible notes at 50.0 M, before 9.49 M of unamortized issuance costs, beside
    their 40.51 M carrying amount: 51.6 M against TradingView's 42.1 M for FY2024.
- **Equity securities without a debt line.** `EquitySecuritiesFvNi` is read only beside
  `DebtSecuritiesCurrent`. In SEC frames at 2026-06-30, 157 filers tag it with no short-term
  investment concept the map reads. They are not audited against TradingView, so their equity
  securities stay out of cash and short-term investments. The same holds when the two concepts come
  from different filings (Alset 2022). A filer that tags one amount under both concepts in one
  filing is counted twice. LGHL does this (11,104,047 at 2022-12-31), but it files 20-F and is never
  read.
- **Free cash flow without capex.** A filer with current assets whose capex row is empty in every
  period gets its operating cash flow, as TradingView. Where TradingView sees a capex under a
  concept the map does not read, ours is the operating cash flow alone and overstates free cash
  flow: CWT and HTO (water systems), TALO (oil and gas development), RGLD (royalty interests),
  EPSN, ARDT, TKO. TradingView's figures for those match
  `PaymentsToAcquireWaterAndWasteWaterSystems`, `PaymentsToExploreAndDevelopOilAndGasProperties`,
  `PaymentsToAcquireRoyaltyInterestsInMiningProperties` and filer-namespace concepts; reading
  them as capex is untested. A filer without current assets
  keeps free cash flow empty, where TradingView shows its operating cash flow (insurers and REITs
  match it; banks and business development companies do not). A filer that tags capex in some
  years only keeps the other years empty, where TradingView shows the operating cash flow.
  TradingView prints a capex never tagged as 0.00; ours hides the all-empty capex row.
- **Bank cash flow sections.** TradingView moves part of a bank's investing cash flows into
  operating ones; financing, operating plus investing and the net change still equal the filing.
  JPM 2024 and 2025: operating 79.41 and 100.87 B there against the filed −42.01 and −147.78 B,
  investing −284.83 and −514.21 B against −163.40 and −265.57 B. TradingView's free cash flow is
  that operating cash flow (JPM tags no capex); ours stays empty, because JPM has no current
  assets. Business development companies (MAIN, HRZN, NCDL) also have TradingView operating cash
  flows that differ from the filed ones. TradingView's TTM is — for commodity trusts, and for a
  bank while its latest quarter has no cash flow yet (JPM until Q3 2026's 10-Q; on 2026-11-06 its
  operating TTM reads 153.88 B, the sum of the four quarters); ours sums the last four filed
  quarters.
- **Bank revenue.** The industrial Total revenue of a bank is the concept it tags, which is net
  revenue (JPM 2024: 177.56 B), and TradingView's `total_revenue` is gross (278.68 B). On screen a
  bank draws the banking template, whose Net revenue and Total revenue follow TradingView's
  definitions; the industrial row stays as filed because it feeds Statistics and the Overview of
  every filer. Moving it to interest income plus non-interest income was measured on JPM, BAC,
  WFC, C, GS, MS, SCHW, USB, PNC and FITB for 2021-2025 against TradingView's
  `total_revenue_fy_h` (2026-11-01): 1 of 45 cells within display rounding (USB 2022), JPM tags no
  `InterestAndDividendIncomeOperating` at all, and SCHW no `NoninterestIncome`; FactSet's own
  adjustments (BAC 2021 93.85 against 98.51 B, WFC 2022 83.44 against 77.83 B) decide the rest.
  The banking template's own Net revenue and Total revenue miss TradingView's the same way
  (2026-11-06, the nine banks of the Banking template list, FITB now NYSE:FITB): 1 of 45 cells
  each (USB 2022). Net interest income and interest income match in all 45 bank-years and
  non-interest income in 1, so every difference is FactSet's non-interest income (JPM 2024 84.75
  against the filed 84.97 B, BAC 2021 50.84 against 46.18 B, WFC 2022 23.81 against 29.42 B, PNC
  2022 10.15 against 8.11 B). A recount on 2026-11-07 (the ten banks' companyfacts and
  TradingView's figures, quarters and TTM included) gave the same: Total revenue 1 of 50 annual
  cells (SCHW's being the industrial row: 19.61 B against TradingView's 26.00 B for 2024, as SCHW
  draws TradingView's `other` template), Net revenue 1 of 45, TTM 0 of 10 and 0 of 9, quarters 2
  of 80 and 3 of 72.
- **Citigroup's 2026 quarters.** SEC's companyfacts for C (CIK 831001) carries no fact from its
  three 2026 10-Qs (filed 2026-05-07, 08-06 and 11-05, each with inline XBRL; read 2026-11-07), so
  C's quarters stop at Q4 2025 and its TTM is FY2025 (Total revenue 168.30 B against TradingView's
  177.74 B). The statements read companyfacts only; the 10-Q instance reader serves share counts.
- **Banking template figures.** The banking rows are SEC's, so FactSet's moves are not copied (JPM
  2024, TradingView then ours): Non-interest income 84.75 / 84.97 B, Net revenue 177.33 / 177.56 B,
  Non-interest expense −90.83 / −91.80 B, Net operating profit 75.82 / 75.08 B and Total revenue
  278.68 / 278.91 B (TradingView puts JPM's 740 M legal expense in Unusual income/expense and moves
  223 M between non-interest income and expense, as Litigation & other operating provisions).
  Net income is TradingView's (58.13 B), so a bank's Statements and its Overview and Statistics,
  which read the filed 58.47 B, differ by the participating securities' share (344 M). Other
  interest income is interest income less the loans' (101.58 B; TradingView 51.78 B), because the
  concept test leaves the other interest lines empty (Concept map, Banking template), and Net
  loans the filed loans net of the allowance (1.32 T; TradingView 1.41 T). The cash-flow totals
  are the filed ones (Bank cash flow sections, above). Equal to TradingView on JPM 2021-2025: net
  interest income, interest income, loans, interest expense and its three lines, the provision,
  labor and D&A expense, pretax income, taxes, net income from continuing operations, after tax
  other income/expense, net income, preferred dividends, EPS, shares, total deposits and three
  of its lines, interbank placements, common and preferred equity and their lines, the loan-loss
  rows, change in deposits, the stock and debt lines, dividends paid, other investing and
  financing, exchange rate effect, miscellaneous funds and net change in cash. JPM shows 32 of
  TradingView's 50 income rows, 26 of 81 balance-sheet rows (22 in Quarterly) and 15 of 43
  cash-flow rows. Trust income and Fee & commission Income are among the hidden ones: their
  concepts were last tagged in 2014-2017 and missed TradingView in every year they gave a figure,
  and JPM tags neither in its window. A row whose parent is hidden hangs from its nearest shown
  ancestor (Interbank placements & reverse repos and Intangible assets at depth 1 under Total
  assets; TradingView 2 under Investment securities and trading assets and Other assets), and a
  parent whose children are all hidden has no chevron: TradingView keeps every template row,
  which is the statement-template-rows-hidden item.
  Net property/plant/equipment is empty for JPM, which tags no premises concept (TradingView
  32.79 and 36.72 B for 2024 and 2025; no us-gaap concept or pair of concepts in its companyfacts
  gives both, 2026-11-07). Intangible assets is goodwill plus other intangibles, or goodwill alone
  where the filer tags no other intangibles: that is TradingView's figure for PNC (its other
  intangibles 0.00 in every year) and WFC 2023, but JPM's 2021 and 2026 quarters, whose other
  intangibles JPM did not tag, read goodwill alone (Q2 2026 52.71 B against 55.15 B).
  Across the sample (JPM, BAC, WFC, C, GS, MS, USB, PNC and FITB, 2021-2025, measured 2026-11-07),
  the rows that still miss TradingView, matched bank-years first, then the banks that miss and
  one figure each (ours / TradingView):
  - FactSet's totals: Non-interest income 1/45 and with it Net revenue 1/45, Total revenue 1/45,
    Net revenue after provisions 1/45 and Net operating profit 2/45 (every bank; BAC 2021 46.18 /
    50.84 B); Non-interest expense 0/45 and Other operating expenses 0/45 (every bank; USB 2021
    −13.73 / −12.69 B); Non-operating income (expense) 20/45 (BAC, C, MS, PNC, FITB; C 2021 675 M
    / 0.00).
  - The provision 25/45: BAC, C, MS and PNC tag only the loans' credit loss expense (MS 2024 −146 /
    −264 M, BAC −5.93 / −5.82 B).
  - Remainders: Other interest income 10/45 (JPM, BAC, WFC, C, GS, MS, USB; WFC 2021 39.69 /
    11.06 B), Other interest expense 29/45 (BAC, MS, USB, FITB; BAC 2022 −15.38 / −11.27 B).
  - Breakdown lines FactSet restates: Trading account income 6/20 (JPM 24.72 / 24.79 B, MS 2021
    12.81 / 11.80 B, WFC 2022 2.12 / −13.82 B, BAC 2021 8.69 / 11.44 B), Labor & related expense
    33/38 (BAC 2021 −36.14 / −37.20 B), D&A 38/40 (PNC 2022 −1.14 B / −651 M), Equity in earnings
    of affiliates 2/7 (FITB 2021 30 / 111 M).
  - Net income 34/45: C in every year (2021 21.95 / 21.80 B), PNC in every year (its industrial
    net income partly reads `ProfitLoss`, which includes non-controlling interests; Follow-ups in
    the G6c review) and WFC 2022 (13.68 / 13.18 B, with its continuing operations, pretax income,
    taxes and EPS that year). Preferred dividends 39/45 (PNC 2021 5 / 238 M, USB 2021), Basic EPS
    33/45 (GS by 10 to 18 cents, 2021 60.25 / 60.35; PNC by a cent), Diluted EPS 41/45, Dilution
    adjustment 22/23 (BAC 2023 −210 M / 0.00).
  - The balance sheet: Total assets and Total liabilities & equity 29/45 and Total liabilities
    28/45 (FactSet's own totals; PNC 2021 557.19 / 559.94 B), Interbank placements 17/22 (MS 2021
    129.71 / 249.71 B), Net and Gross loans 30/36 (JPM 2025 1.47 / 1.70 T, GS 2021), Net
    property/plant/equipment 5/33 (BAC, WFC, C, GS, PNC, FITB; BAC 2024 12.17 / 20.70 B),
    Intangible assets 27/45 and Other intangible assets 21/36 (JPM, BAC, WFC, C, USB; USB 2021
    3.74 B / 785 M), Demand and Savings/time deposits 14/15 (JPM 2021 711.52 / 638.88 B), Total
    equity 37/45 (GS 2021 109.93 / 110.77 B), Shareholders' and Common equity and Retained
    earnings off by one restatement each (BAC 2023, WFC 2022). MS's and PNC's preferred carrying
    values are not in companyfacts (TradingView 9.75 and 5.75 B, 2024), so their Preferred stock
    and Common equity stay empty; PNC's preferred par of 2017-2019 (500 K, TradingView 3.98 B)
    still reads as its preferred stock, so its Common equity those years is about 4 B high. A
    period whose preferred dividends are untagged or zero reads shareholders' equity when the
    preferred figure is unknown: AXP 2014 (742 M of preferred issued that year, first dividend in
    2015) and Q1 2015 (a semiannual payer), JPM Q3 2009, BAC Q2 2008, PNC Q4 2008.
  - The cash flow: the sections (operating 5/45, investing 4/45, Purchase/sale of investments
    1/40) are FactSet's rearrangement (Bank cash flow sections); Capital expenditures 11/15 (FITB
    2021 −309 / −690 M), Purchase/sale of business 10/17 (GS, FITB), Other investing 32/38 (C, USB,
    PNC 2021-2023 once each, FITB 0.00 / 14-39 M), Financing 39/45 (MS, USB 2021), the stock line
    35/45 (MS, PNC) and the debt line 26/45 (C, GS, MS, USB, PNC), Other financing 31/36 (GS 2023
    344 M / 2.28 B), Miscellaneous funds 44/45 (USB 2023) and Net change in cash 44/45 (PNC 2023
    16.36 B / −122 M), Free cash flow 0/15 (C, GS, FITB: TradingView's operating cash flow).
- **Other and insurance templates.** TradingView's `other` (SCHW, AXP) and `insurance` (PGR, MET)
  templates are not built; those companies get the industrial rows. AXP's SEC document carries the
  banking rows all the same (it tags deposits, net interest income and non-interest income), so
  its `get_financials` answer is banking rows while its screen draws the industrial ones (MCP).
- **Notes payable TradingView leaves out.** `NotesPayableCurrent` is read when no borrowings
  concept is tagged and it is not the `LongTermDebtCurrent` amount. Some filers' notes are outside
  TradingView's total debt all the same, so ours is larger: PDEX, RDI, AZIO, SKYX, and MAS's 2 to
  3 M for 2019–2025. Notes payable equal to `LongTermDebtAndCapitalLeaseObligationsCurrent`, with
  no `LongTermDebtCurrent`, still count twice (PDEX).
- **Equity in earnings.** TradingView's row is not always the pretax concept's rule: it prints
  values for some filers that tag both pretax concepts (AEP, LPX, MAT, AGO) and — for some that tag
  only the one that leaves equity in earnings out (IPAR, SBRA, XYL). CAG's fiscal years ending May
  2021–2023 (84.4, 145.3 and 212.0 M in TradingView's Equity in earnings) are among the misses: it
  tagged both concepts then, and ours shows them as Pretax equity in earnings. Its years ending
  May 2024–2026 tag only the including concept, and both tables show 177.6, 182.4 and 140.7 M as
  Pretax equity in earnings, with Equity in earnings empty. Where a filer tags both pretax
  concepts and they differ, TradingView's pretax income is the excluding one for some filers (AEP,
  CAG) and the including one for others (BRK, RDI, WOR). The facts cannot separate the two: the
  including figure is the excluding one plus equity in earnings, so both add up to net income.
  The statement's line order decides, and companyfacts does not carry it. Three tells were scored
  and not taken:
  - one amount tagged under both concepts read as the excluding one: MAT, STGW and SNA's
    2022–2023 zeros move to Equity in earnings, but PH, WSO, BWA and DAKT tag their including
    figure under both, so it broke more cells than it fixed;
  - the effective tax rate, and domestic plus foreign pretax income: each matches the including
    figure for most years of both groups.
  MET, on TradingView's insurance template, prints — in both rows;
  ours fills Pretax equity in earnings from `IncomeLossFromEquityMethodInvestments` (5.14 B for
  2021). GE's TradingView row (−96, 220, 169, 173 and 216 M for 2021–2025) is in no GE filing;
  ours is each next 10-K's figure (215, 373, 345, 456 and 892 M).
- **Restatements.**
  - A year takes its figures from filings through the next 10-K, so a restatement two or more
    10-Ks later is not shown; TradingView does not show it either (GE). A concept a filer first
    tags in a later 10-K still brings that 10-K's figure.
  - TradingView does not follow one rule within a row: BRK's 2021 revenue and equity-method
    income are the FY2021 10-K's 276.09 B and 995 M there, not the FY2022 10-K's 276.20 B and
    886 M, and GE's 2022 equity-method income is 220 M, near the FY2024 10-K's 223 M rather than
    the FY2023 10-K's 373 M.
  - Working capital, debt issuance and other financing move both ways: most of their cells the
    cutoff moved farther match neither filing, and where TradingView equals one of the two
    figures, the cutoff's is the one more often.
  - A formula can mix filings: a concept no filing inside the cutoff tags keeps its later filing,
    while the formula's other terms stay inside it. DX's 2013 debt issuance is 29.17 B (proceeds
    from the FY2015 10-K, repayments from the FY2013 10-K) against TradingView's −1.63 M, the
    FY2014 10-K's −17.84 + 16.21 M. Keeping later filings only for a period no filing inside the
    cutoff reports scored worse on pretax and net income.
  - A calendar with a fiscal-year change or a spurious year end cuts early: ADIL, BNC and CHRN
    lose a later 10-Q's restated quarterly EPS (ADIL 2025 Q1 −8.50 against TradingView's −8.52).
    Never cutting less than a year after the period's year end fixes those cells, but moves other
    filers both ways (CAG and DE farther).
  - A 10-K that restates comparatives in its own year (a disposal closing in Q4) is not detected.
    That year's Q4 is the new-basis year minus the old-basis nine months until the next year's Q3
    10-Q restates the nine months.
  - A quarter whose inputs a later 10-Q restated apart is derived from them as first filed (GE
    2017 Q2 capex −2,000M), so that year's quarters need not add up to it.
  - The split-basis guard reads a ratio, not a split. A restatement whose ratio happens to be a
    split ratio takes the latest filing: DLPN's 2010 EPS (−0.09 to −0.06, a net income
    restatement) and EZPW's FY2019 (0.04 to 0.05, cent rounding) take the later figure, which is
    TradingView's or nearer it (−24 on today's basis, 0.0454). NNN's 2011 Q3 (0.24 to 0.30), TWI's
    2012 Q1 (0.68 to 0.34) and AMRC's 2014 Q1 and Q2 take the later figure too, away from the held
    net income over the count. Requiring unchanged net income would keep those, and put DLPN at
    −36. DBD's FY2016 (−0.48 to −0.60, a net income restatement, ratio 1.25) takes the later EPS
    beside the cutoff's −33.0M of net income on 69.1M shares.
  - A split the ledger misses still leaves a held figure on the old basis when the later EPS is
    not an exact multiple (1.75 to 0.88 for a 2-for-1) or is the product of two splits (1.5625
    for two 5-for-4 splits), and a count restated by a compound ratio with no per-share figure
    beside it keeps the held count (SUIG 2020: 10.87M against the later 4.83M, a ratio of 2.25).
    Taking a product of two split factors as a split also rebases ESLA's 2022 Q3 (−0.08 to
    −34.33, a de-SPAC restatement of 33 × 13; TradingView −0.059), and no filer in the sample has a
    real case, so the guard reads one factor.
  - A split is dated by restatements, so later filings that repeat pre-split figures unrestated
    pull it earlier. XBIO's 10-for-1 split of 2013 is dated at its FY2012 10-K (2012-12-14): its
    10-Q of 2014-01-10 repeats the quarter to 2012-11-30 at 13.5M shares. That 10-K's cover count
    then reads 3,409 on today's basis against 34,091 around it, though its FY2012 count (2,883)
    is TradingView's (2,882.65). The cover counts of CMCT 2014-05 (a merger), NIXX 2020-05 and
    SRTM 2026-07 (at its split) also moved away from their neighbours. Such filings move a split
    only inside its own evidence (Splits, above), so they cannot erase it. A 10-Q's comparative
    left unrestated stays on the old basis itself (only an amendment's repeats take the amended
    filing's basis): a synthetic filer whose 10-Qs of the next year repeat the split year
    unrestated keeps those quarters' 12 per-share and share cells on the old basis. Reading every
    repeated figure on its first filing's basis fixes them. On the sample it moves 18 more filers
    (TradingView 9 cells closer and none farther, one of them by AGIG's rounding coincidence), and
    it is left for a separate change.
  - A split is dated after the last filing that states a period its first restating filing
    restates on the old basis. When that statement is a comparative left unrestated inside a filing
    already on the new basis, the date is later than the split, and the cover counts of the filings
    in between are scaled twice. A synthetic split before the filer's first filing, whose 10-Qs of
    that year repeat the year before unrestated, is dated at the year's 10-K: 3 covers wrong, 2
    more than before the bound, and no per-share or share cell. A first new-basis 10-Q that leaves
    its comparative unrestated does the same to 1 or 2 covers, as before the bound. No filer in the
    sample shows either.
  - CNVS. Its FY2016 10-K tags counts 1000 times too large, which the ledger reads as a
    100-for-1 split beside the real 1-for-10 of 2016 (both dated 2016-07-14). Before the repeats
    rule, the 10-Q/A of 2016-11-04 added a second 1-for-10, which offset part of it: every CNVS
    figure before 2016-07-14 was 10 times today's basis, and is now 100 times. TradingView's FY2011
    to FY2014 are 10 times farther (FY2014 diluted EPS −0.92 against −92, −9.2 before). FY2015 and
    FY2016 diluted shares are now TradingView's (383,927 and 323,399) and their EPS nearer it
    (−82.4 and −130.2 against −73.90 and −130.17). The 10-Q of 2016-08-15's quarter to 2015-06-30
    is on today's basis (−32.6 on 336,609 shares, ten times too small before). The FY2016 10-K's
    cover count (2016-07-11, 74.5M, before the split its statements are restated for) is ten times
    today's basis (on it before, through the second 1-for-10), and the 10-Q/A's quarter to
    2014-12-31 and cover of 2016-02-04 a hundred times, like their neighbours.
  - When the ledger misses a split, the split-basis and scale-slip guards do not compose: a figure
    1000 times off whose right-scale comparative is also a split away stays. A latest count in
    thousands then reaches a rebased period, and a held EPS in thousandths stays 1000 times off. No
    filer in the sample has either. Widening the comparative window to 10^0.5 reaches the first,
    but moves DCOM's 2019 counts to the merger basis (below) and CELZ's 2021 Q1 EPS farther from
    TradingView.
  - A figure 1000 times off stays when no other filing of its period has it on the implied scale
    on the same basis. BALL's 2008 diluted shares are 388,076, from the one filing that tags them,
    in thousands. DCOM's 2019 counts are 19,528 and 19,559 (net income over EPS 19.96M,
    TradingView's 19.56M): its FY2021 10-K restated 2019 on the merger basis (23.19M), 1,185
    times the slip, outside the 10^0.05 window. Rescaling a slip by 1000 in place of dropping it
    would give 19.56M here, but it moved 14 TradingView cells and 32 implied counts farther
    elsewhere (counts in thousands lose their last three digits).
  - A per-share figure tagged wrongly with the right sign stays. HRZN's FY2022 and FY2023 10-Ks
    tag 2022's net investment income per share (1.46) as basic EPS beside 0.855 of net income over
    the count; the FY2024 10-K's 0.86 is TradingView's 0.8554. Taking another filing's figure on
    the same net income when the held one is more than half off its own net income over the
    count moved 33 TradingView cells closer and 26 farther.
  - A 10-K/A that restates net income without per-share figures leaves the original 10-K's EPS
    inside the cutoff. LION's FY2024 (year to 2024-03-31) is −0.42 beside the 10-K/A's −1,102.9M
    on 253.4M shares (−4.35); the FY2026 10-K has −4.58. TradingView has no such year (its earlier
    years are the SPAC's calendar years). Dropping a per-share figure whose net income a later
    filing restates without one moved 3 TradingView cells closer and 10 farther (BALL 2012, WRB
    2010, RGA 2021 among them).
  - Reverse mergers. The cutoff reads the legal acquirer's figures where the next 10-K still has
    them, and TradingView follows no single rule. KNX's 2015 is Swift's (revenue 4.229 B, net
    income 197.6M, EPS 1.38, 143.7M shares) where TradingView has Knight's restated year (1.183 B,
    116.7M, 1.42). TradingView keeps the legal acquirer's DCOM 2019 (EPS 2.5868, ours 2.59) and
    SAFE 2021, and SAFE's 2022 revenue (158.1M) where the cutoff takes the FY2023 10-K's restated
    270.3M. CTOR's 2023 Q1 count is 2.416M against TradingView's 9.016M, and SAFE's 2019 EPS 3.73
    against 23.29. A later 10-K that restates a year's count by a non-split ratio together with its
    net income and revenue marks 8 years in the sample (DCOM, SAFE twice, KNX twice, QTTB, ABTC,
    LION); reading the latest filing there would fix KNX 2015 and break DCOM 2019 and SAFE 2021.
  - TradingView's per-share history is on its own split basis for some filers: DLPN's FY2016 is
    −193.2 there, the FY2017 10-K's −9.66 adjusted again for the 1-for-2 split of 2017 that 10-K
    already shows (ours −96.6, its count 4.39M against 6.05M for the first half of 2016 before the
    split). CNSP's FY2021 (ours −9,900, TradingView −495,027) and CHGA's (−16.05, −321.18) differ
    by factors of 50 and 20. The split dating moved more cells away from TradingView this way:
    GDC's FY2021 (−20.36, −2,981.25), 2021 Q3 and 2022 Q1, AUUD's FY2022 (−234.43, −1,803.02),
    APVO's 2019 Q1 (−6,050.88, −4,477,123.76) and ABTC's 2021 Q3, 2022 Q1 and FY2021 basic (−24.44,
    −733,065). TradingView's figures there are 7.7 to 30,000 times ours. So did the amendment
    rule for GNLN's 2022 Q2 (diluted EPS −181.6 on 66,750 shares, today's basis by its ledger;
    TradingView −1,499,256), while YYAI's FY2022 moved toward it (−10,768, not −269.2; TradingView
    −430,585,600).
  - Two splits close together whose restatements show as one compound ratio are read as a third
    split of that ratio. A synthetic filer with 2-for-1 splits seven months apart gets a 4-for-1
    beside them and 76 of 176 per-share and share cells wrong. With the next year's 10-Qs repeating
    the old quarters unrestated, the 4-for-1 is dated at the first split's filing, and the figures
    before it are scaled by 8, not 4 (96 cells). Before the evidence bound, the dating erased the
    first split there, which hid the misread (16 cells). The ledger is built before the dating, and
    a split's first restating filing can be later than its date (HEI's first 2018 split is found
    2018-05-31 and dated 2018-03-01), so dividing an inner split out of a compound ratio by the
    ledger's dates is not reliable. No filer in the sample has a compound group.
- **Operating-line reclassification.** TradingView's statement lines are FactSet's restatement
  of the filing: total revenue, COGS, SG&A and other operating expenses are each adjusted, and
  charges FactSet judges unusual go to a Non-operating > Unusual income/expense row. Pretax income
  still equals the filing. Operating income, operating expenses, other operating expenses, EBIT,
  EBITDA, total operating expenses and non-operating income therefore differ for filers with such
  charges.
  - KO operating income 2025: 13.762 B against 15.18 B; 2024: 9.992 B against 13.83 B.
  - KO other operating expenses: ours −0.85 to −4.16 B, TradingView's −234 M to +3 M.
  - KO Unusual income/expense: −1.51, −1.25, −1.94, −4.05 and −0.97 B for 2021–2025. It does not
    equal the operating-income gap.
  - NVDA FY2023 operating income: 4.224 B against 5.58 B. MNST 2024 EBITDA: 2.011 B against
    2.150 B. AAPL, which has no such charges, matches exactly.
- **Disposal gains in discontinued operations.** TradingView subtracts the pre-tax disposal gain
  from discontinued operations, floored at 0, and its net income, EPS, payout ratio and P/E
  follow. The filed figures stay.
  - JNJ FY2023 (the Kenvue exchange offer): 843 M / 14.17 B / 5.53 against the filed 21,827 M /
    35,153 M / 13.72; payout ratio 84.93% against about 34%.
  - EMR FY2022: 861 M / 2.75 B / 4.60 against 1,347 M / 3,231 M / 5.41.
  - EMR FY2023: 0.00 / 2.15 B / 3.73 against 11,073 M / 13,219 M / 22.88.
- **GOOGL depreciation.** TradingView's EBITDA less operating income equals our depreciation for
  2023–2025, but is 2.17 and 2.45 B higher for 2021–2022. Recheck at the next fixture capture.
- **TradingView's own adjustments.** TradingView's total assets differ from the filed balance sheet
  by 2–7% for PGR, DUK and CRM, for reasons it does not publish. The SEC document keeps the filed
  figure, which equals the 10-K's `LiabilitiesAndStockholdersEquity`.

## TradingView history

- **Columns.** `FINANCIALS_HISTORY_COLUMNS` (`tradingview-fields.ts`) has:
  - fiscal-year and fiscal-quarter history arrays for revenue, gross profit, net income, EBITDA,
    free cash flow, capex, EPS, total assets, total debt and dividends per share;
  - the earnings and revenue estimate series;
  - the latest-period scalars: currency, release dates, TTM figures, share counts, employees,
    shareholders, balance-sheet totals, enterprise value and dividends;
  - for the Overview (Phase 3, appended because the normalizer reads a row by position): `close`,
    `market_cap_basic`, `earnings_per_share_diluted_ttm`, `revenue_per_share_ttm`,
    `sum_for_enterprise_value`, `dividends_yield` (the indicated yield, used to infer the payment
    frequency), `dividends_yield_current`, `dividend_payout_ratio_ttm` and
    `dividend_payment_date_recent`. They need no schema bump: every claim refetches TradingView and
    the hash-driven write stores the new content.
  - G3a (appended the same way, checked against `metainfo` on 2026-10-31):
    `dividend_payment_date_upcoming` (a `time` column, the Dividends "Next payment date"),
    `ebitda_ttm`, `free_cash_flow_ttm`, `capital_expenditures_ttm` (already negative, the twin of
    `neg_capital_expenditures_ttm`) and `net_revenue_ttm` (a bank's Summary "Net revenue"). No
    revision either: a viewed symbol's document is refetched once it is 24 h old, so the keys
    reach every viewed symbol within a day. Until then a stored document has no key for them,
    which readers can tell from an unpublished `null`. No view reads them yet (G3m, G3o, G4g).

  Every name was checked against TradingView's `metainfo`. A name the scanner does not know comes
  back `null` for every symbol, so a renamed column fails silently.

  Capex is stored negative (an outflow), as in the SEC document, although the
  `capital_expenditures_unchanged_*` columns are positive.
- **Request.** `fetchFinancialsHistory` (`services/scanner/src/tradingview.ts`) sends one POST to
  `america/scan` for the whole batch, with 50 tickers at most (it throws above that). A ticker
  TradingView does not know is absent from the answer, which means no data, not an error. A
  non-200 answer throws `TradingViewRequestError` with the status and the `Retry-After` header.
- **Normalizer** (`normalize-tradingview-history.ts`):
  - Plain `*_h` arrays come newest first and are reversed.
  - `earnings_fq_h` and `revenues_fq_h` come oldest first, with their own fiscal labels.
  - There is no `fiscal_period_fq_h`, so quarterly labels come from `fiscal_period_current` or from
    the fiscal-year and quarter end dates.
  - It returns `null` when there is neither history nor estimates (ETFs).
  - ADR history is per ADR, in `fundamental_currency_code`.
- **Keyed by symbol.** The document is keyed by symbol, because per-share figures differ between
  BRK.A and BRK.B.

## TradingView quote websocket

The scanner REST returns `null` for annual estimates with forecast years, per-period report dates,
forward ratio history and payout history, and has no company profile or segment revenue.
TradingView's quote websocket publishes all of them to an anonymous session. The client is
`TradingViewQuoteClient` (`services/scanner/src/tradingview-quote.ts`), with the frame codec in
`tradingview-quote-frames.ts`. The field list and the normalizer are in
`packages/scanner-core/src/financials/` (`tradingview-quote-fields.ts`,
`normalize-tradingview-quote.ts`). Only the leader-only worker builds the client, so an API pod
never opens a socket.

**Protocol.**

- **Connection.**
  - URL `wss://data.tradingview.com/socket.io/websocket`, sent with one header,
    `Origin: https://www.tradingview.com`. The User-Agent is undici's default.
  - Node 22's global `WebSocket` (undici) takes the non-standard `{ headers }` init, so the scanner
    has no `ws` dependency.
  - On a runtime without a global `WebSocket`, the client is built disabled with one warning, and
    its status row reads `disabled`.
- **Framing.**
  - Every payload travels as `~m~<length>~m~<payload>`, several to one websocket message.
  - The length counts UTF-16 code units (`string.length`): the frame carrying 台積電 declares 471
    characters for 477 UTF-8 bytes.
  - The codec carries an unfinished frame over to the next message.
  - The server's heartbeat payload `~h~<n>` is echoed back framed.
- **One socket per pass** (`fetchQuotes`):
  1. Open. One 10 s timer covers the open and the greeting, which is the first message.
  2. Send `set_auth_token ["unauthorized_user_token"]`, then `quote_create_session ["qs_<12 hex>"]`,
     then one `quote_set_fields` with the 129 fields below (never empty), 3,357 characters (1,059
     with the 40 fields of revision 2).
  3. Send `quote_add_symbols` with at most 9 plain `EXCHANGE:SYMBOL` tickers and arm a 15 s timer
     for that chunk. Before the next chunk: a heartbeat write, then `quote_remove_symbols` of the
     previous chunk.
  4. Close with code 1000.
- **Answers.**
  - A `qsd` with `s: 'ok'` merges its `v` field by field. A symbol's answer comes in two frames.
  - `quote_completed` settles the ticker `ok` with the values merged so far. A ticker answered
    only with `quote_completed` settles `ok` with no values (the client tests simulate it; in the
    revision-2 capture SPY sends its profile and dividend fields).
  - A `qsd` that arrives after its ticker's `quote_completed` is dropped. With the 40 fields, all
    16 answered tickers of the revision-2 capture sent every field before completion, and no frame
    came late in 5 s of listening after the last one.
  - A `qsd` with `s: 'error'` settles it `error` with `errmsg` (`no_such_symbol`). No completion
    follows.
- **Session failures.** Each pauses every session (Pacing below).
  - `refused`: an error or close before the socket opened, or the socket could not be created. A
    403 or 429 handshake shows only this way.
  - `timeout`: no greeting within 10 s, or a chunk's 15 s ran out before any ticker of the session
    settled `ok`.
  - `closed`: an error or close after the open, before every ticker settled, or a failed send.
  - `protocol`: a binary message, an undecodable frame, `critical_error` or `protocol_error`, or an
    answer longer than `QUOTE_MAX_CHARS_PER_SYMBOL` × tickers characters.
- **Per-symbol failures.**
  - A chunk timer that runs out after some ticker of the session settled `ok` leaves the rest
    `silent`. That is a failure of those symbols, with no circuit.
  - `timeout` and `closed` charge the tickers that were asked and not settled to
    `financials_source_failures`, so a ticker TradingView hangs on backs off alone. `refused`,
    `protocol` and `budget` charge nobody.
- **Abort.** An abort closes the socket at once. No failure, pause or charge is recorded, but a
  socket already opened counts toward the hour's budget.

**Fields, groups and blocks** (`TRADINGVIEW_QUOTE_FIELDS`). The list is appended to, never
reordered: its order is the request text, and tests pin it. It holds 129 names: the 34 of content
revision 1, the 6 of revision 2, then the 89 of revision 3 (G3a).

| Group | Fields | Feeds |
| --- | --- | --- |
| none (identity) | `fundamental_currency_code` | `currency`: the unit check against the scan document's currency |
| `earnings` | `earnings_fy_h`, `revenues_fy_h` | Earnings tab Annual and its forecast years; Overview Earnings Annual |
| `reportDates` | `earnings_release_date_fq_h`, `earnings_fiscal_period_fq_h`, `earnings_release_date_fy_h`, `earnings_fiscal_period_fy_h` | Tooltip Dates, 8 periods deep each |
| `reportDates` (next report) | `earnings_release_next_date`, `earnings_publication_type_next_fq`, `earnings_release_next_trading_date_fy` | The Next report date marks; the first forecast year's Date |
| `forward` | `fiscal_period_fy_h`, `fiscal_period_fq_h`, and `{price_sales, price_earnings, price_book, enterprise_value_ebitda, enterprise_value_ebit, enterprise_value_sales}_fwd_{fy_h, fq_h}` (12 arrays) | Statistics forward rows, Annual and Quarterly |
| `forward` (NTM) | `revenue_estimate_ntm`, `eps_estimate_ntm`, `ebitda_estimate_ntm`, `ebit_estimate_ntm`, `book_value_per_share_estimates_fq_h` | The forward rows' Current |
| `dividends` | `dividend_ex_date_h`, `dividend_record_date_h`, `dividend_payment_date_h`, `dividend_amount_h`, `dividend_type_h` | Payout history |
| `profile` block, not a group (revision 2) | `ceo`, `founded`, `web_site_url`, `business_description` | Key facts Founded, CEO and Website; About when the symbol description has no text |
| `segments` block, not a group (revision 2) | `revenue_seg_by_business_h`, `revenue_seg_by_region_h` | The Segments tab and the Overview Segment revenue cards |
| `nextReport.annualExactReleasedAt`, not a group (revision 3) | `earnings_release_next_date_fy` | The Earnings card's Annual "Next:" date (G3e) |
| `layout` block, not a group (revision 3) | `report_type`, `fund_view_modes` | The statement template (G6c) and the Overview branch: Banking, Insurance, Other, Industrial (G4g) |
| `capitalStructure` block, not a group (revision 3) | `TRADINGVIEW_QUOTE_CAPITAL_STRUCTURE_FIELDS`: `preferred_stock_carrying_value`, `minority_interest`, `cash_n_due_f_banks`, each `_fq` and `_fh` | Capital structure's preferred stock, minority interest and a bank's cash (G4g) |
| `history` block, not a group (revision 3) | `<name>_fy_h` and `<name>_fq_h` for the 40 `TRADINGVIEW_QUOTE_HISTORY_FIELDS` | Every series TradingView's in-chart Overview cards read (chunks 49711 and 62164): Revenue to profit conversion in every view mode, Financial health's Industrial, Banking and Insurance cards (G3k, G4g) |

- **Group status.** Each group is judged on its key fields (`TRADINGVIEW_QUOTE_GROUP_KEYS`):
  `earnings_fy_h` or `revenues_fy_h` for `earnings`, `earnings_release_date_fq_h` for
  `reportDates`, `fiscal_period_fy_h` for `forward`, `dividend_ex_date_h` for `dividends`.
  - `ok` when a key field has entries.
  - `none` when a key field is published and every one is empty.
  - `absent` when every key field is missing.

  A renamed field leaves its group `absent`. The session canary catches that for the earnings and
  dividend groups.
- **Block status.** The `profile` block and each segment breakdown carry their own `ok`, `none` or
  `absent` (Normalization below). They are never in `groups`, so the no-data refusal, I7, the
  null-document rule and the canary read only the four groups. One company losing its segments
  therefore never fails a refresh or freezes its earnings. A renamed block field is only logged
  (Session warnings below).
- **Not requested on purpose.**
  - `earnings_fq_h`, `revenues_fq_h` and `earnings_release_date` repeat the scan document.
    Quarterly stays on the scan document, so a socket outage leaves it whole.
  - The `*_fh_h` pairs: RIO's `earnings_fq_h` already equals `earnings_fh_h`, with H labels. The
    revision-3 history holds the `_fy_h` and `_fq_h` arrays only, so a half-year reporter's
    Overview cards have no half-year series ([Known limits](#known-limits-of-the-quote-and-yahoo-sources)).
  - `earnings_release_next_time` and `is_next_earnings_release_date_estimated`: the stored
    `earnings_publication_type_next_fq` carries the same signal (−1/0/1 against 11/10/12 for all
    9 symbols probed on 2026-10-31; the estimated flag was sent for none).
  - `eps_estimates_*` and `revenue_estimates_*`: their average is the Estimate in `*_fy_h`.
  - `*_fwd_current`: a second price clock, and the hash would change every day. Current is
    re-priced instead ([Forward rows](#forward-rows)).
  - `dividends_availability`.
  - Price fields (`lp`, `ch`), which stream after completion and would change the hash.
- **Size.** With the 40 fields an answer is 21.7 KB per symbol on the wire at the median, 28.5 KB
  at p95 and 32.7 KB at most (NYSE:B), over the 504 registry symbols. The 6 revision-2 fields are
  10.4 KB of it at the median and 19.8 KB at most. In the app fixtures' documents the profile
  takes 0.6–1.8 KB (mostly About) and the segments 1.7–4.9 KB; AAPL's whole document is about
  19 KB.
  - With the 129 fields (the revision-3 capture's 18 symbols, 2026-10-31) an answer is 36.8 KB at
    the median and 53.8 KB at most (NYSE:B framed, 93 of the fields sent); TradingView leaves out a
    field it has nothing for (JPM sends no COGS, TRV no loans). In the fixtures' documents the
    history takes 13.8–20.5 KB and the capital structure about 0.2 KB; JPM's whole document is
    33.9 KB.

**Normalization and hashing.** `normalizeTradingViewQuote(ticker, values)` returns
`{ document, groups }`. It is pure, and the app's fixture builder runs it too.

- `document` is `null` when no group is `ok`.
- Every object is built as a literal in the interface's key order, and the merged `v` is never
  spread. How TradingView splits an answer across `qsd` frames, or orders its keys, cannot change
  the text.
- **Annual estimates.**
  - An entry whose `FiscalPeriod` is not a string is dropped.
  - Each entry maps to `{period, actual, estimate, reported: IsReported === true}`. Finite numbers
    are kept as published, anything else is `null`.
  - Entries sort by label: `YYYY`, `YYYY-Qn` and `YYYY-Hn` sort correctly as text.
- **Report dates.**
  - `earnings_fiscal_period_*_h[i]` is joined with `earnings_release_date_*_h[i]`; both come
    newest first.
  - A non-string label or a non-finite date is dropped, and seconds become ms.
  - A label listed twice keeps its newest date.
  - The result sorts oldest first. Readers join by label, never by index.
- **Next report.** `releasedAt` and `annualReleasedAt` (a 00:00 UTC day stamp) in ms;
  `publicationType` as sent: 10 is a date not confirmed, 11 before the open, 12 after the close,
  13 a confirmed date with no time. From revision 3, `annualExactReleasedAt` is
  `earnings_release_next_date_fy` in ms, the next fiscal-year report to the minute (AAPL
  2026-11-02T21:30Z, MSFT 2027-07-27T12:00Z), `null` when not sent.
- **Layout** (revision 3). `reportType` is `report_type` and `viewMode` is
  `fund_view_modes.traditional[0]`, TradingView's `extractTraditionalFundViewMode`
  (`fund_view_modes` arrives as an object, `{"traditional":["banking"]}`). Each is kept as sent
  when it is a name of TradingView's own `FundViewMode` enum (`TRADINGVIEW_VIEW_MODES`: `banking`,
  `etf`, `industrial`, `synthetic`, `insurance`, `other`, `crypto-derivative-metrics`, `bond`,
  from its in-chart bundle), else `null`; the app reader holds the stored value to the same list.
  Measured: JPM and HSBC banking, TRV and PGR insurance, O and SCHW other, SPY a
  `null` template and the `etf` mode, every other fixture company industrial.
- **Capital structure** (revision 3). Every `TRADINGVIEW_QUOTE_CAPITAL_STRUCTURE_FIELDS` key,
  in list order, a finite number as sent, else `null`. JPM: preferred 21.04 B, cash due from banks
  21.26 B, no minority interest sent; KO minority interest 2.16 B, O 2.38 B. No quarterly reporter
  sends the `_fh` values.
- **History** (revision 3). `annualPeriods` and `quarterlyPeriods` are the forward block's labels
  (`fiscal_period_fy_h`, `fiscal_period_fq_h`, oldest first). Each `<name>_fy_h` / `<name>_fq_h`
  array is kept, reversed to oldest first, only when its length equals its labels' (20 and 32 on
  2026-10-31; AAOI's years are 16); elements are a finite number as published, else `null`. A name
  not sent is absent; one sent with no value (JPM's `gross_profit_fq_h`) is all `null`. Keys are
  TradingView's names without the suffix, in list order. Signs are TradingView's (expenses
  negative), ratios in percent.
- **Forward ratios.**
  - Labels and ratio arrays are reversed to oldest first. A label array with a non-label entry
    reads `[]`.
  - A ratio array is kept only when its length equals its labels'.
  - Elements are a finite number as published, else `null`.
  - Field names become kebab keys (`enterprise_value_sales` → `enterprise-value-to-revenue`).
- **NTM.**
  - `revenue`, `eps`, `ebitda` and `ebit` are the four scalars.
  - `book-value-per-share` is the sum of the first four unreported quarters' `Estimate.average` in
    `book_value_per_share_estimates_fq_h`, as `Number(sum.toFixed(6))`. It is `null` unless all
    four are finite. AAPL: 7.808211 + 9.063365 + 9.971307 + 10.36794 = 37.210823, TradingView's
    Current P/B forward basis.
  - Nothing else of that estimate family is stored.
- **Payouts** (only when `groups.dividends` is `ok`).
  - The five arrays are zipped by index. Arrays that are missing or of unequal length throw: a
    per-symbol failure, and the stored document stays.
  - A row without a finite ex-date or amount is dropped.
  - Dates are the UTC day of TradingView's 11:59Z stamp. Amounts are `Number(x.toFixed(6))`.
  - Exact duplicates collapse, and rows sort by `(exDate, amount)`.
  - Declared future rows are kept. `paymentDate` is `null` on a declared row whose payment date is
    not set (TM). `frequency` is `dividend_type_h` as sent: Quarterly, Monthly, Semi-Annual, Annual
    or Other.
- **Profile** (`readProfile`; written at revision 2 and above, even when every field is missing).
  - `status` is judged on `business_description` alone: `ok` for text that is not blank, `none`
    for a value sent that is not that, `absent` for one not sent or null. A missing CEO, year or
    website never changes it.
  - `ceo` is trimmed and kept as spelled ("Jen Hsun Huang"), else `null`.
  - `founded` is an integer from 1 to 9999, else `null`. The bound needs no clock, so the
    normalizer stays deterministic.
  - `website` is `new URL(web_site_url).href` when the protocol is http or https and the URL has no
    username or password (`http://www.ao-inc.com/`), else `null`. The app derives the host it
    prints.
  - `about` is the trimmed `business_description` when `status` is `ok`, else `null`. Before the
    write, the quote step puts the symbol description in its place when there is one, which also
    makes `status` `ok` ([TradingView symbol description](#tradingview-symbol-description)).
- **Segments** (`readSegmentBreakdown`, one per field: `bySource` from
  `revenue_seg_by_business_h`, `byCountry` from `revenue_seg_by_region_h`).
  - A field not sent or null is `absent` (SPY), one that is not an array is `none`; both have no
    periods or series.
  - An entry is a year when it is a record with an integer `date` from 1 to 9999. A repeated date
    keeps its first entry. A year whose `segments` is not an array stays, with no values (MFG By
    source 2014–2025).
  - Within a year a segment needs a label with text left after trimming and a finite value; the
    first entry of a label wins. Values are stored as published, negatives and float noise
    included (AAOI's 2010 `32959000.000000004`).
  - Series order is TradingView's legend order: years newest first (sorted here, never trusted as
    sent), entries in the order sent, and a label takes its place at its first value `>= 0`.
    Labels that never reach 0 follow, in the order first seen. Rows are never sorted by value. The
    labels are held in `Map`s, so a `__proto__` label stays an ordinary label.
  - `periods` are TradingView's fiscal-year labels as text, oldest first, every year listed, empty
    years included. They are not contiguous (IDCBF has no 2023) and follow TradingView's numbering
    (NVDA's year ending in January 2026 is "2025"), so readers join by label. Each series'
    `values` are aligned to `periods`, `null` where the year does not list the label.
  - `status` is `ok` when any value is finite, else `none`. It says nothing about recency.
- **Never stored:**
  - the consensus `date`, `est_num`, `median`, `high` and `low`;
  - each point's `Type`;
  - session ids, `release` and capture times.
- **Hash.** `content_hash` is the SHA-256 of the JSON text, as for every document, so the
  change-only write moves only `checked_at` when nothing changed. The hash is taken before
  storage; the `jsonb` column reorders keys on the wire.
- **`as_of`.** The UTC day of the newest quarterly report date, else the newest annual one, else
  `null`.
- **`contentRevision`.** `TRADINGVIEW_QUOTE_CONTENT_REVISION` (3); absent reads as 1. A ready
  document below the writer's revision is due
  ([Convergence after deploy](#convergence-after-deploy)).
  - 2 added the optional `profile` and `segments` blocks. The normalizer always writes both at
    revision 2. Revision-1 bodies keep arriving from the app's 7-day cache, from an older worker
    and after a rollback, so readers treat a missing block as "not stored yet", never as an error.
  - 3 (G3a) added `nextReport.annualExactReleasedAt` and the `layout`, `capitalStructure` and
    `history` blocks, written at revision 3 and above, by the same rule. The app reads them only
    through `readQuoteAnnualExactReleaseState`, `readQuoteLayoutState`,
    `readQuoteCapitalStructureState` and `readQuoteHistoryState` (`quote-document.ts`), each
    `loading`, `not-stored-yet`, `source-unavailable` (malformed, or no currency for the two
    figure blocks) or `ready` by the profile's rule. No view reads them yet: the UI halves are
    G3e, G3k, G3m, G3o, G4g and G6c.

**Pacing, budget and circuit.** These are constants, not environment variables.

| Constant | Value | Why |
| --- | --- | --- |
| `QUOTE_CONNECT_TIMEOUT_MS` | 10 000 | The open and the greeting; both took 0.9–1.2 s in the probes |
| `QUOTE_ANSWER_TIMEOUT_MS` | 15 000 per chunk | 9 symbols answered within 1.2 s; two server heartbeats fit |
| `QUOTE_SYMBOLS_PER_ADD` | 9 | The most tested in one add |
| `QUOTE_SESSION_SPACING_MS` | 30 000 | The floor between socket opens |
| `QUOTE_SESSIONS_PER_HOUR` | 60, rolling | One page view is one pass and one socket; at 20, one person reading 20 company pages in an hour would pause the source |
| `QUOTE_SYMBOLS_PER_HOUR` | 600, rolling | Above the earnings-season peak (about 80 symbols a day) |
| `QUOTE_MAX_CHARS_PER_SYMBOL` | 170 000 | About 3× the largest real answer (NYSE:B, 53,790 characters framed with the 129 fields of revision 3; 32,729 with the 40 fields). A session that ignored the field list (276 KB for one symbol) fails as `protocol` |
| `QUOTE_REFUSED_PAUSE_MS` | 30 min, doubling | 30, 60, 120, 240, then 360 min |
| `QUOTE_FAILURE_PAUSE_MS` | 5 min, doubling | `timeout` and `closed` |
| `QUOTE_PROTOCOL_PAUSE_MS` | 6 h, fixed | Logged with `console.error` |
| `QUOTE_MAX_PAUSE_MS` | 6 h | The cap of every escalation |

- **Spacing is a wait, never a skip.** `fetchQuotes` sleeps until 30 s after the last open, with a
  heartbeat write before and after the sleep.
- **Budget.**
  - A socket counts at its open, whether it is refused or not: it anchors the spacing and spends the
    budget.
  - While the rolling hour holds 60 sessions or 600 symbols, the client reads `paused` with reason
    `budget`, until the oldest entry leaves the hour.
  - A session whose symbols would pass 600 is refused and sets the same pause.
  - The budget never escalates and is never waited on.
- **Circuit.**
  - Consecutive session failures double the pause, one count for every reason, capped at 6 h.
  - A session with an `ok` answer resets the count. A session that served a ticker before it
    failed starts the escalation over.
- **Session canary** (`judgeQuoteSession`). It runs on every answered session. A verdict sets the
  6 h `protocol` pause; nothing is written and nobody is charged, since the fields are wrong, not
  the symbols.
  - At least 2 answered symbols whose scan document has quarterly estimates, and none with
    `groups.earnings` `ok`: `earnings fields absent`.
  - At least 2 answered payers (by the scan document), and every one with `groups.dividends`
    `absent`: `dividend fields absent`.
  - At least 3 due symbols, and every answer `error`: `every symbol refused`.
- **Session warnings** (`readQuoteSessionWarnings`). They run after the canary, over the session's
  non-null documents, and only warn: no pause, no charge, and every document is still written.
  With at least 2 documents, each block that every one of them lacks (`absent`, or no block at all)
  logs `[scanner] financials quote session: <warning>`, where the warning is `profile fields
  absent`, `revenue_seg_by_business_h absent` or `revenue_seg_by_region_h absent`. Every registry
  symbol carries the blocks, so a whole session without one points at the field list, not the
  symbols. They judge the websocket's own fields, before the symbol description is merged in, so a
  REST About cannot hide a lost `business_description`. A canary verdict would instead pause the
  whole source for 6 h, which would stop Phase 4 refreshes over a Phase 5 field.
- **Logs.** The client logs one line per opening:
  `[scanner] TradingView quote <reason>; no session for N s. <message>`. It is a warning, or an
  error for `protocol`. Sessions refused while the pause runs log nothing.
- **Heartbeat.** The worker writes its heartbeat, and so both status rows:
  - before and after the spacing wait;
  - between chunks;
  - after a circuit opens;
  - before each symbol description call;
  - before each SEC filer and each Yahoo request.

  No silent stretch passes about 30 s, inside the endpoint's 2-minute heartbeat rule. A pass's
  worst case is about 355 s plus SEC, inside the 10-minute lease: the scan 20 s, spacing 30 s,
  connect 10 s, 6 chunks × 15 s at a batch of 50, the symbol descriptions' 60 s budget plus one
  call started just before it ran out (0.25 s spacing and a 5 s timeout), and Yahoo
  10 × (2 s + 12 s). In practice Yahoo's first timeout opens its circuit and stops the step.

**Kill switch.** `SCANNER_FINANCIALS_QUOTE_ENABLED`, on unless exactly `0`.

- Off, the client is built disabled and its status row reads `disabled`. No socket opens, and the
  symbol description client is not built, so no About call is made either.
- Stored quote documents are still served: the endpoint splices a ready document whatever the gate.
- The value is read once at start, so it takes effect when the scanner container is recreated
  ([Operations](#operations)).

**Restart memory.** The VM reboots daily at 08:00, and leadership moves on a failover. A new leader
takes over its predecessor's state once per process: on the first iteration that finds migration
045, before its first status write.

- **Pauses.** A stored status row whose pause is still running gives the client its pause, reason
  and failure count. The last success, failure and error always come back.
- **Budgets.** The last hour's `financials_runs` rows with `quote_sessions > 0 or yahoo_requests >
  0` refill both rolling budgets, each run counted at its `started_at`. A pass killed mid-flight
  never wrote its counts.
- **Failure.** A failed restore read is logged. The sources wait for the next probe (10 minutes)
  while TradingView and SEC run on.

## TradingView symbol description

The About text TradingView's chart shows. `TradingViewSymbolDescriptionClient`
(`services/scanner/src/tradingview-symbol-description.ts`) fetches it, and
`read-tradingview-symbol-description.ts` (`packages/scanner-core/src/financials/`) flattens it and
puts it into the quote document's profile. Only the quote step of the leader-only worker calls it.

- **Request.** `GET https://www.tradingview.com/api/v1/symbol-ast-description/?symbol=<EXCHANGE:SYMBOL>`
  (the quote's ticker), with `User-Agent: Mozilla/5.0 (compatible; ProCharting/1.0)` and
  `Accept: application/json`.
  - No cookie, Origin or Referer is needed. Node's default User-Agent also got a 200 in the probe.
  - An answer takes 0.2–0.5 s (0.8 s on a new connection). It is `application/json` with
    `cache-control: max-age=86400`.
- **Answer.** A text tree, `{type: "root", children: [...]}`.
  - Every company's text is one string child.
  - Two other node types were seen, both only in TVC:DXY: `{type: "b", children}` (bold) and
    `{type: "url", params: {url, linkText, relFollow}}` (a link with no children).
  - Line breaks arrive as `\r\n` inside strings.
  - A symbol TradingView does not know answers 404 `{"code":"not_found"}`.
- **Flattening** (`readTradingViewSymbolDescriptionAnswer`). Strings as sent, a link's `linkText`
  and a node's children in order; `\r\n` and `\r` become `\n`, and the result is trimmed.
  - It reads own keys only and never throws.
  - It returns `{text: null}` for a root node with no text, and `'unreadable'` for an answer that
    is not a root node or passes 16 levels, 10,000 nodes or 20,000 characters.
  - `readTradingViewSymbolDescription` returns the same text, with `null` for both cases. The app's
    fixture builder reads the capture with it.
  - The flattened text has the in-chart About's length: KO 793, JPM 1540, AAOI 427.
- **Client limits.**

  | Constant | Value |
  | --- | --- |
  | `SYMBOL_DESCRIPTION_TIMEOUT_MS` | 5 000, a plain timer kept armed through the body read |
  | `SYMBOL_DESCRIPTION_SPACING_MS` | 250 between calls in the process, on the wall clock |
  | `SYMBOL_DESCRIPTION_MAX_BODY_CHARS` | 64 000, about 40× the largest answer seen (NYSE:BRK.B, 1,664 characters) |
  | `SYMBOL_DESCRIPTION_PASS_BUDGET_MS` | 60 000 per pass (`financials-sources.ts`) |
  | `SYMBOL_DESCRIPTION_STOP_FAILURES` | 2 failures in a row end the pass's calls (`financials-sources.ts`) |

- **Outcomes of one call.**
  - A 200 with text: the text.
  - A 404, or a 200 whose root has no text: no text.
  - Any other status, a timeout, a network error, a body over 64,000 characters, one that is not
    JSON, a JSON body that is not a root, or a root past the depth, node or 20,000-character bound:
    a failure.
  - An abort rejects with its reason.
- **The About step** (`createAboutStep`, inside the quote step). It runs only on a document the
  step will write (`storeQuoteAnswer`'s `prepare`), after the canary and the session warnings. For
  each such document, in turn: a heartbeat, one call, then `withSymbolDescription`.
  - Text: `profile.about` is that text, `aboutSource` is `symbol-description` and `profile.status`
    is `ok`.
  - No text (a 404 or a root with no text): TradingView has no description, so `about` is the
    websocket's `business_description` with `aboutSource: 'quote'`.
  - No answer (the call failed, the step stopped calling, or the worker is stopping): the stored
    document's About is kept when its `aboutSource` is `symbol-description`. The worker's state
    read carries that text (`quoteSymbolDescription`). A failing endpoint therefore never swaps a
    stored REST text for the websocket's. Without such a stored text, `about` is the websocket's
    text with `aboutSource: 'quote'`.
  - Neither text: the profile stays as normalized, with no `aboutSource`.
  - A failed call is never the symbol's failure. It writes no failure row, never pauses the quote
    client and never touches the claim, and the document is still written.
- **Stop rule.** After 2 failures in a row, or once 60 s of the pass is spent, the rest of the pass
  makes no call, and one warning is logged:
  `[scanner] financials symbol descriptions stopped for this pass: <reason>; the rest keep their stored symbol description or the quote's text`.
  Failures that are not in a row never stop it. A failing heartbeat counts as a failed call.
- **Kill switch.** It has none of its own. `createFinancialsWorker` builds the client only while
  `SCANNER_FINANCIALS_QUOTE_ENABLED` is on. Without a client no call is made and the About is the
  websocket's text.
- **Budget.** It has none of its own. A call follows each quote answer the step stores, so the
  quote's 600 symbols an hour bound the calls too. A healthy batch of 50 takes about 24 s, the
  default batch of 10 about 5 s.
- **`aboutSource`** records which text `about` holds: `symbol-description` or `quote`. It is absent
  when `about` is `null`, and the app does not read it.

## Yahoo payout fallback

`YahooDividendsClient` (`services/scanner/src/yahoo-dividends.ts`) and `normalizeYahooDividends`
(`packages/scanner-core/src/financials/normalize-yahoo-dividends.ts`). It is built only in the
leader-only worker. The app's `parseYahooCorporateEvents` is not reused: it keeps dates only, and
the scanner image cannot import the app.

- **When** (`isYahooDue`). Only in a worker pass, never on a page view, and only when all of these
  hold:
  - the symbol is a company that is not a depositary receipt;
  - its scan document says it pays (`dividend_amount_recent` or `dividend_amount_upcoming` is set);
  - the quote does not cover it. Either the quote document has no payout rows (not ready, or
    `groups.dividends` is not `ok`), or the quote is not serving (gate closed, the symbol backing
    off, or the document stale) and its newest ex-date is older than the scan's
    `dividend_ex_date_recent` (UTC day);
  - Yahoo's document is missing or stale: 23 h in the worker (`YAHOO_WORKER_STALE_MS`), 24 h at the
    endpoint;
  - the symbol is not backing off for Yahoo, and Yahoo's gate is open.

  A serving quote makes Yahoo irrelevant even when its newest ex-date trails the scan's, so a
  healthy socket never sends traffic to Yahoo.
- **Request.**
  `GET https://query2.finance.yahoo.com/v8/finance/chart/<symbol>?period1=<1 January of (UTC year − 8)>&period2=<now>&interval=1d&events=div,splits&includeAdjustedClose=false`,
  with `User-Agent: Mozilla/5.0 (compatible; ProCharting/1.0)`.
  - `interval=1d` over an explicit window is the only form proven complete; `range=max` and monthly
    bars drop events.
  - The body is about 45–55 KB gzipped.
  - Splits are ignored: Yahoo's amounts are already split-adjusted.
- **Spellings.** The directory key is asked first, then its dash form, once, after a 404 or a
  `Not Found` chart error ([Identity](#identity)).
- **No document.** When neither spelling exists, or the body has a chart error or no payout left,
  a stored ready document is confirmed (only `checked_at` moves); otherwise `empty` is written.
- **Client limits.**

  | Constant | Value |
  | --- | --- |
  | `YAHOO_TIMEOUT_MS` | 12 000, a plain timer kept armed through `response.json()` |
  | `YAHOO_SPACING_MS` | 2 000 between requests |
  | `YAHOO_REQUESTS_PER_HOUR` | 60, rolling; both spellings count; seeded from the runs at start |
  | `YAHOO_MAX_REQUESTS_PER_PASS` | 10 symbols |
  | `YAHOO_HISTORY_YEARS` | 8 |

- **Circuit.**
  - **403, 429 and 503** (`rate-limited`): `Retry-After`, else 30 minutes doubling, capped at 6 h.
    Nobody is charged, and the step stops.
  - **Another 5xx, a timeout or a network error** (`server-error`): 5 minutes doubling, capped at
    1 h. That request fails as its symbol's, so a symbol whose request always fails backs off on
    its own. The rest of the step stops.
  - **A spent hour** (`budget`): the step stops.
  - **Another 4xx, or a body that is not JSON**: that symbol's failure, with no circuit.
- **Parser.**
  - It reads only the values of `chart.result[0].events.dividends`: each event's `date` and
    `amount`, never the map key. KO's 2001-09-12 dividend sits under the 2001-09-10 bar.
  - The ex-date is the New York calendar day of `date`.
  - It drops a non-finite or non-positive amount and an event after today (New York).
  - Amounts are `Number(x.toFixed(6))`. Exact duplicates collapse, and rows sort oldest first.
  - It returns `null` on a chart error or when no row is left. A body with no `chart` or no
    `chart.result[0]` throws, which is the symbol's failure.
  - The window start is not stored, so the hash changes only when an event enters or leaves the
    window.
- **Storage.** Its own `yahoo-dividends` document: `yahooSymbol` (the spelling that answered),
  `currency` (`meta.currency`) and `payouts` (`{exDate, amount}`). `as_of` is the newest ex-date.
  The quote document is never rewritten because Yahoo answered.
- **Kill switch.** `SCANNER_FINANCIALS_YAHOO_ENABLED`, on unless exactly `0`. Off, the status row
  reads `disabled` and no request is sent. A stored Yahoo document is still spliced while the quote
  does not cover the payer.

### Known limits of the quote and Yahoo sources

- **Report dates are 8 deep.** TradingView sends 8 quarterly and 8 annual report dates. Older
  columns have no tooltip Date.
- **Payout history.** The anonymous quote session covers about 7 years of payouts; Yahoo's window
  is 8 years.
- **Depositary receipts never fall back to Yahoo.** TSM's Yahoo amounts are 1.24–1.33×
  TradingView's (gross against net of withholding, inferred). They would contradict the Dividend
  amount stat beside the table. During a quote outage a depositary receipt's payout history is
  omitted.
- **Yahoo's amounts differ from TradingView's.** O's amounts before 2021-11-15 are TradingView's
  divided by 1.032, and later ones are rounded to 3 decimals. The payout history lists every row,
  so these show when O falls back to Yahoo. Yahoo has no declared future rows, and no record date,
  payment date or frequency.
- **Rewrites.** TradingView's forward ratio history changes within a day, so quote documents are
  rewritten (a new hash and `fetched_at`) more often than daily.
- **The quiet window is checked when the quote step starts.** The spacing wait (up to 30 s) can
  open a socket just after 07:55. The Yahoo step checks before each request.
- **Burst views.** Sockets open 30 s apart, and a pass's SEC part waits behind its socket. The
  third distinct symbol viewed in a burst waited about 50 s for its socket (test clock). The app's
  capped poll (12 ready answers at 2, 2, 3, 5, 8, then 15 s) lasts about 125 s, so a burst of up to
  about four new symbols still fills within one visit; a longer burst's last symbols read the quote
  and Yahoo sections as unavailable until the next view.
- **Sticky probe.** The endpoint's migration 045 flag never resets per database pool. If 045's
  tables went away, `GET /financials` would fail until the scanner restarts.
- **Lost counts.** A pass that throws loses its run counts, so a new leader's budgets are short by
  them.
- **Omitted profile facts.** TradingView omits a field rather than sending null. Of the 504 registry
  symbols, 43 send no `ceo` (ORCL, IDCBF), 10 no `founded` and 1 no `web_site_url` (XOM sends
  neither). The slot prints "—"; TradingView's own page leaves the cell out.
- **Years TradingView's logged-out page locks.** Its Segments page shows 2021–2025 to a visitor
  who is not signed in, while the anonymous socket sends every year (AAOI from 2010, most
  companies 20 years). The tab shows every year the document holds, so its axis can be coarser
  than TradingView's page: KO reads 0–52 B by 13 B against 0–48 B by 12 B.
- **More than 13 labels.** 113 registry symbols have more than 13 labels By source and 87 By
  country, at most 38. Colours follow TradingView's 19-colour cycle, in which 15 and 19 repeat 2
  and 3, and series 20 takes colour 1 again.
- **Half-year reporters' Overview series (G3a).** The revision-3 history stores `_fy_h` and
  `_fq_h` arrays only. TradingView's cards also read `_fh_h` with `fiscal_period_fh_h` for a
  half-year reporter (its period helpers in chunk 66727), so such a company's cards will have
  Annual series and no half-year ones.
- **Fund logos past the Top 10 (G3a).** TradingView's scanner answers an anonymous request at most
  10 bond rows, so a bond fund's rows past its Top 10 mostly have no logo id (BND: 18 of 1,000
  rows resolved). Stock holdings resolve whole (SPY 501 of 503 listings). TradingView's own
  Holdings tab resolves each drawn row through its quote session.
- **The upcoming dividend fields clear at the ex-date (G3a).** On 2026-10-31 O's
  `dividend_payment_date_upcoming` was null, with its 2026-11-13 payment still ahead, because its
  ex-date (2026-10-30) had passed; MSFT and KO, before their ex-dates, sent theirs.
- **Negative values.** 249 symbols carry a negative segment value By source and 95 By country. The
  document keeps them as published. The views treat a negative as no value, as TradingView does,
  except in the Overview donut's percent, whose base is the sum of every value of the period
  ([The view](#the-view)).
- **Empty or old years.** A breakdown is `ok` as soon as any value is finite, whatever its age.
  - MFG By source has values only for 2006–2013. The tab draws those years; the Overview card
    reads only the newest period and shows its not-reported line.
  - IDCBF's newest year, 2025, is all null while 2024 holds data, so its Overview cards show the
    not-reported line too.
  - 22 symbols label their newest year 2026.
- **A lost block is replaced, not carried forward.** A completed answer whose blocks read `absent`
  overwrites a stored document whose blocks were `ok`, while the four groups still decide the
  write. That is TradingView's own state, and it keeps earnings fresh. A one-symbol omission lasts
  until the next refresh (up to 24 h). A field renamed for every symbol erases the blocks over
  about a day of rewrites and opens no data-quality issue: the session warning log line and the
  block-status query ([Operations](#operations)) are the only signals.
- **Website hosts.** `new URL().href` stores an internationalized host in punycode
  (`bücher.de` → `xn--bcher-kva.de`), and the Website fact prints that form. No registry symbol
  has one.
- **A retired symbol description endpoint is silent.** A 404 means "no text", not a failure, so a
  moved or retired endpoint never trips the stop rule and logs nothing. Documents then switch to
  the websocket's text at their next write, which the `aboutSource` query
  ([Operations](#operations)) shows as a rise in `quote`.
- **About line breaks.** Texts that are not a company's can hold `\n` (TVC:DXY); no company text
  did in the probe. The company About collapses them into spaces; the fund About keeps them
  (`white-space: pre-line`, `.fin-about.is-fund`).

## Fund Profile (Phase 6)

The Profile of an ETF or an ETN (`isFundListing`: `fund` with `etf` or `mutual`, `stock` with
`fund` and `etf`, `structured` with `etn`). Closed-end funds and unit trusts stay on company
Financials; mutual funds are not listed. A fund reads three documents, each from its own source,
under the TradingView source label (no vendor text):

| Document | Source and request | Stored as | Freshness |
| --- | --- | --- | --- |
| Fund scan: Key stats (AUM, fund flows 1Y, indicated yield, NAV discount, shares outstanding, expense ratio) and Returns (price and NAV total return, 1M to 5Y) | `america/scan` with `FUND_SCAN_COLUMNS` (19 columns), a request of its own after the companies' | `tradingview`, `document.kind = 'fund-scan'` (`TradingViewFundScanDocument`) | The claim's, like a company's scan document |
| Fund document: info (with the issuer's listing), classification codes, exposure, regions, holdings (the 1,000 largest, `total`, `truncated`, their logo ids), payouts, About | The quote websocket's fund session (`FUND_QUOTE_SESSION`: the 40 `TRADINGVIEW_FUND_FIELDS`), then the logo lookup (`global/scan`) | `tradingview-fund` (`TradingViewFundDocument`) | 24 h, or below `TRADINGVIEW_FUND_CONTENT_REVISION` (2) |
| Series document: AUM (every session) and flows (the last 400 days) | The chart websocket: `FUND:{EX};{SYM};AUM_D` and `FUND_FLOWS_D` | `tradingview-fund-series` (`TradingViewFundSeriesDocument`: parallel `days` and `values`) | 24 h, or below `TRADINGVIEW_FUND_SERIES_CONTENT_REVISION` |

- **A pre-Phase-6 fund row.** A fund's `tradingview` row written before Phase 6 is `empty` (the
  history columns hold nothing for a fund). It reads as missing everywhere: the endpoint answers
  202, the viewed-stale trigger raises the fund, and the pass stores its fund scan document.
- **The fund scan.** `refreshTradingView` sends the companies' request, then the funds' request
  (`fetchFundScan`). The worker spaces the two like passes (5 s), and a failed companies' request
  postpones the funds' claims by the same pause instead of sending theirs. A failed funds' request
  postpones the funds' claims only: the companies' are done, and their quote step runs
  (`companiesPaused`). A ticker the scan leaves out still gets a document with every figure
  `null`, so a fund never answers `no-data`.
- **The fund session.** One socket of the fund client (`TradingViewQuoteClient` with
  `FUND_QUOTE_SESSION`) per pass for every due fund, after the companies' quote step. Its cap is
  1,000,000 characters per fund (AGG's answer is 344,361 with its 1,000 holdings). The store table
  is the quote's, with I7 on the blocks `exposure`, `regions`, `holdings` and `payouts`: a block
  stored `ok` that now reads `absent` is the fund's failure, and the stored document stays. The
  canary pauses the fund client only: two answered funds with no fund field (`fund fields absent`)
  or three refusals (`every symbol refused`). The About is TradingView's symbol description, the
  socket's `business_description` when it has no text (`withFundSymbolDescription`).
- **The issuer's listing and the logo ids** (content revision 2, G3a). `issuer_stock_symbol` is
  the last fund field: `info.issuerStockSymbol`, an `EXCHANGE:SYMBOL` (SPY `NYSE:STT`, QQQ
  `NYSE:IVZ`, VXX `LSE:BARC`) or `null` (BND's Vanguard, GLD's World Gold Council). The socket's
  `top_holdings` carry no logo; TradingView's page resolves each drawn row's `logoid` through a
  quote session of its own. The worker asks TradingView's scanner instead
  (`TradingViewSymbolLogoClient`, `tradingview-symbol-logos.ts`): one POST to `global/scan` with
  `columns: ['logoid']` and `range: [0, n]` (without a range the scanner answers 10 rows) for every
  holding, largest first, then the issuer (`listFundLogoSymbols`). The scanner answers at most 10
  bond rows to an anonymous request (BND: 10 rows for 573 tickers, 2026-10-31; SPY's 503 stock
  rows come back whole), so a second POST asks the Top 10 holdings and the issuer the first left
  unresolved (`listUnresolvedTopLogoSymbols`). `withFundLogoIds` stores `info.issuerLogoId` and
  `holdings.logoIds`, a parallel array aligned to `rows` (the deployed web and native readers pin
  a row's length at 5, so no sixth tuple element); an id that is not a CDN path
  (`^[a-z0-9/_-]+$`, the stocks path's rule) or a listing not answered is `null`. The client keeps
  1 s between calls, a 10 s timeout and a 500,000-character cap, and no pause; after a lookup with
  no answer the rest of the pass asks nothing (logged once), so a refusing scanner sees one more
  request, not one per fund. These POSTs are not counted in the run's TradingView requests. A
  lookup with no answer (or none asked) writes the document without logo ids, unless the stored
  document holds logo ids (`fundHasLogoIds`, read beside the blocks): then that fund fails for the
  pass and its stored document stays, as I7 keeps a block. A document written without them (a
  first write, or an upgrade from revision 1, during a lookup outage) has none to lose, so the next
  pass writes again and charges nothing; it gets its logo ids at its next refresh with an
  answer (24 h for a viewed fund). A stop during the lookup writes nothing and charges nothing:
  the fund stays due. The app reads them through `readFundIssuerListing` (`undefined` below revision 2)
  and `readFundHoldingLogoIds` (`fund-document.ts`). No view reads them yet (G4i).
- **The chart websocket.** `TradingViewFundSeriesClient` (`tradingview-fund-series.ts`): one socket
  per pass; an anonymous chart session takes one series, so each series gets its own
  (`chart_create_session`, `resolve_symbol` with `adjustment: 'splits'`, `create_series` 1D, 10,000
  bars for AUM and 300 for flows), a fund's two together, one fund at a time, each session deleted
  once it settles. `symbol_error` or `series_error` is a missing series. The cap is 6,000,000
  characters per fund. A document needs a readable day on one series at least; an answer with
  none is no data (`empty` when nothing is stored). The canary: two answered funds, none with a
  readable day (`fund series absent`), which catches renamed series and bars moved or reshaped
  alike. A ready document is never replaced by an answer with no data, nor by one missing a series
  it stored `ok` (I7, from the worker's `fundSeriesBlocks`); a series that resolves with no day
  replaces a stored one, as a quote group's `none` does.
- **One gate for every TradingView socket.** `TradingViewSocketGate` (`tradingview-quote.ts`) holds a
  client's pause (refused 30 min doubling, timeout or close 5 min doubling, protocol 6 h), its
  rolling hour (60 sessions, 600 symbols) and its status row. The quote, fund and fund series
  clients each have one, and share one `SocketSpacing`: every socket to data.tradingview.com opens
  at least 30 s after the last, whichever client opened it.
- **Trigger.** `enqueueFinancialsFundViewedRefresh` raises priority 2 for a fund viewed within 7
  days whose fund or series document is due by `isFundDue` / `isFundSeriesDue`, each only while its
  client's gate is open. No prewarm and no earnings clause for funds.
- **Switch.** `SCANNER_FINANCIALS_FUND_ENABLED` (on unless `0`) builds both fund clients disabled;
  their status rows read `disabled` and stored documents are still served. Both sources need
  migration 046 (`probeFinancialsFundSchema`, probed with 045's cadence); without it no fund row is
  written and the fund clients are not in the pass.
- **Answer size.** The largest fund answers run to about 230 KB: BND's fund document is 109 KB,
  SPY's AUM history (8,795 sessions) 171 KB as stored. The app's cache has no per-value cap.
- **The view.** `features/financials/components/fund/`: `FundProfileOverview` (Key stats, Fund info
  and About, Classification, Returns, What's in the fund with the sunburst, the region list and the
  Top 10, Dividends, AUM, Fund Flows) and `FundHoldingsTab` (every stored row, sortable, the cut
  note). Pure libraries in `features/financials/lib/fund/`; the documents are read only through
  `fund-document.ts`, which shape-checks them. An ETN (`legal_structure` `exchange-traded-note`)
  draws no Classification, What's in the fund or Dividends, and its Holdings tab is the "No
  holdings" fact. The view follows the answer's `viewKind` both ways and tells the workspace
  (`onAnswerKindChange`), so the header follows too.
- **Fund chart and table geometry (G2f).** TradingView draws AUM and Fund Flows with lightweight
  charts; `fund-series-chart.ts` holds its numbers, shared with native:
  - `resolveFundChartWidth`: the chart (plot and axis) is its box floored to a whole and then an
    even px, as lightweight charts sizes itself (measured on TradingView: 710 of 711 at a 751
    area, 712 of 712 at 752, 910 of 911 at a ratio of 2), so an odd box leaves its last px empty.
    The svg draws at that width
    (`.fin-series-chart { width: auto }` over `.fin-chart`'s 100%).
  - `resolveFundAxisWidth`: the value axis is the widest of the first label, the last label and the
    badge text, + 21, up to an even px (SPY 72, 46). `FundSeriesChart` measures those three on
    hidden `<text>` copies (`useAxisWidth`), so a wider middle label never widens the axis.
  - `resolveFundBadgeBox`: the badge's top and height in device pixels as lightweight charts snaps
    its price label (round(y) − 8 to + 9 at a ratio of 1, round(2y) / 2 ± 8.5 at 2), and a line box
    half a px shorter at 2, where the canvas text sits higher than an HTML line box's. The badge
    is `ceil(text) + 16` wide (`resolveFundBadgeWidth`) inside `.fin-value-axis`, an absolute box
    over the axis column 240 tall that clips it at the plot's edges, as TradingView's canvas does.
    Its fill is an SVG path under the HTML text (`buildFundBadgePath`, two 2px arcs at the outer
    corners): TradingView fills `roundRect(…, [0, 2, 2, 0])` on its axis canvas, and in GPU-raster
    Chrome a path's corners take that canvas's coverage (64 and 191 at a ratio of 1) where a CSS
    `border-radius` takes the analytic 96 and 249. The text stays HTML, on the rows G2f tuned.
  - `formatFundSeriesValue` (the badge, the tooltip and the chart's name, native's too) is
    `formatCompactCount`: two decimals with trailing zeros dropped, as TradingView's lightweight
    chart prints them ("166.5 B", "802 B", "−8.2 B"). The value and time labels read
    `--fin-series-axis-ink`, TradingView's canvas ink (`#dbdbdb` in dark, where `--fin-ink` is
    `#b8b8b8`).
  - `isFundAumSessionOpen`: TradingView's AUM symbol (session 0930-1600, New York) turns the
    last-point disc on only when the chart's symbol resolves inside its session, and the fund
    quote never carries `current_session`, so the disc does not come or go while the page stays
    open. `FundSeriesChart` reads it once in a layout effect (`Date.now()`, weekdays 09:30–16:00
    New York, no holiday list) and draws `.fin-series-last` (r 3) on AUM only. Server rendering
    never draws it: the plot waits for the box's measured width anyway.
  - Native keeps `FUND_SERIES_BADGE_HALF_HEIGHT` (16px badge), `FUND_SERIES_AXIS_PADDING` as 10 a
    side and `isFundTickUnderBadge` (it leaves the covered label out) until G5d.
  - Holdings (`fund-holdings-tab.tsx`, `globals.css`): the columns are TradingView's by area, not
    by window. Each row is a flex line, as TradingView's: the Symbol cell 460 (160 under 702) and
    three figure cells at `flex: 1 1 auto; width: 100%`, at least 120 (140 under 702). Every cell
    starts at the row's width and Chromium shrinks them in proportion to that width less their
    padding, so the last cell (a 20 end inset) is wider by an amount that changes with the width
    (184.45 against 178.28 at 701, 168.2 against 161.41 at 951, 359.5 against 353.25 at 1526); no
    fixed fr weights give that at more than one width. The rows' `min-width` is the Symbol cell
    plus three minimums (820, 580), so the table scrolls sideways under its sticky Symbol cell from
    702 to 819 and under 580. `onScroll` sets `.is-scrolled` from a
    `scrollLeft` of 5 (TradingView's 4px intersection indicator), which draws the seam strip.
    The table hides its scrollbar (`scrollbar-width: none`, `::-webkit-scrollbar`), as
    TradingView's scroller, and each row is `overflow: clip`: the seam strip reaches half a row
    past its row, and without the clip the last row's made the table scroll down 19px (a
    `clip-path` hides paint, not scrollable overflow). The head (`HoldingsHead`) lays out every
    column's 18px arrow, `visibility: hidden` until sorted, before the title (after it for
    Symbol), and the title (`.fin-sort-label`) wraps beside it: "Market value" takes two lines in a
    120 cell, as TradingView's.
  - Fund info (`fund-info-section.tsx`): `IdentifiersStats` draws both of TradingView's shapes from
    the one `identifiers` row, ISIN, CUSIP and FIGI as `.fin-stat.is-narrow-only` and the
    Identifiers stat as `.is-wide-only`; a `@container fin-view (width < 702px)` rule shows one.
    `buildFundInfoRows` is unchanged, so native still prints the wide shape (G5d).

## Storage (migrations 044, 045 and 046)

All seven tables have RLS on and are granted to `service_role` only. No browser session reaches
them.

- **`financials_symbols`**:
  - One row per directory symbol that someone opened or that the worker prewarms.
  - It holds the identity: exchange, view kind, CIK, `multi_class_issuer`.
  - It also holds the refresh request, a lease queue folded into the registry:
    - `requested_at` is `null` when nothing is requested, and is the claim generation otherwise.
    - A demand never moves a pending generation; it only lowers `priority`. So a client polling a
      symbol that is being fetched cannot keep re-raising it.
    - A completion clears the request only if `requested_at` still equals the claimed generation.
  - `last_viewed_at` is `-infinity` for a prewarmed symbol nobody opened, and a view moves it at
    most once an hour.
  - `fillfactor = 70`.
- **`financials_filers`**: per CIK, the newest 10-K/10-Q accession that the stored document is
  known to reflect (see One pass below).
- **`financials_documents`**: keyed by `(entity_kind, entity_key, source)`.
  - Sources: `sec-statements`, `tradingview`, `tradingview-quote` and `yahoo-dividends`
    (`financials_documents_source`, widened by 045).
  - SEC documents are keyed by CIK, so GOOG and GOOGL share one. The other three are keyed by
    symbol (`financials_documents_source_entity` is unchanged).
  - `status = 'empty'` is a settled answer: the source has nothing for this entity, so it is not
    refetched every pass.
  - `content_hash` is the SHA-256 of the exact JSON text written. `checked_at` moves on every
    confirmation; `fetched_at` and `content_hash` move only when the content changes.
- **`financials_runs`**: one row per worker pass that claimed work, kept 30 days.
  - 045 adds `quote_sessions`, `quote_symbols` and `yahoo_requests` (`not null default 0`). These
    are the sockets opened, the tickers asked and the Yahoo chart requests sent in the pass.
  - The worker writes them after the run finishes, only when one is above 0.
  - `tradingview_requests` still counts scan POSTs only.
- **`financials_worker_heartbeat`**: one row, rewritten on every loop iteration. Its state is
  `working`, `idle`, `quiet-window` or `sec-disabled`.
- **`financials_source_status`** (045): one row per source, `tradingview-quote` and
  `yahoo-dividends`.
  - Columns: `state` (`enabled`, `disabled` or `paused`), `reason`, `paused_until` (set exactly
    when paused, a CHECK), `failures` (the escalation count), `last_success_at`,
    `last_failure_at`, `last_error` (at most 500 characters), `content_revision` (the document
    revision this worker writes) and `beat_at`.
  - Both rows are upserted in one `unnest` statement with every heartbeat write, including every
    `beat()` inside a pass.
  - The worker's clock and the database's can differ, so each instant crosses as an offset from
    `now()`.
- **`financials_source_failures`** (045): one row per `(symbol, source)` while that source keeps
  failing for the symbol.
  - Columns: `attempts` (above 0), `next_attempt_at`, `last_error` and `failed_at`. The row cascades
    with its `financials_symbols` row.
  - The retry is `now() + least(2^attempts × 15 min, 24 h)` with this failure counted: 30 min,
    1 h, 2 h, and so on up to 24 h.
  - There is no give-up. The row is deleted on a success or a settled `empty`.
  - It never touches `financials_symbols.attempts`, `next_attempt_at` or `last_error`.

Liveness is the heartbeat, not the runs table: a healthy worker with nothing due writes no runs.
Every time comparison in `financials-db.ts` and `financials-sources-db.ts` uses the database clock,
so the API process, the worker and the prune agree on leases, backoffs and view stamps.

`FINANCIALS_SCHEMA_VERSION` is stored per document, and a document in another version reads as
missing:

- the view answers 202, or ready without that document, and raises a priority-0 rebuild;
- the viewed-stale and prewarm triggers raise it too;
- the SEC rebuild downloads companyfacts even though the accession is unchanged.

The app route rejects a response whose SEC or scan document carries another version, and its cache
key carries the version. The view's readers reject a quote or Yahoo document in another version.

**Migration 045** (`045_financials_quote_sources.sql`).

- Nothing in it touches `financials_symbols`' columns or the heartbeat. A scanner older or newer
  than the file runs against it unchanged. There is no schema version bump, no SEC change and no
  new scan column.
- **Replay-safe.** Every change is guarded by the catalog. The source-check guard reads
  `pg_get_constraintdef`'s rendering, `CHECK ((source = ANY (ARRAY['sec-statements'::text, …])))`,
  and the SQL test asserts that exact text.
- **Locks.** The live worker and endpoint hold these tables, so the DDL runs with
  `lock_timeout = '2s'` and retries up to 60 times, also on `deadlock_detected`. It takes locks in
  the endpoint's order: `financials_symbols` (for the foreign key), `financials_documents`, then
  `financials_runs`. `statement_timeout` is 240 s.
- **Cost.** Validating the widened check scans about 1,000 rows of `source`. The new run columns
  are catalog-only defaults.
- **Deploy order.** On the VM, migrations run before the scanner is replaced, so the old scanner
  runs against 045 for a while. It touches no new object, the new check is a superset, and the run
  defaults fill.
- **Prune.** The daily prune deletes the quote and Yahoo documents with their symbol, as it does
  the scan document.

**Migration 046** (`046_financials_fund_sources.sql`, Phase 6).

- Widens the three source checks (`financials_documents_source`, `financials_source_status_source`,
  `financials_source_failures_source`) to `tradingview-fund` and `tradingview-fund-series`, and
  adds `financials_runs.fund_sessions`, `fund_symbols`, `fund_series_sessions` and
  `fund_series_symbols` (`not null default 0`).
- The same grammar as 045: catalog-guarded and replay-safe (the guards read the quoted rendering, so
  `'tradingview-fund'` never matches the series' name), 2 s lock attempts retried in the endpoint's
  read order, every check a superset, so a scanner older than the file runs against it unchanged.
  `infra/supabase/tests/046_financials_fund_sources.test.sql` asserts the checks and the replay.
- The worker's 046 probe (`probeFinancialsFundSchema`) reads the run column and both checks; until
  it holds, no fund status row is written and the fund clients stay out of the pass.

**Schema probe.** Without 045, TradingView and SEC behave statement for statement as before 045.

- **Worker.** It probes on the first iteration, then every 10 minutes (`SOURCE_SCHEMA_PROBE_MS`)
  while the answer is false. Once the probe holds, it stops probing.
  - The probe checks that both new tables exist, that `financials_runs.yahoo_requests` exists, and
    that `financials_documents_source` names `yahoo-dividends`.
  - While it is false, the worker logs `[scanner] financials: migration 045 is not applied; the
    quote and Yahoo sources are off` once per probe and runs no source statement.
  - A `42P01` or `42703` from any source statement turns the sources off and starts the probe
    again.
- **Endpoint.** It runs `select to_regclass('public.financials_source_status') is not null` inside
  the request transaction until it once sees the table (sticky per database pool). Until then both
  new sections read `unavailable` and raise nothing.

## Worker

`FinancialsWorker` (`financials-worker.ts`, `financials-refresh.ts`, `financials-sources.ts`) runs on
the scanner leader only. Unlike the other workers it is opt-in: `SCANNER_FINANCIALS_WORKER_ENABLED=1`.
The service default is off, so an API pod or a local run never calls SEC, TradingView or Yahoo
unasked. The VM's compose file defaults it to `1`, so a VM deploy starts ingestion
([deploy-and-infra.md](deploy-and-infra.md#runtime-configuration)). `createFinancialsWorker` builds
the SEC, quote and Yahoo clients only for an enabled worker. A switched-off quote or Yahoo client is
still built, disabled, so its status row reads `disabled`. The symbol description client is built
only while the quote is switched on.

Each loop iteration:

0. Until migration 045 has been seen: probe for it (at most every 10 minutes) and, the first time it
   holds, restore the stored pauses and budgets ([Restart memory](#tradingview-quote-websocket)).
   From then on every heartbeat write also upserts both `financials_source_status` rows. A failing
   status write never fails the heartbeat; it is logged at most every 10 minutes.
1. In the quiet window: write the heartbeat as `quiet-window` and sleep at most a minute.
2. During a TradingView pause (Failures below): write the heartbeat as `idle` and sleep at most a
   minute. Nothing is claimed until the pause ends.
3. Wait out the 5 s spacing since the last TradingView request.
4. Claim. With nothing claimable: write the heartbeat as `idle`, run the triggers and the prune, and
   sleep `SCANNER_FINANCIALS_IDLE_POLL_MS` unless the triggers raised work.
5. Otherwise write the heartbeat as `working` and refresh the batch.

With SEC disabled the heartbeat reads `sec-disabled` instead of `idle` or `working`.

**Claims.** `claimFinancialsRefresh` leases up to `SCANNER_FINANCIALS_BATCH_SIZE` rows (10, clamped
to 1–50) with `for update skip locked` and a 10-minute lease. It takes them in
`(priority, requested_at)` order and skips leased rows and rows still backing off. Priorities 0–2
come first. Priority 3 is claimed at most one batch a minute, and only when nothing more urgent is
claimable. A 500-symbol prewarm therefore takes about 50 minutes.

| Priority | Raised by | When |
| --- | --- | --- |
| 0 | A view (`GET /financials`) | A document the view needs is missing or was last confirmed more than 24 h ago, or the quote or Yahoo document is due by the shared rules ([Quote and Yahoo steps](#quote-and-yahoo-steps)) |
| 1 | Earnings trigger | The company reported since TradingView was last asked. For a stock or a depositary receipt (since 2026-12-10) that is `scanner_fundamentals.earnings_date`, which moves when TradingView publishes the release; for a listing without a fundamentals row, the release date its stored TradingView document announced, asked again every 30 minutes until TradingView publishes it (below). No quote clause: the pass refetches the scan document first, and the quote's "reported since" rule then makes the quote document due in the same pass |
| 2 | Viewed-stale trigger | Viewed in the last 7 days, and its TradingView document is missing, in another schema version or unconfirmed for 24 h. While SEC is enabled, the same for a company's SEC document, and a company whose CIK was never looked up. With 045, a company whose quote document is due (the quote clause below) |
| 3 | Prewarm trigger | One of the `SCANNER_FINANCIALS_PREWARM_COUNT` (500) largest directory stocks and depositary receipts by market cap, excluding preferred, ETF and fund typespecs, with no TradingView document in the current schema version. While SEC is enabled, also one whose CIK was never looked up (it was prewarmed while SEC was disabled). A count of 0 prewarms nothing. A prewarm claim never fetches the quote or Yahoo |

The triggers run at most every 10 minutes, and only when nothing is claimable. The earnings and
viewed-stale triggers raise only a symbol that is still in the directory with a view kind other
than `none`: a pass skips any other, so its documents would never become fresh and the trigger
would raise it again every cycle. For the same reason a pass stores an `untyped` fund as `none`, so
only a view raises it again, and the viewed-stale trigger leaves SEC documents alone while SEC is
disabled.

**A listing outside `scanner_fundamentals`** has only the release date its stored scan document
announced. Since `tradingview-fundamentals-v5` (2026-12-10) the table holds stocks and depositary
receipts, so this path is left to closed-end funds and listings the fetch does not return; until
then it served every depositary receipt (about 140 of the 505 registry symbols on 2026-10-14), and
the ASML measurement below dates from that time. The trigger
raises it on its first cycle after that date, which usually comes before TradingView publishes the
release: ASML on 2026-10-14 was checked at 05:50 UTC, 50 minutes after its 05:00 release, and
TradingView still announced 05:00 with the July release; the stock line ASMLF got its release date
about 3.5 hours after. TradingView moves the release and next dates together (every document that
showed a new release that week also showed a rolled next date), so a stored next date in the past
means TradingView has not published yet. The trigger therefore raises such a symbol again whenever
its last check is at least `EARNINGS_RELEASE_RETRY_MS` (30 minutes) old, for at most
`EARNINGS_RELEASE_RETRY_WINDOW_MS` (2 days) after the announced date. The pass that stores the
rolled document makes the quote due through "reported since". Each retry costs one scan request
shared with the batch and the claim's SEC submissions check. Before this rule (2026-10-14), such a
receipt kept the previous quarter until the daily viewed-stale refresh (viewed) or a view that
found its documents 24 hours old (unviewed): the failed check made the scan document look fresh,
so a view on report day refreshed nothing.

**The viewed-stale quote clause** (`enqueueFinancialsQuoteViewedRefresh`, priority 2).

- It runs after the other three triggers, only while 045 holds and the quote client's gate is open
  (a closed gate would leave every raised request unserved). It has its own try/catch, and it
  counts toward the triggers' total.
- It raises a symbol that meets all of these:
  - `view_kind = 'company'`, viewed in the last 7 days, still listed, and accepting a request;
  - not backing off for the quote;
  - no quote document in the current schema version that is all of: confirmed within 24 h,
    `empty` or at the writer's content revision, and (when ready) confirmed after the scan
    document's `earningsReleaseDate` or that date is still in the future.
- That is `isQuoteDue` in SQL, and a refresh-suite test holds the two equal over a matrix of
  registry and document states.
- The text avoids the fake-DB markers the worker tests key on. For example it writes
  `now() - … < s.last_viewed_at`, never `s.last_viewed_at > now()`.

There is no prewarm clause and no Yahoo clause.

- **Prewarm.** A prewarmed symbol has no quote document, so its first view raises priority 0 and
  that pass fetches it, with the scan document when that is over 24 h old. A prewarm burst would
  cost about 50 sockets from an IP that had never opened `data.tradingview.com`, and would spend
  most of the hour's budget that views need.
- **Yahoo.** The view rule covers the user who is looking, and the daily refresh rides the scan
  document's viewed-stale claim. The worker's Yahoo freshness is 23 h, under the endpoint's 24 h,
  so every viewed-stale claim of a payer in fallback finds Yahoo due. A viewed payer in fallback is
  at most about 24 h plus the trigger interval old.

**One pass** (`refreshFinancialsBatch`):

1. **Identity.** Exchange and view kind come from the directory; the CIK and share classes come
   from the ticker map. An `untyped` fund is asked nothing and stored as `none` with no CIK.
2. **TradingView.** One request covers every claim.
3. **Quote** (with 045). After the scan write, so the "reported since" rule reads the release date
   this pass just stored: one state read for the batch's claims below priority 3, then one socket
   for the due ones, then one symbol description call per document it writes
   ([Quote and Yahoo steps](#quote-and-yahoo-steps)). It runs before SEC because a session takes
   1–3 s and fills the Earnings tab within the client's poll, while SEC is the long pole.
4. **SEC.** Each distinct CIK is handled once, in claim order, through the client's gate:
   - one submissions request names the newest 10-K/10-Q;
   - companyfacts is downloaded only when that accession differs from `financials_filers`, the
     stored document has another schema version, or a ready document is below
     `SEC_STATEMENTS_CONTENT_REVISION`. An empty document stores no body, so it is never
     re-downloaded for the revision, and a filer whose companyfacts now normalize to nothing keeps
     its ready document and is retried at most at its daily refresh;
   - a rebuild of a successor filer downloads its predecessor's companyfacts as well, and a
     rebuild whose last 12 quarters lack a share count reads 10-Q XBRL instances, each accession
     once ([SEC statements](#sec-statements)). A failed instance request ends the reads, not the
     filer's part: the document is written with the reads before it, the claim completes, and the
     failure counts among the pass's source failures (`sourceFailures`). The 10-Q is not recorded
     as read, so the filer's next rebuild asks for it again;
   - the accession stored with the rebuilt document is the newest filing once the document cites
     it (a period's `accession`), or once that filing is a week old
     (`SEC_COMPANY_FACTS_LAG_LIMIT_MS`). companyfacts can lag the submissions file by hours, longer
     at peak filing times. Until it catches up the previous accession stays, so the next refresh
     downloads companyfacts again instead of taking a stale document as current. The week covers a
     filing that never reaches the statements, such as a 10-K/A that only adds Part III.
5. **Yahoo** (with 045). After SEC, so a slow Yahoo never delays Statements: payers the quote does
   not cover, at most 10 a pass.
6. **Settle.** Every claim is completed, released as a failure, or handed back. The quote and Yahoo
   steps take no part in it.

After the run row is finished, the worker writes the pass's `quote_sessions`, `quote_symbols` and
`yahoo_requests` to it (only when one is above 0). It logs one warning per pass that had per-symbol
source failures, with their count and the first error.

**Writes.**

- A document is written only when its hash, status or schema version changed. An unchanged one only
  moves `checked_at`, and its body is not sent.
- When TradingView leaves a ticker out of an answer, a stored `ready` document is kept and
  confirmed rather than replaced with `empty`.
- The same holds for a filer whose companyfacts suddenly normalize to nothing.
- The SEC document is written before its filer accession, as two plain queries. A document stored
  without its accession is downloaded and confirmed once more; an accession is never stored without
  its document. No client is leased, so the writes queue in the background pool's admission like
  every other worker query.

**Event loop.**

- The worker parses one companyfacts body at a time. A large filer's is tens of MB parsed.
- It yields with `setImmediate` between symbols, so the leadership heartbeat keeps running.
- It writes its own heartbeat before each SEC filer, so a pass slowed by SEC keeps it fresh.
- Its queries run on the background pool, through the same FIFO admission as the other workers
  ([scanner-engine.md](scanner-engine.md#database-pools-and-worker-leadership)).

**Failures.**

- A failure tied to one symbol counts an attempt: its own SEC request, its TradingView row, its
  normalizer or its database writes. The claim backs off for `2^attempts` minutes (2, 4, 8, 16),
  capped at 6 h, and records `last_error`. Only a provider's request errors are labelled `SEC:` or
  `TradingView:`.
- The fifth failure in a row drops the request. The symbol then ignores demands for 24 h.
- A cause that is not the symbol's hands the claim back without counting an attempt:
  - the worker is stopping: retry at once;
  - SEC's circuit is open: retry when it closes;
  - SEC's ticker map cannot be read (one file for every symbol): retry when the circuit closes, or
    in 5 minutes;
  - the TradingView request failed as a whole (an HTTP error, a timeout, an answer without data):
    retry after the pause, which is `Retry-After` (at most an hour) or 2 minutes
    (`TRADINGVIEW_FAILURE_PAUSE_MS`). The worker claims nothing until the pause ends, so an outage
    costs one TradingView request per pause. The batch's SEC part still runs;
  - the quiet window began: retry when it ends.
- An SEC 5xx or timeout opens the circuit for 5 minutes (SEC budget below). The request that hit it
  counts against its symbol and the ones after it wait uncounted. So in a 30-minute outage one
  request per pause is charged and every symbol is still queued at the end; in a longer one the
  symbols at the head of the queue give up one by one. A filer whose own request always fails runs
  out of attempts instead of being retried forever.
- TradingView never waits on SEC. With SEC disabled, a claim completes on TradingView alone.
- No quote or Yahoo outcome completes, fails or postpones a claim; they back off per symbol in
  `financials_source_failures` instead.

**Retention.** Once a day the prune deletes symbol rows that meet all three conditions:

- not viewed for 90 days;
- outside the prewarm set;
- not leased.

It then deletes the documents and filer rows that no remaining symbol maps to. A CIK's document
stays while any of its share classes remains. Run rows older than 30 days are deleted at the same
time.

### Quote and Yahoo steps

The steps and the pure rules are in `financials-sources.ts`. Every statement that touches 045's
objects is in `financials-sources-db.ts`. It imports the jsonb fragments and the request helpers
from `financials-db.ts`, never the other way round: a cycle would leave module-scope SQL reading
uninitialized bindings.

**Invariants.**

- **I1.** No quote or Yahoo outcome enters the claim's outcome. None writes
  `financials_symbols.attempts`, `next_attempt_at` or `last_error`.
- **I2.** Each step is wrapped whole. An error is logged and never reaches the pass.
- **I3.** What a view or the trigger asks for, the pass fetches. The endpoint and the worker build
  the same state (`buildSourceRefreshState`) from the same SQL fragments, on the database clock.
- **I4.** Without 045, TradingView and SEC behave as before.
- **I5.** Only a status row whose `beat_at` is under 2 minutes old opens the endpoint's gate, so an
  older worker's heartbeat never makes a source look live.
- **I6.** The quote step never sets the scan pause, and it skips a pass whose companies' scan
  request failed as a whole.
- **I7.** A degraded answer never replaces a ready document. For the quote, "degraded" is read on
  the four groups only; the profile and segments blocks never decide it.

**Shared rules.** One symbol's state is read in one query: the scan, quote and Yahoo documents and
both failure rows.

- **`isQuoteServing`.** The gate is open, the symbol is not backing off, and the quote document is
  ready and not stale.
- **`isQuoteDue`.** The gate is open, the symbol is a company that is not backing off, and the quote
  document is one of:
  - missing;
  - stale (24 h);
  - ready below the writer's content revision;
  - ready and confirmed before a report already published.

  The last case is the "reported since" term: the scan document's `earningsReleaseDate` is later
  than the quote's `checked_at` and not in the future. A future date would make every pass due.
- **`isYahooRelevant` and `isYahooDue`.** See [Yahoo payout fallback](#yahoo-payout-fallback).
  Relevance also decides the endpoint's splice. Due-ness never depends on content.
- **Gates.**
  - The worker builds its due set with the gate open whenever the client is enabled. It checks the
    pause and the budget afterwards, so a closed gate is published rather than silently skipped.
  - The endpoint's gate is open when the status row is live, not `disabled`, and not paused
    (`paused_until > now()`).
  - The endpoint compares stored documents with the row's `content_revision`, never its own
    constant. New API pods beside an older worker then never ask for a revision it cannot write.

**The quote step** (`refreshQuoteDocuments`).

1. It does nothing when 045 is missing, the client is disabled, the state read failed, or no claim
   below priority 3 is due.
2. When the companies' scan request failed as a whole in this pass, it returns. TradingView's own
   outcome postpones those claims (I6). A failed funds' request does not stop it.
3. When the quiet window has begun (a pass that straddles 07:55), it returns without connecting.
   The quote stays due for after the window.
4. When the client is paused or the hour is spent, it writes the heartbeat, so the status row reads
   `paused` before the next view, and returns.
5. `fetchQuotes` asks for the due tickers.
   - A session failure charges `chargedTickers` (`timeout`, `closed`), writes the heartbeat and
     returns.
   - An abort returns and records nothing.
6. Each `ok` answer is normalized, then the canary judges the session. A verdict sets the protocol
   pause, writes the heartbeat and returns. Otherwise the session warnings are logged.
7. Each answer is stored (`storeQuoteAnswer`), yielding to the event loop between symbols. A
   document about to be written first gets its About from the symbol description
   ([TradingView symbol description](#tradingview-symbol-description)). Then the served symbols'
   failure rows are deleted and the failures are charged.

| Answer | Stored before | Result |
| --- | --- | --- |
| `ok` with at least one group `ok`, and no group that is `ok` in the stored document now `absent` | any | Change-only write; served |
| `ok`, and a group stored `ok` now reads `absent` | ready | Failure `quote: <group> fields missing`; the document stays (I7) |
| `ok`, with no group `ok` | ready | Failure `quote: answer has no data`; the document stays |
| `ok`, with no group `ok` | none or empty | `empty` written; served |
| `error` `no_such_symbol` | ready | Failure; the document stays |
| `error` `no_such_symbol` | none or empty | `empty` written; served |
| `error`, any other message | any | Failure `quote: <errmsg>` |
| `silent` | any | Failure `quote: no answer within 15 s` |
| The normalizer or the write throws | any | Failure `quote: <message>` |

"Group" in this table is one of the four groups. A profile or segment breakdown that goes from `ok`
to `absent` while the groups stay `ok` is written and served, with no failure.

**The Yahoo step** (`refreshYahooDividends`).

- **States.** It reads the states again in one query, so it sees what the quote step just wrote.
- **Quote gate.** It takes the quote client's state at that moment. A session that failed in this
  pass has closed the gate, so the quote is not serving.
- **Due set.** The claims for which `isYahooDue` holds, the first 10 of them.
- **Before each request.** It stops on an abort or the quiet window. Then it writes the heartbeat,
  and stops if the client's gate has closed.
- **Store.** A document is written `ready`. No document confirms a ready row, else writes `empty`.
  A served symbol's failure row is deleted.
- **Errors.**
  - `YahooUnavailableError` (the gate closed, or a 403, 429 or 503): the step writes the heartbeat
    and stops. Nobody is charged.
  - Any other error is the symbol's failure. When that request opened the circuit, the step writes
    the heartbeat and stops.

**Busy-loop audit.** Every outcome turns the next view's raise off:

- a success or a settled `empty`: `checked_at` is fresh;
- a per-symbol failure: the failure row backs off;
- a session failure, a spent hour, a pause found at the step's start or a canary verdict: the status
  row is written `paused` at once. `timeout` and `closed` also charge their own tickers, so a poison
  ticker backs off alone and cannot reopen the shared circuit at each view;
- spacing: a wait, never a skip. A skip would complete the claim while the row reads open, and each
  view would raise priority 0 again;
- a scan pause in this pass: the claim is postponed by TradingView's outcome, not completed;
- the quiet window: the worker claims nothing in it, and a view's raise is one request served after
  it;
- a source switched off, 045 missing, or an ineligible listing (a fund, view kind `none`,
  delisted; a depositary receipt for Yahoo): no open gate, or not eligible, on both sides.

### Convergence after deploy

Production on 2026-10-11 held 503 scan documents and 216 SEC documents. 9 symbols had been viewed in
the last 7 days.

| Group | When | Load |
| --- | --- | --- |
| Symbols viewed in the last 7 days | The first viewed-stale cycle, at most 10 minutes after the worker idles | One pass for 9 symbols: 1 scan POST, 1 socket (one add of 9), SEC for those symbols |
| A symbol opened after the deploy | That view: the 200 answer reads `quote: 'pending'` with `refreshing: true` | One socket per pass; filled in about 3–35 s, spacing included |
| About 500 prewarmed, unviewed symbols | Their report day (the earnings trigger's priority-1 pass fetches the quote document) or a first view | At most about 10 passes on a peak day of the season that starts 2026-10-13 |

- The expected first-hour load is at most 2 sockets and 2 scan POSTs, plus views.
- With no prewarm clause there is no burst of sockets or companyfacts rebuilds.
- Outside report days only a view refreshes a prewarmed document. The viewed-stale triggers need a
  view in the last 7 days, and prewarm raises only symbols with no scan document.

**Content revision 2** (the profile and segments blocks). The worker publishes
`content_revision: 2` in its status row, and every ready revision-1 quote document becomes due.
`empty` documents are exempt. The trigger SQL, the endpoint, the route and the poll needed no
change:

1. **Worker due gate.** `isQuoteDue` reads `revision < contentRevision`, so every ready revision-1
   document in a claim is due. A prewarm claim still skips the quote step.
2. **Viewed-stale trigger.** Its quote clause accepts only `empty` or a revision at least the
   writer's, so ready revision-1 documents viewed in the last 7 days are raised at priority 2 while
   the quote gate is open.
3. **Endpoint.** For a ready revision-1 document, `isSourceRefreshDue` makes it due, the view
   raises the request and answers `refreshing: true`. `sections.quote` stays `ready` and the
   revision-1 text is spliced. It compares against the row's `content_revision`, never its own
   constant.
4. **App route.** It never reads `quote`, and a `refreshing` answer is never cached fresh.
5. **Hook and view.** The hook polls on `refreshing` for up to 12 ready answers (about 125 s), and
   while it polls the profile, Segment revenue and the Segments tab show their loading shapes. The
   quote step writes revision 2 before SEC, and a later poll shows the blocks.

| Group | When | Load |
| --- | --- | --- |
| Quote documents viewed in the last 7 days | The first viewed-stale cycle after the deploy, at most 10 minutes after the worker idles | About 9 documents (production, 2026-10-11): one pass, one socket and up to 9 symbol description calls |
| A revision-1 document opened after the deploy | That view: the answer carries the revision-1 text with `refreshing: true` | One socket per pass; the blocks fill within the poll |
| Unviewed revision-1 documents | Their report day (the earnings trigger's pass) or a first view | Within the quote's hourly budget, as in Phase 4 |

A revision-1 document reads "not stored yet" in the view (Key facts "Not available yet", "Segment
revenue isn't available for this company yet.") when the answer is not refreshing, or when the
poll ends first:

- the gate is closed, disabled or paused (the budget included), the symbol backs off, the claim
  gave up, or the status row still says 1;
- the quiet window (07:55–08:50), or a burst of more than about 4 new symbols
  ([Known limits](#known-limits-of-the-quote-and-yahoo-sources));
- a stale copy (`x-financials-stale`), which never polls.

**Quote content revision 3 and fund content revision 2** (G3a). The same mechanism, with no SQL,
endpoint, route or poll change: every ready quote document below 3 and every ready fund document
below 2 becomes due, and a view answers with the stored text and `refreshing: true` while the pass
refetches it. The refetch wave is every company and every fund viewed in the last 7 days, raised
at the first viewed-stale cycle after the deploy, and paced by each client's hour: 60 sessions and
600 symbols, 9 symbols an add, sockets 30 s apart across the three socket clients. Each fund write
adds one or two logo lookup POSTs, 1 s apart, none after a failed one in the same pass. Unviewed documents follow on their report day or a
first view. The scan document's five new columns need no bump (TradingView history above). The
scanner's `SCANNER_ALGO_VERSION` and `scanner_metrics` are not involved, so none of the scanner
version-bump brownout applies. No view reads the new fields yet, so nothing on screen waits for
the wave.

## Quiet window

`quiet-window.ts`: from 07:55 to 08:50 Asia/Jerusalem, computed with `Intl` in that zone so it moves
with daylight saving time.

- **Why.** VM 102 reboots at 08:00 local, and its data disk stays saturated until about 08:40
  ([deploy-and-infra.md](deploy-and-infra.md#vm-102-daily-reboot)). A pass started just before
  would be killed mid-write, or compete with the recovery.
- **Worker.** It makes no upstream calls in the window and beats at least once a minute.
- **SEC loop.** It checks the window before each filer and hands the remaining claims back until
  the window ends.
- **Quote step.** It checks the window once, when it starts, and opens no socket inside it; the
  quote stays due. The spacing wait that follows that check can still open a socket just after
  07:55.
- **Yahoo step.** It checks the window before each request.
- **Endpoint.** Its 202 asks pollers to come back when the window ends, capped at 10 minutes. While
  the heartbeat reads `quiet-window`, a quote or Yahoo section with no stored document reads
  `unavailable`, and a due document still raises the one request that waits for the window's end.

## SEC budget

`sec-edgar.ts`, one `SecEdgarClient` per process.

- **User-Agent.** `SEC_EDGAR_USER_AGENT` must name a contact: it must contain `@` or `http`, for
  example `ProCharting ops@example.com`.
  - Without one, the client never sends a request and logs one warning.
  - The heartbeat then reads `sec-disabled`, the endpoint stops waiting for SEC statements, and
    TradingView keeps refreshing.
  - The app's own default for this variable, `ProCharting/1.0`, does not qualify here.
- **Gate.** Every SEC request in the process starts at least `SCANNER_FINANCIALS_SEC_SPACING_MS`
  (400 ms) after the previous one. That is 2.5 requests a second, a quarter of SEC's fair-access
  limit.
- **Circuit.**
  - A 403 pauses every SEC request for 15 minutes.
  - A 429 or 503 pauses them for `Retry-After`, or 2 minutes without it.
  - Any other 5xx, or a timeout, pauses them for 5 minutes (`SEC_SERVER_ERROR_PAUSE_MS`). Unlike
    the cases above, the request that hit it still fails as a request (`SecRequestError`), so it
    counts against its symbol; the requests after it are refused.
  - It logs once per opening. Claims refused by an open circuit wait for it to close.
- **Timeout.** `SCANNER_FINANCIALS_SEC_TIMEOUT_MS` (20 s) per request, through the body read.
- **Requests per filer.**
  - The ticker map (`company_tickers_exchange.json`) is fetched at most once a day and kept in
    memory. A failed refresh keeps serving the old map and retries an hour later.
  - Each refresh sends one submissions request, plus companyfacts only when a new periodic filing
    appeared. A daily re-check of an unchanged filer is one request.
  - A rebuild of a successor filer (XOM) downloads its predecessor's companyfacts too.
  - A rebuild whose quarters lack a share count reads 10-Q XBRL instances, each once
    ([Equity statement counts](#sec-statements)): one per new 10-Q for such a filer, and at the
    revision 5 rebuild at most 4, or one per first-to-third quarter (up to 9: Visa) for a filer
    whose cover counts each class. NVDA's is 1.4 MB.
- **Content revision 6 rebuild** (the banking template). Every ready SEC document is below 6 after
  the deploy, so each downloads companyfacts once more at its next refresh: the one submissions
  request it sends anyway, one companyfacts body (0.1 to 9 MB; JPM's is 8.0 MB), and XOM's
  predecessor body as well. No 10-Q instance is read for it: the stored `instanceShareCounts` carry
  over, and a rebuild reads only a new 10-Q. Production last counted 216 SEC documents
  (2026-10-11, three weeks before this change; not read again), so the wave is about 217
  companyfacts downloads on top of the daily submissions checks, spread over the filers' next
  refreshes (a viewed filer's daily re-check, an unviewed one's report day or first view) at the
  gate's 400 ms spacing: at most about 90 s of SEC gate time if every filer came due in one pass,
  a quarter of SEC's fair-access rate. A normalize takes about 40 ms (JPM, BAC, SCHW, measured on
  a laptop). Empty documents store no body and are not rebuilt.

## API contracts

### Scanner endpoint

`GET /financials?symbol=BRK.B`: `answerFinancialsRequest` (`financials-endpoint.ts`), outside
`/scan` admission.

- **Symbol.** It must already be a directory key; anything else (`BRK-B`, `brk.b`) is 400. A symbol
  missing from `symbol_directory` is 200 `unavailable` `not-listed`. A view kind of `none` is
  `unsupported-instrument`. An `untyped` fund is 202 `pending` with both sections `pending` and
  `retryAfterMs` 600,000 (10 minutes), read from the directory row alone: no registry row, no
  request and no heartbeat check, because only the directory's next pass can type it.
- **Connection.** It uses one API-pool connection for the whole request, in a transaction with a
  5 s `statement_timeout`. It reads these in turn:
  - the directory row and the registry row;
  - the documents in one statement: SEC by CIK; the scan, quote and Yahoo documents by symbol;
  - the heartbeat;
  - with 045, both status rows with this symbol's failure rows (`selectFinancialsSourceReading`).
    That read always returns the database clock, even with no status row.

  When the client leaves, the reads stop.
- **Documents read.** `selectFinancialsDocuments` has one explicit branch per source, so a row of a
  source it does not know is never filed under another. It also returns the derived columns the
  shared rules read, `null` or `false` for a source they do not apply to:
  - for the quote document: `contentRevision`, `quoteDividendsGroup` and `quoteNewestExDate`;
  - for the scan document: `scanPaysDividends`, `scanHasQuarterlyEstimates`, `scanRecentExDateMs`
    and `scanLatestReleaseAtMs`.

  It names no 045 object, so it runs before 045. On production (2026-10-11) the widened read took
  3.96 ms for AAPL, on primary-key bitmap scans.
- **Recording the view.** It writes only when something changes: no row yet, a view stamp more than
  an hour old, or a priority-0 request to raise. A priority-0 request is raised when the scan or
  SEC document is missing or stale, or when the quote or Yahoo document is due by the worker's own
  rules (`isQuoteDue`, `isYahooDue`) under the endpoint's gates.
- **Splicing.** Documents are read as text and spliced into the response, so a document of about
  200 KB is never parsed on the event loop. The SEC document's period ends come out of Postgres
  (`period_ends`); only a company without SEC periods has its TradingView document (about 20 KB)
  parsed, for `listTradingViewPeriodEnds`.
- **Prices.** After the view write, a company answer that will be 200 `ready` reads the lake closes
  in a savepoint ([Ratio data](#ratio-data)). `sections.prices` and `prices` join the body.
- **Answers:**
  - **A fund** (`buildFundAnswer`) is 200 `ready` once its fund scan document is stored, never
    `no-data`; otherwise 503 without a live worker, else 202 with `sections =
    {statements: 'unavailable', tradingview}`. Its ready body (`buildFundReadyBody`) has every
    company document `null` and its sections `unavailable`, then `fundScan`, `fund` and
    `fundSeries`, each spliced as text and `null` unless its section is `ready`. `sections.fund`
    and `sections.fundSeries` follow the quote section's rows (`readFundSection`,
    `readFundSeriesSection`): `pending` only with `refreshing`. A stale or missing fund scan
    document raises the request.
  - **200 `ready`** when either the statements or the TradingView section is `ready`. It carries:
    - `viewKind`, `cik`, `multiClassIssuer`, `statementSource`, `sections` and `refreshing`;
    - the SEC and scan documents;
    - `prices`, `null` unless `sections.prices` is `ready`;
    - `quote` and `yahooDividends`, each spliced as text after `prices`, and each `null` unless
      its section is `ready`.
  - **200 `unavailable` `no-data`** when both sources answered with nothing.
  - **503 with `retry-after: 30`** only when nothing is stored and the heartbeat is missing or more
    than 2 minutes old. A live idle worker and the quiet window both keep the heartbeat fresh.
  - **202 `pending`** otherwise. `retry-after` is 2 s; until the window ends when the heartbeat says
    `quiet-window`; and until the next attempt while the symbol backs off. It is capped at 10
    minutes. A 202 body keeps `sections = {statements, tradingview}` and has no Phase 3 or Phase 4
    key.
  - The quote and Yahoo sections never decide ready, `no-data`, 503 or 202. They are added only on
    the 200 ready path, beside `prices`.
- **`statementSource`** is the document with fiscal years, SEC first:
  - `sec` when the ready SEC document has fiscal years;
  - else `tradingview` when the ready TradingView document has annual history;
  - else `sec` when a ready SEC document exists (a filer with quarters only and no TradingView
    history);
  - else `null`.

  The SEC document is spliced in whenever it is ready, whichever source the Statements tab reads.
- **Section states:**
  - `ready`;
  - `unavailable`: settled empty, or SEC is not expected (a fund, no CIK, SEC disabled);
  - `failed`: attempts are failing and nothing is stored;
  - `pending`.
- **`sections.quote`** (`readQuoteSection`). The first matching row wins:
  1. The view kind is not `company`: `unavailable`.
  2. A stored ready quote document: `ready`, whatever the gate.
  3. A stored `empty` one: `unavailable`.
  4. 045 missing, or no live status row, or the source `disabled` or paused: `unavailable`.
  5. This symbol's quote failure row is backing off: `failed`.
  6. The heartbeat reads `quiet-window`: `unavailable`.
  7. The claim is blocked (`attempts > 0` and still backing off, or it gave up): `failed`.
  8. Otherwise `pending` while `refreshing`, else `unavailable`.
- **`sections.yahooDividends`** (`readYahooDividendsSection`). The first matching row wins:
  1. Not a company, a depositary receipt, or 045 missing: `unavailable`.
  2. Yahoo is not relevant (no scan document, a non-payer, or a quote that covers the payouts; a
     quote row that is not live closes the quote gate, so the quote is not serving): `unavailable`,
     not spliced.
  3. A stored ready Yahoo document: `ready`, spliced.
  4. A stored `empty` one: `unavailable`.
  5. No live status row, or `disabled`, or paused: `unavailable`.
  6. This symbol's Yahoo failure row is backing off: `failed`.
  7. The quiet window: `unavailable`.
  8. The claim is blocked: `failed`.
  9. `pending` while `refreshing` and Yahoo is due, else `unavailable`.
- **`pending ⇒ refreshing`.** A new section is `pending` only while `refreshing` is true. An app
  that caches only settled answers (`!refreshing`) never stores a pending one as fresh. A property
  test holds it over 100,000 seeded combinations of stored documents, status rows, failure rows,
  request state, the quiet window, view kind and depositary receipts.
- **Caching.** Responses are `Cache-Control: private, no-store`.

### App route

`GET /api/financials?symbol=<chart key>`: `app/api/financials/route.ts` builds its handler from
`lib/financials-service.ts` (`FINANCIALS_ENDPOINT` in `features/chart/lib/symbol-venue.ts`).
Its web readers are the Financials view and the chart's earnings markers
([chart-controls.md](chart-controls.md#earnings-markers)), which ask once per charted stock and
read only the scan and quote documents' earnings parts. The markers add `&reader=chart-earnings`
(`CHART_EARNINGS_READER`): the route ignores it, and it keeps their requests apart from the view's
in logs and in the e2e mocks (`installFinancialsMocks` routes them to its `chartEarnings` handler
and `chartEarningsRequests` log; otherwise `signInAsTestUser` answers them "no data").

- **Auth.** `Authorization: Bearer <access token>`, checked by `lib/account-bearer-auth.ts`
  ([accounts-and-auth.md](accounts-and-auth.md#bearer-token-routes)). Without one, or with a
  rejected one, the answer is 401. Auth that is not configured or does not answer gives 503.
- **Limits.** These go through `distributedAdmission` and fail closed (503) when it cannot answer:
  - 120 requests a minute per account, cached answers included.
  - 30 symbols the worker has not fetched yet per 10 minutes. A slot is a concurrency lease taken
    before the scanner is asked; it is kept only when the scanner answers 202. A per-account,
    per-symbol marker keeps a polling client from taking a second slot. A symbol with a stored
    copy skips the reservation.
  - Over either limit: 429 with `Retry-After`.
- **Symbol.**
  - Only `STOCK:`-prefixed chart keys reach the scanner, because only the stocks venue has
    filings. A bare key such as `AAPL` belongs to another venue (`getSymbolVenue` reads it as
    Binance spot), so it is 200 `unavailable` `unsupported-instrument`, like any other venue.
  - A stock key that cannot be a directory key (a Yahoo-only listing such as `RELIANCE.NS`) is
    `not-listed`.
  - A missing or over-64-character `symbol` is 400.
- **Scanner.** `SCANNER_URL`, a 4 s timeout, and a strict check of the response shape. The echoed
  symbol must match, and the SEC and scan documents must carry the current schema version.
- **Cache.**
  - A 64-entry in-process map sits in front of Redis
    (`financials:v<FINANCIALS_SCHEMA_VERSION>:r<RESPONSE_CONTRACT_REVISION>:<symbol>`), so after a
    schema bump or a contract change no old-shape body is served, fresh or stale. Revision 2 (Phase
    6) is the fund answer carrying its scan document: a fund body cached before it read as settled
    with nothing to show.
  - A settled answer is fresh for 10 minutes. Settled means `unavailable`, or `ready` with nothing
    pending (statements, TradingView, prices, quote, Yahoo dividends, fund or fund series), nothing
    refreshing, and a fund's scan document present. A
    `prices: 'pending'` answer (the read ran out of time) is therefore never fresh; `failed` is
    settled, so a persistent fault causes no retry storm.
  - The shape check (`isOptionalSectionState`) accepts `sections.prices`, `sections.quote`,
    `sections.yahooDividends`, `sections.fund` and `sections.fundSeries` absent (an older scanner, a
    202) or one of the four states. Any other state is a 502. A fund whose `sections.tradingview` is
    `ready` must carry a `fundScan` of kind `fund-scan` (`hasFundScan`); `fund` and `fundSeries`
    pass through unchecked and the view shape-checks them (`fund-document.ts`). The `prices`, `quote` and `yahooDividends` bodies pass through unchecked, so a
    malformed optional document cannot 502 an answer whose SEC and TradingView parts are good. The
    view reads them defensively (`features/financials/lib/quote-document.ts` for the two Phase 4
    documents).
  - Every 200 is kept for 7 days. When the scanner fails or times out, the cached copy is served
    with `x-financials-stale: 1`.
  - A 202 is never cached.
- **ETag.** The ETag is the body's SHA-256, and `If-None-Match` gets a 304.
- **Responses:**
  - 200 ready or unavailable;
  - 202 pending with `Retry-After`;
  - 304, 400, 401 and 429;
  - 502 when the scanner failed and nothing is cached;
  - 503 when the scanner reports no live worker, `SCANNER_URL` is unset, or auth or admission is
    down.

  Every one is `Cache-Control: private, no-store`, so Cloudflare never keeps account-gated data.

### MCP: `get_financials` (Phase 7, waves 1 and 2)

`app/procharts/lib/mcp/financials.ts`, listed and dispatched by `lib/mcp/tools.ts`
([mcp-server.md](mcp-server.md)). It imports `features/financials/lib`, the exception
[repository.md](repository.md#nextjs-app-module-boundaries) records.

- **Transport.** stdio only. `GET {PROCHARTING_API_URL}/api/financials?symbol=STOCK:<directory key>`
  with `Authorization: Bearer <PROCHARTING_ACCESS_TOKEN>`, so the route's auth, per-account
  limits, cache and ETag apply unchanged. The token goes only to HTTPS or loopback HTTP
  (`canSendAppAccessToken`, `lib/mcp/backtester.ts`). The tool is listed only when both variables
  are set and the URL passes that rule. Hosted `/api/mcp` passes `accountTools: false`: it neither
  lists nor runs the tool, since a caller there would read as the server's token.
- **Input.**
  - `symbol`: `AAPL`, `BRK.B`, `BRK-B` or `STOCK:AAPL`, folded by `toFinancialsSymbol`.
  - `section`: `overview`, `statements`, `statistics` or `dividends` answer with data; `earnings`,
    `segments` and `holdings` are TradingView data. Defaults to `statements` (the plan's default
    was `overview`; wave 2 kept `statements` so existing calls answer the same).
  - `statement`: `income`, `balance-sheet` or `cash-flow`.
  - `period`: `annual` or `quarterly`. A filer without the asked mode answers the other, as the
    Statements tab does (`listPeriodModes`). An Overview card without the asked mode answers its
    other one, as its toggle shows it (`resolveCardPeriod`); Dividend history and the Dividends
    table are fiscal years only.
  - `periods`: 1-20 newest columns, 5 annual and 8 quarterly by default. TTM or Current is always
    kept. The Overview cards keep their five newest periods, as on screen; the Dividends table
    takes the newest `periods` fiscal years (5 by default).
- **Values.** Built by `buildStatementTableModel` and `buildStatisticsTabModel` from the whole
  answer, then sliced to the newest columns, so every value equals the screen, the split window's
  blanks included, and the oldest kept column keeps its YoY. Statistics are built with
  `isPolling: false`. The statistics answer's `notes` are the screen's note rows, the split line
  without its factor (see the source rule).
  - `overview` calls the six `overview-sec.ts` builders the Overview tab calls (Valuation ratios,
    Performance, Revenue to profit conversion, Dividend history, Debt level and coverage,
    Financial position analysis), on the context `buildOverviewModel` builds with
    `isPolling: false`. Each card is `ready` with its figures (`kind` `chart`: columns and
    series; `waterfall`: the latest period's steps; `position`: Short term and Long term
    categories), or `unavailable` with the screen's `reason` and line (`per-class`,
    `not-reported`, `source-unavailable`, and `split-window` on Valuation ratios and Dividend
    history, whose line names no factor: see the source rule), or Dividend history's
    `no-dividends` (below). Colours, marks and axes are dropped;
    each series keeps its `valueKind`. The TradingView cards (Key facts, Ownership, Capital
    structure, Valuation summary, Segment revenue, Earnings, Dividend summary) are left out, not
    nulled.
  - `dividends` reads `resolveDividendHistory`, the Dividends tab's computation, over every fiscal
    year, then keeps the newest `periods`: Dividends per share (FY), Dividend yield (FY) % and
    Payout ratio (FY) % (`DIVIDEND_METRIC_ROWS`). KO's payout ratios, 74.62, 80.23, 74.52, 78.83
    and 67.13 for 2021-2025, equal TradingView's (measured 2026-11-07). A payer without a table
    answers `unavailable`, `no-data`, with the screen's line (JPM: "Dividends per share aren't
    tagged …"). In a split window the screen prints the split line in place of the table, and the
    answer is `unavailable`, `split-window`, with that line without its factor.
  - Neither calls `buildOverviewModel` or `buildDividendsTabModel`: both gate Dividend history on
    TradingView's payer decision (`isDividendNonPayer`: no recent or upcoming dividend and no
    dividend per share in its ~20 years), and the tab is unavailable without TradingView's
    document. Since 2026-11-07 the answer makes its own payer decision from SEC
    (`describeSecNonPayer`): a non-payer has no dividend paid in the cash flow and no dividend per
    share declared, each missing or 0, in every fiscal year and quarter. JPM and GOOGL tag no
    dividends per share but pay, so the cash-flow row decides.
    - A non-payer's dividends section answers `unavailable`, `no-dividends`, and its overview
      lists Dividend history as `unavailable`, `no-dividends`, both with "AAOI's SEC statements
      show no dividends paid or declared in fiscal years 2014 to 2025." The decision comes before
      the card's `per-class` and `not-reported` lines, as the screen's does (BRK.B).
    - It equals TradingView's decision on every fixture with both documents: AAOI (three
      fixtures), BRK.B and MNST are non-payers; AAPL, GOOGL, JPM, KO and NVDA pay
      (`mcp-financials.test.mts`).
    - The screen hides Dividend history for a non-payer and prints "AAOI paid no dividends in
      fiscal years 2013 to 2025 and has not announced one." on its "No dividends" card and its
      Dividends tab. The answer's years are SEC's (AAOI 2014 to 2025, BRK.B 2024 to 2025, MNST
      2019 to 2025, against TradingView's 2013, 2006 and 2006 starts), and it says nothing about
      an announced dividend, which SEC statements cannot show.
    - Known limit: a payer that tags its dividends only under a concept the SEC map does not read
      would answer as a non-payer. No fixture does.
  - Overview, statistics and dividends wait for SEC statements and prices; TradingView pending
    does not hold them. Without SEC statements they also wait while no source is chosen and
    TradingView is still being fetched, as Statements does, since the source decides their
    reason (below).
- **Labels.** A column's `label` is the screen's, TradingView's numbering (`formatSecPeriodLabel`),
  and its `id` stays SEC's, so for a fiscal year ending 8 January to 7 June the label is one year
  behind the id: NVDA's `FY2026` reads `2025` and its `2027-Q2` reads `Q2 '26`. Join on `id`.
  The dividends columns take the Dividends tab's labels (`resolveDividendHistory`'s `columns`),
  and the statistics `currentPeriod` the label its SEC-lag note would print; both are pinned on
  NVDA in `mcp-financials.test.mts` (2026-11-12, after the W6 rebase onto #708).
- **Source rule (decision 3: forbid).** `get_financials` relays nothing from TradingView: no value
  of TradingView's and no figure computed from one is sent. Since 2026-11-08 (todo.md, Decisions)
  it reads TradingView's documents for two things only: to withhold SEC figures exactly as the
  screen does (the split-window and SEC-lag guards, below), and to choose which rows are left out
  (`omittedRows`). A dash is never a wrong number. Decision 3 is recorded in todo.md ("MCP
  decision 3: forbid", Financials: exactly as TradingView): its Terms of Use section 3 licenses
  content for display only and bars machine-driven processing that is not a direct,
  human-readable display. Read again on 2026-11-07, section 3 also says the
  display-only license applies in full to TradingView's own MCP Server (section 27: personal,
  non-commercial use on paid plans, no redistribution). This rule covers `get_financials` only:
  `scan_market`, `screen_us_stocks` and `scan_us_stocks_proscript` return TradingView scan data
  ([mcp-server.md](mcp-server.md)), and whether the rule extends to them is the owner's open
  question.
  - Statements answer only when `statementSource` is `sec`. A `tradingview` source answers
    `unavailable`, `source-not-offered`, `source: 'tradingview'`, with no data (TSM, NRDBY, a
    successor filer missing from the predecessor map).
  - Statistics, the Overview cards and the Dividends table answer only when their inputs are SEC's
    (the built table's source, or `computeAnswerStatistics`' inputs); TradingView's headline
    history answers `source-not-offered` (TSM). With no source (`statementSource` null once
    TradingView has answered) they answer `no-data`: neither source has statements, the screen
    shows none, and there is no TradingView figure to withhold. A filer with SEC quarters only
    (such a successor) gets them and no statements.
  - Rows from another source than the table's (`badgeSource`, `badge`; the screen draws them
    plain) are dropped and listed in `omittedRows` (`{ id, reason: 'tradingview-source' }`,
    display order, never a value): a multi-class issuer's per-share statement rows (BRK.B: basic
    and diluted EPS), and in Statistics the TradingView Current rows (free float, employees,
    shareholders), the six forward rows and a multi-class issuer's weighted-share rows. A
    single-class filer's statements have `omittedRows: []`.
  - Rows with no value in any period are dropped, as the screen drops them (`resolveRows`);
    `mcp-financials.test.mts` pins that a statements answer of AAPL, JPM and KO has none, so a
    change to the screen's rule must decide the answer's.
  - Overview, statistics and dividends are built from the whole answer, as the screen builds
    them, so the screen's two guards (`statistics-guards.ts`), which read TradingView's scan
    document, withhold the same SEC figures here:
    - Split window (TradingView's share count over SEC's cover count, confirmed by the same
      quarter's EPS). Every figure that uses a share count is null in every column (MNST: 19
      Statistics rows), Valuation ratios and Dividend history answer `unavailable`,
      `split-window`, and so does a payer's dividends section. The line names no split factor,
      since the factor is TradingView's share count over SEC's: "SEC filings through Q2 '26
      predate a stock split.", then what is withheld: "Share-based figures are withheld until the
      next filing." (the statistics `notes`), or the screen's own "Ratios return with the next
      filing." and "Dividend history returns with the next filing.". The screen says "a 2-for-1
      split" and "Share-based figures show — until the next filing.". MNST pays no dividend, so
      its Dividend history and dividends section answer `no-dividends` first, as the screen's
      "No dividends" card and tab do.
    - SEC lag (TradingView's latest quarter end more than 45 days past SEC's): the statistics
      `notes` carry the screen's line, which holds no TradingView value: "Current uses Q1 '26, the
      latest quarter in SEC filings." (KO). Notes come in the screen's order, the split line
      first. Every statistics answer also names the SEC period Current is computed from,
      `currentPeriod` (`id`, `label`, `periodEnd`): the latest quarter, else the latest fiscal
      year, as `readLatestSecPeriod` reads it.
    - Without TradingView's scan document (unavailable, failed, or still pending) the guards do not
      run, here as on screen after its poll cap, and the figures are sent unguarded.
    - The quote decides only whether the screen shows the forward rows, which are left out and
      listed in `omittedRows`.
    - `mcp-financials.test.mts` checks that TradingView only withholds: the overview, statistics
      and dividends answers of AAOI, AAPL, KO, JPM, BRK.B, MNST, GOOGL and NVDA, in both periods,
      send every value the answer without the scan document sends, or null, with only the guards'
      `notes` and `split-window` cards added. Without a guard (all but KO and MNST) the two are
      equal, so the per-class basis (BRK.B, GOOGL), the forward rows' terms and the year shift
      reach no row or card that is sent. With the quote removed instead, the answers are equal
      apart from `omittedRows`. MNST's answers equal the screen's cells, its notes and Valuation ratios
      line are pinned without the factor, KO's note is pinned, and AAPL made to split 2-for-1
      (TradingView's count doubled) answers `split-window` on both cards and on its dividends
      section.
    - Statements read the scan document only for a multi-class issuer's per-share rows, which
      are left out (BRK.B). Without the document those rows are SEC's company-wide figures,
      served as the screen shows them then.
  - The TradingView fields the screen shows are never sent. `mcp-financials.test.mts` fills each
    with a value found nowhere else, on AAOI, AAPL, KO, JPM, BRK.B and MNST:
    - the G3a fields: the quote's `annualExactReleasedAt`, `layout` (`report_type`),
      `capitalStructure` and `history`, and the scan's five new scalars;
    - free float, employees and shareholders (`float_shares_outstanding`, `number_of_employees`,
      `number_of_shareholders`);
    - Key facts: market cap (`market_cap_basic`), the latest dividend and indicated yield
      (`dividend_amount_recent`, `dividends_yield`), basic and diluted EPS (TTM), and the
      profile's founding year, CEO, website and About;
    - the forward ratios, annual and quarterly, and the NTM estimates;
    - a fund's issuer listing and logo ids.
    - The test first checks that the screen shows the planted values: the Statistics rows, P/E
      forward's Current re-priced on the NTM EPS, the profile, and every Key fact changed from
      the unplanted screen's. A value that broke a document would leave the screen and the
      check alike. It then checks that no statements, statistics or overview answer, in either
      period, no dividends answer and no fund answer, in any section, carries one or a split
      factor (`-for-`), that each answer equals the unplanted fixture's (so no figure computed
      from them is sent either), and that the six forward ids are still in `omittedRows`.
  - The statement template comes from the SEC rows alone: the banking rows whenever the document
    has them (`template: 'banking'`, which falls back to the industrial rows), never TradingView's
    `report_type`. JPM's answer is its banking rows (`bank-` ids) whatever the quote says, its
    `report_type` `banking`, `industrial`, `other` or null, or the quote pending, so the answer
    never changes when the quote arrives (pinned in `mcp-financials.test.mts`, `report_type`
    `other` included). A filer with banking rows whose `report_type` is not `banking` answers
    banking rows here and shows the industrial ones on screen: AXP, whose companyfacts (read
    2026-11-07) give it `bankStatements` while TradingView draws it with its `other` template. SCHW
    tags no non-interest income total and gets none.
  - `earnings`, `segments` and `holdings` answer `source-not-offered`, `source: 'tradingview'`,
    on every symbol. Since 2026-11-07 they ask the route for the symbol's kind first
    (`answerTradingViewSection`):
    - A company answers `viewKind: 'company'` with its served sections. The message names what
      the section shows and that TradingView licenses its data for display only.
    - A fund answers `source-not-offered`, `source: 'tradingview'`, `viewKind: 'fund'`, in every
      section, holdings included: its Profile is TradingView data (SPY, VXX).
    - A route `unavailable` (`not-listed`, `unsupported-instrument`, `no-data`) answers the
      route's reason and message, as the served sections do.
    - Without an answer (202, 401, 429, 5xx, a timeout) the kind is `null` and
      `availableSections` lists all four. Nothing to wait for and no error: the section has no
      data whatever the kind. A missing configuration or a URL the token may not go to throws
      before any request, as for every section.
    - No message says "not offered yet".
- **Outcomes.**

  | Route answer | Tool result |
  | --- | --- |
  | 200 ready | `ready`: `symbol`, `ticker`, `viewKind`, `section`, `source: 'sec'`, `currency`, `asOf` (the newest filing date shown), `stale`, `refreshing`, `sections`, `availableSections` (`overview`, `statistics` and `dividends` whenever SEC statements are stored, `statements` when they are the table's source), `data` |
  | 200 ready, a fund | `unavailable`, `source-not-offered`, `source: 'tradingview'`, `viewKind: 'fund'` |
  | 200 ready, dividends of a non-payer | `unavailable`, `no-dividends`, with SEC's fiscal years |
  | 200 ready, dividends of a payer in a split window | `unavailable`, `split-window`, with the split line without its factor |
  | 200 ready, an input still pending | `pending`, `retryAfterSeconds: 5`. Statements wait for SEC statements, and for TradingView only while no source is chosen. Overview, statistics and dividends wait for SEC statements and prices, and without SEC statements for TradingView while no source is chosen |
  | 200 unavailable | `unavailable` with the route's reason |
  | 202 | `pending`: `retryAfterSeconds` is the larger of `Retry-After` and `retryAfterMs`, rounded up, with `nextStep` |
  | 304 | The kept body. The process keeps the last 200 of 8 symbols and sends its ETag as `If-None-Match` |
  | `x-financials-stale: 1` | `stale: true` and never pending. A stale copy without statements is an error, "Retry in 30 seconds" |
  | 400 | Error with the route's message |
  | 401 | Error: refresh the session, update `PROCHARTING_ACCESS_TOKEN`, reconnect |
  | 429 | Error: the route's message and "Retry in N seconds" (`Retry-After`) |
  | 502, 503, timeout | Error: "Retry in N seconds" (`Retry-After`, else 30) |

  `pending` and `unavailable` are normal results, not `isError`, and every result carries `source`.
- **Output.** One compact JSON text block (`isCompactResultTool`, `lib/mcp/server.ts`): about 6 KB
  for AAPL's income statement, 3 KB for BRK.B's statistics, 4.8 KB for AAPL's overview and 1.1 KB
  for KO's dividends.
- **Not served.** The Overview's TradingView cards, the Dividends top stats and payout history,
  the Earnings and Segments tabs and the fund Profile: all TradingView data, under decision 3.

### Native app (Phase 7, wave 4)

`app/mobile/features/financials` ([mobile.md](mobile.md#financials-data-layer-featuresfinancials-phase-7-wave-4));
its screens (waves 5 and 6) are in mobile.md's "Financials screens". It calls the app route as the
view does, with these differences:

- **Key and kind.** `STOCK:<SYM>`, never a bare symbol. The kind comes from `/api/asset-details`
  (`venue=stocks`, the directory spelling as `symbol` and `base`) through `getStockMetricsEntry`
  (`features/financials/lib/stock-metrics-entry.ts`, split out of `metrics-entry.ts` so it carries
  no chart import); the answer's `viewKind` wins.
- **Revalidation.** The client keeps the last 200's body and sends its ETag as `If-None-Match`; a
  304 is classified as that body with the 304's own `x-financials-stale`. The website hook never
  sends `If-None-Match`.
- **401.** One `refreshSession()` (the app's client has `autoRefreshToken: false`), then
  `signed-out`. A refresh the account server could not answer fails with Retry instead.
- **Background.** The chain pauses while the app is not active: the request in flight is aborted
  without failing, the attempt count and the next poll's due time carry over.
- **Shared code.** `app/mobile` imports `financials-poll.ts`, `statement-view-model.ts`,
  `overview-view-model.ts`, the fund Profile modules (`fund/`, all but `fund-series-chart.ts`),
  their dependencies, `types.ts`, `lib/financial-number-format.ts` and
  `packages/scanner-core/src/financials` by relative path. Those files must:
  - import by relative `.ts` path (no `@/`; Metro and plain Node resolve them);
  - carry no React type (`FinancialsHeaderProps` lives in `financials-header.tsx`;
    `DonutArcInput` and `ChartLegendItem` live in `types.ts`, `chart-types.ts` re-exports them);
  - pass `noUncheckedIndexedAccess`, which the mobile typecheck enforces;
  - use no engine API Hermes lacks. `Intl.DisplayNames` is missing there, so
    `readFundGeographyLabel` falls back to `fund/fund-country-names.ts`, generated from Node's
    CLDR names.
- **Decimal ties.** Hermes rounds a decimal tie half-even in `Intl.NumberFormat`/`toLocaleString`
  (`1.125` → `1.12`) and ignores `roundingMode`; V8 rounds it up (`1.13`).
  `financial-number-format.ts` rounds half up on the shortest decimal that prints the figure
  (`roundHalfUp`: 2.675 → 2.68, though the double sits below the tie) and leaves Intl only the
  thousands separators, so both engines print the same digits. A shared file that prints a
  fraction goes through this formatter; `scale.ts`'s percent ticks use its exported
  `formatFixed` (wave 6), pinned against the old Intl output in `financials-chart-geometry`.
- **Chart geometry (wave 6).** The chart libraries (`scale.ts`, `chart-frame.ts`,
  `page-window.ts`, `forecast-zone.ts`, `stacked-bars.ts`, `waterfall.ts`, `donut.ts`,
  `chart-figure-text.ts` now in `lib/`, `fund/fund-series-chart.ts`, `fund/fund-exposure.ts`) and
  the Statistics, Earnings, Dividends and Segments models are shared the same way. Logic that the
  web kept inside components moved into `lib` and is imported back with no change in output:
  `chart-marks.ts` (point, dot and slot constants, `CENTRED_LABEL_FRAME`, which is `LARGE_FRAME`
  under the name the native charts import until G5),
  `overview/overview-chart-inputs.ts` (the Overview cards' arcs, steps and legend rows), the fund
  series constants and range helpers, the sunburst's arc-label path and hit test,
  `PHONE_WINDOW_MAX_WIDTH` (in `stacked-bars.ts`), `STATISTICS_BADGE_TITLES`,
  `listStatementChartColumns`. Chart frame rows are five-tuples read through `readRuleRow`,
  `readValueRow` and `readLabelRow`, which throw outside them; `wrapAxisLabel` splits after slashes without a regex lookbehind. Two
  native-only rules live here as pure helpers the web does not call: `wrapPeriodLabel` (a fixed
  50px pitch; the web's large charts measure the label with `wrapMeasuredPeriodLabel`) and
  `isFundTickUnderBadge`.

### Version skew

The VM's blue-green release, rollbacks and Kubernetes ordering run old and new code side by side.
The Phase 4 sections and the quote's content revision 2 hold in each case:

| Skew | Behaviour |
| --- | --- |
| New scanner, old app | The old shape check reads three section keys and ignores the rest, and the old ready check ignores extra top-level keys: 200, no 502. A new section is `pending` only with `refreshing: true`, which the old settled rule already refuses, so no pending answer is cached fresh. A test runs the d89f965f validators verbatim (`tests/fixtures/financials/phase3-route-contract.mts`) over Phase 4 bodies |
| Phase 6 scanner, pre-Phase-6 app | The old route passes a fund answer (extra keys are ignored) and the old view opened a fund's Profile without asking anything, so nothing breaks; a fund section is `pending` only with `refreshing: true`. A 202 for a fund before its scan document is a 202 the old app already handles |
| Pre-Phase-6 scanner, Phase 6 app | A fund answer has no `fundScan`: the route passes it but never caches it fresh, and the Profile reads it as still preparing and polls (`isFundScanMissing`) up to the ready-answer cap |
| Old scanner, new app; bodies cached before the deploy | The new sections and documents are absent, read as `unavailable`, and the answer is settled: the Phase 3 view plus the two tabs. A cached body lasts at most 10 minutes fresh, 7 days stale |
| New endpoint, old worker | No status row, or a row older than 2 minutes: a section with no stored document reads `unavailable`, and nothing is raised (I5) |
| Old endpoint, new worker | The old document read names two sources and never sees the new rows. The new trigger raises quote work the new worker serves |
| 045 applied, old scanner running | The old SQL touches no new object, the new check is a superset, and the run columns default to 0 |
| New scanner without 045 | The probe is false: TradingView and SEC as before, both sections `unavailable`, one log line per 10 minutes |
| App rolled back after Phase 4 bodies were cached | An answer settled under the stricter rule is settled under the old one; the old view ignores the new keys |
| A section state outside the four | 502, nothing stored, the stale copy served. A malformed quote or Yahoo document is a 200, read as `unavailable` |
| A quote content revision bump next to an older worker | The endpoint compares against the worker's published `content_revision` |
| A leader failover over 2 minutes | The status rows go stale: a section with no stored document reads `unavailable` until the new leader beats. The new leader restores the stored pauses and the last hour's budget |
| Revision-2 quote documents, a Phase 4 app | The Phase 4 `isQuoteDocument` checks only the four groups and ignores unknown keys (pinned in `financials-quote-document.test.mts`). That app keeps its "not available yet" placeholders. The cache key `financials:v1:` is unchanged |
| A Phase 5 app, a Phase 4 worker | The status row says 1, so nothing is due and `refreshing` is false. The blocks read `not-stored-yet`, settled and fresh for at most 10 minutes. After the scanner deploys, the next fetch shows loading, then the blocks |
| A Phase 5 app, bodies cached before the deploy (7 days) | A revision-1 document reads `not-stored-yet`; no quote document reads `source-unavailable`. A stale copy never polls |
| Worker rolled back below revision 2 | The row goes back to 1, so revision-2 documents are not due. Their next ordinary rewrite (24 h stale, or a report) drops the blocks, and the app reads `not-stored-yet`. A redeploy makes revision-1 documents due again. The older I7 reads four groups, so nothing fails |
| A malformed `profile` or `segments` block | The route never validates `quote`, so the answer is a 200. Only that block reads `source-unavailable`; every Phase 4 view keeps the document |
| Deploy order for revision 2 | Scanner first is preferred. App first is safe, with up to 10 minutes of `not-stored-yet` |
| Quote revision 3 and fund revision 2 (G3a), an older app, web or native | The new blocks and keys are extra keys every older reader ignores; the logo ids are a parallel `holdings.logoIds` array, never a sixth holding element, because the deployed `isHolding` pins a row's length at 5. No view changes on either side of the deploy |
| SEC content revision 6 (G6c), an older app, web or native | `bankStatements` is an extra key beside `statements`, which an older reader never renders: it keeps the industrial rows. The scanner splices the stored text and the route passes it byte for byte (`test:financials-route` T-A1 over the JPM fixture), with no size cap on either side |
| SEC content revision 6, a new app reading a document not rebuilt yet, or a body cached before the deploy (10 minutes fresh, 7 days stale) | No `bankStatements`, so a bank draws the industrial rows until its document is rebuilt at its next refresh and a new body is fetched; nothing fails |

## Ratio data

Statistics and the Overview's ratio cards need the close at every fiscal period end and a current
price. A judge panel chose where to join them (2026-10-10; `todo.md`, Financials Phase 3):

| Site | Verdict |
| --- | --- |
| Scanner `GET /financials`, at request time | **Chosen.** The only site with SQL access to the lake and no provider path. It picks up a lake restatement (MNST's split was rewritten in place) at the next cache miss. One statement, about 3 ms for AAPL's 74 period ends |
| A stored statistics document from the worker | Rejected: stale after a restatement, which nothing signals (`ingested_at` is insert-only), and a daily close defeats change-only writes |
| The app route, through the lake's `GET /candles` | Rejected: a read can plan Yahoo or Alpaca fetches (`gapfill.ts`), so a page view would call a provider, and the route would have to parse the SEC document |
| The client, from the chart's candles | Rejected: a pane holds 300–900 bars on its own interval, against 4,700+ daily bars back to the first SEC year |

- **Period closes.** `selectFinancialsPrices` (`financials-db.ts`) returns, for each period end,
  the latest 1d bar whose New York trading date is on or before it. A 1d key sits at 13:30Z or
  14:30Z on its trading date, so "on or before D" is `time < D + 1 day, 00:00Z`; AAPL's Saturday
  year end resolves to the Friday. The view treats a bar more than 7 days before its period end as
  no close, and a period end before the first bar has none (a recent IPO).
- **Settled close.** The same statement returns the two newest bars; `chooseSettledClose`
  (`financials-closes.ts`) takes today's only when it is the `alpaca_sip` row and New York time is
  16:30 or later (the SIP daily bar is written 15 minutes after the close), else the previous
  session. The body therefore changes at most once a session, and the ETag, the 10-minute settled
  window and the 7-day stale copy keep working. No live quote is used. The view drops a settled
  close more than 7 days old.
- **Budget.** The read runs after the view write, inside a savepoint with `statement_timeout =
  min(1500, 3000 − elapsed)` ms, and is skipped below 300 ms. A timeout answers
  `sections.prices = 'pending'` (unsettled: the route does not cache it as fresh, the view polls);
  any other error answers `failed`; neither rolls back the view write.
  `SCANNER_FINANCIALS_PRICES_ENABLED=0` stops the read (`unavailable`, price rows empty).
- **Basis.** Lake closes are split-adjusted to today's basis and not dividend-adjusted; SIP rows
  (2020-07-27 on) are also spin-off adjusted. SEC per-share and share figures are put on today's
  basis by the normalizer once a later filing restates them.
- **The math runs in the browser** (`features/financials/lib/statistics/`, a pure engine with the
  clock injected). Cached bodies hold inputs, so a formula fix ships with the app alone.
  - EPS = diluted net income available to common ÷ diluted weighted shares, to four decimals; TTM
    EPS is the sum of four quarterly EPS.
  - Q4 weighted shares are day-weighted: (FY shares × FY days − Σ Q1–Q3 shares × days) ÷ Q4 days.
  - A ratio's market cap = the period's close × that period's weighted diluted shares. Book-value
    rows divide by the period-end count (`supplementaryRows`).
  - Total common shares outstanding is the period-end count, the listed class's where the cover
    counts each class (`listed-class-shares-outstanding`). In Current it is the newest cover count
    dated on or after the latest period's end, as TradingView's Current (NVDA 24.10 B at
    2026-08-21 against 24.15 B at the quarter end); with a listed class, whose cover sum counts
    every class, the latest listed count. Current's per-share rows keep the quarter-end count
    (NVDA's book value per share 9.48 both).
  - Quarterly and Current flows are TTM over four consecutive quarters; margins are the single
    quarter; returns and turnovers use the two-point average balance (the period end and a year
    earlier).
  - Current = the latest quarter's column at the settled close.
  - Price ratios show "—" for a non-positive denominator. No input becomes 0 except minority
    interest, goodwill, intangibles and inventory, whose absence means the line is absent.
- **Guards.** Each one that changes what Statistics shows adds a note row under the table header
  (`lib/statistics/guard-notes.ts`; the split note first).
  - Split after the latest filing (MNST, 2026-08): TradingView's share count ÷ SEC's latest cover
    count near a clean factor, confirmed by the same quarter's EPS ratio. Every cell that uses a
    share count shows "—" in every column until the next filing restates SEC, under "SEC filings
    through Q2 '26 predate a 2-for-1 split. Share-based figures show — until the next filing."
    The Overview's Valuation ratios and Dividend history show the card-unavailable line with the
    same facts (`split-window`). The factor prints as "3-for-2", "2-for-1" or "1-for-10"; the
    guard knows no split date.
  - SEC lag: TradingView's latest quarter ends more than 45 days after SEC's (KO). Nothing is
    blanked: Current stays the latest SEC quarter at the settled close, and the note names it,
    "Current uses Q1 '26, the latest quarter in SEC filings." (a filer with no quarters: "2025, the
    latest fiscal year").
  - Price rows need USD statements (no note).
- **Price date.** Current's header shows the settled close's New York trading date ("Oct 9,
  2026"), spoken "Price as of"; Key facts shows "Price as of Oct 9, 2026" in its head. A
  TradingView capture close (the Overview's fallback) carries no date, so the Key facts meta is
  absent then.
- **Multi-class issuers** (BRK.B, GOOGL). Share-free rows come from SEC. P/E uses TradingView's
  per-class EPS, and the weighted per-share rows use TradingView's implied class shares (net income
  ÷ diluted EPS, joined with `findTradingViewYearShift`); both keep their `badge` in the model for
  MCP and are drawn plain. Period-end-share
  rows show "—". Valuation ratios and Dividend history show the per-class unavailable line.
- **Companies without SEC statements** (the user's decision: a TradingView table). Statistics
  computes what TradingView's headline history supports, with implied shares and operating cash
  flow = free cash flow − capex, and the Current-only rows from the scalars. TradingView period ends
  are anchored on `fiscal_period_end_fy`/`_fq` and step back whole years or three months
  (`listTradingViewPeriodEnds`).
- **TradingView Overview values.** Market cap, P/E, P/S, the indicated yield and EV are re-priced at
  the settled close on TradingView's own share basis (`market_cap_basic ÷ close`), so every
  price-dependent number on the page rests on one dated price. When the settled close ÷ the
  captured close is outside [0.6, 1.67] (a split between capture and view) they show "—". The
  indicated yield is the payment frequency (snapped to 1, 2, 4 or 12 from `dividends_yield`) × the
  latest amount ÷ price. Capital structure's EV = market cap + `sum_for_enterprise_value`.
  `scanner_fundamentals` is not used: it changes every minute.
- **Deploy convergence.** SEC documents confirmed in the 24 h before the Phase 3 deploy keep
  revision 1 until their next refresh. Meanwhile the six period-end-share rows show "—" and Dividend
  history shows "Dividend history isn't available for this company yet." Older documents rebuild on
  their first view (the 24 h view raise), and the view's capped `refreshing` poll picks them up.
  Revision 3 converges the same way. Until NVDA's document reaches it, its cash rows show the
  revision it has (revision 2: debt securities only, revision 1: cash only).

### Forward rows

The six Statistics forward rows sit in Valuation, after Enterprise value to EBITDA ratio. Their
values come from `lib/statistics/forward-ratios.ts` (`buildForwardRatioInputs`) through
`StatisticsContext.forward`, never from the engine's formulas.

| Row | Quote document key | TradingView arrays |
| --- | --- | --- |
| Price to sales forward | `price-to-sales` | `price_sales_fwd_fy_h`, `price_sales_fwd_fq_h` |
| Price to earnings forward | `price-to-earnings` | `price_earnings_fwd_fy_h`, `price_earnings_fwd_fq_h` |
| Price to book forward | `price-to-book` | `price_book_fwd_fy_h`, `price_book_fwd_fq_h` |
| Enterprise value to EBITDA forward | `enterprise-value-to-ebitda` | `enterprise_value_ebitda_fwd_fy_h`, `enterprise_value_ebitda_fwd_fq_h` |
| Enterprise value to EBIT forward | `enterprise-value-to-ebit` | `enterprise_value_ebit_fwd_fy_h`, `enterprise_value_ebit_fwd_fq_h` |
| Enterprise value to revenue forward | `enterprise-value-to-revenue` | `enterprise_value_sales_fwd_fy_h`, `enterprise_value_sales_fwd_fq_h` |

- **Source.** TradingView's own forward ratios, built on consensus estimates and kept point by
  point.
  - AAOI matches 66 of 66 Annual cells (2015–2025) and 11 of 11 Quarterly P/S cells.
  - No formula could rebuild the 2015–2022 P/B, EV/EBITDA and EV/EBIT history: the estimate
    families start in 2024.
- **Annual.** SEC fiscal year N reads the array at TradingView's label N − shift
  (`findTradingViewYearShift`: TradingView year = SEC fiscal year − shift). The array at label y
  is already TradingView's FY-y forward ratio. NVDA's SEC FY2026 reads label "2025".
- **Quarterly.** SEC fiscal year Y, quarter k reads label `${Y − shift}-Qk`. Joins are by label,
  never by index.
- **Current.** The Current column's price `P` (`resolveLakePrice`: the settled close; one more than
  7 days old prints "—") is re-priced on two TradingView values from the scan document's scalars.
  `S` is TradingView's share count, `market_cap_basic / close`. The EV rows add
  `sum_for_enterprise_value`.
  - P/S = P × S ÷ NTM revenue; P/E = P ÷ NTM EPS; P/B = P ÷ the sum of the next four quarterly
    book value per share estimates.
  - EV/EBITDA, EV/EBIT and EV/revenue = (P × S + `sum_for_enterprise_value`) ÷ the NTM EBITDA,
    EBIT or revenue.
  - A null or non-positive denominator prints "—" (`divide`).
  - Current is "—" when the quote document's currency is not USD: the NTM estimates are in the
    reporting currency and the close in USD. The Annual and Quarterly cells are
    TradingView-converted ratios and stay.
  - AAOI at 105.90: P/S 4.91, EV/revenue 4.80, EV/EBITDA 26.07 and EV/EBIT 32.69 match
    TradingView. P/B is "—" (fewer than four quarterly book value estimates). P/E is 42.89 against
    TradingView's 49.62: TradingView divided the live last price (122.50), not the close.
  - TradingView's Current does not divide the settled close, so any Current cell can differ from
    its page:
    - In session on 2026-10-26 (AAOI), its P/E forward divided the live last price: 27.58 =
      68.06 ÷ 2.468053, where the close 67.51 gives 27.35. P/S, EV/revenue, EV/EBITDA and EV/EBIT
      divided the last regular close, 67.51, which is ours.
    - Out of session on 2026-11-07 (AAOI, last price and close both 50.13), no single price
      recomposed its five Current cells (P/B printed —) from the quote's NTM estimates: P/E 25.34
      implies 54.05, P/S 2.75 54.39, EV/revenue 2.64 54.67, EV/EBITDA 14.32 45.51 and EV/EBIT
      17.95 52.63. Which estimates and prices TradingView uses now is not known.
  - AAPL on TradingView: P/B forward Quarterly 7.63 and Current 9.15 (the four-quarter book value
    basis), against Annual 35.79. The app copies those as published.
- **Basis.** History is TradingView's own basis, verbatim. P/S history uses the weighted diluted
  market cap. The EV rows use TradingView's EV (AAOI 2024: 1.64 B against the engine's 1.50 B), so
  they do not recompose from the table's own EV row.
- **Badge.** `tradingview-forward`, titled "Forward ratio from TradingView", on all six rows of an
  SEC table.
- **Guards.** The rows have no share basis, so the split-window guard never blanks them. They are
  not price rows, so the engine's currency guard leaves their cells; Current applies its own
  currency rule above. Current has no split-basis check.
- **Presence.**
  - The rows exist only on an SEC table, and only while the quote readiness is `ready` and
    `readQuoteDocument` accepts the document. That gives Annual 43 rows and Quarterly 40.
  - Loading or unavailable, the rows are absent and the table is exactly Phase 3's: 37 and 34. They
    are absent from a TradingView-only table (TSM).
  - The quote document is not a ratio source (`RatioSourceReadiness`), so Statistics and the
    Overview's SEC cards never wait or show a skeleton for it. When the document lands mid-visit,
    the six rows are inserted.
- **Cells that print "—".**
  - TradingView's own null: AAOI P/E forward 2018–2025 and every AAOI quarter; JPM EV/EBITDA
    except 2006–07; BRK.B's EV rows after 2022; AAOI's quarterly P/B except the Q4s.
  - An SEC period older than TradingView's labels: up to 20 annual labels (AAOI's start in 2010)
    and 32 quarterly ones (from 2018-Q3 for most).
  - A ratio TradingView does not publish, or whose array length did not match its labels.
  - Current without a price, without the scan document's `close`, `market_cap_basic` or (for EV)
    `sum_for_enterprise_value`, or over a null or non-positive estimate.
- **Definitions.** Five read "… for the next twelve months, or for the next fiscal year in annual
  columns". Price to book forward reads "Share price divided by the consensus estimate of book
  value per share."

### Known limits of the ratio tabs

- Q4 shares are day-weighted; quarter-mean filers (AAPL FY2023, JPM FY2024) differ by up to 0.07%,
  and TradingView reads company-reported Q4 counts where they exist. P/E residuals sit in the fourth
  decimal.
- SEC inputs differ from TradingView's for some filers (AAOI's bank acceptances, an extension,
  TradingView's capex, cash and gross profit; bank revenue). EV, debt, cash, FCF, capex, ROIC, the
  long-term debt rows and gross margin are not TradingView oracles there. Neither are operating
  margin, EBITDA margin, EV/EBITDA, EBIT and EBITDA per share, or the Overview waterfall's
  operating steps, for filers whose operating lines TradingView reclassifies
  ([Operating-line reclassification](#known-limits)).
- NVDA's FY2026 10-K tagged its marketable securities line in its own namespace. From that 10-K
  (2026-02-25) until the first 10-Q restated 2026-01-25 (2026-05-20), the FY2026 column and its Q4
  held cash alone. Current reads that quarter, so Current cash per share, Current EV and the
  Financial health cash bars were low. A 10-K tagged the same way repeats this until the next 10-Q.
- Some filers show the quarter-end share count in their 10-Qs only in the equity statement, as a
  fact with a dimension that companyfacts leaves out. Since content revision 5 the worker reads it
  from the 10-Q's XBRL instance ([SEC statements](#sec-statements)): NVDA's 24,147M at 2026-07-26
  gives book value per share 9.48, TradingView's 9.48292. Visa (its Class A count, 9 instances at
  the rebuild), Walmart (3 instances) and META are filled the same way, each filled quarter
  TradingView's count. Total common shares outstanding, P/B, book value, tangible book value, NCAV
  and working capital per share still show "—" in a quarterly column when:
  - the equity statement splits the Common Stock column by class or legal entity (Up-C filers,
    ED's subsidiary), or has no share column (DE, BWA);
  - the 10-Qs show no quarter-end count at all: Lilly's equity statement and balance sheet tag
    none, so it stays "—" (TradingView 941.5M at 2026-06-30);
  - the Common Stock column tags issued shares (`CommonStockSharesIssued`), which the reader does
    not read: Pfizer's 9,641M less 3,942M in treasury is TradingView's 5,699M at 2026-06-28, and
    its first-to-third quarters stay "—";
  - the quarter is older than the last 12, or its 10-Q is not in the submissions file's
    `filings.recent` (at least a year, or the last 1,000 filings). The worker does not page
    `filings.files`, so a filer with many other filings reaches back less far: META's recent
    10-Qs start at 2024-06-30, so its oldest of TradingView's 11 quarterly columns stay "—".
  - Where the count is filled, TradingView's own count can still differ: ED's drops to 327M at
    2025-06-30 and 2025-09-30, below ED's own cover count of 360.9M; IMA's counts the voting class
    alone (10.65M of 11.18M); SQFT's year ends keep the third quarter's count; one CRM quarter
    reads 1,055M where the filing shows 1,016M issued and 977M outstanding; and VIVK's prints 303
    shares.
- The per-share rows those counts fill take the quarter's balance sheet as it is tagged.
  - MAR's 10-Qs tag no intangible assets total, only goodwill and intangibles together
    (`IntangibleAssetsNetIncludingGoodwill`), so its quarterly tangible book value per share is
    equity less goodwill over the count: −22.29 at 2022-03-31 against TradingView's −49.46, while
    its annual column (the 10-K tags the total) equals TradingView's. The combined total less
    goodwill would give TradingView's tangible book, but as the Intangible assets row it failed
    its gate: on 544 companyfacts bodies it fills 152 cells of 15 filers, and none of the 111
    TradingView has equals its `intangibles_net_fq_h` (MAR's is the combined total, 17,960M).
  - TMC's book value per share at 2023-03-31 is 0.149 against TradingView's 0.198: the count is
    TradingView's 280.6M, the equity is not (SEC 41.80M, TradingView's figure implies 55.55M).
  - ARE's tangible book value and CRM's working capital and NCAV per share differ from
    TradingView's in the annual columns as well (intangibles and current items TradingView reads
    differently).
  - META's per-share rows divide by the equity statement's count, in millions; TradingView's
    latest quarter divides by the cover's two classes (2,556.24M), so its book value per share
    reads 106.56 against our 106.57.
- A cover that counts each class names its listed class in a 12(b) title. A filer whose title
  names no class, or two, gets no listed count and no instance count.
- Spin-off bias: SIP closes from 2020-07-27 are spin-off adjusted and SEC per-share figures are not;
  the Yahoo/SIP seam at 2020-07-27 can step a series (AMC 1.632×). History before such events reads
  low.
- A split after the latest filing blanks share-based cells until the next 10-Q, because the lake's
  restatement path is unknown. A 3-for-2 split between a TradingView capture and a view passes the
  [0.6, 1.67] basis check for up to a day.
- The Current price is the settled close; a lagging tail (BRK.B, swept under `BRK-B`; AAOI) puts
  Current a session behind TradingView. Its date is shown under Current and in Key facts.
- The SEC-lag note shows routinely between an earnings release and the 10-Q reaching companyfacts.
  Both guards need the TradingView document; without it (unavailable, failed, stale, or still
  pending past the poll cap) Statistics renders without them and without their notes.
  `get_financials` applies both guards as the screen does, with the same limit; its split line
  names no factor ([MCP](#mcp-get_financials-phase-7-waves-1-and-2)).
- A non-USD SEC filer's price rows show "—" with no note.
- TradingView values are re-priced on a fetch-time share basis, so multi-class and ADR market caps
  drift with the class spread or the ADR premium between refreshes. BRK.B's market-cap basis
  (≈1,942 M) and EPS basis (2,157 M) never reconcile inside TradingView. "Dividend yield TTM" is
  TradingView's captured value.
- Current EV (the settled close × the latest quarter's diluted shares + debt + minority interest +
  preferred − cash) and Current NCAV per share are our definitions; TradingView's are not
  reproducible and are not test oracles.
- Quarterly NCAV per share is (current assets − total liabilities − preferred) over the quarter's
  count, the formula of TradingView's annual `ncavps_ratio_fy_h` (ADM, WMT, FCX, XOM and NVDA equal
  it on the same dates). TradingView's quarterly `ncavps_ratio_fq_h` is not that formula and not
  reproducible: at NVDA's 2026-01-25 year end it prints 1.25 against its own annual 3.13, and no
  sum of its own quarterly balance fields with coefficients −1, 0 or 1 over the quarter's count
  fits its 8 latest quarters of NVDA, ADM, WMT, FCX, XOM, MAR, AAPL and KO within 0.50. NVDA's
  quarterly row reads 0.10 to 0.45 there where ours reads 1.53 to 4.39.
- Quarterly flow per-share rows (revenue, operating and free cash flow, EBIT, EBITDA, capex per
  share) are TTM here. TradingView's quarterly columns are the single quarter and only its Current
  is TTM: XOM's Q2 '26 revenue per share 27.08 (113.0 B / 4.17 B) and Current 87.06, NVDA's 3.96
  and Current 12.48. The Statistics engine still computes them as TTM.
- Unverified inferences: Quarterly margins single-quarter; the ROA numerator; P/B and P/S with
  non-positive denominators; the indicated yield when the upcoming dividend differs from the
  recent one.
- Tooltip Dates come from the quote document's report dates, 8 quarters and 8 years deep. Older
  columns have no Date. Without the quote document, only the latest reported and the upcoming
  quarter carry one.
- The non-payer sentence ("AAOI paid no dividends in fiscal years 2013 to 2025 and has not
  announced one.") names only TradingView's annual history window, from its first fiscal year with
  a dividends-per-share value. BRK paid in 1967, outside that window.
- The forward rows' Current is re-priced at the settled close, which TradingView's Current does not
  divide, so any Current cell can differ ([Forward rows](#forward-rows)). In session on 2026-10-26
  TradingView's P/E divided the live last price (AAOI 27.58 against our 27.35); out of session on
  2026-11-07 no single price recomposed its cells: TradingView printed 25.34, 2.75, 2.64, 14.32 and
  17.95 (P/E, P/S, EV/revenue, EV/EBITDA, EV/EBIT) where ours at 50.13 are 23.50, 2.53, 2.41, 15.86
  and 17.06. Current has no split-basis check, so a split between the quote capture and the close
  would mis-price it until the next refresh.
- The forward rows' history is TradingView's basis, so the EV rows do not recompose from the
  table's EV row ([Forward rows](#forward-rows)).
- TradingView-only Statistics: month-anchored period ends (52/53-week filers are approximate), no
  minority-interest or preferred term in Current EV, Return on equity hidden (no average equity),
  no forward rows.
- Every chart's value axis follows TradingView's rule over every column the chart holds ([The
  view](#the-view)). A history longer than TradingView's logged-out window (5 years, 8 quarters)
  can read coarser than its logged-out page: KO's 29 quarters of cash flow give ±16 B where
  TradingView's eight show ±7 B.
- Earnings Surprise is computed on unrounded figures: AAOI's 2023 revenue Surprise prints −9.70 M,
  not the −9.69 M of the rounded cells (the galleries draw −9.70 M).
- A receipt's release reaches the Earnings tab only through TradingView's scan document. If
  TradingView still announces a passed date 2 days after it, the earnings trigger stops asking
  (`EARNINGS_RELEASE_RETRY_WINDOW_MS`), and the symbol waits for the daily refresh (viewed) or a
  view that finds its documents 24 hours old. The rule that the release and next dates roll
  together was observed on 10 stocks in the week of 2026-10-13 and on the receipt ASML (its
  2026-10-14 16:33 UTC refresh stored the 05:01 release with the next date 2027-01-27).

## The view

`app/procharts/features/financials/` (bulletproof-react layout): `components/`, `hooks/`, `lib/` and
`types.ts`. The chart workspace hosts it ([chart-workspace.md](chart-workspace.md#financials-view-workspace-side));
the details header's Metrics menu opens it ([chart-widget-bar.md](chart-widget-bar.md#metrics-menu)).

- **Shell.**
  - `FinancialsHeader` is the topbar overlay: logo, title, "• Financials" or "• Profile", and
    Back to chart, TradingView's icon-only × at every width (34 × 34, padding 0 2, so its right
    edge sits on Share's at the area less the side gap; it hovers `--fin-fill` with
    `--fin-back-hover-ink`). Its letter logo is the ticker's first letter (`ticker`, the symbol
    option's `base`), as TradingView's.
  - `FinancialsIcon` (`components/financials-icons.tsx`) holds the view's glyphs. Back, search,
    the Statements table head's search (`metrics-search`, its own magnifier), Share, the `•••`,
    the card help, the Statistics define button (`define`, its own question
    mark) and a section title's arrow (`heading-chev`, a 6 × 11 glyph whose 6px margins make
    TradingView's 18px slot, on `vertical-align: middle`) are TradingView's filled paths; the help and define marks are holes in the disc, so
    nothing paints in the page tone.
  - `FinancialsView` is the lazy chunk ChartStage mounts over the analysis area. It holds the tab
    bar (`FinancialsTabs`) and the vertical scroller `.fin-scroll`.
  - The tab bar has the search button (opens the chart's symbol search), the six pills, a
    `•••` overflow pill, and Share, disabled because the URL holds no view state.
    - The overflow pill holds Segments under an 898px analysis area, plus any pill that no
      longer fits. TradingView's row carries an Estimates pill this view does not draw, so its
      Segments leaves the row under 898 (re-measured 2026-10-31); the container rule on
      `.fin-pill[data-overflow]` follows that step. The pill row wraps and clips its second line, and `financials-tabs.tsx` measures
      which pills wrapped, so a pill is shown whole or listed in the menu. This is a desktop
      window's rule; at phone width the row scrolls instead (Phone width below).
    - The measuring and the pill with its menu live in `components/pill-overflow-menu.tsx`
      (`measureHiddenPillIds`, `PillOverflowMenu`), shared with the statement row (Statements
      below).
    - A listed pill is `display: none`, so the row ends at the last visible pill and the overflow
      pill follows it 8px later. While measuring, the row carries `is-measuring`, which wraps the
      listed pills again, so a pill that fits leaves the menu when the area widens. The first read
      also hides the overflow pill (its `.fin-overflow` sibling): when every pill fits without it,
      the menu goes. Without that read a pill came back only once it fitted beside the overflow
      pill, about 50px later, so the row depended on the widths it came from.
    - The pill is TradingView's: 52 × 34 around a 28px three-dot glyph (`FinancialsIcon`
      `more`, aria-hidden; the pill keeps its aria-label). The menu
      (`.toolbar-menu.fin-overflow-menu`) opens flush under it with its left edge on the pill's,
      as TradingView's does. `.fin-view` has `overflow: hidden`, and at `.toolbar-menu`'s 198
      minimum the left-aligned menu ran past the area's right edge (88.63px at 750, 59.14px at
      450), so it was right-aligned until it took TradingView's max-content width (90.88 in the
      tab bar, 89.34 in the statement row). Share holds the Financials tab bar's trailing end (a
      fund's two pills never overflow), so that menu stays 15.59px or more inside the view at
      every area from 418 to 897 (swept 2026-10-31). The statement row's
      crosses the view's edge by 1 to 4px at areas 418 to 421 (windows 768 to 771), where the
      view clips the strip past its label; TradingView's menu is a page-level layer.
      `.fin-overflow > .fin-overflow-menu` restates the whole placement, because the ≤560 window
      rule turns every `.toolbar-menu` into a fixed sheet under the command bar.
  - A fund's Profile has two tabs, Overview and Holdings, and no search or Share
    ([Fund Profile](#fund-profile-phase-6)). A fund answer without its scan document (an older
    scanner) is still preparing and polls (`isFundScanMissing`).
  - All six company tabs are built (`FINANCIALS_TABS[].built`): Overview, Statements,
    Statistics, Dividends, Earnings and Segments. The view opens on Overview, as TradingView's
    does.
  - While the document loads or is prepared, each built tab shows its own skeleton under the
    status line. On a ready answer Overview, Statistics, Earnings, Dividends and Segments render
    what is stored and show loading per source; Statements keeps its Phase 2 rule (preparing while
    its section is pending).
  - The breakpoints follow the analysis-area width through container queries on `.fin-view` and
    `.fin-header`. The area is the window − 350, TradingView's: the widget bar column is
    `getWidgetbarColumnWidth` (`chart-widget-bar.md`), and the header's right inset reads it.
    The steps are TradingView's (re-measured 2026-10-31): the side gap 20 under 1214, 40 from
    1214 and 100 from 1854 (the header row and `.fin-tabbar` pad it, `.fin-scroll` pads it less
    the sections' 20); the first content 16 under the tab bar's margin under 1214 and 24 from it
    (`--fin-rhythm-header-3` on `.fin-scroll`, TradingView's `--v-rhythm-header-3-space`,
    re-measured 2026-11-01; every first-child top rule, `.fin-paged-chart`'s top padding and
    `.fin-tab-line` read it); the section rhythm (`--fin-rhythm-spacing-4` between Overview
    sections, 48 / 64 / 80, and `--fin-rhythm-spacing-5` in Segments, 32 / 40 / 48, under 1214,
    to 1373 and from 1374); one card column, two facts per row and the donut cards stacked under
    958 (`.fin-donut-row` a centred column; the Summary card, whose chips follow its row, turns
    the row into `display: contents` and orders its parts); the donut row's list right after the
    donut under 1214; Top 10 one list of ten under 1214 (no gap, the right table's head visually
    hidden; the rows carry their rule on top); one fact per row and Capital structure's
    `.fin-chart-split` stacked (the waterfall at the card's width, the legend 12 under it) under
    548; Segments in the `•••` pill under 898. The definition sheet's full width at ≤950 stays for
    G4a's drawer.
  - **Phone width** follows the window instead, as TradingView's phone pages do: `@media
    (max-width: 767px)` in `globals.css`, and `hooks/use-phone-window.ts` where a chart needs the
    step in JS. The hook reads `window.innerWidth`, the width that media query reads, through a
    resize subscription, so a render happens only when a step is crossed. The rules
    (design/DESIGN.md § Financials view, Phone):
    - Back to chart is 44 × 44; its 5px overhang keeps the 56px header, and its −5 right margin
      keeps the glyph 3px inside the content edge, as on the 34 × 34 button.
    - `--fin-rhythm-header-3` is 24 again (the container rule makes it 16 under a 1214 area):
      TradingView's phone pages put the first content 32 under the pill row. The two spacing
      variables take the container's narrow values, as the phone pages do.
    - The frozen label column of every period table is 200px. `--fin-label-column-width` on
      `.fin-table-block` is read by `TableColGroup` and `buildTableStyle`
      (`max(100%, calc(var(--fin-label-column-width) + Npx))`), so the media query switches
      both tables of the split head and body. A desktop window takes 200 too under a 548 area,
      through `@container fin-view (width < 548px)` (Statement table, below).
    - `ChartPager` keeps its DOM order; CSS wraps `.fin-paged`, so the plot takes the content
      width and the pagers, when the chart has them (more than seven columns), sit in a row under
      it. Each pager is 44 × 44.
    - The tab pills (`.fin-tabbar > .fin-pills`) are one sideways scroller to the window's right
      edge, with no overflow pill and no Share (`display: none` on `.fin-spacer` and
      `.fin-icon-btn`). `FinancialsTabs` reads `usePhoneWindow()`: it skips the ResizeObserver,
      ignores the last measurement and sets no `data-overflow`, so the under-898 container rule and the
      `data-clipped` rule match nothing. After the search button the row clips at x 63
      (`.fin-tabbar-divider + .fin-pills`: margin −12, padding 12), the pixels TradingView draws
      with a 9px page-colour strip over its scroller. An effect on `activeTab` (`revealPhonePill`)
      centres a chosen pill that is not wholly in view between the bar's content start and the
      window's edge, where TradingView's row rests after the same choice; it runs after a tap, the
      arrow keys and a content link alike, and before `FinancialsView`'s focus effect.
    - The statement pills (`.fin-subtabs-pills > .fin-pills`, Statements only) are a sideways
      scroller under the window's edges (padding 4px 20px against a −4px −20px margin, no
      scrollbar); the period segment wraps to its own row, at the left. `StatementsTab` skips its
      measuring here, so no pill joins the overflow menu. A focused pill scrolls itself into view,
      so the arrow keys still reach Cash flow.
    - Bar charts take TradingView's phone column gap by the window, 24 (16 at ≤479), through
      `useColumnGap` (Charts, Bar spacing, below). Grouped bars get it as their padding (12 a
      side, 8 at ≤479) and an `insetFloor` of 1 (0 at ≤479). Category columns (`BarLineChart`'s
      `hasCategoryColumns`, Financial position analysis) pass `isAbutting` at every width: no
      inset, as TradingView's category bars have none.
    - Revenue to profit conversion folds to five columns at a window of 567 or less (Revenue to
      profit conversion, below). `wrapAxisLabel` breaks a word wider than its column inside it
      (TradingView's `word-break: break-word`).
    - Returns scrolls sideways under a sticky 200px label cell. Holdings follows the analysis area,
      not the window (Fund Profile, G2f): under 702, the phone included, its 160px Symbol cell
      hides the name after a ticker visually, not removed. The payout history
      (`.fin-history`, the fund's and the Dividends tab's) keeps its grid at a minimum row of 774px
      (604 at a ≤567 window) and scrolls sideways, as on every width (Dividends tab, below).
    - What's in the fund: CSS `order` puts `.fin-sunburst-col` before the list (the DOM keeps the
      list first). The loading circle is sized by `.fin-sunburst-skeleton` (320, 200 at phone
      width), not by Skeleton's inline size, so the media query can resize it.
    - The sunburst's SVG draws its 320 × 344 box at 200 × 215. `FundSunburst` passes
      `FUND_SUNBURST_PHONE_LABEL_LEADING` (25.6 box units, a 16px line) to
      `layoutFundSunburstLabels`, and CSS sets the label and centre sizes in box units.
- **Data hook** (`hooks/use-financials-document.ts`, `lib/financials-poll.ts`).
  - It sends `GET /api/financials?symbol=<chart key>` with `Authorization: Bearer <access token>`.
  - Each chain (a symbol, or a Retry) owns one AbortController, one poll timer and a 60 s clock.
  - **202:** poll after the larger of the backoff step (2, 2, 3, 5, 8, then 15 s) and the
    server's `Retry-After` or `retryAfterMs`. The state is Preparing; after 60 s it becomes Still
    preparing with Retry.
  - **Ready:** keeps polling on the same schedule while the Statements tab's section is pending
    (`isStatementsPending`, uncapped as in Phase 2). It also polls while TradingView, prices, the
    quote or Yahoo dividends is pending or the response is `refreshing`, for at most
    `READY_POLL_LIMIT` (12) ready answers per chain, one count shared by all of these reasons
    (`countReadyAnswer`: only ready answers that poll for one of them count; neither 202s nor the
    Statements wait use up the cap). A TradingView request that fails as a whole postpones the
    claim without counting an attempt, so its section can stay pending: the cap ends that poll. A
    stale copy (`x-financials-stale`) stops polling.
  - The ready state carries `isStale` and `isPolling`. A source reads as loading only while it is
    pending and the hook still polls (`readSourceReadiness`); afterwards it reads as unavailable,
    so no skeleton waits forever.
  - **The Phase 4 sections.** The quote and Yahoo sections are never part of
    `RatioSourceReadiness`; one loading source would otherwise skeleton all of Statistics and the
    Overview's SEC cards. The Earnings and Dividends tabs, the Overview Earnings cards and the
    forward rows each read `readSourceReadiness(sections.quote | sections.yahooDividends,
    isPolling)` and the document through `readQuoteDocument` / `readYahooDividendsDocument`
    (`lib/quote-document.ts`). Those readers check the source, the schema version, every array a
    reader touches and the readiness; anything else reads as `null`, so a malformed document never
    throws in a render.

    | Wire | Readiness |
    | --- | --- |
    | Absent (an older scanner, a pre-deploy cached body, a 202) | `unavailable` |
    | `ready` with a document the reader accepts | `ready` |
    | `ready` with a document the reader rejects | `unavailable` |
    | `pending` while the hook polls, not a stale copy | `loading` |
    | `pending` past the poll cap, on a stale copy, or after a failed poll | `unavailable` |
    | `failed` or `unavailable` | `unavailable` |
  - **The revision-2 blocks.** `isQuoteDocument` never checks `profile` or `segments`, so a
    revision-1 document keeps serving every Phase 4 view and a malformed block fails alone. The
    views read the blocks only through `readQuoteProfileState` and `readQuoteSegmentsState`
    (`lib/quote-document.ts`), which return a `QuoteBlockState`. The first matching row wins:

    | Case | State |
    | --- | --- |
    | The quote readiness is `loading` | `loading` |
    | `readQuoteDocument` returns `null` (unavailable, failed, absent, an older scanner, a malformed document) | `unavailable`, `source-unavailable` |
    | The block is missing (a document below revision 2), the answer is `refreshing` and the hook polls | `loading` |
    | The block is missing otherwise | `unavailable`, `not-stored-yet` |
    | The block fails its shape check (statuses, strings or `null`, an integer year, an http(s) website, string periods, every series' values as long as `periods`) | `unavailable`, `source-unavailable`, for that block only |
    | Segments only: the document's `currency` is `null` | `unavailable`, `source-unavailable` |
    | Otherwise | `ready`, with the block (segments with the currency) |

    `readWebsiteHost` gives the host the Website fact prints: `http://www.ao-inc.com/` →
    `ao-inc.com`, with the scheme, a leading `www.` and any path dropped, and `null` for anything
    but an http(s) URL without credentials.
  - **401:** re-reads the session once, then shows the signed-out card.
  - **429:** keeps what is on screen; a first request that is turned away shows Preparing. It
    asks again after `Retry-After`.
  - **502, 503, network errors:** Failed, with Retry. A poll that fails after a ready answer keeps
    the document on screen and stops polling (`settleFailedPoll`); its pending sources then read as
    unavailable. Nothing polls forever.
  - `unavailable` is settled: the "No financials for this symbol" fact.
- **Statements tab** (`statements-tab.tsx`, `statement-table.tsx`,
  `charts/grouped-bar-chart.tsx`, `lib/statement-view-model.ts`, `lib/yoy.ts`, `lib/scale.ts`).
  - **One source per table.** `statementSource` picks the SEC document or TradingView's headline
    history. TradingView years are never put in front of SEC ones.
  - **Template** (G6c). `readStatementTemplate` reads TradingView's `report_type` from the quote
    document (`readQuoteLayoutState`): `banking` draws the SEC document's `bankStatements` with
    TradingView's banking charted rows (Net revenue, Net revenue after provisions, Net operating
    profit, Pretax income, Net income; Total assets and Total liabilities; the three cash-flow
    totals) and YoY rows (Net revenue and Net income; Total assets, Total liabilities and Total
    liabilities & equity; the cash-flow totals and Free cash flow). Every other value, a quote that
    is pending, failed, unavailable or older than revision 3, and a document without banking rows
    draw the industrial rows. Statements never wait for the quote: the table reshapes when it
    arrives. The template is a required input of `buildStatementTableModel`; the web tab and the
    native Statements read it the same way, and `get_financials` passes `banking` without reading
    the quote (MCP, above).
  - **Multi-class issuers.** Per-share rows come from the TradingView document, joined by fiscal
    year or quarter label; their `badgeSource` is `tradingview`, which only MCP reads (the table
    draws them plain, as TradingView's per-share rows have no badge).
  - **Depositary receipts.** A TradingView table for one has no note row: TradingView's head reads
    only "Currency: USD", its figures already per ADR (NYSE:TSM, re-measured 2026-11-07). The
    models' `unitNote` is always `null`; native still reads the field and G5c removes it, with the
    view models' unread `isDepositaryReceipt` inputs.
  - **Label column.** `--fin-label-column-width` is 370, and 200 under a 548 analysis area
    (`@container fin-view (width < 548px)`, TradingView's `@container content-container
    (min-width: 548px)`) and at a ≤767 window. Every period table reads it: Statements,
    Statistics, Earnings, Dividends and Segments. The body lead ellipsizes a long label.
  - **Last row and captions.** The body table is `.is-open-end`: no rule under its last row
    (Statements, the Dividends Metrics). Earnings and Segments pass `keepsNarrowLastRule` to
    `PeriodMetricsTable`: `.is-open-end-wide` clears the rule only under `@container fin-view
    (width >= 958px)`, as TradingView's `lastRowBorder` rows (AAOI and AAPL, re-measured
    2026-11-08 at 801 and 1916). In
    Quarterly every `hasYoy` row carries the italic "YoY growth" caption, charted or not. The label
    and the caption share `.fin-title-column` (TradingView's title column): as wide as the wider
    line, after the chevron, capped at the label column less its insets (and the chevron's 16),
    each line with its own ellipsis, so the caption's box is the label's; it stays 400 under an
    expanded label (TradingView, JPM, re-measured 2026-11-08).
  - **Rows.** A row with no value in the current period mode is hidden; a value is never shown
    as 0. A chevron shows only when a child has data.
  - **TTM** is shown for income and cash flow only.
  - **YoY** is (current − prior) / |prior|. The prior period is the same fiscal quarter, or the
    previous fiscal year. A negative prior with a positive current prints "—", and a value that
    rounds to 0.00% prints unsigned.
  - **Statement row** (`.fin-subtabs`, TradingView's in-chart row, measured 2026-10-24). The
    statement pills (`.fin-subtabs-pills`) and the period segment share a row, 40px apart at the
    least; `flex-wrap` and `justify-content: space-between` put the segment on its own row, 16
    under the pills and at the left, when they do not fit together. Both thresholds are content
    fits, as TradingView's are (measured 2026-10-26): in its font the segment wraps under a 680.68
    area and Cash flow joins the `•••` under 455.68, here and there alike. A TradingView-sourced table
    has no pills, so `.fin-segment:only-child` keeps its segment at the right end.
    - On a desktop window a pill that does not fit joins a `More statements` overflow pill, as on
      the tab bar: `StatementsTab` observes the row and the pill row, `measureHiddenPillIds` lists
      the wrapped pills, and `PillOverflowMenu` lists them. A listed pill is `display: none`
      (`data-clipped`), the first visible pill keeps the tablist's tab stop while the open
      statement is listed, and the arrow keys skip listed pills.
    - TradingView swaps a pill chosen from the menu into the row; both of our rows keep the
      committed `•••` (DESIGN.md, Deviations; an Open item in `todo.md`).
  - **Period names.** On an SEC table they link to the filing index on sec.gov; on a TradingView
    table they are plain text over the month-anchored period end (`listTradingViewPeriodEnds`, the
    dates Statistics shows). TTM, and a TradingView period without an anchor, has no date line.
    An SEC period is named in TradingView's numbering (`formatSecPeriodLabel`, G2d), so every tab
    agrees with TradingView's and with our Earnings tab. A year reads its own end date
    (`readTradingViewFiscalYear`): a year ending in a month's first seven days is filed under the
    month before, as SEC numbers it, and a year filed under January to May takes the calendar year
    before (live 2026-11-07: NVDA's year to 2026-01-25 "2025", Snap-on's to 2026-01-03 "2025",
    Oracle's to 2026-05-31 "2025", Cal-Maine's to 2024-06-01 "2023"). A quarter reads its fiscal
    year less the filer's `findTradingViewYearShift`, read from its newest year end (NVDA's
    `2027-Q2` "Q2 '26"). Statistics, the Overview cards, the Dividends tab, the guard notes
    (`formatRatioPeriodLabel`) and a chart's accessible name (`describePeriodRange`, which writes
    out the label's year) say the same. Ids, joins and filing links keep SEC's period. The date line
    on Statements and Statistics is the month TradingView files the period under
    (`formatSecPeriodDateLabel`): its end month, or the month before for an end in a month's first
    seven days (live 2026-11-07: NVDA's quarter to 2021-05-02 "Apr 2021", KO's to 2026-04-03 "Mar
    2026", AAPL's to 2023-04-01 "Mar 2023", Snap-on's year to 2026-01-03 "Dec 2025"; NVDA's "2025"
    over "Jan 2026"). A TradingView period keeps its month-anchored end.
  - **Chart.** A hand-built SVG of 7 periods per page, with five grid rules and zero always on
    one, on the value axis over every column ([Value axis](#the-view)). Bar geometry and ticks match
    the gallery specimens; the hover tooltip is portalled to `.chart-terminal`.
  - **Table.** Header and body are two horizontally synced tables in one ARIA table, so the
    header row can stick to the top of `.fin-scroll`.
    - Scroll sync and the overlay thumb use direct DOM writes.
    - The table opens at the newest columns, and each period or statement switch returns there.
    - A row's cells sit 0.5 above its box (`.fin-row { position: relative; top: -0.5px }`), as
      TradingView's cells take its height in the 39 above its hidden rule: at a ratio of 2 the
      fills and rules land one device row higher than the row's whole pixels, at 1 they snap to
      them. The offset is on the row because a sticky cell's `top` is not an offset. Content hangs
      on 18px lines 9 under the cell (`.fin-table tbody .fin-row > :is(.lead, .num)`), 8.5 under the
      row. Group captions and notes stay on whole pixels, as TradingView's group titles do
      (re-measured 2026-11-08, JPM, AAOI and AAPL at 801 and 1916, ratios 1 and 2). Every period
      table shares it.
    - The frozen column's seam, once `use-synced-table-scroll.ts` marks the block `.is-scrolled`
      (the body off its oldest end), is TradingView's: a 5px strip at the column's edge, twice its
      row's height, with a `0 0 6px` `--fin-seam` shade clipped to the 20px past the edge and to
      the row. The filler cell (`.fin-fill`, 0 wide once the table scrolls) turns sticky at
      `--fin-label-column-width` and draws it as its `::after`, so the shade is even down the row
      and over its rule; the head's covers the 48 between its rules. A Statistics group caption
      spans the filler and has no seam, as TradingView's has none (re-measured 2026-11-07, AAOI
      and JPM at 801 and 1916, both themes). The row's clip is the filler's own overflow clip
      (`overflow: visible clip`; a body filler draws no rule, so its padding box is the whole
      row), which snaps to device pixels as TradingView's overflow-hidden box does; the
      `clip-path` only cuts the strip at the column's edge. A `clip-path` edge on a row 0.5 off
      whole pixels would blend two rows' strips on the rule between them at a ratio of 1.
    - The expand chevron hangs 1px above the label's line on a YoY row (+7.5 from the row, as
      TradingView's `align-self: flex-start; margin-top: 8px`) and 0.5 on a 40px row, where
      TradingView centres it in the 39 above the rule (+8; JPM, re-measured 2026-11-08).
    - Body controls carry `scroll-margin-top` of the header's height (`--fin-table-head-height`)
      plus the 2px focus ring, so focus never lands under the pinned header (WCAG 2.4.11).
      `scroll-padding-top` on `.fin-scroll` is the wrong tool: it counts the header's own period
      links as covered, and focusing one scrolls the table to the top.
    - A period-cell control that takes keyboard focus (`:focus-visible`) under the frozen label
      column scrolls the table sideways until it clears the column plus the 2px ring (WCAG
      2.4.11). A `focusin` handler in `hooks/use-synced-table-scroll.ts` writes the body's
      `scrollLeft` and syncs the header at once.
      - CSS cannot do this in Chromium. Its focus scroll moves an element sideways only when none
        of it is inside the scrollport (with `scroll-padding`, the padded region), and the label
        cell covers the first 370px. `scroll-margin-left` only widens the box it tests, and
        `scroll-padding-left` leaves a link with any part past the column where it is.
      - Chromium's focus scroll runs before `focusin` and can move the header, which the body
        follows only on the header's next scroll event. The handler therefore starts from the
        target container's `scrollLeft`.
      - Pointer focus is left alone: a link that moves between press and release loses the click.
- **Statistics tab** (`statistics-tab.tsx`, `statistics-table.tsx`,
  `statistics-definition-sheet.tsx`, `lib/statistics-view-model.ts`, `lib/statistics/`,
  `lib/statistics-definitions.ts`).
  - Six groups: Key stats, Valuation, Profitability, Liquidity, Solvency and Per share ratios.
    - An SEC table has 37 rows in Annual and 34 in Quarterly; the three TradingView Current-only
      rows are Annual only.
    - With the quote document ready it adds the six forward rows: 43 and 40
      ([Forward rows](#forward-rows)).
    - Every row stays visible, all-"—" rows included. Cells carry no unit.
  - Annual and Quarterly period columns, then Current over its price date
    ([Ratio data](#ratio-data)). The table opens at the newest columns.
  - Note rows under the header, in the frozen column: the guard notes on an SEC table (a
    TradingView table has none). A long note wraps there (the row grows from 32 to 50), never
    ellipsed.
  - The chart pages P/E and P/CF, 7 periods per page, Current excluded, with a unit-less tooltip.
  - The table shares Statements' split head and body through `hooks/use-synced-table-scroll.ts`.
  - Show definition at rest takes no space (`.fin-define` width 0, still focusable), so the label
    (`.fin-term-label`, ellipsis) has the whole column; it is revealed 22 wide, 2 after the label,
    on row hover under `@media (min-width: 768px) and (any-hover: hover)`, always under
    `(min-width: 768px) and (hover: none)`, and on `:focus-visible` or `aria-expanded` at every
    width: TradingView's rules, which test the window. A pointer therefore reaches the button by
    hovering its row.
  - Show definition: a help button on each label opens the definition sheet over the right half of
    the view (full width at ≤950), below the header, with no scrim. Close, or an Esc no other
    control took, dismisses it; focus returns to the row's button only when it was inside the
    sheet. Focus that lands on a control hidden under the sheet closes it. The texts are ours,
    written from the formulas.
  - A company without SEC statements gets a TradingView table, whose period dates are the
    month-anchored period ends; with neither source the tab shows
    "No financial statements are available for this company."
- **Overview tab** (`overview-tab.tsx`, `components/overview/`, `lib/overview-view-model.ts`,
  `lib/overview/`). Sections in TradingView's order: Key facts; Valuation (Ownership, Capital
  structure, the Summary donut, Valuation ratios); Growth and Profitability (Performance, Revenue to
  profit conversion); Segment revenue; Earnings (Revenue and EPS dot plots); Dividends (the summary
  and history, or the non-payer quiet card); Financial health (Debt level and coverage, Financial
  position analysis).
  - Cards with an Annual/Quarterly toggle default to Annual, the two Earnings cards too, as every
    TradingView card opens logged out (AAOI and KO, 2026-11-06; tv-08 showed a stored Quarterly).
    A mode without data is disabled, and the card shows the other.
  - **Revenue to profit conversion** draws eight steps, or TradingView's five where it does:
    Revenue, COGS, Gross profit, Expenses & adjustments (Net income − Gross profit, a `delta`
    step) and Net income, from `foldRevenueConversionSteps(model.steps)`. The tooltip and the
    accessible name read the same steps.
    - `RevenueConversionCard` reads `useRevenueConversionFold(cardRef)`: a ResizeObserver on the
      card's `.fin-view` feeds `isRevenueConversionFolded` (`lib/overview/overview-sec.ts`) in a
      layout effect, so the first paint already has the right columns, and a resize renders only
      when the answer flips.
    - A desktop window follows TradingView's in-chart rule, read from its stylesheet on
      2026-10-24: a container query on its analysis area (`content-container`, the same box as
      `.fin-view`), five under 548px and at 958–1213, eight at 548–957 and from 1214. A phone
      window (≤767) keeps the phone page's window rule, five at 567 or less
      (`FOLDED_REVENUE_CONVERSION_MAX_WINDOW_WIDTH`).
    - TradingView renders both variants and hides one with CSS; ours builds one chart, so the
      hover state, the label measuring and the accessible name exist once.
  - **Earnings cards.**
    - Quarterly: the scan document's four newest reported quarters and the next one. With the quote
      document every reported quarter has its report Date; without it only the latest reported and
      the upcoming quarter do.
    - Annual: the quote document's four newest reported fiscal years and the next forecast year,
      under TradingView's labels. Dates come from the annual report dates, and the forecast year's
      from `earnings_release_next_trading_date_fy`.
    - Annual is disabled while the quote document is pending, unavailable or absent, when no year
      is reported, or when its currency differs from the scan document's. No card waits for the
      quote document.
    - The accessible name is `${title}, ${mode}, actual against estimate`. The EPS card's "Next:"
      meta is the same in both modes.
  - A card with no source shows the unavailable line under its head; when no card of a section has
    a source the section shows one line. While a card is loading its section shows the Partial
    skeleton.
  - Key facts' head carries "Price as of {date}" for a lake-settled price (`KeyFactsModel.priceDateLabel`).
  - **Profile** (`lib/overview/overview-profile.ts`, `components/overview/key-facts.tsx`,
    `components/overview/company-about.tsx`). Founded, CEO, Website and About come from the quote
    document's `profile` block through `readQuoteProfileState`. The profile is its own Overview
    field (`OverviewModel.profile`), not part of `keyFacts`, so the rest of Key facts renders while
    it loads. The grid itself still needs the TradingView scan card.
    - Founded is slot 5, CEO slot 7 and Website slot 8, TradingView's order. CEO prints as sent
      ("Chih Hsiang Lin"). CEO and Website wrap in their column (`.fin-fact-value.is-text`).
    - Website is one link to the stored URL in a new tab (`rel="noopener noreferrer"`), printing
      the host (`readWebsiteHost`) with the 18px external glyph inside the link.
    - About is collapsed to three lines by height (max-height 72px, no ellipsis). "Show more" is a
      button with `aria-expanded` and `aria-controls` at the end of line 3; expanded, the whole text
      shows and "Show less" sits 8px under it. The button is not rendered when the text fits, which
      a `ResizeObserver` measures. Key facts is keyed by symbol, so a new company opens collapsed.
      Its width is TradingView's by analysis area, `@container fin-view` steps on
      `.fin-about:not(.is-fund)`: the content's width under 958, then 632, 592 (1214), 664 (1374),
      828 (1854) and 1148 (2494). A fund's description keeps 664 (its own steps are G3p's).
    - States: ready prints each value, and "—" for a field the document does not send. Loading
      draws a 120 × 20 skeleton per slot and three About lines (100%, 96.39% and 63.25% of the
      About's width). `not-stored-yet` prints "Not
      available yet" in each slot and under About, `source-unavailable` "Not available right now".
  - **Segment revenue** (`lib/overview/overview-segments.ts`,
    `components/overview/segment-revenue-section.tsx`). Two donut cards, "By source/business" and
    "By country", from `readQuoteSegmentsState`, each with the meta "Period: <year>".
    - Only the newest period of the breakdown counts. The arcs are its values above zero, largest
      first, coloured by that rank (`viz-series-1`, 2, …), from 12 o'clock clockwise. Each arc is
      its exact share of the positive sum, with no minimum arc, no track and no centre text, 160px
      with a 24px ring. The chip legend lists exactly the drawn segments, in donut order.
    - The tooltip and the accessible name print the value, the currency and TradingView's percent:
      the value over the sum of every value of the period, negatives included, up to two decimals
      with trailing zeros dropped (`formatSegmentPercent`: "43%", "39.9%"). JPM's Commercial &
      Investment Bank reads 43% on a 42.27% arc.
    - A breakdown that is not `ok`, or whose newest period has no value above zero, shows its card
      line ("Revenue by source isn't in this company's TradingView figures."). With both cards in
      that state the section shows one line, "Segment revenue isn't in this company's TradingView
      figures.", and no chevron.
    - The block loading draws the section's donut skeleton; `not-stored-yet` reads "Segment revenue
      isn't available for this company yet."; `source-unavailable` reads "TradingView data isn't
      available for this company right now."
  - Key-fact links and section chevrons open only built tabs. "Dividend yield (indicated)" links to
    Dividends. The Earnings and Dividends section titles carry a chevron to their tab when their
    TradingView cards are ready, and Segment revenue to Segments while either card is ready.
  - A non-payer's quiet card and the Dividends tab share one sentence (`describeDividendNonPayer`),
    bounded by TradingView's annual history: "AAOI paid no dividends in fiscal years 2013 to 2025
    and has not announced one." Without a dividend-per-share value in that history: "AAOI has not
    announced a dividend."
- **Earnings tab** (`earnings-tab.tsx`, `earnings-metric-block.tsx`, `earnings-tab-skeleton.tsx`,
  `lib/earnings-view-model.ts`).
  - **Key facts** (`tab-key-facts.tsx`): Next report date, Report period ("Q3 2026"), EPS estimate
    and Revenue estimate. All four come from the scan document's next date and its first forecast
    quarter.
  - **Next report date**, as TradingView prints it:
    - It is marked from the quote document's `publicationType`: 10 (not confirmed) prints "≈ "
      before the date, spoken "approximately"; 11 adds a sun glyph (before the open); 12 a moon
      (after the close); 13 no mark.
    - The sun or moon is an 18px glyph 4px after the date, on the date's line: `display: inline`
      overrides the base layer's block svg. A screen reader hears ", before market open" or
      ", after market close" after the date.
    - The marks show only when the quote document's next date is the same instant as the scan
      document's.
    - Under 7 calendar days away the value prints relative and in the negative ink: "Today",
      "Tomorrow", "In N days". Days count from New York's date now to the report's UTC day.
  - **Blocks.** Two, EPS (adjusted) and Revenue. Each has its own Annual | Quarterly segment, its
    own page and a chart over its table. The tab opens both on Annual.
    - The view holds each metric's mode (`earningsPeriods` in `financials-view.tsx`, passed down
      as `EarningsPeriodControl`), not the block, so a switch made in a loading frame (States
      below) is kept. A tab change or a new symbol resets both to Annual.
    - Quarterly: the scan document's every reported quarter and the next 4 forecasts.
    - Annual: the quote document's every reported year and at most 4 forecast years.
    - A forecast is an unreported period with an estimate, so a company without analyst coverage
      has none.
  - **Chart.** Reported and Estimate bars, 7 periods a page, opening at the newest page. A −45°
    hatch and the FORECAST chip start at the first forecast column (`lib/forecast-zone.ts`). The
    chip is TradingView's badge box: an inline flex box 20px tall, its text a normal-height line
    centred in it, so its baseline sits 14.5 under the box top at a ratio of 1 and 14 at 2 (a
    20px line box put it at 14). Any change of the mode shown returns the chart to its newest page.
  - **Table** (`period-metrics-table.tsx`). Reported, Estimate and Surprise. It holds every column,
    opens scrolled to the newest, and returns there on a mode change. Surprise is reported less
    estimate over the estimate's magnitude, on unrounded figures, coloured as a beat or a miss
    ("0.00%" and "—" uncoloured).
  - **Tooltip.**
    - Rows: Date, Reported, Estimate, then Surprise with its percent in the beat or miss colour.
    - A reported column's Date is its report date by label. The newest reported quarter falls back
      to the scan document's own date.
    - The first forecast column's Date is the scan document's next date (Quarterly) or the quote
      document's `annualReleasedAt` (Annual). Other columns have no Date.
  - **Annual availability.**
    - Loading while the quote readiness is `loading`: the block keeps the drawn loading shape and
      its segment stays live; Quarterly renders at once. The block is `aria-busy`, and an sr-only
      status reads "Loading annual EPS (adjusted)" or "Loading annual Revenue".
    - Disabled, with the block on Quarterly, when the document is unavailable or absent, has no
      reported year, or has a null currency or one that differs from the scan document's.
    - An Annual button disabled while it has focus (the poll cap, a failed quote) hands focus to
      Quarterly, the pressed button.
  - **States.**
    - The loading frame (`earnings-tab-skeleton.tsx`), with real labels and titles. The view draws
      it while the document loads or is prepared; the tab draws it on a ready answer with
      TradingView pending.
      - The titles and segments are live, and the rest is inert. A switch made there is the
        block's mode once the figures arrive.
      - A frame that gives way (the view's to the tab's, or the tab's to the blocks) with a segment
        button focused hands focus to the same metric's button in the same place, or to the
        pressed one when that one is disabled (`useHandedSegmentFocus`). Focus outside the frame
        stays, and a frame replaced by a line or the failed card hands nothing on.
    - No scan document: one line, even with the quote ready.
    - A metric with neither mode: the title and one muted line.
- **Dividends tab** (`dividends-tab.tsx`, `dividend-payout-history.tsx`, `dividends-tab-skeleton.tsx`,
  `lib/dividends-view-model.ts`, `lib/dividends/dividend-history.ts`).
  - **Payer or non-payer** comes from TradingView, as on the Overview.
    - A non-payer gets the settled fact "No dividends" with the shared sentence, 67px below the
      scroller top, and nothing else.
    - Without the scan document the tab is one line.
  - **Top stats** (TradingView scalars): Last ex-dividend date, Last payment date, Dividend amount
    (USD) and Dividend yield TTM.
  - **Dividend history.**
    - A paged chart, annual only with no period control. Dividends per share (FY) bars and the
      Dividend yield (FY) line, 7 years a page, opening at the newest.
    - Over it, the Metrics table: Dividends per share (FY), Dividend yield (FY) % and Payout
      ratio (FY) %.
    - `resolveDividendHistory` is shared with the Overview's Dividend history card, which shows the
      newest 5 years; the tab shows every fiscal year.
    - Inputs: SEC dividends declared per share with the engine's unrounded diluted EPS; yield at
      the fiscal-year-end lake close (7-day rule); payout "—" when EPS ≤ 0. Without SEC
      statements: TradingView's annual dividends per share and EPS, with no note row on a
      depositary receipt's table.
    - The guards and their lines are the card's: per-class issuer, revision 1, quarters only, no
      tagged year, split window, and currency (yield "—").
  - **Payout history.** Ex-dividend date, Record date, Payment date, Amount (three decimals,
    "0.270") and Frequency, newest first. It lists every distribution the source holds: about
    7 years from the quote document, Yahoo's 8-year window. One source per table, decided in this
    order:
    1. The quote document loading: the head and 3 skeleton rows, so the table never flips from
       Yahoo to TradingView on one visit.
    2. A Yahoo document (the scanner splices it only while the quote does not cover the payer):
       Ex-date and Amount, with — in the other three columns, under the note "Ex-dividend dates
       and amounts from Yahoo Finance. Record and payment dates and the frequency aren't available
       from this source."
    3. The quote document's payouts, declared rows included.
    4. Yahoo loading: the skeleton rows.
    5. Otherwise the block is omitted: no title, no gap.
  - **Payout geometry** (TradingView's, re-measured 2026-11-07 on AAPL and SPY at 801 to 1916). The
    row is at least 774 wide, 604 under a 548 area (`@container fin-view (width < 548px)`) and at
    a ≤567 window; `.fin-history` scrolls sideways under it with its bar hidden. Cells hang from
    the row's top (`align-items: start`) on 18px lines: a row's date at +9, its other cells at +11,
    the other heads at +10; the head's Ex-dividend date is centred on a normal line above a 5px
    margin (+14, +14.25 at a ratio of 2) in a box one track wide
    from +20 (margin 0 −20 5px 20), so it stays whole on one line.
  - **Loading.** TradingView loading: the full loading frame. Statements or prices loading: the
    chart-and-table loading shape. Each block keeps its own loading shape while its source loads.
- **Segments tab** (`segments-tab.tsx`, `segments-tab-skeleton.tsx`,
  `charts/stacked-bar-chart.tsx`, `lib/segments-view-model.ts`, `lib/segment-series.ts`,
  `lib/stacked-bars.ts`).
  - **Model.** `buildSegmentsTabModel` reads `readQuoteSegmentsState`. Two blocks, "By source"
    (`bySource`) then "By country" (`byCountry`), each a paged stacked chart and its legend over a
    table of every fiscal year the document holds (AAOI 16 years, AAPL, KO, JPM, NVDA and TSM 20).
    Every series is a table row and a chart series; there is no hidden row.
  - **Series rules** (`lib/segment-series.ts`, shared with the Overview cards):
    - a negative value is treated as no value: not drawn, not in the axis or the tooltip, and
      "—" in the table. Zero is a value: the table prints "0.00", the stack draws nothing, the
      tooltip prints its row;
    - a label with no value `>= 0` in any year has no row, chip or colour;
    - the stored series order is kept: it is TradingView's legend order;
    - series n takes `--viz-series-((n − 1) mod 19 + 1)`, TradingView's 19-colour cycle
      (`resolveSeriesColorVar`, which returns the bare custom property the components wrap in
      `var()`).
  - **Chart.** One stacked bar per fiscal year, seven a page from the newest, each block paging on
    its own with "Earlier periods" and "Later periods" pagers (`aria-disabled` at either end).
    - Bar width is TradingView's: clamp(3, pitch − gap, 116), centred, with no inset. The column
      gap is `useColumnGap(plotBoxRef, 'stock')` (Charts, Bar spacing): by the analysis area on a
      desktop window, as TradingView's in-chart Revenue tab steps it, by the window on a phone
      window.
    - Segments stack bottom-up in series order from the zero value row, square, with one clip
      outline whose 2px radius rounds only the stack's top corners, and no 1px minimum
      (TradingView's stacks have none).
    - Seven columns or fewer: no pagers, and the columns divide the whole plot (one year is one
      116px bar centred on it), the large charts' rule (`resolveChartWindow`, below).
    - The axis spans the largest sum of a column's values above zero over every column held, so
      paging never moves it (AAOI 0–480 M by 120 M, KO 0–52 B by 13 B, JPM 0–200 B by 50 B).
    - The tooltip lists the hovered year's series that have a value, in series order, each with
      the currency, its box centred on the column 4px above the top rule. There is no Period, total
      or "—" row; a year with no value draws the band and no tooltip. The first block's tooltip
      sits 27.5px lower (box bottom at SVG y 31.0), because `ChartTooltip` keeps it inside the scroller, as on every
      tab's first chart.
    - The chart's accessible name is "By source revenue, stacked by segment, 2019 to 2025", or
      "…, 2025" for one year (`describeStackedPeriodRange`).
  - **Table.** The period-metrics table, named "Revenue by source" or "Revenue by country", with
    static year cells (no date line) and compact figures ("490.00 K", "3.00 K", "—"). It opens at
    the newest columns; a block whose number of years changes remounts at the newest.
  - **States.**
    - Loading (the quote readiness loading, or a revision-1 document refreshed while the hook
      polls): both block titles, five full-width grid rules, skeleton legend chips and the table
      frame with skeleton heads and row labels, `aria-busy`, with the sr-only status "Loading
      segments".
    - `not-stored-yet`: one line, "Segment revenue isn't available for this company yet."
    - `source-unavailable`: "TradingView data isn't available for this company right now."
    - Neither breakdown with data: "Segment revenue isn't in this company's TradingView figures."
    - One breakdown not `ok`, or with only negative values: that block's title over its line
      ("Revenue by country isn't in this company's TradingView figures."), the other block as usual.
  - Under an 898px analysis area (a desktop window) the Segments pill sits in the `•••`
    overflow menu.
- **Value axis** (`lib/scale.ts`). Every chart follows TradingView's own rule
  (`buildBoundedValueScale`, its page bundle's `getBoundingParams`): Statements, Statistics, the
  Earnings and Dividends tabs and every Overview chart, Capital structure's bar heights included.
  A percent line's axis has no zero rule, as TradingView's `considerZero: false`
  (`buildBoundedSpanScale`; the cards' net margin and dividend yield, the Dividends tab's yield):
  its lowest value, floored to half of its second digit, is the bottom rule (AAPL FY2020–FY2025:
  0.35 … 0.75% by 0.1), and percent rules print at the decimals the rules need
  (`formatPercentTicks`).
  - Five rules, four bands. The step is the coarsest of four candidates that leaves less than 15%
    of the axis unused: one significant digit, half steps, two significant digits, half of the
    second digit. When none does, the finest stands.
  - With no finite value in any column a chart draws no value labels and its rules cross the
    whole plot, as TradingView's (its logged-out AAOI Statistics chart, every value locked or
    null). A page with no values whose other columns have some keeps their axis.
  - Zero is always on a rule.
  - With mixed signs, the four bands are split by the larger side's share of the range.
  - The axis is computed over every column the chart holds, not per page, so paging never moves
    it, and a page with no values keeps the axis of the periods around it. AAOI Annual EPS reads
    12 / 8 / 4 / 0 / −4, as on TradingView.
  - Measured 2026-10-11 on TradingView's logged-out pages: it reproduces all 112 axes TradingView
    drew on the Statements, Statistics and Overview pages of AAOI, AAPL, KO and NVDA (102
    distinct; the Phase 2/3 rule matched 60 of the 112), Capital structure's bar heights, and
    MRNA's quarterly cash flow (−1.60 B … 1.60 B) and income statement (−2.00 B … 2.00 B), both
    set by the oldest of eight quarters. `tests/fixtures/financials/tradingview-value-axes.json`
    holds the 86 distinct Statements, Statistics and card axes, MRNA's two charts and the Capital
    structure heights, read by `tests/financials-bounded-scale.test.mts`; the 16 Overview Earnings
    dot-plot axes are not in it (AAOI's are pinned in the same file).
    `tests/financials-chart-axes-ui.test.mts` renders the components: every page of a grouped
    chart on one axis, an empty page keeping it, the card and waterfall labels.
- **Charts** (`components/charts/`): hand-built SVG primitives with one tooltip portal into
  `.chart-terminal`, shared axes, legends and hover hooks.
  - The primitives:
    - the large grouped bars (Statements, Statistics, and Earnings with its forecast hatch);
    - card bars and lines on two axes, also the Dividends tab's large paged chart;
    - the two waterfalls (Revenue to profit with a hatched negative subtotal; Capital structure
      with no axis);
    - the stacked bars (Segments);
    - the donuts (segments and rings) and the earnings dot plot. `DonutChart` takes `hasTrack` and
      `minArcShare` (the Segment revenue cards draw no track and no minimum arc) and an optional
      centre text.
  - **Axis columns** (`components/charts/use-axis-width.ts`). `useAxisWidth` sizes a y label
    column from the labels as rendered: the widest `<text>` under the axis group by
    `getComputedTextLength`, tabular figures and tracking included, rounded up to a layout unit
    (`ceilToLayoutUnit` in `lib/column-layout.ts`: a 64th of a device pixel, as Chromium sizes
    TradingView's max-content column; "−76%" 32.828125, not 32.9), measured again once the fonts
    load and when the pixel ratio changes. The fund series chart (`fund-series-section.tsx`, not a
    DetailsChart) measures its first and last label and the badge text the same way and takes
    lightweight charts' width from them (`resolveFundAxisWidth`). Every chart uses it, Statements and Statistics included (TradingView
    measures its large charts the same way: "−200.00 M" is 61.09 at 12px there and here).
    `useWrappedAxisLabels` measures a category label on a hidden shallow copy of the first label's
    `<text>`, placed beside it for one pass, so it takes the same rules. Nothing measures on a
    canvas: a detached canvas has no tabular figures, and the system font's default figures are
    proportional. (TradingView's lightweight-chart canvases sit under its tabular-figures CSS, which
    Chrome's canvas text inherits from its element, so their labels are tabular too: "10" is
    15.117 there, as "00".)
    A card's y labels carry `.is-value` and track 0.4px (`--fin-axis-tracking`, TradingView's);
    every other chart text keeps `letter-spacing: normal`, so "−200.00 M" is 60.1875 and Debt level
    and coverage's plot 634.8125 at a 1566 area, TradingView's to the unit.
  - **X label insets** (`lib/chart-frame.ts`). TradingView pads an x label inside its column:
    2px a side on a card's category labels (`CATEGORY_LABEL_INSET`; the waterfall wraps at the
    pitch − 4) and 5px on a large chart's period labels (`PERIOD_LABEL_INSET`).
    `useWrappedPeriodLabels` runs `wrapMeasuredPeriodLabel` on `GroupedBarChart`'s visible labels
    (Statements, Statistics, Earnings) and on the fund Profile's Dividends chart: a label wraps at
    its space once its rendered width + 10 passes the pitch ("Q4 '24", 38.88, at a 451 area and on
    a 390 phone window; SPY's "Mar '25", 43.73, on 52.67 at an 801 window while "Jun '25", 42.52,
    stays whole), its lines 17 apart, and the SVG grows 17. Segments and the Dividends tab draw
    years, which never wrap; a card's labels have no inset and never wrap, its narrowest column
    (56.44 at a 451 area) wider than "Q2 '25" (36.03).
  - **Label baselines** (G2d). TradingView's chart labels are HTML line boxes: 16px on a card
    (11px text), 17px on a large chart (12px), a y label's starting `LABEL_BOX_RISE` (8) above its
    value row (`readLabelBoxTop`) and the x labels' at `readXLabelBoxTop` (145, `xLabelRow` less
    half a line), a wrapped line one line box lower. Chromium places the text's baseline by its
    ascent and half-leading rounded to device pixels, so `dominant-baseline: central` on a fixed
    row put a card's x labels a row low at a ratio of 1 and its y labels a device row high at 2.
    `ValueAxis` and `CategoryAxis` now set each label's alphabetic baseline at its box top plus
    `useLabelBaseline` (`components/charts/use-label-baseline.ts`): `measureLabelBaseline` lays a
    hidden HTML line box with the first label's font and the frame's `xLabelLeading` beside the
    SVG, a zero-size inline-block at its baseline, before paint, again once the fonts load and on
    a pixel ratio change. On macOS the offset is 12 on a card and 13 on a large chart at ratios 1
    and 2; SVG text on that baseline paints exactly the pixels TradingView's HTML label does (0
    pixels apart in GPU-raster Chrome and the headless shell, both ratios). The gallery's
    `text[data-label-top]` labels take the same offset in `preview.js`. Native keeps
    `readLabelRow`'s centres until G5.
  - Geometry is in `lib/chart-frame.ts`, `lib/scale.ts`, `lib/page-window.ts` (7 periods a page
    from the newest, the oldest page filled from the oldest period), `lib/forecast-zone.ts`,
    `lib/waterfall.ts`, `lib/stacked-bars.ts` and `lib/donut.ts`. Pattern and clip ids come from
    `useId()`.
  - **Pagers only past seven columns** (G2c; TradingView's filmstrip re-measured 2026-11-01).
    TradingView's `FilmstripWrapper` renders its two `scrollBtnWrapper` pagers only when
    `hasOverflow`, more columns than its seven `visibleItems`; its columns are `flex: 1 1 auto`, so
    a shorter history divides the strip (CRWV's four Statements years 4 × 356.66 from x 40 at
    1916, KO's seven Dividends years 7 × 198.63, AAOI's seven Segments slots 7 × 202.34). One
    rule in `lib/page-window.ts`, `resolveChartWindow(columnCount, pageFromNewest)`: past seven
    columns it pages by seven (`isPaged`, `slotCount` 7); seven or fewer give one page,
    `slotCount` = the column count and no pagers. `GroupedBarChart` (Statements, Statistics,
    Earnings), `BarLineChart`'s large chart (the Dividends tab) and `StackedBarChart` (Segments)
    read it; `ChartPager` takes `isPaged` and, when false, renders the `.fin-paged` frame with the
    plot alone, so the plot box takes the pagers' 2 × 36. Every web page starts at slot 0, its
    pitch the plot / `slotCount`, its bars `layoutBarColumns(plot, slotCount, …)` and its hover
    over the visible columns. A paged `GroupedBarChart` page sits on TradingView's strip instead
    (W5's last differences): `layoutPageColumns` in `lib/column-layout.ts` gives every column a
    seventh of the plot floored to a layout unit and scrolls the strip by whole device pixels, to
    its end on the newest page (the strip's snapped width less the plot's) and back a page at a
    time by the plot's `offsetWidth` (its width rounded to a whole pixel; TradingView's
    FilmstripWrapper pager adds ±`offsetWidth` to `scrollLeft`), stopping at 0; it returns the page's first column's `left` (a fraction of a
    pixel either side of the plot's edge), the `pitch` and the seven columns' `width`. The bars,
    x labels, hover band and pointer slots (`useChartHover`'s `plotLeft`), forecast hatch and
    chip, and tooltip anchor all add `left`. It reproduces TradingView's 133 measured scroll
    offsets (the earlier page of fourteen quarters scrolls 1 at 801–1916, 0.5 at a real DPR 2,
    not 0; re-measured 2026-11-06) and 952 painted bar edges (AAOI at 801–1916 and a real DPR 2). `BarLineChart`'s large
    chart and `StackedBarChart` keep the divided page (their paged TradingView charts are not
    reachable logged out). `resolveForecastZone` takes the chart's `firstSlot` (0 on the web), so
    the Earnings hatch starts on its first forecast column in a divided plot. `resolveFirstSlot`
    (a short history at the right end of seven slots) stays for the native grouped and bar-line
    charts until G5e.
  - **Chart frame** (`lib/chart-frame.ts`, G2b; TradingView's DetailsChart re-measured 2026-11-01).
    A `ChartFrame` keeps three row sets. `ruleRows` are the rules' centres (the hover band and the
    tooltip notch read them) and `gridRows` where the 1px rules are drawn: the centres of
    TradingView's rule boxes, the same on cards and large charts (7.5 / 40 / 72.5 / 105 / 137.5).
    `ChartGrid` draws each as a `<rect>` on `snapRuleBox(row, pixelRatio)`: the 1px box with each
    edge snapped half up to a device pixel, as Chromium snaps TradingView's 1px div borders, from
    the `useDevicePixelRatio` hook (rows 7 / 40 / 72 / 105 / 137 at 1, 39.5–40.5 at 2). A
    `crispEdges` `<line>` on a whole row painted two half-tone rows with GPU raster at a ratio of
    1 (system Chrome; the software-raster headless shell hid it). The loading charts pass
    `x2={null}` for a full-width rule. `valueRows` are TradingView's 129px pane from under the top rule's pixel row to
    the bottom rule's: 8 / 40.25 / 72.5 / 104.75 / 137 on `CARD_FRAME` and `LARGE_FRAME`
    (`FUND_DIVIDENDS_FRAME` is `LARGE_FRAME`), 1 … 130 on `SPLIT_FRAME`. `valueToY` and `spanValueToY` map onto
    `valueRows`, and every bar chart starts its bars on `valueToY(frame, scale, 0)`, both signs,
    with no gap. `readLabelRow` puts a y label on its value row plus `tickLabelOffset`: −0.5 on a
    card (TradingView's 13px text, 1 under the top of a 16px box that starts 8 above the row),
    0.5 on the large frame, the fund chart's too (15px text in a 17px box); the native charts centre their
    labels there, the web places each in its line box (Label baselines, above). Every large chart
    shares `LARGE_FRAME`'s label rows; the Earnings tab no longer centres its labels on the rules.
  - **Bar floor** (`buildBarPath`, `lib/scale.ts`). Every bar is at least 1px tall, TradingView's
    `height: max(h, 1px)`: an exact 0 or a rise under a pixel stands 1px on the zero row, an
    exact 0 on a top zero row hangs under it (`isZeroAtTop`), and a drop under a pixel keeps its
    lower edge on the value and rises 1px across the row, rounded below. It never returns `null`.
  - **Bar edges** (G2b's verification fixes). TradingView's bars are CSS boxes, which Chromium
    paints with each edge on a whole device pixel; an SVG path there would blend its fractional
    end rows. `buildBarPath`'s `pixelRatio` snaps the four edges with `snapToDevicePixel` (round
    half up) after the floor and the `topPadding`, and takes the radius from the snapped box;
    `layoutStackSegments` takes the same ratio for the Segments boundaries. The web's
    `GroupedBarChart`, `BarLineChart`, `WaterfallChart`, `StackedBarChart` and
    `FundDividendsChart` read it from `useDevicePixelRatio`
    (`components/charts/use-device-pixel-ratio.ts`, a `useSyncExternalStore` on a resolution media
    query, 1 on the server). Their rounded bars draw `readBarBox`, the box `buildBarPath` traces,
    as a `BarMark` (`components/charts/bar-mark.tsx`): a `<rect>` with `rx`, run past its square
    end by the radius and clipped to the box, so GPU raster covers its corners analytically as it
    does TradingView's `border-radius` boxes, where a path's curves take quantized coverage
    (W5's last differences, 2026-11-06). The waterfalls keep square paths. The native charts pass
    no ratio, keep `buildBarPath` and keep exact edges (G5). The snap
    relies on each chart's SVG starting on a whole pixel, as TradingView's panes do: the legend
    chip's 16px line (`.fin-chip`) keeps the charts under a legend there.
  - **Columns** (`lib/column-layout.ts`, G2b's second verification fixes). TradingView's columns,
    spacers and bars are flex boxes, laid out in layout units (a 64th of a device pixel) with
    Chromium's flex rounding (`line_flexer.cc`: from the last item, each takes its share of the
    free space left, rounded half away from zero; clamped items freeze and the rest flex again).
    A float layout lands an edge up to a 64th away, enough to paint a .5 edge on the other pixel.
    `layoutBarColumns(plotWidth, columnCount, seriesCount, options)` reproduces it: `'share'`
    columns (Statements, Statistics, the Dividends tab and Earnings; a paged page lays its seven on
    `layoutPageColumns`' width) start from floor(plot / n) and
    grow; `'content'` columns (the cards, the waterfalls, the fund Dividends chart) start from
    their bars' widths and shrink or grow; inside, spacer · bar · spacer per series shrinks by
    width or centres (the offset truncated). It returns each column's box, its content centre and
    its bars in px. `resolveBarColumnOptions(gap, sizing, pixelRatio, isAbutting)` and
    `resolveWaterfallColumnOptions` give the options; the unit is 64 × the pixel ratio a CSS px.
    `GroupedBarChart`, `BarLineChart`, `WaterfallChart` and `FundDividendsChart` lay their bars
    out with it; `StackedBarChart` keeps `layoutStackedBar` (not measured) and the native charts
    `layoutBarSlots` (G5). Checked against 58 TradingView charts (801–1916, a real DPR 2, KO, SPY)
    in the unit tests' captured boxes.
  - **Waterfall bars.** TradingView's waterfall boxes carry `padding-top: 1px`, so each bar is
    1px taller over its upper end (`topPadding: 1`), except a hatched subtotal and a bar with
    another stacked on it (Market cap under Debt). Its connector is a `border-top: 1px dashed` box
    from its column's content centre, `calc(100% / count)` of the plot wide
    (`readConnectorWidth`), on the border row above the level. Chromium paints that border as a
    line between the box's ends rounded to device pixels, 3 on and the gap
    `SelectBestDashGap` fits to the length, anti-aliased; `layoutDashedBorder` returns that line
    and `WaterfallChart` draws it with its `stroke-dasharray`, no `crispEdges`. A hatched subtotal
    is the plain bar plus a `div.fin-hatch` on its snapped box over the SVG (`.fin-plot` is
    positioned), with TradingView's `repeating-linear-gradient(-45deg, …)`: Chromium snaps the box
    before it samples the stripe, so each row has one crisp stripe pixel, which an SVG pattern
    could not paint. `readBarEnds` (`lib/scale.ts`) gives the bar's ends before the snap, for the
    path and the box alike.
  - **Card zero rule** (`ValueScale.boldRuleIndex`, `lib/scale.ts`). Every TradingView card
    passes `HIGHLIGHT_ZERO_LINE` (`value === 0`) to its right value axis, and its DetailsChart adds
    the rule values up in floating point: the bottom rule (0, or −step × the bands under zero
    rounded to 10 decimals by `fixComputationError`) plus the rule's index times the raw step.
    `readBoldRuleIndex` repeats that sum on `buildBoundedValueScale`'s raw step, before its
    12-digit clean-up, so the bottom zero rule is always bold and a zero rule higher up only on a
    step without float noise: AAOI's Quarterly EPS (−0.16 … 0.16, 8 × 0.01) bolds its middle rule,
    its Annual EPS (−1.20 … 1.20, 6 × 0.1 = 0.6000000000000001) does not. `DotPlotChart`, the
    `BarLineChart` cards and both waterfalls pass it to `ChartGrid` and `ValueAxis`; large charts
    pass `null`. It reproduces 74 of 74 right-axis cards of AAOI, KO, RIVN, INTC and LCID read live
    on 2026-11-06.
  - **Bar spacing.** Every bar chart reads its column gap from `useColumnGap(chartRef, rule)`
    (`hooks/use-column-gap.ts`). A ResizeObserver on the chart's `.fin-view` feeds
    `resolveColumnGap` (`lib/stacked-bars.ts`) in a layout effect, as `useRevenueConversionFold`
    does. The first paint already has the gap, and a resize renders only when it steps.
    - The rules, TradingView's in-chart view measured 2026-10-24 (DESIGN.md § Financials view,
      Layout):
      - A phone window (≤767) steps by the window: 24, 16 at ≤479.
      - On a desktop window, `'stock'` follows the analysis area by TradingView's `Breakpoint`
        list: 48 from 958, 32 at 702–957, 24 at 300–701, 16 under 300. `GroupedBarChart`,
        `BarLineChart` and `StackedBarChart` use it.
      - `'fund'` follows the area at TradingView's fund Profile container query (its
        symbol-page widths): 48 above 979, 32 at ≤979, 24 at ≤767, 16 at ≤479.
        `FundDividendsChart` uses it.
    - `resolveBarSlotOptions(gap)` turns the gap into `layoutBarSlots`' padding (half the gap) and
      `insetFloor`: 2 at 32 or 48, 1 at 24, 0 at 16. These are half TradingView's least gap
      between bars. Above the floor the inset is slot / 22 a side, TradingView's two spacers (4
      beside an 80px bar): Statistics 74.67 and Earnings 66.76 at a 1566 area, TradingView's.
    - `layoutBarSlots` keeps a bar at least 3px, TradingView's `min-width`. A group then wider
      than its column centres on it, as TradingView's flex row does.
    - The stacked bar takes the whole gap (`layoutStackedBar`).
- **Number format.** `app/procharts/lib/financial-number-format.ts`, shared with the widget bar.
  - It prints "189.90 M" with U+202F, U+2212 for minus, "0.00" under 1,000 and "+45.58%".
  - Phase 3 adds multiples ("16.77x"), percents ("94.85%") and calendar dates ("Aug 13, 2026").
  - Phase 4 adds payout amounts at three decimals (`formatPayoutAmount`: "0.270", float noise
    dropped first) and TradingView period names (`formatFiscalPeriodName`: "2026-Q3" → "Q3 2026").
  - `formatCompactCount` prints employees and shareholders as TradingView does, with trailing zeros
    dropped ("166 K", "108.9 K"). It wraps `formatCompactFigure`, whose output, and so the widget
    bar's, is unchanged.
- **Styles.** The `.fin-*` sections at the end of `app/globals.css` port the gallery's `.pc-fin-*`
  recipes. The `--fin-*` and `--viz-*` tokens on `.chart-terminal` mirror `design/tokens.css`, and
  `test:design-token-parity` asserts the mirror value for value. `--viz-series-14` to
  `--viz-series-19` complete TradingView's 19-colour segment cycle, the same in both themes.
  - Type is TradingView's (measured 2026-10-26): `--fin-font` (its body stack, SF Pro on macOS)
    with `font-feature-settings: "tnum", "lnum"` and `text-rendering: auto` on `.fin-view`,
    `.fin-header` and `.fin-tip` (the tooltip portal sits outside the view). Labels take tabular
    figures too, so the Financials block sets no `font-variant-numeric`. The app body keeps Rubik
    with `optimizeLegibility`. On Linux the stack falls to Roboto, Ubuntu or the default sans, as
    TradingView's does, so specs derive text-dependent widths from the rendered text.
  - Palette (TradingView, re-measured 2026-10-27). Both themes are TradingView's neutrals; the
    widget bar beside the view keeps the brand ladder in dark. Light ink is `#000000`, the
    segment's resting label `#464646` (`--fin-ink-soft`) on an 18px line, and the committed pill
    `#1a1a1a` with white ink. Dark is its black theme: `--fin-bg` `#000000`, ink `#b8b8b8`, muted
    `#8c8c8c`, faint `#555555`, rules `#303030` and `#464646`, fills `#222222` (TradingView's
    `--color-cold-gray-800`, `#1a1a1a` until early November; re-measured 2026-11-07) / `#2b2b2b`, the
    segment's `#464646` thumb with a black `0 0 6px` shadow, charted rows `#132042`, the quiet
    card `#131313`, the column band `#1a1a1a` at 50%, `--fin-link` `#2962ff`, a black seam and a
    `#464646` crosshair, and the estimate bars `#464646` under `#a8a8a8` marks; the committed
    pill is `#f2f2f2` with black ink. `--fin-ink-strong` (black in light, white in dark) is a
    hovered pill's ink, the segment's pressed label, a donut's centre figure (`.fin-donut-center`;
    the sunburst's centre title stays `--fin-ink` under `.fin-chart text`), the fund Dividends
    Show more button's label, and the label of a hovered or committed card toggle
    (`.fin-toggle-btn`, 14/18, as wide as its bold label through a hidden 600 copy,
    `.fin-toggle-sizer`) and fund range button (`.fin-range-btn`, a 1px border in the fill's
    colour, transparent at rest). The period tables' rows (`.fin-row`) and the payout history
    (`.fin-history-row`) hover `--fin-table-row-hover`, the page tone in dark (no band), while the
    holdings rows hover `--fin-row-hover` (`#222222`). `--fin-row-highlight-rule` (`#fff` in light,
    `#131313` in dark) rules a charted row and the row just above one, across a Statistics group
    caption too (`isBeforeCharted`, TradingView's `beforeSelected`). `--fin-edge` (`#ebebeb`,
    `#2b2b2b` in dark) is the legend's total rule and the FORECAST chip's and definition sheet's
    shadows. The define glyph (`.fin-define`) reads `--fin-define-ink` and `-ink-hover`, the fund
    About's Show more and See all holdings (`.fin-link-line`) `--fin-fund-link` (`#5b9cf6` in
    dark; See all hovers `--fin-fund-link-hover`, `#3179f5`, on `--fin-fund-link-hover-fill`, with
    no underline) and a hovered More
    menu row `--fin-overflow-hover-ink` (`#c9c9c9` in dark). The fund Home page
    (`.fin-stat-value > .fin-ext-link`) hovers `--fin-link-hover`; Key facts' Website keeps
    `--fin-link`. Every Metrics menu glyph reads the row ink. The `.fin-copy` glyph is `--fin-ink-muted`, turning
    `--fin-ink-strong` under the pointer with no fill. `--fin-tooltip-bg` is `#2b2b2b` with white
    ink in both themes, declared once in the dark block, so the chart tooltip (`.fin-tooltip`) and
    the fund series tooltip (`.fin-series-tip`) share it. The Earnings list
    (`.is-list`) reads `--fin-tooltip-list-ink` (`#dbdbdb`), native too (`FIN_COLORS`).
    `.fin-series-tip` adds `--fin-series-tip-shadow` (0 2px 4px, 20% black in light, 40% in dark),
    padding 6 12 and its date in `--fin-series-tip-date` (`#b8b8b8`) at 11/14, 4px under the value.
    The chart grid (`.fin-grid`, every card and large chart) reads `--fin-chart-grid`, `#f2f2f2`
    and `#222222` in dark, not the row rule (re-measured 2026-11-06). The letter logo
    (`.fin-logo`, the Issuer's 18px and the holdings' 24px circles) is 11/700/16 in
    `--fin-logo-ink` on `--fin-logo-bg`: white on `#ebebeb`, `#636363` on `#222222` in dark.
    Selected text paints on `--fin-selection`, `#bbd9fb` and `#143a87` in dark (re-measured
    2026-11-01; see Selection and cursor). The header's 20px circle (`FinancialsHeader`) draws the ticker's first letter, with the widget
    bar's `SymbolLogo` laid over it (absolute, transparent, its own fallback hidden), so only a
    loaded image covers the letter, as TradingView layers its logos. Key facts' Website
    (`.fin-fact-value > .fin-ext-link`) is a flex row spanning its cell, so the whole cell hovers
    it and its glyph (2px top margin) is centred on the value line; the fund Home page link is an
    inline-block with padding 2 and margin −2 that ellipsizes its own host, its glyph top-aligned
    4px under the line, and its value (`.fin-stat-value:has(> .fin-ext-link)`) lets the 2px rim
    show and take the pointer, as TradingView's do. Row rules come in two dark tones, as
    TradingView's: the statement tables and the payout history keep `--fin-rule` (`#303030`,
    TradingView's `--color-cold-gray-750` since early November; `#2b2b2b` before), and
    the fund rows (`.fin-drow`, `.fin-dtable.is-closed`, `.fin-list-row`: Returns, Top 10, the
    exposure and region lists, Holdings) take `--fin-rule-soft` (`#222222`); both are `#f2f2f2`
    in light. Key facts (`.fin-facts`, the tabs' facts included) step on `fin-view` at TradingView's
    breakpoint classes: two per row with the label 14/600/18 and the value 18/400/28 under 958,
    one per row under 548. The fund stat grids (`.fin-stats`) take TradingView's container steps:
    five per row from 1854, four from 1214, three from 958, two from 702, one under 702 (gap 20,
    the value 16/600/24).
    The block also declares TradingView's tones that later work reads (the pager, common tooltip,
    term underline, report-time and region-map tokens, `--viz-minority-interest`,
    `--viz-preferred-stock`, `--viz-summary-*`, `--viz-dividend-retained*`).
  - Chart tooltip rows are 18 tall with their label and figure lines at 16, and the unit is 11/16
    tracked 0.4px. `ChartTooltip` takes the hovered column or slot as `hoverKey`: the `.fin-tip`
    layer is keyed on it and carries `is-fading` (`fin-tip-in`, 150ms linear), so it fades in on
    first show and again on each new column, jumps without sliding and unmounts at once on leave,
    as TradingView's does; `prefers-reduced-motion` drops the animation. The donut, the sunburst
    and the Statistics "Show definition" tooltip pass no key and show at once: TradingView's pie
    tooltip has no fade.
  - Menus. The details header's Metrics menu (`.metrics-menu`) and the `•••` pill's menu
    (`.fin-overflow-menu`) keep `.toolbar-menu`'s behaviour (the ≤560 rule restated for the `•••`
    menu, focus, keys) and take TradingView's look through `--fin-menu-bg`,
    `--fin-menu-shadow` and `--fin-menu-title`: Metrics radius 10, padding 6, 24px eyebrows and
    32px rows with the open view's row in the committed pill's colours; More radius 6, padding 6 0,
    an aria-hidden "More" title and 32px rows with no committed row. The `•••` pill is committed
    while `aria-expanded` is true (and while it holds the open tab). Placement is TradingView's
    too: on a desktop window the Metrics menu opens flush under its button, its left edge 2px in
    from the button's (an `@media (min-width: 768px)` rule, so the ≤560 fixed sheet is
    untouched), and stays 6px under and right-aligned at phone width; the More menu opens flush
    under its pill at the pill's left edge.
  - The fund Profile's copy button (`.fin-copy`) is TradingView's 18 × 18 box (radius 4, no fill)
    around its 18px glyph; the focus ring draws outside it.
  - Radii are TradingView's (re-measured 2026-10-31). The frame rounds its top-right corner as
    TradingView's view container does (`0 4px 0 0`, `--radius-xs`). `.fin-view` and `.fin-header`
    both carry it, and the header overlay draws it, since the view's top 7px lies under the
    header. Under 768px both are square: the view fills the window, so the corner meets its edge
    (DESIGN.md § Shapes). The chart panes stay square. The Overview's "No dividends" quiet card
    (`.fin-quiet-card`) reads `--fin-radius-card` (12, declared once for both themes and mirrored
    by `test:design-token-parity`); with the Metrics menu's 10 and the segment thumb's 5
    (`--radius-md` − 3) it is off the 4/6/8 scale. The 34px pills read `--radius-pill`, which a
    34px box clamps to TradingView's 17.
  - A chart tooltip prints a ratio bare ("0.24"), as TradingView's does (`formatChartValue`); the
    Valuation summary's side rows keep `formatMultiple`'s "x".
  - Selection and cursor are TradingView's (re-measured 2026-11-01): its in-chart page is
    `user-select: none`, its content container `cursor: default`, its buttons keep the arrow when
    hovered and its links take the pointer. `.fin-view`, `.fin-header` (in the topbar) and `.fin-tip`
    (in `.chart-terminal`) are `user-select: none`, `.fin-scroll` is `cursor: default`, and every
    `.fin-*` button rule sets `cursor: default`; the link-like controls (`button.fin-fact-label`,
    `.fin-h2-link`, `.fin-ext-link`, `.fin-link-line`) keep `pointer`. The company About text
    (`.fin-about:not(.is-fund) .fin-about-text`) is `user-select: text`, as TradingView's
    description. The symbol search dialog is shared chrome outside the view and keeps its own.
    Under 768px the workspace section's phone block puts `.fin-view` and `.fin-header` back to
    `user-select: auto`, `.fin-scroll` to `cursor: auto` and `.fin-pill` to `pointer`, as
    TradingView's phone pages (their pills are links). The same block gives the charts
    (`.fin-chart`, except a fund's sunburst), `.fin-legend`, `.fin-table-body`, `.fin-dtable`,
    `.fin-history` and `.fin-dotted` `cursor: default`, and makes `.fin-pill`, `.fin-toggle-btn`,
    `.fin-more`, `.fin-forecast-chip`, `.fin-range-btn`, `.fin-link-line` and the holdings
    `.fin-dtable` `user-select: none`, as the phone pages (re-measured 2026-11-01 at 402).
  - Selected text paints on `--fin-selection` (`#bbd9fb`, `#143a87` in dark), TradingView's
    `::selection` fill, through `.fin-view ::selection` and `.fin-header ::selection`; the text
    keeps its ink. It is scoped to the view, so the rest of the app keeps the browser's highlight.
- **Tests.**
  - `npm run test:financials-view` covers:
    - the number format, the statement view model (with G6c's template: `readStatementTemplate`
      over `report_type` and the quote's readiness, JPM's banking rows, chart series and YoY rows,
      and the industrial fallback without banking rows), the poll plan and the Metrics gating;
    - Phase 3's engine, guards, view models and chart geometry;
    - Phase 4's page window, period metrics table, Earnings and Dividends view models and markup,
      forward rows and quote-document readers;
    - Phase 5's block readers (`financials-quote-document`: the state readers' truth table over
      readiness, block presence, `refreshing` and polling, an isolated malformed block, a null
      currency, `readWebsiteHost`), `financials-segment-series`, `financials-stacked-bars`,
      `financials-segments-view-model`, `financials-segments-ui`, `financials-profile`,
      `financials-segment-revenue` and `financials-segment-donut`;
    - G3a's readers: the revision-3 quote readers' truth table (a revision-2 document reads
      `not-stored-yet` for them and `ready` for the profile), each malformed block alone, a series
      name the app does not know ignored, the currency rule, the committed JPM and TSM blocks, the
      two latest quarters' total revenue of TSM, KO, JPM and GOOGL as TradingView's page sent them
      on 2026-10-31;
      `financials-fund-libs` the issuer listing and logo ids of the committed SPY, BND and VXX,
      `undefined` below revision 2, malformed ones failing alone.
  - **Fixtures.** The real normalizers build them (`tests/fixtures/financials/build-financials-fixtures.mts`)
    from public provider captures: AAOI (FY2014 on), AAPL, NVDA, KO, MNST, GOOGL, JPM, BRK.B, TSM,
    plus a revision-1 AAOI.
    - Every fixture carries the ticker's quote document, decoded with the scanner's frame codec,
      merged and settled as the client does, and normalized with `normalizeTradingViewQuote`. Its
      Phase 4 fields come from the 2026-10-11 capture, only the 6 revision-2 fields from the
      2026-10-12 capture and only the 89 revision-3 fields from the 2026-10-31 capture, so the
      earlier pins do not move with the newer captures. The `history` block is the 2026-10-31
      answer normalized alone: its arrays are aligned to `fiscal_period_fy_h` / `fiscal_period_fq_h`,
      which the merged values keep from the 2026-10-11 capture for the forward block, and KO, JPM,
      GOOGL and TSM reported a quarter in between (their history ends at 2026-Q3, their forward
      block at 2026-Q2). A fixture ticker without an `ok` answer in any capture fails the build.
    - The About is the ticker's text in the scanner's `tradingview-symbol-descriptions.json`, put
      in as the quote step does (`withSymbolDescription`, `aboutSource: 'symbol-description'`). The
      revision-2 capture and the descriptions capture hold length-preserving stand-ins for every
      description, never TradingView's text.
    - `aaoi-quote-revision-1` is AAOI with its quote document as a Phase 4 worker stored it: no
      `profile`, `segments` or revision-3 block and `contentRevision: 1`.
    - `aapl-yahoo-dividends` is AAPL's answer without the payout fields
      (`groups.dividends: 'absent'`), with Yahoo's document from `yahoo-dividends-aapl.json`.
    - `prices/<symbol>.json` holds Yahoo's public daily closes (the lake's basis) in the wire shape.
    - `spy`, `bnd` and `vxx` are fund answers in `buildFundReadyBody`'s shape: the fund scan row of
      `tradingview-fund-scan.json`, the fund session of `tradingview-fund-frames.json` with
      `issuer_stock_symbol` from `tradingview-fund-frames-revision-2.json` and the logo ids of
      `tradingview-fund-logos.json` (`withFundLogoIds`) and, for SPY and VXX, the 300 recorded
      sessions of `tradingview-fund-series-frames.json`.
  - **e2e.** `tests/e2e/financials.spec.ts` (the Metrics menu, the gates, Statements with KO's
    Pretax equity in earnings, the data states, Profile, the crypto button),
    `financials-statistics.spec.ts`,
    `financials-overview.spec.ts`, `financials-earnings.spec.ts`, `financials-dividends.spec.ts`,
    `financials-segments.spec.ts` and `financials-profile.spec.ts` (SPY's Overview and sortable
    Holdings, BND's 1,000 rows and cut note, VXX's note layout, the AUM and Fund Flows hover,
    keyboard and ranges, a click or tap that focuses a chart without pinning its last point, the
    sunburst tooltip on member arcs only, Escape in the identifiers popover, the view kind
    following the answer both ways, a fund pending until its
    scan document, an older scanner's fund answer). The specs from Phase 3 on pin the browser date
    (`installFinancialsFixtureClock`), because the settled close is dropped after 7 days.
  - The verification map is `.agents/skills/verify-procharting/features/financials.md`.

## Operations

- **Configuration.** The worker's variables and defaults are in `services/scanner/README.md`.
  - `SCANNER_FINANCIALS_PREWARM_COUNT=0` turns prewarming off; a negative or unreadable value
    falls back to 500.
  - Deployed before `SEC_EDGAR_USER_AGENT` is set, the worker fills TradingView documents only and
    leaves companies' CIKs unlooked-up. Once the variable is set and the scanner restarted, views
    and the viewed-stale and prewarm triggers look the CIKs up and fetch the SEC statements; no
    manual step is needed.
  - On the VM, `SEC_EDGAR_USER_AGENT` comes from `/etc/procharts/app.env`
    ([deploy-and-infra.md](deploy-and-infra.md#runtime-configuration)).
  - `SCANNER_FINANCIALS_QUOTE_ENABLED` and `SCANNER_FINANCIALS_YAHOO_ENABLED` are on unless exactly
    `0`. The VM's compose file passes both from `app.env` (empty keeps them on), and the Kubernetes
    worker ConfigMap sets both to `1`. API pods need neither: they read each source's state from
    `financials_source_status`.
- **Applying a scanner switch on the VM.** The scanner reads its variables once at start, so a
  changed value in `app.env` applies when the scanner container is recreated.
  - The next deploy recreates it, as does a deploy dispatched with the running `image_tag`: the value
    changes the compose config hash ([deploy-and-infra.md](deploy-and-infra.md#runtime-configuration)).
  - A `docker restart` keeps the old environment.
  - Run by hand, compose interpolates from the calling shell. `deploy-vm.sh` sources `app.env` with
    `set -a` and passes the Supabase runtime `.env` as `--env-file` with `SCANNER_IMAGE` and
    `SCANNER_PORT` set. A bare `docker compose up -d scanner` from an ordinary shell interpolates
    every `${…}` from that shell: the image falls back to `procharting-scanner:local`, the settings
    to their compose defaults, and `SEC_EDGAR_USER_AGENT` to empty.
- **Runbook.**
  - **Stop the websocket.** Set `SCANNER_FINANCIALS_QUOTE_ENABLED=0` and recreate the scanner. The
    status row reads `disabled`, no socket opens, no symbol description call is made, and stored
    quote documents keep being served.
  - **Hide the quote documents as well.**
    `delete from public.financials_documents where source = 'tradingview-quote';`. Earnings Annual
    is then disabled and the forward rows are absent. The payout history falls back to Yahoo for
    payers that are not depositary receipts. Founded, CEO, Website and About read "Not available
    right now", and the Segment revenue cards and the Segments tab read "TradingView data isn't
    available for this company right now." With the source still on, the next view fetches them
    again.
  - **Stop Yahoo.** Set `SCANNER_FINANCIALS_YAHOO_ENABLED=0` and recreate the scanner.
  - **Stop the fund sources.** Set `SCANNER_FINANCIALS_FUND_ENABLED=0` and recreate the scanner.
    Both fund status rows read `disabled`, no fund or chart socket opens, and stored fund documents
    keep being served. The fund scan (Key stats, Returns) is the scan request and keeps running.
  - **Fund source health** (production SQL):

    ```sql
    -- The two fund status rows: state, pause, failures, last error.
    select source, state, reason, paused_until, failures, last_error, beat_at
      from public.financials_source_status
     where source in ('tradingview-fund', 'tradingview-fund-series');
    -- Funds backing off per source, newest first.
    select source, symbol, attempts, next_attempt_at, last_error
      from public.financials_source_failures
     where source in ('tradingview-fund', 'tradingview-fund-series')
     order by next_attempt_at desc limit 50;
    -- Stored fund documents by status, and the largest.
    select source, status, count(*), max(length(document::text)) as largest_chars
      from public.financials_documents
     where source in ('tradingview-fund', 'tradingview-fund-series')
        or (source = 'tradingview' and document ->> 'kind' = 'fund-scan')
     group by 1, 2 order by 1, 2;
    -- Funds whose blocks are absent (an I7 watch: a field TradingView stopped sending).
    select entity_key, document -> 'holdings' ->> 'status' as holdings,
           document -> 'exposure' ->> 'status' as exposure
      from public.financials_documents
     where source = 'tradingview-fund' and status = 'ready'
       and 'absent' in (document -> 'holdings' ->> 'status', document -> 'exposure' ->> 'status');
    -- The fund sockets of the last day.
    select date_trunc('hour', started_at) as hour, sum(fund_sessions) as fund_sockets,
           sum(fund_symbols) as funds, sum(fund_series_sessions) as series_sockets
      from public.financials_runs
     where started_at > now() - interval '1 day'
     group by 1 order by 1;
    ```

  - **A fund protocol pause** (`fund fields absent`, `fund series absent`, or an oversized answer)
    pauses only that client for 6 h. Compare a live answer with
    `services/scanner/tests/fixtures/financials/tradingview-fund-frames.json` or
    `tradingview-fund-series-frames.json`.
  - **A protocol pause** (6 h, `console.error`) ends by itself. If it recurs, TradingView changed
    what its quote session answers: compare a live answer with
    `services/scanner/tests/fixtures/financials/tradingview-quote-frames-revision-2.json` (all 40
    fields) and append or rename fields in `tradingview-quote-fields.ts`.
  - **A session warning** (`[scanner] financials quote session: <warning>`) means a whole session
    lost a profile or segment field. Nothing pauses; the blocks read `absent` from the next
    rewrites on. Compare a live answer with the same capture and fix the field name.
  - **Symbol descriptions stopped** (`[scanner] financials symbol descriptions stopped for this
    pass: …`) is per pass and needs nothing by itself. When it repeats, or the `aboutSource` query
    below shows `quote` rising, check the endpoint by hand with one GET for a known ticker.
- **Liveness.** The data-quality audit `financials_worker_stale` opens an issue when the heartbeat
  is more than 10 minutes old ([observability.md](observability.md#durable-collection-and-incidents)).
  - It is silent when the heartbeat row does not exist (the worker was never enabled) or the table
    is missing.
  - The scanner's `/health` does not read the financials tables. A missing migration 044 shows
    only as `financials worker iteration failed` in the scanner log, and as failing
    `/financials` requests. A missing 045 shows only as the worker's once-per-probe log line.
- **Source health.** The data-quality audit `financials_source_degraded` reads
  `financials_source_status`. Its issue key is `scanner:financials-source:<source>`, venue
  `stocks`.
  - It raises an issue for a source when one of these holds, in this order:
    1. `reason = 'protocol'`. The repair detail is `quote_protocol_review`.
    2. The state is `enabled` or `paused`, `failures` is at least 3, and `last_failure_at` is
       within 24 hours and newer than `last_success_at`. The repair detail is
       `source_outage_review`. `failures` counts failures in a row, and a new leader keeps it only
       while the stored pause runs ([Restart memory](#tradingview-quote-websocket)), so an open
       issue can close at a restart and reopen after three more failures.
    3. `beat_at` is more than 10 minutes old while the worker's heartbeat is fresh. That is a
       worker from before the sources (a rollback), or a status write that keeps failing. The
       repair detail is `source_status_writer`.
  - It is silent when the table is missing, a row is missing, or the source is `disabled`.
  - Data-quality repairs nothing here; the repair detail names the operator's action.
- **Prices read.** `SCANNER_FINANCIALS_PRICES_ENABLED=0` in `app.env`, then recreating the scanner
  container as above, stops the lake read without an app deploy; the ratio tabs then show their
  price rows empty.
- **Queries:**

```sql
select coalesce((document->>'contentRevision')::int, 1) as revision, count(*)
  from public.financials_documents
 where source = 'sec-statements' and status = 'ready' group by 1;
select state, now() - beat_at as age from public.financials_worker_heartbeat;
select priority, count(*), min(requested_at) from public.financials_symbols
 where requested_at is not null group by priority order by priority;
select status, symbols_processed, sec_requests, tradingview_requests, error
  from public.financials_runs order by started_at desc limit 20;
-- The quote and Yahoo sources (migration 045).
select source, state, reason, paused_until, failures, last_success_at, last_failure_at, last_error,
       now() - beat_at as age from public.financials_source_status;
select source, count(*), min(next_attempt_at), max(attempts)
  from public.financials_source_failures group by 1;
select source, status, count(*), max(checked_at) from public.financials_documents
 where source in ('tradingview-quote', 'yahoo-dividends') group by 1, 2;
select date_trunc('hour', started_at), sum(quote_sessions), sum(quote_symbols), sum(yahoo_requests),
       sum(tradingview_requests) from public.financials_runs
 where started_at > now() - interval '2 days' group by 1 order by 1;
-- The quote's content revisions, its block statuses and where its About came from.
select coalesce((document->>'contentRevision')::int, 1) as revision, count(*)
  from public.financials_documents
 where source = 'tradingview-quote' and status = 'ready' group by 1;
select document->'profile'->>'status' as profile,
       document->'segments'->'bySource'->>'status' as by_source,
       document->'segments'->'byCountry'->>'status' as by_country, count(*)
  from public.financials_documents
 where source = 'tradingview-quote' and status = 'ready'
   and coalesce((document->>'contentRevision')::int, 1) >= 2
 group by 1, 2, 3;
select document->'profile'->>'aboutSource' as about_source, count(*)
  from public.financials_documents
 where source = 'tradingview-quote' and status = 'ready' group by 1;
```

- **Reading the block queries.** Every registry company carries the profile and both breakdowns,
  so `absent` rising across many documents means a renamed field, not the companies. A rising
  `quote` in `about_source` means the symbol description endpoint answers no text or keeps
  failing for documents that never had one stored.

- **First-deploy check.** The VM's IP had never opened `data.tradingview.com` before Phase 4. This
  check uses read-only `ssh procharts` and `psql`.
  - Within 15 minutes of the deploy:
    - the `tradingview-quote` status row reads `enabled` with a `last_success_at`;
    - some `financials_runs.quote_sessions` is above 0;
    - one viewed symbol has a ready `tradingview-quote` document.
  - The expected first-hour load is at most 2 sockets and 2 scan POSTs, plus views
    ([Convergence after deploy](#convergence-after-deploy)).
  - Run an `EXPLAIN ANALYZE` of the endpoint's status read on production. It cannot be measured
    before 045 exists there. The widened documents read measured 3.96 ms for AAPL.
- **Content revision 2 check** (the first deploy of the profile and segments blocks), read-only as
  above. Do not merge between 08:00 and 09:30 local (the daily reboot).
  - The `tradingview-quote` status row reads `content_revision` 2.
  - Within about 10 minutes of the worker idling, the documents viewed in the last 7 days are at
    revision 2 (the revision query above), and their block statuses read `ok` for nearly every
    company.
  - `aboutSource` reads `symbol-description` for nearly every revision-2 document.
  - The scanner log has no `financials quote session:` warning and no repeated `financials symbol
    descriptions stopped` line.
  - Open one company in the app: Key facts shows Founded, CEO, Website and About, and Segments
    shows both blocks.

```sql
explain analyze
select st.source, st.state, coalesce(st.paused_until > now(), false) as paused,
       st.content_revision, extract(epoch from (now() - st.beat_at)) * 1000 as age_ms,
       coalesce(f.next_attempt_at > now(), false) as backing_off,
       extract(epoch from now()) * 1000 as db_now_ms
  from (select 1) as clock
  left join public.financials_source_status as st on true
  left join public.financials_source_failures as f on f.source = st.source and f.symbol = 'AAPL';
```

## Tests

- **Scanner** (`services/scanner/tests/`):
  - `financials-company-facts` (trimmed real companyfacts under `fixtures/financials/`: AAOI,
    AAPL, MSFT, JPM, BRK, WMT, TSM, GE, META, BF, LEN, ExxonMobil Holdings, and for Phase 3 deeper
    AAOI and AAPL captures plus NVDA, KO, MNST and Alphabet, and for revision 3 Alset and Xencor;
    the golden hashes pin the statement output and the supplementary rows). Revision 5 adds Exxon
    Mobil Corp from 2023 (`xom-corp-2023-2026`) for the successor splice, and NVDA's equity
    statement counts. Revision 6 adds the banking template: the JPM fixture gained the banking
    rows' 38 concepts inside its own filing window (2024-02-16 to 2026-08-06, from the companyfacts
    body fetched 2026-11-01), its 44 earlier concepts byte for byte the same; the tests pin the row
    set against TradingView's banking tree (50, 81, 43), the map's references and ids, JPM's FY2024
    banking figures against TradingView and the 10-K, the anchor (no other fixture has banking rows,
    nor JPM without deposits, net interest income or non-interest income), the statements, periods
    and supplementary rows unchanged with the banking concepts deleted, a multi-class bank's empty
    per-share rows, a zero preferred par read as no figure (Common equity then empty in a period
    with preferred dividends and shareholders' equity in one without), the rows the concept test
    leaves empty, and the banking rows' golden hash. The cutoff's per-share guards: GOOGL's FY2020 EPS across the split the
    ledger cannot see, and AAOI's FY2023 edited into FCX's shape (a split one later 10-K shows)
    and into BALL's, ACFN's and WRB's (a count or EPS 1000 times off, alone or beside another
    filing) and PSA's (an EPS with the wrong sign, and the same with a restated net income). HEI
    from FY2016 to FY2019 (`hei-2016-2019`, trimmed to its per-share, share and net income facts)
    for a split dated at the first filing on its basis, with AAPL's fourth quarter of FY2020. A
    synthetic filer built in the test (2014 to 2024, its 10-Qs of 2021 repeating 2020 unrestated),
    with one split and with a later second one, for a split dated inside its own evidence; the
    same filer with a 10-K/A after the split repeating the old basis (no second split, and its own
    figures on the amended 10-K's basis), with a 10-K/A after the FY2020 10-K and before the split's
    first restating 10-Q (it does not date the split), and with 10-Qs repeating the old figures
    after the split's first restating filing (no second split);
  - `sec-xbrl-instance`: the parser on excerpts of NVDA's 10-Q instances for 2026-07-26 and
    2025-10-26 (`nvda-10q-instance-excerpt.xml`, `nvda-10q-2025-10-26-instance-excerpt.xml`) and
    META's for 2026-09-30 (`meta-10q-instance-excerpt.xml`, the listed class), on constructed
    FCX-, Cineverse- and ED-shaped instances, and which 10-Q a build reads next
    (`sec-submissions-nvda.json`, trimmed), for a cover that counts each class too. One build's
    reads (`collectInstanceShareCounts`): NVDA's two instances and then none, a 404 kept as an
    empty read, an instance without its own quarter's count, a failed request and a stop. The
    app's NVDA fixture reads the same two excerpts through `collectInstanceShareCounts`, the
    worker's loop;
  - `financials-closes` (the settled-close rule across both DST changes, the budget);
  - `financials-tradingview`;
  - `financials-db`;
  - `financials-endpoint`: every `sections.quote` and `sections.yahooDividends` row with its raise,
    the 202, `no-data` and 503 answers unchanged, the splice, the probe, the
    `pending ⇒ refreshing` property test (100,000 seeded samples), and a stored revision 1 or 2
    against a status row at 1 or 2, spliced as stored;
  - `financials-worker`: the probe (no source statement without 045), the status rows per beat,
    restore and the budget seed (once per process), the quote trigger after the other three, the
    run counts, the switches, and `createFinancialsWorker` with a socket replaying the capture and
    a stubbed symbol description `fetch`, so no test reaches tradingview.com; with the fund switch
    on, a fund pass replaying `tradingview-fund-frames-revision-2.json` sends one logo POST to
    `global/scan` through a stubbed `fetch` and writes the logo ids, and with it off no lookup is
    sent (G3a);
  - `financials-sources`: the canary, every `storeQuoteAnswer` row, the Yahoo cap and circuit, the
    depositary-receipt and serving-quote cases. For Phase 5: the session warnings (a warning
    session still writes every document and pauses nothing; a symbol description written into
    every profile still leaves the three warnings), a revision-1 document is due, and
    the About step (one call per written document after a beat, the stored text kept on no answer,
    the websocket text on an answer without text, the stop after 2 failures in a row or the 60 s
    budget logged once, the kill switch, a stop during a call);
  - `tradingview-symbol-logos` (G3a): the captured lookups (SPY's 503 rows, BND's 10 of 573 and
    the drawn rows' second answer, VXX's issuer), the reader's hostile rows, the request (the
    global scanner, `logoid`, the full range), the 1 s spacing, no request for no tickers, the
    1,001 limit, failures, the timeout through the body and abort;
  - `tradingview-symbol-description`: every captured answer flattens to its page's length, nested
    nodes, empty and hostile answers, `withSymbolDescription`, the request's headers, the 250 ms
    spacing, the timeout through the body, a 404 or an empty root as no text, other statuses, a
    body that is not a root and a root past the text bound as failures, abort;
  - `tradingview-quote-frames`: several frames to a message, UTF-16 lengths, a frame split across
    messages, the heartbeat, an oversized declared length;
  - Phase 6: `financials-tradingview-fund` (the fund session capture: SPY's every holding, BND cut at
    1,000 of 17,397, VXX's note, the fund scan document, the series document's 400-day flows);
    `financials-fund-sources` (the fund canary, every `storeFundAnswer` row with I7, the session
    gating, a closed session's charges, the About; G3a: the two logo lookups and the ids they
    write, a lookup with no answer keeping a stored document with logo ids, writing a first one
    without ids and writing again over one stored without them (nothing charged), a revision-1 one
    replaced, no lookup after a failed one in the pass, and a stop during the lookup writing and
    charging nothing); `financials-tradingview-fund` also pins the field
    list (the revision-2 capture asked for all 40, the 2026-10-17 one the first 39), every
    captured issuer listing, and the logo lookups replayed from `tradingview-fund-logos.json`; `financials-fund-series` (the chart socket
    replayed from `tradingview-fund-series-frames.json`: two sessions a fund, an unknown ticker
    missing, a silent fund, refused and oversized sessions, the shared spacing and own budget; the
    series store table and step); `financials-endpoint` (a fund pending until its fund scan
    document, the fund envelope, both fund section truth tables, the property test over the fund
    sections); `financials-worker` (the 046 probe, the fund restore and status rows, the fund
    trigger, the fund run counts, the 5 s spacing of a pass's two scan requests, a failed funds'
    request leaving the companies' quote step running); and in the
    Postgres suites the 046 replay, a fund pass writing its scan, fund and series documents, and
    `T-R17b`, the viewed fund trigger against `isFundDue`;
  - `tradingview-quote`: the sent sequence and field list, the two-`qsd` merge,
    `no_such_symbol`, SPY with no `qsd`, refused (30 then 60 minutes), timeout, closed, a silent
    ticker, `critical_error`, the size cap, 9 per add with remove and add, the 30 s spacing wait,
    the hourly budgets, reset on success, `restore()` and abort. The sequence test and a size-cap
    test (NYSE:B with the 129 fields, 93 of them sent) replay the revision-3 capture, and
    `no_such_symbol` the revision-2 one;
  - `financials-tradingview-quote`: the normalizer over both captures. It covers:
    - the 48 AAOI Earnings cells, 8 + 8 report dates, NVDA's labels, RIO's H labels;
    - AAPL's payouts, O monthly, TM's null payment date, MSFT's declared row;
    - the AAOI forward cells and AAPL's 37.210823;
    - the group statuses, misaligned payout arrays, determinism and golden hashes;
    - the field-list pins (the revision-3 capture asked for all 129, the revision-2 capture for
      the first 40, the 2026-10-11 capture for the first 34; no revision-3 field is a group key)
      and `groups` always holding the four Phase 4 groups;
    - revision 3: every capture company's layout, the annual release times beside their days, the
      capital structure keys (JPM's preferred stock and bank cash, KO's and O's minority
      interest), TSM's industrial and JPM's, HSBC's and TRV's mode series aligned to their labels,
      a fund's empty history, hostile layout and history inputs, and the revision-3 golden
      hashes (content revision 3 moved every hash of all three captures);
    - the AAOI profile, AAOI By source (16 years, 5 series) and By country 2015, AAPL's 13 series
      and 91 cells, the series order with negative-only labels last, JPM's negatives, NVDA's
      "2025", TSM's fractions, MFG's old years, IDCBF's gap and empty year, XOM's and ORCL's
      missing facts, SPY's document without segments;
    - hostile profile and segment inputs, and corrupt Phase 5 fields leaving every other key
      unchanged;
  - `financials-yahoo-dividends` (the parser) and `yahoo-dividends` (the URL and parameters, the
    second spelling, 429 with `Retry-After`, the 5xx charge rule, spacing, the hourly budget, the
    12 s timeout);
  - `quiet-window` (both DST changes);
  - `sec-edgar` (gate, circuit, User-Agent, multi-class, the inline 10-Qs of a submissions file and
    the instance URL);
  - `server`.

  The provider captures are in `tests/fixtures/financials/`:
  - `tradingview-quote-frames.json`: one live session on 2026-10-11 with the 34 revision-1 fields,
    every websocket message verbatim. It asks for AAOI, AAPL, NVDA, KO, TSM, GOOGL, JPM, MNST and
    BRK.B, then MSFT, O, RIO, BH and `NASDAQ:ZZZZQX` in a second add. The Postgres refresh,
    worker, Yahoo-dividends and frame suites read it. Documents normalized from it have both
    blocks `absent`, and the session warning logs harmlessly.
  - `tradingview-quote-frames-revision-2.json` (378,837 bytes): one live session on 2026-10-12 with
    all 40 fields, recorded through `TradingViewQuoteClient.fetchQuotes` with a recording socket.
    It asks for the 9 app fixture tickers, then ORCL, MFG, IDCBF, XOM, SPY, MAIN, NYSE:B and
    `NASDAQ:ZZZZQX`: 16 `ok` and one `no_such_symbol`. Every `business_description` value is a
    stand-in of the same UTF-16 length (AAOI's is the gallery's stand-in text), with each changed
    frame's `~m~<length>~m~` prefix recomputed, so the capture still decodes. No other value was
    changed, and its `provenance` says so.
  - `tradingview-quote-frames-revision-3.json` (673,581 bytes): one live session on 2026-10-31
    with all 129 fields, recorded the same way: the 9 app fixture tickers, then TRV, O, MSFT,
    HSBC, PGR, SCHW, NYSE:B, SPY and NUE, all 18 `ok`, with the same description stand-ins.
  - `tradingview-fund-frames-revision-2.json`: one live fund session on 2026-10-31 with the 40 fund
    fields for the 2026-10-17 capture's 8 tickers, each `top_holdings` cut to 12 rows and the
    descriptions stand-ins (`provenance` in the file); the app fixtures read only its
    `issuer_stock_symbol`.
  - `tradingview-fund-logos.json`: the fund step's logo lookups on 2026-10-31 for SPY, BND, VXX,
    QQQ, TLT and GLD, each request's tickers and its answer as received.
  - `tradingview-history.json` gained the five G3a columns from one scan on 2026-10-31, and
    `tradingview-metainfo.json` their types. Each row's values sit on that row's own capture
    date: where a company reported a quarter in between (TSM, KO, JPM, GOOGL) the TTM values are
    the sum of the row's four newest quarters, the sum TradingView's TTM equals on every other row
    (JPM's net revenue from the revision-3 quote capture's quarters), and KO keeps no next payment
    date (it had no upcoming ex-date then). `financials-tradingview` checks both: every TTM value
    is its four quarters' sum, and a next payment date comes with a next ex-date. TSM's TTM column
    is TradingView's before its Q3 report (EBITDA 101.93 B, diluted EPS 13.86, the gallery
    specimen's figures). `provenance` in the file has the details.
  - `tradingview-symbol-descriptions.json`: one GET per ticker on 2026-10-12 for the same 17
    tickers plus TVC:DXY, kept for its nested nodes. Status and tree shape are as sent; every text
    is a length-preserving stand-in with line breaks in place and link URLs unchanged, and each
    answer records its `flattenedLength` (KO 793, JPM 1540).
  - `yahoo-dividends-{aapl,o,tsm}.json`: the 8-year `interval=1d` window, with the price arrays
    removed.
- **Postgres suites.** Each needs an empty database of its own:
  - `financials-storage-postgres` reads `SCANNER_FINANCIALS_TEST_DATABASE_URL`. It covers 044 and
    045 applied twice, the four sources in four slots, the derived columns, the worker's state
    read, the 30-minute to 24-hour backoff, the cascade on prune, status rows across clocks and the
    run-count seed.
  - `financials-refresh-postgres` reads `SCANNER_FINANCIALS_WORKER_TEST_DATABASE_URL`.
    - It covers the provider outages (a TradingView outage over five passes, a 30-minute SEC
      outage, an unreadable ticker map), the companyfacts lag and the switch from SEC disabled to
      enabled. It also covers an `untyped` fund: 202 with no registry row, a claimed row parked as
      `none` with no request sent, then the fund view once the typespecs arrive.
    - XOM's requests: the predecessor's companyfacts with the successor's; a failed instance
      request that leaves the document written, the claim completed and one source failure; the
      10-Q instance of the uncounted quarter read at the next rebuild, once; and neither instance
      nor bodies for an up-to-date filer
      (`sec-submissions-xom-holdings.json`).
    - T-R1 to T-R18 cover the quote and Yahoo steps: a normal pass, a refused socket and the busy
      loop, a normalizer failure, the protocol canary, the quote switched off, earnings day, a stop
      mid-session, the quiet window, a poison ticker, the four Yahoo relevance cases, a
      depositary receipt, the budget, the spacing, the trigger's parity with `isQuoteDue`, and a
      prewarm claim. T-R17 covers a viewed document one revision below the writer's.
    - T-R19: a viewed revision-1 document is served while `refreshing`, then refetched to revision
      2 in one pass. T-R20: a symbol description call with no answer keeps the stored text, and an
      answer without text writes the websocket's.
    - Seven of them run again with the real clients over a stub socket and a stubbed `fetch`.

  CI's scanner job creates both.
- **App.**
  - `npm run test:financials-route` and `npm run test:financials-view`, both in the admin-security
    list.
  - The route suite runs Phase 4 bodies through the d89f965f validators, copied verbatim into
    `tests/fixtures/financials/phase3-route-contract.mts`. It also covers an unknown section state
    (502), a malformed quote document (200), a pending quote (not fresh) and stripped Phase 4 keys
    (settled). For revision 2: a revision-2 body is a 200 and settled when not refreshing,
    `quote.segments` as a string is still a 200, and a revision-1 body with `refreshing: true` is
    never fresh.
  - Phase 6: the route takes SPY, BND and VXX fund bodies byte for byte (`T-F1`), refuses a fund
    section outside the four or a fund scan that is not one (`T-F2`), never serves a pending fund
    section fresh (`T-F3`) or a pre-Phase-6 fund body (`T-F4`), and never serves a copy cached
    under the old contract key. `financials-fund-libs` and `financials-fund-profile-ui` cover the
    pure libraries (labels, regions, exposure and sunburst, holdings sort, the series geometry
    against TradingView's measured ticks) and the Profile's markup on the three fixtures;
    `financials-poll` the fund sections and a fund answer without its scan document.
  - The e2e specs are listed under [The view](#the-view).
  - `npm run test:mcp-financials` (`tests/mcp-financials.test.mts`): `get_financials` against a
    mocked route (200, 202, 304, 401, 429, 502, 503, stale), the source rule on the TSM, BRK.B,
    AAOI and AAPL fixtures (every section of TSM, SPY and VXX answers `source-not-offered`),
    `omittedRows` equal to the screen's badged rows, values equal to the builders (the Overview
    cards against `buildOverviewModel` for AAOI, AAPL, KO, JPM and BRK.B in both modes, the
    Dividends table against `buildDividendsTabModel` for AAPL and KO), the listing gate and both
    protocol scopes. The G3a guard fills every new TradingView field with a sentinel (all 40
    history names in both periods, including those the company was not sent, and all 6 capital
    structure keys) and finds none in any statements, statistics, overview or dividends answer of
    AAPL, JPM and BRK.B, or in SPY's fund answers. JPM's statements are its banking rows, the same
    answer for every `report_type` and with the quote pending.
- **data-quality.** `scanner-audit` and `scanner-audit-postgres` cover `financials_worker_stale`
  and `financials_source_degraded`: each of its three rules, and silence without the table, without
  a row, and for a `disabled` source.
- **Migrations.** `infra/supabase/tests/044_company_financials.test.sql`,
  `045_financials_quote_sources.test.sql` and `046_financials_fund_sources.test.sql`. `scripts/tests/supabase-migrations.test.sh` runs each in
  a database of its own, because both migrations commit their tables. That script runs in CI's
  `market-data` job, which runs on a change under `infra/supabase/` or `scripts/`. The 045 test
  checks:
  - the constraint's oid survives two replays;
  - the constraint text;
  - exactly 6 check violations;
  - the cascade, the run-column defaults, RLS and grants.

Open items are in `todo.md`, "Financials".
