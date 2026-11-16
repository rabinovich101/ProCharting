import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  SCANNER_ALGO_VERSION,
  SCANNER_CANDLESTICK_PATTERNS,
  isScannerCandlestickPattern,
  scannerCandlestickPatternColumn,
  scannerCandlestickPatternValues,
  scannerCandlestickReadyColumn,
  scannerCompatibleAlgoVersions,
  type Candle,
  type ScannerCandlestickPattern,
} from '../../../packages/scanner-core/src/index.ts';
import {
  isPineAtLeast,
  isPineAtMost,
  isPineEqual,
  isPineGreater,
  isPineLess,
} from '../../../packages/scanner-core/src/pine-float-comparison.ts';
import { computeSeriesMetrics } from '../src/metrics.ts';

type Ohlc = readonly [open: number, high: number, low: number, close: number];

const boundaryReference: {
  rows: { symbol: string; ohlc: Ohlc; expected: Record<string, number> }[];
} = JSON.parse(
  readFileSync(
    new URL('./fixtures/candlestick-tradingview-boundaries.json', import.meta.url),
    'utf8',
  ),
);

const series = (bars: readonly Ohlc[], baseline = 120): Candle[] =>
  [
    ...Array.from({ length: 60 }, (): Ohlc => [baseline, baseline + 3, baseline - 1, baseline + 2]),
    ...bars,
  ].map(([open, high, low, close], index) => ({
    time: Date.UTC(2026, 0, index + 1),
    open,
    high,
    low,
    close,
    volume: 10_000,
  }));

/** Reflecting prices exchanges up/down trends and white/black bodies without changing geometry. */
const reflected = (candles: readonly Candle[]): Candle[] =>
  candles.map((candle) => ({
    ...candle,
    open: 200 - candle.open,
    high: 200 - candle.low,
    low: 200 - candle.high,
    close: 200 - candle.close,
  }));

const abandonedBaby = series([
  [104, 105, 99, 100],
  [97, 98, 96, 97],
  [100, 104, 99, 103],
]);
const dojiStar = series([
  [104, 105, 99, 100],
  [98, 99, 97, 98],
]);
const tasukiGap = series([
  [104, 105, 99, 100],
  [98, 98.5, 97, 97.5],
  [97.7, 99.5, 97.3, 99],
]);
const engulfing = series([
  [100, 101, 98.5, 99.5],
  [99, 105, 98, 104],
]);
const morningDojiStar = series([
  [104, 105, 99, 100],
  [98, 99, 97, 98],
  [99, 104, 98.5, 103],
]);
const morningStar = series([
  [104, 105, 99, 100],
  [98, 99, 97, 98.5],
  [99, 104, 98.5, 103],
]);
const threeMethods = series([
  [104, 105, 98, 99],
  [100, 101, 99.5, 100.5],
  [101, 102, 100.5, 101.5],
  [102, 103, 101.5, 102.5],
  [103, 104, 96, 97],
]);
const window = series([
  [103, 104, 99, 100],
  [97, 98, 96, 97.5],
]);
const hammer = series([[100, 100.5, 98, 100.5]]);
const harami = series([
  [104, 105, 99, 100],
  [101, 102, 100.5, 101.5],
]);
const haramiCross = series([
  [104, 105, 99, 100],
  [102, 103, 101, 102],
]);
const invertedHammer = series([[100, 103, 100, 100.5]]);
const kicking = series([
  [104, 104, 100, 100],
  [106, 112, 106, 112],
]);
const piercing = series([
  [104, 105, 99, 100],
  [99, 104, 98, 103],
]);
const soldiers = series([
  [100, 104, 99.9, 104],
  [102, 107, 101.9, 107],
  [105, 111, 104.9, 111],
]);
const triStar = series([
  [100, 101, 99, 100],
  [98, 99, 97, 98],
  [100, 101, 99, 100],
]);
const tweezer = series([
  [104, 105, 99, 100],
  [100, 104, 99, 103],
]);

