import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeRegressionTrend,
  snapRegressionTrendLogicalIndex,
} from '../features/chart/lib/drawing-analytics.ts';
import { getDrawingRenderedSegments, getOpenArrowHeadWings } from '../features/chart/lib/drawing-geometry.ts';
import { buildDrawingStatsRows, getDrawingStatsCardLayout } from '../features/chart/lib/drawing-stats.ts';
import {
  createDrawingImageCache,
  DRAWING_HANDLE_RADIUS,
  getDefaultDrawingLeftEnd,
  getDefaultDrawingRightEnd,
  migratePathRightEnd,
  PATH_LINE_ENDS_SINCE,
} from '../features/chart/lib/drawing-tools.ts';
import { LINE_PROBE_DOT_RADIUS } from '../features/chart/lib/painters/line-probe.ts';
import {
  dragParallelChannelHandle,
  normalizeParallelChannelAnchors,
  type ChannelScale,
} from '../features/chart/lib/parallel-channel.ts';
import type { ChartDrawing, DrawingStatsState } from '../features/chart/types/drawings.ts';
import type { Candle } from '../features/chart/types/market.ts';

/**
 * The numbers here are TradingView's own, taken from its recording of AVGO 1D (2026-09-23) and
 * from its charting library's output, so a failure means we no longer match TradingView.
 */

// AVGO daily closes from Wed 30 Apr 2025 to Mon 23 Mar 2026 inclusive (225 bars).
const AVGO_CLOSES = [
  192.47, 197.33, 203.64, 200.72, 200.09, 204.81, 207.77, 208.2, 221.58, 232.42, 232.12, 232.64,
  228.61, 230.63, 231.68, 229.73, 230.53, 228.72, 235.65, 239.43, 241.97, 242.07, 248.71, 256.85,
  261.08, 259.93, 246.93, 244.28, 244.63, 252.91, 256.07, 248.7, 252.1, 249.37, 251.26, 249.99,
  253.77, 263.77, 264.65, 270.17, 269.35, 275.65, 264.74, 269.9, 275.18, 274.18, 271.8, 277.9,
  275.4, 274.38, 275.6, 280.94, 280.81, 286.45, 283.34, 288.21, 278.59, 283.69, 288.71, 290.18,
  294.3, 297.42, 302.62, 293.7, 288.64, 297.72, 292.93, 301.67, 303.76, 304.97, 303.9, 312.83,
  309.09, 311.23, 306.34, 305.76, 294.91, 291.17, 289.6, 294, 294.23, 298.01, 300.25, 308.65,
  297.39, 298.24, 302.39, 306.1, 334.89, 345.65, 336.67, 369.57, 359.63, 359.87, 364.09, 360,
  346.17, 345.35, 344.94, 338.79, 338.94, 339.31, 336.1, 334.53, 327.9, 329.91, 333.39, 338.18,
  338.37, 335.49, 336.41, 345.5, 345.02, 324.63, 356.7, 344.13, 351.33, 354.15, 349.33, 349.24,
  342.66, 340.3, 344.29, 354.13, 362.05, 372.97, 385.98, 376.47, 369.63, 362.55, 351.94, 358.98,
  355.59, 349.43, 358.39, 351.96, 355.22, 339.98, 342.46, 342.65, 340.5, 354.42, 346.82, 340.2,
  377.96, 385.03, 397.57, 402.96, 386.08, 381.57, 380.61, 381.03, 390.24, 401.1, 406.29, 412.97,
  406.37, 359.93, 339.81, 341.3, 326.02, 329.88, 340.36, 341.45, 349.32, 350.22, 352.13, 349.39,
  349.85, 346.1, 347.62, 343.42, 343.77, 343.5, 332.48, 344.97, 352.21, 354.61, 339.89, 343.02,
  351.71, 332.6, 328.8, 325.49, 320.05, 324.85, 332.79, 333.24, 330.73, 331.3, 331.11, 320.33,
  308.05, 310.51, 332.92, 343.94, 340.44, 342.76, 331.17, 325.17, 332.54, 333.51, 333.99, 332.65,
  330.34, 325.49, 332.31, 321.7, 319.55, 318.82, 313.84, 317.53, 332.77, 330.48, 345.75, 342.58,
  341.57, 335.97, 322.16, 324.92, 321.31, 315.93, 319.84, 310.51, 322.51,
];
const toCandles = (closes: number[]): Candle[] =>
  closes.map((close, index) => ({ time: index * 86_400_000, open: close, high: close, low: close, close, volume: 0 }));

