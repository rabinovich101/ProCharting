import assert from 'node:assert/strict';
import test from 'node:test';

import {
  drawIndicatorFills,
  drawIndicatorMarkers,
  drawIndicatorSeriesLine,
} from '../features/chart/lib/painters/indicators.ts';
import { computeIndicatorSeries, getIndicatorDefinition } from '../lib/indicators.ts';
import { priceToChartY, priceToScaleValue } from '../features/chart/lib/price-scale.ts';
import {
  INDICATOR_LINE_STYLES,
  normalizeIndicatorLineStyle,
  type IndicatorLineSeries,
} from '../../../packages/scanner-core/src/indicators.ts';

type Point = [number, number];
type PaintedPath = {
  points: Point[];
  color: string;
  alpha: number;
  width: number;
  dash: number[];
  closed: boolean;
};

const createCanvasRecorder = () => {
  let points: Point[] = [];
  let closed = false;
  let dash: number[] = [];
  const strokes: PaintedPath[] = [];
  const fills: PaintedPath[] = [];
  const rectangles: number[][] = [];
  const arcs: number[][] = [];
  const state: Array<{
    alpha: number;
    dash: number[];
    width: number;
    fill: string;
    stroke: string;
  }> = [];
  const recorder = {
    strokeStyle: '#000',
    fillStyle: '#000',
    lineWidth: 1,
    lineJoin: 'miter',
    globalAlpha: 1,
    beginPath() {
      points = [];
      closed = false;
    },
    moveTo(x: number, y: number) {
      points.push([x, y]);
    },
    lineTo(x: number, y: number) {
      points.push([x, y]);
    },
    closePath() {
      closed = true;
    },
    setLineDash(value: number[]) {
      dash = [...value];
    },
    stroke() {
      strokes.push({
        points: [...points],
        color: this.strokeStyle,
        alpha: this.globalAlpha,
        width: this.lineWidth,
        dash: [...dash],
        closed,
      });
    },
    fill() {
      fills.push({
        points: [...points],
        color: this.fillStyle,
        alpha: this.globalAlpha,
        width: this.lineWidth,
        dash: [...dash],
        closed,
      });
    },
    fillRect(...rectangle: number[]) {
      rectangles.push(rectangle);
    },
    arc(...arc: number[]) {
      arcs.push(arc);
    },
    save() {
      state.push({
        alpha: this.globalAlpha,
        dash: [...dash],
        width: this.lineWidth,
        fill: this.fillStyle,
        stroke: this.strokeStyle,
      });
    },
    restore() {
      const previous = state.pop();
      assert.ok(previous);
      this.globalAlpha = previous.alpha;
      this.lineWidth = previous.width;
      this.fillStyle = previous.fill;
      this.strokeStyle = previous.stroke;
      dash = previous.dash;
    },
  };
  return {
    recorder,
    context: recorder as unknown as CanvasRenderingContext2D,
    strokes,
    fills,
    rectangles,
    arcs,
  };
};

const paint = (overrides: Partial<IndicatorLineSeries>, endIndex = 4) => {
  const canvas = createCanvasRecorder();
  drawIndicatorSeriesLine(
    canvas.context,
    { label: 'Support Daily', color: '#4caf50', values: [10, 20, null, 30, 40], ...overrides },
    0,
    endIndex,
    (index) => index * 10,
    (value) => 100 - value,
    2,
  );
  return canvas;
};

test('persisted plot styles accept every supported option and safely default malformed values', () => {
  for (const style of INDICATOR_LINE_STYLES) {
    assert.equal(normalizeIndicatorLineStyle(style), style);
  }
  for (const value of [
    undefined,
    null,
    '',
    'LINE',
    'unsupported',
    1,
    true,
    {},
    ['area'],
    Symbol('line'),
  ]) {
    assert.equal(normalizeIndicatorLineStyle(value), 'line');
  }
});

