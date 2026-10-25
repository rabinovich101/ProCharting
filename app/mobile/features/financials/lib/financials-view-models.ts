/**
 * The website's pure Financials view models, shared by relative path (docs/architecture/mobile.md,
 * "Native app: package and composition"). The native Overview, Statements and fund Profile screens
 * import them from here, so every value equals the website's and `pnpm typecheck` holds the shared
 * files to this app's strict settings.
 */
export {
  buildStatementTableModel,
  listDisplayedRows,
  listPeriodModes,
  listStatementKinds,
  STATEMENT_LABELS,
} from '../../../../procharts/features/financials/lib/statement-view-model.ts';
export { buildOverviewModel } from '../../../../procharts/features/financials/lib/overview-view-model.ts';
export {
  listKeyFactSlots,
  resolveSectionView,
} from '../../../../procharts/features/financials/lib/overview/overview-layout.ts';
export {
  hasPendingSection,
  isFundScanMissing,
} from '../../../../procharts/features/financials/lib/financials-poll.ts';
export { NO_VALUE } from '../../../../procharts/lib/financial-number-format.ts';
export {
  readFundDocumentState,
  readFundScanState,
  readFundSeriesState,
} from '../../../../procharts/features/financials/lib/fund/fund-document.ts';
export {
  buildFundKeyStats,
  buildFundReturnsRows,
  FUND_RETURN_COLUMNS,
} from '../../../../procharts/features/financials/lib/fund/fund-key-stats.ts';
export { buildFundInfoRows } from '../../../../procharts/features/financials/lib/fund/fund-info.ts';
export { buildFundClassificationRows } from '../../../../procharts/features/financials/lib/fund/fund-classification.ts';
export { buildFundRegionRows } from '../../../../procharts/features/financials/lib/fund/fund-regions.ts';
export { buildFundExposure } from '../../../../procharts/features/financials/lib/fund/fund-exposure.ts';
export { buildFundPayoutRows } from '../../../../procharts/features/financials/lib/fund/fund-payouts.ts';
export {
  buildFundHoldingRows,
  DEFAULT_FUND_HOLDINGS_SORT,
  describeFundHoldingsAsOf,
  describeFundHoldingsCut,
  describeFundHoldingsTotal,
  nextFundHoldingsSort,
  sortFundHoldingRows,
} from '../../../../procharts/features/financials/lib/fund/fund-holdings.ts';
export { isExchangeTradedNote } from '../../../../../packages/scanner-core/src/financials/document.ts';
export { FUND_PAYOUTS_SHOWN } from '../../../../procharts/features/financials/lib/fund/fund-payouts.ts';
export { formatPercentFigure } from '../../../../procharts/lib/financial-number-format.ts';
