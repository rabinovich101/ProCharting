// Run: node --experimental-strip-types --test tests/automatic-trend-consensus.test.mts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  AUTOMATIC_TREND_LINE_INPUT_LIMITS,
  calculateAutomaticTrendLines,
  calculatePivotPointsHighLow,
  averageTrueRangeValues,
  normalizeAutomaticTrendLineOptions,
  type AutomaticTrendLine,
  type Candle,
} from '../../../packages/scanner-core/src/indicators.ts';

const options = {
  pivotBars: 5,
  lookbackBars: 400,
  minTouches: 3,
  maxLinesPerSide: 8,
  atrTolerance: 0.35,
};
const day = 86_400_000;
const start = Date.UTC(2024, 0, 1);
const spineAt = (index: number) => 20 + 0.22 * index;
const spineContacts = [40, 100, 160, 270, 300, 330, 360, 390];

// A slow advance is followed by a much more volatile rally and correction. Early
// lows describe slightly different anchor pairs along the same rising path. The
// repeated middle lows provide more support than either isolated extreme does.
const makeOriginFan = (): Candle[] =>
  Array.from({ length: 400 }, (_unused, index) => {
    const spine = spineAt(index);
    let low = spine + 5 * Math.sin((Math.PI * index) / 20) ** 2;
    if (index >= 180) {
      low = spine + 10 + 75 * Math.sin((Math.PI * (index - 180)) / 220) ** 2;
    }
    if (index > 0 && index <= 180 && index % 20 === 0) {
      const slopeOffset = index % 60 === 20 ? -0.025 : index % 60 === 40 ? 0 : 0.025;
      low = 20 + (0.22 + slopeOffset) * index;
    }
    if ([270, 300, 330, 360, 390].includes(index)) low = spine;
    if ([285, 375].includes(index)) low = 20 + 0.195 * index;
    if ([315, 345].includes(index)) low = 20 + 0.245 * index;
    const width = index < 180 ? 3 : 12;
    return {
      time: start + index * day,
      open: low + width * 0.55,
      high: low + width,
      low,
      close: low + width * 0.65,
      volume: 1_000 + index,
    };
  });

const transformPrices = (candles: Candle[], scale: number, offset = 0): Candle[] =>
  candles.map((candle) => ({
    ...candle,
    open: candle.open * scale + offset,
    high: (scale > 0 ? candle.high : candle.low) * scale + offset,
    low: (scale > 0 ? candle.low : candle.high) * scale + offset,
    close: candle.close * scale + offset,
  }));

const lineAt = (line: AutomaticTrendLine, index: number) => line.intercept + line.slope * index;

const majorLines = (lines: AutomaticTrendLine[], kind: 'support' | 'resistance') =>
  // The recurring early spine ends at 160. A confirmed pivot at 179 marks the
  // transition into the later rally and may establish a separate newer path.
  lines.filter((line) => line.kind === kind && line.firstIndex <= 160);

const describe = (lines: AutomaticTrendLine[]) =>
  JSON.stringify(
    lines.map(({ kind, slope, intercept, firstIndex, touches }) => ({
      kind,
      slope,
      intercept,
      firstIndex,
      touches,
    })),
  );

test('one early rising path retains its most independently confirmed support', () => {
  const candles = makeOriginFan();
  const supports = majorLines(calculateAutomaticTrendLines(candles, options), 'support');
  assert.equal(supports.length, 1, describe(supports));
  const winner = supports[0];
  const matchedSpineContacts = spineContacts.filter(
    (index) => Math.abs(lineAt(winner, index) - candles[index].low) <= 0.75,
  );
  assert.equal(matchedSpineContacts.length, spineContacts.length);
  assert.ok(winner.slope > 0, 'the larger rising path remains valid during its late correction');
});

test('reflection gives the same single winner for a falling resistance path', () => {
  const candles = transformPrices(makeOriginFan(), -1, 300);
  const resistances = majorLines(calculateAutomaticTrendLines(candles, options), 'resistance');
  assert.equal(resistances.length, 1, describe(resistances));
  assert.ok(resistances[0].slope < 0);
  for (const index of spineContacts) {
    assert.ok(Math.abs(lineAt(resistances[0], index) - candles[index].high) <= 0.75);
  }
});

