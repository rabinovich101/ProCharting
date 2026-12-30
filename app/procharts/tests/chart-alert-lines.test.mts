import assert from 'node:assert/strict';
import test from 'node:test';

import { getLogicalIndexAtTime, getTimeAtVirtualIndex } from '../features/chart/lib/bar-index.ts';
import {
  getChartAlertLineValueAtBar,
  getChartAlertLineValueKey,
  type ChartAlertLine,
} from '../features/chart/lib/chart-alert-lines.ts';
import {
  CHART_ALERT_STORAGE_VERSION,
  evaluateChartAlert,
  formatChartAlertConditions,
  parseChartAlertsStorage,
  serializeChartAlertsStorage,
  type ChartAlert,
} from '../features/chart/lib/chart-alerts.ts';
import {
  getAlertLineComparators,
  getAlertDrawings,
  getDrawingAlertLine,
  getDrawingAlertLineOptions,
  getDrawingAlertLineRails,
  refreshAlertLines,
} from '../features/chart/lib/drawing-alert-lines.ts';
import { resolveChartAlertRuntimeSnapshot } from '../features/chart/lib/use-chart-alerts.ts';
import { getDrawingRenderedSegments } from '../features/chart/lib/drawing-geometry.ts';
import type { DrawingToolId } from '../features/chart/types/drawing-tools.ts';
import type { ChartDrawing, DrawingExtendMode } from '../features/chart/types/drawings.ts';
import type { Candle } from '../features/chart/types/market.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** US equity bars: weekdays only, so a weekend is no bar and a bar steps more than its interval. */
const sessionBars = (interval: '1d' | '4h', count: number): Candle[] => {
  const bars: Candle[] = [];
  const stamps = interval === '1d' ? [13.5 * HOUR] : [12 * HOUR, 16 * HOUR];
  for (let day = Date.UTC(2026, 0, 5); bars.length < count; day += DAY) {
    const weekday = new Date(day).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    for (const offset of stamps) {
      if (bars.length === count) break;
      const close = 100 + bars.length * 0.25;
      bars.push({ time: day + offset, open: close, high: close + 1, low: close - 1, close, volume: 1 });
    }
  }
  return bars;
};

const SERIES = {
  '1d': { candles: sessionBars('1d', 300), intervalMs: DAY },
  '4h': { candles: sessionBars('4h', 300), intervalMs: 4 * HOUR },
} as const;

const drawing = (
  kind: DrawingToolId,
  anchors: Array<{ bar: number; price: number }>,
  series: (typeof SERIES)['1d'],
  extend: DrawingExtendMode = 'none',
): ChartDrawing =>
  ({
    id: `${kind}-1`,
    kind,
    extend,
    showMidline: true,
    anchors: anchors.map(({ bar, price }) => ({
      logicalIndex: -999,
      price,
      time: getTimeAtVirtualIndex(bar, series.candles, series.intervalMs),
    })),
  }) as unknown as ChartDrawing;

// The chart's projection of a pane showing bars 100-339 (the last 40 are future space) at a
// price scale wide enough that no extended line leaves through the top or bottom.
const VIEW = { startIndex: 100, candlesPerView: 240 };
const AREA = { left: 0, top: 0, width: 2_400, height: 2_000 };
const PRICES = { min: -1_000, max: 1_000 };
const xForIndex = (index: number) => AREA.left + ((index - VIEW.startIndex) / VIEW.candlesPerView) * AREA.width;
const yForPrice = (price: number) => AREA.top + ((PRICES.max - price) / (PRICES.max - PRICES.min)) * AREA.height;
const priceForY = (y: number) => PRICES.max - ((y - AREA.top) / AREA.height) * (PRICES.max - PRICES.min);

/** The painted segment's price at `x`, or undefined where the segment does not reach. */
const paintedPriceAt = (segment: { start: { x: number; y: number }; end: { x: number; y: number } }, x: number) => {
  const left = Math.min(segment.start.x, segment.end.x);
  const right = Math.max(segment.start.x, segment.end.x);
  if (x < left - 1e-6 || x > right + 1e-6) return undefined;
  if (Math.abs(segment.end.x - segment.start.x) < 1e-9) return undefined;
  const t = (x - segment.start.x) / (segment.end.x - segment.start.x);
  return priceForY(segment.start.y + (segment.end.y - segment.start.y) * t);
};

