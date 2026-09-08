import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { aggregateSupportResistanceCandles } from '../../../packages/scanner-core/src/multi-timeframe-support-resistance.ts';

import {
  DEFAULT_SCANNER_FILTERS,
  applyScannerQuery,
  collectScannerMultiTimeframeLevelRequests,
  isScannerFieldFilter,
  resolveScannerLevelValue,
  scannerFilterIdentity,
  scannerLevelSort,
  scannerMultiTimeframeLevelColumn,
  scannerMultiTimeframeLevelValues,
  stripScannerLocalFilters,
  type Candle,
  type ScannerFieldFilter,
  type ScannerQuery,
  type ScannerRow,
} from '../../../packages/scanner-core/src/index.ts';
import { clearScannerRefineCache, refineScannerRows, RefineLimitError } from '../src/refine.ts';

const filter: ScannerFieldFilter = {
  field: 'srMultiTimeframeSupportDistance',
  operator: 'between',
  value: '0',
  valueTo: '1',
  length: '35',
  timeframe: '1D',
};
const query: ScannerQuery = {
  ...DEFAULT_SCANNER_FILTERS,
  fieldFilters: [filter],
  offset: 0,
  limit: 1,
};
const options = {
  venue: 'stocks' as const,
  maintainedIntervals: ['1d', '1w', '1M'],
  concurrency: 2,
  maxCandidates: 1,
};
const row = (symbol: string, price = 100, quoteVolume = 100): ScannerRow => ({
  id: `stocks:${symbol}`,
  symbol,
  name: symbol,
  assetGroup: 'stocks',
  venue: 'NASDAQ',
  price,
  change: 0,
  changePercent: 0,
  high: price,
  low: price,
  volume: 1,
  quoteVolume,
  market: 'NASDAQ',
  currency: 'USD',
});
const candles = (support = 99.5, count = 40): Candle[] =>
  Array.from({ length: count }, (_, index) => ({
    time: Date.UTC(2020, 0, 1) + index * 86_400_000,
    open: 100,
    high: 105,
    low: support,
    close: 100,
    volume: 1,
  }));
let candleRevision = 1;
beforeEach(() => {
  clearScannerRefineCache();
  candleRevision += 1;
});

const historyDb = (history: Record<string, Candle[]>, reads: unknown[][] = []) =>
  ({
    query: async (_sql: string, params: unknown[] = []) => {
      if (_sql.includes('market_candle_revisions')) return { rows: [{ revision: candleRevision }] };
      reads.push(params);
      const symbols = params[1] as string[];
      if (_sql.includes('history_complete')) {
        const timeframe = params[3] === 'week' ? '1W' : '1M';
        const limit = Number(params[2]);
        return {
          rows: symbols.flatMap((symbol) => {
            const source = aggregateSupportResistanceCandles(history[symbol] ?? [], timeframe);
            return source.slice(-limit).map((candle) => ({
              symbol,
              ...candle,
              history_complete: source.length <= limit,
            }));
          }),
        };
      }
      return {
        rows: symbols.flatMap((symbol) =>
          (history[symbol] ?? [])
            .slice(-Number(params[3]))
            .map((candle) => ({ symbol, ...candle })),
        ),
      };
    },
  }) as never;