test('the line budget changes capacity, not the winning representative of one path', () => {
  for (const maxLinesPerSide of [1, 2, 3, 8]) {
    const lines = calculateAutomaticTrendLines(makeOriginFan(), { ...options, maxLinesPerSide });
    const supports = majorLines(lines, 'support');
    assert.equal(supports.length, 1, `budget ${maxLinesPerSide}: ${describe(supports)}`);
    for (const kind of ['support', 'resistance']) {
      assert.ok(lines.filter((line) => line.kind === kind).length <= maxLinesPerSide);
    }
    assert.ok(Math.abs(lineAt(supports[0], 390) - spineAt(390)) <= 0.75);
  }
});

test('price units, additive rebasing and calendar gaps preserve the chosen geometry', () => {
  const candles = makeOriginFan();
  const expected = calculateAutomaticTrendLines(candles, options);
  for (const [scale, offset] of [
    [0.001, 0],
    [100, 0],
    [1, -300],
    [2, 17],
  ]) {
    const transformed = transformPrices(candles, scale, offset);
    const lines = calculateAutomaticTrendLines(transformed, options);
    assert.equal(lines.length, expected.length);
    lines.forEach((line, index) => {
      assert.equal(line.kind, expected[index].kind);
      assert.deepEqual(line.anchorIndices, expected[index].anchorIndices);
      assert.equal(line.touches, expected[index].touches);
      assert.ok(Math.abs(line.slope / scale - expected[index].slope) < 1e-8);
      assert.ok(Math.abs((line.intercept - offset) / scale - expected[index].intercept) < 1e-8);
    });
  }
  const irregularCalendar = candles.map((candle, index) => ({
    ...candle,
    time: start + (index + Math.floor(index / 5) * 2 + (index > 250 ? 30 : 0)) * day,
  }));
  assert.deepEqual(calculateAutomaticTrendLines(irregularCalendar, options), expected);
});

const makeChannel = (count: number, floorAt: (index: number) => number, cycleBars = 12): Candle[] =>
  Array.from({ length: count }, (_unused, index) => {
    const close = floorAt(index) + 3 + 3 * Math.sin((Math.PI * 2 * index) / cycleBars);
    return {
      time: start + index * day,
      open: close,
      high: close + 1,
      low: close - 1,
      close,
      volume: 1_000,
    };
  });

test('separate parallel support shelves are preserved', () => {
  const candles = makeChannel(241, (index) => 100 + 0.08 * index + (index < 193 ? 0 : 5));
  const supports = calculateAutomaticTrendLines(candles, { ...options, pivotBars: 2 }).filter(
    (line) => line.kind === 'support',
  );
  for (const [offset, sample] of [
    [0, 45],
    [5, 225],
  ]) {
    assert.ok(
      supports.some((line) => Math.abs(lineAt(line, sample) - (99 + 0.08 * sample + offset)) < 0.4),
      `independent shelf ${offset} remains: ${describe(supports)}`,
    );
  }
});

test('a later accelerating support survives beside the older major support', () => {
  const candles = makeChannel(241, (index) =>
    index < 193 ? 100 + 0.06 * index : 100 + 0.06 * 193 + 0.18 * (index - 193),
  );
  const supports = calculateAutomaticTrendLines(candles, { ...options, pivotBars: 2 }).filter(
    (line) => line.kind === 'support',
  );
  assert.ok(
    supports.some((line) =>
      [45, 153].every((index) => Math.abs(lineAt(line, index) - (99 + 0.06 * index)) < 0.8),
    ),
    `older support remains: ${describe(supports)}`,
  );
  assert.ok(
    supports.some((line) =>
      [213, 237].every(
        (index) => Math.abs(lineAt(line, index) - (99 + 0.06 * 193 + 0.18 * (index - 193))) < 0.8,
      ),
    ),
    `new accelerating support remains: ${describe(supports)}`,
  );
});

test('a gap followed by acceleration remains a separate confirmed support path', () => {
  const candles = makeChannel(
    241,
    (index) => 100 + 0.06 * index + (index < 193 ? 0 : 2 + 0.08 * (index - 193)),
  );
  const supports = calculateAutomaticTrendLines(candles, { ...options, pivotBars: 2 }).filter(
    (line) => line.kind === 'support',
  );
  assert.ok(
    supports.some((line) =>
      [45, 177].every((index) => Math.abs(lineAt(line, index) - (99 + 0.06 * index)) < 0.8),
    ),
    `the older support remains: ${describe(supports)}`,
  );
  assert.ok(
    supports.some((line) =>
      [201, 213, 225, 237].every(
        (index) =>
          Math.abs(lineAt(line, index) - (101 + 0.06 * index + 0.08 * (index - 193))) < 0.8,
      ),
    ),
    `four new rising lows remain distinct despite projected earlier intersections: ${describe(supports)}`,
  );
});

