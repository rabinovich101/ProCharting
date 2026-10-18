import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
  SCANNER_ALGO_VERSION,
  normalizeVolumeZoneOptions,
  scannerTrendlineOptionsSuffix,
  scannerVolumeZoneOptionsSuffix,
} from '../../../packages/scanner-core/src/index.ts';
import { auditScannerReadiness, type ScannerAuditDb } from '../src/scanner-audit.ts';

const snapshot = (symbol: string, overrides: Record<string, unknown> = {}) => ({
  venue: 'stocks',
  symbol,
  interval: '1d',
  latest_time: 1_700_000_000_000,
  as_of: 1_700_000_000_000,
  algo_version: SCANNER_ALGO_VERSION,
  ingested_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:01:00Z',
  open: 100,
  high: 110,
  low: 90,
  close: 105,
  volume: 1_000,
  snapshot_open: 100,
  snapshot_high: 110,
  snapshot_low: 90,
  snapshot_close: 105,
  snapshot_volume: 1_000,
  values: { ATLOK: 1, SRVZOK: 1, VWAPOK: 1 },
  ...overrides,
});

const fixture = (rows: Array<Record<string, unknown>>) => {
  const state = {
    rows,
    trendlines: [] as Array<Record<string, unknown>>,
    zones: [] as Array<Record<string, unknown>>,
    queued: new Set<string>(),
    fundamentals: { total: 2, stale: 0, newest: '2026-01-01T00:00:00Z' },
    queueStatements: [] as string[],
    /** `null`: migration 044 not applied. An empty array: the worker never beat. */
    financialsHeartbeat: null as Array<Record<string, unknown>> | null,
    /** `null`: migration 045 not applied. Rows as the status query computes them. */
    financialsSources: null as Array<Record<string, unknown>> | null,
  };
  const db: ScannerAuditDb = {
    async query(sql, params = []) {
      if (sql.includes('from public.scanner_trendline_settings')) return { rows: state.trendlines };
      if (sql.includes('from public.scanner_volume_zone_settings')) return { rows: state.zones };
      if (sql.includes('with inventory as')) {
        const cursor = params.slice(1, 4).join('\0');
        return {
          rows: state.rows
            .filter(
              (row) =>
                ['stocks', 'indices'].includes(String(row.venue)) &&
                [row.venue, row.symbol, row.interval].join('\0') > cursor,
            )
            .slice(0, Number(params[4])),
        };
      }
      if (sql.includes('insert into public.scanner_refresh_queue')) {
        state.queueStatements.push(sql);
        let added = 0;
        (params[0] as string[]).forEach((venue, index) => {
          const key = `${venue}|${(params[1] as string[])[index]}|${(params[2] as string[])[index]}`;
          if (!state.queued.has(key)) {
            state.queued.add(key);
            added += 1;
          }
        });
        return { rows: [], rowCount: added };
      }
      if (sql.includes('from public.scanner_fundamentals')) return { rows: [state.fundamentals] };
      if (sql.includes("to_regclass('public.financials_worker_heartbeat')")) {
        return { rows: [{ present: state.financialsHeartbeat !== null }] };
      }
      if (sql.includes('from public.financials_worker_heartbeat')) {
        return { rows: state.financialsHeartbeat ?? [] };
      }
      if (sql.includes("to_regclass('public.financials_source_status')")) {
        return { rows: [{ present: state.financialsSources !== null }] };
      }
      if (sql.includes('from public.financials_source_status')) {
        // The query leaves out switched-off sources.
        return {
          rows: (state.financialsSources ?? []).filter((row) => row.state !== 'disabled'),
        };
      }
      throw new Error(`Unexpected query: ${sql}`);
    },
  };
  return { state, db };
};

test('a completed no-line/no-zone calculation is ready and never queued', async () => {
  const { db, state } = fixture([snapshot('AAPL')]);
  const result = await auditScannerReadiness(db, { intervals: ['1d'] });
  assert.equal(result.checked, 1);
  assert.equal(result.queued, 0);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(state.queueStatements, []);
  assert.equal(result.complete, true);
});