test('line and step styles retain their existing gap and connection behavior', () => {
  assert.deepEqual(
    paint({ style: 'line' }).strokes.map((path) => path.points),
    [
      [
        [0, 90],
        [10, 80],
      ],
      [
        [30, 70],
        [40, 60],
      ],
    ],
  );
  assert.deepEqual(paint({ style: 'line', connectNulls: true }).strokes[0]?.points, [
    [0, 90],
    [10, 80],
    [30, 70],
    [40, 60],
  ]);
  assert.deepEqual(paint({ style: 'step', values: [10, 20] }, 1).strokes[0]?.points, [
    [0, 90],
    [10, 90],
    [10, 80],
  ]);
});

test('explicit line and step breaks override connectNulls and never bridge missing candles', () => {
  for (const style of ['line-breaks', 'step-breaks'] as const) {
    const { strokes } = paint({ style, connectNulls: true });
    assert.equal(strokes.length, 2);
    assert.deepEqual(strokes[0]?.points.at(-1), [10, 80]);
    assert.deepEqual(strokes[1]?.points[0], [30, 70]);
    if (style === 'step-breaks') assert.deepEqual(strokes[0]?.points[1], [10, 90]);
  }
});

test('step line with diamonds draws staircase segments and a closed diamond at each finite value', () => {
  const { strokes, fills } = paint(
    { style: 'step-diamonds', values: [10, null, 20], connectNulls: true },
    2,
  );
  assert.deepEqual(strokes[0]?.points, [
    [0, 90],
    [20, 90],
    [20, 80],
  ]);
  assert.equal(fills.length, 2);
  assert.ok(fills.every((path) => path.closed));
  assert.deepEqual(fills[0]?.points, [
    [0, 87],
    [3, 90],
    [0, 93],
    [-3, 90],
  ]);
  assert.deepEqual(fills[1]?.points, [
    [20, 77],
    [23, 80],
    [20, 83],
    [17, 80],
  ]);
});

test('histogram uses thin bars and columns use candle spacing, both extending to zero', () => {
  const histogram = paint({ style: 'histogram', values: [10, -5, null], lineWidth: 2 }, 2);
  const columns = paint({ style: 'columns', values: [10, -5, null], lineWidth: 2 }, 2);
  assert.deepEqual(histogram.rectangles, [
    [-1, 90, 2, 10],
    [9, 100, 2, 5],
  ]);
  assert.deepEqual(columns.rectangles, [
    [-3.5, 90, 7, 10],
    [6.5, 100, 7, 5],
  ]);
  assert.equal(histogram.strokes.length, 0);
  assert.equal(columns.strokes.length, 0);
});

test('area fills use a translucent zero baseline, while area breaks split both fill and stroke', () => {
  const area = paint({ style: 'area' });
  assert.equal(area.fills.length, 1);
  assert.deepEqual(area.fills[0]?.points, [
    [0, 100],
    [0, 90],
    [10, 80],
    [30, 70],
    [40, 60],
    [40, 100],
  ]);
  assert.equal(area.fills[0]?.alpha, 0.18);
  assert.equal(area.fills[0]?.closed, true);
  assert.equal(area.strokes[0]?.alpha, 1);
  assert.equal(area.recorder.globalAlpha, 1);
  const broken = paint({ style: 'area-breaks', connectNulls: true });
  assert.equal(broken.fills.length, 2);
  assert.equal(broken.strokes.length, 2);
  assert.deepEqual(broken.fills[0]?.points.at(-1), [10, 100]);
  assert.deepEqual(broken.fills[1]?.points[0], [30, 100]);
});

test('circles and cross modes draw individual marks without connecting strokes', () => {
  const circles = paint({ style: 'dots', values: [10, null, 20] }, 2);
  assert.equal(circles.arcs.length, 2);
  assert.equal(circles.fills.length, 2);
  assert.equal(circles.strokes.length, 0);
  const crosses = paint({ style: 'cross', values: [10, null, 20] }, 2);
  assert.equal(crosses.strokes.length, 2);
  assert.deepEqual(crosses.strokes[0]?.points, [
    [-3, 90],
    [3, 90],
    [0, 87],
    [0, 93],
  ]);
});

