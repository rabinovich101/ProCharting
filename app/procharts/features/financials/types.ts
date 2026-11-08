/**
 * Shared contracts of the Financials view (design/DESIGN.md § Financials view): the tab ids, the
 * data hook's states, the statement table's view model and the props the chart workspace passes
 * in. The wire contract itself is `types/financials.ts`; the stored documents are
 * `packages/scanner-core/src/financials/document.ts`.
 */
import type {
  FinancialsReady,
  FinancialsSectionState,
  FinancialsUnavailableReason,
} from '../../types/financials.ts';
import type {
  FinancialPeriod,
  StatementKind,
} from '../../../../packages/scanner-core/src/financials/document.ts';

export type { StatementKind };

// ---------------------------------------------------------------------------------------------
// Tabs and entry
// ---------------------------------------------------------------------------------------------

export type FinancialsTabId =
  | 'overview'
  | 'statements'
  | 'statistics'
  | 'dividends'
  | 'earnings'
  | 'segments'
  | 'holdings';

export interface FinancialsTabDefinition {
  id: FinancialsTabId;
  label: string;
  /** False until the phase that builds the tab ships; its body is the muted unavailable line. */
  built: boolean;
}

/**
 * TradingView's order. Every tab here is built (Segments since Phase 5). The view opens on
 * Overview.
 */
export const FINANCIALS_TABS: readonly FinancialsTabDefinition[] = [
  { id: 'overview', label: 'Overview', built: true },
  { id: 'statements', label: 'Statements', built: true },
  { id: 'statistics', label: 'Statistics', built: true },
  { id: 'dividends', label: 'Dividends', built: true },
  { id: 'earnings', label: 'Earnings', built: true },
  { id: 'segments', label: 'Segments', built: true },
];

export const DEFAULT_FINANCIALS_TAB: FinancialsTabId = 'overview';

/** The fund Profile view's tabs (financials-profile.html, Phase 6). */
export const PROFILE_TABS: readonly FinancialsTabDefinition[] = [
  { id: 'overview', label: 'Overview', built: true },
  { id: 'holdings', label: 'Holdings', built: true },
];

export const DEFAULT_PROFILE_TAB: FinancialsTabId = 'overview';

/**
 * What the details header's Metrics menu offers for a symbol: Financials for stocks and
 * depositary receipts, Profile for ETFs and funds, nothing (a disabled button) for every other
 * venue.
 */
export type MetricsEntry = 'financials' | 'profile';

export type FinancialsPeriodMode = 'annual' | 'quarterly';

// ---------------------------------------------------------------------------------------------
// Data hook (hooks/use-financials-document.ts)
// ---------------------------------------------------------------------------------------------

/**
 * One symbol's financials as the view renders them.
 * - `loading`: the first request is in flight.
 * - `preparing`: the worker is fetching this symbol (202, or a ready answer whose statements
 *   section is still pending). `stillPreparing` turns on 60 s after the first request.
 * - `ready`: a stored answer. `pending` is true while a section the Statements tab needs is still
 *   being fetched, so the hook keeps polling and the tab shows its skeleton. `isStale`: the route
 *   served its cached copy (`x-financials-stale`). `isPolling`: the hook will ask again (a section
 *   or a refresh is still pending), so a pending source reads as loading rather than unavailable.
 * - `unavailable`: a settled answer: the symbol has no financials.
 * - `signed-out`: the session is gone (401 after one re-read of the session).
 * - `failed`: the app or the scanner did not answer (502, 503, network) before any stored answer.
 *   No automatic retry. A poll that fails after a ready answer keeps the document and stops.
 */
export type FinancialsDocumentState =
  | { status: 'loading' }
  | { status: 'preparing'; stillPreparing: boolean }
  | {
      status: 'ready';
      response: FinancialsReady;
      pending: boolean;
      stillPreparing: boolean;
      isStale: boolean;
      isPolling: boolean;
    }
  | { status: 'unavailable'; reason: FinancialsUnavailableReason }
  | { status: 'signed-out' }
  | { status: 'failed' };

export interface FinancialsDocumentResult {
  state: FinancialsDocumentState;
  /** Starts the request chain over for the current symbol (Retry, Still preparing). */
  retry: () => void;
}

/** The account's access token; `forceRefresh` asks Supabase for a new one (after a 401). */
export type FinancialsAccessTokenReader = (options?: {
  forceRefresh?: boolean;
}) => Promise<string | null>;

export interface UseFinancialsDocumentOptions {
  /** The chart key, e.g. `STOCK:AAPL`. `null` asks nothing. */
  chartSymbol: string | null;
  /**
   * The Supabase access token of the signed-in account, or `null` when signed out. Called before
   * every request, and once more with `forceRefresh` after a 401 before the hook settles on
   * `signed-out`: the cached session may hold a token the server already considers expired.
   */
  getAccessToken: FinancialsAccessTokenReader;
}

