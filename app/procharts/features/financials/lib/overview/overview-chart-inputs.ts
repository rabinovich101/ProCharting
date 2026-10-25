/**
 * What the Overview cards hand their charts (design/gallery/components/financials-overview.html):
 * Ownership's segments and side legend, Capital structure's waterfall steps and legend, the
 * Summary's rings, track, rows and chip legend, the Dividend summary's donut, chips and rows, the
 * Earnings cards' dot points and Revenue to profit conversion's steps. The web cards and the
 * native app's build them here, so both draw the same figures. Pure.
 */
import type {
  CapitalStructureModel,
  ChartLegendItem,
  DividendSummaryModel,
  DonutArcInput,
  DonutSegment,
  DonutTrackInput,
  DotPlotPointInput,
  EarningsPoint,
  FinancialsFigure,
  OwnershipModel,
  RevenueConversionModel,
  SideLegendRow,
  ValuationSummaryModel,
  WaterfallChartStep,
} from '../../types.ts';
import { WATERFALL_ROLE_COLORS } from '../waterfall.ts';
import { foldRevenueConversionSteps } from './overview-sec.ts';

// ---------------------------------------------------------------------------------------------
// Ownership
// ---------------------------------------------------------------------------------------------

/** For the accessible name: "80.53 M (94.85%)", or the value alone without a computable share. */
export const formatOwnershipSegmentText = (segment: DonutSegment): string =>
  segment.share === null ? segment.valueText : `${segment.valueText} (${segment.shareText})`;

/** The donut's name: "Ownership: Free Float shares 80.53 M (94.85%), Closely held shares …". */
export const describeOwnership = (model: OwnershipModel): string =>
  `Ownership: ${model.segments
    .map((segment) => `${segment.label} ${formatOwnershipSegmentText(segment)}`)
    .join(', ')}`;

/** Free float against closely held shares, end to end on one ring. */
export const buildOwnershipArcs = (model: OwnershipModel): DonutArcInput[] =>
  model.segments.map((segment) => ({
    id: segment.id,
    label: segment.label,
    colorVar: segment.colorVar,
    share: segment.share,
    valueText: segment.valueText,
    shareText: segment.share === null ? null : segment.shareText,
  }));

/** The side legend beside the donut: each count and, when computable, its share. */
export const buildOwnershipLegendRows = (model: OwnershipModel): SideLegendRow[] =>
  model.segments.map((segment) => ({
    id: segment.id,
    label: segment.label,
    valueText: segment.valueText,
    shareText: segment.share === null ? undefined : segment.shareText,
    colorVar: segment.colorVar,
  }));

// ---------------------------------------------------------------------------------------------
// Capital structure
// ---------------------------------------------------------------------------------------------

/** Market cap with Debt stacked on it, Cash hanging from that total, then Enterprise value. */
export const buildCapitalStructureSteps = (model: CapitalStructureModel): WaterfallChartStep[] => [
  {
    id: 'market-cap',
    label: 'Market cap',
    tooltipLabel: 'Market cap',
    kind: 'start',
    value: model.marketCap.value,
  },
  {
    id: 'debt',
    label: 'Debt',
    tooltipLabel: 'Debt',
    kind: 'increase',
    value: model.debt.value,
    stacksOnPrevious: true,
  },
  {
    id: 'cash',
    label: 'Cash & equivalents',
    tooltipLabel: 'Cash & equivalents',
    kind: 'decrease',
    value: model.cash.value === null ? null : -model.cash.value,
  },
  {
    id: 'enterprise-value',
    label: 'Enterprise value',
    tooltipLabel: 'Enterprise value',
    kind: 'subtotal',
    value: model.enterpriseValue.value,
  },
];

/**
 * The side legend: the amounts unsigned, each in its step's role colour, Enterprise value as the
 * total row.
 */
export const buildCapitalStructureLegendRows = (model: CapitalStructureModel): SideLegendRow[] => [
  {
    id: 'market-cap',
    label: 'Market cap',
    valueText: model.marketCap.text,
    colorVar: WATERFALL_ROLE_COLORS.start,
  },
  {
    id: 'debt',
    label: 'Debt',
    valueText: model.debt.text,
    colorVar: WATERFALL_ROLE_COLORS.add,
  },
  {
    id: 'cash',
    label: 'Cash & equivalents',
    valueText: model.cash.text,
    colorVar: WATERFALL_ROLE_COLORS.subtract,
  },
  {
    id: 'enterprise-value',
    label: 'Enterprise value',
    valueText: model.enterpriseValue.text,
    colorVar: WATERFALL_ROLE_COLORS.total,
    isTotal: true,
  },
];

// ---------------------------------------------------------------------------------------------
// Summary (valuation)
// ---------------------------------------------------------------------------------------------

/**
 * The Summary's colours: revenue series 1, net income TradingView's red whatever its sign (DESIGN
 * § Financials view, deviations), the market-cap track's mark grey.
 */
export const VALUATION_SUMMARY_COLOR_VARS = {
  revenue: '--viz-series-1',
  netIncome: '--viz-miss',
  marketCap: '--viz-estimate-mark',
} as const;

/** A tooltip unit (an arc's or the track's): the currency, or none after "—". */
const readCurrencyUnit = (figure: FinancialsFigure, currency: string) =>
  figure.value === null ? null : currency;

