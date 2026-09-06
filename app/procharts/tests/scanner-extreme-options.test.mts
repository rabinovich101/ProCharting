import assert from 'node:assert/strict';
import test from 'node:test';

import {
  EXTREME_CONDITIONS,
  EXTREME_UNITS,
  extremeDraftError,
  extremeDraftFromFilter,
  extremeFilterFromDraft,
  extremeFilterSummary,
  extremePeriodText,
  isUnavailableExtremeDirection,
  type ScannerExtremeDraft,
} from '../features/scanner/lib/scanner-extreme-editor.ts';
import {
  DEFAULT_SCANNER_FILTERS,
  SCANNER_DEFAULT_EXTREME_PERIOD,
  SCANNER_EXTREME_DISTANCE_FIELDS,
  SCANNER_EXTREME_PERIOD_LIMITS,
  SCANNER_EXTREME_PERIODS,
  applyScannerQuery,
  collectScannerCustomExtremePeriods,
  isScannerExtremePeriod,
  isScannerFieldFilter,
  isScannerFieldFilterActive,
  matchesScannerFieldFilter,
  normalizeScannerFieldFilters,
  parseScannerExtremePeriod,
  parseScannerPresetDefinition,
  parseScannerSearchParams,
  resolveScannerExtremeDistance,
  scannerExtremeColumn,
  scannerExtremePeriodOf,
  scannerExtremeWindowStart,
  serializeScannerPresetDefinition,
  type ScannerExtremeDistanceField,
  type ScannerExtremePeriod,
  type ScannerFieldFilter,
  type ScannerRow,
} from '../../../packages/scanner-core/src/query.ts';

const operators = ['lt', 'lte', 'eq', 'gte', 'gt', 'between'] as const;
const periods: readonly ScannerExtremePeriod[] = [
  '52W',
  '1M',
  '3M',
  '6M',
  'All',
  '1D',
  '2D',
  '3650D',
  '1W',
  '50W',
  '520W',
  '2M',
  '120M',
  '1Y',
  '2Y',
  '10Y',
];

// The inclusive range is $10..$100 for every window. Expected percentages below are
// literal reference calculations, independent of the implementation being tested.
const prices = [10, 12.5, 20, 33.3, 50, 66.7, 90, 99.9, 100];
const expectedDistances: Record<ScannerExtremeDistanceField, readonly number[]> = {
  percentOfHigh: [10, 12.5, 20, 33.3, 50, 66.7, 90, 99.9, 100],
  percentOffHigh: [90, 87.5, 80, 66.7, 50, 33.3, 10, 0.1, 0],
  percentAboveHigh: [-90, -87.5, -80, -66.7, -50, -33.3, -10, -0.1, 0],
  percentAboveLow: [0, 25, 100, 233, 400, 567, 800, 899, 900],
  percentBelowLow: [0, -25, -100, -233, -400, -567, -800, -899, -900],
  percentOfLow: [100, 125, 200, 333, 500, 667, 900, 999, 1000],
};

const makeRow = (price: number, index = 0): ScannerRow => ({
  id: `stocks:EXT${index}`,
  symbol: `EXT${index}`,
  name: 'Extreme reference fixture',
  assetGroup: 'stocks',
  venue: 'stocks',
  market: 'NASDAQ',
  currency: 'USD',
  price,
  asOf: Date.UTC(2026, 8, 4),
  open: price,
  high: Math.min(100, price + 1),
  low: Math.max(10, price - 1),
  change: 0,
  changePercent: 0,
  volume: 1_000,
  quoteVolume: price * 1_000,
  technicals: Object.fromEntries(
    periods.flatMap((period) => [
      [`High.${period}`, 100],
      [`Low.${period}`, 10],
    ]),
  ),
});
const rows = prices.map(makeRow);

const referenceCompare = (
  reading: number,
  operator: (typeof operators)[number],
  from: number,
  to: number,
): boolean => {
  switch (operator) {
    case 'lt':
      return reading < from;
    case 'lte':
      return reading <= from;
    case 'eq':
      return reading === from;
    case 'gte':
      return reading >= from;
    case 'gt':
      return reading > from;
    case 'between':
      return reading >= from && reading <= to;
  }
};