test('SNR shares level validation, identity, collection, and signed distance semantics', () => {
  assert.equal(isScannerFieldFilter(filter), true);
  for (const timeframe of ['1D', '1W', '1M'])
    assert.equal(isScannerFieldFilter({ ...filter, timeframe }), true);
  for (const timeframe of ['60', '1', 'D'])
    assert.equal(isScannerFieldFilter({ ...filter, timeframe }), false);
  for (const length of ['0', '-1', '1.5', '501', 'bad'])
    assert.equal(isScannerFieldFilter({ ...filter, length }), false);
  assert.equal(isScannerFieldFilter({ ...filter, length: '500' }), true);
  assert.equal(isScannerFieldFilter({ ...filter, length2: '34' }), false);
  assert.deepEqual(
    collectScannerMultiTimeframeLevelRequests([
      filter,
      { ...filter, field: 'srMultiTimeframeResistanceDistance' },
    ]),
    [{ period: 35, timeframe: '1D' }],
  );
  assert.deepEqual(stripScannerLocalFilters([filter]), []);
  assert.notEqual(
    scannerFilterIdentity(filter),
    scannerFilterIdentity({ ...filter, length: '36' }),
  );
  assert.notEqual(
    scannerFilterIdentity(filter),
    scannerFilterIdentity({ ...filter, timeframe: '1W' }),
  );
  const supportKey = scannerMultiTimeframeLevelColumn(
    filter.field as 'srMultiTimeframeSupportDistance',
    35,
  );
  assert.equal(
    resolveScannerLevelValue({ ...row('TEST'), technicals: { [supportKey]: 99.5 } }, filter),
    0.5,
  );
  assert.equal(
    resolveScannerLevelValue({ ...row('TEST'), technicals: { [supportKey]: 100.5 } }, filter),
    -0.5,
  );
  const resistance: ScannerFieldFilter = { ...filter, field: 'srMultiTimeframeResistanceDistance' };
  const resistanceKey = scannerMultiTimeframeLevelColumn('srMultiTimeframeResistanceDistance', 35);
  assert.equal(
    resolveScannerLevelValue(
      { ...row('TEST'), technicals: { [resistanceKey]: 100.5 } },
      resistance,
    ),
    0.5,
  );
  assert.equal(
    resolveScannerLevelValue({ ...row('TEST'), technicals: { [resistanceKey]: 99.5 } }, resistance),
    -0.5,
  );
  assert.equal(resolveScannerLevelValue(row('MISSING'), filter), undefined);
});

test('SNR reads complete history, retaining an event older than 5000 bars and accepting young listings', async () => {
  const history = candles(90, 6_001).map((candle, index) => ({
    ...candle,
    high: 10_000 - index,
    low: 9_999 - index,
  }));
  const reads: unknown[][] = [];
  const resistance: ScannerFieldFilter = { ...filter, field: 'srMultiTimeframeResistanceDistance' };
  const result = await refineScannerRows(
    historyDb({ OLD: history, IPO: candles(99.5, 1) }, reads),
    [row('OLD'), row('IPO')],
    { ...query, fieldFilters: [resistance] },
    options,
  );
  assert.ok(reads.length > 1, 'uncertified retained events expand the initial bounded tail');
  assert.ok(
    reads.some((params) => Number(params[3]) > 6001),
    'the ancient retained event reaches the listing origin',
  );
  const key = scannerMultiTimeframeLevelColumn('srMultiTimeframeResistanceDistance', 35);
  assert.equal(result.rows.find((entry) => entry.symbol === 'OLD')?.technicals?.[key], 10_000);
  assert.equal(result.rows.find((entry) => entry.symbol === 'IPO')?.technicals?.[key], 105);
  assert.deepEqual(result.coverage, { candidates: 2, evaluated: 2, complete: true });
});

test('all eligible stocks are evaluated before distance filtering, sorting, and pagination', async () => {
  const rows = Array.from({ length: 251 }, (_, index) =>
    row(`S${index}`, index === 0 ? 1 : 100, 1_000 - index),
  );
  const history = Object.fromEntries(
    rows.map((entry, index) => [entry.symbol, candles(index >= 249 ? 99.5 : 90)]),
  );
  const reads: unknown[][] = [];
  const scoped = {
    ...query,
    minPrice: '10',
    sort: scannerLevelSort(filter),
    direction: 'asc' as const,
    offset: 1,
  };
  const refined = await refineScannerRows(historyDb(history, reads), rows, scoped, {
    ...options,
    complete: true,
  });
  assert.deepEqual(refined.coverage, { candidates: 250, evaluated: 250, complete: true });
  assert.ok(
    reads.every((params) => !(params[1] as string[]).includes('S0')),
    'ordinary filters narrow before history reads',
  );
  assert.ok(
    reads.every((params) => (params[1] as string[]).length <= 100),
    'full histories stay in bounded symbol batches',
  );
  const result = applyScannerQuery(refined.rows, scoped);
  assert.equal(result.total, 2);
  assert.equal(result.rows.length, 1);
  assert.equal(
    result.rows[0].symbol,
    'S250',
    'the least traded match survives the cap and final page',
  );
});

