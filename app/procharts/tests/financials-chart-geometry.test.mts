import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CARD_FRAME,
  CATEGORY_LABEL_INSET,
  FUND_DIVIDENDS_FRAME,
  LABEL_BOX_RISE,
  LARGE_FRAME,
  PERIOD_LABEL_INSET,
  PERIOD_LABEL_WRAP_PITCH,
  SPLIT_FRAME,
  readLabelBoxTop,
  readLabelRow,
  readRuleRow,
  readXLabelBoxTop,
  readValueRow,
  resolvePlotSpan,
  snapRuleBox,
  spanValueToY,
  splitAfterSlashes,
  valueToY,
  wrapAxisLabel,
  wrapMeasuredPeriodLabel,
  wrapPeriodLabel,
} from '../features/financials/lib/chart-frame.ts';
import {
  ceilToLayoutUnit,
  layoutBarColumns,
  layoutDashedBorder,
  layoutPageColumns,
  readConnectorWidth,
  resolveBarColumnOptions,
  resolveWaterfallColumnOptions,
  type BarColumn,
} from '../features/financials/lib/column-layout.ts';
import {
  findDonutHit,
  layoutDonutArcs,
  readPointerShare,
  resolveDonutGeometry,
} from '../features/financials/lib/donut.ts';
import {
  buildBarPath,
  buildBoundedSpanScale,
  buildBoundedValueScale,
  buildLinePath,
  formatChartValue,
  formatPercentTicks,
  formatScaleTick,
  hasChartValueUnit,
  layoutBarSlots,
  readBarBox,
  readBarEnds,
  resolveAxisValueKind,
  roundCoordinate,
  snapToDevicePixel,
} from '../features/financials/lib/scale.ts';
import { buildWaterfallSteps } from '../features/financials/lib/waterfall.ts';
import {
  resolveBarSlotOptions,
  resolveColumnGap,
} from '../features/financials/lib/stacked-bars.ts';
import { resolveForecastZone } from '../features/financials/lib/forecast-zone.ts';
import {
  PERIODS_PER_PAGE,
  resolveChartWindow,
  resolveFirstSlot,
  resolvePageWindow,
} from '../features/financials/lib/page-window.ts';
import { MINUS_SIGN, formatFixed } from '../lib/financial-number-format.ts';
import { loadReadyFixture } from './fixtures/financials/financials-fixtures.mts';

// Geometry of the Phase 3 chart primitives against design/gallery/components/financials-charts.html
// and financials-overview.html. Values are the specimens' (AAOI, 2026-10-09 captures).

const round = (value: number) => roundCoordinate(value);
/** Grouped bar slot options at a phone window this wide. */
const readPhoneBarSlotOptions = (windowWidth: number) =>
  resolveBarSlotOptions(
    resolveColumnGap({ rule: 'stock', isPhoneWindow: true, windowWidth, areaWidth: windowWidth }),
  );

test('scale ticks print figures, ratios and percents at one precision per axis', () => {
  assert.equal(formatScaleTick(600e6), '600.00\u202fM');
  assert.equal(formatScaleTick(-200e6), '−200.00\u202fM');
  assert.equal(formatScaleTick(0), '0.00');
  assert.equal(formatScaleTick(6.4, 'ratio'), '6.40');
  assert.equal(formatScaleTick(1200, 'ratio'), '1,200.00');
  // A percent value axis: a whole step prints whole percents (percent lines use
  // `formatPercentTicks`).
  assert.equal(formatScaleTick(-8, 'percent', 17), '−8%');
  assert.equal(formatScaleTick(-76, 'percent', 17), '−76%');
  // A fractional step prints two decimals on every rule.
  assert.equal(formatScaleTick(0.63, 'percent', 0.07), '0.63%');
  assert.equal(formatScaleTick(1, 'percent', 0.5), '1.00%');
  assert.equal(formatScaleTick(-0.001, 'percent', 0.07), '0.00%');
});

/** The percent rule as it printed before it rounded through `formatFixed` (V8's Intl rounding). */
const formatPercentTickWithIntl = (value: number, fractionDigits: number) => {
  const digits = Math.abs(value).toLocaleString('en-US', {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  });
  const isZero = Number(Math.abs(value).toFixed(fractionDigits)) === 0;
  return `${value < 0 && !isZero ? MINUS_SIGN : ''}${digits}%`;
};

const PERCENT_TICK_PINS = [1234.5, -0.125, 0.125, 0, 99.995, -12.3456];

test("percent rules print V8's digits: grouping, U+2212 and ties rounded up", () => {
  for (const value of PERCENT_TICK_PINS) {
    for (const fractionDigits of [0, 1, 2]) {
      const magnitude = Math.abs(value);
      assert.equal(
        formatFixed(magnitude, fractionDigits),
        magnitude.toLocaleString('en-US', {
          minimumFractionDigits: fractionDigits,
          maximumFractionDigits: fractionDigits,
        }),
        `${value} at ${fractionDigits}`,
      );
    }
    assert.equal(formatScaleTick(value, 'percent', 17), formatPercentTickWithIntl(value, 0));
    assert.equal(formatScaleTick(value, 'percent', 0.07), formatPercentTickWithIntl(value, 2));
  }
  assert.equal(formatScaleTick(1234.5, 'percent', 17), '1,235%');
  assert.equal(formatScaleTick(-0.125, 'percent', 0.07), '−0.13%');
  assert.equal(formatScaleTick(99.995, 'percent', 0.07), '100.00%');
  assert.equal(formatScaleTick(-12.3456, 'percent', 17), '−12%');
  // One decimal: the Dividends tab's 2.4 … 0.0 by 0.6.
  const oneDecimal = [2.4, 1.8, 1.2, 0.6, 0];
  assert.deepEqual(formatPercentTicks(oneDecimal), ['2.4%', '1.8%', '1.2%', '0.6%', '0.0%']);
  assert.deepEqual(
    formatPercentTicks(oneDecimal),
    oneDecimal.map((tick) => formatPercentTickWithIntl(tick, 1)),
  );
  const twoDecimals = [0.75, 0.65, 0.55, 0.45, 0.35];
  assert.deepEqual(
    formatPercentTicks(twoDecimals),
    twoDecimals.map((tick) => formatPercentTickWithIntl(tick, 2)),
  );
});

test('tooltip figures: money, per-share, a bare ratio, percent without a plus sign', () => {
  assert.equal(formatChartValue(455.71e6, 'money'), '455.71\u202fM');
  assert.equal(formatChartValue(0.94, 'per-share'), '0.94');
  assert.equal(formatChartValue(6.152, 'ratio'), '6.15');
  assert.equal(formatChartValue(-8.389, 'percent'), '−8.39%');
  assert.equal(formatChartValue(0.55, 'percent'), '0.55%');
  assert.equal(formatChartValue(null, 'money'), '—');
  // Money and per-share figures carry the currency; the axis prints per-share and ratios plain.
  assert.deepEqual(
    (['money', 'per-share', 'ratio', 'percent'] as const).map((kind) => [
      hasChartValueUnit(kind),
      resolveAxisValueKind(kind),
    ]),
    [
      [true, 'figure'],
      [true, 'ratio'],
      [false, 'ratio'],
      [false, 'percent'],
    ],
  );
});

test('value rows: P/S 6.15 on a 1.6 step, net margin −8.39% on the axis without zero', () => {
  const scale = buildBoundedValueScale([0.5, 2.9, 6.15]);
  assert.equal(scale.step, 1.6);
  assert.equal(round(valueToY(CARD_FRAME, scale, 6.15)), 13.04);
  // Revenue to profit: 455.71 M on a 160 M step with zero on the 4th value row.
  const waterfallScale = buildBoundedValueScale([455.71e6, -54.6e6]);
  assert.equal(waterfallScale.step, 160e6);
  assert.equal(round(valueToY(CARD_FRAME, waterfallScale, 455.71e6)), 12.9);
  // −8.39 floors to −8 at the top; 66.88 over four bands rounds to 17.
  const span = buildBoundedSpanScale([-74.88, -8.39]);
  assert.equal(round(spanValueToY(CARD_FRAME, span, -8.39)), 8.74);
  assert.equal(round(spanValueToY(CARD_FRAME, span, -76)), 137);
});