// ---------------------------------------------------------------------------------------------
// Statement table view model (lib/statement-view-model.ts)
// ---------------------------------------------------------------------------------------------

/** Which provider a table, or a row inside it, reads. A row unlike its table carries the badge. */
export type FinancialsRowSource = 'sec' | 'tradingview';

export interface StatementColumn {
  /** `FY2025`, `2025-Q3` or `ttm`. */
  id: string;
  kind: 'period' | 'ttm';
  /** "2025", "Q3 '25" or "TTM". */
  label: string;
  /**
   * "Dec 2025" under the label, or `null`: TTM, and a TradingView period whose anchor scalar is
   * missing or whose label cannot be placed (`listTradingViewPeriodEnds`).
   */
  dateLabel: string | null;
  /** The SEC filing index of the period's figures. `null` unless the table's source is SEC. */
  filingUrl: string | null;
}

export type YoyTone = 'up' | 'down' | 'flat';

export interface StatementCell {
  value: number | null;
  /** The printed figure: "189.90 M", "−0.64", "0.00" or "—". */
  text: string;
  /** The YoY sub-value on a row with `hasYoy`, `null` on every other row and on the TTM cell. */
  yoy: { text: string; tone: YoyTone } | null;
}

export interface StatementTableRow {
  id: string;
  label: string;
  /** 0 for a top-level row; children indent 22px per level. */
  depth: number;
  parentId: string | null;
  /** Only children with a value in the current period mode count. */
  hasChildren: boolean;
  hasYoy: boolean;
  /** The row's series index in the chart above the table (0-based), `null` when not charted. */
  chartSeries: number | null;
  /** Set when the row comes from a source other than the table's (the "TV" badge). */
  badgeSource: FinancialsRowSource | null;
  /** Aligned to `StatementTableModel.columns`. */
  cells: StatementCell[];
}

export interface StatementChartSeries {
  rowId: string;
  label: string;
  /** `--viz-series-1` … : the same token on the row accent, the bars and the legend dot. */
  colorVar: string;
  /**
   * The bars' fill when it differs from `colorVar`: the Earnings tab's estimate bars are
   * `--viz-estimate` under a `--viz-estimate-mark` accent and legend dot. Absent: `colorVar`.
   */
  barColorVar?: string;
  /** Aligned to the period columns only (TTM excluded). */
  values: (number | null)[];
}

export interface StatementTableModel {
  source: FinancialsRowSource;
  /** ISO 4217, for the "Currency: USD" line. */
  currency: string;
  /** The statements this source can show. TradingView-sourced tables are headline-only: one. */
  statements: readonly StatementKind[];
  /** Oldest → newest periods, then TTM when the statement has one. */
  columns: StatementColumn[];
  /** Every visible row in display order, children included; the table hides collapsed ones. */
  rows: StatementTableRow[];
  /** Column ids of the chart's x axis (TTM excluded), aligned to each series' values. */
  chartColumns: string[];
  chartSeries: StatementChartSeries[];
  /**
   * Always `null`: TradingView's ADR tables carry no note row (G2e). Native still reads the field;
   * G5c removes it.
   */
  unitNote: string | null;
}

/**
 * TradingView's statement template for an SEC table: `banking` draws the document's
 * `bankStatements` (TradingView's banking rows, charted rows and YoY lines), `industrial` its
 * `statements`. `readStatementTemplate` picks it from the quote's `report_type`.
 */
export type StatementTemplate = 'industrial' | 'banking';

export interface StatementViewModelInput {
  response: FinancialsReady;
  statement: StatementKind;
  period: FinancialsPeriodMode;
  /** Not read since G2e dropped the ADR unit note; G5c removes it with `unitNote`. */
  isDepositaryReceipt: boolean;
  /**
   * The template asked for. `banking` falls back to industrial when the SEC document has no
   * banking rows; a TradingView-sourced table ignores it.
   */
  template: StatementTemplate;
}

// ---------------------------------------------------------------------------------------------
// Component props
// ---------------------------------------------------------------------------------------------

/**
 * `components/statements-tab.tsx`. Rendered only when `response.statementSource` is set; the
 * view shows `StatementsSkeleton` (`components/statements-skeleton.tsx`, no props) while the
 * statements are pending.
 */
export interface StatementsTabProps {
  response: FinancialsReady;
  isDepositaryReceipt: boolean;
}