test('zero-baseline plots stay finite and visible on normal and inverted logarithmic scales', () => {
  for (const inverted of [false, true]) {
    const valueToY = (value: number) =>
      priceToChartY(
        priceToScaleValue(value, 'logarithmic', 1),
        { minPrice: 0, maxPrice: 2 },
        { left: 0, top: 0, width: 100, height: 100 },
        inverted,
      );
    for (const style of ['histogram', 'columns', 'area', 'area-breaks'] as const) {
      const canvas = createCanvasRecorder();
      drawIndicatorSeriesLine(
        canvas.context,
        { style, color: '#4caf50', label: 'Support Daily', values: [10, 20] },
        0,
        1,
        (index) => index * 10,
        valueToY,
        2,
      );
      const baseline = valueToY(Number.MIN_VALUE);
      assert.ok(inverted ? baseline < valueToY(10) : baseline > valueToY(10));
      if (style === 'area' || style === 'area-breaks') {
        assert.equal(canvas.fills.length, 1, style);
        assert.deepEqual(canvas.fills[0]?.points[0], [0, baseline], style);
        assert.ok(
          canvas.fills.every((path) => path.points.flat().every(Number.isFinite)),
          style,
        );
      } else {
        assert.equal(canvas.rectangles.length, 2, style);
        assert.ok(
          canvas.rectangles.every((rectangle) => rectangle.every(Number.isFinite)),
          style,
        );
        const firstBar = canvas.rectangles[0];
        assert.ok(firstBar);
        assert.equal(firstBar[1], Math.min(baseline, valueToY(10)), style);
        assert.equal(firstBar[3], Math.abs(baseline - valueToY(10)), style);
      }
    }
  }
});

test('price line uses the latest valid value even off viewport, for every plot mode', () => {
  for (const style of [
    'line',
    'line-breaks',
    'step',
    'step-breaks',
    'step-diamonds',
    'histogram',
    'columns',
    'area',
    'area-breaks',
    'dots',
    'cross',
  ] as const) {
    const canvas = paint(
      {
        style,
        values: [10, 20, 30, null, Number.NaN],
        colors: [null, null, '#ff5252'],
        priceLine: true,
      },
      1,
    );
    const priceLine = canvas.strokes.at(-1);
    assert.deepEqual(
      priceLine?.points,
      [
        [0, 70],
        [10, 70],
      ],
      style,
    );
    assert.deepEqual(priceLine?.dash, [4, 4], style);
    assert.equal(priceLine?.color, '#ff5252', style);
    assert.equal(canvas.recorder.globalAlpha, 1, style);
    assert.equal(
      paint({ style }).strokes.some((path) => path.dash.length > 0),
      false,
      style,
    );
  }
});

test('hidden and unavailable plots do not produce price lines or canvas artifacts', () => {
  for (const overrides of [
    { hidden: true },
    { values: [null, Number.NaN, Number.POSITIVE_INFINITY] },
  ]) {
    const canvas = paint({ ...overrides, priceLine: true });
    assert.equal(canvas.strokes.length, 0);
    assert.equal(canvas.fills.length, 0);
    assert.equal(canvas.rectangles.length, 0);
    assert.equal(canvas.arcs.length, 0);
  }
});

test('color changes and explicit breakBefore markers remain separate paths', () => {
  const canvas = paint(
    {
      style: 'line',
      values: [10, 20, 30, 40, 50, 60],
      colors: ['#4caf50', '#4caf50', '#ff5252', '#ff5252', '#ff5252', '#ff5252'],
      breakBefore: [false, false, false, false, true, false],
    },
    5,
  );
  assert.equal(canvas.strokes.length, 3);
  assert.deepEqual(
    canvas.strokes.map((path) => path.color),
    ['#4caf50', '#ff5252', '#ff5252'],
  );
  assert.deepEqual(
    canvas.strokes.map((path) => [path.points[0], path.points.at(-1)]),
    [
      [
        [0, 90],
        [10, 80],
      ],
      [
        [20, 70],
        [30, 60],
      ],
      [
        [40, 50],
        [50, 40],
      ],
    ],
  );
});