test('value rows on a bounded axis: zero on its row, every column on the same scale', () => {
  // AAOI Annual EPS on the Earnings tab: 12 / 8 / 4 / 0 / −4, zero on the 4th value row (104.75).
  const eps = buildBoundedValueScale([10.67, -1.116233]);
  assert.equal(round(valueToY(LARGE_FRAME, eps, 0)), 104.75);
  assert.equal(round(valueToY(LARGE_FRAME, eps, 10.67)), 18.72);
  assert.equal(round(valueToY(LARGE_FRAME, eps, -1.116233)), 113.75);
  // The AAPL Dividends yield line: 0.8 … 0 by 0.2, zero on the bottom row; FY2020's 0.71.
  const yieldScale = buildBoundedValueScale([0.708051300320627, 0.399279730681907]);
  assert.equal(round(valueToY(LARGE_FRAME, yieldScale, 0.708051300320627)), 22.83);
  assert.equal(round(valueToY(LARGE_FRAME, yieldScale, 0)), 137);
});

test("frames: the rules centred on TradingView's rule boxes, cards and large charts alike", () => {
  // Its boxes sit at −1 / 31.5 / 64 / 96.5 / 129 under the pane's top: at a device pixel ratio
  // of 2 they paint 39.5–40.5 and 104.5–105.5 on a card as on Statements.
  assert.deepEqual(CARD_FRAME.gridRows, [7.5, 40, 72.5, 105, 137.5]);
  assert.deepEqual(CARD_FRAME.gridRows, CARD_FRAME.ruleRows);
  assert.deepEqual(LARGE_FRAME.gridRows, LARGE_FRAME.ruleRows);
  assert.deepEqual(SPLIT_FRAME.gridRows, [0.5, 33, 65.5, 98, 130.5]);
  assert.deepEqual(FUND_DIVIDENDS_FRAME.gridRows, [8.5, 41, 73.5, 106, 138.5]);
  assert.equal(CARD_FRAME.height, 161);
  assert.equal(LARGE_FRAME.height, 162);
});

test("rules: TradingView's 1px rule box, each edge snapped half up to a device pixel", () => {
  const boxes = (rows: readonly number[], ratio: number) =>
    rows.map((row) => {
      const { top, height } = snapRuleBox(row, ratio);
      return [top, height];
    });
  // TradingView in system Chrome, AAOI at 1916 (2026-11-01): one row per rule, 7 / 40 / 72 / 105
  // / 137 on the cards and Statements at a ratio of 1; 39.5-40.5 and 104.5-105.5 at a real 2.
  assert.deepEqual(boxes(LARGE_FRAME.gridRows, 1), [
    [7, 1],
    [40, 1],
    [72, 1],
    [105, 1],
    [137, 1],
  ]);
  assert.deepEqual(boxes(CARD_FRAME.gridRows, 2), [
    [7, 1],
    [39.5, 1],
    [72, 1],
    [104.5, 1],
    [137, 1],
  ]);
  // Capital structure: rows 0 / 33 / 65 / 98 / 130; the fund chart 8 / 41 / 73 / 106 / 138.
  assert.deepEqual(
    boxes(SPLIT_FRAME.gridRows, 1).map(([top]) => top),
    [0, 33, 65, 98, 130],
  );
  assert.deepEqual(
    boxes(SPLIT_FRAME.gridRows, 2).map(([top]) => top),
    [0, 32.5, 65, 97.5, 130],
  );
  assert.deepEqual(
    boxes(FUND_DIVIDENDS_FRAME.gridRows, 1).map(([top]) => top),
    [8, 41, 73, 106, 138],
  );
  assert.deepEqual(
    boxes(FUND_DIVIDENDS_FRAME.gridRows, 2).map(([top]) => top),
    [8, 40.5, 73, 105.5, 138],
  );
  // Any ratio: both edges on device pixels, a rule at least one device pixel tall.
  for (const ratio of [1.25, 1.5, 3]) {
    for (const [top, height] of boxes(LARGE_FRAME.gridRows, ratio)) {
      assert.ok(Math.abs(top * ratio - Math.round(top * ratio)) < 1e-9);
      assert.ok(Math.abs(height * ratio - Math.round(height * ratio)) < 1e-9);
      assert.ok(height * ratio >= 1 - 1e-9);
    }
  }
});

test("value and label rows: TradingView's 129px pane between the outer rules", () => {
  const rows = (read: (index: number) => number) => [0, 1, 2, 3, 4].map(read);
  // Its pane runs from under the top rule's pixel row to the bottom rule's, 32.25 a band: AAOI's
  // 2025 stack tops out at 14.53 and Statements' bars of both signs start on 104.75.
  for (const frame of [CARD_FRAME, LARGE_FRAME]) {
    assert.deepEqual(rows((index) => readValueRow(frame, index)), [8, 40.25, 72.5, 104.75, 137]);
  }
  assert.deepEqual(rows((index) => readValueRow(SPLIT_FRAME, index)), [1, 33.25, 65.5, 97.75, 130]);
  assert.deepEqual(
    rows((index) => readValueRow(FUND_DIVIDENDS_FRAME, index)),
    [9, 41.25, 73.5, 105.75, 138],
  );
  // Its label box starts 8 above the row with the text 1 under the box's top: 15px text on a
  // large chart, 13px on a card.
  assert.deepEqual(
    rows((index) => readLabelRow(LARGE_FRAME, index)),
    [8.5, 40.75, 73, 105.25, 137.5],
  );
  assert.deepEqual(
    rows((index) => readLabelRow(CARD_FRAME, index)),
    [7.5, 39.75, 72, 104.25, 136.5],
  );
  assert.deepEqual(
    rows((index) => readLabelRow(FUND_DIVIDENDS_FRAME, index)),
    [9.5, 41.75, 74, 106.25, 138.5],
  );
  assert.throws(() => readValueRow(LARGE_FRAME, 5), RangeError);
});

test("the web's labels sit in TradingView's HTML line boxes", () => {
  // Live 2026-11-07 (AAOI at 1916): a y label's 16px (card) or 17px (large) box starts 8 above its
  // value row, the x labels' at 145, under the pane's top; its baseline is the box top plus the
  // offset the window's HTML line box measures (useLabelBaseline).
  const rows = (read: (index: number) => number) => [0, 1, 2, 3, 4].map(read);
  assert.equal(LABEL_BOX_RISE, 8);
  for (const frame of [CARD_FRAME, LARGE_FRAME]) {
    assert.deepEqual(
      rows((index) => readLabelBoxTop(frame, index)),
      [0, 32.25, 64.5, 96.75, 129],
    );
    assert.equal(readXLabelBoxTop(frame), 145);
  }
  assert.equal(CARD_FRAME.xLabelLeading, 16);
  assert.equal(LARGE_FRAME.xLabelLeading, 17);
  // The fund chart keeps its pane a pixel under a large chart's (G2f moves it), its boxes too.
  assert.deepEqual(
    rows((index) => readLabelBoxTop(FUND_DIVIDENDS_FRAME, index)),
    [1, 33.25, 65.5, 97.75, 130],
  );
  assert.equal(readXLabelBoxTop(FUND_DIVIDENDS_FRAME), 145.5);
  // Capital structure draws no x labels.
  assert.equal(readXLabelBoxTop(SPLIT_FRAME), null);
});

test('plot span between the y label columns', () => {
  // The AAOI cards at a 1566 area: "−200.00 M" is 60.1875 wide in the system font at 0.4 tracking
  // and "−76%" 32.828125, TradingView's label columns to the layout unit; its plots 634.8125 and
  // 585.984375 from 48.828125.
  const debt = resolvePlotSpan(711, null, 60.1875);
  assert.deepEqual([debt.left, debt.width], [0, 634.8125]);
  const performance = resolvePlotSpan(711, 32.828125, 60.1875);
  assert.deepEqual([performance.left, performance.width], [48.828125, 585.984375]);
  assert.deepEqual(resolvePlotSpan(711, null, null), { left: 0, width: 711 });
});