/** `components/financials-view.tsx`, mounted by ChartStage over grid columns 1-2. */
export interface FinancialsViewProps {
  /**
   * Financials for a company, Profile for a fund, as the Metrics entry read the listing. A ready
   * answer's `viewKind` overrides it (`onAnswerKindChange`).
   */
  kind: MetricsEntry;
  /** The tab it opens on (an earnings card's "See all … earnings"); `null` is the kind's default. */
  initialTab?: FinancialsTabId | null;
  /** The active pane's chart key. A change retargets the view (search, watchlist click). */
  chartSymbol: string;
  /**
   * The symbol's kind is not known yet (its asset details are loading): the view shows its
   * skeleton and asks nothing, so a fund is never fetched as a company first.
   */
  isKindPending: boolean;
  /** Ticker as the widget bar prints it, for the status lines ("Preparing … for AAOI"). */
  displaySymbol: string;
  isDepositaryReceipt: boolean;
  getAccessToken: FinancialsAccessTokenReader;
  onBack: () => void;
  /** Opens the chart's existing symbol search (the round search button in the tab bar). */
  onOpenSymbolSearch: () => void;
  /** Opens the sign-in dialog when the session is gone. */
  onRequestSignIn: () => void;
  /**
   * The kind a ready answer settled for `chartSymbol` (its `viewKind`), `null` until one arrives:
   * the workspace's header follows it, so an ETF opened as Financials becomes a Profile and the
   * other way round.
   */
  onAnswerKindChange: (chartSymbol: string, kind: MetricsEntry | null) => void;
}

// ---------------------------------------------------------------------------------------------
// Phase 3 shared: chart columns, source readiness, figures, the page price
// ---------------------------------------------------------------------------------------------

/** One x slot of a chart. Lives here so the Statements, Statistics and card charts share it. */
export interface ChartColumn {
  /** `FY2025`, `2025-Q3`, or a category id (`short-term`). */
  id: string;
  /** The x label: "2025", "Q3 '25", "Short term". */
  label: string;
}

/**
 * One arc of a donut (`components/charts/chart-types.ts`, `DonutChartProps`). Lives here, not
 * beside the chart props, so the view models stay free of React types for the native app.
 */
export interface DonutArcInput {
  id: string;
  /** The tooltip label: "Revenue (TTM)". */
  label: string;
  colorVar: string;
  /**
   * Percent, signed; a non-zero share draws at least the chart's `minArcShare` (1 by default); a
   * negative one runs counter-clockwise.
   */
  share: number | null;
  /** The tooltip value without its unit or share: "595.97 M". */
  valueText: string;
  /** The tooltip unit after the value ("USD"), styled as a unit; absent or `null` for counts. */
  unit?: string | null;
  /** The share printed in brackets after the value ("94.85%"), with only the brackets un-tabular. */
  shareText?: string | null;
  /** The tooltip dot's colour when it differs from the arc's (Dividend payout's retained arc). */
  swatchColorVar?: string;
}

/** One entry of a chart legend (`components/charts/chart-legend.tsx`). */
export interface ChartLegendItem {
  id: string;
  label: string;
  /** `null` draws the hollow estimate ring (`.fin-dot.is-ring`). */
  colorVar: string | null;
}

// The chart inputs below live here, not beside the chart props (`components/charts/chart-types.ts`
// re-exports them), so the libraries that build them stay free of React types for the native app.

/** A paged chart's visible window over its columns (`lib/page-window.ts`, `resolvePageWindow`). */
export interface PageWindow {
  /** The page shown, clamped to the pages there are; 0 is the newest. */
  page: number;
  /** First visible column index. */
  start: number;
  /** One past the last visible column index. */
  end: number;
  hasEarlier: boolean;
  hasLater: boolean;
}

export interface WaterfallChartStep {
  id: string;
  /** The x label; wraps at the column width in 16px lines. */
  label: string;
  tooltipLabel: string;
  kind: WaterfallStepKind;
  /** Signed delta for increase/decrease, the level for start/subtotal. */
  value: number | null;
  /** Capital structure: Debt stacks on Market cap in one column and takes `--viz-add`. */
  stacksOnPrevious?: boolean;
}

/**
 * `card`: 711 × 193 with a right axis (Revenue to profit conversion). `split`: 345.5 × 131 with no
 * axis (Capital structure).
 */
export type WaterfallVariant = 'card' | 'split';

/** A rings donut's track tooltip: "Market Cap", "8.99 B" and the unit "USD". */
export interface DonutTrackInput {
  label: string;
  valueText: string;
  unit?: string | null;
}

export interface DotPlotPointInput {
  id: string;
  /** "Q3 '25". */
  label: string;
  actual: number | null;
  estimate: number | null;
  isReported: boolean;
  tooltip: {
    dateText: string | null;
    actualText: string | null;
    estimateText: string | null;
    surpriseText: string | null;
    surprisePercentText: string | null;
    isBeat: boolean | null;
  };
}