test('a new parallel shelf remains distinct from diagonal fits through the preceding gap', () => {
  const candles = makeChannel(241, (index) => 100 + 0.06 * index + (index < 193 ? 0 : 4));
  const supports = calculateAutomaticTrendLines(candles, { ...options, pivotBars: 2 }).filter(
    (line) => line.kind === 'support',
  );
  assert.ok(
    supports.some((line) =>
      [45, 177].every((index) => Math.abs(lineAt(line, index) - (99 + 0.06 * index)) < 0.75),
    ),
    `the older shelf remains: ${describe(supports)}`,
  );
  assert.ok(
    supports.some((line) =>
      [201, 213, 225, 237].every(
        (index) => Math.abs(lineAt(line, index) - (103 + 0.06 * index)) < 0.75,
      ),
    ),
    `the new shelf retains all four confirmations: ${describe(supports)}`,
  );
});

test('sideways ranges keep separate horizontal support and resistance', () => {
  const lines = calculateAutomaticTrendLines(
    makeChannel(121, () => 100),
    {
      ...options,
      pivotBars: 2,
    },
  );
  assert.equal(lines.filter((line) => line.kind === 'support').length, 1);
  assert.equal(lines.filter((line) => line.kind === 'resistance').length, 1);
  assert.ok(lines.every((line) => Math.abs(line.slope) < 1e-8));
  assert.ok(lines.every((line) => line.touches >= 8));
});

test('replay prefixes use confirmed anchors and do not depend on later calls', () => {
  const history = makeOriginFan();
  for (const length of [40, 80, 120, 180, 240, 320, 400]) {
    const prefix = history.slice(0, length);
    const before = structuredClone(prefix);
    const result = calculateAutomaticTrendLines(prefix, options);
    assert.deepEqual(prefix, before, `length ${length} input is unchanged`);
    for (const line of result) {
      assert.ok(line.anchorIndices.every((index) => index + options.pivotBars < length));
      assert.ok(line.lastTouchIndex < length);
      assert.equal(line.values.length, length);
      assert.ok(line.values.slice(0, line.firstIndex).every((value) => value === null));
      assert.ok(line.values.slice(line.firstIndex).every((value) => Number.isFinite(value)));
    }
    calculateAutomaticTrendLines(history, options);
    assert.deepEqual(calculateAutomaticTrendLines(prefix, options), result);
  }
});

test('maximum history and option bounds stay deterministic and finite', () => {
  const candles = makeChannel(1_500, (index) => 100 + 0.01 * index, 80);
  const bounded = normalizeAutomaticTrendLineOptions({
    pivotBars: 20,
    lookbackBars: 1_500,
    minTouches: 8,
    maxLinesPerSide: 8,
    atrTolerance: 3,
  });
  const lines = calculateAutomaticTrendLines(candles, bounded);
  assert.ok(lines.length >= 2 && lines.length <= 16);
  assert.ok(lines.every((line) => line.touches >= 8));
  assert.deepEqual(calculateAutomaticTrendLines(candles, bounded), lines);
  assert.ok(lines.every((line) => Number.isFinite(line.score) && Number.isFinite(line.slope)));
});

test('omitted length settings retain the automatic defaults', () => {
  const normalized = normalizeAutomaticTrendLineOptions(options);
  assert.equal(normalized.minLengthBars, 0);
  assert.equal(normalized.maxLengthBars, 0);
  assert.deepEqual(
    calculateAutomaticTrendLines(makeOriginFan(), options),
    calculateAutomaticTrendLines(makeOriginFan(), {
      ...options,
      minLengthBars: 0,
      maxLengthBars: 0,
    }),
  );
});

test('length options are bounded and contradictory limits form one feasible interval', () => {
  const contradictory = normalizeAutomaticTrendLineOptions({
    ...options,
    minLengthBars: 100,
    maxLengthBars: 30,
  });
  assert.equal(contradictory.minLengthBars, 100);
  assert.equal(contradictory.maxLengthBars, 100);
  const bounded = normalizeAutomaticTrendLineOptions({
    ...options,
    minLengthBars: -10,
    maxLengthBars: 99_999,
  });
  assert.equal(bounded.minLengthBars, 0);
  assert.equal(bounded.maxLengthBars, AUTOMATIC_TREND_LINE_INPUT_LIMITS.maxLengthBars.max);
});