test('the editor exposes every supported comparator and calendar unit', () => {
  assert.deepEqual(
    EXTREME_CONDITIONS.map(({ value }) => value),
    operators,
  );
  assert.deepEqual(
    EXTREME_UNITS.map(({ value }) => value),
    ['D', 'W', 'M', 'Y'],
  );
  assert.deepEqual(SCANNER_EXTREME_PERIODS, ['52W', '1M', '3M', '6M', 'All']);
  assert.deepEqual(SCANNER_EXTREME_PERIOD_LIMITS, { D: 3650, W: 520, M: 120, Y: 10 });
});

test('every permitted period count is valid for high and low filters, including each endpoint', () => {
  for (const { value: unit } of EXTREME_UNITS) {
    for (let count = 1; count <= SCANNER_EXTREME_PERIOD_LIMITS[unit]; count += 1) {
      const period = `${count}${unit}`;
      assert.deepEqual(parseScannerExtremePeriod(period), { count, unit });
      for (const field of ['newHigh', 'newLow'] as const) {
        assert.equal(isScannerFieldFilter({ field, operator: 'is', value: period }), true, period);
      }
      for (const field of ['percentOffHigh', 'percentAboveLow'] as const) {
        const draft: ScannerExtremeDraft = {
          field,
          periodCount: String(count),
          periodUnit: unit,
          operator: 'lte',
          value: '5',
          valueTo: '',
        };
        assert.equal(extremeDraftError(draft), '', period);
        assert.equal(extremeFilterFromDraft(draft)?.length, period);
      }
    }
  }
});

test('calendar lookbacks preserve UTC time and clamp month ends and leap years', () => {
  const cases = [
    ['2026-09-04T13:30:45.123Z', '1D', '2026-09-03T13:30:45.123Z'],
    ['2026-09-04T13:30:45.123Z', '1W', '2026-08-28T13:30:45.123Z'],
    ['2026-09-04T13:30:45.123Z', '52W', '2025-09-05T13:30:45.123Z'],
    ['2026-03-31T13:30:45.123Z', '1M', '2026-02-28T13:30:45.123Z'],
    ['2024-03-31T13:30:45.123Z', '1M', '2024-02-29T13:30:45.123Z'],
    ['2026-05-31T13:30:45.123Z', '3M', '2026-02-28T13:30:45.123Z'],
    ['2026-08-31T13:30:45.123Z', '6M', '2026-02-28T13:30:45.123Z'],
    ['2024-02-29T13:30:45.123Z', '1Y', '2023-02-28T13:30:45.123Z'],
    ['2024-02-29T13:30:45.123Z', '4Y', '2020-02-29T13:30:45.123Z'],
    ['2026-09-04T13:30:45.123Z', '3650D', '2016-09-06T13:30:45.123Z'],
    ['2026-09-04T13:30:45.123Z', '520W', '2016-09-16T13:30:45.123Z'],
    ['2026-09-04T13:30:45.123Z', '120M', '2016-09-04T13:30:45.123Z'],
    ['2026-09-04T13:30:45.123Z', '10Y', '2016-09-04T13:30:45.123Z'],
  ] as const;
  for (const [asOf, period, start] of cases) {
    assert.equal(scannerExtremeWindowStart(Date.parse(asOf), period), Date.parse(start), period);
  }
  assert.equal(scannerExtremeWindowStart(Date.now(), 'All'), null);
  assert.equal(scannerExtremeWindowStart(Number.NaN, '1D'), null);
  assert.equal(scannerExtremeWindowStart(Number.POSITIVE_INFINITY, '1M'), null);
});