export interface SideLegendRow {
  id: string;
  label: string;
  /** "80.53 M"; the component adds " (94.85%)" as plain text when `shareText` is set. */
  valueText: string;
  shareText?: string;
  colorVar?: string;
  isTotal?: boolean;
}

/** How one source reads for rendering: `loading` only while it is pending and the hook polls. */
export type FinancialsSourceReadiness = 'ready' | 'loading' | 'unavailable';

/** Re-exported for the view models that read `response.sections`. */
export type { FinancialsSectionState, FinancialPeriod };

/** A computed number and its display text ("—" when the value is null). */
export interface FinancialsFigure {
  value: number | null;
  text: string;
}

/** The price every price-dependent value of one render uses. */
export interface PriceBasis {
  /** `lake-settled`: the scanner's settled close; `tradingview-close`: the TV document's `close`. */
  source: 'lake-settled' | 'tradingview-close';
  close: number;
  /** New York trading date for `lake-settled`; `null` for `tradingview-close`. */
  date: string | null;
}

// ---------------------------------------------------------------------------------------------
// Statistics tab (lib/statistics-view-model.ts, components/statistics-tab.tsx)
// ---------------------------------------------------------------------------------------------

export type StatisticsGroupId =
  | 'key-stats'
  | 'valuation'
  | 'profitability'
  | 'liquidity'
  | 'solvency'
  | 'per-share';

export type StatisticsRowId =
  | 'total-common-shares-outstanding'
  | 'free-float'
  | 'number-of-employees'
  | 'number-of-shareholders'
  | 'price-to-earnings'
  | 'price-to-sales'
  | 'price-to-cash-flow'
  | 'price-to-book'
  | 'enterprise-value'
  | 'enterprise-value-to-ebitda'
  | 'price-to-sales-forward'
  | 'price-to-earnings-forward'
  | 'price-to-book-forward'
  | 'enterprise-value-to-ebitda-forward'
  | 'enterprise-value-to-ebit-forward'
  | 'enterprise-value-to-revenue-forward'
  | 'return-on-assets'
  | 'return-on-equity'
  | 'return-on-invested-capital'
  | 'gross-margin'
  | 'operating-margin'
  | 'ebitda-margin'
  | 'net-margin'
  | 'quick-ratio'
  | 'current-ratio'
  | 'inventory-turnover'
  | 'asset-turnover'
  | 'debt-to-assets'
  | 'debt-to-equity'
  | 'long-term-debt-to-total-assets'
  | 'long-term-debt-to-total-equity'
  | 'revenue-per-share'
  | 'operating-cash-flow-per-share'
  | 'free-cash-flow-per-share'
  | 'ebit-per-share'
  | 'ebitda-per-share'
  | 'book-value-per-share'
  | 'total-debt-per-share'
  | 'cash-per-share'
  | 'net-current-asset-value-per-share'
  | 'tangible-book-value-per-share'
  | 'working-capital-per-share'
  | 'capex-per-share';

/**
 * `figure`: `formatCompactFigure(v, { fixedSmallFigures: true })` ("4.60", "−4.46", "3.13 K",
 * "2.13 B", "75.00 M"); `count`, employees and shareholders: `formatCompactCount(v)` ("166 K",
 * "4.69 K", "58"). No unit, no % in cells.
 */
export type StatisticsValueFormat = 'figure' | 'count';

/**
 * The "TV" badge on a row of an SEC table. `tradingview-current`: a Current-only TradingView value
 * ("Current value from TradingView"); `tradingview-per-class`: a multi-class issuer's row built on
 * TradingView's per-class figures ("Per-class figure from TradingView"); `tradingview-forward`:
 * the six forward rows, TradingView's forward ratios from the quote document ("Forward ratio from
 * TradingView"). A TradingView table carries no badges.
 */
export type StatisticsBadge =
  | 'tradingview-current'
  | 'tradingview-per-class'
  | 'tradingview-forward';

export interface StatisticsColumn {
  /** `FY2025`, `2025-Q3`, or `current`. */
  id: string;
  kind: 'period' | 'current';
  /** "2025", "Q3 '25" (SEC numbering, as Statements), "Current". */
  label: string;
  /**
   * "Dec 2025" (the period end; month-anchored for a TradingView table). Current: the settled
   * close's date, "Oct 9, 2026", or `null` without a price.
   */
  dateLabel: string | null;
}

export interface StatisticsCell {
  value: number | null;
  /** The printed figure, or "—". */
  text: string;
}