test("label columns round up to Chromium's layout unit, a 64th of a device pixel", () => {
  // TradingView's columns: "−76%" 32.828125 and "−200.00 M" 60.1875 at a pixel ratio of 1,
  // 60.1796875 at 2 (128 units a px); a width off the grid rounds up, float noise does not.
  assert.equal(ceilToLayoutUnit(32.828125, 1), 32.828125);
  assert.equal(ceilToLayoutUnit(60.1796875, 2), 60.1796875);
  assert.equal(ceilToLayoutUnit(60.18, 1), 60.1875);
  assert.equal(ceilToLayoutUnit(60.18, 2), 60.1875);
  assert.equal(ceilToLayoutUnit(32.828125 + 1e-9, 1), 32.828125);
});

/** A column's left and width with each bar's left and width, as TradingView's DOM boxes read. */
const readColumnBoxes = (columns: BarColumn[]) =>
  columns.map((column) => [
    column.left,
    column.width,
    column.bars.map((bar) => [bar.x, bar.width]),
  ]);

test("card columns: Chromium's flex layout of TradingView's, edge for edge", () => {
  // AAOI Performance at 1301: a 785.984375 plot, 5 columns of 2 bars at a 32 gap.
  // TradingView: 157.203125 / 157.1875 columns, 56.921875 / 56.90625 bars.
  const performance = layoutBarColumns(
    785.984375,
    5,
    2,
    resolveBarColumnOptions(32, 'content', 1),
  );
  assert.deepEqual(readColumnBoxes(performance).slice(0, 2), [
    [0, 157.203125, [[18.84375, 56.921875], [81.453125, 56.90625]]],
    [157.203125, 157.1875, [[176.046875, 56.90625], [238.640625, 56.90625]]],
  ]);
  // AAOI Debt level and coverage at 1101: spacers on their 2px floor.
  const debt = layoutBarColumns(634.8125, 5, 3, resolveBarColumnOptions(32, 'content', 1));
  assert.deepEqual(readColumnBoxes(debt)[3], [
    380.890625,
    126.953125,
    [[398.890625, 27.65625], [430.546875, 27.640625], [462.1875, 27.65625]],
  ]);
  // KO Debt level and coverage at 1301: the 641.5625 edge (511.203125 + 130.359375 on the plot)
  // and the edges on .5 that paint up (208.5, 683.5 in the window).
  const ko = layoutBarColumns(851.984375, 5, 3, resolveBarColumnOptions(32, 'content', 1));
  assert.deepEqual(readColumnBoxes(ko)[1], [
    170.40625,
    170.390625,
    [[188.5, 41.953125], [234.640625, 41.9375], [280.765625, 41.9375]],
  ]);
  assert.deepEqual(readColumnBoxes(ko)[4][2], [
    [699.6875, 41.953125],
    [745.828125, 41.9375],
    [791.953125, 41.9375],
  ]);
  // At a pixel ratio of 2 the unit is 128 a px (AAOI Debt at 1916, a 634.8203125 plot).
  const retina = layoutBarColumns(634.8203125, 5, 3, resolveBarColumnOptions(48, 'content', 2));
  assert.deepEqual(readColumnBoxes(retina)[1], [
    126.96875,
    126.9609375,
    [[152.96875, 22.3203125], [179.2890625, 22.3203125], [205.609375, 22.3203125]],
  ]);
});

test("large and fund columns: a share each, or sized from their bars", () => {
  // AAOI Statements at 1101: 7 shares of 633.90625, 5 bars a column on their 2px spacer floor.
  const statements = layoutBarColumns(633.90625, 7, 5, resolveBarColumnOptions(32, 'share', 1));
  assert.deepEqual(
    statements.map((column) => column.width),
    [90.546875, 90.5625, 90.546875, 90.5625, 90.5625, 90.5625, 90.5625],
  );
  assert.deepEqual(readColumnBoxes(statements)[1][2], [
    [108.546875, 7.71875],
    [120.265625, 7.703125],
    [131.96875, 7.71875],
    [143.6875, 7.703125],
    [155.390625, 7.71875],
  ]);
  // KO's Dividends tab at 1301: one bar a share.
  const dividends = layoutBarColumns(815.40625, 7, 1, resolveBarColumnOptions(32, 'share', 1));
  assert.deepEqual(readColumnBoxes(dividends).slice(0, 2), [
    [0, 116.484375, [[19.84375, 76.796875]]],
    [116.484375, 116.5, [[136.328125, 76.8125]]],
  ]);
  // SPY's fund Dividends at 801: columns sized from their bars at a 16 gap (no spacer floor).
  const fund = layoutBarColumns(368.75, 7, 1, resolveBarColumnOptions(16, 'content', 1));
  assert.deepEqual(
    readColumnBoxes(fund).map(([left, width, bars]) => [left, width, bars]),
    [
      [0, 52.6875, [[9.671875, 33.34375]]],
      [52.6875, 52.671875, [[62.359375, 33.328125]]],
      [105.359375, 52.6875, [[115.03125, 33.34375]]],
      [158.046875, 52.671875, [[167.71875, 33.328125]]],
      [210.71875, 52.6875, [[220.390625, 33.34375]]],
      [263.40625, 52.671875, [[273.078125, 33.328125]]],
      [316.078125, 52.671875, [[325.75, 33.328125]]],
    ],
  );
});

// TradingView's filmstrip columns grow from a strip / 7 basis to fill the plot (flex 1 1 auto), so
// a history of seven or fewer divides it: its captured boxes (no pager, 1916, 2026-11-01).
test("paged charts: TradingView's strip, scrolled by whole device pixels", () => {
  const options = resolveBarColumnOptions(48, 'share', 1);
  // AAOI's Earnings at 1916 (TradingView, 2026-11-01, ten years 2019-2028): EPS on a 1364.203125
  // plot, a 194.875 pitch and the strip scrolled 1949 - 1364 = 585, so 2022 starts at -0.375.
  const eps = layoutPageColumns(1364.203125, 10, resolveChartWindow(10, 0), 1);
  assert.deepEqual(eps, { left: -0.375, pitch: 194.875, width: 1364.125 });
  // Its 2022 bars: TradingView's boxes 102.96875 and 176.390625 less the plot's 76.
  const [first] = layoutBarColumns(eps.width, 7, 2, options);
  assert.deepEqual(
    first?.bars.map((bar) => [eps.left + bar.x, bar.width]),
    [
      [26.96875, 66.734375],
      [100.390625, 66.765625],
    ],
  );
  // Revenue on 1362.1875 scrolls 584: 2022 at -0.21875. Quarterly (14 columns) on 1344.46875
  // scrolls 1345: Q4 '25 at -0.5625. At 1301 EPS on 789.203125 scrolls 338: 2022 at +0.203125.
  assert.equal(layoutPageColumns(1362.1875, 10, resolveChartWindow(10, 0), 1).left, -0.21875);
  assert.equal(layoutPageColumns(1344.46875, 14, resolveChartWindow(14, 0), 1).left, -0.5625);
  assert.equal(layoutPageColumns(789.203125, 10, resolveChartWindow(10, 0), 1).left, 0.203125);
  // The earlier page steps the scroll back by the plot's offsetWidth (FilmstripWrapper's pager,
  // read 2026-11-06) and stops at 0: ten years 585 - 1364, so 0.
  assert.equal(layoutPageColumns(1364.203125, 10, resolveChartWindow(10, 1), 1).left, 0);
  // Fourteen quarters on 1344.46875 (TradingView at 1916): 1345 - 1344 = 1 at a ratio of 1, and at
  // a real ratio of 2 1344.5 - 1344 = 0.5, not seven columns (1344.4375) back. So Q1 '23 starts at
  // -1 and -0.5, as TradingView's at 801, 1101, 1301 and 1916.
  assert.equal(layoutPageColumns(1344.46875, 14, resolveChartWindow(14, 1), 1).left, -1);
  assert.equal(layoutPageColumns(1344.46875, 14, resolveChartWindow(14, 1), 2).left, -0.5);
  assert.equal(layoutPageColumns(769.46875, 14, resolveChartWindow(14, 1), 2).left, -0.5);
  assert.equal(layoutPageColumns(269.46875, 14, resolveChartWindow(14, 1), 2).left, -0.5);
  // At a real ratio of 2 the scroll takes half pixels: 14 columns of 194.8828125 scroll
  // 2728.5 - 1364 = 1364.5, and the earlier page 1364.5 - 1364 = 0.5.
  assert.deepEqual(layoutPageColumns(1364.203125, 14, resolveChartWindow(14, 0), 2), {
    left: -0.3203125,
    pitch: 194.8828125,
    width: 1364.1796875,
  });
  assert.equal(layoutPageColumns(1364.203125, 14, resolveChartWindow(14, 1), 2).left, -0.5);
  // Seven or fewer columns divide the plot.
  assert.deepEqual(layoutPageColumns(1400, 7, resolveChartWindow(7, 0), 1), {
    left: 0,
    pitch: 200,
    width: 1400,
  });
});

