import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  buildBoundedSpanScale,
  buildBoundedValueScale,
  formatPercentTicks,
  formatScaleTick,
} from '../features/financials/lib/scale.ts';

/**
 * TradingView's financials value axis (`buildBoundedValueScale`; DESIGN § Financials view, Value
 * axes): the rule its page bundle runs (`getBoundingParams`, measured 2026-10-11) and the axes it
 * printed on its rendered Earnings and Dividends pages that day.
 *
 * Oracles: every axis in `TRADINGVIEW_AXES` is one TradingView drew. Its inputs are that chart's
 * highest and lowest value over every column it holds: the committed fixtures' figures for AAOI,
 * AAPL, NVDA and KO (quote `annualEarnings` / `annualRevenues`, scanner `earnings` / `revenues`,
 * the window the Earnings tab shows), MSFT's highest figures as TradingView printed them, and
 * AAPL's FY dividends per share and yield from TradingView's quote websocket (2006–2025).
 * `PAGE_AXES` holds the rest of TradingView's charts, measured the same day. Everything else here
 * pins the rule's steps on plain inputs.
 */

/** U+202F (the gap before a magnitude suffix) as a plain space, so the pins read as printed. */
const legible = (text: string) => text.replaceAll('\u202f', ' ');

const printFigures = (values: readonly number[]) =>
  buildBoundedValueScale(values).ticks.map((tick) => legible(formatScaleTick(tick)));

interface TradingViewAxis {
  chart: string;
  /** The chart's highest and lowest value (one value: the lowest is above zero). */
  values: number[];
  ticks: string[];
}

const TRADINGVIEW_AXES: readonly TradingViewAxis[] = [
  {
    chart: 'AAOI Annual EPS',
    values: [10.67, -1.116233],
    ticks: ['12.00', '8.00', '4.00', '0.00', '−4.00'],
  },
  {
    chart: 'AAOI Annual revenue',
    values: [5_114_750_000, 189_996_684],
    ticks: ['6.00 B', '4.50 B', '3.00 B', '1.50 B', '0.00'],
  },
  {
    chart: 'AAOI Quarterly EPS',
    values: [1.00242, -0.31],
    ticks: ['1.05', '0.70', '0.35', '0.00', '−0.35'],
  },
  {
    chart: 'AAOI Quarterly revenue',
    values: [614_572_950, 40_673_000],
    ticks: ['640.00 M', '480.00 M', '320.00 M', '160.00 M', '0.00'],
  },
  {
    chart: 'AAPL Annual EPS',
    values: [12.239788, 2.248051],
    ticks: ['14.00', '10.50', '7.00', '3.50', '0.00'],
  },
  {
    chart: 'AAPL Annual revenue',
    values: [618_060_150_234, 227_461_939_394],
    ticks: ['640.00 B', '480.00 B', '320.00 B', '160.00 B', '0.00'],
  },
  {
    chart: 'AAPL Quarterly EPS',
    values: [2.919955, 0.986396],
    ticks: ['3.20', '2.40', '1.60', '0.80', '0.00'],
  },
  {
    chart: 'AAPL Quarterly revenue',
    values: [152_374_787_793, 73_334_747_261],
    ticks: ['160.00 B', '120.00 B', '80.00 B', '40.00 B', '0.00'],
  },
  {
    chart: 'NVDA Annual EPS',
    values: [25.6, 0.061143],
    ticks: ['28.00', '21.00', '14.00', '7.00', '0.00'],
  },
  {
    chart: 'NVDA Annual revenue',
    values: [1_106_491_211_008, 6_906_172_069],
    ticks: ['1.20 T', '900.00 B', '600.00 B', '300.00 B', '0.00'],
  },
  {
    chart: 'MSFT Annual EPS',
    values: [35.11],
    ticks: ['36.00', '27.00', '18.00', '9.00', '0.00'],
  },
  {
    chart: 'MSFT Annual revenue',
    values: [668.25e9],
    ticks: ['680.00 B', '510.00 B', '340.00 B', '170.00 B', '0.00'],
  },
  {
    chart: 'KO Annual EPS',
    values: [4.259089, 1.899239],
    ticks: ['4.40', '3.30', '2.20', '1.10', '0.00'],
  },
  {
    chart: 'KO Annual revenue',
    values: [53_917_920_098, 31_881_570_000],
    ticks: ['60.00 B', '45.00 B', '30.00 B', '15.00 B', '0.00'],
  },
];