test('minimum and maximum length independently select long and short valid structures', () => {
  const candles = makeChannel(241, (index) => 100 + 0.08 * index + (index < 193 ? 0 : 5));
  const structureOptions = { ...options, pivotBars: 2 };
  const longLines = calculateAutomaticTrendLines(candles, {
    ...structureOptions,
    minLengthBars: 100,
  });
  assert.ok(longLines.length > 0);
  assert.ok(longLines.every((line) => line.lastTouchIndex - line.firstIndex >= 100));
  assert.ok(
    longLines.some(
      (line) => line.kind === 'support' && Math.abs(lineAt(line, 45) - (99 + 0.08 * 45)) < 0.4,
    ),
    describe(longLines),
  );
  const shortLines = calculateAutomaticTrendLines(candles, {
    ...structureOptions,
    maxLengthBars: 60,
  });
  assert.ok(shortLines.length > 0);
  assert.ok(shortLines.every((line) => line.lastTouchIndex - line.firstIndex <= 60));
  assert.ok(
    shortLines.some(
      (line) => line.kind === 'support' && Math.abs(lineAt(line, 225) - (104 + 0.08 * 225)) < 0.4,
    ),
    describe(shortLines),
  );
});

test('length limits include both endpoints and exclude the projected tail', () => {
  const candles = makeChannel(241, (index) => 100 + 0.08 * index + (index < 193 ? 0 : 5));
  for (const length of [36, 180]) {
    const lines = calculateAutomaticTrendLines(candles, {
      ...options,
      pivotBars: 2,
      minLengthBars: length,
      maxLengthBars: length,
    });
    assert.ok(lines.length > 0, `inclusive length ${length}`);
    assert.ok(lines.every((line) => line.lastTouchIndex - line.firstIndex === length));
    assert.ok(
      lines.some((line) => line.values.length - 1 - line.firstIndex > length),
      'projection after the last confirmation does not consume the length budget',
    );
  }
});

test('an explicit short minimum or maximum can find a fresh structure in a long lookback', () => {
  const candles = makeChannel(750, (index) => 100 + 0.03 * index + (index < 724 ? 0 : 5), 8);
  for (const minLengthBars of [0, 16]) {
    const lines = calculateAutomaticTrendLines(candles, {
      ...options,
      pivotBars: 2,
      lookbackBars: 750,
      minLengthBars,
      maxLengthBars: 16,
    });
    const support = lines.find((line) => line.kind === 'support');
    assert.ok(support, describe(lines));
    assert.equal(support.firstIndex, 726);
    assert.equal(support.lastTouchIndex, 742);
    assert.ok(support.touches >= 3);
    for (const index of [726, 734, 742]) {
      assert.ok(Math.abs(lineAt(support, index) - candles[index].low) < 0.4);
    }
  }
});

test('an unavailable requested span returns no forced trend line', () => {
  const lines = calculateAutomaticTrendLines(
    makeChannel(121, () => 100),
    {
      ...options,
      minLengthBars: 1_000,
      maxLengthBars: 1_000,
    },
  );
  assert.deepEqual(lines, []);
});

test('sustained steep weekly paths can use shallow swings with the full confirmation delay', () => {
  const rising = makeChannel(180, (index) => 100 + 0.8 * index, 6).map((candle) => ({
    ...candle,
    time: start + (candle.time - start) * 7,
  }));
  assert.equal(calculatePivotPointsHighLow(rising, 5, 5).lows.length, 0);
  assert.ok(calculatePivotPointsHighLow(rising, 3, 3).lows.length >= 20);

  for (const [candles, kind] of [
    [rising, 'support'],
    [transformPrices(rising, -1, 500), 'resistance'],
  ] as const) {
    const lines = calculateAutomaticTrendLines(candles, { ...options, lookbackBars: 750 });
    const supportOrResistance = lines.find(
      (line) =>
        line.kind === kind &&
        [10, 88, 166].every(
          (index) =>
            Math.abs(lineAt(line, index) - candles[index][kind === 'support' ? 'low' : 'high']) <
            0.5,
        ),
    );
    assert.ok(
      supportOrResistance,
      `repeated shallow ${kind} swings remain visible: ${describe(lines)}`,
    );
    assert.ok(supportOrResistance.firstIndex <= 10);
    assert.ok(supportOrResistance.lastTouchIndex >= 166);
    assert.ok(
      supportOrResistance.anchorIndices.every(
        (index) => index + options.pivotBars < candles.length,
      ),
      'shallower anchor discovery retains the configured confirmation delay',
    );
  }
});