// Which painted segment each rail is, in `getDrawingRenderedSegments`' order.
const SEGMENT_FOR_RAIL = { base: 0, offset: 1, middle: 2, first: 0, second: 1 } as const;

const CASES: Array<{ kind: DrawingToolId; anchors: Array<{ bar: number; price: number }>; extend?: DrawingExtendMode }> = [
  { kind: 'horizontal-line', anchors: [{ bar: 180, price: 120 }] },
  { kind: 'horizontal-ray', anchors: [{ bar: 180, price: 120 }] },
  { kind: 'cross-line', anchors: [{ bar: 180, price: 120 }] },
  { kind: 'trend-line', anchors: [{ bar: 150, price: 110 }, { bar: 230, price: 150 }] },
  { kind: 'trend-line', anchors: [{ bar: 150, price: 110 }, { bar: 230, price: 150 }], extend: 'right' },
  { kind: 'trend-line', anchors: [{ bar: 150, price: 110 }, { bar: 230, price: 150 }], extend: 'both' },
  { kind: 'trend-line', anchors: [{ bar: 230, price: 150 }, { bar: 150, price: 110 }], extend: 'left' },
  // A future anchor: the chart extrapolates at the measured spacing, so must the alert.
  { kind: 'trend-line', anchors: [{ bar: 250, price: 130 }, { bar: 320, price: 95 }], extend: 'right' },
  { kind: 'ray', anchors: [{ bar: 150, price: 110 }, { bar: 200, price: 125 }] },
  { kind: 'extended-line', anchors: [{ bar: 150, price: 110 }, { bar: 200, price: 125 }] },
  { kind: 'info-line', anchors: [{ bar: 150, price: 110 }, { bar: 200, price: 125 }] },
  { kind: 'trend-angle', anchors: [{ bar: 150, price: 110 }, { bar: 200, price: 125 }] },
  {
    kind: 'parallel-channel',
    anchors: [{ bar: 140, price: 100 }, { bar: 240, price: 160 }, { bar: 190, price: 150 }],
    extend: 'right',
  },
  {
    kind: 'parallel-channel',
    anchors: [{ bar: 140, price: 100 }, { bar: 240, price: 160 }, { bar: 190, price: 110 }],
  },
  { kind: 'flat-top-bottom', anchors: [{ bar: 140, price: 140 }, { bar: 240, price: 170 }, { bar: 190, price: 115 }] },
  {
    kind: 'disjoint-channel',
    anchors: [{ bar: 140, price: 100 }, { bar: 240, price: 160 }, { bar: 150, price: 90 }, { bar: 250, price: 120 }],
  },
];

for (const [interval, series] of Object.entries(SERIES)) {
  test(`every line's alert price is where the chart paints it (${interval}, session gaps)`, () => {
    for (const { kind, anchors, extend } of CASES) {
      const subject = drawing(kind, anchors, series, extend);
      const points = subject.anchors.map((anchor) => ({
        x: xForIndex(getLogicalIndexAtTime(anchor.time!, series.candles, series.intervalMs)),
        y: yForPrice(anchor.price),
      }));
      const segments = getDrawingRenderedSegments(subject, points, AREA);
      const rails = getDrawingAlertLineRails(kind);
      assert.ok(rails.length > 0, kind);

      for (const rail of rails) {
        const line = getDrawingAlertLine(subject, rail, series.candles, series.intervalMs);
        assert.ok(line, `${kind} ${rail}`);
        const segment = segments[SEGMENT_FOR_RAIL[rail]];
        assert.ok(segment, `${kind} ${rail} painted`);
        let compared = 0;
        // Whole bars across the view, the future space included; the pane edges are left out
        // because the painter stops an extended line there.
        for (let bar = VIEW.startIndex + 1; bar < VIEW.startIndex + VIEW.candlesPerView - 1; bar += 1) {
          const painted = paintedPriceAt(segment, xForIndex(bar));
          const alerted = getChartAlertLineValueAtBar(line, series.candles, series.intervalMs, bar);
          const label = `${kind}/${extend ?? 'none'}/${rail} on bar ${bar}`;
          if (painted === undefined) {
            assert.equal(alerted, undefined, `${label}: not painted, so no alert price`);
            continue;
          }
          assert.ok(alerted !== undefined, `${label}: painted at ${painted}, alert has none`);
          assert.ok(Math.abs(alerted - painted) < 1e-6, `${label}: alert ${alerted}, painted ${painted}`);
          compared += 1;
        }
        assert.ok(compared > 10, `${kind} ${rail} compared ${compared} bars`);
      }
    }
  });
}