for (const period of periods) {
  test(`${period}: every distance direction and comparator agrees with reference percentages`, () => {
    for (const field of SCANNER_EXTREME_DISTANCE_FIELDS) {
      const thresholds =
        field === 'percentOffHigh' || field === 'percentBelowLow'
          ? [0, 0.1, 10, 33.3, 50, 66.7, 80, 100]
          : [0, 0.1, 10, 33.3, 50, 66.7, 80, 100, 233, 400, 900, 1000];
      for (const operator of operators) {
        for (const [boundIndex, from] of thresholds.entries()) {
          const to = thresholds[Math.min(boundIndex + 1, thresholds.length - 1)]!;
          const filter: ScannerFieldFilter = {
            field,
            operator,
            value: String(from),
            length: period,
            ...(operator === 'between' ? { valueTo: String(to) } : {}),
          };
          assert.equal(isScannerFieldFilter(filter), true, JSON.stringify(filter));
          assert.equal(isScannerFieldFilterActive(filter), true);
          for (const [index, row] of rows.entries()) {
            const expected = expectedDistances[field][index]!;
            const reading = resolveScannerExtremeDistance(row, filter);
            assert.ok(reading !== undefined && Math.abs(reading - expected) < 1e-10);
            assert.equal(
              matchesScannerFieldFilter(row, filter),
              referenceCompare(expected, operator, from, to),
              `${field} ${period} ${operator} ${from}..${to}, price ${row.price}`,
            );
          }
        }
      }
    }
  });

  test(`${period}: new-high and new-low events use the daily wick rather than the close`, () => {
    const highFilter: ScannerFieldFilter = { field: 'newHigh', operator: 'is', value: period };
    const lowFilter: ScannerFieldFilter = { field: 'newLow', operator: 'is', value: period };
    assert.equal(matchesScannerFieldFilter({ ...makeRow(50), high: 100 }, highFilter), true);
    assert.equal(matchesScannerFieldFilter({ ...makeRow(50), low: 10 }, lowFilter), true);
    assert.equal(matchesScannerFieldFilter(makeRow(50), highFilter), false);
    assert.equal(matchesScannerFieldFilter(makeRow(50), lowFilter), false);
    assert.equal(matchesScannerFieldFilter({ ...makeRow(50), high: 99.999 }, highFilter), false);
    assert.equal(matchesScannerFieldFilter({ ...makeRow(50), low: 10.001 }, lowFilter), false);
  });
}

test('decimal percentage boundaries include exact endpoints and exclude nearby prices', () => {
  for (const field of ['percentOffHigh', 'percentAboveLow'] as const) {
    const filter: ScannerFieldFilter = {
      field,
      operator: 'between',
      value: '30',
      valueTo: '35',
      length: '1D',
    };
    const reference = field === 'percentOffHigh' ? 120 : 72;
    const entries =
      field === 'percentOffHigh'
        ? [
            [78, true],
            [84, true],
            [77.999, false],
            [84.001, false],
          ]
        : [
            [93.6, true],
            [97.2, true],
            [93.599, false],
            [97.201, false],
          ];
    for (const entry of entries) {
      const [price, expected] = entry as [number, boolean];
      const row = {
        ...makeRow(price),
        high: 120,
        technicals: { 'High.1D': field === 'percentOffHigh' ? reference : 120, 'Low.1D': 72 },
      };
      assert.equal(matchesScannerFieldFilter(row, filter), expected, `${field} ${price}`);
    }
  }
});

test('each period reads its own stored level and never falls back to another window', () => {
  const row = {
    ...makeRow(100),
    high: 100,
    low: 100,
    // Solve each reference price from a different known percentage. A hardcoded 52W
    // lookup must fail even when the other requested windows also have valid data.
    technicals: Object.fromEntries(
      periods.flatMap((period, index) => [
        [`High.${period}`, 10_000 / (100 - (index + 1))],
        [`Low.${period}`, 10_000 / (100 + (index + 1))],
      ]),
    ),
  };
  for (const [index, period] of periods.entries()) {
    for (const field of ['percentOffHigh', 'percentAboveLow'] as const) {
      const filter: ScannerFieldFilter = {
        field,
        operator: 'eq',
        value: String(index + 1),
        length: period,
      };
      assert.equal(matchesScannerFieldFilter(row, filter), true, `${field} ${period}`);
      assert.equal(matchesScannerFieldFilter(row, { ...filter, value: String(index + 2) }), false);
      const technicals = { ...row.technicals };
      delete technicals[`${field === 'percentOffHigh' ? 'High' : 'Low'}.${period}`];
      assert.equal(matchesScannerFieldFilter({ ...row, technicals }, filter), false);
    }
  }
});