test('missing snapshots and default/custom marker drift repair across bounded pages', async () => {
  const geometry = { ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS, lookbackBars: 15_000 };
  const signature = scannerTrendlineOptionsSuffix(geometry);
  const zones = normalizeVolumeZoneOptions({ pivotBars: 20, mergePercent: 3.31 });
  const zoneSignature = scannerVolumeZoneOptionsSuffix(zones);
  const { db, state } = fixture([
    snapshot('AAPL', { as_of: null, values: null }),
    snapshot('MSFT', { values: { ATLOK: 1 } }),
  ]);
  state.trendlines = [{ venue: 'stocks', interval: '1d', signature, options: geometry }];
  state.zones = [{ venue: 'stocks', signature: zoneSignature, options: zones }];
  const result = await auditScannerReadiness(db, { intervals: ['1d'], batchSize: 1 });
  assert.equal(result.checked, 2);
  assert.equal(result.queued, 2);
  assert.ok(result.issues.some((issue) => issue.kind === 'scanner_snapshot_missing'));
  assert.ok(result.issues.some((issue) => issue.details.marker === `ATLOK${signature}`));
  assert.ok(result.issues.some((issue) => issue.details.marker === `SRVZOK${zoneSignature}`));
  assert.ok(result.issues.some((issue) => issue.details.marker === 'SRVZOK'));
  assert.ok(result.issues.some((issue) => issue.details.marker === 'VWAPOK'));

  const pending = await auditScannerReadiness(db, { intervals: ['1d'], batchSize: 1 });
  assert.equal(pending.queued, 0);
  assert.deepEqual(
    pending.issues,
    result.issues,
    'queue insertion does not mean an issue resolved',
  );
  assert.ok(state.queueStatements.every((sql) => /on conflict.*do nothing/s.test(sql)));

  state.rows = state.rows.map((row) =>
    snapshot(String(row.symbol), {
      values: {
        ATLOK: 1,
        SRVZOK: 1,
        VWAPOK: 1,
        [`ATLOK${signature}`]: 1,
        [`SRVZOK${zoneSignature}`]: 1,
      },
    }),
  );
  assert.deepEqual((await auditScannerReadiness(db, { intervals: ['1d'] })).issues, []);
});

test('latest candle restatements and old algorithms are stale without resetting queued work', async () => {
  const { db, state } = fixture([
    snapshot('AAPL', { snapshot_close: 104 }),
    snapshot('MSFT', { algo_version: 'outdated' }),
    snapshot('NVDA', { ingested_at: '2026-01-01T01:00:00Z' }),
    snapshot('OLD', { source_revision: 2, snapshot_source_revision: 1 }),
  ]);
  state.queued.add('stocks|AAPL|1d');
  const result = await auditScannerReadiness(db, { intervals: ['1d'] });
  assert.equal(result.queued, 3);
  assert.equal(result.issues[0].kind, 'scanner_snapshot_stale');
  assert.equal(result.issues[0].details.count, 4);
});

test('unreadable registry geometry and stale fundamentals remain explicit issues', async () => {
  const { db, state } = fixture([snapshot('AAPL')]);
  state.trendlines = [{ venue: 'stocks', interval: '1d', signature: '@wrong', options: {} }];
  state.zones = [{ venue: 'stocks', signature: '', options: {} }];
  state.fundamentals.stale = 1;
  const result = await auditScannerReadiness(db, { intervals: ['1d'] });
  assert.equal(
    result.issues.filter((issue) => issue.kind === 'scanner_settings_invalid').length,
    2,
  );
  assert.ok(result.issues.some((issue) => issue.kind === 'scanner_fundamentals_stale'));
  assert.equal(result.queued, 0, 'unreadable geometry cannot be repaired by recomputing it');
});

