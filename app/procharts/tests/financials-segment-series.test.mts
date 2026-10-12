import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { TradingViewSegmentBreakdown } from '../../../packages/scanner-core/src/financials/document.ts';
import { readQuoteSegmentsState } from '../features/financials/lib/quote-document.ts';
import {
  readChartedSegments,
  resolveSeriesColorVar,
  SEGMENT_SERIES_COLOR_COUNT,
} from '../features/financials/lib/segment-series.ts';
import { loadReadyFixture } from './fixtures/financials/financials-fixtures.mts';

const readFixtureSegments = (name: string, side: 'bySource' | 'byCountry') => {
  const state = readQuoteSegmentsState(loadReadyFixture(name), 'ready', false);
  assert.equal(state.status, 'ready', name);
  if (state.status !== 'ready') throw new Error(`${name} has no segments`);
  return state.block.segments[side];
};

describe('resolveSeriesColorVar', () => {
  test("TradingView's 19-colour cycle: series 1 to 19, then it wraps", () => {
    assert.equal(SEGMENT_SERIES_COLOR_COUNT, 19);
    const tokens = Array.from({ length: 40 }, (_, index) => resolveSeriesColorVar(index + 1));
    assert.deepEqual(
      tokens.slice(0, 19),
      Array.from({ length: 19 }, (_, index) => `--viz-series-${index + 1}`),
    );
    assert.equal(tokens[19], '--viz-series-1', 'series 20');
    assert.equal(tokens[37], '--viz-series-19', 'series 38');
    assert.equal(tokens[38], '--viz-series-1', 'series 39');
    assert.equal(new Set(tokens).size, 19);
  });
});

describe('readChartedSegments', () => {
  const breakdown: TradingViewSegmentBreakdown = {
    status: 'ok',
    periods: ['2023', '2024', '2025'],
    series: [
      { label: 'Products', values: [10, 12, 15] },
      // Negative in the newer years, positive in 2023: kept, with the negatives as null.
      { label: 'Corporate', values: [2, -1, -3] },
      { label: 'Eliminations', values: [-5, null, -7] },
      { label: 'Zero', values: [null, 0, null] },
      { label: 'Gone', values: [null, null, null] },
    ],
  };

  test('negatives read as null, labels never >= 0 are dropped, the order is kept', () => {
    const before = structuredClone(breakdown);
    assert.deepEqual(readChartedSegments(breakdown), {
      periods: ['2023', '2024', '2025'],
      series: [
        { label: 'Products', values: [10, 12, 15] },
        { label: 'Corporate', values: [2, null, null] },
        // Zero is a value.
        { label: 'Zero', values: [null, 0, null] },
      ],
    });
    assert.deepEqual(breakdown, before, 'the stored breakdown is not changed');
  });

  test('a breakdown without series charts nothing', () => {
    assert.deepEqual(readChartedSegments({ status: 'absent', periods: [], series: [] }), {
      periods: [],
      series: [],
    });
  });

  test("the committed fixtures chart TradingView's legends", () => {
    // JPM: Reconciling Items is negative but in 2012, so it stays 8th with only 2012 drawn.
    const jpm = readChartedSegments(readFixtureSegments('jpm', 'bySource'));
    assert.equal(jpm.series.length, 12);
    const reconciling = jpm.series[7];
    assert.equal(reconciling.label, 'Reconciling Items');
    assert.deepEqual(
      reconciling.values.flatMap((value, index) => (value === null ? [] : [jpm.periods[index]])),
      ['2012'],
    );
    // TSM By country: "Adjustments & Elimination" is negative every year: 9 stored, 8 charted.
    const stored = readFixtureSegments('tsm', 'byCountry');
    const tsm = readChartedSegments(stored);
    assert.equal(stored.series.length, 9);
    assert.deepEqual(
      tsm.series.map((series) => series.label),
      [
        'United States',
        'China',
        'Taiwan',
        'Japan',
        'Europe, Middle East and Africa',
        'Other',
        'Asia',
        'North America & Others',
      ],
    );
    // AAOI: nothing negative, so nothing changes.
    const aaoi = readFixtureSegments('aaoi', 'bySource');
    assert.deepEqual(readChartedSegments(aaoi), { periods: aaoi.periods, series: aaoi.series });
  });
});