test('missing and invalid levels or prices never match an active distance filter', () => {
  for (const period of periods) {
    for (const field of SCANNER_EXTREME_DISTANCE_FIELDS) {
      for (const operator of operators) {
        const filter: ScannerFieldFilter = {
          field,
          operator,
          value: '0',
          length: period,
          ...(operator === 'between' ? { valueTo: '100' } : {}),
        };
        for (const level of [undefined, 0, -1, Number.NaN, Infinity, -Infinity]) {
          const row = {
            ...makeRow(50),
            technicals:
              level === undefined ? {} : { [`High.${period}`]: level, [`Low.${period}`]: level },
          };
          assert.equal(resolveScannerExtremeDistance(row, filter), undefined);
          assert.equal(
            matchesScannerFieldFilter(row, filter),
            false,
            `${field} ${period} ${level}`,
          );
        }
        for (const price of [0, -1, Number.NaN, Infinity, -Infinity]) {
          const row = { ...makeRow(50), price };
          assert.equal(matchesScannerFieldFilter(row, filter), false, `${field} invalid price`);
        }
      }
    }
    for (const field of ['newHigh', 'newLow'] as const) {
      const filter: ScannerFieldFilter = { field, operator: 'is', value: period };
      for (const level of [undefined, 0, -1, Number.NaN, Infinity, -Infinity]) {
        const row = {
          ...makeRow(50),
          technicals:
            level === undefined ? {} : { [`High.${period}`]: level, [`Low.${period}`]: level },
        };
        assert.equal(matchesScannerFieldFilter(row, filter), false, `${field} invalid level`);
      }
      for (const wick of [0, -1, Number.NaN, Infinity, -Infinity]) {
        const row = { ...makeRow(50), [field === 'newHigh' ? 'high' : 'low']: wick };
        assert.equal(matchesScannerFieldFilter(row, filter), false, `${field} invalid wick`);
      }
    }
  }
});

test('omitted distance periods consistently default to 52 weeks and custom requests deduplicate', () => {
  assert.equal(SCANNER_DEFAULT_EXTREME_PERIOD, '52W');
  assert.equal(extremePeriodText(undefined), '52 weeks');
  assert.equal(extremePeriodText('All'), 'All Time');
  for (const field of SCANNER_EXTREME_DISTANCE_FIELDS) {
    const filter: ScannerFieldFilter = { field, operator: 'lte', value: '10' };
    assert.equal(scannerExtremePeriodOf(filter), '52W');
    const draft = extremeDraftFromFilter(filter);
    assert.equal(draft.periodCount, '52');
    assert.equal(draft.periodUnit, 'W');
    for (const row of rows) {
      assert.equal(
        matchesScannerFieldFilter(row, filter),
        matchesScannerFieldFilter(row, { ...filter, length: '52W' }),
      );
    }
  }
  const filters = periods.flatMap((period): ScannerFieldFilter[] => [
    { field: 'newHigh', operator: 'is', value: period },
    { field: 'newLow', operator: 'is', value: period },
    { field: 'percentOffHigh', operator: 'lte', value: '5', length: period },
  ]);
  assert.deepEqual(collectScannerCustomExtremePeriods(filters), periods.slice(5));
  assert.equal(scannerExtremeColumn('high', '1D'), 'High.1D');
  assert.equal(scannerExtremeColumn('low', 'All'), 'Low.All');
});

test('invalid period and percentage inputs cannot be applied or admitted by the API', () => {
  for (const period of [
    '',
    '0D',
    '-1W',
    '1.5M',
    '01Y',
    '1d',
    '1 W',
    ' 1D',
    '1D ',
    '3651D',
    '521W',
    '121M',
    '11Y',
    'NaNW',
  ]) {
    assert.equal(isScannerExtremePeriod(period), false, period);
    assert.equal(isScannerFieldFilter({ field: 'newHigh', operator: 'is', value: period }), false);
    assert.equal(isScannerFieldFilter({ field: 'newLow', operator: 'is', value: period }), false);
    assert.equal(
      isScannerFieldFilter({
        field: 'percentOffHigh',
        operator: 'lte',
        value: '5',
        length: period,
      }),
      false,
    );
  }
  for (const field of ['percentOffHigh', 'percentAboveLow'] as const) {
    const base: ScannerExtremeDraft = {
      field,
      periodCount: '1',
      periodUnit: 'D',
      operator: 'between',
      value: '1',
      valueTo: '5',
    };
    for (const invalid of [
      { value: '' },
      { value: 'NaN' },
      { value: 'Infinity' },
      { value: '-1' },
      { valueTo: '' },
      { valueTo: 'Infinity' },
      { valueTo: '-1' },
      { value: '6' },
      { periodCount: '0' },
      { periodCount: '1.5' },
      { periodCount: '3651' },
    ]) {
      const draft = { ...base, ...invalid };
      assert.equal(extremeFilterFromDraft(draft), null, JSON.stringify(draft));
      assert.notEqual(extremeDraftError(draft), '');
    }
  }
  const above: ScannerExtremeDraft = {
    field: 'percentAboveLow',
    periodCount: '1',
    periodUnit: 'D',
    operator: 'lte',
    value: '101',
    valueTo: '',
  };
  assert.ok(extremeFilterFromDraft(above), 'a price may be more than 100% above a positive low');
  assert.equal(extremeFilterFromDraft({ ...above, field: 'percentOffHigh' }), null);
  assert.ok(extremeFilterFromDraft({ ...above, field: 'percentOffHigh', value: '100' }));
});

