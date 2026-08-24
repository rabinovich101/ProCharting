import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import {
  DEFAULT_SCANNER_FILTERS,
  type ScannerQuery,
} from '../../../packages/scanner-core/src/index.ts';
import {
  clearScannerRowCache,
  runScan,
  ScanUnavailableError,
  ScanValidationError,
} from '../src/scan.ts';

const OPTIONS = {
  venue: 'stocks' as const,
  maintainedIntervals: ['1d', '1h'],
  fundamentalsStaleMs: 15 * 60_000,
  maxLimit: 500,
};

const query = (overrides: Partial<ScannerQuery> = {}): ScannerQuery => ({
  ...DEFAULT_SCANNER_FILTERS,
  offset: 0,
  limit: 50,
  ...overrides,
});

interface FakeState {
  metricsWatermark: string | null;
  metricsCount: number;
  fundamentalsWatermark: string | null;
  fundamentalsCount: number;
  fundamentalsAgeMs: number | null;
  baseRows: Array<Record<string, unknown>>;
  baseLoads: number;
}

const baseRow = (symbol: string, overrides: Record<string, unknown> = {}) => ({
  symbol,
  as_of: 1_700_000_000_000,
  close: 100,
  high: 101,
  low: 99,
  volume: 1_000,
  quote_volume: 100_000,
  metric_values: { change: 1, change_abs: 1, SMA50: 90, RSI: 55 },
  updated_at: '2026-01-01T00:00:00.000Z',
  name: symbol,
  market: 'NASDAQ',
  currency: 'USD',
  sector: 'Technology Services',
  industry: null,
  country: 'United States',
  icon_url: null,
  index_ids: ['SP:SPX'],
  earnings_next_date: null,
  earnings_date: null,
  fundamental_values: { marketCap: 1_000_000 },
  ...overrides,
});

const fakeDb = (state: FakeState) =>
  ({
    query: async (text: string) => {
      if (text.includes('metrics_watermark')) {
        return {
          rows: [
            {
              metrics_count: state.metricsCount,
              metrics_watermark: state.metricsWatermark,
              fundamentals_count: state.fundamentalsCount,
              fundamentals_watermark: state.fundamentalsWatermark,
            },
          ],
        };
      }
      if (text.includes('scanner_fundamentals as fundamentals')) {
        state.baseLoads += 1;
        return { rows: state.baseRows };
      }
      if (text.includes('last_status')) {
        return {
          rows: [
            {
              symbols: state.fundamentalsCount,
              fetched_at: state.fundamentalsWatermark,
              age_ms: state.fundamentalsAgeMs,
              last_status: 'succeeded',
              last_error: null,
            },
          ],
        };
      }
      return { rows: [] };
    },
  }) as never;

let state: FakeState;

beforeEach(() => {
  clearScannerRowCache();
  state = {
    metricsWatermark: '2026-01-01T00:00:00.000Z',
    metricsCount: 2,
    fundamentalsWatermark: '2026-01-01T00:00:00.000Z',
    fundamentalsCount: 2,
    fundamentalsAgeMs: 1_000,
    baseRows: [baseRow('AAPL'), baseRow('MSFT', { quote_volume: 50_000 })],
    baseLoads: 0,
  };
});

test('paging bounds are enforced at the boundary', async () => {
  const db = fakeDb(state);
  await assert.rejects(
    () => runScan(db, query({ offset: -1 }), OPTIONS),
    ScanValidationError,
  );
  await assert.rejects(() => runScan(db, query({ limit: 0 }), OPTIONS), ScanValidationError);
  await assert.rejects(() => runScan(db, query({ limit: 501 }), OPTIONS), ScanValidationError);
});

test('an empty snapshot is unavailable, not an empty market', async () => {
  state.baseRows = [];
  await assert.rejects(() => runScan(fakeDb(state), query(), OPTIONS), ScanUnavailableError);
});

test('the base row set is cached until the snapshot or the fundamentals move', async () => {
  const db = fakeDb(state);
  await runScan(db, query(), OPTIONS);
  await runScan(db, query({ offset: 50 }), OPTIONS);
  // The UI re-runs the whole query for every page, so paging must not re-read the universe.
  assert.equal(state.baseLoads, 1);

  state.metricsWatermark = '2026-01-02T00:00:00.000Z';
  await runScan(db, query(), OPTIONS);
  assert.equal(state.baseLoads, 2);

  // A fundamentals refresh changes what a scan should return even though no candle moved.
  state.fundamentalsWatermark = '2026-01-03T00:00:00.000Z';
  await runScan(db, query(), OPTIONS);
  assert.equal(state.baseLoads, 3);
});

test('a deletion invalidates the cache even though no timestamp moved', async () => {
  const db = fakeDb(state);
  await runScan(db, query(), OPTIONS);
  state.baseRows = [baseRow('AAPL')];
  state.metricsCount = 1;
  const result = await runScan(db, query(), OPTIONS);
  assert.equal(state.baseLoads, 2);
  assert.equal(result.total, 1);
});

test('filters, sorting and paging come from the app own evaluator', async () => {
  const db = fakeDb(state);
  const sorted = await runScan(db, query({ sort: 'quoteVolume', direction: 'desc' }), OPTIONS);
  assert.deepEqual(
    sorted.rows.map((row) => row.symbol),
    ['AAPL', 'MSFT'],
  );
  const filtered = await runScan(
    db,
    query({ fieldFilters: [{ field: 'marketCap', operator: 'gt', value: '2000000' }] }),
    OPTIONS,
  );
  assert.equal(filtered.total, 0);
  const page = await runScan(db, query({ limit: 1, sort: 'symbol', direction: 'asc' }), OPTIONS);
  assert.equal(page.total, 2, 'total counts matches, not the page');
  assert.equal(page.rows.length, 1);
});

test('an unmaintained timeframe warns interactively and refuses in strict mode', async () => {
  const db = fakeDb(state);
  const filters = [
    { field: 'rsi' as const, operator: 'gt' as const, value: '10', length: '14', timeframe: '5' },
  ];
  const result = await runScan(db, query({ fieldFilters: filters }), OPTIONS);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0]!, /does not maintain RSI\|5/);

  // An export that quietly dropped the condition would look complete and be wrong.
  await assert.rejects(
    () => runScan(db, query({ fieldFilters: filters }), { ...OPTIONS, strict: true }),
    ScanUnavailableError,
  );
});

test('missing or stale fundamentals are reported rather than passed off as current', async () => {
  state.fundamentalsCount = 0;
  const never = await runScan(fakeDb(state), query(), OPTIONS);
  assert.match(never.warnings.join(' '), /never been loaded/);

  clearScannerRowCache();
  state.fundamentalsCount = 2;
  state.fundamentalsAgeMs = 40 * 60_000;
  const stale = await runScan(fakeDb(state), query(), OPTIONS);
  assert.match(stale.warnings.join(' '), /40 minutes old/);

  clearScannerRowCache();
  await assert.rejects(
    () => runScan(fakeDb(state), query(), { ...OPTIONS, strict: true }),
    ScanUnavailableError,
  );
});

test('coverage describes the universe the answer came from', async () => {
  const result = await runScan(fakeDb(state), query(), OPTIONS);
  assert.equal(result.coverage.universe, 2);
  assert.equal(result.coverage.matched, 2);
  assert.equal(result.coverage.asOf, 1_700_000_000_000);
  assert.equal(result.coverage.fundamentals.symbols, 2);
  assert.equal(result.coverage.fundamentals.lastRunStatus, 'succeeded');
});