/** TTM revenue and net income as percents of market cap, one arc per ring. */
export const buildValuationSummaryArcs = (model: ValuationSummaryModel): DonutArcInput[] => [
  {
    id: 'revenue',
    label: 'Revenue (TTM)',
    colorVar: VALUATION_SUMMARY_COLOR_VARS.revenue,
    share: model.revenueShare,
    valueText: model.revenueTtm.text,
    unit: readCurrencyUnit(model.revenueTtm, model.currency),
  },
  {
    id: 'net-income',
    label: 'Net income (TTM)',
    colorVar: VALUATION_SUMMARY_COLOR_VARS.netIncome,
    share: model.netIncomeShare,
    valueText: model.netIncomeTtm.text,
    unit: readCurrencyUnit(model.netIncomeTtm, model.currency),
  },
];

/** The market-cap track's tooltip. */
export const buildValuationSummaryTrack = (model: ValuationSummaryModel): DonutTrackInput => ({
  label: 'Market Cap',
  valueText: model.marketCap.text,
  unit: readCurrencyUnit(model.marketCap, model.currency),
});

/** P/E and P/S beside the donut, with no dots. */
export const buildValuationSummaryRows = (model: ValuationSummaryModel): SideLegendRow[] => [
  {
    id: 'price-to-earnings',
    label: 'Price to earning ratio (P/E)',
    valueText: model.priceToEarnings.text,
  },
  {
    id: 'price-to-sales',
    label: 'Price to sales ratio (P/S)',
    valueText: model.priceToSales.text,
  },
];

/** The chip legend under the donut, TradingView's order. */
export const VALUATION_SUMMARY_LEGEND: readonly ChartLegendItem[] = [
  { id: 'market-cap', label: 'Market Cap', colorVar: VALUATION_SUMMARY_COLOR_VARS.marketCap },
  { id: 'net-income', label: 'Net income', colorVar: VALUATION_SUMMARY_COLOR_VARS.netIncome },
  { id: 'revenue', label: 'Revenue', colorVar: VALUATION_SUMMARY_COLOR_VARS.revenue },
];

// ---------------------------------------------------------------------------------------------
// Dividend summary
// ---------------------------------------------------------------------------------------------

/**
 * The payout arc and the centre in the beat colour. The retained arc fills the rest of the ring;
 * its legend dot and tooltip swatch is the mark grey.
 */
export const DIVIDEND_SUMMARY_COLOR_VARS = {
  payout: '--viz-beat',
  retained: '--viz-estimate',
  retainedMark: '--viz-estimate-mark',
} as const;

/** The share of earnings retained: what the payout leaves of 100, never below 0. */
export const readRetainedShare = (model: DividendSummaryModel): number | null =>
  model.payoutShare === null ? null : Math.max(0, 100 - model.payoutShare);

/** The payout ratio and the earnings retained, end to end on one ring. */
export const buildDividendSummaryArcs = (model: DividendSummaryModel): DonutArcInput[] => [
  {
    id: 'payout',
    label: 'Payout ratio (TTM)',
    colorVar: DIVIDEND_SUMMARY_COLOR_VARS.payout,
    share: model.payoutShare,
    valueText: model.payoutText,
  },
  {
    id: 'retained',
    label: 'Earnings retained',
    colorVar: DIVIDEND_SUMMARY_COLOR_VARS.retained,
    share: readRetainedShare(model),
    valueText: model.retainedText,
    swatchColorVar: DIVIDEND_SUMMARY_COLOR_VARS.retainedMark,
  },
];

/** The chip legend under the donut. */
export const DIVIDEND_SUMMARY_LEGEND: readonly ChartLegendItem[] = [
  {
    id: 'retained',
    label: 'Earnings retained',
    colorVar: DIVIDEND_SUMMARY_COLOR_VARS.retainedMark,
  },
  { id: 'payout', label: 'Payout ratio (TTM)', colorVar: DIVIDEND_SUMMARY_COLOR_VARS.payout },
];

/** The four rows beside the donut, with no dots. */
export const buildDividendSummaryRows = (model: DividendSummaryModel): SideLegendRow[] => [
  { id: 'yield', label: 'Dividend yield TTM', valueText: model.yieldTtmText },
  { id: 'last-payment', label: 'Last payment', valueText: model.lastPaymentText },
  { id: 'ex-date', label: 'Last ex-dividend date', valueText: model.lastExDateText },
  { id: 'payment-date', label: 'Last payment date', valueText: model.lastPaymentDateText },
];

// ---------------------------------------------------------------------------------------------
// Earnings and Revenue to profit conversion
// ---------------------------------------------------------------------------------------------

/** "Next: Nov 5, 2026" → the muted key "Next:" and the ink value "Nov 5, 2026". */
export const splitMetaText = (text: string): { key: string; value: string } => {
  const index = text.indexOf(': ');
  return index < 0
    ? { key: '', value: text }
    : { key: text.slice(0, index + 1), value: text.slice(index + 2) };
};

/** An earnings point as the dot plot draws it and its tooltip prints it. */
export const toDotPoint = (point: EarningsPoint): DotPlotPointInput => ({
  id: point.period,
  label: point.label,
  actual: point.actual,
  estimate: point.estimate,
  isReported: point.isReported,
  tooltip: {
    dateText: point.dateText,
    actualText: point.actualText,
    estimateText: point.estimateText,
    surpriseText: point.surprise?.text ?? null,
    surprisePercentText: point.surprisePercent?.text ?? null,
    isBeat: point.isBeat,
  },
});

/**
 * Revenue to profit conversion's waterfall steps: the model's eight, or, where TradingView draws
 * five columns (`isRevenueConversionFolded`), Gross profit to Net income folded into Expenses &
 * adjustments.
 */
export const toRevenueConversionSteps = (
  model: RevenueConversionModel,
  isFolded: boolean,
): WaterfallChartStep[] =>
  (isFolded ? foldRevenueConversionSteps(model.steps) : model.steps).map((step) => ({
    id: step.id,
    label: step.label,
    tooltipLabel: step.label,
    kind: step.kind,
    value: step.value,
  }));