/** Hand-built OHLC examples exercise each catalog member, including its required trend and gaps. */
const positiveExamples: Record<ScannerCandlestickPattern, Candle[]> = {
  abandonedBabyBearish: reflected(abandonedBaby),
  abandonedBabyBullish: abandonedBaby,
  darkCloudCoverBearish: reflected(piercing),
  doji: series([[100, 102, 98, 100]]),
  dojiStarBearish: reflected(dojiStar),
  dojiStarBullish: dojiStar,
  downsideTasukiGapBearish: tasukiGap,
  dragonflyDojiBullish: series([[100, 100, 96, 100]]),
  engulfingBearish: reflected(engulfing),
  engulfingBullish: engulfing,
  eveningDojiStarBearish: reflected(morningDojiStar),
  eveningStarBearish: reflected(morningStar),
  fallingThreeMethodsBearish: threeMethods,
  fallingWindowBearish: window,
  gravestoneDojiBearish: series([[100, 104, 100, 100]]),
  hammerBullish: hammer,
  hangingManBearish: series([[100, 100.5, 98, 100.5]], 80),
  haramiBearish: reflected(harami),
  haramiBullish: harami,
  haramiCrossBearish: reflected(haramiCross),
  haramiCrossBullish: haramiCross,
  invertedHammerBullish: invertedHammer,
  kickingBearish: reflected(kicking),
  kickingBullish: kicking,
  longLowerShadowBullish: series([[100, 101.2, 94, 101]]),
  longUpperShadowBearish: series([[100, 107, 99.8, 101]]),
  marubozuBlackBearish: series([[105, 105, 100, 100]]),
  marubozuWhiteBullish: series([[100, 105, 100, 105]]),
  morningDojiStarBullish: morningDojiStar,
  morningStarBullish: morningStar,
  onNeckBearish: series([
    [104, 105, 99.8, 100],
    [99.3, 100, 99, 99.8],
  ]),
  piercingBullish: piercing,
  risingThreeMethodsBullish: reflected(threeMethods),
  risingWindowBullish: reflected(window),
  shootingStarBearish: series([[100, 103, 100, 100.5]], 80),
  spinningTopBlack: series([[101, 103, 98, 100]]),
  spinningTopWhite: series([[100, 103, 98, 101]]),
  threeBlackCrowsBearish: reflected(soldiers),
  threeWhiteSoldiersBullish: soldiers,
  triStarBearish: reflected(triStar),
  triStarBullish: triStar,
  tweezerBottomBullish: tweezer,
  tweezerTopBearish: reflected(tweezer),
  upsideTasukiGapBullish: reflected(tasukiGap),
};

for (const { id, label } of SCANNER_CANDLESTICK_PATTERNS) {
  test(`${label}: recognizes a complete pattern and rejects a flat final candle`, () => {
    const candles = positiveExamples[id];
    const column = scannerCandlestickPatternColumn(id);
    assert.equal(scannerCandlestickPatternValues(candles)[column], 1);
    const last = candles.at(-1)!;
    const broken = [
      ...candles.slice(0, -1),
      {
        ...last,
        open: last.close,
        high: last.close,
        low: last.close,
      },
    ];
    assert.equal(scannerCandlestickPatternValues(broken)[column], 0);
  });
}

test('catalog contains all 44 distinct names and TradingView columns in recording order', () => {
  assert.equal(SCANNER_CANDLESTICK_PATTERNS.length, 44);
  assert.equal(new Set(SCANNER_CANDLESTICK_PATTERNS.map(({ id }) => id)).size, 44);
  assert.equal(new Set(SCANNER_CANDLESTICK_PATTERNS.map(({ column }) => column)).size, 44);
  assert.equal(SCANNER_CANDLESTICK_PATTERNS[0].label, 'Abandoned Baby - Bearish');
  assert.equal(SCANNER_CANDLESTICK_PATTERNS.at(-1)?.label, 'Upside Tasuki Gap - Bullish');
  assert.equal(scannerCandlestickPatternColumn('hammerBullish'), 'Candle.Hammer');
  assert.equal(scannerCandlestickPatternColumn('dragonflyDojiBullish'), 'Candle.Doji.Dragonfly');
  assert.equal(scannerCandlestickPatternColumn('threeBlackCrowsBearish'), 'Candle.3BlackCrows');
  assert.equal(isScannerCandlestickPattern('doji'), true);
  assert.equal(isScannerCandlestickPattern('Candle.Doji'), false);
  assert.equal(isScannerCandlestickPattern('__proto__'), false);
  assert.equal(isScannerCandlestickPattern(null), false);
});