test('a financials heartbeat older than 10 minutes is an issue; no heartbeat is silent', async () => {
  const { db, state } = fixture([snapshot('AAPL')]);
  const financialsIssues = async () =>
    (await auditScannerReadiness(db, { intervals: ['1d'] })).issues.filter(
      (issue) => issue.kind === 'financials_worker_stale',
    );
  assert.deepEqual(await financialsIssues(), [], 'migration 044 not applied');
  state.financialsHeartbeat = [];
  assert.deepEqual(await financialsIssues(), [], 'the worker was never enabled');
  // A healthy worker with nothing due beats every 15 s and writes no runs.
  state.financialsHeartbeat = [{ beat_at: '2026-10-09T08:50:00Z', state: 'idle', age_ms: 15_000 }];
  assert.deepEqual(await financialsIssues(), []);
  state.financialsHeartbeat = [
    { beat_at: '2026-10-09T08:30:00Z', state: 'working', age_ms: 1_200_000 },
  ];
  const [stale] = await financialsIssues();
  assert.equal(stale?.key, 'scanner:financials-worker');
  assert.equal(stale?.venue, 'stocks');
  assert.deepEqual(stale?.details, {
    beatAt: '2026-10-09T08:30:00Z',
    state: 'working',
    ageMs: 1_200_000,
    repair: 'financials_worker_restart',
    count: 1,
  });
});

test('a degraded quote or Yahoo source is an issue; no table, no row or off is silent', async () => {
  const { db, state } = fixture([snapshot('AAPL')]);
  const sourceIssues = async () =>
    (await auditScannerReadiness(db, { intervals: ['1d'] })).issues.filter(
      (issue) => issue.kind === 'financials_source_degraded',
    );
  const healthy = {
    source: 'tradingview-quote',
    state: 'enabled',
    reason: null,
    paused_until: null,
    last_success_at: '2026-10-11T09:00:00Z',
    last_error: null,
    protocol: false,
    outage: false,
    status_stale: false,
  };
  assert.deepEqual(await sourceIssues(), [], 'migration 045 not applied');
  state.financialsSources = [];
  assert.deepEqual(await sourceIssues(), [], 'no worker wrote a row yet');
  state.financialsSources = [
    { ...healthy, source: 'yahoo-dividends', state: 'disabled', outage: true },
  ];
  assert.deepEqual(await sourceIssues(), [], 'a switched-off source');
  state.financialsHeartbeat = [{ beat_at: '2026-10-11T09:59:50Z', state: 'idle', age_ms: 10_000 }];
  state.financialsSources = [healthy];
  assert.deepEqual(await sourceIssues(), []);

  // 1. TradingView changed its answer: at once.
  state.financialsSources = [
    {
      ...healthy,
      state: 'paused',
      reason: 'protocol',
      paused_until: '2026-10-11T16:00:00Z',
      last_error: 'TradingView quote session: earnings fields absent',
      protocol: true,
    },
  ];
  const [protocol] = await sourceIssues();
  assert.equal(protocol?.key, 'scanner:financials-source:tradingview-quote');
  assert.equal(protocol?.venue, 'stocks');
  assert.deepEqual(protocol?.details, {
    source: 'tradingview-quote',
    state: 'paused',
    reason: 'protocol',
    pausedUntil: '2026-10-11T16:00:00Z',
    lastSuccessAt: '2026-10-11T09:00:00Z',
    lastError: 'TradingView quote session: earnings fields absent',
    repair: 'quote_protocol_review',
    count: 1,
  });

  // 2. Three failures in a row, the last within a day.
  state.financialsSources = [
    {
      ...healthy,
      source: 'yahoo-dividends',
      last_success_at: null,
      last_error: 'HTTP 429',
      outage: true,
    },
  ];
  const [outage] = await sourceIssues();
  assert.equal(outage?.key, 'scanner:financials-source:yahoo-dividends');
  assert.equal(outage?.details.repair, 'source_outage_review');

  // 3. A row nobody rewrites while the worker beats; silent while the worker is down too.
  state.financialsSources = [{ ...healthy, status_stale: true }];
  assert.equal((await sourceIssues())[0]?.details.repair, 'source_status_writer');
  state.financialsHeartbeat = [
    { beat_at: '2026-10-11T09:00:00Z', state: 'idle', age_ms: 3_600_000 },
  ];
  assert.deepEqual(await sourceIssues(), [], 'the worker-stale issue covers it');
  state.financialsHeartbeat = [];
  assert.deepEqual(await sourceIssues(), []);
});

