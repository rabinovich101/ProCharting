import assert from 'node:assert/strict';
import test from 'node:test';
import { loadReadyFixture } from '../../procharts/tests/fixtures/financials/financials-fixtures.mts';
import * as door from '../features/financials/lib/financials-view-models.ts';

// The chart geometry the native charts read through the door, at the plots of
// design/gallery/components/native-financials.html at 402 × 874 (a 370 content width). The
// gallery measured its axis labels in Rubik, so these pins take its axis widths as given: what
// they hold is the geometry after the axis, whatever font measures it. The bars take
// TradingView's slot / 22 inset (G2b); the gallery's paths still show the slot / 24 ones until
// G5 redraws it.

const {
  buildFundValueScale,
  buildFundValueTicks,
  fundValueToY,
  isFundTickUnderBadge,
  layoutBarSlots,
  readFundSeriesState,
  resolveBarSlotOptions,
  resolveColumnGap,
  roundCoordinate,
  selectFundRangeWindow,
  toFundSeriesPoints,
} = door;

/** A bar slot's left and right edges as the gallery's paths print them. */
const readSlotEdges = (slot: { x: number; width: number } | undefined, plotLeft = 0) => {
  assert.ok(slot);
  return [roundCoordinate(plotLeft + slot.x), roundCoordinate(plotLeft + slot.x + slot.width)];
};

const PHONE_WINDOW = { isPhoneWindow: true, windowWidth: 402, areaWidth: 402 };

test('Statements quarterly: a 295.5 plot of seven columns, five bars from +8.24 (M8.24 … 13)', () => {
  const pitch = 295.5 / 7;
  assert.equal(roundCoordinate(pitch), 42.21);
  const [first] = layoutBarSlots(pitch, 5, resolveBarSlotOptions(16));
  assert.deepEqual(readSlotEdges(first), [8.24, 13]);
  assert.equal(roundCoordinate(first?.width ?? Number.NaN), 4.77);
});

test('fund dividends: a 328.6 plot of seven distributions, one 28.13 bar from +9.41', () => {
  const pitch = 328.6 / 7;
  assert.equal(roundCoordinate(pitch), 46.94);
  const gap = resolveColumnGap({ rule: 'fund', ...PHONE_WINDOW });
  const [slot] = layoutBarSlots(pitch, 1, resolveBarSlotOptions(gap));
  assert.deepEqual(readSlotEdges(slot), [9.41, 37.54]);
  assert.equal(roundCoordinate(slot?.width ?? Number.NaN), 28.13);
});

test("Earnings EPS annual (AAOI): the forecast zone on a 320.9 plot, the chip at 252.14", () => {
  const model = door.buildEarningsTabModel({
    response: loadReadyFixture('aaoi'),
    isPolling: false,
    nowMs: Date.parse('2026-10-25T16:00:00Z'),
  });
  assert.equal(model.kind, 'ready');
  if (model.kind !== 'ready') return;
  const annual = model.blocks[0].annual;
  assert.equal(annual?.status, 'ready');
  if (annual?.status !== 'ready') return;
  const { columns, forecastFromIndex } = annual.model;
  const pageWindow = door.resolvePageWindow(columns.length, 0);
  const zone = door.resolveForecastZone({
    pageWindow,
    forecastFromIndex,
    firstSlot: door.resolveFirstSlot(pageWindow),
    pitch: 320.9 / 7,
  });
  assert.ok(zone);
  assert.deepEqual(
    [zone.left, zone.width, zone.chipLeft].map(roundCoordinate),
    [183.37, 137.53, 252.14],
  );
});

test('Performance (AAOI): the plot between a 30.2 and a 56.3 axis, two 15.59 bars from +8.78', () => {
  const plot = door.resolvePlotSpan(370, 30.2, 56.3);
  assert.deepEqual([plot.left, roundCoordinate(plot.width)], [46.2, 251.5]);
  const pitch = plot.width / 5;
  assert.equal(roundCoordinate(pitch), 50.3);
  const [revenue] = layoutBarSlots(pitch, 2, resolveBarSlotOptions(16));
  // The Revenue 2021 bar: M54.98 … 70.57 (the gallery's slot / 24 path is M54.91 … 70.64).
  assert.deepEqual(readSlotEdges(revenue, plot.left), [54.98, 70.57]);
  assert.equal(roundCoordinate(revenue?.width ?? Number.NaN), 15.59);
});