test('impossible directions remain readable in saved screens but cannot be reapplied by the editor', () => {
  for (const field of ['percentAboveHigh', 'percentBelowLow'] as const) {
    const filter: ScannerFieldFilter = { field, operator: 'gt', value: '1', length: '1D' };
    assert.equal(isScannerFieldFilter(filter), true, 'saved/API filters keep their signed meaning');
    const draft = extremeDraftFromFilter(filter);
    assert.equal(isUnavailableExtremeDirection(draft.field), true);
    assert.equal(extremeFilterFromDraft(draft), null);
    assert.match(extremeDraftError(draft), /current|daily|candle/i);
    for (const row of rows) assert.equal(matchesScannerFieldFilter(row, filter), false);
  }
  for (const field of [
    'percentOffHigh',
    'percentAboveLow',
    'percentOfHigh',
    'percentOfLow',
  ] as const) {
    assert.equal(isUnavailableExtremeDirection(field), false);
  }
});

test('legacy price ratios preserve reference result sets and persistence when edited on supported sides', () => {
  for (const field of ['percentOfHigh', 'percentOfLow'] as const) {
    for (const operator of operators) {
      for (const [from, to] of [
        [80, 90],
        [95, 105],
        [100, 120],
        [120, 150],
      ]) {
        const original: ScannerFieldFilter = {
          field,
          operator,
          value: String(from),
          length: '52W',
          ...(operator === 'between' ? { valueTo: String(to) } : {}),
        };
        const untouched = JSON.stringify(original);
        const draft = extremeDraftFromFilter(original);
        const converted = extremeFilterFromDraft(draft);
        assert.equal(JSON.stringify(original), untouched);
        if (isUnavailableExtremeDirection(draft.field)) {
          assert.equal(converted, null);
          assert.notEqual(extremeDraftError(draft), '');
          continue;
        }
        assert.ok(converted, `${field} ${operator} ${from}..${to}`);
        for (const [index, row] of rows.entries()) {
          const expected = referenceCompare(expectedDistances[field][index]!, operator, from!, to!);
          assert.equal(matchesScannerFieldFilter(row, original), expected);
          assert.equal(matchesScannerFieldFilter(row, converted), expected);
        }
        const saved = serializeScannerPresetDefinition({
          id: 'test',
          name: 'Saved extremes',
          createdAt: 1,
          updatedAt: 1,
          tableView: 'custom',
          filters: { ...DEFAULT_SCANNER_FILTERS, fieldFilters: [original, converted] },
        });
        assert.deepEqual(parseScannerPresetDefinition(JSON.parse(JSON.stringify(saved))), saved);
      }
    }
  }
});

