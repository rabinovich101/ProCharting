import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
  AUTOMATIC_TREND_LINE_INPUT_LIMITS,
  calculateAutomaticTrendLines,
  normalizeAutomaticTrendLineOptions,
  type AutomaticTrendLineOptions,
  type Candle,
} from '../../../packages/scanner-core/src/indicators.ts';
import {
  DEFAULT_SCANNER_FILTERS,
  applyScannerQuery,
  collectScannerTrendlineRequests,
  isScannerFieldFilter,
  isScannerFieldFilterActive,
  matchesScannerFieldFilter,
  normalizeScannerFieldFilters,
  parseScannerSearchParams,
  parseScannerPresetDefinition,
  normalizeScannerSort,
  parseScannerTrendlineOptions,
  resolveScannerLevelValue,
  scannerFilterIdentity,
  scannerLevelSort,
  scannerTrendlineColumn,
  scannerTrendlineCandidateColumn,
  scannerTrendlinePreviousColumn,
  scannerTrendlineTouchColumn,
  type ScannerFieldFilter,
  type ScannerRow,
} from '../lib/scanner.ts';
import { requiredTrendlineBars, scannerTrendlineValues } from '../lib/scannerTrendlines.ts';
import type { DbQueryExecutor } from '../../../services/scanner/src/db.ts';
import {
  clearScannerRefineCache,
  refineScannerRows,
} from '../../../services/scanner/src/refine.ts';

const makeCandles = (count: number): Candle[] =>
  Array.from({ length: count }, (_, index) => {
    const close = 100 + 0.005 * index + 5 * Math.sin(index * 0.45) + 2 * Math.sin(index * 0.016);
    return {
      time: Date.UTC(2020, 0, 1) + index * 86_400_000,
      open: close - 0.2,
      high: close + 3,
      low: close - 3,
      close,
      volume: 1000,
    };
  });

const filter = (overrides: Partial<ScannerFieldFilter> = {}): ScannerFieldFilter => ({
  field: 'trendlineResistanceDistance',
  operator: 'near',
  value: '1',
  ...overrides,
});
const row = (technicals: Record<string, number> = {}, price = 100): ScannerRow => ({
  id: 'stocks:AAPL',
  symbol: 'AAPL',
  name: 'Apple',
  assetGroup: 'stocks',
  venue: 'NASDAQ',
  market: 'US',
  currency: 'USD',
  price,
  change: 0,
  changePercent: 0,
  high: 105,
  low: 95,
  volume: 1000,
  quoteVolume: 100000,
  technicals,
});

const custom = normalizeAutomaticTrendLineOptions({
  pivotBars: 9,
  minTouches: 2,
  lookbackBars: 500,
  atrTolerance: 0.8,
  minLengthBars: 80,
  maxLengthBars: 400,
});

test('scanner settings preserve chart math for each side, timeframe and retained touch line', () => {
  let checkedSides = 0;
  for (const partial of [
    {},
    custom,
    {
      pivotBars: 2,
      minTouches: 2,
      lookbackBars: 1500,
      maxLinesPerSide: 8,
    },
  ]) {
    const options = normalizeAutomaticTrendLineOptions(partial);
    const candles = makeCandles(900);
    const lines = calculateAutomaticTrendLines(candles, options);
    const lastIndex = candles.length - 1;
    const latest = candles[lastIndex];
    for (const timeframe of ['1D', '1W'] as const) {
      const values = scannerTrendlineValues(candles, { timeframe, options });
      for (const [kind, field] of [
        ['resistance', 'trendlineResistanceDistance'],
        ['support', 'trendlineSupportDistance'],
      ] as const) {
        const retained = lines.filter((line) => line.kind === kind);
        assert.ok(retained.length > 0, 'parity fixture must retain actual lines');
        assert.ok(retained.length <= options.maxLinesPerSide);
        retained.forEach((line, index) => {
          assert.equal(
            values[scannerTrendlineCandidateColumn(field, timeframe, options, index)],
            line.intercept + line.slope * lastIndex,
          );
        });
        const nearest = retained.reduce((best, line) =>
          Math.abs(latest.close - (line.intercept + line.slope * lastIndex)) <
          Math.abs(latest.close - (best.intercept + best.slope * lastIndex))
            ? line
            : best,
        );
        const expected = nearest.intercept + nearest.slope * lastIndex;
        assert.equal(values[scannerTrendlineColumn(field, timeframe, options)], expected);
        assert.equal(
          values[scannerTrendlinePreviousColumn(field, timeframe, options)],
          candles[lastIndex - 1].close - (nearest.intercept + nearest.slope * (lastIndex - 1)),
        );
        const touches = retained.some((line) => {
          const level = line.intercept + line.slope * lastIndex;
          return latest.low <= level && level <= latest.high;
        });
        assert.equal(
          values[scannerTrendlineTouchColumn(field, timeframe, options)],
          Number(touches),
        );
        checkedSides += 1;
      }
    }
  }
  assert.equal(checkedSides, 12);
});