test('a 402 window: column gap 16 on both rules, no inset floor, Revenue to profit folded', () => {
  assert.equal(resolveColumnGap({ rule: 'stock', ...PHONE_WINDOW }), 16);
  assert.equal(resolveColumnGap({ rule: 'fund', ...PHONE_WINDOW }), 16);
  assert.deepEqual(resolveBarSlotOptions(16), { columnPadding: 8, insetFloor: 0 });
  assert.equal(door.isRevenueConversionFolded(PHONE_WINDOW), true);
  assert.equal(402 <= door.PHONE_WINDOW_MAX_WIDTH, true);
});

test('AUM 1M: the last-value badge drops exactly the label under it (SPY "820 B", VXX "500 M")', () => {
  const coveredLabels = (fixture: string) => {
    const state = readFundSeriesState(loadReadyFixture(fixture), false);
    assert.equal(state.status, 'ready');
    if (state.status !== 'ready') return [];
    const { points } = selectFundRangeWindow(toFundSeriesPoints(state.document.aum), '1M');
    const scale = buildFundValueScale(
      points.map((point) => point.value),
      door.FUND_SERIES_PLOT_HEIGHT,
    );
    const last = points.at(-1);
    assert.ok(scale && last);
    const badgeCentre = roundCoordinate(fundValueToY(scale, last.value));
    return buildFundValueTicks(scale)
      .filter((tick) => isFundTickUnderBadge(tick.y, badgeCentre))
      .map((tick) => tick.label);
  };
  assert.deepEqual(coveredLabels('spy'), ['820 B']);
  assert.deepEqual(coveredLabels('vxx'), ['500 M']);
});

test("a percent axis rounds a tie up on an engine whose Intl rounds it to even (Hermes)", () => {
  const { NumberFormat } = Intl;
  const { toLocaleString } = Number.prototype;
  const halfEven = (options?: Intl.NumberFormatOptions) =>
    ({ ...options, roundingMode: 'halfEven' }) as Intl.NumberFormatOptions;
  Intl.NumberFormat = function (locales?: string | string[], options?: Intl.NumberFormatOptions) {
    return new NumberFormat(locales, halfEven(options));
  } as typeof Intl.NumberFormat;
  Number.prototype.toLocaleString = function (
    this: number,
    locales?: string | string[],
    options?: Intl.NumberFormatOptions,
  ) {
    return toLocaleString.call(this, locales, halfEven(options));
  };
  try {
    assert.equal((0.125).toLocaleString('en-US', { maximumFractionDigits: 2 }), '0.12');
    assert.equal((2.5).toLocaleString('en-US', { maximumFractionDigits: 0 }), '2');
    assert.deepEqual(door.formatPercentTicks([0.125, 0.1, 0.075, 0.05, 0.025]), [
      '0.13%',
      '0.10%',
      '0.08%',
      '0.05%',
      '0.03%',
    ]);
    assert.equal(door.formatScaleTick(-0.125, 'percent', 0.07), '−0.13%');
    assert.equal(door.formatScaleTick(2.5, 'percent', 1), '3%');
    assert.equal(door.formatScaleTick(1234.5, 'percent', 17), '1,235%');
  } finally {
    Intl.NumberFormat = NumberFormat;
    Number.prototype.toLocaleString = toLocaleString;
  }
});