test('older history does not hide a fresh support path with four confirmed recent swings', () => {
  for (const count of [253, 757]) {
    const shift = count - 60;
    // A fresh advance follows a drop from an unrelated older trading range.
    // Those older prices never touched the new rising support's projection.
    const candles = makeChannel(count, (index) =>
      index < shift ? 150 : 100 + 0.2 * (index - shift),
    );
    const recentLows = [count - 52, count - 40, count - 28, count - 16];
    const strictLows = calculatePivotPointsHighLow(candles, 5, 5).lows;
    assert.ok(recentLows.every((index) => strictLows.some((pivot) => pivot.index === index)));
    const lines = calculateAutomaticTrendLines(candles, { ...options, lookbackBars: 750 });
    assert.ok(
      lines.some(
        (line) =>
          line.kind === 'support' &&
          recentLows.every((index) => Math.abs(lineAt(line, index) - candles[index].low) < 0.5),
      ),
      `the same four-touch recent support remains visible with ${count} bars: ${describe(lines)}`,
    );
  }
});

const makeSeparatedResistance = (separation: number): Candle[] =>
  Array.from({ length: 800 }, (_unused, index) => {
    const guide = 1_000 + 0.2 * index;
    const isContact = [20, 40, 60, 710, 740, 770].includes(index);
    const high = isContact ? guide : guide - (index < 700 ? separation : 4);
    return {
      time: start + index * day * 7,
      open: high - 4,
      high,
      low: high - 6,
      close: high - 3,
      volume: 1_000,
    };
  });

test('a prolonged extreme price separation cannot connect ancient and recent resistance contacts', () => {
  const candles = makeSeparatedResistance(900);
  const atr = averageTrueRangeValues(candles, 14);
  const farBars = candles.filter(
    (candle, index) =>
      index >= 60 && index <= 700 && (1_000 + 0.2 * index - candle.high) / (atr[index] ?? 1) > 20,
  );
  assert.ok(
    farBars.length > 500,
    'the unsupported middle interval is hundreds of bars beyond 20 ATR',
  );
  const lines = calculateAutomaticTrendLines(candles, { ...options, lookbackBars: 1_000 });
  assert.ok(
    !lines.some(
      (line) => line.kind === 'resistance' && line.firstIndex < 100 && line.lastTouchIndex > 700,
    ),
    `a currently active line cannot span the detached historical regime: ${describe(lines)}`,
  );
});

test('a long contact gap alone does not invalidate a resistance path near the traded price range', () => {
  const candles = makeSeparatedResistance(36);
  const atr = averageTrueRangeValues(candles, 14);
  assert.ok(
    candles.every(
      (candle, index) => index < 20 || (1_000 + 0.2 * index - candle.high) / (atr[index] ?? 1) < 20,
    ),
    'the equally long gap remains within a moderate ATR distance',
  );
  const lines = calculateAutomaticTrendLines(candles, { ...options, lookbackBars: 1_000 });
  assert.ok(
    lines.some(
      (line) =>
        line.kind === 'resistance' &&
        line.firstIndex <= 60 &&
        line.lastTouchIndex >= 770 &&
        [40, 740, 770].every((index) => Math.abs(lineAt(line, index) - candles[index].high) < 0.5),
    ),
    `a long supported path survives when only calendar time separates confirmations: ${describe(lines)}`,
  );
});

const frozenMarketCandles = (
  name: 'WDC-1w' | 'WDC-1d' | 'AAOI-1d' | 'VST-1w' | 'VST-1d' | 'ON-1d' | 'ON-1w',
): Candle[] => {
  const fixture = JSON.parse(
    readFileSync(
      new URL(
        `../../../docs/benchmarks/auto-trend-generalization-2026-09-12/fixtures/${name}.json`,
        import.meta.url,
      ),
      'utf8',
    ),
  ) as { bars: Array<[number, number, number, number, number, number]> };
  return fixture.bars.map(([time, open, high, low, close, volume]) => ({
    time,
    open,
    high,
    low,
    close,
    volume,
  }));
};