// plotshape: the chain from the script's condition to the triangle on the canvas.
const shapeStudySource = `indicator "Signal markers"
overlay = true
average = sma(close, 3)
above = close > average
below = close < average
plot average
plotshape above triangle_up
plotshape below triangle_down`;

const shapeStudyCandles = [12, 10, 14, 9, 15, 8].map((close, index) => ({
  time: 1_700_000_000 + index * 86_400,
  open: close,
  high: close + 1,
  low: close - 1,
  close,
  volume: 100,
}));

const computeShapeStudy = () =>
  computeIndicatorSeries(
    {
      id: 'shape-study',
      definitionId: 'proscript',
      visible: true,
      settings: {},
      proScript: {
        scriptId: 'shape-study',
        title: 'Signal markers',
        source: shapeStudySource,
        pane: 'price',
      },
    } as never,
    shapeStudyCandles as never,
  );

test('a plotshape study marks only the bars its condition matched', () => {
  const computed = computeShapeStudy();
  const markers = computed.markers ?? [];

  assert.ok(markers.length > 0, 'the study should produce markers');
  // Every marker sits on a bar, and no bar carries both directions at once.
  const upIndexes = markers.filter((m) => m.shape === 'triangleUp').map((m) => m.index);
  const downIndexes = markers.filter((m) => m.shape === 'triangleDown').map((m) => m.index);
  assert.deepEqual(
    upIndexes.filter((index) => downIndexes.includes(index)),
    [],
  );

  // The shape picks the colour and the side, so a buy and a sell read correctly
  // with no configuration: up is green under the bar, down is red over it.
  for (const marker of markers) {
    const candle = shapeStudyCandles[marker.index];
    if (marker.shape === 'triangleUp') {
      assert.equal(marker.position, 'below');
      assert.equal(marker.price, candle.low);
      assert.equal(marker.color, '#43a047');
    } else {
      assert.equal(marker.position, 'above');
      assert.equal(marker.price, candle.high);
      assert.equal(marker.color, '#f23645');
    }
  }
});

test('a study that plots nothing still draws its markers', () => {
  const computed = computeIndicatorSeries(
    {
      id: 'marks-only',
      definitionId: 'proscript',
      visible: true,
      settings: {},
      proScript: {
        scriptId: 'marks-only',
        title: 'Marks only',
        source: 'indicator "Marks only"\nup = high > low\nplotshape up cross',
        pane: 'price',
      },
    } as never,
    shapeStudyCandles as never,
  );
  assert.equal(computed.lines.length, 0);
  // The condition holds on every bar, so the study is markers and nothing else.
  assert.equal(computed.markers?.length, shapeStudyCandles.length);
  assert.ok(computed.markers?.every((marker) => marker.shape === 'cross'));
});

test('a joined line draws every segment, in the colour of the point it leads into', () => {
  const canvas = paint(
    {
      style: 'line',
      values: [10, 20, 15, 25, 30],
      colors: ['#0000ff', '#ffff00', '#0000ff', '#ffff00', '#ffff00'],
      joinColorChanges: true,
    },
    4,
  );
  // A one-point run (bar 2) still draws its incoming segment.
  assert.deepEqual(
    canvas.strokes.map((path) => [path.color, path.points]),
    [
      ['#ffff00', [[0, 90], [10, 80]]],
      ['#0000ff', [[10, 80], [20, 85]]],
      ['#ffff00', [[20, 85], [30, 75], [40, 70]]],
    ],
  );

  const broken = paint(
    {
      style: 'line',
      values: [10, 20, 30, 40],
      colors: ['#0000ff', '#0000ff', '#ffff00', '#ffff00'],
      joinColorChanges: true,
      breakBefore: [false, false, true, false],
    },
    3,
  );
  // breakBefore still wins: no segment joins bar 1 to bar 2.
  assert.deepEqual(
    broken.strokes.map((path) => path.points),
    [
      [[0, 90], [10, 80]],
      [[20, 70], [30, 60]],
    ],
  );
});