test('TradingView oracles: every measured Earnings axis', () => {
  for (const { chart, values, ticks } of TRADINGVIEW_AXES) {
    assert.deepEqual(printFigures(values), ticks, chart);
  }
});

interface PageAxes {
  figures: TradingViewAxis[];
  /** The Overview cards' percent axes, highest and lowest value. */
  percents: TradingViewAxis[];
  /** The highest bar, and how tall TradingView draws it in percent of the plot. */
  capitalStructure: { chart: string; highest: number; barPercent: number }[];
  /** One chart's every series, oldest column first. */
  everyColumn: { chart: string; series: number[][]; ticks: string[] };
}

/**
 * TradingView's Statements, Statistics and Overview charts for AAOI, AAPL, KO, NVDA (Annual and
 * Quarterly) and MRNA, logged out, 2026-10-11: each chart's highest and lowest value over every
 * column its own series hold (read from the chart's props), and the rules it printed.
 */
const PAGE_AXES = JSON.parse(
  readFileSync(new URL('./fixtures/financials/tradingview-value-axes.json', import.meta.url), 'utf8'),
) as PageAxes;

test('TradingView oracles: every measured Statements, Statistics and Overview card axis', () => {
  for (const { chart, values, ticks } of PAGE_AXES.figures) {
    assert.deepEqual(printFigures(values), ticks, chart);
  }
});

test("TradingView oracles: the Overview cards' percent axes, without zero", () => {
  for (const { chart, values, ticks } of PAGE_AXES.percents) {
    assert.deepEqual(formatPercentTicks(buildBoundedSpanScale(values).ticks), ticks, chart);
  }
});

test('the axis covers every column, not the page: MRNA Quarterly cash flow', () => {
  const { series, ticks } = PAGE_AXES.everyColumn;
  // TradingView holds eight quarters logged out; the oldest, Q3 '24 (−1.57 B), sets the axis.
  assert.deepEqual(printFigures(series.flat()), ticks);
  // The newest seven alone would read 1.20 B … −1.20 B.
  assert.deepEqual(printFigures(series.flatMap((values) => values.slice(1))), [
    '1.20 B',
    '600.00 M',
    '0.00',
    '−600.00 M',
    '−1.20 B',
  ]);
});

test("Capital structure: TradingView's bar heights on the same axis", () => {
  for (const { chart, highest, barPercent } of PAGE_AXES.capitalStructure) {
    const [top] = buildBoundedValueScale([highest]).ticks;
    assert.equal(Number(((highest / top) * 100).toFixed(4)), barPercent, chart);
  }
});

test('TradingView oracle: the AAPL Dividends tab over 2006–2025, the yield axis without zero', () => {
  // TradingView's FY history, newest first (dps_common_stock_prim_issue_fy_h,
  // dividends_yield_fy_h); 2006–2011 paid nothing.
  const dividendsPerShare = [
    1.02, 0.98, 0.94, 0.9, 0.85, 0.795, 0.75, 0.68, 0.6, 0.545, 0.495, 0.4528572, 0.40714, 0.09464,
    0, 0, 0, 0, 0, 0,
  ];
  const yieldPercent = [
    0.399279730681907, 0.430220817419553, 0.549033350855674, 0.598284916572492, 0.5785461475633,
    0.708051300320627, 1.37098985467508, 1.20492602108621, 1.55722813392162, 1.93416733209121,
    1.72609188388109, 1.79794421836228, 2.3614566770289, 0.397227280135403, 0, 0, 0, 0, 0, 0,
  ];
  const perShare = buildBoundedValueScale(dividendsPerShare);
  assert.deepEqual(
    perShare.ticks.map((tick) => formatScaleTick(tick, 'ratio')),
    ['1.04', '0.78', '0.52', '0.26', '0.00'],
  );
  // The yield scale is `considerZero: false` on TradingView; 2006–2011's zeros floor it at 0.
  const yieldScale = buildBoundedSpanScale(yieldPercent);
  assert.equal(yieldScale.step, 0.6);
  assert.deepEqual(formatPercentTicks(yieldScale.ticks), ['2.4%', '1.8%', '1.2%', '0.6%', '0.0%']);

  // TradingView's Overview Dividend history card (also `considerZero: false`) over 2021–2025 draws
  // 0.35 / 0.42 / 0.49 / 0.56 / 0.63% (measured on AAPL's Overview, 2026-10-11).
  const overviewYield = buildBoundedSpanScale(yieldPercent.slice(0, 5));
  assert.deepEqual(formatPercentTicks(overviewYield.ticks), [
    '0.63%',
    '0.56%',
    '0.49%',
    '0.42%',
    '0.35%',
  ]);
});