const frozenOptions = { ...options, lookbackBars: 750, maxLinesPerSide: 3 };

test('frozen ON daily support starts at the lowest pivot and covers the recurring rising path once', () => {
  const candles = frozenMarketCandles('ON-1d');
  const atrTolerance = 1.1;
  const atr = averageTrueRangeValues(candles, 14);
  const supports = calculateAutomaticTrendLines(candles, frozenOptions).filter(
    (line) => line.kind === 'support' && line.slope > 0,
  );
  assert.equal(supports.length, 1, describe(supports));
  const support = supports[0];
  assert.equal(support.anchorIndices[0], 1_140, 'the April 2025 low anchors the whole path');
  assert.ok(Math.abs(lineAt(support, 1_140) - candles[1_140].low) < 1e-8);
  for (const index of [1_268, 1_288, 1_369, 1_384, 1_485]) {
    assert.ok(
      Math.abs(lineAt(support, index) - candles[index].low) <= atr[index]! * atrTolerance,
      `pivot ${index} remains within its own candle ATR: ${describe(supports)}`,
    );
  }
});

test('reflected ON daily data consolidates falling resistance at the highest origin', () => {
  const candles = transformPrices(frozenMarketCandles('ON-1d'), -1, 300);
  const lines = calculateAutomaticTrendLines(candles, frozenOptions);
  // Counted on the resistance side alone. The subject is consolidation of the falling path,
  // and the opposite side carries an unrelated structure of its own.
  const falling = lines.filter((line) => line.kind === 'resistance');
  assert.equal(falling.length, 1, describe(lines));
  const resistance = falling[0];
  assert.ok(resistance.slope < 0);
  assert.equal(resistance.anchorIndices[0], 1_140);
  assert.ok(Math.abs(lineAt(resistance, 1_140) - candles[1_140].high) < 1e-8);
  assert.ok(Math.abs(lineAt(resistance, candles.length - 1) - (300 - 68.08006959348113)) < 1e-8);
});

test('ON line budgets retain the same consolidated path without filling merged display slots', () => {
  const candles = frozenMarketCandles('ON-1d');
  const expected = calculateAutomaticTrendLines(candles, {
    ...frozenOptions,
    maxLinesPerSide: 1,
  }).find((line) => line.kind === 'support' && line.slope > 0);
  assert.ok(expected);
  for (const maxLinesPerSide of [1, 2, 3, 8]) {
    const lines = calculateAutomaticTrendLines(candles, { ...frozenOptions, maxLinesPerSide });
    const rising = lines.filter((line) => line.kind === 'support' && line.slope > 0);
    assert.deepEqual(rising, [expected]);
    if (maxLinesPerSide <= 3) {
      // The released slots are the support side's own; the resistance side is not the subject.
      assert.equal(
        lines.filter((line) => line.kind === 'support').length,
        1,
        'consolidation does not backfill the released slots',
      );
    } else {
      assert.ok(
        lines.some((line) => line.kind === 'support' && line.slope < 0),
        'a larger requested budget still permits the independent falling support',
      );
    }
  }
});

test('frozen ON weekly data retains its established rising support from the April 2025 low', () => {
  const candles = frozenMarketCandles('ON-1w');
  const supports = calculateAutomaticTrendLines(candles, frozenOptions).filter(
    (line) => line.kind === 'support' && line.slope > 0,
  );
  assert.equal(supports.length, 1, describe(supports));
  assert.equal(supports[0].anchorIndices[0], 836);
  assert.ok(Math.abs(lineAt(supports[0], 836) - candles[836].low) < 1e-8);
  const currentValue = lineAt(supports[0], candles.length - 1);
  assert.ok(Math.abs(currentValue - 67.96291875839233) < 1e-8, describe(supports));
});