export interface StatisticsRow {
  id: StatisticsRowId;
  /** Gallery label, verbatim ("Return on assets %"). */
  label: string;
  format: StatisticsValueFormat;
  badge: StatisticsBadge | null;
  /** 0-based chart series (P/E 0, P/CF 1), else `null`. */
  chartSeries: number | null;
  /** The next row is charted, the first of the next group's included (the `before-charted` rule). */
  isBeforeCharted: boolean;
  /** Aligned to `StatisticsTableModel.columns`. */
  cells: StatisticsCell[];
}

export interface StatisticsGroup {
  id: StatisticsGroupId;
  /**
   * "Key stats", "Valuation ratios", "Profitability ratios", "Liquidity ratios", "Solvency ratios",
   * "Per share metrics".
   */
  label: string;
  rows: StatisticsRow[];
}

export interface StatisticsTableModel {
  /** `sec` for 10-K/10-Q filers; `tradingview` when there are no SEC statements. */
  source: FinancialsRowSource;
  period: FinancialsPeriodMode;
  /** Modes with columns, Annual first; the segment disables the other. */
  availablePeriods: readonly FinancialsPeriodMode[];
  currency: string;
  /** Period columns oldest → newest, then Current. */
  columns: StatisticsColumn[];
  /**
   * SEC Annual 37 rows (43 with forward rows); Quarterly 34 (40); Key stats keeps only Total
   * common shares outstanding in Quarterly. The six forward rows are present only while the quote
   * document is ready. A TradingView table keeps only the rows its inputs support.
   */
  groups: StatisticsGroup[];
  /** Period columns only (Current is never charted), paged 7 per page from the newest. */
  chartColumns: ChartColumn[];
  /** P/E (`--viz-series-1`) then P/CF (`--viz-series-2`); values null where the cell is "—". */
  chartSeries: StatementChartSeries[];
  /**
   * Always `null`: TradingView's ADR tables carry no note row (G2e). Native still reads the field;
   * G5c removes it.
   */
  unitNote: string | null;
  /** The split window's note, then the SEC lag's (`guard-notes.ts`), under the header row. */
  guardNotes: string[];
  /** The Current column's price; its date is Current's `dateLabel`. */
  price: PriceBasis | null;
}

export type StatisticsTabModel =
  | { kind: 'loading' }
  | { kind: 'unavailable'; reason: 'no-statements' }
  | { kind: 'ready'; table: StatisticsTableModel };

export interface StatisticsViewModelInput {
  response: FinancialsReady;
  period: FinancialsPeriodMode;
  /** From the hook state: a pending source reads `loading` only while polling. */
  isPolling: boolean;
  /** Not read since G2e dropped the ADR unit note; G5c removes it with `unitNote`. */
  isDepositaryReceipt: boolean;
  /** Pinned in tests; `Date.now()` in the component (minute precision is enough). */
  nowMs: number;
}

// ---------------------------------------------------------------------------------------------
// Overview tab (lib/overview-view-model.ts, components/overview-tab.tsx)
// ---------------------------------------------------------------------------------------------

/**
 * - `no-statements`: neither SEC statements nor TradingView history;
 * - `not-reported`: the inputs are absent from the card's source (banks, insurers, untagged DPS,
 *   TradingView headline figures);
 * - `per-class`: a multi-class issuer's SEC card that would need a class share basis;
 * - `source-unavailable`: the source is unavailable, failed, pending past the poll window, or not
 *   stored yet (an SEC document below content revision 2).
 */
export type OverviewUnavailableReason =
  | 'no-statements'
  | 'not-reported'
  | 'per-class'
  | 'source-unavailable'
  | 'split-window';

export type OverviewCard<Model> =
  | { status: 'loading' }
  | { status: 'unavailable'; reason: OverviewUnavailableReason; message: string }
  | { status: 'ready'; model: Model };

/** Both toggle modes precomputed; `null` disables that toggle button. */
export interface PeriodModels<Model> {
  annual: Model | null;
  quarterly: Model | null;
}

export type KeyFactId =
  | 'market-cap'
  | 'dividend-yield-indicated'
  | 'price-to-earnings-ttm'
  | 'basic-eps-ttm'
  | 'employees';

export interface KeyFact {
  id: KeyFactId;
  /** TradingView's copy, verbatim ("Price to earnings Ratio (TTM)"). */
  label: string;
  /** "8.99 B", "0.32%", "—". */
  text: string;
  unit: string | null;
  /** A built tab only (statistics, statements); otherwise `null` and the label is plain. */
  linkTab: FinancialsTabId | null;
}

/**
 * TradingView's scan facts. Founded, CEO, Website and About are the quote document's
 * (`OverviewModel.profile`), so a pending quote never holds the rest of Key facts.
 */