test('daily keys stay bare and other timeframes cannot overwrite each other', () => {
  const daily = scannerCandlestickPatternValues(hammer, '1D');
  assert.deepEqual(daily, scannerCandlestickPatternValues(hammer));
  for (const timeframe of ['1', '5', '15', '30', '60', '120', '240', '1W', '1M']) {
    const values = scannerCandlestickPatternValues(hammer, timeframe);
    assert.equal(values[`Candle.Hammer|${timeframe}`], 1);
    assert.equal(values.Candle, undefined);
    assert.equal(values['Candle.Hammer'], undefined);
    assert.equal(values[scannerCandlestickReadyColumn(timeframe)], 1);
    assert.equal(Object.keys(values).length, 45);
  }
});

test('SMA trend-dependent patterns remain unknown until every referenced average is available', () => {
  for (const { id, requiredBars } of SCANNER_CANDLESTICK_PATTERNS) {
    if (requiredBars <= 1) continue;
    const candles = positiveExamples[id].slice(-requiredBars + 1);
    const values = scannerCandlestickPatternValues(candles);
    assert.equal(values[scannerCandlestickPatternColumn(id)], undefined, id);
    assert.equal(values[scannerCandlestickReadyColumn()], 1, id);
  }
  const oneDoji = positiveExamples.doji.slice(-1);
  assert.equal(scannerCandlestickPatternValues(oneDoji)['Candle.Doji'], 1);
  assert.equal(scannerCandlestickPatternValues(oneDoji)['Candle.Hammer'], undefined);
});

test('empty and invalid OHLC histories remain unknown rather than falsely absent or ready', () => {
  assert.deepEqual(scannerCandlestickPatternValues([]), {});
  for (const changes of [{ high: Number.NaN }, { close: Infinity }, { high: 0 }, { low: 999 }]) {
    const candles = [...hammer];
    candles[candles.length - 1] = { ...candles.at(-1)!, ...changes };
    assert.deepEqual(scannerCandlestickPatternValues(candles), {});
  }
});

test('opposite trends distinguish hammers, inverted hammers and tweezers', () => {
  assert.equal(scannerCandlestickPatternValues(hammer)['Candle.HangingMan'], 0);
  assert.equal(scannerCandlestickPatternValues(invertedHammer)['Candle.ShootingStar'], 0);
  const bullishShapeUptrend = series(
    tweezer.slice(-2).map(({ open, high, low, close }) => [open, high, low, close]),
    80,
  );
  assert.equal(
    scannerCandlestickPatternValues(bullishShapeUptrend)['Candle.TweezerBottom.Bullish'],
    0,
  );
});

test('five-candle methods need each middle body contained by the first candle range', () => {
  const candles = threeMethods.map((candle) => ({ ...candle }));
  candles[candles.length - 3].high = 106;
  candles[candles.length - 3].close = 105.5;
  assert.equal(scannerCandlestickPatternValues(candles)['Candle.FallingThreeMethods.Bearish'], 0);
});

test('Harami rejects a body-contained candle whose shadow exits the previous body', () => {
  const candles = harami.map((candle) => ({ ...candle }));
  candles.at(-1)!.low = 99.9;
  assert.equal(scannerCandlestickPatternValues(candles)['Candle.Harami.Bullish'], 0);
});

test('window and abandoned-baby gaps exclude touching shadows', () => {
  const touchingWindow = window.map((candle) => ({ ...candle }));
  touchingWindow.at(-1)!.high = touchingWindow.at(-2)!.low;
  assert.equal(scannerCandlestickPatternValues(touchingWindow)['Candle.FallingWindow.Bearish'], 0);
  const touchingBaby = abandonedBaby.map((candle) => ({ ...candle }));
  touchingBaby.at(-1)!.low = touchingBaby.at(-2)!.high;
  assert.equal(scannerCandlestickPatternValues(touchingBaby)['Candle.AbandonedBaby.Bullish'], 0);
});