test('a sloped line counts bars, not clock time: a weekend moves it one bar, not three days', () => {
  const { candles, intervalMs } = SERIES['1d'];
  // Friday and the Monday after are neighbouring bars.
  const friday = candles.findIndex((bar) => new Date(bar.time).getUTCDay() === 5);
  const line: ChartAlertLine = {
    points: [
      { time: candles[friday - 1]!.time, price: 100 },
      { time: candles[friday]!.time, price: 101 },
    ],
    extendStart: false,
    extendEnd: true,
  };
  assert.equal(getChartAlertLineValueAtBar(line, candles, intervalMs, friday + 1), 102);
});

test('a line has no price outside its extent or when it is vertical', () => {
  const { candles, intervalMs } = SERIES['1d'];
  const at = (bar: number) => candles[bar]!.time;
  const segment: ChartAlertLine = {
    points: [{ time: at(10), price: 1 }, { time: at(20), price: 2 }],
    extendStart: false,
    extendEnd: false,
  };
  assert.equal(getChartAlertLineValueAtBar(segment, candles, intervalMs, 9), undefined);
  assert.equal(getChartAlertLineValueAtBar(segment, candles, intervalMs, 15), 1.5);
  assert.equal(getChartAlertLineValueAtBar(segment, candles, intervalMs, 21), undefined);
  const ray: ChartAlertLine = { points: [{ time: at(10), price: 5 }], extendStart: false, extendEnd: true };
  assert.equal(getChartAlertLineValueAtBar(ray, candles, intervalMs, 9), undefined);
  assert.equal(getChartAlertLineValueAtBar(ray, candles, intervalMs, 299), 5);
  const vertical: ChartAlertLine = {
    points: [{ time: at(10), price: 1 }, { time: at(10), price: 2 }],
    extendStart: true,
    extendEnd: true,
  };
  assert.equal(getChartAlertLineValueAtBar(vertical, candles, intervalMs, 10), undefined);
  assert.equal(getChartAlertLineValueAtBar(segment, [], intervalMs, 15), undefined);
  assert.equal(getDrawingAlertLineRails('vertical-line').length, 0);
  assert.equal(getDrawingAlertLineRails('rectangle').length, 0);
});

const lineAlert = (comparator: unknown): ChartAlert =>
  ({
    version: CHART_ALERT_STORAGE_VERSION,
    id: 'alert:line',
    symbol: 'STOCK:AAPL',
    exchange: 'NASDAQ',
    interval: '1d',
    currency: 'USD',
    conditions: [
      {
        kind: 'comparison',
        source: { id: 'price.close', label: 'Price', kind: 'price' },
        operator: 'crossing',
        comparator,
      },
    ],
    trigger: 'every-time',
    expiration: 'open-ended',
    expiresAt: null,
    schedule: { kind: 'always' },
    notifications: {
      browser: false,
      inApp: true,
      sound: { enabled: false, cadence: 'once' },
      webhookUrl: null,
      email: false,
      alternativeEmail: false,
    },
    name: 'AAPL',
    message: '',
    paused: false,
    createdAt: 1,
    updatedAt: 1,
    triggerCount: 0,
  }) as unknown as ChartAlert;

const roundTrip = (alert: ChartAlert) =>
  parseChartAlertsStorage(
    serializeChartAlertsStorage({ version: CHART_ALERT_STORAGE_VERSION, alerts: [alert], logs: [] }),
  )?.alerts[0] ?? null;

const LINE_COMPARATOR = {
  kind: 'drawing',
  drawingId: 'trend-line-1765000000000-abc123',
  rail: 'base',
  label: 'Trend Line',
  line: { points: [{ time: 1, price: 10 }, { time: 2, price: 11 }], extendStart: false, extendEnd: true },
};