test('an axis without zero: the lowest value floored to half its second digit', () => {
  // The app's AAPL window, FY2020–FY2025: 0.71 … 0.40%.
  const appWindow = buildBoundedSpanScale([0.708051, 0.578546, 0.598285, 0.549033, 0.430221, 0.39928]);
  assert.deepEqual(appWindow, { step: 0.1, ticks: [0.75, 0.65, 0.55, 0.45, 0.35] });
  // All negative: the value nearest zero is floored and becomes the top rule.
  assert.deepEqual(buildBoundedSpanScale([-20.4, -35]), { step: 4, ticks: [-20, -24, -28, -32, -36] });
  // Both signs keep zero on a rule, as TradingView does.
  const mixed = buildBoundedValueScale([1.5, -0.4]);
  assert.deepEqual(buildBoundedSpanScale([1.5, -0.4]), { step: mixed.step, ticks: mixed.ticks });
  // One repeated value has no span: the zero-based axis.
  const flat = buildBoundedValueScale([0.4, 0.4]);
  assert.deepEqual(buildBoundedSpanScale([0.4, null, 0.4]), { step: flat.step, ticks: flat.ticks });
});

test('the Overview Earnings dot plots: AAOI Quarterly as tv-08 draws it, Annual as the gallery', () => {
  // tv-08: revenue 268.11 M … 118.63 M, EPS 0.14 … −0.11.
  assert.deepEqual(printFigures([268_109_400, 118_630_000]), [
    '280.00 M',
    '210.00 M',
    '140.00 M',
    '70.00 M',
    '0.00',
  ]);
  assert.deepEqual(printFigures([0.142817, -0.1091]), ['0.16', '0.08', '0.00', '−0.08', '−0.16']);
  // financials-overview.html, Earnings cards · Annual (not measured on TradingView).
  assert.deepEqual(printFigures([1_048_938_000, 217_646_000]), [
    '1.20 B',
    '900.00 M',
    '600.00 M',
    '300.00 M',
    '0.00',
  ]);
  assert.deepEqual(printFigures([0.739329, -1.116233]), ['1.20', '0.60', '0.00', '−0.60', '−1.20']);
});

test('the step: the first level that wastes under 15% of the axis', () => {
  const stepOf = (values: number[]) => buildBoundedValueScale(values).step;
  // Level 0, one significant digit: 35.11 / 4 = 8.78 → 9, wasting 0.89 of 36.
  assert.equal(stepOf([35.11]), 9);
  // Level 1, half steps: 57 B / 4 = 14.25 B → 20 B wastes 23 B of 80 B; 15 B wastes 3 B.
  assert.equal(stepOf([57e9]), 15e9);
  // Level 2, two significant digits: 200 B wastes 131.75 B of 800 B (levels 0 and 1); 170 B.
  assert.equal(stepOf([668.25e9]), 170e9);
  // 0.3 wastes exactly 15% of 1.2 for 1.02 and is not taken (levels 0 and 1): 0.26.
  assert.equal(stepOf([1.02]), 0.26);
  // The same boundary at level 0: 6 wastes exactly 15% of 24 for 20.4, so level 1 gives 5.5;
  // 20.5 wastes less and keeps 6.
  assert.equal(stepOf([20.4]), 5.5);
  assert.equal(stepOf([20.5]), 6);
});