test('regression trend reproduces TradingView on AVGO 30 Apr 2025 - 23 Mar 2026', () => {
  const result = computeRegressionTrend(toCandles(AVGO_CLOSES), 0, AVGO_CLOSES.length - 1);
  assert.ok(result);
  // TradingView's price axis read 255.13 and 373.63, and its label 0.7389899566819221.
  assert.equal(result.startPrice.toFixed(2), '255.13');
  assert.equal(result.endPrice.toFixed(2), '373.63');
  assert.ok(Math.abs(result.pearson - 0.7389899566819221) < 1e-14);
  assert.equal(result.startIndex, 0);
  assert.equal(result.endIndex, AVGO_CLOSES.length - 1);
});

test('regression trend bands use the sample deviation of the residuals', () => {
  // Residuals +1, -1, +1, -1 around y = x: the sample deviation is sqrt(4 / 3).
  const result = computeRegressionTrend(toCandles([1, 0, 3, 2]), 0, 3);
  assert.ok(result);
  const slope = (result.endPrice - result.startPrice) / 3;
  const residuals = [1, 0, 3, 2].map((close, index) => close - (result.startPrice + slope * index));
  const expected = Math.sqrt(residuals.reduce((sum, value) => sum + value * value, 0) / 3);
  assert.ok(Math.abs(result.deviation - expected) < 1e-12);
});

test('regression trend is the same in either anchor order and reports |r|', () => {
  const falling = toCandles([10, 9.5, 8, 8.2, 7, 6.1, 6.4, 5]);
  const forward = computeRegressionTrend(falling, 1, 6);
  const backward = computeRegressionTrend(falling, 6, 1);
  assert.deepEqual(forward, backward);
  assert.ok(forward && forward.pearson > 0.9 && forward.pearson <= 1);
  assert.ok(forward.endPrice < forward.startPrice);
});

test('regression trend holds anchors to the loaded bars and needs two of them', () => {
  const candles = toCandles([1, 2, 3, 4, 5]);
  const clamped = computeRegressionTrend(candles, 2.6, 40);
  assert.ok(clamped);
  assert.equal(clamped.startIndex, 2);
  assert.equal(clamped.endIndex, 4);
  assert.equal(computeRegressionTrend(candles, 3.1, 3.9), null);
  assert.equal(computeRegressionTrend([], 0, 3), null);
  const flat = computeRegressionTrend(toCandles([5, 5, 5]), 0, 2);
  assert.ok(flat);
  assert.equal(flat.pearson, 0);
  assert.equal(flat.deviation, 0);
});

test('regression trend anchors snap to the bar under them and never past the last one', () => {
  assert.equal(snapRegressionTrendLogicalIndex(12.93, 50), 12);
  assert.equal(snapRegressionTrendLogicalIndex(12, 50), 12);
  assert.equal(snapRegressionTrendLogicalIndex(71.2, 50), 49);
  // Older than the loaded history is still a real bar; it is not pulled onto the first one.
  assert.equal(snapRegressionTrendLogicalIndex(-3.4, 50), -4);
});

const linear: ChannelScale = { toScale: (price) => price, fromScale: (value) => value };
const logarithmic: ChannelScale = { toScale: (price) => Math.log10(price), fromScale: (value) => 10 ** value };
const close = (actual: number, expected: number, epsilon = 1e-9) =>
  assert.ok(Math.abs(actual - expected) < epsilon, `${actual} is not ${expected}`);