test('touch deviation uses the ATR at each contact through a change in volatility', () => {
  const makeVolatilityChange = (wideRangesAtContact: boolean): Candle[] =>
    Array.from({ length: 105 }, (_unused, index) => {
      const low =
        index <= 80
          ? 100 +
            6 * Math.sin((Math.PI * (index - 20)) / 30) ** 2 +
            (index > 65 ? (4 * (index - 65)) / 15 : 0)
          : 104 + 0.005 * (index - 80);
      const wideRange = wideRangesAtContact ? index >= 60 && index <= 80 : index >= 90;
      return {
        time: start + index * day,
        open: low + 0.4,
        high: low + (wideRange ? 10 : 1),
        low,
        close: low + 0.6,
        volume: 1_000,
      };
    });
  const contactOptions = { ...options, pivotBars: 3, lookbackBars: 105, atrTolerance: 1.1 };
  const candles = makeVolatilityChange(true);
  const atr = averageTrueRangeValues(candles, 14);
  const deviation = candles[78].low - 100;
  assert.ok(deviation < atr[78]! * contactOptions.atrTolerance);
  assert.ok(deviation > atr[104]! * contactOptions.atrTolerance);
  assert.ok(deviation > atr[20]! * contactOptions.atrTolerance);
  const supports = calculateAutomaticTrendLines(candles, contactOptions).filter(
    (line) => line.kind === 'support',
  );
  assert.equal(supports.length, 1, describe(supports));
  assert.ok(Math.abs(supports[0].slope) < 1e-8);
  assert.ok(Math.abs(supports[0].intercept - 100) < 1e-8);
  assert.equal(supports[0].touches, 3);

  const laterVolatility = makeVolatilityChange(false);
  const laterAtr = averageTrueRangeValues(laterVolatility, 14);
  assert.ok(deviation > laterAtr[78]! * contactOptions.atrTolerance);
  assert.ok(deviation < laterAtr[104]! * contactOptions.atrTolerance);
  assert.deepEqual(
    calculateAutomaticTrendLines(laterVolatility, contactOptions).filter(
      (line) => line.kind === 'support',
    ),
    [],
    'later volatility cannot turn an earlier off-line pivot into a valid touch',
  );
});

test('a volatility spike in the current candle cannot merge separate historical support paths', () => {
  const candles = frozenMarketCandles('WDC-1d');
  const lastIndex = candles.length - 1;
  const historical = calculateAutomaticTrendLines(candles, frozenOptions).filter(
    (line) =>
      line.kind === 'support' && line.slope > 0 && line.lastTouchIndex - line.firstIndex >= 100,
  );
  assert.equal(historical.length, 2, describe(historical));
  const wideCurrentCandle = candles.map((candle, index) =>
    index === lastIndex ? { ...candle, high: candle.high + 500 } : candle,
  );
  const atr = averageTrueRangeValues(candles, 14);
  const changedAtr = averageTrueRangeValues(wideCurrentCandle, 14);
  const historicalDifference = Math.abs(
    lineAt(historical[0], 1_490) - lineAt(historical[1], 1_490),
  );
  assert.equal(changedAtr[1_490], atr[1_490]);
  assert.ok(historicalDifference > atr[1_490]! * 1.1);
  assert.ok(historicalDifference < changedAtr[lastIndex]! * 1.1);
  const changed = calculateAutomaticTrendLines(wideCurrentCandle, frozenOptions).filter(
    (line) => line.kind === 'support',
  );
  for (const original of historical) {
    assert.ok(
      changed.some(
        (line) =>
          Math.abs(line.slope - original.slope) < 1e-8 &&
          Math.abs(line.intercept - original.intercept) < 1e-8,
      ),
      `historical geometry remains separate despite today's wider range: ${describe(changed)}`,
    );
  }
});

test('frozen WDC weekly data exposes the sustained recent advance instead of stale support', () => {
  const candles = frozenMarketCandles('WDC-1w');
  const lastIndex = candles.length - 1;
  const supports = calculateAutomaticTrendLines(candles, frozenOptions).filter(
    (line) => line.kind === 'support',
  );
  assert.ok(
    supports.some(
      (line) =>
        line.slope > 0 &&
        line.firstIndex <= lastIndex - 40 &&
        line.lastTouchIndex >= lastIndex - 10 &&
        Math.abs(lineAt(line, lastIndex) - 409.55) < 30,
    ),
    describe(supports),
  );
  assert.ok(
    !supports.some((line) => line.lastTouchIndex < 1_400 && lineAt(line, lastIndex) < 50),
    'the approximately $21 line last confirmed in 2023 is no longer a current support',
  );
});