test('digits count from the units place: a raw step under 1 starts at tenths', () => {
  const stepOf = (values: number[]) => buildBoundedValueScale(values).step;
  // 0.284 / 4 = 0.071: 0.1, 0.1, then 0.08 (DESIGN's example).
  assert.equal(stepOf([0.284]), 0.08);
  // 0.048 / 4 = 0.012 still has 0 digits (log10 + 1 = −0.92 truncates toward 0, not down to −1):
  // 0.1, 0.05, 0.02, then 0.015, which wastes 20% but is the last level and stands. Counting
  // digits with floor would give 0.012.
  assert.deepEqual(buildBoundedValueScale([0.048]), {
    step: 0.015,
    ticks: [0.06, 0.045, 0.03, 0.015, 0],
    zeroIndex: 4,
    boldRuleIndex: 4,
  });
});

test('both signs: the larger side takes ⌈3 × its share⌉ bands; the finer step only if it reaches both ends', () => {
  // AAOI Annual EPS: 10.67 is 91% of the span, so 3 bands above and 1 below. The sides want 4 and
  // 1.2; 3 × 1.2 misses 10.67, so the axis takes 4.
  assert.deepEqual(buildBoundedValueScale([10.67, -1.116233]), {
    step: 4,
    ticks: [12, 8, 4, 0, -4],
    zeroIndex: 3,
    boldRuleIndex: 3,
  });
  // The Overview Annual EPS card: −1.12 is 60% of the span, 2 bands each side; 0.4 misses −1.12,
  // so 0.6, with zero on the middle rule. The raw step is 6 × 0.1 = 0.6000000000000001, so
  // TradingView's zero rule is 2.2e−16 and stays plain.
  assert.deepEqual(buildBoundedValueScale([0.739329, -1.116233]), {
    step: 0.6,
    ticks: [1.2, 0.6, 0, -0.6, -1.2],
    zeroIndex: 2,
    boldRuleIndex: null,
  });
  // 2 bands each side wanting 40 (for 69) and 35 (for 65): 2 × 35 reaches both, so 35.
  assert.deepEqual(buildBoundedValueScale([65, -69]), {
    step: 35,
    ticks: [70, 35, 0, -35, -70],
    zeroIndex: 2,
    boldRuleIndex: 2,
  });
  // The negative side larger with 3 bands: zero on the second rule.
  assert.deepEqual(buildBoundedValueScale([0.2, -1]), {
    step: 0.35,
    ticks: [0.35, 0, -0.35, -0.7, -1.05],
    zeroIndex: 1,
    boldRuleIndex: 1,
  });
  // AAOI Quarterly EPS: both sides want 0.35. The zero rule is 0, not float noise or −0.
  const quarterly = buildBoundedValueScale([1.00242, -0.31, null]);
  assert.deepEqual(quarterly.ticks, [1.05, 0.7, 0.35, 0, -0.35]);
  assert.ok(Object.is(quarterly.ticks[3], 0));
});

test('one sign: zero on the bottom rule, or the top when every value is negative', () => {
  assert.deepEqual(buildBoundedValueScale([-0.26, -1.01]), {
    step: 0.26,
    ticks: [0, -0.26, -0.52, -0.78, -1.04],
    zeroIndex: 0,
    boldRuleIndex: 0,
  });
  assert.ok(Object.is(buildBoundedValueScale([-0.26, -1.01]).ticks[0], 0));
  assert.equal(buildBoundedValueScale([3, 0]).zeroIndex, 4);
  // A raw step on a power of ten is the step: 4,000 → 1,000.
  assert.equal(buildBoundedValueScale([4000]).step, 1000);
});

test('missing values are skipped; nothing finite or only zeros is 4/3/2/1/0', () => {
  const fallback = { step: 1, ticks: [4, 3, 2, 1, 0], zeroIndex: 4, boldRuleIndex: 4 };
  assert.deepEqual(buildBoundedValueScale([]), fallback);
  assert.deepEqual(buildBoundedValueScale([null, undefined, Number.NaN, Infinity]), fallback);
  assert.deepEqual(buildBoundedValueScale([0, 0, null]), fallback);
  assert.deepEqual(
    buildBoundedValueScale([null, 35.11, Number.NaN]),
    buildBoundedValueScale([35.11]),
  );
});