test('a line comparator is stored, read back, evaluated and summarised', () => {
  const alert = roundTrip(lineAlert(LINE_COMPARATOR));
  assert.ok(alert);
  assert.deepEqual(alert.conditions[0], lineAlert(LINE_COMPARATOR).conditions[0]);
  assert.equal(formatChartAlertConditions(alert.conditions), 'Price Crossing Trend Line');

  const key = getChartAlertLineValueKey(LINE_COMPARATOR.drawingId, 'base');
  assert.equal(key, 'drawing:trend-line-1765000000000-abc123:base');
  const crossed = evaluateChartAlert(alert, {
    previous: { 'price.close': 99, [key]: 100 },
    current: { 'price.close': 102, [key]: 101 },
  });
  assert.equal(crossed.matches, true);
  const noLine = evaluateChartAlert(alert, {
    previous: { 'price.close': 99 },
    current: { 'price.close': 102 },
  });
  assert.equal(noLine.matches, false, 'where the line has no price, nothing crosses it');
});

test('a malformed line comparator is rejected', () => {
  const bad = [
    { ...LINE_COMPARATOR, rail: 'top' },
    { ...LINE_COMPARATOR, drawingId: '../x' },
    { ...LINE_COMPARATOR, extra: true },
    { ...LINE_COMPARATOR, line: { ...LINE_COMPARATOR.line, points: [] } },
    {
      ...LINE_COMPARATOR,
      line: { ...LINE_COMPARATOR.line, points: [...LINE_COMPARATOR.line.points, { time: 3, price: 1 }] },
    },
    { ...LINE_COMPARATOR, line: { ...LINE_COMPARATOR.line, points: [{ time: 1, price: Number.NaN }] } },
    { ...LINE_COMPARATOR, line: { ...LINE_COMPARATOR.line, extendEnd: 'yes' } },
    { ...LINE_COMPARATOR, line: { ...LINE_COMPARATOR.line, color: 'red' } },
  ];
  for (const comparator of bad) assert.equal(roundTrip(lineAlert(comparator)), null, JSON.stringify(comparator));
});

test('the dialog names each line: numbered per kind, channel lines led by their place', () => {
  const series = SERIES['1d'];
  const at = (kind: DrawingToolId, createdAt: number, anchors: Array<{ bar: number; price: number }>) => ({
    ...drawing(kind, anchors, series),
    id: `${kind}-${createdAt}`,
    createdAt,
  });
  const options = getDrawingAlertLineOptions(
    [
      at('trend-line', 2, [{ bar: 150, price: 110 }, { bar: 230, price: 150 }]),
      at('trend-line', 1, [{ bar: 150, price: 100 }, { bar: 230, price: 120 }]),
      at('parallel-channel', 3, [{ bar: 140, price: 100 }, { bar: 240, price: 160 }, { bar: 190, price: 110 }]),
      at('rectangle', 4, [{ bar: 140, price: 100 }, { bar: 240, price: 160 }]),
      { ...at('horizontal-line', 5, [{ bar: 140, price: 100 }]), indicatorId: 'rsi-1' } as ChartDrawing,
    ],
    series.candles,
    series.intervalMs,
    (kind) => ({ 'trend-line': 'Trendline', 'parallel-channel': 'Parallel channel' })[kind as string] ?? kind,
  );
  assert.deepEqual(
    options.map(({ key, label }) => [key, label]),
    [
      ['drawing:trend-line-1:base', 'Trendline'],
      ['drawing:trend-line-2:base', 'Trendline 2'],
      // The third point sits below the base line, so the base is the upper line.
      ['drawing:parallel-channel-3:base', 'Upper · Parallel channel'],
      ['drawing:parallel-channel-3:offset', 'Lower · Parallel channel'],
      ['drawing:parallel-channel-3:middle', 'Middle · Parallel channel'],
    ],
  );
  assert.equal(options[1]!.comparator.label, 'Trendline 2');
});

test('a moved line is re-read into the alert; an unchanged one leaves it alone', () => {
  const series = SERIES['1d'];
  const before = drawing('trend-line', [{ bar: 150, price: 110 }, { bar: 230, price: 150 }], series);
  const [option] = getDrawingAlertLineOptions([before], series.candles, series.intervalMs, () => 'Trendline');
  const conditions = lineAlert(option!.comparator).conditions;
  assert.equal(refreshAlertLines(conditions, before, series.candles, series.intervalMs), null);

  const moved = drawing('trend-line', [{ bar: 160, price: 115 }, { bar: 230, price: 150 }], series);
  const refreshed = refreshAlertLines(conditions, moved, series.candles, series.intervalMs);
  assert.ok(refreshed);
  const [condition] = refreshed;
  assert.ok(condition?.kind === 'comparison' && condition.comparator.kind === 'drawing');
  assert.equal(condition.comparator.line.points[0].price, 115);
  assert.equal(condition.comparator.label, 'Trendline', 'the name the alert was saved with stays');
  assert.equal(getAlertLineComparators(refreshed).length, 1);
  assert.equal(
    refreshAlertLines(conditions, { ...moved, id: 'another' } as ChartDrawing, series.candles, series.intervalMs),
    null,
  );
});

