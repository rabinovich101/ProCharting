# Financials (SEC statements and TradingView history)

How company financials reach the app. The scanner's financials worker fetches SEC companyfacts and
TradingView's statement history and stores one document per entity and source. The scanner serves
them on `GET /financials`. The app's `GET /api/financials` puts an account check, per-account limits
and a cache in front, and adds the lake closes the ratio tabs need ([Ratio data](#ratio-data)). The
Financials view in the chart workspace reads it ([The view](#the-view)). Its design is
`design/DESIGN.md` § Financials view. Phase 2 built the shell and the Statements tab, Phase 3 the
Overview and Statistics tabs; the other tabs come in the later phases listed in `todo.md`.

## Data path

```
SEC: ticker map, submissions, companyfacts ──┐
TradingView america/scan history columns ────┴─> financials worker (scanner leader only)
  -> financials_* tables (migration 044)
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
  - The normalizers, `concept-map.ts`, `period-derivation.ts` and `tradingview-fields.ts`.
- The wire contract is `app/procharts/types/financials.ts` (`FinancialsResponse`: Ready, Pending or
  Unavailable). `services/scanner/src/financials-endpoint.ts` mirrors those types, because the
  scanner image does not contain the app.

## Sources per section

Each table or chart in the view has one source. A row from any other source carries the "TV" badge
(`design/DESIGN.md` § Financials view, Row sources). The worker stores the SEC statements document
and the TradingView document today. The other sources come with the phase that needs them.

| Surface | Source | Stored today | Rows that differ, and their treatment |
| --- | --- | --- | --- |
| Statements (10-K/10-Q filers) | SEC companyfacts | Yes | Per-share rows of multi-class issuers (BRK.A/B, GOOG/L): TradingView per class, badged. The response flags these issuers with `multiClassIssuer`, and their SEC document leaves the per-share and share-count rows empty |
| Statements (20-F, ADR, OTC, no CIK) | TradingView headline history | Yes | A "USD · per ADR" note row for ADRs |
| Statistics (10-K/10-Q filers), the Current column included | Computed in the browser: SEC statements, SEC share counts (`supplementaryRows`), lake closes (`prices`) | Inputs | Free float, Number of employees, Number of shareholders: Current only, from the stored TradingView scalars, badged; history shows —. Multi-class issuers: P/E and the weighted per-share rows on TradingView's per-class figures, badged. The six forward rows need per-year consensus estimates from the websocket |
| Statistics (20-F, ADR, OTC, no CIK) | Computed: TradingView headline history and scalars, lake closes | Inputs | Only the rows that history supports; Current-only rows show — in history; no badges; the "USD · per ADR" note row for ADRs |
| Overview: Key facts, Ownership, Capital structure, Valuation summary, Earnings, Dividend summary | TradingView, price values re-priced at the settled close | Scalars and quarterly estimates | The Earnings cards' Annual toggle needs annual estimates from the websocket |
| Overview: Valuation ratios, Performance, Revenue to profit conversion, Dividend history, Financial health | SEC, plus lake closes for ratios | Yes | A company without SEC statements gets Valuation ratios, Performance, Dividend history and Debt level from TradingView history; the other two cards show the unavailable line |
| Overview and tab: Segment revenue | SEC 10-K segment XBRL | No | — |
| Earnings tab | TradingView (`earnings_fq_h`, `revenues_fq_h`) | Yes | Annual estimates and later years: websocket. EPS is adjusted, on a consensus basis, titled "EPS (adjusted)". It differs from Statements' GAAP EPS by design |
| Dividends tab: top stats | TradingView scalars | Yes | — |
| Dividends tab: FY chart and Metrics table | SEC dividends declared per share, SEC EPS, lake closes | No | — |
| Dividends tab: payout history | Websocket, else Yahoo events (ex-date and amount only) | No | — |
| Fund Profile | TradingView scanner scalars | No | Holdings, exposure, region, dividend history, AUM and flow history: websocket |

Decisions behind the table:

- **TradingView quote websocket: approved.** It will be a leader-only adapter in the scanner worker,
  built in Phase 4 (Earnings and Dividends) and Phase 6 (fund view). It is an unofficial protocol.
- **Yahoo dividend fallback.** Payout history falls back to Yahoo corporate events (ex-date and
  amount) when the websocket is unavailable.
- **Entry point: Metrics.** The details-header grid button becomes Metrics, as on TradingView, and
  replaces that button's Advanced view action. Advanced view stays on the watchlist header.

## Identity

One stock has four spellings (`identity.ts`):

| Spelling | Example | Used by |
| --- | --- | --- |
| Chart key | `STOCK:BRK-B` | The app route's `?symbol=`. Only the `STOCK:` form is a stock: a bare key belongs to another venue (`AAPL` is Binance spot) |
| Directory key | `BRK.B` | `symbol_directory.symbol` and every financials table; `toFinancialsSymbol` turns a dash class share into it and rejects anything that cannot be one |
| SEC ticker | `BRK-B` | `company_tickers_exchange.json` (`toSecTicker`) |
| TradingView ticker | `NYSE:BRK.B` | The scanner request (`toTradingViewTicker`; TradingView accepts the dot form) |

- **View kind** comes from the directory row (`resolveFinancialsViewKind` in `financials-db.ts`):
  - `fund` for ETFs, mutual funds and ETNs. This is `isFundListing`, TradingView's own ETF rule, the
    same one `app/procharts/lib/asset-performance.ts` uses.
  - `company` for stocks, depositary receipts and other funds (closed-end funds file statements).
  - `none` for anything else, which `/financials` answers as `unsupported-instrument`.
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
- **`sec-identity.ts`** holds `toHyphenClassShare` and `findSecCik`, the parser for EDGAR's entity
  search. `app/api/stocks/stock-events.ts` imports and re-exports both. The worker resolves CIKs
  from the ticker map, not from entity search.

## SEC statements

`normalizeCompanyFacts` (`normalize-company-facts.ts`) turns one companyfacts body into a
`SecStatementsDocument`. The output is deterministic for a given body (fixed row, period and concept
order, no clock), so the worker can compare hashes.

- It returns `null` when the filer has no us-gaap statement facts in 10-K or 10-Q filings. That
  covers 20-F and IFRS filers such as TSM, and funds. The worker stores `null` as an `empty`
  document.
- **Forms.** Only 10-K, 10-Q, their amendments and transition reports count. A proxy statement or an
  S-1 may repeat a figure, but it is not the filer's statement.
- **Periods.** A period is the `(start, end)` of a fact, never the filing's `fy`/`fp`. When several
  filings carry the same concept and period, the latest filed wins, so amendments and restated
  comparatives replace what they correct.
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
  periods the new filings do not repeat.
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
    - A filer whose 10-Qs show the count only in the equity statement has no quarterly value
      ([Known limits](#known-limits-of-the-ratio-tabs)).
  - `dividends-per-share-declared`: `CommonStockDividendsPerShareDeclared`, else
    `CommonStockDividendsPerShareCashPaid`; reported periods only.

  They are built with the statement rows' slots and splits but kept out of the row list, so they
  never vote in the fiscal calendar, split detection or Statements. Both rows are all null for a
  multi-class issuer.
- **Golden test** (`sec-statements-golden.json`). For every companyfacts fixture it pins two
  hashes, as the revision 2 normalizer gave them: `periods`, `statements` and `sharesOutstanding`,
  and `supplementaryRows`. Revision 3 lists its expected diffs: the fixtures that tag
  `EquitySecuritiesFvNi` beside `DebtSecuritiesCurrent` (Alset, NVDA, Xencor) differ in cash and
  short-term investments, other current assets and net debt. Without that concept they give the
  revision 2 hash.
- **Content revision.** `SEC_STATEMENTS_CONTENT_REVISION` (3) is stamped on each document. It marks
  optional fields: an older document stays valid, and the worker downloads companyfacts once more at
  the next refresh of a ready document below it ([One pass](#worker)). A schema bump would have made
  every document read as missing and rotated the app cache.
  - 2 added `supplementaryRows`.
  - 3 adds no field. It rebuilds the stored documents for the short-term-investments change above.

### Known limits

Measured against TradingView's fiscal-year history for 24 filers (revenue, net income, total
assets, total debt and free cash flow, five years each):

- **Successor CIKs.** SEC's ticker map can move a ticker to a new holding company before its
  history does. XOM points at ExxonMobil Holdings Corp (CIK 0002115436), which has filed one 10-Q,
  while the history is under CIK 0000034088. That document has quarters and no fiscal year, so
  `statementSource` is `tradingview` until a predecessor-CIK mapping exists.
- **Company-extension concepts.** Figures a filer tags only in its own namespace are not in
  companyfacts. Debt is where it shows:
  - BRK's and JPM's long-term debt, so their total and net debt are `null`;
  - AAOI's bank loans and convertible notes;
  - Realty Income's (O) term loans and credit facility;
  - LEN's senior notes until FY2024.

  Those rows are under-counted or `null`.
- **Equity securities without a debt line.** `EquitySecuritiesFvNi` is read only beside
  `DebtSecuritiesCurrent`. In SEC frames at 2026-06-30, 157 filers tag it with no short-term
  investment concept the map reads. They are not audited against TradingView, so their equity
  securities stay out of cash and short-term investments. The same holds when the two concepts come
  from different filings (Alset 2022). A filer that tags one amount under both concepts in one
  filing is counted twice. LGHL does this (11,104,047 at 2022-12-31), but it files 20-F and is never
  read.
- **Free cash flow without capex.** Free cash flow needs a capex concept, so it is `null` for a
  filer that tags none (JPM, VKTX and most pre-revenue biotechs). TradingView shows operating cash
  flow there.
- **Bank revenue.** For JPM, Total revenue comes from the concept JPM tags, which is net revenue.
  TradingView's `total_revenue` is gross.
- **Restatements.**
  - Because the latest filing wins, older years show restated figures after a restatement (GE's
    spin-offs). TradingView often keeps the originally reported ones.
  - A restated year's derived quarters can be as first filed (GE 2019 Q4 capex −1,638M, META 2022
    Q4 capex −9,043M), so its four quarters need not add up to the restated year.
  - A 10-K that restates comparatives in its own year (a disposal closing in Q4) is not detected.
    That year's Q4 is the new-basis year minus the old-basis nine months until the next year's Q3
    10-Q restates the nine months.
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

## Storage (migration 044)

All five tables have RLS on and are granted to `service_role` only. No browser session reaches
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
  - SEC documents are keyed by CIK, so GOOG and GOOGL share one. TradingView documents are keyed by
    symbol.
  - `status = 'empty'` is a settled answer: the source has nothing for this entity, so it is not
    refetched every pass.
  - `content_hash` is the SHA-256 of the exact JSON text written. `checked_at` moves on every
    confirmation; `fetched_at` and `content_hash` move only when the content changes.
- **`financials_runs`**: one row per worker pass that claimed work, kept 30 days.
- **`financials_worker_heartbeat`**: one row, rewritten on every loop iteration. Its state is
  `working`, `idle`, `quiet-window` or `sec-disabled`.

Liveness is the heartbeat, not the runs table: a healthy worker with nothing due writes no runs.
Every time comparison in `financials-db.ts` uses the database clock, so the API process, the
worker and the prune agree on leases, backoffs and view stamps.

`FINANCIALS_SCHEMA_VERSION` is stored per document, and a document in another version reads as
missing:

- the view answers 202, or ready without that document, and raises a priority-0 rebuild;
- the viewed-stale and prewarm triggers raise it too;
- the SEC rebuild downloads companyfacts even though the accession is unchanged.

The app route rejects a response whose documents carry another version, and its cache key carries
the version.

## Worker

`FinancialsWorker` (`financials-worker.ts`, `financials-refresh.ts`) runs on the scanner leader only.
Unlike the other workers it is opt-in: `SCANNER_FINANCIALS_WORKER_ENABLED=1`. The service default is
off, so an API pod or a local run never calls SEC or TradingView unasked. The VM's compose file
defaults it to `1`, so a VM deploy starts ingestion
([deploy-and-infra.md](deploy-and-infra.md#runtime-configuration)).

Each loop iteration:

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
| 0 | A view (`GET /financials`) | A document the view needs is missing or was last confirmed more than 24 h ago |
| 1 | Earnings trigger | The company reported since TradingView was last asked. For a stock that is `scanner_fundamentals.earnings_date`; for anything else, the release date its stored TradingView document announced |
| 2 | Viewed-stale trigger | Viewed in the last 7 days, and its TradingView document is missing, in another schema version or unconfirmed for 24 h. While SEC is enabled, the same for a company's SEC document, and a company whose CIK was never looked up |
| 3 | Prewarm trigger | One of the `SCANNER_FINANCIALS_PREWARM_COUNT` (500) largest directory stocks and depositary receipts by market cap, excluding preferred, ETF and fund typespecs, with no TradingView document in the current schema version. While SEC is enabled, also one whose CIK was never looked up (it was prewarmed while SEC was disabled). A count of 0 prewarms nothing |

The triggers run at most every 10 minutes, and only when nothing is claimable. The earnings and
viewed-stale triggers raise only a symbol that is still in the directory with a view kind other
than `none`: a pass skips any other, so its documents would never become fresh and the trigger
would raise it again every cycle. For the same reason the viewed-stale trigger leaves SEC documents
alone while SEC is disabled.

**One pass** (`refreshFinancialsBatch`):

1. **Identity.** Exchange and view kind come from the directory; the CIK and share classes come
   from the ticker map.
2. **TradingView.** One request covers every claim.
3. **SEC.** Each distinct CIK is handled once, in claim order, through the client's gate:
   - one submissions request names the newest 10-K/10-Q;
   - companyfacts is downloaded only when that accession differs from `financials_filers`, the
     stored document has another schema version, or a ready document is below
     `SEC_STATEMENTS_CONTENT_REVISION`. An empty document stores no body, so it is never
     re-downloaded for the revision, and a filer whose companyfacts now normalize to nothing keeps
     its ready document and is retried at most at its daily refresh;
   - the accession stored with the rebuilt document is the newest filing once the document cites
     it (a period's `accession`), or once that filing is a week old
     (`SEC_COMPANY_FACTS_LAG_LIMIT_MS`). companyfacts can lag the submissions file by hours, longer
     at peak filing times. Until it catches up the previous accession stays, so the next refresh
     downloads companyfacts again instead of taking a stale document as current. The week covers a
     filing that never reaches the statements, such as a 10-K/A that only adds Part III.
4. **Settle.** Every claim is completed, released as a failure, or handed back.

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

**Retention.** Once a day the prune deletes symbol rows that meet all three conditions:

- not viewed for 90 days;
- outside the prewarm set;
- not leased.

It then deletes the documents and filer rows that no remaining symbol maps to. A CIK's document
stays while any of its share classes remains. Run rows older than 30 days are deleted at the same
time.

## Quiet window

`quiet-window.ts`: from 07:55 to 08:50 Asia/Jerusalem, computed with `Intl` in that zone so it moves
with daylight saving time.

- **Why.** VM 102 reboots at 08:00 local, and its data disk stays saturated until about 08:40
  ([deploy-and-infra.md](deploy-and-infra.md#vm-102-daily-reboot)). A pass started just before
  would be killed mid-write, or compete with the recovery.
- **Worker.** It makes no upstream calls in the window and beats at least once a minute.
- **SEC loop.** It checks the window before each filer and hands the remaining claims back until
  the window ends.
- **Endpoint.** Its 202 asks pollers to come back when the window ends, capped at 10 minutes.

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

## API contracts

### Scanner endpoint

`GET /financials?symbol=BRK.B`: `answerFinancialsRequest` (`financials-endpoint.ts`), outside
`/scan` admission.

- **Symbol.** It must already be a directory key; anything else (`BRK-B`, `brk.b`) is 400. A symbol
  missing from `symbol_directory` is 200 `unavailable` `not-listed`. A view kind of `none` is
  `unsupported-instrument`.
- **Connection.** It uses one API-pool connection for the whole request, in a transaction with a
  5 s `statement_timeout`. It reads the directory row, the registry row, both documents and the
  heartbeat in turn.
  When the client leaves, the reads stop.
- **Recording the view.** It writes only when something changes: no row yet, a view stamp more than
  an hour old, or a priority-0 request to raise.
- **Splicing.** Documents are read as text and spliced into the response, so a document of about
  200 KB is never parsed on the event loop. The SEC document's period ends come out of Postgres
  (`period_ends`); only a company without SEC periods has its TradingView document (about 20 KB)
  parsed, for `listTradingViewPeriodEnds`.
- **Prices.** After the view write, a company answer that will be 200 `ready` reads the lake closes
  in a savepoint ([Ratio data](#ratio-data)). `sections.prices` and `prices` join the body.
- **Answers:**
  - **200 `ready`** when either section is `ready`, or for a fund once TradingView has answered at
    all. It carries `viewKind`, `cik`, `multiClassIssuer`, `statementSource`, `sections`,
    `refreshing`, both documents and `prices` (`null` unless `sections.prices` is `ready`).
  - **200 `unavailable` `no-data`** when both sources answered with nothing.
  - **503 with `retry-after: 30`** only when nothing is stored and the heartbeat is missing or more
    than 2 minutes old. A live idle worker and the quiet window both keep the heartbeat fresh.
  - **202 `pending`** otherwise. `retry-after` is 2 s; until the window ends when the heartbeat says
    `quiet-window`; and until the next attempt while the symbol backs off. It is capped at 10
    minutes.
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
- **Caching.** Responses are `Cache-Control: private, no-store`.

### App route

`GET /api/financials?symbol=<chart key>`: `app/api/financials/route.ts` builds its handler from
`lib/financials-service.ts` (`FINANCIALS_ENDPOINT` in `features/chart/lib/symbol-venue.ts`).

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
  symbol must match, and the documents must carry the current schema version.
- **Cache.**
  - A 64-entry in-process map sits in front of Redis
    (`financials:v<FINANCIALS_SCHEMA_VERSION>:<symbol>`), so after a schema bump no old-shape body
    is served, fresh or stale.
  - A settled answer is fresh for 10 minutes. Settled means `unavailable`, or `ready` with nothing
    pending (statements, TradingView or prices) and nothing refreshing. A `prices: 'pending'` answer
    (the read ran out of time) is therefore never fresh; `failed` is settled, so a persistent fault
    causes no retry storm.
  - The shape check accepts `sections.prices` absent (a scanner older than Phase 3) or a valid
    state; the `prices` body itself passes through unchecked and the view reads it defensively.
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
  ÷ diluted EPS, joined with `findTradingViewYearShift`); both carry the "TV" badge. Period-end-share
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
  `scanner_fundamentals` is not used: it has no depositary-receipt rows and changes every minute.
- **Deploy convergence.** SEC documents confirmed in the 24 h before the Phase 3 deploy keep
  revision 1 until their next refresh. Meanwhile the six period-end-share rows show "—" and Dividend
  history shows "Dividend history isn't available for this company yet." Older documents rebuild on
  their first view (the 24 h view raise), and the view's capped `refreshing` poll picks them up.
  Revision 3 converges the same way. Until NVDA's document reaches it, its cash rows show the
  revision it has (revision 2: debt securities only, revision 1: cash only).

### Known limits of the ratio tabs

- Q4 shares are day-weighted; quarter-mean filers (AAPL FY2023, JPM FY2024) differ by up to 0.07%,
  and TradingView reads company-reported Q4 counts where they exist. P/E residuals sit in the fourth
  decimal.
- SEC inputs differ from TradingView's for some filers (AAOI's extension-namespace debt,
  TradingView's capex, cash and gross profit; bank revenue). EV, debt, cash, FCF, capex, ROIC, the
  long-term debt rows and gross margin are not TradingView oracles there.
- NVDA's FY2026 10-K tagged its marketable securities line in its own namespace. From that 10-K
  (2026-02-25) until the first 10-Q restated 2026-01-25 (2026-05-20), the FY2026 column and its Q4
  held cash alone. Current reads that quarter, so Current cash per share, Current EV and the
  Financial health cash bars were low. A 10-K tagged the same way repeats this until the next 10-Q.
- Some filers show the quarter-end share count in their 10-Qs only in the equity statement, as a
  fact with a dimension, and companyfacts keeps no dimensional facts. Total common shares
  outstanding, P/B, book value, tangible book value, NCAV and working capital per share then show
  "—" in Quarterly and Current. Q4 and the annual columns read the 10-K count.
  - NVDA at 2026-07-26: 24,147M in the Common Stock column. TradingView's `book_value_per_share_fq`
    9.48292 is 228,984M / 24,147M.
  - No companyfacts basis is exact:
    - the 10-Qs tag no issued count;
    - repurchases alone roll the year-end 24,304M to 24,101M (issuance and tax withholding are
      dimensional too);
    - the cover count is rounded (24,100M at 2026-08-21).
  - In SEC frames at 2026-06-30, about 61 of the 214 filers stored in production tag no outstanding
    count and no issued-less-treasury pair. Among them are Meta, Visa, Walmart, Lilly and Pfizer.
    Frames place an off-calendar quarter end in the nearest calendar quarter, so the count is an
    estimate.
  - Reading the dimensional fact means fetching each filing's XBRL instance: an SEC source and
    budget the worker does not have.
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
- A non-USD SEC filer's price rows show "—" with no note.
- TradingView values are re-priced on a fetch-time share basis, so multi-class and ADR market caps
  drift with the class spread or the ADR premium between refreshes. BRK.B's market-cap basis
  (≈1,942 M) and EPS basis (2,157 M) never reconcile inside TradingView. "Dividend yield TTM" is
  TradingView's captured value.
- Current EV (the settled close × the latest quarter's diluted shares + debt + minority interest +
  preferred − cash) and Current NCAV per share are our definitions; TradingView's are not
  reproducible and are not test oracles.
- Unverified inferences: Quarterly margins single-quarter and per-share rows TTM; the ROA
  numerator; P/B and P/S with non-positive denominators; the indicated yield when the upcoming
  dividend differs from the recent one.
- Column labels follow SEC numbering, as Statements does, while the Earnings cards use TradingView's
  labels: NVDA's columns read one year ahead of its Earnings quarters.
- The Earnings tooltip shows a Date only for the latest reported and the upcoming quarter (no stored
  per-quarter report date).
- The non-payer copy ("has never paid a dividend") covers TradingView's history window (BRK paid in
  1967).
- TradingView-only Statistics: month-anchored period ends (52/53-week filers are approximate), no
  minority-interest or preferred term in Current EV, Return on equity hidden (no average equity).
- The percent axis span rule, the dot-plot headroom and the empty Statistics chart axis are fitted
  to the drawn specimens, not measured on TradingView.

## The view

`app/procharts/features/financials/` (bulletproof-react layout): `components/`, `hooks/`, `lib/` and
`types.ts`. The chart workspace hosts it ([chart-workspace.md](chart-workspace.md#financials-view-workspace-side));
the details header's Metrics menu opens it ([chart-widget-bar.md](chart-widget-bar.md#metrics-menu)).

- **Shell.**
  - `FinancialsHeader` is the topbar overlay: logo, title, "• Financials" or "• Profile", and
    Back to chart.
  - `FinancialsView` is the lazy chunk ChartStage mounts over the analysis area. It holds the tab
    bar (`FinancialsTabs`) and the vertical scroller `.fin-scroll`.
  - The tab bar has the search button (opens the chart's symbol search), the six pills, a
    `•••` overflow pill, and Share, disabled because the URL holds no view state.
    - The overflow pill holds Segments at ≤750px of analysis area, plus any pill that no longer
      fits. The pill row wraps and clips its second line, and `financials-tabs.tsx` measures
      which pills wrapped, so a pill is shown whole or listed in the menu.
  - A fund's Profile has two tabs and no search or Share.
  - Overview, Statements and Statistics are built (`FINANCIALS_TABS[].built`); the view opens on
    Overview, as TradingView's does. Dividends, Earnings and Segments show "<Tab> is not available
    yet."
  - While the document loads or is prepared, each built tab shows its own skeleton under the
    status line. On a ready answer Overview and Statistics render what is stored and show loading
    per source; Statements keeps its Phase 2 rule (preparing while its section is pending).
  - The breakpoints follow the analysis-area width through container queries on `.fin-view` and
    `.fin-header`.
- **Data hook** (`hooks/use-financials-document.ts`, `lib/financials-poll.ts`).
  - It sends `GET /api/financials?symbol=<chart key>` with `Authorization: Bearer <access token>`.
  - Each chain (a symbol, or a Retry) owns one AbortController, one poll timer and a 60 s clock.
  - **202:** poll after the larger of the backoff step (2, 2, 3, 5, 8, then 15 s) and the
    server's `Retry-After` or `retryAfterMs`. The state is Preparing; after 60 s it becomes Still
    preparing with Retry.
  - **Ready:** keeps polling on the same schedule while the Statements tab's section is pending
    (`isStatementsPending`, uncapped as in Phase 2), and while TradingView or prices is pending or
    the response is `refreshing`, for at most `READY_POLL_LIMIT` (12) ready answers per chain
    (`countReadyAnswer`: only ready answers that poll for one of these reasons count; neither 202s
    nor the Statements wait use up the cap). A
    TradingView request that fails as a whole postpones the claim without counting an attempt, so
    its section can stay pending: the cap ends that poll. A stale copy (`x-financials-stale`)
    stops polling.
  - The ready state carries `isStale` and `isPolling`. A source reads as loading only while it is
    pending and the hook still polls (`readSourceReadiness`); afterwards it reads as unavailable,
    so no skeleton waits forever.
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
  - **Multi-class issuers.** Per-share rows come from the TradingView document, joined by fiscal
    year or quarter label, and carry the "TV" badge.
  - **Depositary receipts.** A TradingView table for one gets the "USD · per ADR" note row.
  - **Rows.** A row with no value in the current period mode is hidden; a value is never shown
    as 0. A chevron shows only when a child has data.
  - **TTM** is shown for income and cash flow only.
  - **YoY** is (current − prior) / |prior|. The prior period is the same fiscal quarter, or the
    previous fiscal year. A negative prior with a positive current prints "—", and a value that
    rounds to 0.00% prints unsigned.
  - **Period names.** On an SEC table they link to the filing index on sec.gov; on a TradingView
    table they are plain text over the month-anchored period end (`listTradingViewPeriodEnds`, the
    dates Statistics shows). TTM, and a TradingView period without an anchor, has no date line.
  - **Chart.** A hand-built SVG of 7 periods per page, with five grid rules and zero always on
    one. Bar geometry and ticks match the gallery specimens; the hover tooltip is portalled to
    `.chart-terminal`.
  - **Table.** Header and body are two horizontally synced tables in one ARIA table, so the
    header row can stick to the top of `.fin-scroll`.
    - Scroll sync and the overlay thumb use direct DOM writes.
    - The table opens at the newest columns, and each period or statement switch returns there.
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
  - Six groups: Key stats, Valuation, Profitability, Liquidity, Solvency and Per share ratios. An
    SEC table has 37 rows in Annual and 34 in Quarterly (the three TradingView Current-only rows are
    Annual only). Every row stays visible, all-"—" rows included. Cells carry no unit.
  - Annual and Quarterly period columns, then Current over its price date
    ([Ratio data](#ratio-data)). The table opens at the newest columns.
  - Note rows under the header, in the frozen column: the ADR unit note on a TradingView table, the
    guard notes on an SEC one. A long note wraps there (the row grows from 32 to 50), never ellipsed.
  - The chart pages P/E and P/CF, 7 periods per page, Current excluded, with a unit-less tooltip.
  - The table shares Statements' split head and body through `hooks/use-synced-table-scroll.ts`.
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
  profit conversion); Segment revenue; Earnings (Revenue and EPS dot plots, Quarterly; Annual
  disabled until Phase 4); Dividends (the summary and history, or the non-payer quiet card);
  Financial health (Debt level and coverage, Financial position analysis).
  - Cards with an Annual/Quarterly toggle default to Annual; a mode without data is disabled.
  - A card with no source shows the unavailable line under its head; when no card of a section has
    a source the section shows one line. While a card is loading its section shows the Partial
    skeleton.
  - Key facts' head carries "Price as of {date}" for a lake-settled price (`KeyFactsModel.priceDateLabel`).
  - Founded, CEO, Website, About and Segment revenue show "not available yet" (Phase 5).
  - Key-fact links and section chevrons open only built tabs.
- **Charts** (`components/charts/`): hand-built SVG primitives with one tooltip portal into
  `.chart-terminal`, shared axes, legends and hover hooks: the large grouped bars (Statements and
  Statistics), card bars and lines on two axes, the two waterfalls (Revenue to profit with a hatched
  negative subtotal; Capital structure with no axis), the donuts (segments and rings) and the
  earnings dot plot. Geometry is in `lib/chart-frame.ts`, `lib/scale.ts`, `lib/waterfall.ts` and
  `lib/donut.ts`; pattern ids come from `useId()`.
- **Number format.** `app/procharts/lib/financial-number-format.ts`, shared with the widget bar,
  prints "189.90 M" with U+202F, U+2212 for minus, "0.00" under 1,000 and "+45.58%". Phase 3 adds
  multiples ("16.77x"), percents ("94.85%") and calendar dates ("Aug 13, 2026").
  `formatCompactCount` prints employees and shareholders as TradingView does, with trailing zeros
  dropped ("166 K", "108.9 K"). It wraps `formatCompactFigure`, whose output, and so the widget
  bar's, is unchanged.
- **Styles.** The `.fin-*` sections at the end of `app/globals.css` port the gallery's `.pc-fin-*`
  recipes. The `--fin-*` and `--viz-*` tokens on `.chart-terminal` mirror `design/tokens.css`, and
  `test:design-token-parity` asserts the mirror value for value.
- **Tests.**
  - `npm run test:financials-view`: the number format, the statement view model, the poll plan,
    the Metrics gating, and Phase 3's engine, guards, view models and chart geometry. The fixtures
    are built by the real normalizers (`tests/fixtures/financials/build-financials-fixtures.mts`)
    from public provider captures: AAOI (FY2014 on), AAPL, NVDA, KO, MNST, GOOGL, JPM, BRK.B, TSM,
    plus a revision-1 AAOI. `prices/<symbol>.json` holds Yahoo's public daily closes (the lake's
    basis) in the wire shape.
  - `tests/e2e/financials.spec.ts` (the Metrics menu, the gates, Statements, the data states,
    Profile, the crypto button), `financials-statistics.spec.ts` and `financials-overview.spec.ts`.
    The Phase 3 specs pin the browser date (`installFinancialsFixtureClock`), because the settled
    close is dropped after 7 days.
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
- **Liveness.** The data-quality audit `financials_worker_stale` opens an issue when the heartbeat
  is more than 10 minutes old ([observability.md](observability.md#durable-collection-and-incidents)).
  - It is silent when the heartbeat row does not exist (the worker was never enabled) or the table
    is missing.
  - The scanner's `/health` does not read the financials tables. A missing migration 044 shows
    only as `financials worker iteration failed` in the scanner log, and as failing
    `/financials` requests.
- **Prices read.** `SCANNER_FINANCIALS_PRICES_ENABLED=0` in `app.env`, then recreating the scanner
  container (a deploy or `docker compose up`; a plain restart keeps the old environment), stops the
  lake read
  without an app deploy; the ratio tabs then show their price rows empty.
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
```

## Tests

- **Scanner** (`services/scanner/tests/`):
  - `financials-company-facts` (trimmed real companyfacts under `fixtures/financials/`: AAOI,
    AAPL, MSFT, JPM, BRK, WMT, TSM, GE, META, BF, LEN, ExxonMobil Holdings, and for Phase 3 deeper
    AAOI and AAPL captures plus NVDA, KO, MNST and Alphabet, and for revision 3 Alset and Xencor;
    the golden hashes pin the statement output and the supplementary rows);
  - `financials-closes` (the settled-close rule across both DST changes, the budget);
  - `financials-tradingview`;
  - `financials-db`;
  - `financials-endpoint`;
  - `financials-worker`;
  - `quiet-window` (both DST changes);
  - `sec-edgar` (gate, circuit, User-Agent, multi-class);
  - `server`.
- **Postgres suites.** Each needs an empty database of its own:
  - `financials-storage-postgres` reads `SCANNER_FINANCIALS_TEST_DATABASE_URL`;
  - `financials-refresh-postgres` reads `SCANNER_FINANCIALS_WORKER_TEST_DATABASE_URL`. It covers
    the provider outages (a TradingView outage over five passes, a 30-minute SEC outage, an
    unreadable ticker map), the companyfacts lag and the switch from SEC disabled to enabled.

  CI's scanner job creates both.
- **App.** `npm run test:financials-route` and `npm run test:financials-view`, both in the
  admin-security list, and `tests/e2e/financials.spec.ts` ([The view](#the-view)).
- **data-quality.** `scanner-audit` and `scanner-audit-postgres` cover `financials_worker_stale`.
- **Migration.** `infra/supabase/tests/044_company_financials.test.sql`.

Open items are in `todo.md`, "Financials".