/** Every value the native charts and the four report pills read through the door. */
const CHART_DOOR_EXPORTS = [
  'buildBarPath',
  'buildBoundedSpanScale',
  'buildBoundedValueScale',
  'buildLinePath',
  'formatPercentTicks',
  'formatScaleTick',
  'layoutBarSlots',
  'resolveAxisValueKind',
  'roundCoordinate',
  'AXIS_GAP',
  'CARD_FRAME',
  'FUND_DIVIDENDS_FRAME',
  'LARGE_FRAME',
  'PERIOD_LABEL_WRAP_PITCH',
  'readLabelRow',
  'readRuleRow',
  'resolvePlotSpan',
  'spanValueToY',
  'SPLIT_FRAME',
  'TOOLTIP_OFFSET',
  'valueToY',
  'wrapAxisLabel',
  'wrapPeriodLabel',
  'CARD_POINT_RADIUS',
  'CENTRED_LABEL_FRAME',
  'DONUT_TRACK_COLOR_VAR',
  'DOT_PLOT_DOT_RADIUS',
  'DOT_PLOT_LEGEND_ITEMS',
  'DOT_PLOT_RING_RADIUS',
  'LARGE_POINT_RADIUS',
  'WATERFALL_HATCH_PERIOD',
  'WATERFALL_SLOT',
  'describePeriodRange',
  'PERIODS_PER_PAGE',
  'resolveChartWindow',
  'resolveFirstSlot',
  'resolvePageWindow',
  'resolveForecastZone',
  'describeStackedPeriodRange',
  'layoutStackedBar',
  'layoutStackSegments',
  'listPositiveStackTotals',
  'PHONE_WINDOW_MAX_WIDTH',
  'resolveBarSlotOptions',
  'resolveColumnGap',
  'resolveStackedColumnGap',
  'STACKED_BAR_RADIUS',
  'buildWaterfallSteps',
  'WATERFALL_ROLE_COLORS',
  'findDonutHit',
  'layoutDonutArcs',
  'MIN_ARC_SHARE',
  'readPointerShare',
  'resolveDonutGeometry',
  'describeBarLineFigures',
  'describeDonutFigures',
  'describeDotPlotFigures',
  'describeWaterfallFigures',
  'labelChartWithFigures',
  'readSeriesFigure',
  'readWaterfallStepFigure',
  'buildStatisticsTabModel',
  'STATISTICS_BADGE_TITLES',
  'buildDividendsTabModel',
  'buildEarningsTabModel',
  'listEarningsPeriods',
  'resolveEarningsPeriod',
  'buildSegmentsTabModel',
  'listStatementChartColumns',
  'NO_STATEMENTS_COPY',
  'TRADINGVIEW_UNAVAILABLE_COPY',
  'CARD_PERIOD_OPTIONS',
  'listCardPeriods',
  'listDividendCards',
  'listOverviewSectionLinks',
  'readCardMessage',
  'resolveCardPeriod',
  'foldRevenueConversionSteps',
  'isRevenueConversionFolded',
  'buildCapitalStructureLegendRows',
  'buildCapitalStructureSteps',
  'buildDividendSummaryArcs',
  'buildDividendSummaryRows',
  'buildOwnershipArcs',
  'buildOwnershipLegendRows',
  'buildValuationSummaryArcs',
  'buildValuationSummaryRows',
  'buildValuationSummaryTrack',
  'describeOwnership',
  'DIVIDEND_SUMMARY_COLOR_VARS',
  'DIVIDEND_SUMMARY_LEGEND',
  'formatOwnershipSegmentText',
  'readRetainedShare',
  'splitMetaText',
  'toDotPoint',
  'toRevenueConversionSteps',
  'VALUATION_SUMMARY_COLOR_VARS',
  'VALUATION_SUMMARY_LEGEND',
  'buildFundArcLabelPath',
  'describeFundExposure',
  'findFundSunburstMember',
  'FUND_SUNBURST',
  'FUND_SUNBURST_ARC_LABEL_MIN_LENGTH',
  'FUND_SUNBURST_BOX_HEIGHT',
  'FUND_SUNBURST_PHONE_LABEL_LEADING',
  'layoutFundSunburstLabels',
  'buildFundDividendColumns',
  'buildFundTimeTicks',
  'buildFundValueScale',
  'buildFundValueTicks',
  'DEFAULT_FUND_SERIES_RANGE',
  'describeFundSeriesChart',
  'findFundPointIndex',
  'findFundTickSpan',
  'findRangeStartDay',
  'formatFundSeriesDate',
  'formatFundSeriesValue',
  'FUND_AUM_RANGES',
  'FUND_BADGE_LABEL_CLEARANCE',
  'FUND_FLOWS_RANGES',
  'FUND_PRICE_TICK_SPACING',
  'FUND_SERIES_AXIS_PADDING',
  'FUND_SERIES_BADGE_HALF_HEIGHT',
  'FUND_SERIES_DOT_RADIUS',
  'FUND_SERIES_PLOT_HEIGHT',
  'FUND_SERIES_RANGE_PHRASES',
  'FUND_SERIES_TIME_ROW_HEIGHT',
  'FUND_SERIES_TIP_GAP',
  'FUND_TIME_TICK_SPACING',
  'fundValueToY',
  'isFundRangeAvailable',
  'isFundRangeRising',
  'isFundTickUnderBadge',
  'resolveFundBarSpan',
  'resolveFundPointX',
  'resolveFundSlotWidth',
  'selectFundRangeWindow',
  'selectRangePoints',
  'toDayNumber',
  'toFundSeriesPoints',
  'formatCompactFigure',
] as const;

test('every value the charts read is exported from the door, and none is undefined', () => {
  const exported: Record<string, unknown> = door;
  for (const name of CHART_DOOR_EXPORTS) {
    assert.ok(name in exported, `${name} is not exported`);
    assert.notEqual(exported[name], undefined, name);
  }
  for (const [name, value] of Object.entries(exported)) {
    assert.notEqual(value, undefined, name);
  }
});