test('a short history: n shares of the whole plot, as TradingView draws seven or fewer', () => {
  // CRWV's four Statements years on a 1426.625 plot, five bars a column.
  const statements = layoutBarColumns(1426.625, 4, 5, resolveBarColumnOptions(48, 'share', 1));
  assert.deepEqual(
    statements.map((column) => column.left),
    [0, 356.65625, 713.3125, 1069.96875],
  );
  assert.ok(statements.every((column) => column.width === 356.65625));
  assert.deepEqual(
    statements[0].bars.map(({ x, width }) => [x, width]),
    [
      [26.8125, 56.09375],
      [88.515625, 56.109375],
      [150.25, 56.109375],
      [211.984375, 56.109375],
      [273.71875, 56.125],
    ],
  );
  // CRWV's six Earnings years (2024–2029) on 1436.203125: 239.359375 and 239.375 alternate.
  const earnings = layoutBarColumns(1436.203125, 6, 2, resolveBarColumnOptions(48, 'share', 1));
  assert.deepEqual(readColumnBoxes(earnings).slice(0, 2), [
    [0, 239.359375, [[35.671875, 80], [123.671875, 80]]],
    [239.359375, 239.375, [[275.046875, 80], [363.046875, 80]]],
  ]);
  // KO's seven Dividends years on 1390.40625 (from x 93.34, beside its yield axis).
  const dividends = layoutBarColumns(1390.40625, 7, 1, resolveBarColumnOptions(48, 'share', 1));
  assert.deepEqual(
    dividends.map((column) => [column.width, column.bars[0].x - column.left]),
    [
      [198.625, 59.3125],
      [198.640625, 59.3125],
      [198.625, 59.3125],
      [198.640625, 59.3125],
      [198.625, 59.3125],
      [198.625, 59.3125],
      [198.625, 59.3125],
    ],
  );
});

test("waterfall columns and connectors: TradingView's dashed border from the column centre", () => {
  // AAOI Revenue to profit conversion at 1301: 8 columns on an 834.8125 plot, one 40px bar
  // centred in each, the connector from the centre a 104.34375 share long.
  const columns = layoutBarColumns(834.8125, 8, 1, resolveWaterfallColumnOptions(1));
  assert.deepEqual(readColumnBoxes(columns).slice(0, 2), [
    [0, 104.34375, [[32.171875, 40]]],
    [104.34375, 104.359375, [[136.515625, 40]]],
  ]);
  assert.deepEqual([columns[0].center, columns[1].center], [52.171875, 156.515625]);
  assert.equal(readConnectorWidth(834.8125, 8, 1), 104.34375);
  // Capital structure's 33.3333% (single precision) of 445.5 truncates to 148.484375.
  assert.equal(readConnectorWidth(445.5, 3, 1), 148.484375);
  // TradingView's first connector box, 72.171875 + 104.34375 at 478.90625: a line from 72 to 177
  // on row 479, 3 on and a 2.1 gap so it ends on a dash.
  assert.deepEqual(layoutDashedBorder(72.171875, 104.34375, 478.90625, 1), {
    x1: 72,
    x2: 177,
    y: 479.5,
    dashArray: '3 2.0999999046325684',
  });
  // At a pixel ratio of 2 the border is 2 device px: 6 on, the gap fitted in device px.
  assert.deepEqual(layoutDashedBorder(72.171875, 104.34375, 478.90625, 2), {
    x1: 72,
    x2: 176.5,
    y: 479.5,
    dashArray: '3 2.075000047683716',
  });
  // Too short for two dashes it draws solid.
  assert.equal(layoutDashedBorder(10, 6, 20, 1).dashArray, null);
});

test("bar ends: TradingView's box before snapping, the waterfall hatch's box", () => {
  // AAOI's hatched Op income: from the 104.75 zero row down to 115.75, no padding.
  assert.deepEqual(readBarEnds(104.75, 115.75), { start: 104.75, stop: 115.75, isPositive: false });
  // A level's 1px padding goes over its upper end.
  assert.deepEqual(readBarEnds(104.75, 12.906, { topPadding: 1 }), {
    start: 104.75,
    stop: 11.906,
    isPositive: true,
  });
});

test('bar slots: card groups, capped categories and waterfall columns', () => {
  const rounded = (slots: { x: number; width: number }[]) =>
    slots.map(({ x, width }) => ({ x: round(x), width: round(width) }));
  // Debt level and coverage: 3 series in a 127.74 pitch → 22.58 bars 4 apart from +26.
  assert.deepEqual(rounded(layoutBarSlots(127.74, 3)), [
    { x: 26, width: 22.58 },
    { x: 52.58, width: 22.58 },
    { x: 79.16, width: 22.58 },
  ]);
  // Performance: 2 bars in a 118.5 pitch → 31.25 wide.
  assert.deepEqual(rounded(layoutBarSlots(118.5, 2)), [
    { x: 26, width: 31.25 },
    { x: 61.25, width: 31.25 },
  ]);
  // Financial position: two categories, capped at 80 and abutting.
  assert.deepEqual(rounded(layoutBarSlots(646.1 / 2, 2)), [
    { x: 81.53, width: 80 },
    { x: 161.53, width: 80 },
  ]);
  // Waterfalls: padding 3, one 40px bar centred.
  const waterfall = { columnPadding: 3, barCap: 40 };
  assert.deepEqual(rounded(layoutBarSlots(79.84, 1, waterfall)), [{ x: 19.92, width: 40 }]);
  assert.deepEqual(rounded(layoutBarSlots(345.5 / 3, 1, waterfall)), [{ x: 37.58, width: 40 }]);
});

