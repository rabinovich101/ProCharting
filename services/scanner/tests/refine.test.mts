import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import {
  DEFAULT_SCANNER_FILTERS,
  type ScannerQuery,
  type ScannerRow,
} from '../../../packages/scanner-core/src/index.ts';
import { clearScannerRefineCache, refineScannerRows, RefineLimitError } from '../src/refine.ts';

const OPTIONS = {
  venue: 'stocks' as const,
  maintainedIntervals: ['1d', '1w', '1h'],
  concurrency: 4,
  maxCandidates: 2_000,
};

const row = (symbol: string, quoteVolume: number): ScannerRow =>
  ({
    id: `stocks:${symbol}`,
    symbol,
    name: symbol,
    assetGroup: 'stocks',
    venue: 'NASDAQ',
    price: 100,
    changePercent: 0,
    volume: 1_000,
    quoteVolume,
    technicals: {},
  }) as ScannerRow;

/** Candles only need to exist for the geometry to run; their values are not asserted. */
const candleRows = (symbols: readonly string[], bars: number) =>
  symbols.flatMap((symbol) =>
    Array.from({ length: bars }, (_unused, index) => ({
      symbol,
      time: Date.UTC(2020, 0, 1) + index * 86_400_000,
      open: 100,
      high: 101,
      low: 99,
      close: 100 + (index % 7) - 3,
      volume: 1_000,
    })),
  );

let candleReads: number;

const fakeDb = (bars = 400) =>
  ({
    query: async (_text: string, params: unknown[] = []) => {
      candleReads += 1;
      const symbols = params[1] as string[];
      return { rows: candleRows(symbols, bars) };
    },
  }) as never;

const query = (overrides: Partial<ScannerQuery> = {}): ScannerQuery => ({
  ...DEFAULT_SCANNER_FILTERS,
  offset: 0,
  limit: 0,
  ...overrides,
});

/** A pivot S/R condition: cheap per symbol, so the budget should barely restrict it. */
const pivotQuery = () =>
  query({
    fieldFilters: [
      { field: 'srSupportDistance', operator: 'between', value: '-5', valueTo: '5', timeframe: '1D' },
    ] as never,
  });

/** A trend-line condition: ~70x the per-symbol cost, so the budget should restrict it sharply. */
const trendlineQuery = () =>
  query({
    fieldFilters: [
      {
        field: 'trendlineSupportDistance',
        operator: 'between',
        value: '-5',
        valueTo: '5',
        timeframe: '1D',
      },
    ] as never,
  });

beforeEach(() => {
  clearScannerRefineCache();
  candleReads = 0;
});

test('a query naming no rebuilt condition reports complete coverage and reads no history', async () => {
  const result = await refineScannerRows(
    fakeDb(),
    [row('AAPL', 100), row('MSFT', 50)],
    query(),
    OPTIONS,
  );

  assert.deepEqual(result.coverage, { candidates: 0, evaluated: 0, complete: true });
  assert.equal(candleReads, 0, 'no candle read is issued when nothing has to be rebuilt');
  assert.equal(result.warnings.length, 0);
});

test('a cheap condition is not truncated at the old flat 600', async () => {
  // The point of budgeting in time rather than in symbols: pivot S/R costs ~0.05ms/symbol, so
  // capping it at 600 hid most of the market to save a few hundredths of a second.
  const rows = Array.from({ length: 1_500 }, (_unused, index) => row(`S${index}`, 1_000_000 - index));
  const result = await refineScannerRows(fakeDb(), rows, pivotQuery(), OPTIONS);

  assert.equal(result.coverage.candidates, 1_500);
  assert.equal(result.coverage.evaluated, 1_500, 'every candidate is resolved');
  assert.equal(result.coverage.complete, true);
  assert.equal(result.warnings.length, 0, 'so no truncation warning is raised');
});

test('an expensive condition is truncated, and says so with both numbers', async () => {
  const rows = Array.from({ length: 1_500 }, (_unused, index) => row(`S${index}`, 1_000_000 - index));
  const result = await refineScannerRows(fakeDb(800), rows, trendlineQuery(), OPTIONS);

  assert.equal(result.coverage.candidates, 1_500);
  assert.ok(
    result.coverage.evaluated < 1_500,
    'trend lines cost enough per symbol to exhaust the latency budget',
  );
  assert.equal(result.coverage.complete, false);
  const warning = result.warnings.find((entry) => entry.includes('most-traded'));
  assert.ok(warning, 'the shortfall is reported');
  assert.ok(
    warning.includes(result.coverage.evaluated.toLocaleString('en-US')) && warning.includes('1,500'),
    'and carries how many were searched out of how many there were',
  );
});

test('truncation keeps the most-traded candidates, which is what the warning claims', async () => {
  const rows = Array.from({ length: 1_500 }, (_unused, index) => row(`S${index}`, index));
  const result = await refineScannerRows(fakeDb(800), rows, trendlineQuery(), OPTIONS);

  assert.equal(result.coverage.complete, false);
  const floor = 1_500 - result.coverage.evaluated;
  assert.ok(
    result.rows.every((entry) => entry.quoteVolume >= floor),
    'the survivors are the top of the traded-value ordering',
  );
});

test('the export ceiling is the configured one, not a hardcoded constant', async () => {
  const rows = Array.from({ length: 40 }, (_unused, index) => row(`S${index}`, 1_000 - index));
  await assert.rejects(
    () =>
      refineScannerRows(fakeDb(), rows, pivotQuery(), {
        ...OPTIONS,
        complete: true,
        maxCandidates: 25,
      }),
    (error: unknown) => error instanceof RefineLimitError && error.message.includes('25'),
    'a strict scan refuses above the configured ceiling rather than under-reporting',
  );
});
