/**
 * The website's pure Financials view models and the chart geometry, shared by relative path
 * (docs/architecture/mobile.md, "Native app: package and composition"). The native Financials and
 * fund Profile screens import them from here, so every value equals the website's and
 * `pnpm typecheck` holds the shared files to this app's strict settings. Values only: native code
 * imports the website's types by relative path with `import type`.
 */
export {
  buildStatementTableModel,
  listDisplayedRows,
  listPeriodModes,
  listStatementKinds,
  readStatementTemplate,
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

// The chart geometry, and the Statistics, Dividends, Earnings and Segments models.
export {
  buildBarPath,
  buildBoundedSpanScale,
  buildBoundedValueScale,
  buildLinePath,
  formatPercentTicks,
  formatScaleTick,
  layoutBarSlots,
  resolveAxisValueKind,
  roundCoordinate,
} from '../../../../procharts/features/financials/lib/scale.ts';
export {
  AXIS_GAP,
  CARD_FRAME,
  FUND_DIVIDENDS_FRAME,
  LARGE_FRAME,
  PERIOD_LABEL_WRAP_PITCH,
  readLabelRow,
  readRuleRow,
  resolvePlotSpan,
  spanValueToY,
  SPLIT_FRAME,
  TOOLTIP_OFFSET,
  valueToY,
  wrapAxisLabel,
  wrapPeriodLabel,
} from '../../../../procharts/features/financials/lib/chart-frame.ts';
export {
  CARD_POINT_RADIUS,
  CENTRED_LABEL_FRAME,
  DONUT_TRACK_COLOR_VAR,
  DOT_PLOT_DOT_RADIUS,
  DOT_PLOT_LEGEND_ITEMS,
  DOT_PLOT_RING_RADIUS,
  LARGE_POINT_RADIUS,
  WATERFALL_HATCH_PERIOD,
  WATERFALL_SLOT,
} from '../../../../procharts/features/financials/lib/chart-marks.ts';
export {
  describePeriodRange,
  PERIODS_PER_PAGE,
  resolveChartWindow,
  resolveFirstSlot,
  resolvePageWindow,
} from '../../../../procharts/features/financials/lib/page-window.ts';
export {
  resolveForecastZone,
} from '../../../../procharts/features/financials/lib/forecast-zone.ts';
export {
  describeStackedPeriodRange,
  layoutStackedBar,
  layoutStackSegments,
  listPositiveStackTotals,
  PHONE_WINDOW_MAX_WIDTH,
  resolveBarSlotOptions,
  resolveColumnGap,
  resolveStackedColumnGap,
  STACKED_BAR_RADIUS,
} from '../../../../procharts/features/financials/lib/stacked-bars.ts';
export {
  buildWaterfallSteps,
  WATERFALL_ROLE_COLORS,
} from '../../../../procharts/features/financials/lib/waterfall.ts';
export {
  findDonutHit,
  layoutDonutArcs,
  MIN_ARC_SHARE,
  readPointerShare,
  resolveDonutGeometry,
} from '../../../../procharts/features/financials/lib/donut.ts';
export {
  describeBarLineFigures,
  describeDonutFigures,
  describeDotPlotFigures,
  describeWaterfallFigures,
  labelChartWithFigures,
  readSeriesFigure,
  readWaterfallStepFigure,
} from '../../../../procharts/features/financials/lib/chart-figure-text.ts';
export {
  buildStatisticsTabModel,
  STATISTICS_BADGE_TITLES,
} from '../../../../procharts/features/financials/lib/statistics-view-model.ts';
export {
  buildDividendsTabModel,
} from '../../../../procharts/features/financials/lib/dividends-view-model.ts';
export {
  buildEarningsTabModel,
  listEarningsPeriods,
  resolveEarningsPeriod,
} from '../../../../procharts/features/financials/lib/earnings-view-model.ts';
export {
  buildSegmentsTabModel,
} from '../../../../procharts/features/financials/lib/segments-view-model.ts';
export {
  listStatementChartColumns,
} from '../../../../procharts/features/financials/lib/statement-view-model.ts';
export {
  NO_STATEMENTS_COPY,
  TRADINGVIEW_UNAVAILABLE_COPY,
} from '../../../../procharts/features/financials/lib/overview/overview-copy.ts';
export {
  CARD_PERIOD_OPTIONS,
  listCardPeriods,
  listDividendCards,
  listOverviewSectionLinks,
  readCardMessage,
  resolveCardPeriod,
} from '../../../../procharts/features/financials/lib/overview/overview-layout.ts';
export {
  foldRevenueConversionSteps,
  isRevenueConversionFolded,
} from '../../../../procharts/features/financials/lib/overview/overview-sec.ts';
export {
  buildCapitalStructureLegendRows,
  buildCapitalStructureSteps,
  buildDividendSummaryArcs,
  buildDividendSummaryRows,
  buildOwnershipArcs,
  buildOwnershipLegendRows,
  buildValuationSummaryArcs,
  buildValuationSummaryRows,
  buildValuationSummaryTrack,
  describeOwnership,
  DIVIDEND_SUMMARY_COLOR_VARS,
  DIVIDEND_SUMMARY_LEGEND,
  formatOwnershipSegmentText,
  readRetainedShare,
  splitMetaText,
  toDotPoint,
  toRevenueConversionSteps,
  VALUATION_SUMMARY_COLOR_VARS,
  VALUATION_SUMMARY_LEGEND,
} from '../../../../procharts/features/financials/lib/overview/overview-chart-inputs.ts';
export {
  buildFundArcLabelPath,
  describeFundExposure,
  findFundSunburstMember,
  FUND_SUNBURST,
  FUND_SUNBURST_ARC_LABEL_MIN_LENGTH,
  FUND_SUNBURST_BOX_HEIGHT,
  FUND_SUNBURST_PHONE_LABEL_LEADING,
  layoutFundSunburstLabels,
} from '../../../../procharts/features/financials/lib/fund/fund-exposure.ts';
export {
  buildFundDividendColumns,
} from '../../../../procharts/features/financials/lib/fund/fund-payouts.ts';
export {
  buildFundTimeTicks,
  buildFundValueScale,
  buildFundValueTicks,
  DEFAULT_FUND_SERIES_RANGE,
  describeFundSeriesChart,
  findFundPointIndex,
  findFundTickSpan,
  findRangeStartDay,
  formatFundSeriesDate,
  formatFundSeriesValue,
  FUND_AUM_RANGES,
  FUND_BADGE_LABEL_CLEARANCE,
  FUND_FLOWS_RANGES,
  FUND_PRICE_TICK_SPACING,
  FUND_SERIES_AXIS_PADDING,
  FUND_SERIES_BADGE_HALF_HEIGHT,
  FUND_SERIES_DOT_RADIUS,
  FUND_SERIES_PLOT_HEIGHT,
  FUND_SERIES_RANGE_PHRASES,
  FUND_SERIES_TIME_ROW_HEIGHT,
  FUND_SERIES_TIP_GAP,
  FUND_TIME_TICK_SPACING,
  fundValueToY,
  isFundRangeAvailable,
  isFundRangeRising,
  isFundTickUnderBadge,
  resolveFundBarSpan,
  resolveFundPointX,
  resolveFundSlotWidth,
  selectFundRangeWindow,
  selectRangePoints,
  toDayNumber,
  toFundSeriesPoints,
} from '../../../../procharts/features/financials/lib/fund/fund-series-chart.ts';
export { formatCompactFigure } from '../../../../procharts/lib/financial-number-format.ts';