test("bar slots at phone width: TradingView's phone column gap and spacer floor", () => {
  const rounded = (slots: { x: number; width: number }[]) =>
    slots.map(({ x, width }) => ({ x: round(x), width: round(width) }));
  // The steps: 8 a side and no floor at ≤479, 12 and a 1px floor at ≤767.
  assert.deepEqual(readPhoneBarSlotOptions(390), { columnPadding: 8, insetFloor: 0 });
  assert.deepEqual(readPhoneBarSlotOptions(479), { columnPadding: 8, insetFloor: 0 });
  assert.deepEqual(readPhoneBarSlotOptions(480), { columnPadding: 12, insetFloor: 1 });
  assert.deepEqual(readPhoneBarSlotOptions(767), { columnPadding: 12, insetFloor: 1 });
  const narrow = readPhoneBarSlotOptions(390);
  // AAOI's Statements chart at 390: a 272.9 plot over seven columns, a 38.99 pitch. 4.18 bars in
  // 4.6 slots (TradingView 4.2 in 4.6); the desktop rule's padding of 24 would leave TradingView's
  // least, 3px.
  const statements = rounded(layoutBarSlots(272.9 / 7, 5, narrow));
  assert.deepEqual(statements[0], { x: 8.21, width: 4.18 });
  assert.equal(statements[4].x, 26.6);
  assert.deepEqual(
    rounded(layoutBarSlots(272.9 / 7, 5)).map((slot) => slot.width),
    [3, 3, 3, 3, 3],
  );
  // At 600 the 1px floor holds: 7.00 bars in a 68.98 pitch, TradingView's 7.
  assert.deepEqual(rounded(layoutBarSlots(68.98, 5, readPhoneBarSlotOptions(600)))[0], {
    x: 13,
    width: 7,
  });
  // The cards at 390: Performance 13.17 in a 44.98 pitch (TradingView 13.19 in 45), Debt level and
  // coverage 11.75 in 54.76 (11.72 in 54.77), the fund's amount per distribution 25.45 in 44
  // (TradingView 25.44).
  assert.deepEqual(rounded(layoutBarSlots(44.98, 2, narrow)), [
    { x: 8.66, width: 13.17 },
    { x: 23.15, width: 13.17 },
  ]);
  assert.equal(rounded(layoutBarSlots(54.76, 3, narrow))[0].width, 11.75);
  assert.deepEqual(rounded(layoutBarSlots(44, 1, narrow)), [{ x: 9.27, width: 25.45 }]);
  // The default floor is unchanged above phone width.
  assert.deepEqual(
    rounded(layoutBarSlots(127.74, 3, { insetFloor: 2 })),
    rounded(layoutBarSlots(127.74, 3)),
  );
});

test("bar slots at a narrow analysis area: TradingView's in-chart gap and floor", () => {
  const rounded = (slots: { x: number; width: number }[]) =>
    slots.map(({ x, width }) => ({ x: round(x), width: round(width) }));
  const gap24 = resolveBarSlotOptions(24);
  const gap32 = resolveBarSlotOptions(32);
  // TradingView's own pitches at a 451 area: Performance 14.61 in 57.20, Statements 3px bars from
  // +12.34 in 47.69 (TradingView's 3px least width, the group centred on its column).
  assert.equal(round(layoutBarSlots(57.2, 2, gap24)[0].width), 14.6);
  const tradingViewStatements = layoutBarSlots(47.69, 5, gap24);
  assert.equal(tradingViewStatements[0].width, 3);
  assert.ok(Math.abs(tradingViewStatements[0].x - 12.34) < 0.01);
  // The gallery's AAOI cards at a 450 area (financials-overview.html, desktop window, a card 1px
  // narrower than TradingView's at 451): Performance 14.49 in a 56.98 pitch from +13, where the
  // desktop padding of 24 left 1px; Debt level and coverage 12.25 in 66.76; Financial position
  // analysis 73.3 each, abutting, from +12.
  assert.deepEqual(rounded(layoutBarSlots(56.98, 2, gap24)), [
    { x: 13, width: 14.49 },
    { x: 29.49, width: 14.49 },
  ]);
  assert.equal(round(layoutBarSlots(66.76, 3, gap24)[0].width), 12.25);
  assert.deepEqual(rounded(layoutBarSlots(170.6, 2, { ...gap24, isAbutting: true })), [
    { x: 12, width: 73.3 },
    { x: 85.3, width: 73.3 },
  ]);
  // At a 750 area: Performance 38.49 in 116.98 from +18 (TradingView 38.61 in 117.20 at 751).
  assert.deepEqual(rounded(layoutBarSlots(116.98, 2, gap32)), [
    { x: 18, width: 38.49 },
    { x: 60.49, width: 38.49 },
  ]);
  // Statements (financials-charts.html): at 450 five 3px bars 5 apart from +7.14 in a 37.27 pitch,
  // at 750 5.63 bars from +18 in 80.13.
  const statements450 = rounded(layoutBarSlots(260.9 / 7, 5, gap24));
  assert.deepEqual(statements450[0], { x: 7.14, width: 3 });
  assert.equal(statements450[4].x, 27.14);
  assert.deepEqual(rounded(layoutBarSlots(80.13, 5, gap32))[0], { x: 18, width: 5.63 });
  // The fund's amount per distribution: 33.21 from +9.66 at 450 (gap 16, TradingView 33.34 in
  // 52.69), 64.9 from +15.24 at 750 (gap 24, TradingView 65.05 in 95.55). At TradingView's own
  // 52.67 pitch (SPY at 801, 2026-11-01) the bar is its 33.34 from +9.67.
  assert.deepEqual(rounded(layoutBarSlots(367.7 / 7, 1, resolveBarSlotOptions(16))), [
    { x: 9.66, width: 33.21 },
  ]);
  assert.deepEqual(rounded(layoutBarSlots(52.672, 1, resolveBarSlotOptions(16))), [
    { x: 9.67, width: 33.34 },
  ]);
  assert.deepEqual(rounded(layoutBarSlots(667.7 / 7, 1, gap24)), [{ x: 15.24, width: 64.9 }]);
});

test('bar slots: abutting bars fill their slots, and keep the cap', () => {
  const rounded = (slots: { x: number; width: number }[]) =>
    slots.map(({ x, width }) => ({ x: round(x), width: round(width) }));
  // Financial position analysis at 390: 62.6 each from +8 (TradingView 62.31, abutting).
  assert.deepEqual(
    rounded(layoutBarSlots(141.2, 2, { ...readPhoneBarSlotOptions(390), isAbutting: true })),
    [
      { x: 8, width: 62.6 },
      { x: 70.6, width: 62.6 },
    ],
  );
  // A 192 pitch on the desktop padding: 72 each, where the inset would leave 66.
  assert.deepEqual(rounded(layoutBarSlots(192, 2, { isAbutting: true })), [
    { x: 24, width: 72 },
    { x: 96, width: 72 },
  ]);
  // Wider than 80 they keep the cap and centre, as before.
  assert.deepEqual(
    rounded(layoutBarSlots(646.1 / 2, 2, { isAbutting: true })),
    rounded(layoutBarSlots(646.1 / 2, 2)),
  );
});

test('bar paths: rounded far end, square and floating waterfall bars, negatives', () => {
  // A small negative card bar under the 72.5 zero value row: square at the zero end, 2px corners
  // below.
  assert.equal(
    buildBarPath(52.58, 22.58, 72.5, 75.7),
    'M52.58 72.5V73.7Q52.58 75.7 54.58 75.7H73.16Q75.16 75.7 75.16 73.7V72.5Z',
  );
  // Capital structure's market cap: square, standing on the 130 zero value row.
  assert.equal(buildBarPath(37.58, 40, 130, 13.01, { radius: 0 }), 'M37.58 130V13.01H77.58V130Z');
  // COGS hangs from the revenue total, with no radius.
  assert.equal(
    buildBarPath(99.76, 40, 12.43, 77.27, { radius: 0 }),
    'M99.76 12.43V77.27H139.76V12.43Z',
  );
});

test("bar paths: TradingView's 1px floor (`height: max(h, 1px)`) for a 0 or a sub-pixel value", () => {
  // A waterfall step with nothing to add is a 1px square rising from its level.
  assert.equal(
    buildBarPath(99.76, 40, 77.27, 77.27, { radius: 0 }),
    'M99.76 77.27V76.27H139.76V77.27Z',
  );
  // A 0.2px rise and an exact 0 stand 1px tall on the zero row, their corners clamped to 1px.
  const oneUp = 'M26 104.75V104.75Q26 103.75 27 103.75H68.66Q69.66 103.75 69.66 104.75V104.75Z';
  assert.equal(buildBarPath(26, 43.66, 104.75, 104.55), oneUp);
  assert.equal(buildBarPath(26, 43.66, 104.75, 104.75), oneUp);
  // An exact 0 on an all-negative axis hangs 1px under the top zero row, rounded below.
  assert.equal(
    buildBarPath(26, 43.66, 8, 8, { isZeroAtTop: true }),
    'M26 8V8Q26 9 27 9H68.66Q69.66 9 69.66 8V8Z',
  );
  // A 0.26px drop keeps its lower edge on the value and rises 1px across the zero row.
  assert.equal(
    buildBarPath(26, 43.66, 104.75, 105.01),
    'M26 104.01V104.01Q26 105.01 27 105.01H68.66Q69.66 105.01 69.66 104.01V104.01Z',
  );
});