export interface KeyFactsModel {
  facts: KeyFact[];
  price: PriceBasis | null;
  /** "Oct 9, 2026" for the head's "Price as of"; `null` for a TradingView capture close or none. */
  priceDateLabel: string | null;
}

export interface DonutSegment {
  id: string;
  /** "Free Float shares". */
  label: string;
  /** Fixed per metric, e.g. `--viz-series-12`. */
  colorVar: string;
  value: number | null;
  /** 0–100, two decimals, `null` when not computable. */
  share: number | null;
  /** "80.53 M". */
  valueText: string;
  /** "94.85%". */
  shareText: string;
}

export interface OwnershipModel {
  /** The centre: "84.91 M". */
  totalText: string;
  /** Free Float shares, Closely held shares. */
  segments: [DonutSegment, DonutSegment];
}

export interface CapitalStructureModel {
  currency: string;
  marketCap: FinancialsFigure;
  debt: FinancialsFigure;
  cash: FinancialsFigure;
  /** Market cap + `sum_for_enterprise_value`. */
  enterpriseValue: FinancialsFigure;
}

export interface ValuationSummaryModel {
  currency: string;
  marketCap: FinancialsFigure;
  revenueTtm: FinancialsFigure;
  netIncomeTtm: FinancialsFigure;
  /** Percent of market cap, signed; the chart draws |share| ≥ 1 for a non-zero value. */
  revenueShare: number | null;
  netIncomeShare: number | null;
  /** "38.59x" or "—". */
  priceToEarnings: FinancialsFigure;
  /** "10.61x". */
  priceToSales: FinancialsFigure;
}

export type ChartValueKind = 'money' | 'ratio' | 'percent' | 'per-share';

export interface CardChartSeries {
  id: string;
  /** "Net margin %". */
  legendLabel: string;
  /** "Net margin". */
  tooltipLabel: string;
  /** Fixed per metric (DESIGN.md § Financials view, palette). */
  colorVar: string;
  mark: 'bar' | 'line';
  /** `value`: the right, zero-anchored axis; `percent`: the left span axis. */
  axis: 'value' | 'percent';
  valueKind: ChartValueKind;
  /** Aligned to the card's columns. */
  values: (number | null)[];
}

export interface CardChartModel {
  /** The five newest periods oldest → newest, or the two Financial position categories. */
  columns: ChartColumn[];
  series: CardChartSeries[];
  currency: string;
}

export type WaterfallStepKind = 'start' | 'increase' | 'decrease' | 'subtotal';

export interface WaterfallStepModel {
  id: string;
  /** "Non-Op income/expenses". */
  label: string;
  kind: WaterfallStepKind;
  /** Signed delta for increase/decrease; the level for start/subtotal. */
  value: number | null;
  /** "−191.12 M". */
  text: string;
}

export interface RevenueConversionModel {
  /** "2025", "Q2 '26". */
  periodLabel: string;
  currency: string;
  /** Eight steps: Revenue, COGS, Gross profit, Op expenses, Op income, Non-Op, Taxes & Other, Net income. */
  steps: WaterfallStepModel[];
}

export interface FinancialPositionModel {
  periodLabel: string;
  /** Columns Short term / Long term; series Assets, Liabilities. */
  chart: CardChartModel;
}

export interface EarningsPoint {
  /** TradingView label "2026-Q3". */
  period: string;
  /** "Q3 '26". */
  label: string;
  actual: number | null;
  estimate: number | null;
  isReported: boolean;
  /** Every reported period with a stored report date, and the upcoming one. */
  dateText: string | null;
  actualText: string | null;
  estimateText: string | null;
  surprise: FinancialsFigure | null;
  /** From unrounded inputs. */
  surprisePercent: FinancialsFigure | null;
  isBeat: boolean | null;
}

export interface EarningsCardModel {
  metric: 'revenue' | 'eps';
  currency: string;
  /** Four reported quarters and the next one. */
  points: EarningsPoint[];
  /** The EPS card's meta, "Next: Nov 5, 2026". */
  nextReleaseText: string | null;
}

export interface DividendSummaryModel {
  /** `dividend_payout_ratio_ttm`. */
  payoutShare: number | null;
  /** "12.04%". */
  payoutText: string;
  /** "87.96%". */
  retainedText: string;
  /** `dividends_yield_current`, as stored. */
  yieldTtmText: string;
  /** `dividend_amount_recent`, no unit. */
  lastPaymentText: string;
  /** "Aug 10, 2026". */
  lastExDateText: string;
  /** "Aug 13, 2026". */
  lastPaymentDateText: string;
}

export type DividendsSectionModel =
  /** The quiet card: "{TICKER} has never paid a dividend and has not announced one." */
  | { kind: 'non-payer'; message: string }
  | {
      kind: 'payer';
      summary: OverviewCard<DividendSummaryModel>;
      /** Annual only: DPS (FY) bars and the Dividend yield (FY) % line. */
      history: OverviewCard<CardChartModel>;
    };