test('signal arrows point at their bar: a buy arrow up from below the low, a sell arrow down from above the high', () => {
  const canvas = createCanvasRecorder();
  drawIndicatorMarkers(
    canvas.context,
    {
      lines: [],
      markers: [
        { index: 1, price: 50, shape: 'arrowUp', color: '#55ffff', position: 'below' },
        { index: 2, price: 60, shape: 'arrowDown', color: '#e7c600', position: 'above' },
      ],
    },
    0,
    3,
    (index) => index * 10,
    (price) => 100 - price,
    12,
  );

  const [buy, sell] = canvas.fills;
  assert.equal(buy?.color, '#55ffff');
  assert.equal(sell?.color, '#e7c600');
  // The tip is the first point, 2px clear of the price; the tail runs 13px away from the bar.
  assert.deepEqual(buy?.points[0], [10, 52]);
  assert.equal(Math.max(...buy!.points.map(([, y]) => y)), 65);
  assert.deepEqual(sell?.points[0], [20, 38]);
  assert.equal(Math.min(...sell!.points.map(([, y]) => y)), 25);
});

test('plotshape markers reach the canvas as filled triangles that point the right way', () => {
  const computed = computeShapeStudy();
  const canvas = createCanvasRecorder();

  drawIndicatorMarkers(
    canvas.context,
    computed as never,
    0,
    shapeStudyCandles.length - 1,
    (index) => index * 10,
    (price) => 100 - price,
    12,
  );

  const triangles = canvas.fills.filter((fill) => fill.points.length === 3 && fill.closed);
  assert.equal(triangles.length, (computed.markers ?? []).length);

  for (const [position, triangle] of triangles.entries()) {
    const marker = (computed.markers ?? [])[position];
    const [apex, left, right] = triangle.points;
    // Canvas y grows downward, so an up triangle's apex is the smallest y.
    if (marker.shape === 'triangleUp') {
      assert.ok(apex[1] < left[1] && apex[1] < right[1], 'triangleUp should point up');
    } else {
      assert.ok(apex[1] > left[1] && apex[1] > right[1], 'triangleDown should point down');
    }
    assert.equal(triangle.color, marker.color);
  }
});

// VWAP: the chain from the settings to band strokes and fills on the canvas.
const vwapCandles = Array.from({ length: 48 }, (_, index) => {
  const close = 100 + Math.sin(index / 3) * 4 + index / 10;
  return {
    time: Date.UTC(2026, 8, 21) + index * 3_600_000,
    open: close - 0.4,
    high: close + 1.2,
    low: close - 1.1,
    close,
    volume: 1_000 + ((index * 37) % 101),
  };
});

const paintVwap = (settings: Record<string, unknown>) => {
  const computed = computeIndicatorSeries(
    {
      id: 'vwap-canvas',
      definitionId: 'vwap',
      visible: true,
      settings: { ...getIndicatorDefinition('vwap').defaults, ...settings },
    } as never,
    vwapCandles as never,
    { timeframe: '1h' },
  );
  const canvas = createCanvasRecorder();
  const xForIndex = (index: number) => index * 10;
  const valueToY = (value: number) => 400 - value * 3;
  const endIndex = computed.lines[0].values.length - 1;
  // The price pane's order: fills first, then every line.
  drawIndicatorFills(canvas.context, computed, 0, endIndex, xForIndex, valueToY);
  for (const line of computed.lines) {
    drawIndicatorSeriesLine(canvas.context, line, 0, endIndex, xForIndex, valueToY, 1.25);
  }
  return { computed, canvas };
};

const strokeColors = (strokes: PaintedPath[]) => strokes.map((stroke) => stroke.color);