// TradingView's own case: points (bar 200, 400), (bar 240, 420), (bar 220, 380) are stored as
// (200, 400), (240, 420), (200, 370).
const channel = [
  { logicalIndex: 200, price: 400 },
  { logicalIndex: 240, price: 420 },
  { logicalIndex: 220, price: 380 },
];

test('parallel channel stores its width point at the first point time', () => {
  const [first, second, third] = normalizeParallelChannelAnchors(channel, linear);
  assert.deepEqual(first, channel[0]);
  assert.deepEqual(second, channel[1]);
  assert.equal(third!.logicalIndex, 200);
  close(third!.price, 370);
});

test('parallel channel corners move their side and keep the width', () => {
  const pointer = { logicalIndex: 190, price: 450 };
  const [first, second, third] = dragParallelChannelHandle(channel, 'start', pointer, linear);
  assert.deepEqual(first, pointer);
  assert.deepEqual(second, channel[1]);
  close(third!.price - first!.price, -30);
  assert.equal(third!.logicalIndex, 190);

  const [upperFirst, , upperThird] = dragParallelChannelHandle(channel, 'third', pointer, linear);
  assert.deepEqual(upperThird, pointer);
  close(upperFirst!.price, 480);
  assert.equal(upperFirst!.logicalIndex, 190);

  const [endFirst, endSecond, endThird] = dragParallelChannelHandle(channel, 'channel-upper-end', pointer, linear);
  assert.deepEqual(endFirst, channel[0]);
  assert.equal(endSecond!.logicalIndex, 190);
  close(endSecond!.price, 480);
  close(endThird!.price, 370);

  const [, plainSecond, plainThird] = dragParallelChannelHandle(channel, 'end', pointer, linear);
  assert.deepEqual(plainSecond, pointer);
  close(plainThird!.price, 370);
});

test('parallel channel rail midpoints move one rail through the pointer', () => {
  // Base at bar 230 is 415; the offset rail must pass through (230, 440).
  const [first, second, third] = dragParallelChannelHandle(
    channel,
    'channel-upper-mid',
    { logicalIndex: 230, price: 440 },
    linear
  );
  assert.deepEqual([first, second], [channel[0], channel[1]]);
  close(third!.price, 425);

  // The base moves so it passes through (230, 400) and the offset rail stays at 370 on bar 200.
  const [baseFirst, baseSecond, baseThird] = dragParallelChannelHandle(
    channel,
    'channel-base-mid',
    { logicalIndex: 230, price: 400 },
    linear
  );
  close(baseFirst!.price, 385);
  close(baseSecond!.price, 405);
  close(baseThird!.price, 370);
});

test('parallel channel falls back to price space rather than write NaN on a log scale', () => {
  const belowZero = [
    { logicalIndex: 100, price: 2 },
    { logicalIndex: 200, price: 5 },
    { logicalIndex: 100, price: -1 },
  ];
  for (const target of ['start', 'end', 'third', 'channel-upper-end', 'channel-upper-mid', 'channel-base-mid'] as const) {
    const anchors = dragParallelChannelHandle(belowZero, target, { logicalIndex: 150, price: 4 }, logarithmic);
    assert.ok(anchors.every((anchor) => Number.isFinite(anchor.price)), target);
  }
});

const channelDrawing = (extend: ChartDrawing['extend']) =>
  ({ kind: 'parallel-channel', extend, showMidline: true }) as ChartDrawing;
const pane = { left: 0, top: 0, width: 1000, height: 500 };