export interface OverviewModel {
  keyFacts: OverviewCard<KeyFactsModel>;
  /** Key facts Founded, CEO, Website and About: the quote document's own state. */
  profile: OverviewCard<CompanyProfileModel>;
  ownership: OverviewCard<OwnershipModel>;
  capitalStructure: OverviewCard<CapitalStructureModel>;
  valuationSummary: OverviewCard<ValuationSummaryModel>;
  valuationRatios: OverviewCard<PeriodModels<CardChartModel>>;
  performance: OverviewCard<PeriodModels<CardChartModel>>;
  revenueConversion: OverviewCard<PeriodModels<RevenueConversionModel>>;
  /** Segment revenue "By source/business" and "By country": the newest period's donut each. */
  segmentsBySource: OverviewCard<SegmentRevenueCardModel>;
  segmentsByCountry: OverviewCard<SegmentRevenueCardModel>;
  /**
   * Annual is `null` unless the quote document is ready with a reported year in the TradingView
   * document's currency.
   */
  earningsRevenue: OverviewCard<PeriodModels<EarningsCardModel>>;
  earningsEps: OverviewCard<PeriodModels<EarningsCardModel>>;
  dividends: OverviewCard<DividendsSectionModel>;
  debtCoverage: OverviewCard<PeriodModels<CardChartModel>>;
  financialPosition: OverviewCard<PeriodModels<FinancialPositionModel>>;
}

export interface OverviewViewModelInput {
  response: FinancialsReady;
  isPolling: boolean;
  isDepositaryReceipt: boolean;
  /** The ticker for the non-payer copy ("AAOI has never paid …"). */
  displaySymbol: string;
  nowMs: number;
}

// ---------------------------------------------------------------------------------------------
// Phase 3 component props
// ---------------------------------------------------------------------------------------------

/**
 * A data tab's body in the view's ready branch: Statistics, Earnings, Dividends and Segments. Each
 * renders what is stored and shows its own loading per source; none reads the view's `pending`.
 */
export interface FinancialsTabBodyProps {
  response: FinancialsReady;
  isPolling: boolean;
  stillPreparing: boolean;
  isDepositaryReceipt: boolean;
  displaySymbol: string;
  onRetry: () => void;
}

/** `components/statistics-tab.tsx`. */
export type StatisticsTabProps = FinancialsTabBodyProps;

/** `components/overview-tab.tsx`. */
export interface OverviewTabProps {
  response: FinancialsReady;
  isPolling: boolean;
  stillPreparing: boolean;
  isDepositaryReceipt: boolean;
  displaySymbol: string;
  onRetry: () => void;
  /** Key-fact links and h2 chevrons open built tabs. */
  onTabSelect: (tab: FinancialsTabId) => void;
}

// ---------------------------------------------------------------------------------------------
// Phase 4 shared: tab key facts and the period metrics table (Earnings and Dividends tabs)
// ---------------------------------------------------------------------------------------------

/** One fact of a tab's head row (`components/tab-key-facts.tsx`): the label over the value. */
export interface TabFact {
  id: string;
  /** TradingView's copy, verbatim ("Next report date"). */
  label: string;
  /** The printed value: "Nov 5, 2026", "Q3 2026", "268.11 M", "—". */
  text: string;
  /** "USD" after the value, or `null`. */
  unit: string | null;
  /**
   * A projected value's spoken prefix, "approximately ": the fact prints an `aria-hidden` "≈ "
   * before `text`, and screen readers hear this in its place. `null`: no mark.
   */
  srPrefix: string | null;
  /** A Next report date fewer than 7 days out ("In 4 days"): the value in the negative ink. */
  isSoon?: boolean;
  /**
   * A confirmed report session: the 18px glyph after the value (a sun before the open, a moon
   * after the close), spoken ", before market open" / ", after market close". Absent: no glyph.
   */
  session?: 'before-open' | 'after-close' | null;
}

/** A period column of `PeriodMetricsTable`: `FY2025` / "2025", `2025-Q3` / "Q3 '25". */
export interface PeriodMetricsColumn {
  id: string;
  label: string;
}

export interface PeriodMetricsCell {
  /** The printed figure, "—" when missing. */
  text: string;
  /** `up` / `down` colours a figure line; `null` prints plain ink ("0.00%" included). */
  tone: 'up' | 'down' | null;
  /** The Surprise row's cells: a `.fin-yoy` figure line even when untoned. */
  isFigureLine?: boolean;
}

