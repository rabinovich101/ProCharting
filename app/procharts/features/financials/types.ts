/**
 * Shared contracts of the Financials view (design/DESIGN.md § Financials view): the tab ids, the
 * data hook's states, the statement table's view model and the props the chart workspace passes
 * in. The wire contract itself is `types/financials.ts`; the stored documents are
 * `packages/scanner-core/src/financials/document.ts`.
 */
import type { ReactNode } from 'react';
import type { FinancialsReady, FinancialsUnavailableReason } from '@/types/financials';
import type { StatementKind } from '../../../../packages/scanner-core/src/financials/document.ts';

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

/** TradingView's order. Statements is the only tab built in Phase 2 and the one the view opens on. */
export const FINANCIALS_TABS: readonly FinancialsTabDefinition[] = [
  { id: 'overview', label: 'Overview', built: false },
  { id: 'statements', label: 'Statements', built: true },
  { id: 'statistics', label: 'Statistics', built: false },
  { id: 'dividends', label: 'Dividends', built: false },
  { id: 'earnings', label: 'Earnings', built: false },
  { id: 'segments', label: 'Segments', built: false },
];

export const DEFAULT_FINANCIALS_TAB: FinancialsTabId = 'statements';

/**
 * The fund Profile view's tabs (financials-profile.html). Neither is built before Phase 6; the
 * header and tabs are real and each body is the muted unavailable line.
 */
export const PROFILE_TABS: readonly FinancialsTabDefinition[] = [
  { id: 'overview', label: 'Overview', built: false },
  { id: 'holdings', label: 'Holdings', built: false },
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
 *   being fetched, so the hook keeps polling and the tab shows its skeleton.
 * - `unavailable`: a settled answer: the symbol has no financials.
 * - `signed-out`: the session is gone (401 after one re-read of the session).
 * - `failed`: the app or the scanner did not answer (502, 503, network). No automatic retry.
 */
export type FinancialsDocumentState =
  | { status: 'loading' }
  | { status: 'preparing'; stillPreparing: boolean }
  | { status: 'ready'; response: FinancialsReady; pending: boolean; stillPreparing: boolean }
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
  /** "Dec 2025" under the label, or `null` (TTM, and every TradingView period). */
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
  /** "USD · per ADR" under the header row of a depositary receipt's table, otherwise `null`. */
  unitNote: string | null;
}

export interface StatementViewModelInput {
  response: FinancialsReady;
  statement: StatementKind;
  period: FinancialsPeriodMode;
  /** From `AssetDetails.instrument`: the listing is a depositary receipt (the ADR unit note). */
  isDepositaryReceipt: boolean;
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

/** `components/financials-header.tsx`, hosted inside `header.chart-topbar`. */
export interface FinancialsHeaderProps {
  /** Company or fund name. */
  title: string;
  kind: MetricsEntry;
  /** The symbol's logo, rendered at 20px (the widget bar's SymbolLogo). */
  logo: ReactNode;
  /** Width of the widget bar column, so Back to chart ends where the analysis area ends. */
  rightInset: number;
  onBack: () => void;
}

/** `components/financials-view.tsx`, mounted by ChartStage over grid columns 1-2. */
export interface FinancialsViewProps {
  /** Financials for a company, Profile for a fund: the tabs, and whether the body loads data. */
  kind: MetricsEntry;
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
}