test('an extended parallel channel runs every rail to the pane edge on its own', () => {
  // A rising base that leaves through the top at x=700 while the offset rail below carries on.
  const points = [
    { x: 400, y: 300 },
    { x: 500, y: 200 },
    { x: 400, y: 380 },
  ];
  const [base, upper, midline] = getDrawingRenderedSegments(channelDrawing('right'), points, pane);
  assert.deepEqual(base!.start, { x: 400, y: 300 });
  assert.equal(base!.end.x, 1000);
  assert.deepEqual(upper!.end, { x: 1000, y: -220 });
  assert.equal(midline!.end.x, 1000);
  assert.equal(midline!.midline, true);

  const [leftBase, leftUpper] = getDrawingRenderedSegments(channelDrawing('left'), points, pane);
  assert.deepEqual(leftBase!.start, { x: 0, y: 700 });
  assert.deepEqual(leftUpper!.start, { x: 0, y: 780 });
  assert.deepEqual(leftUpper!.end, { x: 500, y: 280 });

  // Unextended, both rails end at the anchors' times: a parallelogram with vertical ends.
  const [plainBase, plainUpper] = getDrawingRenderedSegments(channelDrawing('none'), points, pane);
  assert.equal(plainBase!.start.x, plainUpper!.start.x);
  assert.equal(plainBase!.end.x, plainUpper!.end.x);
});

test('parallel channel keeps its offset in scale space on a log scale', () => {
  const pointer = { logicalIndex: 190, price: 800 };
  const [first, , third] = dragParallelChannelHandle(channel, 'start', pointer, logarithmic);
  const [normalizedFirst, , normalizedThird] = normalizeParallelChannelAnchors(channel, logarithmic);
  close(Math.log10(third!.price) - Math.log10(first!.price), Math.log10(normalizedThird!.price) - Math.log10(normalizedFirst!.price));
});

const allStats: DrawingStatsState = {
  priceRange: true,
  percentChange: true,
  change: true,
  barsRange: true,
  dateTimeRange: true,
  distance: true,
  angle: true,
  alwaysShow: true,
  position: 'center',
};
const format = (value: number) => value.toFixed(2);
const DAY = 86_400_000;
const rowsFor = (overrides: Partial<Parameters<typeof buildDrawingStatsRows>[0]>) =>
  buildDrawingStatsRows({
    stats: allStats,
    firstPrice: 400,
    secondPrice: 440,
    firstBar: 200,
    secondBar: 260,
    spanMs: 89 * DAY,
    spanInDays: true,
    start: { x: 823, y: 427.15 },
    end: { x: 1183, y: 284.81 },
    priceTick: 0.01,
    formatPrice: format,
    locale: 'en-US',
    ...overrides,
  }).map((row) => row.text);

test('info line stats read like TradingView for a rising line', () => {
  assert.deepEqual(rowsFor({}), ['40.00 (10.00%), 4,000', '60 bars (89d), distance: 387 px', '21.57º']);
});

test('info line stats read like TradingView for falling and leftward lines', () => {
  assert.deepEqual(rowsFor({ firstPrice: 440, secondPrice: 400, start: { x: 823, y: 284.81 }, end: { x: 1183, y: 427.15 } }), [
    '−40.00 (−9.09%), −4,000',
    '60 bars (89d), distance: 387 px',
    '-21.57º',
  ]);
  assert.deepEqual(
    rowsFor({ firstBar: 260, secondBar: 200, spanMs: -89 * DAY, start: { x: 1183, y: 427.15 }, end: { x: 823, y: 284.81 } }),
    ['40.00 (10.00%), 4,000', '-60 bars (-89d), distance: 387 px', '158.43º']
  );
});

test('info line stats match the AVGO recording', () => {
  assert.deepEqual(
    rowsFor({
      firstPrice: 405.81,
      secondPrice: 210.21,
      firstBar: 0,
      secondBar: 232,
      spanMs: 337 * DAY,
      start: { x: 645.7, y: 245.5 },
      end: { x: 1132, y: 479.6 },
    }),
    ['−195.60 (−48.20%), −19,560', '232 bars (337d), distance: 540 px', '-25.71º']
  );
});