test('frozen WDC daily data retains established long paths alongside a fresh short support', () => {
  const candles = frozenMarketCandles('WDC-1d');
  const lastIndex = candles.length - 1;
  const supports = calculateAutomaticTrendLines(candles, frozenOptions).filter(
    (line) => line.kind === 'support',
  );
  // The upper path now carries its September 3 touch: five contacts over 188 bars rather than
  // four over 180, which moves the projection it draws today.
  for (const expected of [438.97, 385.6]) {
    assert.ok(
      supports.some(
        (line) =>
          line.lastTouchIndex - line.firstIndex >= 100 &&
          Math.abs(lineAt(line, lastIndex) - expected) < 3,
      ),
      `established ${expected} support remains in the default display budget: ${describe(supports)}`,
    );
  }
  assert.ok(
    supports.some(
      (line) =>
        line.lastTouchIndex - line.firstIndex <= 75 &&
        line.lastTouchIndex >= lastIndex - 10 &&
        lineAt(line, lastIndex) > 400 &&
        lineAt(line, lastIndex) < 440,
    ),
    `a separate recent support can supplement the established paths: ${describe(supports)}`,
  );
});

test('frozen AAOI daily data retains one representative of the original rising support path', () => {
  const candles = frozenMarketCandles('AAOI-1d');
  const lines = calculateAutomaticTrendLines(candles, frozenOptions);
  const originalPath = lines.filter(
    (line) =>
      line.kind === 'support' &&
      line.slope > 0 &&
      line.firstIndex >= 1_250 &&
      line.firstIndex <= 1_320 &&
      line.lastTouchIndex > 1_450,
  );
  assert.equal(originalPath.length, 1, describe(lines));
  // 103.89 and 99.32 are two fits of that path. The retained one is the fit the last candle is
  // still contacting -- its low of 104.08 rests on it, while price left 99.32 behind.
  assert.ok(Math.abs(lineAt(originalPath[0], candles.length - 1) - 103.89) < 1.5);
});

test('frozen VST weekly data removes the remote historical resistance and preserves rising supports', () => {
  const candles = frozenMarketCandles('VST-1w');
  const lastIndex = candles.length - 1;
  const lines = calculateAutomaticTrendLines(candles, frozenOptions);
  assert.ok(
    !lines.some(
      (line) => line.kind === 'resistance' && line.firstIndex < 100 && line.lastTouchIndex > 400,
    ),
    `the unsupported 2017-to-2025 resistance does not survive: ${describe(lines)}`,
  );
  assert.ok(
    lines.some(
      (line) =>
        line.kind === 'support' && line.slope > 0 && Math.abs(lineAt(line, lastIndex) - 144.04) < 2,
    ),
    `independent rising support near 144.04 remains: ${describe(lines)}`,
  );
  // The second rising fit through the same region reached three contacts only by counting two
  // lows eight weeks apart on a ninety-week path as separate confirmations. Independence is read
  // against the span a line claims, so that fit is a two-point line and is no longer drawn.
  assert.ok(
    !lines.some(
      (line) =>
        line.kind === 'support' && line.slope > 0 && Math.abs(lineAt(line, lastIndex) - 152.06) < 2,
    ),
    `the weaker parallel fit does not survive as a separate path: ${describe(lines)}`,
  );
});

test('frozen VST daily data preserves distinct support directions while collapsing the old resistance family', () => {
  const candles = frozenMarketCandles('VST-1d');
  const lastIndex = candles.length - 1;
  const lines = calculateAutomaticTrendLines(candles, frozenOptions);
  const supports = lines.filter((line) => line.kind === 'support');
  const nearCurrentSupport = (line: AutomaticTrendLine) =>
    lineAt(line, lastIndex) >= 130 && lineAt(line, lastIndex) <= 145;
  assert.ok(
    supports.some(
      (line) => nearCurrentSupport(line) && line.slope > 0.08 && line.firstIndex < 1_000,
    ),
    `the long rising path remains: ${describe(supports)}`,
  );
  assert.ok(
    supports.some((line) => nearCurrentSupport(line) && Math.abs(line.slope) < 0.06),
    `the approximately horizontal support remains: ${describe(supports)}`,
  );
  assert.ok(
    supports.some((line) => nearCurrentSupport(line) && line.slope < -0.02),
    `the separately falling path remains: ${describe(supports)}`,
  );
  const oldResistanceFamily = lines.filter(
    (line) =>
      line.kind === 'resistance' &&
      line.firstIndex >= 1_200 &&
      line.firstIndex <= 1_273 &&
      line.slope < -0.1 &&
      lineAt(line, lastIndex) > 140 &&
      lineAt(line, lastIndex) < 180,
  );
  assert.equal(oldResistanceFamily.length, 1, describe(lines));
});