test('settings use stable distinct columns, filter identities, sorts and deduplicated requests', () => {
  const defaults = filter({ operator: 'lte', value: '2' });
  assert.equal(scannerTrendlineColumn('trendlineResistanceDistance'), 'ATLR');
  assert.equal(scannerTrendlinePreviousColumn('trendlineResistanceDistance', '1W'), 'ATLRX|1W');
  assert.equal(scannerFilterIdentity(defaults), 'trendlineResistanceDistance:1D');
  assert.equal(
    scannerFilterIdentity(filter({ trendlineOptions: { pivotBars: 5 } })),
    scannerFilterIdentity(defaults),
  );
  const first = filter({ trendlineOptions: { pivotBars: 9 } });
  const equivalent = filter({
    field: 'trendlineSupportDistance',
    trendlineOptions: normalizeAutomaticTrendLineOptions({ pivotBars: 9 }),
  });
  const second = filter({ trendlineOptions: custom });
  const weekly = filter({ timeframe: '1W', trendlineOptions: custom });
  const requests = collectScannerTrendlineRequests([defaults, first, equivalent, second, weekly]);
  assert.equal(requests.length, 4);
  assert.deepEqual(requests[0], { timeframe: '1D' });
  assert.deepEqual(requests[1].options, equivalent.trendlineOptions);
  assert.notEqual(scannerFilterIdentity(first), scannerFilterIdentity(second));
  assert.notEqual(scannerLevelSort(first), scannerLevelSort(second));
  for (const key of Object.keys(AUTOMATIC_TREND_LINE_INPUT_LIMITS) as Array<
    keyof AutomaticTrendLineOptions
  >) {
    const next = {
      ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
      [key]: key === 'atrTolerance' ? 0.4 : (AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS[key] ?? 0) + 1,
    };
    assert.notEqual(
      scannerTrendlineColumn('trendlineResistanceDistance', '1D', next),
      'ATLR',
      `${key} changes the calculation key`,
    );
  }
  const params = new URLSearchParams({ filters: JSON.stringify([first, second, weekly]) });
  const parsed = parseScannerSearchParams(params);
  assert.deepEqual(parsed.fieldFilters, [first, second, weekly]);
});

test('chart input limits and geometric relationships are enforced at every scanner boundary', () => {
  assert.deepEqual(parseScannerTrendlineOptions(undefined), normalizeAutomaticTrendLineOptions({}));
  assert.ok(isScannerFieldFilter(filter({ trendlineOptions: custom })));
  const invalid: unknown[] = [
    null,
    [],
    '5',
    { surprise: 1 },
    { pivotBars: '5' },
    { pivotBars: 2.5 },
    { pivotBars: NaN },
    { lookbackBars: Infinity },
    { pivotBars: 20, minTouches: 8, lookbackBars: 100 },
    { minLengthBars: 200, maxLengthBars: 100 },
  ];
  for (const [key, limits] of Object.entries(AUTOMATIC_TREND_LINE_INPUT_LIMITS)) {
    invalid.push({ [key]: limits.min - 1 }, { [key]: limits.max + 1 });
  }
  for (const options of invalid) {
    assert.equal(parseScannerTrendlineOptions(options), null);
    const candidate = { ...filter(), trendlineOptions: options };
    assert.equal(isScannerFieldFilter(candidate), false);
    assert.deepEqual(normalizeScannerFieldFilters([candidate]), []);
  }
  assert.equal(isScannerFieldFilter({ field: 'price', operator: 'near', value: '1' }), false);
  assert.equal(isScannerFieldFilter({ field: 'price', operator: 'touches', value: '' }), false);
  assert.equal(
    isScannerFieldFilter({ field: 'price', operator: 'gte', value: '1', trendlineOptions: {} }),
    false,
  );
  assert.equal(isScannerFieldFilter(filter({ value: '-1' })), false);
  assert.equal(isScannerFieldFilter(filter({ value: 'Infinity' })), false);
  assert.equal(isScannerFieldFilter(filter({ valueTo: '2' })), false);
  assert.equal(isScannerFieldFilterActive(filter({ value: '' })), false);
  assert.equal(isScannerFieldFilterActive(filter({ operator: 'touches', value: '' })), true);
});