test('VWAP paints the line, each enabled band pair and its 5% fill', () => {
  const { canvas } = paintVwap({ isVwapBand2Enabled: true });
  assert.deepEqual(strokeColors(canvas.strokes), [
    '#2962FF',
    '#4CAF50',
    '#4CAF50',
    '#808000',
    '#808000',
  ]);
  assert.deepEqual(
    canvas.fills.map((fill) => fill.color),
    ['rgba(76, 175, 80, 0.05)', 'rgba(128, 128, 0, 0.05)'],
  );
  for (const fill of canvas.fills) {
    assert.ok(fill.closed, 'a fill is a closed polygon');
    // Upper edge along every bar, then the lower edge back.
    assert.equal(fill.points.length, vwapCandles.length * 2);
  }
  assert.ok(canvas.strokes.every((stroke) => stroke.width === 1));
});

test('VWAP band strokes and fills disappear with the band, and with an unchecked Style row', () => {
  const bandOff = paintVwap({ isVwapBand1Enabled: false }).canvas;
  assert.deepEqual(strokeColors(bandOff.strokes), ['#2962FF']);
  assert.equal(bandOff.fills.length, 0);
  const rowOff = paintVwap({ lineVisibility: { upperBand1: false, bandsFill1: false } }).canvas;
  assert.deepEqual(strokeColors(rowOff.strokes), ['#2962FF', '#4CAF50']);
  assert.equal(rowOff.fills.length, 0);
});

test('VWAP Offset moves every stroke and fill point by whole bars', () => {
  const base = paintVwap({}).canvas;
  const shifted = paintVwap({ plotOffset: 3 }).canvas;
  const shiftedLeft = paintVwap({ plotOffset: -3 }).canvas;
  base.strokes.forEach((stroke, strokeIndex) => {
    const right = shifted.strokes[strokeIndex];
    assert.equal(right.points.length, stroke.points.length);
    right.points.forEach(([x, y], pointIndex) => {
      assert.equal(x, stroke.points[pointIndex][0] + 30);
      assert.equal(y, stroke.points[pointIndex][1]);
    });
    const left = shiftedLeft.strokes[strokeIndex];
    assert.equal(left.points.length, stroke.points.length - 3);
    left.points.forEach(([x, y], pointIndex) => {
      assert.equal(x, stroke.points[pointIndex + 3][0] - 30);
      assert.equal(y, stroke.points[pointIndex + 3][1]);
    });
  });
  assert.equal(shifted.fills[0].points[0][0], base.fills[0].points[0][0] + 30);
});

test('VWAP on a Timeframe waiting for closes joins its lines across the gaps but leaves them unfilled', () => {
  const { computed, canvas } = paintVwap({ calculationTimeframe: '4h' });
  const values = computed.lines[0].values;
  const closes = values.filter((value) => value !== null).length;
  assert.ok(
    values.some((value) => value === null),
    'bars inside a 4h bucket are empty',
  );
  // The line and each band join across the empty bars, as Pine's plot.style_line does.
  assert.equal(canvas.strokes.length, 3);
  assert.equal(canvas.strokes[0].points.length, closes);
  // Pine's fill() defaults to fillgaps = false: no two bucket closes are adjacent, so no bar pair
  // is filled.
  assert.equal(canvas.fills.length, 0);
  // Without waiting, every bar holds the last closed bucket's value and the band fills throughout.
  const stepped = paintVwap({
    calculationTimeframe: '4h',
    shouldWaitForTimeframeCloses: false,
  });
  const firstValueIndex = stepped.computed.lines[1].values.findIndex((value) => value !== null);
  assert.equal(stepped.canvas.fills.length, 1);
  assert.equal(stepped.canvas.fills[0].points.length, (vwapCandles.length - firstValueIndex) * 2);
  const broken = paintVwap({
    calculationTimeframe: '4h',
    lineStyles: { vwap: 'line-breaks' },
  }).canvas;
  assert.equal(strokeColors(broken.strokes).filter((color) => color === '#2962FF').length, 0);
});