test('a flat info line drawn leftward reads 180, as TradingView does', () => {
  const [, , angle] = rowsFor({ secondPrice: 400, secondBar: 199, spanMs: -DAY, start: { x: 724, y: 600 }, end: { x: 718, y: 600 } });
  assert.equal(angle, '180º');
});

test('info line stats drop the span and the angle at zero length', () => {
  assert.deepEqual(
    rowsFor({ secondPrice: 400, secondBar: 200, spanMs: 0, end: { x: 823, y: 427.15 } }),
    ['0.00 (0.00%), 0', '0 bars, distance: 0 px']
  );
});

test('info line stats follow the stat flags and print intraday spans in parts', () => {
  assert.deepEqual(
    rowsFor({ stats: { ...allStats, priceRange: false, change: false, distance: false, angle: false }, spanMs: 90 * 60_000, spanInDays: false }),
    ['10.00%', '60 bars (1h 30m)']
  );
  assert.deepEqual(rowsFor({ stats: { ...allStats, priceRange: false, percentChange: false, change: false } }).length, 2);
});

test('stats card is sized and placed like TradingView', () => {
  const bounds = { left: 0, top: 0, width: 2000, height: 1000 };
  // TradingView's rising case: midpoint (1003, 355.98) puts the card at (1015, 367), below.
  // Its 233.22px card was widened to 234.22 to keep an even width.
  const rising = getDrawingStatsCardLayout([179.22, 176.2, 40], { x: 823, y: 427.15 }, { x: 1183, y: 284.81 }, 'center', bounds);
  assert.ok(rising);
  assert.equal(rising.x, 1015);
  assert.equal(rising.y, 367);
  assert.equal(rising.height, 94);
  close(rising.width, 234.22);
  assert.deepEqual(rising.rows.map((row) => row.centerY), [388, 414, 440]);
  assert.equal(rising.rows[0]!.textX, 1015 + 42);
  // Falling to the right, the card goes above: floor(355.98 - 12 - 94) = 249.
  const falling = getDrawingStatsCardLayout([180, 176.2, 40], { x: 823, y: 284.81 }, { x: 1183, y: 427.15 }, 'center', bounds);
  assert.equal(falling?.y, 249);
  // Its leftward card measured 190.541 + 54 and was drawn 245.54 wide: rounding decides, not flooring.
  const leftward = getDrawingStatsCardLayout([190.541], { x: 1183, y: 427.15 }, { x: 823, y: 284.81 }, 'center', bounds);
  close(leftward!.width, 245.541);
  const twoRows = getDrawingStatsCardLayout([120, 100], { x: 10, y: 10 }, { x: 10, y: 10 }, 'center', bounds);
  assert.equal(twoRows?.height, 68);
  assert.equal(twoRows?.width, 174);
});

const sortPoints = (points: Array<{ x: number; y: number }>) =>
  points.map((point) => [Number(point.x.toFixed(9)), Number(point.y.toFixed(9))]).sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!);

test("a path's open arrowhead wings end 5 x lineWidth back and 5 x lineWidth aside", () => {
  // TradingView at 2px: each wing is 14.1px long at 45 degrees to the line.
  const wings = getOpenArrowHeadWings({ x: 0, y: 0 }, { x: -10, y: 0 }, 2);
  assert.ok(wings);
  assert.deepEqual(sortPoints(wings), [
    [-10, -10],
    [-10, 10],
  ]);
  wings.forEach((wing) => close(Math.hypot(wing.x, wing.y), Math.SQRT2 * 10));
});

