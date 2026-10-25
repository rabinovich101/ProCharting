import type {
  FinancialsTabId,
  MetricsEntry,
} from '../../../../procharts/features/financials/types.ts';

/** The symbol page's tabs under the quote (DESIGN.md "Native app financials and fund Profile"). */
export type SymbolPageTabId = 'overview' | 'financials' | 'profile' | 'holdings';

export interface SymbolPageTab {
  id: SymbolPageTabId;
  label: string;
}

const STOCK_TABS: readonly SymbolPageTab[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'financials', label: 'Financials' },
];

const FUND_TABS: readonly SymbolPageTab[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'profile', label: 'Profile' },
  { id: 'holdings', label: 'Holdings' },
];

/**
 * TradingView's phone page tabs: a stock Overview | Financials, a fund (ETF, ETN) Overview |
 * Profile | Holdings. No row while the listing's kind loads, or for a symbol without either.
 */
export const listSymbolPageTabs = (
  entry: MetricsEntry | 'pending' | null,
): readonly SymbolPageTab[] =>
  entry === 'financials' ? STOCK_TABS : entry === 'profile' ? FUND_TABS : [];

/**
 * The tab to show. A ready answer can flip the kind (an ETF the directory had no type for), as on
 * the website, where the open view stays open as the other kind: Financials becomes Profile and
 * Profile or Holdings becomes Financials. A tab the row lacks otherwise falls back to Overview.
 */
export const resolveSymbolPageTab = (
  selected: SymbolPageTabId,
  tabs: readonly SymbolPageTab[],
): SymbolPageTabId => {
  if (tabs.some((tab) => tab.id === selected)) return selected;
  if (selected === 'financials' && tabs.some((tab) => tab.id === 'profile')) return 'profile';
  if (selected !== 'overview' && tabs.some((tab) => tab.id === 'financials')) return 'financials';
  return 'overview';
};

/** Every tab but Overview reads `/api/financials`. */
export const readsFinancials = (tab: SymbolPageTabId): boolean => tab !== 'overview';

/** A Financials pill: `built` is false until the wave that draws it ships. */
export interface FinancialsPill {
  id: FinancialsTabId;
  label: string;
  built: boolean;
}

/**
 * The Financials tab's six pills in TradingView's order (its seventh, Estimates, has no data here).
 * Phase 7 wave 5 drew Overview (Key facts) and Statements; wave 6 draws Statistics, Dividends,
 * Earnings and Segments and the charts, so every pill is built.
 */
export const FINANCIALS_PILLS: readonly FinancialsPill[] = [
  { id: 'overview', label: 'Overview', built: true },
  { id: 'statements', label: 'Statements', built: true },
  { id: 'statistics', label: 'Statistics', built: true },
  { id: 'dividends', label: 'Dividends', built: true },
  { id: 'earnings', label: 'Earnings', built: true },
  { id: 'segments', label: 'Segments', built: true },
];