test('Doji uses a 5% body limit and distinguishes dragonfly and gravestone', () => {
  const atLimit = series([[100, 105, 95, 100.5]]);
  const pastLimit = series([[100, 105, 95, 100.51]]);
  assert.equal(scannerCandlestickPatternValues(atLimit)['Candle.Doji'], 1);
  assert.equal(scannerCandlestickPatternValues(pastLimit)['Candle.Doji'], 0);
  assert.equal(
    scannerCandlestickPatternValues(positiveExamples.dragonflyDojiBullish)['Candle.Doji'],
    0,
  );
  assert.equal(
    scannerCandlestickPatternValues(positiveExamples.gravestoneDojiBearish)['Candle.Doji'],
    0,
  );
});
for (const { symbol, ohlc, expected } of boundaryReference.rows) {
  test(`${symbol}: matches captured TradingView flags at decimal boundaries`, () => {
    const values = scannerCandlestickPatternValues(series([ohlc]));
    for (const [column, reference] of Object.entries(expected)) {
      assert.equal(values[column], reference, column);
    }
  });
}
test('Pine comparisons round each operand rather than applying a distance tolerance', () => {
  const sameRoundedValue = 1.0000000004;
  assert.equal(isPineEqual(sameRoundedValue, 1), true);
  assert.equal(isPineLess(sameRoundedValue, 1), false);
  assert.equal(isPineGreater(sameRoundedValue, 1), false);
  assert.equal(isPineAtMost(sameRoundedValue, 1), true);
  assert.equal(isPineAtLeast(sameRoundedValue, 1), true);
  assert.equal(isPineEqual(1.00000000049, 1.00000000051), false);
  assert.equal(isPineLess(1.00000000049, 1.00000000051), true);
  assert.equal(isPineGreater(-1.00000000049, -1.00000000051), true);
  for (const compare of [isPineEqual, isPineLess, isPineGreater, isPineAtMost, isPineAtLeast]) {
    assert.equal(compare(Number.NaN, 1), false);
    assert.equal(compare(1, Number.NaN), false);
  }
});
test('Pine comparisons preserve large representable values without scaling overflow', () => {
  assert.equal(isPineEqual(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER - 1), false);
  assert.equal(isPineGreater(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER - 1), true);
  assert.equal(isPineLess(1e300, 1.000000000000001e300), true);
});
test('strict and inclusive shadow thresholds use rounded operands', () => {
  for (const [difference, expected] of [
    [0.4e-9, 0],
    [0.6e-9, 1],
  ] as const) {
    const values = scannerCandlestickPatternValues(series([[3 + difference, 4, 0, 3.5]]));
    assert.equal(values['Candle.LongShadow.Lower'], expected);
    const spinning = scannerCandlestickPatternValues(
      series([[1.36 - difference, 4, 0, 2.64 + difference]]),
    );
    assert.equal(spinning['Candle.SpinningTop.White'], 1 - expected);
  }
});
test('Doji compares relative shadow percentages before rounding, including zero shadows', () => {
  const closeToRatioBoundary = series([[1_000, 2_999.999999996, 0, 1_000]]);
  assert.equal(scannerCandlestickPatternValues(closeToRatioBoundary)['Candle.Doji'], 0);
  const smallBalancedShadows = series([[1e-9, 2.9999e-9, 0, 1e-9]]);
  assert.equal(scannerCandlestickPatternValues(smallBalancedShadows)['Candle.Doji'], 1);
  assert.equal(
    scannerCandlestickPatternValues(series([[100, 101, 100, 100]]))['Candle.Doji.Gravestone'],
    1,
  );
  assert.equal(scannerCandlestickPatternValues(series([[100, 100, 100, 100]]))['Candle.Doji'], 0);
});
test('historical gap and containment predicates share Pine precision semantics', () => {
  for (const [difference, expected] of [
    [0.4e-9, 0],
    [0.6e-9, 1],
  ] as const) {
    const narrowGap = window.map((candle) => ({ ...candle }));
    narrowGap.at(-1)!.high = narrowGap.at(-2)!.low - difference;
    assert.equal(
      scannerCandlestickPatternValues(narrowGap)['Candle.FallingWindow.Bearish'],
      expected,
    );
    const nearContained = harami.map((candle) => ({ ...candle }));
    nearContained.at(-1)!.high = nearContained.at(-2)!.open + difference;
    assert.equal(
      scannerCandlestickPatternValues(nearContained)['Candle.Harami.Bullish'],
      1 - expected,
    );
  }
});
test('strict midpoint comparisons retain the official body-middle arithmetic order', () => {
  const bodyLow = 10_000.000000013;
  const bodyHigh = 30_000.000000051998;
  const midpoint = (bodyHigh - bodyLow) / 2 + bodyLow;
  const candles = series(
    [
      [bodyHigh, bodyHigh + 1, bodyLow - 1, bodyLow],
      [9_999, midpoint + 1, 9_998, midpoint],
    ],
    50_000,
  );
  const column = scannerCandlestickPatternColumn('piercingBullish');
  assert.equal(scannerCandlestickPatternValues(candles)[column], 0);
  candles.at(-1)!.close = midpoint + 1e-9;
  assert.equal(scannerCandlestickPatternValues(candles)[column], 1);
});
test('body averages retain full precision until the long-body comparison', () => {
  const candles = Array.from(
    { length: 61 },
    (_, index): Candle => ({
      time: index * 86_400_000,
      open: 0,
      high: index === 60 ? 1.6e-9 : 1.49e-9,
      low: 0,
      close: index === 60 ? 1.6e-9 : 1.49e-9,
      volume: 1,
    }),
  );
  // EMA14 is 1.504666...e-9: both operands round to 2e-9, so the body is not long.
  assert.equal(scannerCandlestickPatternValues(candles)['Candle.Marubozu.White'], 0);
  const smallerBodies = candles.map((candle, index) =>
    index === 60 ? candle : { ...candle, high: 1.01e-9, close: 1.01e-9 },
  );
  assert.equal(scannerCandlestickPatternValues(smallerBodies)['Candle.Marubozu.White'], 1);
});
test('trend averages retain full precision until the current-price comparison', () => {
  const candles = Array.from(
    { length: 60 },
    (_, index): Candle => ({
      time: index * 86_400_000,
      open: -2e-9,
      high: 1.499e-9,
      low: -3e-9,
      close: 1.499e-9,
      volume: 1,
    }),
  );
  candles.push({
    time: 60 * 86_400_000,
    open: 0.6e-9,
    high: 1.6e-9,
    low: -1.4e-9,
    close: 1.6e-9,
    volume: 1,
  });
  // SMA50 is 1.50102e-9, equal to the 1.6e-9 close after comparison rounding.
  assert.equal(scannerCandlestickPatternValues(candles)['Candle.HangingMan'], 0);
  const lowerCloses = candles.map((candle, index) =>
    index === 60 ? candle : { ...candle, high: 1.49e-9, close: 1.49e-9 },
  );
  assert.equal(scannerCandlestickPatternValues(lowerCloses)['Candle.HangingMan'], 1);
});