test('source timeframes are queried separately and repeated support/resistance requests reuse the same history', async () => {
  const reads: unknown[][] = [];
  const filters = ['1D', '1W', '1M'].flatMap((timeframe): ScannerFieldFilter[] => [
    { ...filter, timeframe },
    { ...filter, field: 'srMultiTimeframeResistanceDistance', timeframe },
  ]);
  const result = await refineScannerRows(
    historyDb({ TEST: candles() }, reads),
    [row('TEST')],
    { ...query, fieldFilters: filters },
    options,
  );
  assert.deepEqual(
    reads.map((params) => (typeof params[3] === 'number' ? '1d' : params[3])),
    ['1d', 'week', 'month'],
  );
  assert.equal(Object.keys(result.rows[0].technicals ?? {}).length, 6);
});

test('missing history reports partial coverage interactively and fails complete jobs', async () => {
  const db = historyDb({ READY: candles() });
  const rows = [row('READY'), row('MISSING')];
  const result = await refineScannerRows(db, rows, query, options);
  assert.deepEqual(result.coverage, { candidates: 2, evaluated: 1, complete: false });
  assert.match(result.warnings.join(' '), /unavailable for 1 of 2 candidates/);
  await assert.rejects(
    () => refineScannerRows(db, rows, query, { ...options, complete: true }),
    RefineLimitError,
  );
});

test('an unmaintained SNR timeframe cannot claim complete coverage', async () => {
  const result = await refineScannerRows(
    historyDb({ TEST: candles() }),
    [row('TEST')],
    { ...query, fieldFilters: [{ ...filter, timeframe: '1M' }] },
    { ...options, maintainedIntervals: ['1w'] },
  );
  assert.deepEqual(result.coverage, { candidates: 1, evaluated: 0, complete: false });
  assert.match(result.warnings.join(' '), /1D timeframe/);
});

test('historical corrections are recomputed even when the last candle timestamp did not move', async () => {
  const history = { TEST: candles(99.5) };
  const db = historyDb(history);
  await refineScannerRows(db, [row('TEST')], query, options);
  history.TEST = candles(97);
  candleRevision += 1;
  const revised = await refineScannerRows(db, [row('TEST')], query, options);
  assert.equal(resolveScannerLevelValue(revised.rows[0], filter), 3);
  assert.deepEqual(scannerMultiTimeframeLevelValues([], { period: 35, timeframe: '1D' }), {});
});

test('concurrent pages share one custom SNR calculation and warm pages read no candle history', async () => {
  const reads: unknown[][] = [];
  const db = historyDb({ TEST: candles() }, reads);
  const rows = [row('TEST')];
  const [first, next] = await Promise.all([
    refineScannerRows(db, rows, query, options),
    refineScannerRows(db, rows, { ...query, offset: 50 }, options),
  ]);
  assert.deepEqual(first.rows, next.rows);
  assert.equal(reads.length, 1);
  await refineScannerRows(db, rows, query, options);
  assert.equal(reads.length, 1);
});

test('default SNR combined with a legacy local filter still evaluates every eligible stock', async () => {
  const rows = [row('NYSE:ABC'), row('TINY')].map((entry) => ({
    ...entry,
    technicals: { 'SNRS@34': 99.5, 'SNRR@34': 105 },
  }));
  const mixed: ScannerQuery = {
    ...query,
    fieldFilters: [
      { ...filter, length: '34' },
      { field: 'srSupportDistance', operator: 'gte', value: '0' },
    ],
  };
  const result = await refineScannerRows(
    historyDb({ 'NYSE:ABC': candles(), TINY: candles() }),
    rows,
    mixed,
    { ...options, complete: true, maxCandidates: 1 },
  );
  assert.deepEqual(result.coverage, { candidates: 2, evaluated: 2, complete: true });
});