test('known-empty candle series do not create an impossible snapshot repair loop', async () => {
  const { db } = fixture([snapshot('EMPTY', { latest_time: null, as_of: null })]);
  const result = await auditScannerReadiness(db, { intervals: ['1d'] });
  assert.equal(result.queued, 0);
  assert.deepEqual(result.issues, []);
});

test('a snapshot whose source candles were deleted queues removal', async () => {
  const { db } = fixture([snapshot('GONE', { latest_time: null })]);
  const result = await auditScannerReadiness(db, { intervals: ['1d'] });
  assert.equal(result.queued, 1);
  assert.equal(result.issues[0].kind, 'scanner_snapshot_orphan');
});

test('non-scanner venues are excluded and a stored forming candle matches worker semantics', async () => {
  const time = Date.now();
  const { db } = fixture([
    snapshot('EURUSD', { venue: 'forex', as_of: null }),
    snapshot('LIVE', { interval: '1m', latest_time: time, as_of: time }),
  ]);
  const result = await auditScannerReadiness(db, { intervals: ['1m', '1d'] });
  assert.equal(result.checked, 1);
  assert.deepEqual(result.issues, []);
});

test('abort stops a paginated sweep before changing queue entries', async () => {
  const { db, state } = fixture([snapshot('AAPL', { as_of: null })]);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    auditScannerReadiness(db, { intervals: ['1d'], signal: controller.signal }),
    { name: 'AbortError' },
  );
  assert.equal(state.queued.size, 0);
});

// Friday 2026-10-16 09:30 EDT, the Thursday before it, and noon on the Friday.
const SESSION_FRIDAY = Date.UTC(2026, 9, 16, 13, 30);
const SESSION_THURSDAY = Date.UTC(2026, 9, 15, 13, 30);
const FRIDAY_NOON = Date.UTC(2026, 9, 16, 16, 0);

test('a daily stock row built on its session bar is current while the lake lacks the session', async () => {
  const onBar = {
    latest_time: SESSION_THURSDAY,
    as_of: SESSION_FRIDAY,
    session_bar_time: SESSION_FRIDAY,
    session_bar_previous_time: SESSION_THURSDAY,
    // The scanner's own pacing refreshes the prices as the bar moves; they are not compared.
    snapshot_close: 120,
  };
  const { db, state } = fixture([
    snapshot('AAPL', onBar),
    // Built from Thursday while a Friday bar folds: behind.
    snapshot('MSFT', {
      latest_time: SESSION_THURSDAY,
      as_of: SESSION_THURSDAY,
      session_bar_time: SESSION_FRIDAY,
      session_bar_previous_time: SESSION_THURSDAY,
    }),
    // The lake now holds Friday, so the row must describe the lake's candle again.
    snapshot('NVDA', { ...onBar, latest_time: SESSION_FRIDAY }),
  ]);
  const result = await auditScannerReadiness(db, { intervals: ['1d'], now: FRIDAY_NOON });
  assert.deepEqual(
    [...state.queued].sort(),
    ['stocks|MSFT|1d', 'stocks|NVDA|1d'],
  );
  // Past the age limit the bar no longer stands in for the session, so the row is behind.
  const later = fixture([snapshot('TSLA', onBar)]);
  await auditScannerReadiness(later.db, {
    intervals: ['1d'],
    now: SESSION_FRIDAY + 5 * 86_400_000,
  });
  assert.deepEqual([...later.state.queued], ['stocks|TSLA|1d']);
  assert.ok(result.issues.some((issue) => issue.kind === 'scanner_snapshot_stale'));
});