test('near means within the percentage on either side while touch reads the chosen candle', () => {
  for (const field of ['trendlineResistanceDistance', 'trendlineSupportDistance'] as const) {
    const near = filter({ field, trendlineOptions: custom, timeframe: '1W' });
    const column = scannerTrendlineColumn(field, '1W', custom);
    for (const level of [99, 99.5, 100, 100.5, 101]) {
      assert.equal(matchesScannerFieldFilter(row({ [column]: level }), near), true);
    }
    for (const level of [98.99, 101.01]) {
      assert.equal(matchesScannerFieldFilter(row({ [column]: level }), near), false);
    }
    assert.equal(matchesScannerFieldFilter(row({ [column]: 100 }), { ...near, value: '0' }), true);
    assert.equal(matchesScannerFieldFilter(row(), near), false);
    assert.equal(matchesScannerFieldFilter(row({ [column]: NaN }), near), false);
    assert.equal(matchesScannerFieldFilter(row({ [column]: 100 }, 0), near), false);
    const touch = { ...near, operator: 'touches' as const, value: '' };
    const touchColumn = scannerTrendlineTouchColumn(field, '1W', custom);
    assert.equal(matchesScannerFieldFilter(row({ [column]: 110, [touchColumn]: 1 }), touch), true);
    assert.equal(matchesScannerFieldFilter(row({ [column]: 100, [touchColumn]: 0 }), touch), false);
    assert.equal(matchesScannerFieldFilter(row({ [column]: 100 }), touch), false);
    assert.equal(
      matchesScannerFieldFilter(row({ [scannerTrendlineTouchColumn(field)]: 1 }), touch),
      false,
    );
  }
});

test('numeric distance and crosses keep their signed meaning with independent custom keys', () => {
  const current = scannerTrendlineColumn('trendlineResistanceDistance', '1D', custom);
  const previous = scannerTrendlinePreviousColumn('trendlineResistanceDistance', '1D', custom);
  const resistance = filter({ trendlineOptions: custom, operator: 'lte', value: '-1' });
  const quote = row({ [current]: 98, [previous]: -0.5, ATLR: 105, ATLRX: 1 });
  assert.equal(resolveScannerLevelValue(quote, resistance), -2);
  assert.equal(matchesScannerFieldFilter(quote, resistance), true);
  assert.equal(
    matchesScannerFieldFilter(quote, { ...resistance, operator: 'crossesUp', value: '' }),
    true,
  );
  assert.equal(
    matchesScannerFieldFilter(quote, { ...resistance, operator: 'crossesDown', value: '' }),
    false,
  );
  assert.equal(
    matchesScannerFieldFilter(quote, filter({ operator: 'crossesUp', value: '' })),
    false,
  );
});

test('history covers maximum chart lookback plus ATR warmup and insufficient history fails closed', () => {
  assert.equal(requiredTrendlineBars([]), 0);
  assert.equal(requiredTrendlineBars([{ timeframe: '1D' }]), 850);
  assert.equal(requiredTrendlineBars([{ timeframe: '1D', options: custom }]), 600);
  assert.equal(
    requiredTrendlineBars([
      { timeframe: '1D', options: normalizeAutomaticTrendLineOptions({ lookbackBars: 1500 }) },
    ]),
    1600,
  );
  // Too short for a line, so no level is produced and nothing can match -- but the series was
  // searched, and the marker has to say so. Left unmarked, a snapshot row for a stock listed
  // yesterday reads as "still calculating" forever and holds the whole scan's coverage open.
  assert.deepEqual(scannerTrendlineValues(makeCandles(1), { timeframe: '1D', options: custom }), {
    'ATLOK@9:500:2:3:0.8:80:400': 1,
  });
  assert.equal(matchesScannerFieldFilter(row(), filter({ operator: 'touches', value: '' })), false);
});