test('the arrowhead turns with a diagonal end segment and scales with the width', () => {
  // At 1px the reach is 5: 5 back along the unit vector (1, 1) / sqrt(2) and 5 along the
  // normal (-1, 1) / sqrt(2), either way.
  const unit = Math.SQRT1_2;
  const wings = getOpenArrowHeadWings({ x: 100, y: 100 }, { x: 50, y: 50 }, 1);
  assert.ok(wings);
  assert.deepEqual(
    sortPoints(wings),
    sortPoints([
      { x: 100 - 5 * unit - 5 * unit, y: 100 - 5 * unit + 5 * unit },
      { x: 100 - 5 * unit + 5 * unit, y: 100 - 5 * unit - 5 * unit },
    ])
  );
  // Each wing makes 45 degrees with the segment and is 5 * sqrt(2) long.
  wings.forEach((wing) => {
    const backX = 100 - wing.x;
    const backY = 100 - wing.y;
    close(Math.hypot(backX, backY), 5 * Math.SQRT2);
    const cosine = (backX * unit + backY * unit) / Math.hypot(backX, backY);
    close((Math.acos(cosine) * 180) / Math.PI, 45);
  });
  // At 4px the reach is 20px.
  const wide = getOpenArrowHeadWings({ x: 0, y: 0 }, { x: 0, y: 30 }, 4);
  assert.deepEqual(sortPoints(wide!), [
    [-20, 20],
    [20, 20],
  ]);
});

test('coincident points give no arrowhead', () => {
  assert.equal(getOpenArrowHeadWings({ x: 5, y: 5 }, { x: 5, y: 5 }, 2), null);
  assert.equal(getOpenArrowHeadWings({ x: 5, y: 5 }, { x: 5.5, y: 5.5 }, 2), null);
});

test('a new path ends in an arrow on the right and nothing on the left', () => {
  assert.equal(getDefaultDrawingRightEnd('path'), 'arrow');
  assert.equal(getDefaultDrawingLeftEnd('path'), 'none');
  assert.equal(getDefaultDrawingRightEnd('arrow'), 'arrow');
  assert.equal(getDefaultDrawingRightEnd('polyline'), 'none');
  assert.equal(getDefaultDrawingRightEnd('trend-line'), 'none');
});

test('a path saved before its ends became settings keeps the arrow it was painted with', () => {
  const before = PATH_LINE_ENDS_SINCE - 1;
  assert.equal(migratePathRightEnd('path', 'none', before), 'arrow');
  assert.equal(migratePathRightEnd('path', 'none', undefined), 'arrow');
  assert.equal(migratePathRightEnd('path', 'none', Number.NaN), 'arrow');
  // A 'none' saved at or after the cut-over was chosen and stays.
  assert.equal(migratePathRightEnd('path', 'none', PATH_LINE_ENDS_SINCE), 'none');
  assert.equal(migratePathRightEnd('path', 'none', PATH_LINE_ENDS_SINCE + 86_400_000), 'none');
  assert.equal(migratePathRightEnd('path', 'arrow', before), 'arrow');
  // Other tools are left alone.
  assert.equal(migratePathRightEnd('trend-line', 'none', before), 'none');
  assert.equal(migratePathRightEnd('polyline', 'none', undefined), 'none');
});

test("anchor handles are TradingView's ring and the probe dot keeps its size", () => {
  // TradingView at 2px: a ring 12px across with a 2px stroke, so radius 5 at the stroke centre.
  assert.equal(DRAWING_HANDLE_RADIUS, 5);
  // The probe dot is not an anchor handle: its 4.5px core stays as it was before the handle grew.
  assert.equal(LINE_PROBE_DOT_RADIUS, 2.25);
});

test('a drawing bitmap survives a shared frame and reloads after deletion and undo', (t) => {
  const created: HTMLImageElement[] = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement() {
        const image = { complete: true, naturalWidth: 32 } as HTMLImageElement;
        created.push(image);
        return image;
      },
    },
  });

  const dirty = { current: false };
  const images = createDrawingImageCache(dirty);
  const first = images.get('first')!;
  const second = images.get('second')!;
  assert.equal(images.get('first'), first);
  images.finishFrame();
  first.onload?.call(first, new Event('load'));
  assert.equal(dirty.current, true);

  assert.equal(images.get('second'), second);
  images.finishFrame();
  assert.equal(first.onload, null);
  assert.notEqual(images.get('first'), first);
  assert.equal(created.length, 3);
});