test('bar edges snap to device pixels, round half up, as Chromium paints the CSS bar boxes', () => {
  assert.equal(snapToDevicePixel(104.75, 1), 105);
  assert.equal(snapToDevicePixel(104.75, 2), 105);
  assert.equal(snapToDevicePixel(70.641, 1), 71);
  assert.equal(snapToDevicePixel(70.641, 2), 70.5);
  // TradingView's Performance 2021 revenue bar, 70.641 to 104.75 (AAOI at 1916): rows 71 to 104
  // at a ratio of 1, 70.5 to 105 at 2; the radius follows the snapped box.
  assert.equal(
    buildBarPath(114.83, 30.61, 104.75, 70.641, { pixelRatio: 1 }),
    'M115 105V73Q115 71 117 71H143Q145 71 145 73V105Z',
  );
  assert.equal(
    buildBarPath(114.83, 30.61, 104.75, 70.641, { pixelRatio: 2 }),
    'M115 105V72.5Q115 70.5 117 70.5H143.5Q145.5 70.5 145.5 72.5V105Z',
  );
  // Net margin below zero, 104.766 to 113.485: rows 105 to 112.
  assert.match(
    buildBarPath(149.4, 30.59, 104.766, 113.485, { pixelRatio: 1 }),
    /^M149 105V111Q149 113 151 113H178Q180 113 180 111V105Z$/,
  );
  // Cash flow's 1px drop (investing, 104.313 to 105.313) fills row 104 alone; a 1.7px drop
  // (104.766 to 106.469) row 105 alone.
  assert.equal(
    buildBarPath(26, 30.59, 104.313, 105.313, { pixelRatio: 1 }),
    'M26 104V104Q26 105 27 105H56Q57 105 57 104V104Z',
  );
  assert.equal(
    buildBarPath(26, 30.59, 104.766, 106.469, { pixelRatio: 1 }),
    'M26 105V105Q26 106 27 106H56Q57 106 57 105V105Z',
  );
  // SPY's first fund bar tops out at 28.641 on its 138 zero row: from row 29.
  assert.match(buildBarPath(40, 80, 138, 28.641, { pixelRatio: 1 }), /^M40 138V31Q40 29 42 29H/);
});

test("bar boxes: the path's box, the rounded end and its clamped radius", () => {
  // The Performance bar above: rows 71 to 105 at a ratio of 1, the 2px end on top.
  assert.deepEqual(readBarBox(114.83, 30.61, 104.75, 70.641, { pixelRatio: 1 }), {
    left: 115,
    right: 145,
    start: 105,
    stop: 71,
    radius: 2,
    isPositive: true,
  });
  // A 1px drop under zero: rounded below, the radius clamped to the 1px height.
  assert.deepEqual(readBarBox(26, 30.59, 104.313, 105.313, { pixelRatio: 1 }), {
    left: 26,
    right: 57,
    start: 104,
    stop: 105,
    radius: 1,
    isPositive: false,
  });
  // A 3px bar clamps the radius to half its width, as a CSS radius scales.
  assert.equal(readBarBox(10, 3, 104.75, 60, { pixelRatio: 1 }).radius, 1.5);
});

test("waterfall bars: 1px over the upper end (TradingView's padding-top), then snapped", () => {
  // Revenue on AAOI's card: value row 12.906 to the 104.75 zero row, TradingView's box 11.906 to
  // 104.75, painted from row 12 to 104.
  assert.equal(
    buildBarPath(19.67, 40, 104.75, 12.906, { radius: 0, topPadding: 1, pixelRatio: 1 }),
    'M20 105V12H60V105Z',
  );
  // COGS hangs from the revenue total down to gross profit (77.234): the padding goes over its
  // upper end, the square zero end, and TradingView paints rows 12 to 76.
  assert.equal(
    buildBarPath(99.02, 40, 12.906, 77.234, { radius: 0, topPadding: 1, pixelRatio: 1 }),
    'M99 12V77H139V12Z',
  );
  // Without a pixel ratio the edges stay exact (the native charts).
  assert.equal(
    buildBarPath(99.76, 40, 77.27, 77.27, { radius: 0, topPadding: 1 }),
    'M99.76 77.27V75.27H139.76V77.27Z',
  );
});

test('line paths split at missing points', () => {
  const points = [
    { x: 66.94, y: 123.08 },
    { x: 200.82, y: 131.41 },
    { x: 334.7, y: 78.59 },
    { x: 468.58, y: 12.58 },
    { x: 602.46, y: 44.06 },
  ];
  assert.equal(
    buildLinePath(points),
    'M66.94 123.08L200.82 131.41L334.7 78.59L468.58 12.58L602.46 44.06',
  );
  assert.equal(
    buildLinePath([points[0], points[1], null, points[3], points[4]]),
    'M66.94 123.08L200.82 131.41M468.58 12.58L602.46 44.06',
  );
  // An isolated point draws no segment; its marker still shows it.
  assert.equal(buildLinePath([points[0], null, points[2], null]), '');
});

test('category labels wrap between words and after a slash', () => {
  const measure = (text: string) => text.length * 5.9;
  assert.deepEqual(wrapAxisLabel('Non-Op income/expenses', 79.84, measure), [
    'Non-Op',
    'income/',
    'expenses',
  ]);
  assert.deepEqual(wrapAxisLabel('Taxes & Other', 79.84, measure), ['Taxes & Other']);
  assert.deepEqual(wrapAxisLabel('Non-Op income/expenses', 200, measure), [
    'Non-Op income/expenses',
  ]);
  // A word wider than the column breaks inside it, as TradingView's labels do (break-word).
  assert.deepEqual(wrapAxisLabel('Expenses & adjustments', 55.54, measure), [
    'Expenses',
    '&',
    'adjustmen',
    'ts',
  ]);
  // However narrow the column, every line keeps at least one character.
  assert.deepEqual(wrapAxisLabel('COGS', 4, measure), ['C', 'O', 'G', 'S']);
  // The card passes its pitch less TradingView's 2px label padding a side.
  assert.equal(CATEGORY_LABEL_INSET, 2);
});

test('a word splits after each slash as the lookbehind split did', () => {
  for (const word of ['a/b/c', 'a/', '/a', '//', 'income/expenses', 'Non-Op income/expenses', 'COGS']) {
    assert.deepEqual(splitAfterSlashes(word), word.split(/(?<=\/)/), word);
  }
  assert.deepEqual(splitAfterSlashes('a/b/c'), ['a/', 'b/', 'c']);
  assert.deepEqual(splitAfterSlashes('a/'), ['a/']);
  assert.deepEqual(splitAfterSlashes('/a'), ['/', 'a']);
});

test('rule rows: 0 to 4 read the frame, any other index throws', () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4].map((index) => readRuleRow(LARGE_FRAME, index)),
    [7.5, 40, 72.5, 105, 137.5],
  );
  assert.throws(() => readRuleRow(LARGE_FRAME, 5), RangeError);
  assert.throws(() => readRuleRow(LARGE_FRAME, -1), RangeError);
  assert.throws(() => valueToY(CARD_FRAME, { step: 1, ticks: [], zeroIndex: 5 }, 0), RangeError);
  assert.throws(() => spanValueToY(CARD_FRAME, { step: 1, ticks: [] }, 0), RangeError);
});