/**
 * TradingView's Overview cards, read live 2026-11-06 at 1916 (logged out, in-chart Financials):
 * each EPS card's highest and lowest value over its five columns, and whether its zero rule was
 * the bold `boldLine` with a bold 0.00. TradingView's `HIGHLIGHT_ZERO_LINE` bolds a rule whose
 * value is exactly 0, adding the rule values up in floating point.
 */
const TRADINGVIEW_ZERO_RULES: ReadonlyArray<{
  card: string;
  values: [number, number];
  ticks: string[];
  boldRuleIndex: number | null;
}> = [
  // 6 × 0.1 = 0.6000000000000001: the middle rule is 2.2e−16.
  {
    card: 'AAOI Annual EPS',
    values: [0.740243, -1.116233],
    ticks: ['1.20', '0.60', '0.00', '−0.60', '−1.20'],
    boldRuleIndex: null,
  },
  {
    card: 'AAOI Quarterly EPS',
    values: [0.5542, -0.1091],
    ticks: ['0.60', '0.40', '0.20', '0.00', '−0.20'],
    boldRuleIndex: 3,
  },
  {
    card: 'INTC Annual EPS',
    values: [1.959194, -0.142445],
    ticks: ['2.10', '1.40', '0.70', '0.00', '−0.70'],
    boldRuleIndex: null,
  },
  {
    card: 'INTC Quarterly EPS',
    values: [0.52, 0.018967],
    ticks: ['0.60', '0.45', '0.30', '0.15', '0.00'],
    boldRuleIndex: 4,
  },
  {
    card: 'KO Annual EPS',
    values: [3.339367, 2.48],
    ticks: ['3.60', '2.70', '1.80', '0.90', '0.00'],
    boldRuleIndex: 4,
  },
  // All negative, zero on the top rule: −6.8 plus 4 × 1.7000000000000002 is 8.9e−16.
  {
    card: 'RIVN Annual EPS',
    values: [-2.11086, -6.553261],
    ticks: ['0.00', '−1.70', '−3.40', '−5.10', '−6.80'],
    boldRuleIndex: null,
  },
  {
    card: 'RIVN Quarterly EPS',
    values: [-0.473019, -0.708447],
    ticks: ['0.00', '−0.20', '−0.40', '−0.60', '−0.80'],
    boldRuleIndex: 0,
  },
  {
    card: 'LCID Annual EPS',
    values: [-9.873, -15.1],
    ticks: ['0.00', '−4.00', '−8.00', '−12.00', '−16.00'],
    boldRuleIndex: 0,
  },
];

test("the zero rule is bold only where TradingView's arithmetic lands it on 0", () => {
  for (const { card, values, ticks, boldRuleIndex } of TRADINGVIEW_ZERO_RULES) {
    assert.deepEqual(printFigures(values), ticks, card);
    assert.equal(buildBoundedValueScale(values).boldRuleIndex, boldRuleIndex, card);
  }
  // Zero on the bottom rule is always bold, whatever the step.
  assert.equal(buildBoundedValueScale([0.71, 0.3]).boldRuleIndex, 4);
});

test('percent labels print at the decimals their rules need', () => {
  assert.deepEqual(formatPercentTicks([2.4, 1.8, 1.2, 0.6, 0]), ['2.4%', '1.8%', '1.2%', '0.6%', '0.0%']);
  // A rule is never rounded to fewer decimals than it has.
  assert.deepEqual(formatPercentTicks([0.75, 0.65, 0.55, 0.45, 0.35]), [
    '0.75%',
    '0.65%',
    '0.55%',
    '0.45%',
    '0.35%',
  ]);
  assert.deepEqual(formatPercentTicks([12, 9, 6, 3, 0]), ['12%', '9%', '6%', '3%', '0%']);
  assert.deepEqual(formatPercentTicks([0, -0.6, -1.2]), ['0.0%', '−0.6%', '−1.2%']);
  // At most two decimals, as TradingView counts them after `toFixed(2)`: a 0.075 step.
  const fine = formatPercentTicks([0.3, 0.225, 0.15, 0.075, 0]);
  assert.equal(fine.length, 5);
  for (const label of fine) assert.match(label, /^\d+\.\d{2}%$/);
  assert.deepEqual(fine.slice(0, 3), ['0.30%', '0.23%', '0.15%']);
});