test('ratio-to-offset conversion reverses below-bound operators and swaps range endpoints', () => {
  assert.deepEqual(
    extremeFilterFromDraft(
      extremeDraftFromFilter({
        field: 'percentOfHigh',
        operator: 'gte',
        value: '95',
        length: '1M',
      }),
    ),
    { field: 'percentOffHigh', operator: 'lte', value: '5', length: '1M' },
  );
  assert.deepEqual(
    extremeFilterFromDraft(
      extremeDraftFromFilter({
        field: 'percentOfHigh',
        operator: 'between',
        value: '80',
        valueTo: '90',
        length: '1M',
      }),
    ),
    { field: 'percentOffHigh', operator: 'between', value: '10', valueTo: '20', length: '1M' },
  );
  assert.deepEqual(
    extremeFilterFromDraft(
      extremeDraftFromFilter({
        field: 'percentOfLow',
        operator: 'between',
        value: '110',
        valueTo: '120',
        length: 'All',
      }),
    ),
    { field: 'percentAboveLow', operator: 'between', value: '10', valueTo: '20', length: 'All' },
  );
  for (const field of ['percentOfHigh', 'percentOfLow'] as const) {
    const filter: ScannerFieldFilter = {
      field,
      operator: 'between',
      value: '95',
      valueTo: '105',
      length: '1D',
    };
    assert.deepEqual(extremeFilterFromDraft(extremeDraftFromFilter(filter)), filter);
  }
  assert.equal(
    extremeFilterSummary({ field: 'percentOffHigh', operator: 'lte', value: '5', length: '1D' }),
    'New high · 1 day · ≤5% below',
  );
  assert.equal(
    extremeFilterSummary({
      field: 'percentAboveLow',
      operator: 'between',
      value: '10',
      valueTo: '20',
      length: 'All',
    }),
    'New low · All Time · 10–20% above',
  );
});

test('saved zero offsets and 100% high ratios stay editable without changing their comparisons', () => {
  const reverse = {
    lt: 'gt',
    lte: 'gte',
    eq: 'eq',
    gte: 'lte',
    gt: 'lt',
    between: 'between',
  } as const;
  for (const field of ['percentAboveHigh', 'percentBelowLow', 'percentOfHigh'] as const) {
    const boundary = field === 'percentOfHigh' ? 100 : 0;
    const supported = field === 'percentBelowLow' ? 'percentAboveLow' : 'percentOffHigh';
    for (const operator of operators) {
      const original: ScannerFieldFilter = {
        field,
        operator,
        value: String(boundary),
        length: '1D',
        ...(operator === 'between' ? { valueTo: String(boundary) } : {}),
      };
      const draft = extremeDraftFromFilter(original);
      assert.equal(draft.field, supported);
      assert.equal(draft.operator, reverse[operator]);
      assert.equal(extremeDraftError(draft), '');
      const converted = extremeFilterFromDraft(draft);
      assert.ok(converted);
      // Deliberately include prices beyond the stored range: migration must preserve
      // signed comparisons even if an old snapshot's close and extreme disagree.
      for (const price of [1, 9.99, 10, 10.01, 99.99, 100, 100.01, 101, 150]) {
        const row = { ...makeRow(50), price };
        const reading =
          field === 'percentBelowLow'
            ? 100 - price * 10
            : field === 'percentAboveHigh'
              ? price - 100
              : price;
        const expected = referenceCompare(reading, operator, boundary, boundary);
        assert.equal(matchesScannerFieldFilter(row, original), expected);
        assert.equal(
          matchesScannerFieldFilter(row, converted),
          expected,
          `${field} ${operator} ${price}`,
        );
      }
    }
  }
  for (const field of ['percentAboveHigh', 'percentBelowLow'] as const) {
    const draft = extremeDraftFromFilter({
      field,
      operator: 'between',
      value: '0',
      valueTo: '1',
      length: '1D',
    });
    assert.equal(draft.field, field, 'a positive upper bound is not an equivalent zero boundary');
    assert.equal(extremeFilterFromDraft(draft), null);
  }
});

test('URL, filter identity, full-universe filtering, and pagination retain both percentage bounds', () => {
  const lower: ScannerFieldFilter = {
    field: 'percentOffHigh',
    operator: 'gte',
    value: '10',
    length: '1D',
  };
  const upper: ScannerFieldFilter = {
    field: 'percentOffHigh',
    operator: 'lte',
    value: '50',
    length: '1D',
  };
  assert.deepEqual(normalizeScannerFieldFilters([lower, upper, { ...lower, value: '10.0' }]), [
    lower,
    upper,
  ]);
  const query = parseScannerSearchParams(
    new URLSearchParams({
      filters: JSON.stringify([lower, upper]),
      sort: 'symbol',
      direction: 'asc',
    }),
  );
  assert.deepEqual(query.fieldFilters, [lower, upper]);
  const result = applyScannerQuery(rows, { ...query, offset: 1, limit: 1 });
  assert.equal(result.total, 3);
  assert.deepEqual(
    result.rows.map(({ price }) => price),
    [66.7],
  );
});