test("period labels wrap at their space on a column under 50px (TradingView's phone rule)", () => {
  assert.equal(PERIOD_LABEL_WRAP_PITCH, 50);
  assert.deepEqual(wrapPeriodLabel("Q4 '24", 42.21), ['Q4', "'24"]);
  assert.deepEqual(wrapPeriodLabel("Q4 '24", 49.99), ['Q4', "'24"]);
  assert.deepEqual(wrapPeriodLabel("Q4 '24", 50), ["Q4 '24"]);
  assert.deepEqual(wrapPeriodLabel("Q4 '24", 50.3), ["Q4 '24"]);
  assert.deepEqual(wrapPeriodLabel('2025', 30), ['2025']);
  // The helper wraps a category label too; the charts call it on period columns only.
  assert.deepEqual(wrapPeriodLabel('Short term', 40), ['Short', 'term']);
});

test("a large chart's period label wraps once its width + 10 passes the pitch", () => {
  // "Q4 '24" is 38.875 at 12px in TradingView's font; "2025" 28.
  const measure = (text: string) => (text === '2025' ? 28 : 38.875);
  assert.equal(PERIOD_LABEL_INSET, 5);
  // Areas 451 and 490 wrap (pitches 37.41 and 42.98); 551 (51.69) keeps one line.
  assert.deepEqual(wrapMeasuredPeriodLabel("Q4 '24", 37.41, measure), ['Q4', "'24"]);
  assert.deepEqual(wrapMeasuredPeriodLabel("Q4 '24", 42.98, measure), ['Q4', "'24"]);
  assert.deepEqual(wrapMeasuredPeriodLabel("Q4 '24", 48.875, measure), ["Q4 '24"]);
  assert.deepEqual(wrapMeasuredPeriodLabel("Q4 '24", 51.69, measure), ["Q4 '24"]);
  // A year has no space, so it never wraps.
  assert.deepEqual(wrapMeasuredPeriodLabel('2025', 20, measure), ['2025']);
});

const roundBars = (bars: ReturnType<typeof buildWaterfallSteps>['bars']) =>
  bars.map((bar) => ({ ...bar, from: round(bar.from), to: round(bar.to) }));

test('waterfall: AAOI FY2025 running totals, hatched negative subtotals, connectors', () => {
  const layout = buildWaterfallSteps([
    { id: 'revenue', kind: 'start', value: 455.71 },
    { id: 'cogs', kind: 'decrease', value: -319.19 },
    { id: 'gross-profit', kind: 'subtotal', value: 136.52 },
    { id: 'operating-expenses', kind: 'decrease', value: -191.12 },
    { id: 'operating-income', kind: 'subtotal', value: -54.6 },
    { id: 'non-operating', kind: 'increase', value: 7.9 },
    { id: 'taxes-and-other', kind: 'increase', value: 8.47 },
    { id: 'net-income', kind: 'subtotal', value: -38.23 },
  ]);
  assert.equal(layout.columnCount, 8);
  assert.deepEqual(roundBars(layout.bars), [
    { id: 'revenue', column: 0, role: 'start', from: 0, to: 455.71, isHatched: false },
    { id: 'cogs', column: 1, role: 'subtract', from: 455.71, to: 136.52, isHatched: false },
    { id: 'gross-profit', column: 2, role: 'total', from: 0, to: 136.52, isHatched: false },
    {
      id: 'operating-expenses',
      column: 3,
      role: 'subtract',
      from: 136.52,
      to: -54.6,
      isHatched: false,
    },
    { id: 'operating-income', column: 4, role: 'total', from: 0, to: -54.6, isHatched: true },
    { id: 'non-operating', column: 5, role: 'start', from: -54.6, to: -46.7, isHatched: false },
    { id: 'taxes-and-other', column: 6, role: 'start', from: -46.7, to: -38.23, isHatched: false },
    { id: 'net-income', column: 7, role: 'total', from: 0, to: -38.23, isHatched: true },
  ]);
  assert.deepEqual(
    layout.connectors.map(({ column, level }) => [column, round(level)]),
    [
      [0, 455.71],
      [1, 136.52],
      [2, 136.52],
      [3, -54.6],
      [4, -54.6],
      [5, -46.7],
      [6, -38.23],
    ],
  );
});

test('waterfall: Capital structure stacks debt on market cap in one column', () => {
  const layout = buildWaterfallSteps([
    { id: 'market-cap', kind: 'start', value: 8.99e9 },
    { id: 'debt', kind: 'increase', value: 300.14e6, stacksOnPrevious: true },
    { id: 'cash', kind: 'decrease', value: -508.76e6 },
    { id: 'enterprise-value', kind: 'subtotal', value: 8.78138e9 },
  ]);
  assert.equal(layout.columnCount, 3);
  assert.deepEqual(layout.placements, [
    { column: 0, role: 'start' },
    { column: 0, role: 'add' },
    { column: 1, role: 'subtract' },
    { column: 2, role: 'total' },
  ]);
  assert.deepEqual(
    layout.bars.map(({ id, column, from, to }) => [id, column, round(from / 1e6), round(to / 1e6)]),
    [
      ['market-cap', 0, 0, 8990],
      ['debt', 0, 8990, 9290.14],
      ['cash', 1, 9290.14, 8781.38],
      ['enterprise-value', 2, 0, 8781.38],
    ],
  );
  assert.deepEqual(
    layout.connectors.map(({ column, level }) => [column, round(level / 1e6)]),
    [
      [0, 9290.14],
      [1, 8781.38],
    ],
  );
});

test('waterfall: a missing step leaves the totals after it unknown until the next level', () => {
  const layout = buildWaterfallSteps([
    { id: 'revenue', kind: 'start', value: 455.71 },
    { id: 'cogs', kind: 'decrease', value: null },
    { id: 'gross-profit', kind: 'subtotal', value: 136.52 },
    { id: 'operating-expenses', kind: 'decrease', value: -191.12 },
  ]);
  assert.deepEqual(
    layout.bars.map((bar) => bar.id),
    ['revenue', 'gross-profit', 'operating-expenses'],
  );
  // No connector into the empty COGS column or out of its unknown total.
  assert.deepEqual(
    layout.connectors.map(({ column }) => column),
    [2],
  );
  assert.deepEqual(buildWaterfallSteps([]), {
    columnCount: 0,
    placements: [],
    bars: [],
    connectors: [],
  });
});

test('donut arcs: consecutive segments, rings from 12, 1% minimum, negatives counter-clockwise', () => {
  assert.deepEqual(
    layoutDonutArcs(
      [
        { id: 'free-float', share: 94.85 },
        { id: 'closely-held', share: 5.15 },
      ],
      'segments',
    ),
    [
      { id: 'free-float', index: 0, start: 0, length: 94.85 },
      { id: 'closely-held', index: 1, start: 94.85, length: 5.15 },
    ],
  );
  // Valuation summary: revenue 6.66% clockwise, net income −0.63% drawn as 1, ending at 12.
  assert.deepEqual(
    layoutDonutArcs(
      [
        { id: 'revenue', share: 6.66 },
        { id: 'net-income', share: -0.63 },
      ],
      'rings',
    ),
    [
      { id: 'revenue', index: 0, start: 0, length: 6.66 },
      { id: 'net-income', index: 1, start: 99, length: 1 },
    ],
  );
  assert.deepEqual(
    layoutDonutArcs(
      [
        { id: 'tiny', share: 0.2 },
        { id: 'missing', share: null },
        { id: 'zero', share: 0 },
        { id: 'over', share: 140 },
      ],
      'rings',
    ),
    [
      { id: 'tiny', index: 0, start: 0, length: 1 },
      { id: 'over', index: 3, start: 0, length: 100 },
    ],
  );
});