export interface PeriodMetricsRow {
  id: string;
  /** "Reported", "Dividends per share (FY)". */
  label: string;
  /** The charted row's accent (`--viz-series-1`, `--viz-estimate-mark`); `null` for a plain row. */
  colorVar: string | null;
  /** Aligned to `PeriodMetricsTableModel.columns`. */
  cells: PeriodMetricsCell[];
}

/** The table under an Earnings or Dividends chart: static period heads, no TTM, no Current. */
export interface PeriodMetricsTableModel {
  /** The table's accessible name. */
  ariaLabel: string;
  /** ISO 4217, for the "Currency: USD" head. */
  currency: string;
  /** Oldest → newest. */
  columns: PeriodMetricsColumn[];
  rows: PeriodMetricsRow[];
  /**
   * Always `null`: TradingView's ADR tables carry no note row (G2e). Native still reads the field;
   * G5c removes it.
   */
  unitNote: string | null;
}

// ---------------------------------------------------------------------------------------------
// Phase 4 component props
// ---------------------------------------------------------------------------------------------

/** `components/tab-key-facts.tsx`. */
export interface TabKeyFactsProps {
  facts: readonly TabFact[];
  /** Keeps the labels and draws a skeleton in place of each value. Default `false`. */
  isLoading?: boolean;
}

/** `components/period-metrics-table.tsx`, `PeriodMetricsTable`. */
export interface PeriodMetricsTableProps {
  table: PeriodMetricsTableModel;
  /** A change scrolls the table back to the newest column (`${mode}|${columns.length}`). */
  resetKey: string;
  /**
   * Earnings and Segments: the rule under the last row stays under a 958 analysis area, as
   * TradingView's `lastRowBorder` rows. Otherwise (the Dividends Metrics) no rule under the last
   * row at any area.
   */
  keepsNarrowLastRule?: boolean;
}

/** `components/period-metrics-table.tsx`, `PeriodMetricsTableSkeleton`: the loading frame. */
export interface PeriodMetricsTableSkeletonProps {
  /**
   * Each row's real label and accent, or, when the rows are not known yet (Segments), a label
   * skeleton `labelWidth` px wide with no accent. Heads and currency are skeleton.
   */
  rowLabels: readonly (
    | { label: string; colorVar: string | null }
    | { label: null; labelWidth: number; colorVar: null }
  )[];
  /** Skeleton period heads. */
  columnCount: number;
  /** As `PeriodMetricsTableProps.keepsNarrowLastRule`. */
  keepsNarrowLastRule?: boolean;
}

// ---------------------------------------------------------------------------------------------
// Phase 5: the company profile and segment revenue (the quote document's revision-2 blocks)
// ---------------------------------------------------------------------------------------------

/**
 * Key facts Founded, CEO and Website, and About, from `readQuoteProfileState`. The Overview card
 * is `OverviewCard<CompanyProfileModel>`:
 * - `ready`: each value, or "—" for a `null` field;
 * - `loading`: a value skeleton per slot and three About lines;
 * - `unavailable` (`source-unavailable`) with the not-stored-yet message ("Not available yet") or
 *   the source message ("Not available right now"), printed muted in each slot and under About.
 */
export interface CompanyProfileModel {
  /** "1997". */
  founded: string | null;
  /** As sent ("Chih Hsiang Lin"). */
  ceo: string | null;
  /** `host` is printed ("ao-inc.com"); `href` is the stored URL the link opens. */
  website: { host: string; href: string } | null;
  about: string | null;
}

/** An Overview Segment revenue donut card: the newest period's positive segments. */
export interface SegmentRevenueCardModel {
  /** The newest period's label, for "Period: 2025". */
  periodLabel: string;
  /** Largest first, coloured by that rank. */
  arcs: DonutArcInput[];
  /** Exactly the drawn arcs, in donut order. */
  legend: ChartLegendItem[];
  ariaLabel: string;
}

export type SegmentBlockId = 'source' | 'country';

export type SegmentBlockTitle = 'By source' | 'By country';

/** One breakdown on the Segments tab: its stacked chart and table, or its own line. */
export type SegmentBlockModel =
  | {
      status: 'ready';
      id: SegmentBlockId;
      title: SegmentBlockTitle;
      /** Every stored year, oldest → newest. */
      columns: ChartColumn[];
      /** Charted series in stored order (`readChartedSegments`), series 1 at the bottom. */
      series: StatementChartSeries[];
      currency: string;
      table: PeriodMetricsTableModel;
    }
  | { status: 'unavailable'; id: SegmentBlockId; title: SegmentBlockTitle; message: string };

export type SegmentsTabModel =
  | { kind: 'loading' }
  | { kind: 'unavailable'; message: string }
  | { kind: 'ready'; blocks: readonly [SegmentBlockModel, SegmentBlockModel] };