test('service history and cache isolate multiple geometries on the same symbol and timeframe', async () => {
  clearScannerRefineCache();
  const candles = makeCandles(900);
  const reads: unknown[][] = [];
  const db = {
    query: async (_sql: string, params: unknown[]) => {
      reads.push(params);
      return { rows: candles.map((candle) => ({ ...candle, symbol: 'AAPL' })) };
    },
  } as unknown as DbQueryExecutor;
  const second = normalizeAutomaticTrendLineOptions({
    pivotBars: 2,
    minTouches: 2,
    lookbackBars: 1500,
    maxLinesPerSide: 8,
  });
  const fieldFilters = [filter({ trendlineOptions: custom }), filter({ trendlineOptions: second })];
  const query = { ...DEFAULT_SCANNER_FILTERS, fieldFilters, offset: 0, limit: 0 };
  const options = {
    venue: 'stocks' as const,
    maintainedIntervals: ['1d'],
    concurrency: 1,
    maxCandidates: 100,
  };
  const expected = {
    ...scannerTrendlineValues(candles, { timeframe: '1D', options: custom }),
    ...scannerTrendlineValues(candles, { timeframe: '1D', options: second }),
  };
  assert.ok(
    Object.keys(expected).length >= 8,
    'cache fixture must distinguish multiple real geometries',
  );
  for (let pass = 0; pass < 2; pass += 1) {
    const result = await refineScannerRows(db, [row()], query, options);
    assert.deepEqual(result.rows[0].technicals, expected);
    assert.equal(result.coverage.complete, true);
  }
  assert.equal(reads.length, 2);
  assert.ok(
    reads.every((params) => params[3] === 1600),
    'service asks for full configured history',
  );
  clearScannerRefineCache();
});

test('preset round-trip keeps distinct geometry sorts and stale geometry sorts reset', () => {
  const first = filter({ trendlineOptions: custom, value: '10' });
  const second = filter({ trendlineOptions: { pivotBars: 2 }, value: '10' });
  const fieldFilters = [first, second];
  const firstColumn = scannerTrendlineColumn(
    'trendlineResistanceDistance',
    '1D',
    first.trendlineOptions,
  );
  const secondColumn = scannerTrendlineColumn(
    'trendlineResistanceDistance',
    '1D',
    second.trendlineOptions,
  );
  const apple = row({ [firstColumn]: 102, [secondColumn]: 104 });
  const microsoft = {
    ...row({ [firstColumn]: 101, [secondColumn]: 106 }),
    id: 'stocks:MSFT',
    symbol: 'MSFT',
  };
  const saved = {
    filters: {
      ...DEFAULT_SCANNER_FILTERS,
      fieldFilters,
      sort: scannerLevelSort(second),
      direction: 'asc' as const,
    },
    tableView: 'custom' as const,
  };
  const restored = parseScannerPresetDefinition(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(restored, saved);
  const query = { ...restored!.filters, offset: 0, limit: 10 };
  assert.deepEqual(
    applyScannerQuery([microsoft, apple], query).rows.map(({ symbol }) => symbol),
    ['AAPL', 'MSFT'],
  );
  assert.deepEqual(
    applyScannerQuery([microsoft, apple], { ...query, sort: scannerLevelSort(first) }).rows.map(
      ({ symbol }) => symbol,
    ),
    ['MSFT', 'AAPL'],
  );
  assert.equal(normalizeScannerSort({ ...query, fieldFilters: [first] }).sort, 'quoteVolume');
});

test('near chooses any retained line against the live quote while numeric and cross keep base geometry', () => {
  for (const field of ['trendlineResistanceDistance', 'trendlineSupportDistance'] as const) {
    const baseColumn = scannerTrendlineColumn(field, '1W', custom);
    const firstCandidate = scannerTrendlineCandidateColumn(field, '1W', custom, 0);
    const secondCandidate = scannerTrendlineCandidateColumn(field, '1W', custom, 1);
    const quote = row({ [baseColumn]: 99, [firstCandidate]: 99, [secondCandidate]: 110 }, 109);
    const near = filter({ field, timeframe: '1W', trendlineOptions: custom });
    assert.equal(matchesScannerFieldFilter(quote, near), true);
    assert.equal(
      resolveScannerLevelValue(quote, near),
      ((field === 'trendlineResistanceDistance' ? 1 : -1) / 109) * 100,
    );
    const numeric = { ...near, operator: 'lte' as const, value: '1' };
    assert.equal(
      resolveScannerLevelValue(quote, numeric),
      ((field === 'trendlineResistanceDistance' ? -10 : 10) / 109) * 100,
    );
    assert.equal(
      matchesScannerFieldFilter(row({ [baseColumn]: 99 }, 109), near),
      false,
      'legacy rows use the base level',
    );
    assert.equal(
      matchesScannerFieldFilter(row({ [baseColumn]: 110 }, 109), near),
      true,
      'legacy near rows retain their behavior',
    );
    assert.equal(
      matchesScannerFieldFilter(row({ [baseColumn]: 110, [firstCandidate]: NaN }, 109), near),
      false,
      'invalid candidates cannot fall through to a stale base level',
    );
    const wrongGeometry = scannerTrendlineCandidateColumn(field, '1D', custom, 0);
    assert.equal(matchesScannerFieldFilter(row({ [wrongGeometry]: 110 }, 109), near), false);
  }
});