test('an alert is on a price line that shows on its symbol, not on any that has got the same id', () => {
  const line = (symbol: string, more: Partial<ChartDrawing> = {}) =>
    ({ id: LINE_COMPARATOR.drawingId, symbol, syncGlobally: false, ...more }) as ChartDrawing;
  const alert = lineAlert(LINE_COMPARATOR);
  const [own, unscoped, onEverySymbol] = [
    line(alert.symbol),
    line(''),
    line('ETHUSDT', { syncGlobally: true }),
  ];
  for (const drawing of [own, unscoped, onEverySymbol]) {
    assert.deepEqual(getAlertDrawings(alert, [drawing!]), [drawing]);
  }
  const others = [
    line('ETHUSDT'),
    line(alert.symbol, { id: 'another' }),
    // On an indicator pane, where a line has no price.
    line(alert.symbol, { indicatorId: 'rsi' }),
    line('ETHUSDT', { indicatorId: 'rsi', indicatorScope: 'account:layout', syncGlobally: true }),
  ];
  assert.deepEqual(getAlertDrawings(alert, others), []);
});

test('the chart evaluates a line alert at the newest bar and the one before', () => {
  const { candles, intervalMs } = SERIES['1d'];
  const alert = lineAlert({
    ...LINE_COMPARATOR,
    line: {
      points: [
        { time: candles[290]!.time, price: 100 },
        { time: candles[298]!.time, price: 108 },
      ],
      extendStart: false,
      extendEnd: true,
    },
  });
  const resolved = resolveChartAlertRuntimeSnapshot(alert, {
    symbol: 'STOCK:AAPL',
    interval: '1d',
    current: { 'price.close': 120 },
    previous: { 'price.close': 119 },
    bars: candles,
    intervalMs,
  });
  const key = getChartAlertLineValueKey(LINE_COMPARATOR.drawingId, 'base');
  assert.equal(resolved?.current[key], 109);
  assert.equal(resolved?.previous[key], 108);
  const withoutBars = resolveChartAlertRuntimeSnapshot(alert, {
    symbol: 'STOCK:AAPL',
    interval: '1d',
    current: { 'price.close': 120 },
    previous: { 'price.close': 119 },
  });
  assert.equal(withoutBars?.current[key], undefined);
});

test('a channel offers its midline only while it is drawn', () => {
  const series = SERIES['1d'];
  const channel = drawing(
    'parallel-channel',
    [{ bar: 140, price: 100 }, { bar: 240, price: 160 }, { bar: 190, price: 110 }],
    series,
  );
  const rails = (showMidline: boolean) =>
    getDrawingAlertLineOptions([{ ...channel, showMidline }], series.candles, series.intervalMs, () => 'Parallel channel').map(
      (option) => option.comparator.rail,
    );
  assert.deepEqual(rails(true), ['base', 'offset', 'middle']);
  assert.deepEqual(rails(false), ['base', 'offset']);
});

test('a channel line keeps its width point, and a malformed one is rejected', () => {
  const shifted = {
    ...LINE_COMPARATOR,
    rail: 'offset',
    line: { ...LINE_COMPARATOR.line, shift: { time: 1, price: 5, fraction: 1 } },
  };
  assert.deepEqual(roundTrip(lineAlert(shifted))?.conditions[0], lineAlert(shifted).conditions[0]);
  const bad = [
    { ...shifted, line: { ...shifted.line, shift: { time: 1, price: 5, fraction: 0.3 } } },
    { ...shifted, line: { ...shifted.line, shift: { time: 1, price: 5, fraction: 1, extra: 1 } } },
    { ...shifted, line: { ...shifted.line, shift: { time: 1, price: Number.NaN, fraction: 1 } } },
    // A shift moves a line through two points, never a flat one.
    { ...shifted, line: { points: [{ time: 1, price: 10 }], extendStart: true, extendEnd: true, shift: { time: 1, price: 5, fraction: 1 } } },
  ];
  for (const comparator of bad) assert.equal(roundTrip(lineAlert(comparator)), null, JSON.stringify(comparator));
});