test('snapshot metrics evaluate the current candle without duplicating unused previous flags', () => {
  const last = hammer.at(-1)!;
  const next = { ...last, time: last.time + 86_400_000, open: 100, high: 103, low: 98, close: 100 };
  const metrics = computeSeriesMetrics([...hammer, next]);
  assert.ok(metrics);
  assert.equal(metrics.values['Candle.Hammer'], 0);
  assert.equal(metrics.previousValues['Candle.Hammer'], undefined);
  assert.equal(metrics.values['Candle.Doji'], 1);
  assert.equal(metrics.previousValues['Candle.Doji'], undefined);
  assert.equal(metrics.values['Candle.Ready'], 1);
  assert.equal(metrics.previousValues['Candle.Ready'], undefined);
  assert.equal(Object.keys(metrics.values).filter((key) => key.startsWith('Candle.')).length, 45);
});

test('additive algorithm version schedules a rebuild while retaining older compatible rows', () => {
  assert.equal(SCANNER_ALGO_VERSION, 'scanner-v14');
  assert.ok(scannerCompatibleAlgoVersions(SCANNER_ALGO_VERSION).includes('scanner-v13'));
  assert.ok(scannerCompatibleAlgoVersions(SCANNER_ALGO_VERSION).includes('scanner-v12'));
  assert.ok(scannerCompatibleAlgoVersions(SCANNER_ALGO_VERSION).includes('scanner-v11'));
  assert.ok(scannerCompatibleAlgoVersions(SCANNER_ALGO_VERSION).includes('scanner-v10'));
});