test('donut hits: the arc under the pointer, the track, or nothing', () => {
  const ownership = resolveDonutGeometry('segments', 160);
  assert.deepEqual(ownership, {
    center: 80,
    track: { radius: 68, width: 24 },
    rings: [{ radius: 68, width: 24 }],
  });
  assert.equal(round(readPointerShare(68, 0)), 25);
  assert.equal(round(readPointerShare(0, 68)), 50);
  const segments = layoutDonutArcs(
    [
      { id: 'free-float', share: 94.85 },
      { id: 'closely-held', share: 5.15 },
    ],
    'segments',
  );
  const hitId = (hit: ReturnType<typeof findDonutHit>) =>
    hit === null ? null : hit.kind === 'arc' ? hit.arc.id : 'track';
  assert.equal(hitId(findDonutHit(ownership, 'segments', segments, 0, -68, false)), 'free-float');
  assert.equal(
    hitId(findDonutHit(ownership, 'segments', segments, -20, -65, false)),
    'closely-held',
  );
  assert.equal(hitId(findDonutHit(ownership, 'segments', segments, 0, 0, false)), null);

  const summary = resolveDonutGeometry('rings', 160);
  const rings = layoutDonutArcs(
    [
      { id: 'revenue', share: 6.66 },
      { id: 'net-income', share: -0.63 },
    ],
    'rings',
  );
  assert.equal(hitId(findDonutHit(summary, 'rings', rings, 5, -70, true)), 'revenue');
  assert.equal(hitId(findDonutHit(summary, 'rings', rings, 30, -65, true)), 'track');
  assert.equal(hitId(findDonutHit(summary, 'rings', rings, 30, -65, false)), null);
  assert.equal(hitId(findDonutHit(summary, 'rings', rings, -3, -56, true)), 'net-income');
});

// Phase 4: the Earnings tab's bars and forecast zone (financials-earnings-dividends.html and
// financials-charts.html "estimate bars with forecast hatch"). TradingView oracle: its EPS plot is
// 1364.2 wide (a 33.8 y column), a 194.89 pitch, and its bars measure 66.7. The zone and chip pins
// are the gallery's, drawn at that plot; the column layouts come from aaoi-ready.json.

/** AAOI's EPS plot, as TradingView draws it and the gallery's Annual specimen keeps it. */
const AAOI_EPS_PLOT = 1364.2;

test("bar slots at the Earnings pitch: TradingView's slot / 22 inset (66.77)", () => {
  const rounded = (slots: { x: number; width: number }[]) =>
    slots.map(({ x, width }) => ({ x: round(x), width: round(width) }));
  // TradingView's 66.76 at its own 194.88 pitch (AAOI at 1916, 2026-11-01): 3.34 spacers a side.
  assert.deepEqual(rounded(layoutBarSlots(194.89, 2)), [
    { x: 27.34, width: 66.77 },
    { x: 100.78, width: 66.77 },
  ]);
  assert.equal(round(AAOI_EPS_PLOT / PERIODS_PER_PAGE), 194.89);
});

const roundZone = (zone: ReturnType<typeof resolveForecastZone>) =>
  zone && { left: round(zone.left), width: round(zone.width), chipLeft: round(zone.chipLeft) };

test('forecast zone: AAOI Annual, every reported year and three forecast years', () => {
  const quote = loadReadyFixture('aaoi').quote;
  assert.ok(quote);
  // Fixture-derived layout: 2017–2028, the first forecast year (2026) at index 9.
  const periods = quote.annualEarnings.map((point) => point.period);
  const forecastFromIndex = quote.annualEarnings.findIndex((point) => !point.reported);
  assert.equal(periods.length, 12);
  assert.deepEqual(
    [periods[0], periods[forecastFromIndex], periods.at(-1)],
    ['2017', '2026', '2028'],
  );
  assert.equal(forecastFromIndex, 9);

  // The newest page, 2022–2028: the hatch over 2026–2028, the chip on 2027's centre.
  const newest = resolvePageWindow(periods.length, 0);
  assert.deepEqual(
    roundZone(
      resolveForecastZone({
        pageWindow: newest,
        forecastFromIndex,
        firstSlot: 0,
        pitch: AAOI_EPS_PLOT / PERIODS_PER_PAGE,
      }),
    ),
    { left: 779.54, width: 584.66, chipLeft: 1071.87 },
  );
  // Revenue's plot is 1362.2 in the gallery (its y labels are wider).
  assert.deepEqual(
    roundZone(
      resolveForecastZone({
        pageWindow: newest,
        forecastFromIndex,
        firstSlot: 0,
        pitch: 1362.2 / PERIODS_PER_PAGE,
      }),
    ),
    { left: 778.4, width: 583.8, chipLeft: 1070.3 },
  );
  // The older page, 2017–2023, shows no forecast year.
  assert.equal(
    resolveForecastZone({
      pageWindow: resolvePageWindow(periods.length, 1),
      forecastFromIndex,
      firstSlot: 0,
      pitch: AAOI_EPS_PLOT / PERIODS_PER_PAGE,
    }),
    null,
  );
});

test('forecast zone: AAOI Quarterly, the eight newest reported quarters and the next four', () => {
  const tradingview = loadReadyFixture('aaoi').tradingview;
  assert.ok(tradingview);
  // Fixture-derived layout: Q3 '24 … Q2 '26 reported, Q3 '26 … Q2 '27 forecast.
  const reported = tradingview.earnings.filter((point) => point.reported).slice(-8);
  const forecast = tradingview.earnings.filter((point) => !point.reported).slice(0, 4);
  assert.deepEqual(
    [reported[0].period, forecast[0].period, forecast.at(-1)?.period],
    ['2024-Q3', '2026-Q3', '2027-Q2'],
  );
  const columnCount = reported.length + forecast.length;
  assert.equal(columnCount, 12);

  // The newest page, Q4 '25 … Q2 '27: the hatch over the last four columns.
  const pageWindow = resolvePageWindow(columnCount, 0);
  assert.deepEqual(
    roundZone(
      resolveForecastZone({
        pageWindow,
        forecastFromIndex: reported.length,
        firstSlot: 0,
        pitch: AAOI_EPS_PLOT / PERIODS_PER_PAGE,
      }),
    ),
    { left: 584.66, width: 779.54, chipLeft: 974.43 },
  );
  // The gallery's quarterly Revenue plot is 1344.5.
  assert.deepEqual(
    roundZone(
      resolveForecastZone({
        pageWindow,
        forecastFromIndex: reported.length,
        firstSlot: 0,
        pitch: 1344.5 / PERIODS_PER_PAGE,
      }),
    ),
    { left: 576.21, width: 768.29, chipLeft: 960.36 },
  );
});

test('forecast zone: none without a forecast; the whole page when it is all forecast', () => {
  const pitch = 200;
  const zone = (columnCount: number, forecastFromIndex: number | null, firstSlot = 0) =>
    resolveForecastZone({
      pageWindow: resolvePageWindow(columnCount, 0),
      forecastFromIndex,
      firstSlot,
      pitch,
    });
  assert.equal(zone(12, null), null);
  // Index 12 is past the last column: nothing to hatch.
  assert.equal(zone(12, 12), null);
  // A page that starts after the first forecast column is hatched from its first slot.
  assert.deepEqual(zone(20, 10), { left: 0, width: 1400, chipLeft: 700 });
  // Native keeps seven slots until G5e: 3 columns from slot 4 (resolveFirstSlot), forecast from 2.
  assert.deepEqual(zone(3, 2, resolveFirstSlot(resolvePageWindow(3, 0))), {
    left: 1200,
    width: 200,
    chipLeft: 1300,
  });
});

test("forecast zone: a short history divides the plot, so the hatch starts on its column's edge", () => {
  // CRCL's Earnings at a 951 area (TradingView, 2026-11-01): five columns, 2025–2029, no pagers.
  // On a 1000px plot each is 200; forecast from 2026 hatches the last four.
  const { pageWindow, slotCount, isPaged } = resolveChartWindow(5, 0);
  assert.equal(isPaged, false);
  assert.equal(slotCount, 5);
  assert.deepEqual(
    resolveForecastZone({ pageWindow, forecastFromIndex: 1, firstSlot: 0, pitch: 1000 / 5 }),
    { left: 200, width: 800, chipLeft: 600 },
  );
});
