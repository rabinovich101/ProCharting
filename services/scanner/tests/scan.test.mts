import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import {
  DEFAULT_SCANNER_FILTERS,
  SCANNER_ACCURATE_CANDLESTICK_VERSIONS,
  SCANNER_ALGO_VERSION,
  scannerTrendlineOptionsSuffix,
  scannerCandlestickPatternColumn,
  scannerCandlestickReadyColumn,
  scannerProScriptReadyColumn,
  scannerProScriptSignalColumn,
  scannerTrendlineSnapshotValues,
  type ScannerQuery,
  type ScannerRow,
} from '../../../packages/scanner-core/src/index.ts';
import {
  clearScannerRowCache,
  loadBaseRowsCached,
  readWatermark,
  runScan,
  SCANNER_INACTIVE_AFTER_MS,
  SCANNER_STALLED_SESSION_MIN_ROWS,
  SESSION_BAR_OVERLAY_LOADING_WARNING,
  ScannerPendingError,
  ScanUnavailableError,
  ScanValidationError,
} from '../src/scan.ts';
import { clearProScriptSignalSettingsCache } from '../src/proscript-signals.ts';
import { clearScannerRefineCache } from '../src/refine.ts';
import { clearTrendlineSettingsCache } from '../src/trendline-settings.ts';
import { clearVolumeZoneSettingsCache } from '../src/volume-zone-settings.ts';
import { config } from '../src/config.ts';
import { MISSING_SNAPSHOTS_SQL } from '../src/rows.ts';

const OPTIONS = {
  now: () => 1_700_000_000_000,
  venue: 'stocks' as const,
  maintainedIntervals: ['1d', '1h'],
  fundamentalsStaleMs: 15 * 60_000,
  maxLimit: 500,
  maxRows: 25_000,
  refineConcurrency: 4,
  refineMaxCandidates: 2_000,
  trendlineMaxSets: 4,
  trendlineSettingsTtlMs: 7 * 24 * 3_600_000,
  trendlineSweepRetryMs: 5 * 60_000,
  trendlineSnapshotMaxBars: 2_000,
  volumeZoneMaxSets: 4,
  volumeZoneSettingsTtlMs: 7 * 24 * 3_600_000,
  volumeZoneSweepRetryMs: 30 * 60_000,
  proscriptMaxSets: 8,
  proscriptSettingsTtlMs: 7 * 24 * 3_600_000,
  proscriptSweepRetryMs: 5 * 60_000,
};

const query = (overrides: Partial<ScannerQuery> = {}): ScannerQuery => ({
  ...DEFAULT_SCANNER_FILTERS,
  offset: 0,
  limit: 50,
  ...overrides,
});

interface FakeState {
  /** Every dynamic-technicals read the scan issued, as [sql, params]. */
  technicalReads: Array<[string, unknown[]]>;
  /**
   * symbol -> column -> value for the daily rows, served through the technicals projection.
   *
   * The daily read and the base read are the same table at the same interval under the same
   * version predicate, so every base symbol has a daily row: a symbol missing here is a row with
   * no values, not a missing row.
   */
  technicals: Record<string, Record<string, number>>;
  /**
   * interval -> symbol -> column -> value, for the intervals the base read does not cover.
   *
   * Absent from this map is absent from `scanner_metrics`: a stock with no native weekly series
   * has no weekly row, so it can never carry a weekly key however long anything sweeps.
   */
  technicalsByInterval: Record<string, Record<string, Record<string, number>>>;
  /** Statements the scan wrote, so registration and sweeps can be asserted. */
  writes: Array<[string, unknown[]]>;
  /** Trend-line settings sets the registry holds, as the scan's own writes left them. */
  registry: Array<{ signature: string; options: Record<string, number> }>;
  /** Signatures whose sweep has already been claimed, i.e. whose `swept_at` is set. */
  swept: Set<string>;
  /** S/R Vol zone geometries the registry holds; kept apart because the two tables are separate. */
  zoneRegistry: Array<{ signature: string; options: Record<string, number> }>;
  /** Zone signatures whose sweep has already been claimed. */
  zoneSwept: Set<string>;
  /** Published studies the registry holds, as the scan's own registration writes left them. */
  proscriptRegistry: Array<{ indicator_id: string; source_hash: string; current_hash: string }>;
  /** Studies whose sweep has already been claimed. */
  proscriptSwept: Set<string>;
  metricsWatermark: string | null;
  metricsCount: number;
  fundamentalsWatermark: string | null;
  fundamentalsCount: number;
  fundamentalsAgeMs: number | null;
  baseRows: Array<Record<string, unknown>>;
  /** Reads of the snapshot rows: the joined statement, or the by-source metrics statement. */
  baseLoads: number;
  /** Base reads that carried a `since` bound, i.e. took the incremental path. */
  deltaLoads: number;
  /** The joined statement alone (`SCANNER_BASE_ROWS_BY_SOURCE=0`, or the shadow). */
  legacyLoads: number;
  /** The by-source fundamentals and directory statements. */
  fundamentalsLoads: number;
  directoryLoads: number;
  /** symbol -> `symbol_directory.exchange`, served by the by-source directory statement. */
  directoryExchanges: Record<string, string>;
  /** Fails the by-source fundamentals statement while set. */
  failFundamentalsLoad?: Error;
  /** Holds the joined statement alone, so a test can see what does not wait on the shadow. */
  holdLegacyLoad?: Promise<void>;
  /** Rewrites a joined-statement row, to stand in for a mapping the composed path gets wrong. */
  legacyRowOverride?: (row: Record<string, unknown>) => Record<string, unknown>;
  missingSnapshots: number;
  directoryWatermark: string | null;
  directoryCount: number;
  afterWatermarkRead?: () => void;
  watermarkReads: number;
  holdWatermarkRead?: Promise<void>;
  /**
   * Holds the base-row refresh open, so a test can observe what a scan does while one runs: the
   * joined statement and the three by-source statements.
   */
  holdBaseLoad?: Promise<void>;
  /** Hourly rows whose `2h` row is missing or out of step, as the pending count answers. */
  pendingTwoHourRows: number;
  /** How many times a scan asked for that count. */
  pendingTwoHourReads: number;
  /** The folding session bars `selectFoldingSessionBars` answers, as stored rows. */
  sessionBars: Array<Record<string, unknown>>;
  sessionBarReads: number;
}

/** Moves the snapshot forward the way the worker does: the stamp and the rows together. */
const advanceSnapshot = (state: FakeState, stamp: string): void => {
  state.metricsWatermark = stamp;
  state.baseRows = state.baseRows.map((row) => ({ ...row, updated_at: stamp }));
};

const baseRow = (symbol: string, overrides: Record<string, unknown> = {}) => ({
  symbol,
  algo_version: SCANNER_ALGO_VERSION,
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

/** Version guards add non-key parameters, so projection bindings determine the columns. */
const parseTechnicalProjectionKeys = (sql: string, params: readonly unknown[]): string[] =>
  [...sql.matchAll(/(?:previous_values|values) ->> \$(\d+)/g)].map(([, parameter]) =>
    String(params[Number(parameter) - 1]),
  );

/** Each projection's fixture key: a `previous_values` read is the column's `[1]` form. */
const parseTechnicalProjectionColumns = (sql: string, params: readonly unknown[]): string[] =>
  [...sql.matchAll(/(previous_values|values) ->> \$(\d+)/g)].map(([, source, parameter]) => {
    const key = String(params[Number(parameter) - 1]);
    return source === 'previous_values' ? `${key}[1]` : key;
  });

const fakeDb = (state: FakeState) =>
  ({
    query: async (text: string, params: unknown[] = []) => {
      if (text.includes('from public.scanner_session_bars as bar')) {
        state.sessionBarReads += 1;
        return { rows: state.sessionBars.map((bar) => ({ ...bar })) };
      }
      if (text.includes('from public.scanner_metrics') && text.includes(' as "c0"')) {
        state.technicalReads.push([text, params]);
        const keys = parseTechnicalProjectionColumns(text, params);
        const interval = String(params[1]);
        // Postgres hands back one row per snapshot row, values or not, so the row set is what the
        // interval holds rather than what happens to carry a value. The daily set is the base set;
        // every other interval holds only the symbols the fixture gives it a series for.
        const held: Record<string, Record<string, number>> =
          interval === '1d'
            ? Object.fromEntries(
                state.baseRows.map((row) => [
                  String(row.symbol),
                  state.technicals[String(row.symbol)] ?? {},
                ]),
              )
            : (state.technicalsByInterval[interval] ?? {});
        return {
          rows: Object.entries(held).map(([symbol, values]) => ({
            symbol,
            ...Object.fromEntries(keys.map((key, index) => [`c${index}`, values[key] ?? null])),
          })),
        };
      }
      // Matched before the shared `select signature, options` branch below: both registries open
      // their load with that same clause and differ only in the table.
      if (text.includes('public.scanner_volume_zone_settings')) {
        if (text.includes('select signature, options')) {
          return { rows: state.zoneRegistry, rowCount: state.zoneRegistry.length };
        }
        state.writes.push([text, params]);
        // Claiming stamps `swept_at`, so a signature comes back exactly once. That is the property
        // the sweep rests on, so the fake has to model it rather than always answering.
        if (text.includes('update public.scanner_volume_zone_settings')) {
          const claimed = (params[1] as string[]).filter(
            (signature) => !state.zoneSwept.has(signature),
          );
          for (const signature of claimed) state.zoneSwept.add(signature);
          return { rows: claimed.map((signature) => ({ signature })), rowCount: claimed.length };
        }
        if (text.includes('insert into public.scanner_volume_zone_settings')) {
          state.zoneRegistry.push({
            signature: String(params[1]),
            options: JSON.parse(String(params[2])),
          });
        }
        return { rows: [], rowCount: 0 };
      }
      if (text.includes('select signature, options')) {
        return { rows: state.registry, rowCount: state.registry.length };
      }
      if (text.includes('select registered.indicator_id')) {
        return { rows: state.proscriptRegistry, rowCount: state.proscriptRegistry.length };
      }
      if (text.includes('public.scanner_proscript_signals')) {
        state.writes.push([text, params]);
        if (text.includes('update public.scanner_proscript_signals')) {
          const claimed = (params[2] as string[]).filter((id) => !state.proscriptSwept.has(id));
          for (const id of claimed) state.proscriptSwept.add(id);
          return {
            rows: claimed.map((indicator_id) => ({ indicator_id })),
            rowCount: claimed.length,
          };
        }
        if (!text.includes('insert into public.scanner_proscript_signals')) {
          return { rows: [], rowCount: 0 };
        }
        // The insert selects from `proscript_indicators`, so it registers a study only if one is
        // published. The fixture publishes it by seeding `proscriptRegistry`; registration then
        // refreshes the row rather than creating one out of nothing.
        const indicatorId = String(params[2]);
        const registered = state.proscriptRegistry.find((row) => row.indicator_id === indicatorId);
        if (registered) registered.source_hash = registered.current_hash;
        return { rows: [], rowCount: registered ? 1 : 0 };
      }
      if (
        text.includes('public.scanner_trendline_settings') ||
        text.includes('insert into public.scanner_refresh_queue')
      ) {
        state.writes.push([text, params]);
        // The sweep claim, which is what decides whether an interval is re-queued. Modelled as the
        // statement is: a signature is handed back exactly once, because claiming stamps it.
        if (text.includes('update public.scanner_trendline_settings')) {
          const claimed = (params[2] as string[]).filter(
            (signature) => !state.swept.has(signature),
          );
          for (const signature of claimed) state.swept.add(signature);
          return { rows: claimed.map((signature) => ({ signature })), rowCount: claimed.length };
        }
        if (!text.includes('insert into public.scanner_trendline_settings')) {
          return { rows: [], rowCount: 0 };
        }
        // The registry is what decides which sets the snapshot carries, so the fake has to hold
        // them: a scan reads back what registration left behind, not what it asked for.
        state.registry.push({
          signature: String(params[2]),
          options: JSON.parse(String(params[3])),
        });
        return { rows: [{ inserted: true }], rowCount: 1 };
      }
      if (text.includes("'Candle.Ready|120'") && text.includes('count(*)')) {
        state.pendingTwoHourReads += 1;
        return { rows: [{ pending: state.pendingTwoHourRows }] };
      }
      if (text.includes('metrics_watermark')) {
      state.watermarkReads += 1;
      await state.holdWatermarkRead;
        const result = {
          rows: [
            {
              metrics_count: state.metricsCount,
              metrics_watermark: state.metricsWatermark,
              missing_snapshots: state.missingSnapshots,
              fundamentals_count: state.fundamentalsCount,
              fundamentals_watermark: state.fundamentalsWatermark,
              directory_count: state.directoryCount,
              directory_watermark: state.directoryWatermark,
              // Migration 061's revisions, moving whenever the table stamps above move, as the
              // triggers make them.
              fundamentals_revision: `${state.fundamentalsWatermark}#${state.fundamentalsCount}`,
              directory_revision: `${state.directoryWatermark}#${state.directoryCount}`,
            },
          ],
        };
        const afterRead = state.afterWatermarkRead;
        state.afterWatermarkRead = undefined;
        afterRead?.();
        return result;
      }
      if (text.includes('scanner_fundamentals as fundamentals')) {
        state.baseLoads += 1;
        state.legacyLoads += 1;
        // The service bounds the incremental read with $4; the bound is inclusive there, so it is
        // inclusive here too or the fake would flatter a delta the real query cannot produce.
        // Counted before the hold, so a test can see which kind of read is in flight.
        const since = params[3] === undefined ? null : String(params[3]);
        if (since !== null) state.deltaLoads += 1;
        if (state.holdBaseLoad) await state.holdBaseLoad;
        if (state.holdLegacyLoad) await state.holdLegacyLoad;
        const selected =
          since === null
            ? state.baseRows
            : state.baseRows.filter((row) => String(row.updated_at) >= since);
        const override = state.legacyRowOverride ?? ((row: Record<string, unknown>) => row);
        return {
          rows: selected.map((row) => override({ ...row, missing_snapshots: state.missingSnapshots })),
        };
      }
      // The by-source statements, served from the same fixture rows as the joined one above so the
      // two paths see the same data. Each fixture row carries its fundamentals; a `null` there is
      // what the left join returns for a symbol with no fundamentals row.
      if (text.includes('metrics.values as metric_values')) {
        state.baseLoads += 1;
        const since = params[3] === undefined ? null : String(params[3]);
        if (since !== null) state.deltaLoads += 1;
        if (state.holdBaseLoad) await state.holdBaseLoad;
        const selected =
          since === null
            ? state.baseRows
            : state.baseRows.filter((row) => String(row.updated_at) >= since);
        return {
          rows: selected.map((row) => ({ ...row, missing_snapshots: state.missingSnapshots })),
        };
      }
      if (text.includes('values as fundamental_values')) {
        state.fundamentalsLoads += 1;
        if (state.holdBaseLoad) await state.holdBaseLoad;
        if (state.failFundamentalsLoad) throw state.failFundamentalsLoad;
        return { rows: state.baseRows.map((row) => ({ ...row })) };
      }
      if (/select symbol, exchange,[^;]*from public\.symbol_directory/.test(text)) {
        state.directoryLoads += 1;
        if (state.holdBaseLoad) await state.holdBaseLoad;
        return {
          rows: Object.entries(state.directoryExchanges).map(([symbol, exchange]) => ({ symbol, exchange })),
        };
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
  config.sourceRevisionsEnabled = true;
  config.sourceRevisionShadowEvery = 0;
  config.baseRowsBySource = true;
  config.baseRowsShadowEvery = 0;
  clearScannerRowCache();
  clearTrendlineSettingsCache();
  clearVolumeZoneSettingsCache();
  clearProScriptSignalSettingsCache();
  state = {
    technicalReads: [],
    technicals: {},
    technicalsByInterval: {},
    writes: [],
    registry: [],
    swept: new Set(),
    zoneRegistry: [],
    zoneSwept: new Set(),
    proscriptRegistry: [],
    proscriptSwept: new Set(),
    metricsWatermark: '2026-01-01T00:00:00.000Z',
    metricsCount: 2,
    watermarkReads: 0,
    fundamentalsWatermark: '2026-01-01T00:00:00.000Z',
    fundamentalsCount: 2,
    fundamentalsAgeMs: 1_000,
    baseRows: [baseRow('AAPL'), baseRow('MSFT', { quote_volume: 50_000 })],
    baseLoads: 0,
    deltaLoads: 0,
    legacyLoads: 0,
    fundamentalsLoads: 0,
    directoryLoads: 0,
    directoryExchanges: {},
    missingSnapshots: 0,
    directoryWatermark: '2026-01-01T00:00:00.000Z',
    directoryCount: 2,
    pendingTwoHourRows: 0,
    pendingTwoHourReads: 0,
    sessionBars: [],
    sessionBarReads: 0,
  };
});

// A Monday session bar over AAPL's Friday row: Friday 2023-11-17 and Monday 2023-11-20 09:30 New
// York, and a clock inside Monday's session.
const OVERLAY_FRIDAY = Date.UTC(2023, 10, 17, 14, 30);
const OVERLAY_MONDAY = Date.UTC(2023, 10, 20, 14, 30);
const OVERLAY_NOW = Date.UTC(2023, 10, 20, 17, 0);

test('a scan filters, sorts and exports on the folding session bar, not the held row', async () => {
  state.baseRows = [
    baseRow('AAPL', {
      as_of: OVERLAY_FRIDAY,
      close: 100,
      volume: 1_000,
      metric_values: { change: 1, change_abs: 1, average_volume_10d_calc: 800, previous_week_close: 95 },
    }),
    baseRow('MSFT', { as_of: OVERLAY_FRIDAY, close: 105, metric_values: { change: 2, change_abs: 2 } }),
  ];
  state.sessionBars = [
    { symbol: 'AAPL', time: String(OVERLAY_MONDAY), previous_time: String(OVERLAY_FRIDAY), open: 101, high: 112, low: 100, close: 110, volume: 4_000 },
  ];
  const options = { ...OPTIONS, now: () => OVERLAY_NOW };
  const db = fakeDb(state);

  const gainers = await runScan(
    db,
    query({ fieldFilters: [{ field: 'changePercent', operator: 'gte', value: '5' }] }),
    options,
  );
  assert.deepEqual(gainers.rows.map((row) => row.symbol), ['AAPL']);
  const aapl = gainers.rows[0]!;
  assert.equal(aapl.price, 110);
  assert.equal(aapl.changePercent, 10);
  assert.equal(aapl.asOf, OVERLAY_MONDAY);
  assert.equal(aapl.relativeVolume10d, 5);
  // A new week: Chg % 1W measures from Friday's close, the held row's price.
  assert.equal(aapl.changePercent1w!.toFixed(9), '10.000000000');
  assert.equal(gainers.coverage.asOf, OVERLAY_MONDAY);

  // The strict path (export, MCP) sorts the same overlaid rows.
  const byPrice = await runScan(db, query({ sort: 'price', direction: 'desc' }), { ...options, strict: true });
  assert.deepEqual(byPrice.rows.map((row) => [row.symbol, row.price]), [['AAPL', 110], ['MSFT', 105]]);
  assert.equal(state.sessionBarReads, 1, 'scans within the overlay window share one bar read');

  // The held rows are not changed: with the overlay off a scan answers from them again.
  config.sessionBarOverlayEnabled = false;
  try {
    const held = await runScan(db, query({ sort: 'price', direction: 'desc' }), options);
    assert.deepEqual(held.rows.map((row) => [row.symbol, row.price]), [['MSFT', 105], ['AAPL', 100]]);
  } finally {
    config.sessionBarOverlayEnabled = true;
  }
});

test('a row built from an earlier version of the bar is overlaid from its stored previous values', async () => {
  for (const bySource of [true, false]) {
    clearScannerRowCache();
    config.baseRowsBySource = bySource;
    state.metricsWatermark = '2026-01-01T00:00:00.000Z';
    // Monday's row at 105 (+5 on Friday's 100), from an earlier version of the bar; only its
    // previous_values and stored references can say what the bar is measured against.
    state.baseRows = [
      baseRow('AAPL', {
        as_of: OVERLAY_MONDAY,
        close: 105,
        volume: 2_000,
        previous_volume: '1000',
        previous_average_volume_10d: '800',
        metric_values: { change: 5, change_abs: 5, average_volume_10d_calc: 900, previous_week_close: 95 },
      }),
      baseRow('MSFT', { as_of: OVERLAY_MONDAY, close: 105 }),
    ];
    state.sessionBars = [
      { symbol: 'AAPL', time: String(OVERLAY_MONDAY), previous_time: String(OVERLAY_FRIDAY), open: 101, high: 112, low: 100, close: 110, volume: 4_000 },
    ];
    const options = { ...OPTIONS, now: () => OVERLAY_NOW };
    const db = fakeDb(state);
    const expectAapl = (rows: readonly ScannerRow[], label: string) => {
      const aapl = rows.find((row) => row.symbol === 'AAPL')!;
      assert.equal(aapl.change, 10, label);
      assert.equal(aapl.volumeChange, 3_000, label);
      assert.equal(aapl.relativeVolume10d, 5, label);
      assert.equal(aapl.changePercent1w!.toFixed(6), ((110 / 95 - 1) * 100).toFixed(6), label);
    };
    expectAapl((await runScan(db, query(), options)).rows, `bySource=${bySource}`);

    // A delta patch keeps AAPL's held row, and with it what the row stored.
    advanceSnapshot(state, '2026-01-02T00:00:00.000Z');
    state.baseRows = state.baseRows.map((row) =>
      row.symbol === 'MSFT' ? { ...row, close: 106 } : { ...row, updated_at: '2026-01-01T00:00:00.000Z' },
    );
    const deltaLoads = state.deltaLoads;
    const patched = await runScan(db, query(), { ...options, strict: true });
    assert.equal(state.deltaLoads, deltaLoads + 1, `bySource=${bySource}: a delta read`);
    assert.equal(patched.rows.find((row) => row.symbol === 'MSFT')!.price, 106);
    expectAapl(patched.rows, `bySource=${bySource} after a patch`);
  }
  config.baseRowsBySource = true;
});

test('indices take no session bar, and a failed bar read answers from the held rows', async () => {
  state.sessionBars = [
    { symbol: 'AAPL', time: String(OVERLAY_MONDAY), previous_time: String(OVERLAY_FRIDAY), open: 1, high: 1, low: 1, close: 1, volume: 1 },
  ];
  const index = await runScan(fakeDb(state), query(), { ...OPTIONS, venue: 'indices' as const });
  assert.equal(state.sessionBarReads, 0);
  assert.ok(index.rows.every((row) => row.price === 100));

  const healthy = fakeDb(state) as { query: (text: string, params?: unknown[]) => Promise<unknown> };
  const failing = {
    query: async (text: string, params: unknown[] = []) => {
      if (text.includes('from public.scanner_session_bars as bar')) throw new Error('bars down');
      return healthy.query(text, params);
    },
  } as never;
  clearScannerRowCache();
  const warn = console.warn;
  const warnings: string[] = [];
  console.warn = (message: string) => warnings.push(message);
  try {
    const result = await runScan(failing, query(), { ...OPTIONS, now: () => OVERLAY_NOW });
    assert.equal(result.total, 2);
    assert.ok(result.rows.every((row) => row.price === 100));
    assert.ok(warnings.some((message) => message.includes('session-bar overlay read failed: bars down')));
    // A failed read is not a loading one.
    assert.ok(!result.warnings.includes(SESSION_BAR_OVERLAY_LOADING_WARNING));
  } finally {
    console.warn = warn;
  }
});

/** AAPL's Monday bar over its Friday row, closing at `close`. */
const overlayBar = (close: number) => ({
  symbol: 'AAPL',
  time: String(OVERLAY_MONDAY),
  previous_time: String(OVERLAY_FRIDAY),
  open: 101,
  high: close + 2,
  low: 100,
  close,
  volume: 4_000,
});

/** The fake database with the folding-bar read under the test's control: held open or failing. */
const controlledBarReads = (fake: FakeState) => {
  const healthy = fakeDb(fake) as { query: (text: string, params?: unknown[]) => Promise<unknown> };
  let gate: Promise<void> | null = null;
  let failure: Error | null = null;
  let last: Promise<unknown> = Promise.resolve();
  const control = {
    started: 0,
    db: {
      query: (text: string, params: unknown[] = []) => {
        if (!text.includes('from public.scanner_session_bars as bar')) return healthy.query(text, params);
        control.started += 1;
        const opened = gate;
        const failing = failure;
        last = (async () => {
          if (opened) await opened;
          if (failing) throw failing;
          return healthy.query(text, params);
        })();
        return last;
      },
    } as never,
    /** Holds every read started from now on until the returned release is called. */
    hold: (): (() => void) => {
      let release = () => {};
      gate = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        gate = null;
        release();
      };
    },
    failWith: (error: Error | null) => {
      failure = error;
    },
    /** Resolves once the latest read has landed and the scanner has taken its result. */
    settled: async () => {
      await last.catch(() => {});
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
  return control;
};

const captureWarnings = async (body: (warnings: string[]) => Promise<void>): Promise<void> => {
  const warn = console.warn;
  const warnings: string[] = [];
  console.warn = (message: string) => warnings.push(message);
  try {
    await body(warnings);
  } finally {
    console.warn = warn;
  }
};

const overlayFailures = (warnings: readonly string[]) =>
  warnings.filter((message) => message.includes('session-bar overlay read failed: bars down')).length;

test('past the 15 s hold a scan answers from the held bars while one shared refresh runs', async () => {
  state.baseRows = [baseRow('AAPL', { as_of: OVERLAY_FRIDAY }), baseRow('MSFT', { as_of: OVERLAY_FRIDAY })];
  state.sessionBars = [overlayBar(110)];
  const bars = controlledBarReads(state);
  const aaplPrice = async () =>
    (await runScan(bars.db, query(), { ...OPTIONS, now: () => OVERLAY_NOW })).rows.find(
      (row) => row.symbol === 'AAPL',
    )!.price;

  await withClock(async (advance) => {
    assert.equal(await aaplPrice(), 110, 'the first scan waits for the first read');
    advance(16_000);
    state.sessionBars = [overlayBar(120)];
    const release = bars.hold();
    assert.equal(await aaplPrice(), 110, 'answered from the held read while the refresh is open');
    assert.equal(await aaplPrice(), 110);
    assert.equal(bars.started, 2, 'scans during the refresh share it');
    release();
    await bars.settled();
    assert.equal(await aaplPrice(), 120, 'the landed refresh replaces the held read');
    assert.equal(bars.started, 2, 'the landed refresh starts a new hold');
  });
});

test('a held read past 60 s makes the scan wait, and a failure there answers from the stored rows', async () => {
  state.baseRows = [baseRow('AAPL', { as_of: OVERLAY_FRIDAY }), baseRow('MSFT', { as_of: OVERLAY_FRIDAY })];
  state.sessionBars = [overlayBar(110)];
  const bars = controlledBarReads(state);
  const aaplPrice = async () =>
    (await runScan(bars.db, query(), { ...OPTIONS, now: () => OVERLAY_NOW })).rows.find(
      (row) => row.symbol === 'AAPL',
    )!.price;

  await withClock(async (advance) => {
    assert.equal(await aaplPrice(), 110);
    advance(61_000);
    state.sessionBars = [overlayBar(120)];
    const release = bars.hold();
    let answered = false;
    const waiting = aaplPrice().then((price) => {
      answered = true;
      return price;
    });
    while (bars.started < 2) await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(answered, false, 'the scan waits for the read');
    release();
    assert.equal(await waiting, 120);

    advance(61_000);
    bars.failWith(new Error('bars down'));
    await captureWarnings(async (warnings) => {
      assert.equal(await aaplPrice(), 100, 'the stored row, not overlaid');
      assert.equal(overlayFailures(warnings), 1);
    });
  });
});

test('a failed refresh keeps the held bars and is logged once', async () => {
  state.baseRows = [baseRow('AAPL', { as_of: OVERLAY_FRIDAY }), baseRow('MSFT', { as_of: OVERLAY_FRIDAY })];
  state.sessionBars = [overlayBar(110)];
  const bars = controlledBarReads(state);
  const aaplPrice = async () =>
    (await runScan(bars.db, query(), { ...OPTIONS, now: () => OVERLAY_NOW })).rows.find(
      (row) => row.symbol === 'AAPL',
    )!.price;

  await withClock(async (advance) => {
    assert.equal(await aaplPrice(), 110);
    advance(16_000);
    bars.failWith(new Error('bars down'));
    await captureWarnings(async (warnings) => {
      const release = bars.hold();
      assert.equal(await aaplPrice(), 110);
      assert.equal(await aaplPrice(), 110);
      release();
      await bars.settled();
      assert.equal(bars.started, 2);
      assert.equal(overlayFailures(warnings), 1, 'one log for the one failed read');

      // The held read still answers, and the next scan tries again.
      assert.equal(await aaplPrice(), 110);
      await bars.settled();
      assert.equal(bars.started, 3);
      assert.equal(overlayFailures(warnings), 2);
    });
  });
});

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

test('a scan stops waiting for a slow first bar read after 3 s and says so; the read answers later scans', async (t) => {
  state.baseRows = [baseRow('AAPL', { as_of: OVERLAY_FRIDAY }), baseRow('MSFT', { as_of: OVERLAY_FRIDAY })];
  state.sessionBars = [overlayBar(110)];
  const bars = controlledBarReads(state);
  const scan = () => runScan(bars.db, query(), { ...OPTIONS, now: () => OVERLAY_NOW });
  const aaplPrice = (result: Awaited<ReturnType<typeof runScan>>) =>
    result.rows.find((row) => row.symbol === 'AAPL')!.price;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const release = bars.hold();

  let answered = false;
  const first = scan().then((result) => {
    answered = true;
    return result;
  });
  // The wait's timer starts in the same turn as the read.
  while (bars.started < 1) await nextTurn();
  t.mock.timers.tick(2_999);
  await nextTurn();
  assert.equal(answered, false, 'the scan waits up to the bound');
  t.mock.timers.tick(1);
  const stored = await first;
  assert.equal(aaplPrice(stored), 100, 'the stored row, not overlaid');
  assert.ok(stored.warnings.includes(SESSION_BAR_OVERLAY_LOADING_WARNING));

  // A scan while the read still runs joins it and waits the same bound.
  let joined = false;
  const second = scan().then((result) => {
    joined = true;
    return result;
  });
  for (let turn = 0; turn < 50 && !joined; turn += 1) {
    t.mock.timers.tick(3_000);
    await nextTurn();
  }
  const alsoStored = await second;
  assert.equal(aaplPrice(alsoStored), 100);
  assert.ok(alsoStored.warnings.includes(SESSION_BAR_OVERLAY_LOADING_WARNING));
  assert.equal(bars.started, 1, 'one read, left running by the scans that stopped waiting');

  release();
  await bars.settled();
  const overlaid = await scan();
  assert.equal(aaplPrice(overlaid), 110);
  assert.ok(!overlaid.warnings.includes(SESSION_BAR_OVERLAY_LOADING_WARNING));
  assert.equal(bars.started, 1, 'the landed read is held');
});

test('a strict scan waits for the first bar read however long it takes', async (t) => {
  state.baseRows = [baseRow('AAPL', { as_of: OVERLAY_FRIDAY }), baseRow('MSFT', { as_of: OVERLAY_FRIDAY })];
  state.sessionBars = [overlayBar(110)];
  const bars = controlledBarReads(state);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const release = bars.hold();

  let answered = false;
  const pending = runScan(bars.db, query(), { ...OPTIONS, now: () => OVERLAY_NOW, strict: true }).then(
    (result) => {
      answered = true;
      return result;
    },
  );
  while (bars.started < 1) await nextTurn();
  t.mock.timers.tick(60_000);
  for (let turn = 0; turn < 10; turn += 1) await nextTurn();
  assert.equal(answered, false, 'still waiting for the read');
  release();
  const result = await pending;
  assert.equal(result.rows.find((row) => row.symbol === 'AAPL')!.price, 110);
  assert.ok(!result.warnings.includes(SESSION_BAR_OVERLAY_LOADING_WARNING));
});

test('paging bounds are enforced at the boundary', async () => {
  const db = fakeDb(state);
  await assert.rejects(
    () => runScan(db, query({ offset: -1 }), OPTIONS),
    ScanValidationError,
  );
  await assert.rejects(() => runScan(db, query({ limit: 501 }), OPTIONS), ScanValidationError);
  await assert.rejects(() => runScan(db, query({ limit: -1 }), OPTIONS), ScanValidationError);
  await assert.rejects(() => runScan(db, query({ limit: 1.5 }), OPTIONS), ScanValidationError);
});

test('limit zero returns every match rather than a page', async () => {
  const db = fakeDb(state);
  const all = await runScan(db, query({ limit: 0, sort: 'symbol', direction: 'asc' }), OPTIONS);
  assert.equal(all.total, 2);
  assert.equal(all.rows.length, 2, 'an unpaginated scan is not sliced');

  // The Next app merges these rows with crypto groups the lake does not hold, so a global sort and
  // page number can only be decided once both sides are in hand.
  const page = await runScan(db, query({ limit: 1, sort: 'symbol', direction: 'asc' }), OPTIONS);
  assert.equal(page.rows.length, 1);
});

test('an unpaginated scan above the row ceiling is refused, not truncated', async () => {
  const db = fakeDb(state);
  await assert.rejects(
    () => runScan(db, query({ limit: 0 }), { ...OPTIONS, maxRows: 1 }),
    ScanValidationError,
  );
});

test('an empty snapshot is unavailable, not an empty market', async () => {
  state.baseRows = [];
  await assert.rejects(() => runScan(fakeDb(state), query(), OPTIONS), ScanUnavailableError);
});

test('a rebuilding snapshot reports missing symbols instead of presenting a two-stock universe', async () => {
  state.missingSnapshots = 12_000;
  const result = await runScan(fakeDb(state), query(), OPTIONS);
  assert.equal(result.total, 2);
  assert.ok(result.warnings.some((warning) => warning.includes('12000 are awaiting snapshots')));
  await assert.rejects(
    () => runScan(fakeDb(state), query(), { ...OPTIONS, strict: true }),
    /Results are incomplete/,
  );
});

test('compatible snapshots remain usable while additive high/low metrics are rebuilding', async () => {
  state.baseRows = state.baseRows.map((row) => ({ ...row, algo_version: 'scanner-v4' }));
  const result = await runScan(fakeDb(state), query(), { ...OPTIONS, strict: true });
  assert.equal(result.total, 2);
  assert.deepEqual(result.warnings, []);

  const highs = query({ fieldFilters: [{ field: 'newHigh', operator: 'is', value: '52W' }] });
  const partial = await runScan(fakeDb(state), highs, OPTIONS);
  assert.ok(partial.warnings.some((warning) => warning.includes('calculated for 2 symbols')));
  await assert.rejects(
    () => runScan(fakeDb(state), highs, { ...OPTIONS, strict: true }),
    /Price high\/low data/,
  );
});

test('the last upgrade cannot mark an older cached high/low result complete', async () => {
  state.baseRows = state.baseRows.map((row) => ({ ...row, algo_version: 'scanner-v4' }));
  const db = fakeDb(state);
  await runScan(db, query(), OPTIONS);
  state.afterWatermarkRead = () => {
    state.baseRows = state.baseRows.map((row) => ({
      ...row,
      algo_version: SCANNER_ALGO_VERSION,
      metric_values: { 'High.52W': 101 },
    }));
    advanceSnapshot(state, '2026-01-02T00:00:00.000Z');
  };
  const highs = query({ fieldFilters: [{ field: 'newHigh', operator: 'is', value: '52W' }] });
  await assert.rejects(
    () => runScan(db, highs, { ...OPTIONS, strict: true }),
    /Price high\/low data/,
  );
  const refreshed = await runScan(db, highs, { ...OPTIONS, strict: true });
  assert.equal(refreshed.total, 2);
  assert.deepEqual(refreshed.warnings, []);
});

/**
 * Registers a base-row cache case twice: with the per-source reads (the default) and with
 * `SCANNER_BASE_ROWS_BY_SOURCE=0`, the single joined read the flag rolls back to.
 */
const cacheTest = (
  name: string,
  ...args: [(bySource: boolean) => Promise<void>] | [{ timeout: number }, (bySource: boolean) => Promise<void>]
): void => {
  const [options, body] = args.length === 1 ? [{}, args[0]] : args;
  for (const bySource of [true, false]) {
    test(`${name} (by source ${bySource ? 'on' : 'off'})`, options, async () => {
      config.baseRowsBySource = bySource;
      await body(bySource);
    });
  }
};

cacheTest('queue changes invalidate cached completeness even when metric rows are unchanged', async () => {
  const db = fakeDb(state);
  await runScan(db, query(), OPTIONS);
  state.missingSnapshots = 1;
  await assert.rejects(
    () => runScan(db, query(), { ...OPTIONS, strict: true }),
    /1 are awaiting snapshots/,
  );
  // A one-bar series is removed from the queue without ever receiving a snapshot.
  state.missingSnapshots = 0;
  const complete = await runScan(db, query(), { ...OPTIONS, strict: true });
  assert.equal(complete.total, 2);
  assert.deepEqual(complete.warnings, []);
  assert.equal(state.baseLoads, 3);
});

cacheTest('the base row set is cached until the snapshot or the fundamentals move', async (bySource) => {
  const db = fakeDb(state);
  await runScan(db, query(), OPTIONS);
  await runScan(db, query({ offset: 50 }), OPTIONS);
  // The UI re-runs the whole query for every page, so paging must not re-read the universe.
  assert.equal(state.baseLoads, 1);

  advanceSnapshot(state, '2026-01-02T00:00:00.000Z');
  await runScan(db, query(), OPTIONS);
  assert.equal(state.baseLoads, 2);

  // A fundamentals refresh changes what a scan should return even though no candle moved.
  // By source, that re-reads the fundamentals alone and re-joins the snapshot rows already held.
  state.fundamentalsWatermark = '2026-01-03T00:00:00.000Z';
  await runScan(db, query(), OPTIONS);
  assert.equal(state.baseLoads, bySource ? 2 : 3);
  if (bySource) assert.equal(state.fundamentalsLoads, 2);

  // So does a directory refresh: it supplies the market of every fund and receipt.
  state.directoryWatermark = '2026-01-04T00:00:00.000Z';
  await runScan(db, query(), OPTIONS);
  assert.equal(state.baseLoads, bySource ? 2 : 4);
  if (bySource) assert.deepEqual([state.fundamentalsLoads, state.directoryLoads], [2, 2]);
});

cacheTest('a change in what awaits a snapshot is never answered from held rows', async () => {
  const db = fakeDb(state);
  await runScan(db, query(), OPTIONS);
  assert.equal(state.baseLoads, 1);
  // An interactive scan, which may ride held rows for a moved value, must still re-read here: the
  // count it reports is the completeness of the set, not a value in it.
  state.missingSnapshots = 3;
  const result = await runScan(db, query(), OPTIONS);
  assert.equal(state.baseLoads, 2);
  assert.ok(result.warnings.some((warning) => warning.includes('3 are awaiting snapshots')));
});

// Bounded like the rebuild test below: a regression blocks the first scan on the held read forever.
cacheTest('a fundamentals refresh is answered from the rows already held', { timeout: 5_000 }, async (bySource) => {
  const db = fakeDb(state);
  const marketCapFilter = query({
    fieldFilters: [{ field: 'marketCap', operator: 'gt', value: '0' }],
  });
  const before = await runScan(db, marketCapFilter, OPTIONS);
  assert.equal(before.total, 2);
  assert.equal(state.baseLoads, 1);

  // A session refresh: the worker rewrites the rows whose market cap moved, and the prune drops
  // AAPL. Neither adds or removes a metrics row. The re-read is held open the way the real one is,
  // 2.5-7.6s on production on 2026-10-02.
  let release = (): void => {};
  state.holdBaseLoad = new Promise<void>((resolve) => {
    release = () => resolve();
  });
  state.fundamentalsWatermark = '2026-01-02T00:00:00.000Z';
  state.fundamentalsCount = 1;
  state.baseRows = state.baseRows.map((row) =>
    row.symbol === 'AAPL' ? { ...row, market: null, sector: null, fundamental_values: null } : row,
  );

  try {
    const during = await runScan(db, marketCapFilter, OPTIONS);
    assert.equal(during.total, 2, 'answered from the held rows without waiting');
    // By source, the re-read is the fundamentals statement and the snapshot rows are not read.
    const reads = () => (bySource ? state.fundamentalsLoads : state.baseLoads);
    assert.equal(reads(), 2, 'and started exactly one re-read');
    assert.equal(state.baseLoads, bySource ? 1 : 2);
    assert.equal(state.deltaLoads, 0, 'a joined-table move is never patched by a metrics delta');

    const alsoDuring = await runScan(db, marketCapFilter, OPTIONS);
    assert.equal(alsoDuring.total, 2);
    assert.equal(reads(), 2, 'the in-flight re-read is shared, never duplicated');
  } finally {
    release();
    state.holdBaseLoad = undefined;
  }

  // An export refuses a set it cannot certify, so it reads the refreshed fundamentals itself.
  const strict = await runScan(db, marketCapFilter, { ...OPTIONS, strict: true });
  assert.deepEqual(
    strict.rows.map((row) => row.symbol),
    ['MSFT'],
  );
});

cacheTest('a deletion invalidates the cache even though no timestamp moved', async () => {
  const db = fakeDb(state);
  await runScan(db, query(), OPTIONS);
  state.baseRows = [baseRow('AAPL')];
  state.metricsCount = 1;
  const result = await runScan(db, query(), OPTIONS);
  assert.equal(state.baseLoads, 2);
  assert.equal(result.total, 1);
});

// Bounded: if the staleness path regresses, the first scan blocks on the held re-read forever.
// Without the timeout that hangs the whole file instead of naming the test that broke.
cacheTest('a rebuild is answered from the rows already held rather than waiting for the re-read', { timeout: 5_000 }, async () => {
  const db = fakeDb(state);
  await runScan(db, query(), OPTIONS);
  assert.equal(state.baseLoads, 1);

  // What an algo-version bump looks like from here: the worker rewrites every row, so the metrics
  // stamp is new on each request while the row set and the queue are untouched. Hold the re-read
  // open the way the real one is -- it reads the whole universe and took 4s to past 20s in
  // production on 2026-09-14, which is what timed the app out on a release that was correct.
  let release = (): void => {};
  state.holdBaseLoad = new Promise<void>((resolve) => {
    release = () => resolve();
  });
  advanceSnapshot(state, '2026-01-02T00:00:00.000Z');

  // Released in `finally`: a held gate that outlives a failure would hang every test after it.
  try {
    const during = await runScan(db, query(), OPTIONS);
    assert.equal(during.total, 2, 'answered without waiting for the re-read');
    assert.equal(state.baseLoads, 2, 'and started exactly one');

    // A second scan while that one is still running must ride it, not open another.
    advanceSnapshot(state, '2026-01-03T00:00:00.000Z');
    const alsoDuring = await runScan(db, query(), OPTIONS);
    assert.equal(alsoDuring.total, 2);
    assert.equal(state.baseLoads, 2, 'the in-flight re-read is shared, never duplicated');
  } finally {
    release();
    state.holdBaseLoad = undefined;
  }
});

/** Runs `body` with `Date.now()` under the test's control, starting at the real time. */
const withClock = async (body: (advance: (ms: number) => void) => Promise<void>): Promise<void> => {
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    await body((ms) => {
      now += ms;
    });
  } finally {
    Date.now = realNow;
  }
};

// Bounded: a regression blocks on the held re-read forever instead of failing.
cacheTest('held rows that scans keep confirming stay servable past a minute', { timeout: 5_000 }, async (bySource) => {
  await withClock(async (advance) => {
    const db = fakeDb(state);
    await runScan(db, query(), OPTIONS);
    // Scans every 50 s find the snapshot unchanged, so the held rows are confirmed current each time.
    advance(50_000);
    await runScan(db, query(), OPTIONS);
    advance(50_000);
    assert.equal(state.baseLoads, 1);

    // A refresh lands 100 s after the load and 50 s after the last confirmation.
    let release = (): void => {};
    state.holdBaseLoad = new Promise<void>((resolve) => {
      release = () => resolve();
    });
    state.fundamentalsWatermark = '2026-01-02T00:00:00.000Z';
    try {
      const during = await runScan(db, query(), OPTIONS);
      assert.equal(during.total, 2, 'answered from the held rows');
      assert.equal(bySource ? state.fundamentalsLoads : state.baseLoads, 2, 'with one re-read behind them');
    } finally {
      release();
      state.holdBaseLoad = undefined;
    }
  });
});

cacheTest('held rows nobody confirmed for a minute are re-read before answering', async (bySource) => {
  await withClock(async (advance) => {
    const db = fakeDb(state);
    await runScan(db, query(), OPTIONS);
    advance(70_000);
    let release = (): void => {};
    state.holdBaseLoad = new Promise<void>((resolve) => {
      release = () => resolve();
    });
    state.fundamentalsWatermark = '2026-01-02T00:00:00.000Z';
    let answered = false;
    const scan = runScan(db, query(), OPTIONS).then((result) => {
      answered = true;
      return result;
    });
    try {
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(answered, false, 'the scan waits for the re-read');
    } finally {
      release();
      state.holdBaseLoad = undefined;
    }
    assert.equal((await scan).total, 2);
    assert.equal(bySource ? state.fundamentalsLoads : state.baseLoads, 2);
  });
});

cacheTest('a strict scan during a rebuild re-reads instead of answering from held rows', async () => {
  const db = fakeDb(state);
  await runScan(db, query(), OPTIONS);
  assert.equal(state.baseLoads, 1);
  advanceSnapshot(state, '2026-01-02T00:00:00.000Z');
  // An export refuses a set it cannot certify, so it must never be handed rows read before the
  // snapshot moved -- it pays the re-read that the interactive scan above is spared.
  await runScan(db, query(), { ...OPTIONS, strict: true });
  assert.equal(state.baseLoads, 2);
});

cacheTest('a rebuild patches the held rows instead of re-reading the universe', async () => {
  const db = fakeDb(state);
  await runScan(db, query(), OPTIONS);
  assert.equal(state.baseLoads, 1);
  assert.equal(state.deltaLoads, 0);

  // One symbol is rewritten, the way the worker rewrites a batch during a version bump.
  state.baseRows = state.baseRows.map((row) =>
    row.symbol === 'MSFT' ? { ...row, close: 555, updated_at: '2026-01-02T00:00:00.000Z' } : row,
  );
  state.metricsWatermark = '2026-01-02T00:00:00.000Z';

  // strict, so the refresh is awaited rather than left running behind the held rows.
  const after = await runScan(db, query(), { ...OPTIONS, strict: true });
  assert.equal(state.deltaLoads, 1, 'the refresh read the delta');
  assert.equal(state.baseLoads - state.deltaLoads, 1, 'and never re-read the universe');
  assert.equal(after.total, 2);
  assert.equal(
    after.rows.find((row) => row.symbol === 'MSFT')?.price,
    555,
    'the rewritten row is the one served',
  );
  assert.ok(
    after.rows.find((row) => row.symbol === 'AAPL'),
    'and the row the delta never returned survived the patch',
  );
});

cacheTest('a patch reports the upgrading count of the universe, not of the delta', async () => {
  state.baseRows = state.baseRows.map((row) => ({ ...row, algo_version: 'scanner-v4' }));
  const db = fakeDb(state);
  const highs = query({ fieldFilters: [{ field: 'newHigh', operator: 'is', value: '52W' }] });
  const before = await runScan(db, highs, OPTIONS);
  assert.ok(before.warnings.some((warning) => warning.includes('for 2 symbols')));

  // Half the universe is rebuilt. The delta returns that one row; the count has to describe both.
  state.baseRows = state.baseRows.map((row) =>
    row.symbol === 'MSFT'
      ? { ...row, algo_version: SCANNER_ALGO_VERSION, updated_at: '2026-01-02T00:00:00.000Z' }
      : row,
  );
  state.metricsWatermark = '2026-01-02T00:00:00.000Z';

  // Reading it off the delta alone would say 0 and call the rebuild finished; keeping the held
  // count would say 2 and never let it finish. Only carrying the set forward gives 1.
  await assert.rejects(
    () => runScan(db, highs, { ...OPTIONS, strict: true }),
    /calculated for 1 symbols/,
  );
  assert.equal(state.deltaLoads, 1);
});

cacheTest('an additive rebuild keeps serving preset extremes to a strict scan', async () => {
  // The universe still holds the previous version's rows, whose extremes are the current definition.
  state.baseRows = state.baseRows.map((row) => ({
    ...row,
    algo_version: 'scanner-v13',
    metric_values: { 'High.52W': 101, 'Low.52W': 90 },
  }));
  const highs = query({ limit: 0, fieldFilters: [{ field: 'newHigh', operator: 'is', value: '52W' }] });
  const result = await runScan(fakeDb(state), highs, { ...OPTIONS, strict: true });
  assert.ok(!result.warnings.some((warning) => warning.includes('still being calculated')));
  assert.equal(result.coverage.localSeries.complete, true);
});

cacheTest('a deletion falls back to a full read without paying for a delta first', async () => {
  const db = fakeDb(state);
  await runScan(db, query(), OPTIONS);
  state.baseRows = [baseRow('AAPL')];
  state.metricsCount = 1;
  const result = await runScan(db, query(), OPTIONS);
  assert.equal(result.total, 1);
  // A merge cannot shrink a set, so this is provable without reading anything.
  assert.equal(state.deltaLoads, 0);
  assert.equal(state.baseLoads, 2);
});

cacheTest('a fundamentals deletion is never patched over by a metrics delta', async (bySource) => {
  // AAPL's metrics predate the watermark, so the inclusive delta bound cannot re-read it: a patch
  // would serve the AAPL row held in the cache, and the row assertion below would see it.
  state.baseRows = state.baseRows.map((row) =>
    row.symbol === 'AAPL' ? { ...row, updated_at: '2025-12-31T00:00:00.000Z' } : row,
  );
  const db = fakeDb(state);
  const marketCapFilter = query({
    fieldFilters: [{ field: 'marketCap', operator: 'gt', value: '0' }],
  });
  const before = await runScan(db, marketCapFilter, OPTIONS);
  assert.equal(before.total, 2);

  // The fundamentals prune removes AAPL's row. A delete moves neither `max(fetched_at)` nor any
  // metrics row, so only the fundamentals count changes -- while, in the same window, the worker
  // rewrites MSFT's metrics. A delta keyed on `metrics.updated_at` never returns AAPL, so patching
  // it would keep the deleted fundamentals attached to AAPL until the next refresh.
  state.fundamentalsCount = 1;
  state.baseRows = state.baseRows.map((row) =>
    row.symbol === 'AAPL'
      ? { ...row, market: null, sector: null, fundamental_values: null }
      : { ...row, close: 555, updated_at: '2026-01-02T00:00:00.000Z' },
  );
  state.metricsWatermark = '2026-01-02T00:00:00.000Z';

  const after = await runScan(db, marketCapFilter, { ...OPTIONS, strict: true });
  // The joined read refuses the delta outright. By source, the delta patches MSFT's metrics and
  // the fundamentals are re-read under their own moved stamp, and every row is re-joined to them --
  // not only the delta's -- so AAPL loses the deleted fundamentals all the same.
  assert.equal(state.deltaLoads, bySource ? 1 : 0, 'a changed fundamentals set must not be answered by a delta alone');
  if (bySource) assert.equal(state.fundamentalsLoads, 2);
  assert.deepEqual(
    after.rows.map((row) => row.symbol),
    ['MSFT'],
    'the pruned symbol no longer matches on fundamentals it does not have',
  );
});

cacheTest('a patch reads from the held stamp, so a row written between two refreshes is not skipped', async () => {
  const db = fakeDb(state);
  await runScan(db, query(), OPTIONS);
  // Two batches land before the next refresh: AAPL at T2, MSFT at T3. The refresh sees only T3 as
  // the current stamp; a delta from there would miss AAPL and still match the row count.
  state.baseRows = state.baseRows.map((row) =>
    row.symbol === 'AAPL'
      ? { ...row, close: 222, updated_at: '2026-01-02T00:00:00.000Z' }
      : { ...row, close: 333, updated_at: '2026-01-03T00:00:00.000Z' },
  );
  state.metricsWatermark = '2026-01-03T00:00:00.000Z';
  const after = await runScan(db, query({ limit: 0 }), { ...OPTIONS, strict: true });
  assert.equal(state.deltaLoads, 1, 'patched');
  assert.deepEqual(
    after.rows.map((row) => [row.symbol, row.price]).sort(),
    [['AAPL', 222], ['MSFT', 333]],
  );
});

cacheTest('a delete and an insert that keep the count are read in full, not patched', async () => {
  const db = fakeDb(state);
  await runScan(db, query(), OPTIONS);
  // MSFT is deleted and NVDA inserted between refreshes: the count stays 2. A delta returns NVDA
  // but can never return the deleted MSFT, so only the merged size shows the held set is wrong.
  state.baseRows = [
    state.baseRows[0]!,
    baseRow('NVDA', { updated_at: '2026-01-02T00:00:00.000Z' }),
  ];
  state.metricsWatermark = '2026-01-02T00:00:00.000Z';
  const after = await runScan(db, query({ limit: 0 }), { ...OPTIONS, strict: true });
  assert.equal(state.deltaLoads, 1, 'the delta was tried');
  assert.equal(state.baseLoads - state.deltaLoads, 2, 'then the snapshot was read in full');
  assert.deepEqual(after.rows.map((row) => row.symbol).sort(), ['AAPL', 'NVDA']);
});

test('by source: a refresh that fails after patching leaves the held entry as it was', async () => {
  const db = fakeDb(state);
  await runScan(db, query(), OPTIONS);
  // The entry a concurrent scan would be answered from, the same object the cache holds.
  const held = await loadBaseRowsCached(db, 'stocks', false);
  const snapshot = (entry: typeof held) => ({
    metrics: [...(entry.metricsRows ?? new Map()).values()].map((row) => [row.symbol, row.price, row.algoVersion]),
    rows: entry.rows.map((row) => [row.symbol, row.price]),
    upgrading: entry.upgrading,
    upgradingSymbols: [...entry.upgradingSymbols],
  });
  const before = snapshot(held);
  assert.deepEqual(before.upgradingSymbols, []);

  // One refresh patches MSFT (rewritten at an older version, so it joins the upgrading set) and
  // then fails on the fundamentals read that the same refresh needs.
  state.baseRows = state.baseRows.map((row) =>
    row.symbol === 'MSFT'
      ? { ...row, close: 555, algo_version: 'scanner-v4', updated_at: '2026-01-02T00:00:00.000Z' }
      : row,
  );
  state.metricsWatermark = '2026-01-02T00:00:00.000Z';
  state.fundamentalsWatermark = '2026-01-02T00:00:00.000Z';
  state.failFundamentalsLoad = new Error('fundamentals read failed');
  await assert.rejects(
    () => runScan(db, query(), { ...OPTIONS, strict: true }),
    /fundamentals read failed/,
  );
  assert.equal(state.deltaLoads, 1, 'the patch ran before the failure');
  assert.deepEqual(snapshot(held), before);
});

/** Base-row statements issued so far, by kind. */
const loadCounts = () => ({
  metrics: state.baseLoads - state.legacyLoads,
  delta: state.deltaLoads,
  fundamentals: state.fundamentalsLoads,
  directory: state.directoryLoads,
  legacy: state.legacyLoads,
});

test('by source: a fundamentals-only move reads the fundamentals and no snapshot row', async () => {
  const db = fakeDb(state);
  await runScan(db, query(), OPTIONS);
  assert.deepEqual(loadCounts(), { metrics: 1, delta: 0, fundamentals: 1, directory: 1, legacy: 0 });

  state.fundamentalsWatermark = '2026-01-02T00:00:00.000Z';
  state.baseRows = state.baseRows.map((row) =>
    row.symbol === 'AAPL'
      ? { ...row, sector: 'Electronic Technology', fundamental_values: { marketCap: 5_000_000 } }
      : row,
  );
  const after = await runScan(db, query({ limit: 0 }), { ...OPTIONS, strict: true });
  assert.deepEqual(loadCounts(), { metrics: 1, delta: 0, fundamentals: 2, directory: 1, legacy: 0 });
  const aapl = after.rows.find((row) => row.symbol === 'AAPL');
  assert.equal(aapl?.marketCap, 5_000_000, 'the re-read fundamentals are the ones served');
  assert.equal(aapl?.sector, 'Electronic Technology');
});

test('by source: a directory-only move reads the directory and no snapshot row', async () => {
  // A fund: no fundamentals market, so the directory exchange is its market.
  state.baseRows = state.baseRows.map((row) => (row.symbol === 'AAPL' ? { ...row, market: '' } : row));
  const db = fakeDb(state);
  const before = await runScan(db, query({ limit: 0 }), OPTIONS);
  assert.equal(before.rows.find((row) => row.symbol === 'AAPL')?.market, '');

  state.directoryExchanges = { AAPL: 'NYSE Arca' };
  state.directoryWatermark = '2026-01-02T00:00:00.000Z';
  const after = await runScan(db, query({ limit: 0 }), { ...OPTIONS, strict: true });
  assert.deepEqual(loadCounts(), { metrics: 1, delta: 0, fundamentals: 1, directory: 2, legacy: 0 });
  assert.equal(after.rows.find((row) => row.symbol === 'AAPL')?.market, 'NYSE Arca');
  assert.equal(after.rows.find((row) => row.symbol === 'MSFT')?.market, 'NASDAQ');
});

test('by source: a metrics move reads the delta and neither joined source', async () => {
  const db = fakeDb(state);
  await runScan(db, query(), OPTIONS);
  state.baseRows = state.baseRows.map((row) =>
    row.symbol === 'MSFT' ? { ...row, close: 555, updated_at: '2026-01-02T00:00:00.000Z' } : row,
  );
  state.metricsWatermark = '2026-01-02T00:00:00.000Z';
  const after = await runScan(db, query({ limit: 0 }), { ...OPTIONS, strict: true });
  assert.deepEqual(loadCounts(), { metrics: 2, delta: 1, fundamentals: 1, directory: 1, legacy: 0 });
  assert.equal(after.rows.find((row) => row.symbol === 'MSFT')?.price, 555);
  assert.equal(after.rows.find((row) => row.symbol === 'MSFT')?.marketCap, 1_000_000, 'still joined');
  assert.equal(after.rows.find((row) => row.symbol === 'AAPL')?.price, 100);
});

test('by source: a metrics delete reads the whole snapshot again', async () => {
  const db = fakeDb(state);
  await runScan(db, query(), OPTIONS);
  state.baseRows = [baseRow('AAPL')];
  state.metricsCount = 1;
  const after = await runScan(db, query(), OPTIONS);
  assert.equal(after.total, 1);
  assert.deepEqual(loadCounts(), { metrics: 2, delta: 0, fundamentals: 1, directory: 1, legacy: 0 });
});

test('with SCANNER_BASE_ROWS_BY_SOURCE=0 a scan issues the joined statement only', async () => {
  config.baseRowsBySource = false;
  const db = fakeDb(state);
  await runScan(db, query(), OPTIONS);
  state.fundamentalsWatermark = '2026-01-02T00:00:00.000Z';
  await runScan(db, query(), { ...OPTIONS, strict: true });
  assert.deepEqual(loadCounts(), { metrics: 0, delta: 0, fundamentals: 0, directory: 0, legacy: 2 });
});

test('by source: both venues share one fundamentals read, and only stocks read the directory', async () => {
  const db = fakeDb(state);
  const indices = { ...OPTIONS, venue: 'indices' as const };
  await Promise.all([runScan(db, query(), OPTIONS), runScan(db, query(), indices)]);
  assert.deepEqual(loadCounts(), { metrics: 2, delta: 0, fundamentals: 1, directory: 1, legacy: 0 });

  state.fundamentalsWatermark = '2026-01-02T00:00:00.000Z';
  await Promise.all([
    runScan(db, query(), { ...OPTIONS, strict: true }),
    runScan(db, query(), { ...indices, strict: true }),
  ]);
  assert.deepEqual(loadCounts(), { metrics: 2, delta: 0, fundamentals: 2, directory: 1, legacy: 0 });
});

test('by source: a failed fundamentals read keeps the held rows and is retried', async () => {
  const db = fakeDb(state);
  const marketCapFilter = query({
    limit: 0,
    fieldFilters: [{ field: 'marketCap', operator: 'gt', value: '0' }],
  });
  await runScan(db, marketCapFilter, OPTIONS);
  state.fundamentalsWatermark = '2026-01-02T00:00:00.000Z';
  state.baseRows = state.baseRows.map((row) =>
    row.symbol === 'AAPL' ? { ...row, fundamental_values: null } : row,
  );
  state.failFundamentalsLoad = new Error('fundamentals read failed');
  await assert.rejects(
    () => runScan(db, marketCapFilter, { ...OPTIONS, strict: true }),
    /fundamentals read failed/,
  );
  // The held entry is the one read before the move: an interactive scan may still answer from it.
  const held = await runScan(db, marketCapFilter, OPTIONS);
  assert.equal(held.total, 2);

  state.failFundamentalsLoad = undefined;
  const fundamentalsBefore = state.fundamentalsLoads;
  const after = await runScan(db, marketCapFilter, { ...OPTIONS, strict: true });
  assert.equal(state.fundamentalsLoads, fundamentalsBefore + 1, 'a failed read is not held');
  assert.deepEqual(
    after.rows.map((row) => row.symbol),
    ['MSFT'],
  );
});

/** Collects `console.warn` lines for the length of `body`. */
const withWarnings = async (body: (warnings: string[]) => Promise<void>): Promise<void> => {
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(' '));
  };
  try {
    await body(warnings);
  } finally {
    console.warn = original;
  }
};

const settle = async (done: () => boolean): Promise<void> => {
  for (let turn = 0; turn < 100 && !done(); turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(done(), 'settled');
};

/**
 * `fakeDb` with the base-row warm-up's statements recorded in order among the snapshot reads:
 * `prewarm:<mode>` for a pass, `identity` for an identity read, `metrics` for a full metrics read.
 * `failPrewarm` decides which passes throw.
 */
const recordingPrewarm = (failPrewarm: (mode: string) => Error | undefined = () => undefined) => {
  const base = fakeDb(state) as unknown as {
    query: (text: string, params?: unknown[]) => Promise<unknown>;
  };
  const statements: string[] = [];
  const db = {
    query: async (text: string, params?: unknown[]) => {
      const mode = text.match(/pg_prewarm\(relation, '(\w+)'\)/)?.[1];
      if (mode !== undefined) {
        assert.match(text, /^set local statement_timeout = 300000;/, 'each pass is bounded');
        statements.push(`prewarm:${mode}`);
        const failure = failPrewarm(mode);
        if (failure) throw failure;
        // pg's answer to a two-statement query: one result per statement.
        return [{ rows: [] }, { rows: [{ blocks: 86_831 }] }];
      }
      if (text.includes('as metrics_count')) statements.push('identity');
      if (text.includes('metrics.values as metric_values') && params?.[3] === undefined) {
        statements.push('metrics');
      }
      return base.query(text, params);
    },
  } as never;
  return { db, statements };
};

/** Collects `console.log` lines for the length of `body`. */
const withLogs = async (body: (logs: string[]) => Promise<void>): Promise<void> => {
  const logs: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(' '));
  };
  try {
    await body(logs);
  } finally {
    console.log = original;
  }
};

test('the first scan after a start warms the base-row tables before its identity read, once for both venues', async () => {
  const { db, statements } = recordingPrewarm();
  await withLogs(async (logs) => {
    await runScan(db, query(), OPTIONS);
    await runScan(db, query(), { ...OPTIONS, venue: 'indices' });
    advanceSnapshot(state, '2026-01-02T00:00:00.000Z');
    await runScan(db, query(), { ...OPTIONS, strict: true });
    assert.deepEqual(
      logs.filter((line) => line.includes('prewarm')).map((line) => line.replace(/\d+ ms$/, 'N ms')),
      ['[scanner] base-row prewarm: 86831 blocks in N ms'],
    );
  });
  // A scan with rows already held never waits on a warm-up; only the cold start does.
  assert.deepEqual(statements, [
    'prewarm:prefetch',
    'prewarm:buffer',
    'identity',
    'metrics',
    'identity',
    'metrics',
    'identity',
  ]);
});

test('a failed warm-up is logged once and the cold reads go ahead', async () => {
  const { db, statements } = recordingPrewarm(
    () => new Error('function extensions.pg_prewarm(regclass, unknown) does not exist'),
  );
  await withWarnings(async (warnings) => {
    const result = await runScan(db, query(), OPTIONS);
    assert.equal(result.total, 2);
    await runScan(db, query(), { ...OPTIONS, venue: 'indices' });
    assert.deepEqual(
      warnings.map((line) => line.replace(/after \d+ ms/, 'after N ms')),
      [
        '[scanner] base-row prewarm failed after N ms; reading cold: ' +
          'function extensions.pg_prewarm(regclass, unknown) does not exist',
      ],
    );
  });
  assert.deepEqual(statements, [
    'prewarm:prefetch',
    'prewarm:buffer',
    'identity',
    'metrics',
    'identity',
    'metrics',
  ]);
});

test('a build that refuses prefetch still warms the base-row tables into shared buffers', async () => {
  const { db, statements } = recordingPrewarm((mode) =>
    mode === 'prefetch' ? new Error('prefetch is not supported by this build') : undefined,
  );
  await withWarnings(async (warnings) => {
    await runScan(db, query(), OPTIONS);
    assert.deepEqual(warnings, []);
  });
  assert.deepEqual(statements, ['prewarm:prefetch', 'prewarm:buffer', 'identity', 'metrics']);
});

test('by source: a fundamentals read for an older stamp is waited out, never shared', { timeout: 5_000 }, async () => {
  const db = fakeDb(state);
  const indices = { ...OPTIONS, venue: 'indices' as const };
  const marketCaps = (rows: Array<{ symbol: string; marketCap?: number }>) =>
    rows.map((row) => [row.symbol, row.marketCap]);
  await runScan(db, query(), OPTIONS);
  await runScan(db, query(), indices);
  assert.equal(state.fundamentalsLoads, 1, 'both venues share the first read');

  let release = (): void => {};
  state.holdBaseLoad = new Promise<void>((resolve) => {
    release = () => resolve();
  });
  try {
    state.fundamentalsWatermark = '2026-01-02T00:00:00.000Z';
    const stocks = runScan(db, query({ limit: 0 }), { ...OPTIONS, strict: true });
    await settle(() => state.fundamentalsLoads === 2);

    // A second refresh lands while the first read is held. The indices scan read the newer stamp,
    // so the read in flight, started for the older one, is not proof of its rows.
    state.fundamentalsWatermark = '2026-01-03T00:00:00.000Z';
    state.baseRows = state.baseRows.map((row) => ({ ...row, fundamental_values: { marketCap: 7 } }));
    const later = runScan(db, query({ limit: 0, assetGroups: ['indices'] }), { ...indices, strict: true });
    for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(state.fundamentalsLoads, 2, 'one read at a time');

    release();
    state.holdBaseLoad = undefined;
    await stocks;
    const indexRows = await later;
    assert.equal(state.fundamentalsLoads, 3, 'the newer stamp read its own rows after the first');
    assert.deepEqual(marketCaps(indexRows.rows), [['AAPL', 7], ['MSFT', 7]]);
  } finally {
    release();
    state.holdBaseLoad = undefined;
  }
});

test('by source: the shadow compares the joined read with the composed rows', async () => {
  config.baseRowsShadowEvery = 1;
  await withWarnings(async (warnings) => {
    const db = fakeDb(state);
    await runScan(db, query(), OPTIONS);
    await settle(() => warnings.some((line) => line.includes('base-row source shadow')));
    assert.equal(state.legacyLoads, 1);
    assert.deepEqual(warnings, ['[scanner] base-row source shadow: 0 of 2 rows differ']);

    // A mapping the composed path got wrong is counted and named.
    state.legacyRowOverride = (row) => (row.symbol === 'AAPL' ? { ...row, close: 1 } : row);
    state.fundamentalsWatermark = '2026-01-02T00:00:00.000Z';
    await runScan(db, query(), { ...OPTIONS, strict: true });
    await settle(() => warnings.length === 2);
    assert.equal(
      warnings[1],
      '[scanner] base-row source shadow: 1 of 2 rows differ {"venue":"stocks","symbols":["AAPL"]}',
    );
  });
});

test('by source: a scan never waits on the shadow, and one shadow runs at a time', { timeout: 5_000 }, async () => {
  config.baseRowsShadowEvery = 1;
  let release = (): void => {};
  state.holdLegacyLoad = new Promise<void>((resolve) => {
    release = () => resolve();
  });
  await withWarnings(async (warnings) => {
    try {
      const db = fakeDb(state);
      await runScan(db, query(), { ...OPTIONS, strict: true });
      await settle(() => state.legacyLoads === 1);
      state.fundamentalsWatermark = '2026-01-02T00:00:00.000Z';
      const result = await runScan(db, query(), { ...OPTIONS, strict: true });
      assert.equal(result.total, 2, 'answered while the shadow read is held');
      assert.equal(state.fundamentalsLoads, 2);
      assert.equal(state.legacyLoads, 1, 'no second shadow while one runs');
    } finally {
      release();
      state.holdLegacyLoad = undefined;
    }
    await settle(() => warnings.length === 1);
    assert.deepEqual(warnings, ['[scanner] base-row source shadow: 0 of 2 rows differ']);
  });
});

test('by source: the shadow cadence counts refreshes that read fundamentals', async () => {
  config.baseRowsShadowEvery = 2;
  await withWarnings(async () => {
    const db = fakeDb(state);
    await runScan(db, query(), OPTIONS);
    // A metrics move reads no fundamentals, so it does not count.
    advanceSnapshot(state, '2026-01-02T00:00:00.000Z');
    await runScan(db, query(), { ...OPTIONS, strict: true });
    await settle(() => true);
    assert.equal(state.legacyLoads, 0);
    state.fundamentalsWatermark = '2026-01-03T00:00:00.000Z';
    await runScan(db, query(), { ...OPTIONS, strict: true });
    await settle(() => state.legacyLoads === 1);
  });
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

test('both MACD plots are served from the snapshot, current bar and previous', async () => {
  const db = fakeDb(state);
  const result = await runScan(
    db,
    query({
      fieldFilters: [
        {
          field: 'macd',
          operator: 'crossesUp',
          value: '',
          line: 'level',
          timeframe: '1D',
          target: 'macd',
          targetLine: 'signal',
        },
      ],
    }),
    OPTIONS,
  );
  assert.deepEqual(result.warnings, [], 'the snapshot already holds every column this needs');
  assert.equal(state.technicalReads.length, 1);
  const [sql, params] = state.technicalReads[0]!;
  // The level's current bar already rides every row, so three readings are projected. The bare
  // key is the bound parameter either way; which table it is read from is what carries the bar.
  assert.deepEqual(
    [...sql.matchAll(/(previous_values|values) ->> \$(\d+)/g)].map((match) => [
      match[1],
      params[Number(match[2]) - 1],
    ]),
    [
      ['previous_values', 'MACD.macd'],
      ['values', 'MACD.signal'],
      ['previous_values', 'MACD.signal'],
    ],
  );
});

test('a target on its own timeframe is checked against that timeframe, not the filter own', async () => {
  const db = fakeDb(state);
  // Daily RSI against the same symbol's weekly RSI. `1w` is not maintained here, so the weekly
  // side is what has to be reported missing -- proving the target carries its own interval.
  const filters = [
    {
      field: 'rsi' as const,
      operator: 'gt' as const,
      value: '',
      length: '14',
      timeframe: '1D',
      target: 'rsi' as const,
      targetLength: '14',
      targetTimeframe: '1W',
    },
  ];
  const result = await runScan(db, query({ fieldFilters: filters }), OPTIONS);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0]!, /does not maintain RSI\|1W/);
  await assert.rejects(
    () => runScan(db, query({ fieldFilters: filters }), { ...OPTIONS, strict: true }),
    ScanUnavailableError,
  );
});

test('fundamentals that were never loaded fail a strict scan', async () => {
  state.fundamentalsCount = 0;
  const never = await runScan(fakeDb(state), query(), OPTIONS);
  assert.match(never.warnings.join(' '), /never been loaded/);

  clearScannerRowCache();
  await assert.rejects(
    () => runScan(fakeDb(state), query(), { ...OPTIONS, strict: true }),
    ScanUnavailableError,
  );
});

test('fundamentals that are merely old are disclosed, including to a strict scan', async () => {
  state.fundamentalsAgeMs = 40 * 60_000;
  const stale = await runScan(fakeDb(state), query(), OPTIONS);
  assert.match(stale.warnings.join(' '), /40 minutes old/);
  assert.equal(stale.coverage.fundamentals.ageMs, 40 * 60_000);

  clearScannerRowCache();
  // Strict mode stops a scan answering a condition it could not evaluate. Age is a different thing:
  // refusing a purely technical export because market caps are a quarter of an hour behind would be
  // a refusal with nothing wrong behind it.
  const strict = await runScan(fakeDb(state), query(), { ...OPTIONS, strict: true });
  assert.match(strict.warnings.join(' '), /40 minutes old/);
});

test('coverage describes the universe the answer came from', async () => {
  const result = await runScan(fakeDb(state), query(), OPTIONS);
  assert.equal(result.coverage.universe, 2);
  assert.equal(result.coverage.matched, 2);
  assert.equal(result.coverage.asOf, 1_700_000_000_000);
  assert.equal(result.coverage.fundamentals.symbols, 2);
  assert.equal(result.coverage.fundamentals.lastRunStatus, 'succeeded');
});

/**
 * The volume-scored S/R levels moved out of the per-scan refine pass and into the snapshot, because
 * they expose no filter-facing parameter. These tests pin the two things that move can silently
 * regress: that the values are read as ordinary snapshot columns, and that the traded-value cap no
 * longer stands between the filter and the market.
 */

/** A technicals read that answers whatever bare keys the scan projected, per symbol. */
const withTechnicals = (
  base: FakeState,
  bySymbol: Record<string, Record<string, number>>,
) =>
  ({
    query: async (text: string, params: unknown[] = []) => {
      if (text.includes('from public.scanner_metrics') && text.includes(' as "c0"')) {
        base.technicalReads.push([text, params]);
        const keys = parseTechnicalProjectionKeys(text, params);
        return {
          rows: Object.entries(bySymbol).map(([symbol, values]) => {
            const row: Record<string, unknown> = { symbol };
            keys.forEach((key, index) => {
              row[`c${index}`] = values[key] ?? null;
            });
            return row;
          }),
        };
      }
      return (await fakeDb(base).query(text, params)) as { rows: unknown[] };
    },
  }) as never;

/** Production maintains `1d,1w,1M,1h,4h`; the shared OPTIONS deliberately maintains less. */
const WEEKLY_OPTIONS = { ...OPTIONS, maintainedIntervals: ['1d', '1w', '1h'] };

const volumeSupportQuery = (from: string, to: string) =>
  query({
    limit: 0,
    fieldFilters: [
      {
        field: 'srVolumeSupportDistance',
        operator: 'between',
        value: from,
        valueTo: to,
      },
    ] as never,
  });

test('a volume-scored S/R filter is served from the snapshot, not from candle history', async () => {
  const db = withTechnicals(state, {
    AAPL: { SRVZS: 99.5, 'SRVZS.score': 7, 'SRVZS.tiers': 7 },
    MSFT: { SRVZS: 99.5, 'SRVZS.score': 5, 'SRVZS.tiers': 1 },
  });
  const result = await runScan(db, volumeSupportQuery('-1', '1'), WEEKLY_OPTIONS);

  const projected = state.technicalReads.flatMap(([, params]) => params.slice(3) as string[]);
  // The merged zone keys, plus the per-tier keys a row written before the rework answers from.
  for (const column of ['SRVZOK', 'SRVZS', 'SRVZS.score', 'SRVZS.tiers', 'SRVS', 'SRVS@M']) {
    assert.ok(projected.includes(column), `${column} is projected as a snapshot column`);
  }
  assert.deepEqual(
    state.technicalReads.map(([, params]) => params[1]),
    ['1d'],
    'and the zones are read from the daily snapshot row, where all three tiers are derived',
  );
  assert.equal(
    result.coverage.localSeries.complete,
    true,
    'nothing was rebuilt per scan, so nothing could be truncated',
  );
  assert.equal(
    result.warnings.filter((warning) => warning.includes('most-traded')).length,
    0,
    'and the truncation warning must not fire',
  );
});

test('completed empty S/R Vol zones do not answer from legacy per-tier levels', async () => {
  const db = withTechnicals(state, {
    AAPL: { SRVZOK: 1, SRVS: 99.5, SRVR: 100.5 },
    MSFT: { SRVS: 99.5, SRVR: 100.5 },
  });

  const result = await runScan(db, volumeSupportQuery('-1', '1'), WEEKLY_OPTIONS);

  assert.deepEqual(
    result.rows.map((row) => row.symbol),
    ['MSFT'],
    'a completed no-zone row is excluded while a genuinely older row keeps its fallback',
  );
  assert.equal(result.coverage.localSeries.complete, true);
});
test('a thinly traded name is not hidden by the traded-value ordering', async () => {
  // The defect this pins: the cap ranked candidates by turnover, and distance to a support level is
  // uncorrelated with turnover, so the least liquid matches were dropped first. Same shape as the
  // "MACD Divergence buy returns nothing" bug that moved Supertrend into the snapshot.
  state.baseRows = [
    baseRow('MEGA', { quote_volume: 500_000_000 }),
    baseRow('TINY', { quote_volume: 12_000 }),
  ];
  state.metricsCount = 2;
  const db = withTechnicals(state, {
    // Only the illiquid name sits within 1% of its support zone.
    MEGA: { SRVZS: 80 },
    TINY: { SRVZS: 99.5 },
  });

  const result = await runScan(db, volumeSupportQuery('-1', '1'), WEEKLY_OPTIONS);
  assert.deepEqual(
    result.rows.map((row) => row.symbol),
    ['TINY'],
    'the match survives regardless of how little it trades',
  );
});

/** The chart dialog's own S/R Vol inputs, which is what a /scanner zone filter opens on. */
const ZONE_OPTIONS = {
  pivotBars: 20,
  maxLevels: 8,
  minScore: 2,
  lookbackBars: 300,
  fibWeightPercent: 30,
  mergePercent: 3.31,
};
const ZONE_SIGNATURE = '@20:8:2:300:30:3.31';

const dialledZoneQuery = () =>
  query({
    limit: 0,
    fieldFilters: [
      {
        field: 'srVolumeSupportDistance',
        operator: 'between',
        value: '-1',
        valueTo: '1',
        volumeZoneOptions: ZONE_OPTIONS,
      },
    ] as never,
  });

test('a zone geometry nothing has computed yet asks for its sweep, not for an empty table', async () => {
  // The defect this pins. `stripScannerLocalFilters` keeps snapshot-answered filters on purpose, so
  // the shared candidate pass still applied this one -- and a geometry with no values yet answers
  // `undefined` on every row, so it dropped the whole universe. Nothing was left to count as
  // pending, so no sweep was claimed; and the claim is the only thing that starts one, so the
  // geometry stayed dark behind an empty table reporting itself complete.
  const db = withTechnicals(state, {
    // Only the shipped geometry's keys are written, which is exactly the state before a sweep.
    AAPL: { SRVZS: 99.5 },
    MSFT: { SRVZS: 99.5 },
  });
  const result = await runScan(db, dialledZoneQuery(), WEEKLY_OPTIONS);

  const projected = state.technicalReads.flatMap(([, params]) => params.slice(3) as string[]);
  assert.ok(
    projected.includes(`SRVZOK${ZONE_SIGNATURE}`),
    'the ready marker is projected, or nothing could tell pending apart from "no zone here"',
  );
  assert.deepEqual(result.rows, [], 'no row can match a geometry whose values are not written yet');
  assert.equal(
    result.warnings.some((warning) => /being calculated/.test(warning)),
    true,
    'and the empty table is disclosed rather than read as "no matches"',
  );
  assert.deepEqual(result.coverage.localSeries, {
    candidates: 2,
    evaluated: 0,
    complete: false,
  });
  assert.ok(
    state.writes.some(
      ([text, params]) =>
        text.includes('update public.scanner_volume_zone_settings') &&
        text.includes('swept_at') &&
        (params[1] as string[]).includes(ZONE_SIGNATURE),
    ),
    'the sweep is claimed for this geometry',
  );
  assert.ok(
    state.writes.some(([text]) => text.includes('insert into public.scanner_refresh_queue')),
    'and the claim re-queues the universe, which is what actually computes it',
  );
});

test('a dialled zone geometry does not suppress another condition\'s sweep', async () => {
  // The candidate pass every other condition's coverage count is taken over keeps snapshot-answered
  // filters -- see `stripScannerLocalFilters`. A dialled zone geometry answers `undefined` on every
  // row until its own sweep lands, so leaving it in that pass empties the candidate set and the
  // trend-line count then sees nobody: no pending rows, no claim, no sweep, and the trend-line
  // geometry is the one left dark. The zone filter is the poison here, not the victim.
  const db = withTechnicals(state, {
    // Trend-line values are absent, so the trend-line sweep is exactly what should be claimed.
    AAPL: { SRVZS: 99.5 },
    MSFT: { SRVZS: 99.5 },
  });
  const combined = query({
    limit: 0,
    fieldFilters: [
      {
        field: 'srVolumeSupportDistance',
        operator: 'between',
        value: '-1',
        valueTo: '1',
        volumeZoneOptions: ZONE_OPTIONS,
      },
      { field: 'trendlineResistanceDistance', operator: 'near', value: '5', timeframe: '1D' },
    ] as never,
  });
  const result = await runScan(db, combined, WEEKLY_OPTIONS);

  assert.ok(
    state.writes.some(
      ([text]) =>
        text.includes('update public.scanner_trendline_settings') && text.includes('swept_at'),
    ),
    'the trend-line sweep is claimed even though the zone filter can match nothing yet',
  );
  assert.ok(
    result.warnings.some((warning) => /Auto trend lines are being calculated/.test(warning)),
    'and the trend-line wait is disclosed rather than hidden behind the empty zone result',
  );
  assert.equal(result.coverage.localSeries.complete, false);
});

for (const extreme of [
  { field: 'priceRangePercent', operator: 'lte', value: '10', length: '30D' },
  { field: 'percentOffHigh', operator: 'lte', value: '5', length: '30D' },
]) {
  test(`a custom-window ${extreme.field} chip does not suppress another condition's sweep`, async () => {
    // A 30-day window's levels reach the rows only in `enrichScannerCustomExtremes`, after the
    // coverage passes. Judged inside them, the chip matches no row, the trend-line count sees
    // nobody, and the trend-line sweep is never claimed.
    const db = withTechnicals(state, { AAPL: {}, MSFT: {} });
    const combined = query({
      limit: 0,
      fieldFilters: [
        extreme,
        { field: 'trendlineResistanceDistance', operator: 'near', value: '5', timeframe: '1D' },
      ] as never,
    });
    const result = await runScan(db, combined, WEEKLY_OPTIONS);

    assert.ok(
      state.writes.some(
        ([text]) =>
          text.includes('update public.scanner_trendline_settings') && text.includes('swept_at'),
      ),
      'the trend-line sweep is claimed even though the window has not been read yet',
    );
    assert.ok(
      result.warnings.some((warning) => /Auto trend lines are being calculated/.test(warning)),
      'and the trend-line wait is disclosed',
    );
    assert.equal(result.coverage.localSeries.complete, false);
  });
}

test('a Price range chip on a precomputed window reads both sides from the base rows', async () => {
  state.baseRows = state.baseRows.map((row) => ({
    ...row,
    metric_values: { 'High.1M': row.symbol === 'AAPL' ? 108 : 140, 'Low.1M': 100 },
  }));
  const request = query({
    fieldFilters: [{ field: 'priceRangePercent', operator: 'lte', value: '10', length: '1M' }],
  });
  const result = await runScan(fakeDb(state), request, OPTIONS);
  assert.deepEqual(
    result.rows.map(({ symbol }) => symbol),
    ['AAPL'],
  );
  assert.equal(result.coverage.localSeries.complete, true);
});

test('a swept zone geometry answers from its own keys and costs no further sweep', async () => {
  const db = withTechnicals(state, {
    // AAPL carries the dialled geometry; its shipped-geometry key is deliberately out of range, so
    // a fall-through to the bare keys would fail this rather than pass it quietly.
    AAPL: { [`SRVZS${ZONE_SIGNATURE}`]: 99.5, [`SRVZOK${ZONE_SIGNATURE}`]: 1, SRVZS: 80 },
    // MSFT was searched and has no support zone under this geometry, which is not the same as
    // pending: the marker is what says so.
    MSFT: { [`SRVZOK${ZONE_SIGNATURE}`]: 1, SRVZS: 99.5 },
  });
  const result = await runScan(db, dialledZoneQuery(), WEEKLY_OPTIONS);

  assert.deepEqual(
    result.rows.map((row) => row.symbol),
    ['AAPL'],
    'the dialled geometry answers, and the shipped geometry is never quoted in its place',
  );
  assert.equal(result.coverage.localSeries.complete, true);
  assert.equal(
    state.writes.some(([text]) => text.includes('insert into public.scanner_refresh_queue')),
    false,
    'a geometry the snapshot already carries re-queues nothing',
  );
});

test('coverage reports a complete search when no condition is rebuilt per scan', async () => {
  const db = fakeDb(state);
  const result = await runScan(db, query({ limit: 0 }), OPTIONS);
  assert.deepEqual(result.coverage.localSeries, {
    candidates: 0,
    evaluated: 0,
    complete: true,
  });
});

const withCustomExtremes = (base: FakeState, incomplete: string[] = []) => ({
  query: async (text: string, params: unknown[] = []) => {
    if (text.includes('as windows(symbol, period, as_of, opened')) {
      const symbols = params[1] as string[];
      const periods = params[2] as string[];
      return {
        rows: symbols.map((symbol, index) => ({
          symbol, period: periods[index], high: 200, low: 100,
          complete: !incomplete.includes(symbol),
        })),
      };
    }
    return fakeDb(base).query(text, params);
  },
}) as never;

const customLowQuery = () => query({
  limit: 0,
  fieldFilters: [{ field: 'percentAboveLow', operator: 'between', value: '30', valueTo: '35', length: '50W' }],
});

test('custom price percentages search the whole universe in strict mode regardless of the technical cap', async () => {
  state.baseRows = Array.from({ length: 2_501 }, (_, index) => baseRow(`S${index}`, {
    close: index === 2_500 ? 133 : 150,
    quote_volume: index === 2_500 ? 1 : 1_000_000,
  }));
  state.metricsCount = state.baseRows.length;
  const result = await runScan(withCustomExtremes(state), customLowQuery(), {
    ...OPTIONS, strict: true, refineMaxCandidates: 1,
  });
  assert.equal(result.coverage.universe, 2_501);
  assert.deepEqual(result.coverage.localSeries, { candidates: 2_501, evaluated: 2_501, complete: true });
  assert.equal(result.total, 1);
  assert.equal(result.rows[0].symbol, 'S2500');
  assert.deepEqual(result.warnings, []);
});

test('custom periods can enrich compatible baseline snapshots without waiting for a version rebuild', async () => {
  state.baseRows = state.baseRows.map((row) => ({ ...row, algo_version: 'scanner-v4', close: 133 }));
  const result = await runScan(withCustomExtremes(state), customLowQuery(), { ...OPTIONS, strict: true });
  assert.equal(result.total, 2);
  assert.deepEqual(result.warnings, []);
});

test('a custom window missing history warns on interactive scans and refuses strict exports', async () => {
  state.baseRows = state.baseRows.map((row) => ({ ...row, close: 133 }));
  const db = withCustomExtremes(state, ['MSFT']);
  const result = await runScan(db, customLowQuery(), OPTIONS);
  assert.equal(result.coverage.universe, 2);
  assert.equal(result.total, 1);
  assert.deepEqual(result.coverage.localSeries, { candidates: 2, evaluated: 1, complete: false });
  assert.match(result.warnings.join(' '), /unavailable for 1 of 2 candidates/);
  await assert.rejects(() => runScan(db, customLowQuery(), { ...OPTIONS, strict: true }), ScanUnavailableError);
  const unfiltered = await runScan(db, query(), { ...OPTIONS, strict: true });
  assert.equal(unfiltered.total, 2);
  assert.deepEqual(unfiltered.warnings, []);
});

/** Answers the window SQL with one row shape per symbol, as `selectDailyExtremeWindows` reads it. */
const withWindowRows = (base: FakeState, shapes: Record<string, Record<string, unknown>>) => ({
  query: async (text: string, params: unknown[] = []) => {
    if (text.includes('as windows(symbol, period, as_of, opened')) {
      const symbols = params[1] as string[];
      const periods = params[2] as string[];
      const asOfs = params[3] as number[];
      return {
        rows: symbols.map((symbol, index) => ({
          symbol, period: periods[index], as_of: asOfs[index], ...shapes[symbol],
        })),
      };
    }
    return fakeDb(base).query(text, params);
  },
}) as never;
const WINDOW_LEVELS = { high: 101, low: 90, complete: true, predates: true, newest: null };
/** No stored candle at the opening, and the lake's marker proves the listing is that young. */
const WINDOW_LISTED_INSIDE = {
  high: null, low: null, complete: false, predates: false, newest: 1_700_000_000_000,
  first_time: 1_699_000_000_000, first_trade_time: 1_699_000_000_000, history_start_time: null,
};
const WINDOW_STALE = { high: 150, low: 90, complete: false, predates: true, newest: null };
const LISTED_INSIDE_30D =
  '1 of 2 candidates listed after the 30D window opened, so these conditions cannot match them.';

test('a listing younger than the window never refuses a strict export', async () => {
  const highs = query({ limit: 0, fieldFilters: [{ field: 'newHigh', operator: 'is', value: '30D' }] });
  const db = withWindowRows(state, { AAPL: WINDOW_LEVELS, MSFT: WINDOW_LISTED_INSIDE });
  const result = await runScan(db, highs, { ...OPTIONS, strict: true });
  assert.deepEqual(result.rows.map(({ symbol }) => symbol), ['AAPL']);
  assert.deepEqual(result.coverage.localSeries, { candidates: 1, evaluated: 1, complete: true });
  assert.deepEqual(result.warnings, [LISTED_INSIDE_30D], 'disclosed, not refused');
});

test('a long-listed series the lake never deepened refuses a strict export', async () => {
  const highs = query({ limit: 0, fieldFilters: [{ field: 'newHigh', operator: 'is', value: '30D' }] });
  // Current and stored only from inside the window, but Yahoo lists it in 1995: never backfilled.
  const db = withWindowRows(state, {
    AAPL: WINDOW_LEVELS,
    MSFT: { ...WINDOW_LISTED_INSIDE, first_trade_time: Date.UTC(1995, 1, 1, 14, 30) },
  });
  const interactive = await runScan(db, highs, OPTIONS);
  assert.deepEqual(interactive.coverage.localSeries, { candidates: 2, evaluated: 1, complete: false });
  assert.deepEqual(interactive.warnings, [
    'Price high/low data (30D) is unavailable for 1 of 2 candidates because the requested daily history is missing or incomplete. Results are incomplete.',
  ]);
  await assert.rejects(
    () => runScan(db, highs, { ...OPTIONS, strict: true }),
    (error: Error) =>
      error instanceof ScanUnavailableError && /unavailable for 1 of 2 candidates/.test(error.message),
  );
  // Without any marker the lake cannot tell, so the series stays incomplete too.
  clearScannerRowCache();
  await assert.rejects(
    () =>
      runScan(
        withWindowRows(state, {
          AAPL: WINDOW_LEVELS,
          MSFT: { ...WINDOW_LISTED_INSIDE, first_trade_time: null },
        }),
        highs,
        { ...OPTIONS, strict: true },
      ),
    /unavailable for 1 of 2 candidates/,
  );
});

test('a stale window still refuses a strict export, without the permanent disclosure', async () => {
  state.baseRows = [...state.baseRows, baseRow('NVDA')];
  state.metricsCount = state.baseRows.length;
  const highs = query({ limit: 0, fieldFilters: [{ field: 'newHigh', operator: 'is', value: '30D' }] });
  const db = withWindowRows(state, {
    AAPL: WINDOW_LEVELS, MSFT: WINDOW_LISTED_INSIDE, NVDA: WINDOW_STALE,
  });
  const interactive = await runScan(db, highs, OPTIONS);
  assert.deepEqual(interactive.coverage.localSeries, { candidates: 2, evaluated: 1, complete: false });
  assert.deepEqual(interactive.warnings, [
    'Price high/low data (30D) is unavailable for 1 of 2 candidates because the requested daily history is missing or incomplete. Results are incomplete.',
    '1 of 3 candidates listed after the 30D window opened, so these conditions cannot match them.',
  ]);
  await assert.rejects(
    () => runScan(db, highs, { ...OPTIONS, strict: true }),
    (error: Error) =>
      error instanceof ScanUnavailableError &&
      /unavailable for 1 of 2 candidates/.test(error.message) &&
      !/listed after/.test(error.message),
  );
});

test('a preset row the snapshot left empty refuses a strict export only while it is pending', async () => {
  state.baseRows = state.baseRows.map((row) =>
    row.symbol === 'AAPL' ? { ...row, metric_values: { 'High.1M': 101, 'Low.1M': 90 } } : row,
  );
  const highs = query({ limit: 0, fieldFilters: [{ field: 'newHigh', operator: 'is', value: '1M' }] });
  const young = await runScan(
    withWindowRows(state, { MSFT: WINDOW_LISTED_INSIDE }),
    highs,
    { ...OPTIONS, strict: true },
  );
  assert.deepEqual(young.rows.map(({ symbol }) => symbol), ['AAPL']);
  assert.deepEqual(young.coverage.localSeries, { candidates: 1, evaluated: 1, complete: true });
  assert.deepEqual(young.warnings, [
    '1 of 2 candidates listed after the 1M window opened, so these conditions cannot match them.',
  ]);

  clearScannerRowCache();
  await assert.rejects(
    () => runScan(withWindowRows(state, { MSFT: WINDOW_STALE }), highs, { ...OPTIONS, strict: true }),
    /\(1M\) is unavailable for 1 of 2 candidates/,
  );
});

test('a custom-window read that outlasts the pending budget answers pending, then serves the poll', async () => {
  state.baseRows = state.baseRows.map((row) => ({ ...row, close: 133 }));
  const extremes = withCustomExtremes(state) as { query: (text: string, params?: unknown[]) => unknown };
  let release = (): void => {};
  const held = new Promise<void>((resolve) => {
    // A scan that wrongly waits fails the assertion below instead of hanging.
    const failSafe = setTimeout(resolve, 500);
    release = () => {
      clearTimeout(failSafe);
      resolve();
    };
  });
  let windowReads = 0;
  const db = {
    query: async (text: string, params: unknown[] = []) => {
      if (text.includes('as windows(symbol, period, as_of, opened')) {
        windowReads += 1;
        await held;
      }
      return extremes.query(text, params);
    },
  } as never;
  const options = { ...OPTIONS, refinePendingAfterMs: 5 };
  await assert.rejects(() => runScan(db, customLowQuery(), options), ScannerPendingError);
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const polled = await runScan(db, customLowQuery(), options);
  assert.equal(polled.total, 2);
  assert.deepEqual(polled.coverage.localSeries, { candidates: 2, evaluated: 2, complete: true });
  assert.equal(windowReads, 1, 'the poll is served by the read the first request started');
});

test('the custom-window read and custom SNR levels share one pending budget', async (context) => {
  // The window read spends 7.9 s of the 8 s budget (on a mocked clock) and the custom SNR history
  // read never lands. Shared, the budget leaves the SNR wait 100 ms; a fresh 8 s for refinement
  // would outlast the fail-safe below, which lets the scan finish instead of answering pending.
  clearScannerRefineCache();
  state.baseRows = state.baseRows.map((row) => ({ ...row, close: 133 }));
  let now = Date.now();
  context.mock.method(Date, 'now', () => now);
  let releaseHistory = (): void => {};
  const historyHeld = new Promise<void>((resolve) => {
    const failSafe = setTimeout(resolve, 3_000);
    releaseHistory = () => {
      clearTimeout(failSafe);
      resolve();
    };
  });
  const db = {
    query: async (text: string, params: unknown[] = []) => {
      if (text.includes('as windows(symbol, period, as_of, opened')) {
        now += 7_900;
        const symbols = params[1] as string[];
        const periods = params[2] as string[];
        return {
          rows: symbols.map((symbol, index) => ({
            symbol, period: periods[index], high: 200, low: 100, complete: true,
          })),
        };
      }
      if (text.includes('market_candle_revisions')) return { rows: [{ revision: 1 }] };
      if (text.includes('cross join lateral')) {
        await historyHeld;
        return { rows: [] };
      }
      return fakeDb(state).query(text, params);
    },
  } as never;
  const both = query({
    limit: 0,
    fieldFilters: [
      { field: 'percentAboveLow', operator: 'between', value: '30', valueTo: '35', length: '50W' },
      { field: 'srMultiTimeframeSupportDistance', operator: 'between', value: '0', valueTo: '2', length: '35' },
    ] as never,
  });
  const started = performance.now();
  try {
    await assert.rejects(
      () => runScan(db, both, { ...OPTIONS, refinePendingAfterMs: 8_000 }),
      ScannerPendingError,
    );
    assert.ok(performance.now() - started < 2_000, 'refinement waited only the budget left');
  } finally {
    releaseHistory();
    clearScannerRefineCache();
  }
});

const withSnrHistory = (base: FakeState, missing: string[] = []) =>
  fakeDb({
    ...base,
    baseRows: base.baseRows.map((entry) => ({
      ...entry,
      metric_values: {
        ...(entry.metric_values as Record<string, number>),
        ...(!missing.includes(String(entry.symbol))
          ? {
              'SNRR@34': 105,
              'SNRS@34': entry.symbol === 'TINY' ? 99.5 : 90,
            }
          : {}),
      },
    })),
  });

test('SNR service scans include the least-traded stock regardless of the refine ceiling', async () => {
  state.baseRows = [baseRow('MEGA'), baseRow('TINY', { quote_volume: 1 })];
  const snr = query({
    limit: 1,
    fieldFilters: [
      {
        field: 'srMultiTimeframeSupportDistance',
        operator: 'between',
        value: '0',
        valueTo: '1',
      },
    ],
  });
  const result = await runScan(withSnrHistory(state), snr, {
    ...OPTIONS,
    strict: true,
    refineMaxCandidates: 1,
  });
  assert.equal(result.total, 1);
  assert.equal(result.rows[0].symbol, 'TINY');
  assert.deepEqual(result.coverage.localSeries, { candidates: 2, evaluated: 2, complete: true });
  assert.deepEqual(result.warnings, []);
});

test('SNR service exports refuse missing snapshot levels instead of returning an incomplete universe', async () => {
  const snr = query({
    fieldFilters: [
      {
        field: 'srMultiTimeframeSupportDistance',
        operator: 'gte',
        value: '0',
      },
    ],
  });
  const db = withSnrHistory(state, ['MSFT']);
  const interactive = await runScan(db, snr, OPTIONS);
  assert.deepEqual(interactive.coverage.localSeries, {
    candidates: 2,
    evaluated: 1,
    complete: false,
  });
  await assert.rejects(() => runScan(db, snr, { ...OPTIONS, strict: true }), ScanUnavailableError);
});

const trendlineQuery = (trendlineOptions?: Record<string, number>) =>
  query({
    fieldFilters: [
      {
        field: 'trendlineResistanceDistance',
        operator: 'near',
        value: '5',
        timeframe: '1D',
        ...(trendlineOptions ? { trendlineOptions } : {}),
      },
    ],
  });

test('15,000-bar editor geometry uses complete snapshots beyond the request candidate budget', async () => {
  const geometry = {
    pivotBars: 8,
    lookbackBars: 15_000,
    minTouches: 3,
    maxLinesPerSide: 3,
    atrTolerance: 0.4,
    minLengthBars: 0,
    maxLengthBars: 15_000,
  };
  const suffix = scannerTrendlineOptionsSuffix(geometry);
  state.baseRows = Array.from({ length: 240 }, (_, index) => baseRow(`STOCK${index}`));
  state.metricsCount = state.baseRows.length;
  state.technicals = Object.fromEntries(
    state.baseRows.map((row) => [
      String(row.symbol),
      {
        [`ATLOK${suffix}`]: 1,
        [`ATLR${suffix}`]: 101,
      },
    ]),
  );
  const result = await runScan(fakeDb(state), trendlineQuery(geometry), {
    ...OPTIONS,
    refineMaxCandidates: 200,
    trendlineSnapshotMaxBars: config.trendlineSnapshotMaxBars,
  });
  assert.equal(result.total, 240);
  assert.equal(result.coverage.localSeries.complete, true);
  assert.deepEqual(result.warnings, []);
  assert.ok(
    state.writes.some(([sql]) => sql.includes('insert into public.scanner_trendline_settings')),
  );
});

test('a trend-line scan reads the snapshot rather than rebuilding geometry per request', async () => {
  state.technicals = {
    AAPL: { ATLOK: 1, ATLR: 101 },
    MSFT: { ATLOK: 1, ATLR: 104 },
  };
  const result = await runScan(fakeDb(state), trendlineQuery(), OPTIONS);
  const [[, params]] = state.technicalReads;
  const columns = params.slice(3).map(String);
  assert.ok(columns.includes('ATLR'), 'the level itself');
  assert.ok(columns.includes('ATLRC0'), 'the retained candidates a near scan chooses between');
  assert.ok(columns.includes('ATLOK'), 'the marker separating "searched" from "not yet searched"');
  // Nothing about the answer is capped, so the coverage block must not claim it is.
  assert.deepEqual(result.warnings, []);
  assert.equal(result.coverage.localSeries.complete, true);
  assert.equal(result.coverage.localSeries.candidates, 2);
});

test('the settings a scan names are registered, and a set with no values sweeps its interval', async () => {
  // No ready marker anywhere: nothing has computed this set for any series.
  state.technicals = {};
  await runScan(fakeDb(state), trendlineQuery(), OPTIONS);
  const register = state.writes.find(([text]) =>
    text.includes('insert into public.scanner_trendline_settings'),
  );
  assert.ok(register);
  assert.deepEqual(register[1].slice(0, 3), ['stocks', '1d', '']);
  assert.ok(
    state.writes.some(([text]) => text.includes('insert into public.scanner_refresh_queue')),
    'a set with no values anywhere has to reach every series, not only the ones that move next',
  );
});

test('a set whose sweep was lost is swept again, because the registry row is not the evidence', async () => {
  // The registry row already exists and has been swept for once -- the state every scan after the
  // first one sees. Rows are still missing the marker, which is the only evidence that the sweep
  // did not finish the interval: a restart between the two statements, a worker lease swallowing
  // the enqueue, the drain loop's five-second settings cache. Deriving the sweep from "is this row
  // new" answered no here, and the set stayed dark for good.
  state.registry = [{ signature: '', options: {} }];
  state.technicals = { AAPL: { ATLOK: 1, ATLS: 99 } };
  const first = await runScan(fakeDb(state), trendlineQuery(), OPTIONS);
  assert.equal(first.coverage.localSeries.complete, false, 'MSFT never got the set');
  assert.ok(
    state.writes.some(([text]) => text.includes('insert into public.scanner_refresh_queue')),
    'the snapshot still missing values is what has to ask for the next sweep',
  );

  // ...and the claim is exclusive, so the next page of the same scan does not sweep again.
  state.writes = [];
  await runScan(fakeDb(state), trendlineQuery(), OPTIONS);
  assert.equal(
    state.writes.some(([text]) => text.includes('insert into public.scanner_refresh_queue')),
    false,
    'every page of every scan re-queueing the universe would drown the refresh worker',
  );
});

test('a set the snapshot already carries everywhere never sweeps again', async () => {
  state.technicals = { AAPL: { ATLOK: 1 }, MSFT: { ATLOK: 1 } };
  await runScan(fakeDb(state), trendlineQuery(), OPTIONS);
  assert.equal(
    state.writes.some(([text]) => text.includes('insert into public.scanner_refresh_queue')),
    false,
    'complete coverage is the signal to stop, not a reason to re-queue the interval',
  );
});

test('a filling settings set reports progress instead of quietly matching nobody', async () => {
  state.technicals = { AAPL: { ATLOK: 1, ATLR: 101 } };
  const result = await runScan(fakeDb(state), trendlineQuery(), OPTIONS);
  assert.ok(
    result.warnings.some((warning) =>
      warning.includes('Auto trend lines are being calculated for 1 of 2 candidates'),
    ),
  );
  assert.equal(result.coverage.localSeries.complete, false);
  assert.equal(result.coverage.localSeries.evaluated, 1);
  await assert.rejects(
    () => runScan(fakeDb(state), trendlineQuery(), { ...OPTIONS, strict: true }),
    /Auto trend lines are being calculated/,
  );
});

test('a stock the geometry found no line on is complete, not pending', async () => {
  // Both rows carry the marker and neither carries a level: the scan searched them and there was
  // nothing there. Reading that as "still calculating" would never clear.
  state.technicals = { AAPL: { ATLOK: 1 }, MSFT: { ATLOK: 1 } };
  const result = await runScan(fakeDb(state), trendlineQuery(), OPTIONS);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.total, 0);
});

test('a lookback wider than the snapshot accepts stays on the per-scan path', async () => {
  const wide = trendlineQuery({
    pivotBars: 5,
    lookbackBars: 4_000,
    minTouches: 3,
    maxLinesPerSide: 3,
    atrTolerance: 0.35,
    minLengthBars: 0,
    maxLengthBars: 0,
  });
  await runScan(fakeDb(state), wide, OPTIONS);
  assert.equal(
    state.writes.some(([text]) => text.includes('scanner_trendline_settings')),
    false,
    'one 300ms-per-symbol set would cost the refresh queue an hour per interval',
  );
  const columns = state.technicalReads.flatMap(([, params]) => params.slice(3).map(String));
  assert.equal(
    columns.some((column) => column.startsWith('ATL')),
    false,
  );
});

/** A steady downtrend with regular swings: enough structure for the geometry to retain lines. */
const trendingCandles = () =>
  Array.from({ length: 300 }, (_unused, index) => {
    const close = 200 - index * 0.25 + Math.sin((index / 11) * Math.PI * 2) * 6;
    return {
      time: Date.UTC(2024, 0, 1) + index * 86_400_000,
      open: close,
      high: close + 0.5,
      low: close - 0.5,
      close,
      volume: 1_000,
    };
  });

test('what the refresh worker writes is what the scan reads back', async () => {
  // The writer's own output, not handcrafted keys: a column named differently on the two sides
  // would leave every stock looking as though it had no trend line.
  const written = scannerTrendlineSnapshotValues(trendingCandles(), [{}]);
  assert.ok(written.ATLR, 'the fixture has to produce a line for this to prove anything');
  state.technicals = { AAPL: written, MSFT: written };
  state.baseRows = state.baseRows.map((row) => ({ ...row, close: written.ATLR }));

  const result = await runScan(fakeDb(state), trendlineQuery(), OPTIONS);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.total, 2, 'both rows sit on the resistance line the worker stored');
  assert.equal(result.coverage.localSeries.complete, true);
});

const weeklyTrendlineQuery = () =>
  query({
    fieldFilters: [
      { field: 'trendlineResistanceDistance', operator: 'near', value: '5', timeframe: '1W' },
    ],
  });

test('a weekly trend-line condition reads the weekly snapshot row', async () => {
  state.technicalsByInterval['1w'] = { AAPL: { ATLOK: 1 }, MSFT: { ATLOK: 1 } };
  await runScan(fakeDb(state), weeklyTrendlineQuery(), WEEKLY_OPTIONS);
  const [[, params]] = state.technicalReads;
  assert.equal(params[1], '1w', 'the interval carries the timeframe; the stored key stays bare');
  assert.deepEqual(params.slice(3).filter((key) => String(key).startsWith('ATLOK')), ['ATLOK']);
});

test('a symbol with no weekly series is disclosed, not counted as waiting for one', async () => {
  // MSFT has no `1w` row at all. The snapshot maintains the interval; it does not maintain a
  // weekly series for every stock, and nothing it can do will give this one a weekly trend line.
  // Counting it as pending is what made a finished sweep report "51 of 51 are being calculated"
  // and promise a refresh that had already run.
  state.technicalsByInterval['1w'] = { AAPL: { ATLOK: 1 } };
  const result = await runScan(fakeDb(state), weeklyTrendlineQuery(), WEEKLY_OPTIONS);
  assert.equal(
    result.warnings.some((warning) => warning.includes('Auto trend lines are being calculated')),
    false,
    'there is nothing to wait for',
  );
  assert.ok(
    result.warnings.some((warning) =>
      warning.includes('does not maintain a 1w series for 1 of 2 candidates'),
    ),
    'a condition that can never match a stock has to say so, which is the whole point of the marker',
  );
  assert.equal(result.coverage.localSeries.complete, true);
  assert.equal(result.coverage.localSeries.candidates, 1, 'only the row that could carry a value');
  assert.equal(
    state.writes.some(([text]) => text.includes('insert into public.scanner_refresh_queue')),
    false,
    'a sweep cannot give a weekly line to a stock with no weekly series: this would never stop',
  );
  // Permanent, so disclosed rather than refused -- the call the fundamentals age already makes.
  // Throwing would fail every weekly export for good, which is the same never-ending wait.
  await assert.doesNotReject(() =>
    runScan(fakeDb(state), weeklyTrendlineQuery(), { ...WEEKLY_OPTIONS, strict: true }),
  );
});

test('a weekly row without the marker is still waiting, and still asks for a sweep', async () => {
  // MSFT does have a weekly row -- it just has no marker in it yet. That is the state the sweep
  // exists to clear, and the presence check must not swallow it along with the sparse rows.
  state.technicalsByInterval['1w'] = { AAPL: { ATLOK: 1 }, MSFT: {} };
  const result = await runScan(fakeDb(state), weeklyTrendlineQuery(), WEEKLY_OPTIONS);
  assert.ok(
    result.warnings.some((warning) =>
      warning.includes('Auto trend lines are being calculated for 1 of 2 candidates'),
    ),
  );
  assert.equal(
    result.warnings.some((warning) => warning.includes('does not maintain a 1w series')),
    false,
  );
  assert.ok(
    state.writes.some(([text]) => text.includes('insert into public.scanner_refresh_queue')),
    'a row the snapshot holds and has not written the marker for is exactly what a sweep fills',
  );
});

/** A published study, as the registry joined to `proscript_indicators` hands it back. */
const INDICATOR_ID = '11111111-2222-3333-4444-555555555555';
const SOURCE_HASH = 'abcdef012345';
const READY_COLUMN = scannerProScriptReadyColumn(INDICATOR_ID, SOURCE_HASH);

const publishStudy = () => {
  state.proscriptRegistry = [
    { indicator_id: INDICATOR_ID, source_hash: SOURCE_HASH, current_hash: SOURCE_HASH },
  ];
};

const proscriptQuery = (timeframe: '1D' | '1W') =>
  query({
    fieldFilters: [
      {
        field: 'proscriptSignal',
        operator: 'is',
        value: 'buy',
        timeframe,
        indicatorId: INDICATOR_ID,
        indicatorHash: SOURCE_HASH,
        withinDays: '30',
      },
    ],
  });

for (const timeframe of ['1D', '1W'] as const) {
  test(`${timeframe} strategy signals expire at scan time even when cached rows do not change`, async () => {
    publishStudy();
    const day = 86_400_000;
    let scanTime = Date.UTC(2026, 9, 5, 12);
    let clockReads = 0;
    const options = {
      ...OPTIONS,
      maintainedIntervals: ['1d', '1w'],
      now: () => {
        clockReads += 1;
        return scanTime;
      },
    };
    // INACTIVE stopped a week ago, inside SCANNER_INACTIVE_AFTER_MS, so the scan still evaluates
    // it. Its signal is 29 days before its own last bar: inside a window counted from that bar,
    // outside the one counted from the scan.
    state.baseRows = [
      baseRow('ACTIVE', { as_of: scanTime }),
      baseRow('INACTIVE', { as_of: scanTime - 7 * day }),
    ];
    const signalColumn = scannerProScriptSignalColumn('buy', INDICATOR_ID, SOURCE_HASH);
    const technicals = {
      ACTIVE: { [READY_COLUMN]: 1, [signalColumn]: scanTime - 30 * day },
      INACTIVE: { [READY_COLUMN]: 1, [signalColumn]: scanTime - 36 * day },
    };
    if (timeframe === '1D') state.technicals = technicals;
    else state.technicalsByInterval['1w'] = technicals;

    const initial = await runScan(fakeDb(state), proscriptQuery(timeframe), options);
    assert.deepEqual(initial.rows.map((row) => row.symbol), ['ACTIVE']);
    assert.equal(initial.coverage.localSeries.complete, true);
    assert.equal(clockReads, 1, 'every row in one request must use the same captured clock');
    assert.equal(state.baseLoads, 1);

    scanTime += 1;
    const expired = await runScan(fakeDb(state), proscriptQuery(timeframe), {
      ...options,
      strict: true,
    });
    assert.equal(expired.total, 0, 'elapsed time must expire a signal without a snapshot refresh');
    assert.equal(expired.coverage.localSeries.complete, true);
    assert.equal(clockReads, 2, 'each new request captures a fresh clock exactly once');
    assert.equal(state.baseLoads, 1, 'unchanged base rows can remain cached across expiration');
    assert.equal(
      state.writes.some(([text]) => text.includes('insert into public.scanner_refresh_queue')),
      false,
      'time-based expiration does not require a signal recalculation',
    );
  });
}

test('legacy study signals stay unavailable and trigger a sweep until recalculated', async () => {
  publishStudy();
  const signalColumn = scannerProScriptSignalColumn('buy', INDICATOR_ID, SOURCE_HASH);
  const signalTime = Number(state.baseRows[0].as_of);
  const legacyValues = {
    [`PSOK@${INDICATOR_ID}:${SOURCE_HASH}`]: 1,
    [signalColumn]: signalTime,
  };
  state.technicals = { AAPL: legacyValues, MSFT: legacyValues };

  const pending = await runScan(fakeDb(state), proscriptQuery('1D'), OPTIONS);
  assert.equal(pending.total, 0);
  assert.equal(pending.coverage.localSeries.complete, false);
  assert.equal(pending.coverage.localSeries.evaluated, 0);
  assert.ok(
    state.writes.some(([text]) => text.includes('insert into public.scanner_refresh_queue')),
    'old readiness must request the study sweep even when its source hash did not change',
  );
  await assert.rejects(
    () => runScan(fakeDb(state), proscriptQuery('1D'), { ...OPTIONS, strict: true }),
    ScanUnavailableError,
  );

  state.technicals = {
    AAPL: { [READY_COLUMN]: 1, [signalColumn]: signalTime },
    MSFT: { [READY_COLUMN]: 1 },
  };
  advanceSnapshot(state, '2026-01-01T00:01:00.000Z');
  const refreshed = await runScan(fakeDb(state), proscriptQuery('1D'), OPTIONS);
  assert.equal(refreshed.total, 1);
  assert.equal(refreshed.rows[0].symbol, 'AAPL');
  assert.equal(refreshed.coverage.localSeries.complete, true);
  assert.equal(refreshed.coverage.localSeries.evaluated, 2);
});

test('a study on a symbol with no weekly series is disclosed, not counted as pending', async () => {
  publishStudy();
  state.technicalsByInterval['1w'] = { AAPL: { [READY_COLUMN]: 1 } };
  const result = await runScan(fakeDb(state), proscriptQuery('1W'), WEEKLY_OPTIONS);
  assert.equal(
    result.warnings.some((warning) => warning.includes('Indicator signals are being calculated')),
    false,
  );
  assert.ok(
    result.warnings.some((warning) =>
      warning.includes('does not maintain a 1w series for 1 of 2 candidates'),
    ),
  );
  assert.equal(result.coverage.localSeries.complete, true);
  assert.equal(result.coverage.localSeries.candidates, 1);
  assert.equal(
    state.writes.some(([text]) => text.includes('insert into public.scanner_refresh_queue')),
    false,
  );
  await assert.doesNotReject(() =>
    runScan(fakeDb(state), proscriptQuery('1W'), { ...WEEKLY_OPTIONS, strict: true }),
  );
});

test('a weekly row a study has not run on yet is still pending, and still sweeps', async () => {
  publishStudy();
  state.technicalsByInterval['1w'] = { AAPL: { [READY_COLUMN]: 1 }, MSFT: {} };
  const result = await runScan(fakeDb(state), proscriptQuery('1W'), WEEKLY_OPTIONS);
  assert.ok(
    result.warnings.some((warning) =>
      warning.includes('Indicator signals are being calculated for 1 of 2 candidates'),
    ),
  );
  assert.ok(
    state.writes.some(([text]) => text.includes('insert into public.scanner_refresh_queue')),
  );
});

test('a daily study still counts every base row, because the base rows are the daily rows', async () => {
  // The base read and the daily technicals read are the same table at the same interval under the
  // same version predicate, so the presence check is a no-op on 1D and the pending count is
  // unchanged. This is the half of the fix that must not move.
  publishStudy();
  state.technicals = { AAPL: { [READY_COLUMN]: 1 } };
  const result = await runScan(fakeDb(state), proscriptQuery('1D'), OPTIONS);
  assert.ok(
    result.warnings.some((warning) =>
      warning.includes('Indicator signals are being calculated for 1 of 2 candidates'),
    ),
  );
  assert.equal(
    result.warnings.some((warning) => warning.includes('does not maintain')),
    false,
  );
});


test('candlestick selections read all requested snapshot keys before filtering and pagination', async () => {
  const ready = scannerCandlestickReadyColumn();
  const doji = scannerCandlestickPatternColumn('doji');
  const hammer = scannerCandlestickPatternColumn('hammerBullish');
  state.technicals = {
    AAPL: { [ready]: 1, [doji]: 0, [hammer]: 1 },
    MSFT: { [ready]: 1, [doji]: 1, [hammer]: 0 },
  };
  const result = await runScan(fakeDb(state), query({
    fieldFilters: [{ field: 'candlestickPattern', operator: 'is', value: '', patterns: ['doji', 'hammerBullish'] }],
    limit: 1,
  }), { ...OPTIONS, strict: true });
  assert.equal(result.total, 2);
  assert.equal(result.rows.length, 1);
  assert.deepEqual(state.technicalReads[0][1].slice(3), [
    SCANNER_ACCURATE_CANDLESTICK_VERSIONS,
    ready,
    doji,
    hammer,
  ]);
  assert.ok(!result.warnings.some((warning) => warning.includes('Candlestick')));
});

test('a sector checklist keeps rows in any ticked sector, whatever the case', async () => {
  // The checklist sends the picker's sentence case; stored rows carry the provider's title case.
  state.baseRows = [
    baseRow('AAPL'),
    baseRow('JPM', { sector: 'Finance' }),
    baseRow('NVDA', { sector: 'Electronic Technology' }),
    baseRow('BTC', { sector: null }),
  ];
  const result = await runScan(fakeDb(state), query({
    fieldFilters: [{ field: 'sector', operator: 'is', value: '', values: ['Technology services', 'finance'] }],
  }), OPTIONS);
  assert.equal(result.total, 2);
  assert.deepEqual(result.rows.map((row) => row.symbol).sort(), ['AAPL', 'JPM']);
});

test('candlestick filters use their interval and do not silently accept unready snapshots', async () => {
  const ready = scannerCandlestickReadyColumn();
  const doji = scannerCandlestickPatternColumn('doji');
  state.technicalsByInterval['1h'] = { AAPL: { [ready]: 1, [doji]: 1 }, MSFT: {} };
  const request = query({
    fieldFilters: [{ field: 'candlestickPattern', operator: 'is', value: '', patterns: ['doji'], timeframe: '60' }],
  });
  const result = await runScan(fakeDb(state), request, OPTIONS);
  assert.deepEqual(result.rows.map((row) => row.symbol), ['AAPL']);
  assert.equal(state.technicalReads[0][1][1], '1h');
  assert.deepEqual(result.coverage.localSeries, { candidates: 2, evaluated: 1, complete: false });
  assert.ok(result.warnings.some((warning) => warning.includes('Candlestick pattern data is unavailable for 1 of 2')));
  await assert.rejects(() => runScan(fakeDb(state), request, { ...OPTIONS, strict: true }), /Candlestick pattern data is unavailable/);
});

test('a ready candlestick snapshot with no qualifying pattern is a complete empty result', async () => {
  const ready = scannerCandlestickReadyColumn();
  const doji = scannerCandlestickPatternColumn('doji');
  state.technicals = { AAPL: { [ready]: 1, [doji]: 0 }, MSFT: { [ready]: 1 } };
  const result = await runScan(fakeDb(state), query({
    fieldFilters: [{ field: 'candlestickPattern', operator: 'is', value: '', patterns: ['doji'] }],
  }), { ...OPTIONS, strict: true });
  assert.equal(result.total, 0);
  assert.ok(!result.warnings.some((warning) => warning.includes('Candlestick')));
});

test('pending candle and custom zone snapshots cannot hide each other from coverage', async () => {
  const request = dialledZoneQuery();
  request.fieldFilters!.push({
    field: 'candlestickPattern', operator: 'is', value: '', patterns: ['doji'],
  });
  const result = await runScan(fakeDb(state), request, WEEKLY_OPTIONS);
  assert.equal(result.total, 0);
  assert.equal(result.coverage.localSeries.complete, false);
  assert.ok(result.warnings.some((warning) => warning.includes('Candlestick pattern data is unavailable for 2 of 2')));
  assert.ok(result.warnings.some((warning) => warning.includes('S/R Vol zones are being calculated')));
  assert.ok(state.writes.some(([text]) =>
    text.includes('update public.scanner_volume_zone_settings') && text.includes('swept_at')));
  await assert.rejects(() => runScan(fakeDb(state), request, { ...WEEKLY_OPTIONS, strict: true }),
    /Candlestick pattern data is unavailable/);
});

test('pending candle snapshots do not prevent trendline or ProScript sweeps', async () => {
  publishStudy();
  const request = proscriptQuery('1D');
  request.fieldFilters!.push(
    { field: 'candlestickPattern', operator: 'is', value: '', patterns: ['doji'] },
    { field: 'trendlineResistanceDistance', operator: 'near', value: '5', timeframe: '1D' },
  );
  const result = await runScan(fakeDb(state), request, WEEKLY_OPTIONS);
  assert.equal(result.coverage.localSeries.complete, false);
  assert.ok(result.warnings.some((warning) => warning.includes('Candlestick pattern data is unavailable')));
  assert.ok(result.warnings.some((warning) => warning.includes('Auto trend lines are being calculated')));
  assert.ok(result.warnings.some((warning) => warning.includes('Indicator signals are being calculated')));
  for (const table of ['scanner_trendline_settings', 'scanner_proscript_signals']) {
    assert.ok(state.writes.some(([text]) => text.includes(`update public.${table}`) && text.includes('swept_at')));
  }
});

test('ready candle nonmatches still narrow custom zone coverage', async () => {
  state.technicals = {
    AAPL: { 'Candle.Ready': 1, 'Candle.Doji': 1 },
    MSFT: { 'Candle.Ready': 1, 'Candle.Doji': 0 },
  };
  const request = dialledZoneQuery();
  request.fieldFilters!.push({
    field: 'candlestickPattern', operator: 'is', value: '', patterns: ['doji'],
  });
  const result = await runScan(fakeDb(state), request, WEEKLY_OPTIONS);
  assert.deepEqual(result.coverage.localSeries, { candidates: 1, evaluated: 0, complete: false });
  assert.ok(result.warnings.some((warning) => warning.includes('1 of 1 candidates')));
  assert.ok(!result.warnings.some((warning) => warning.includes('Candlestick')));
});

test('known custom zone nonmatches do not block exports on irrelevant pending candles', async () => {
  state.technicals = {
    AAPL: { [`SRVZOK${ZONE_SIGNATURE}`]: 1, [`SRVZS${ZONE_SIGNATURE}`]: 80 },
    MSFT: { [`SRVZOK${ZONE_SIGNATURE}`]: 1, [`SRVZS${ZONE_SIGNATURE}`]: 80 },
  };
  const request = dialledZoneQuery();
  request.fieldFilters!.push({
    field: 'candlestickPattern', operator: 'is', value: '', patterns: ['doji'],
  });
  const result = await runScan(fakeDb(state), request, { ...WEEKLY_OPTIONS, strict: true });
  assert.equal(result.total, 0);
  assert.equal(result.coverage.localSeries.complete, true);
  assert.ok(!result.warnings.some((warning) => warning.includes('Candlestick')));
});

test('unsupported session-aligned index candles stay unavailable even with no candidates', async () => {
  for (const timeframe of ['120', '240']) {
    const request = query({
      query: 'NO_MATCHING_SYMBOL',
      fieldFilters: [{
        field: 'candlestickPattern', operator: 'is', value: '', patterns: ['doji'], timeframe,
      }],
    });
    const options = { ...OPTIONS, venue: 'indices' as const };
    const result = await runScan(fakeDb(state), request, options);
    assert.equal(result.total, 0);
    assert.equal(result.coverage.localSeries.complete, false);
    assert.ok(result.warnings.some((warning) =>
      warning.includes('candlestick patterns are unavailable for indices')));
    assert.ok(!result.warnings.some((warning) => warning.includes('until their snapshots are ready')));
    await assert.rejects(() => runScan(fakeDb(state), request, { ...options, strict: true }),
      /candlestick patterns are unavailable for indices/);
  }
});

test('unresolved custom high and low windows cannot conceal missing candlestick snapshots', async () => {
  for (const field of ['newHigh', 'newLow'] as const) {
    const request = query({
      fieldFilters: [
        { field, operator: 'is', value: '2Y' },
        { field: 'candlestickPattern', operator: 'is', value: '', patterns: ['doji'] },
      ],
    });
    const result = await runScan(fakeDb(state), request, OPTIONS);
    assert.equal(result.total, 0);
    assert.equal(result.coverage.localSeries.complete, false);
    assert.ok(result.warnings.some((warning) => warning.includes('Candlestick pattern data is unavailable for 2 of 2')));
    await assert.rejects(() => runScan(fakeDb(state), request, { ...OPTIONS, strict: true }),
      /Candlestick pattern data is unavailable/);
  }
});

test('known extreme nonmatches do not block exports on irrelevant pending candles', async () => {
  state.baseRows = state.baseRows.map((row) => ({
    ...row, metric_values: { 'High.52W': 120, 'Low.52W': 80 },
  }));
  for (const field of ['newHigh', 'newLow'] as const) {
    const request = query({
      fieldFilters: [
        { field, operator: 'is', value: '52W' },
        { field: 'candlestickPattern', operator: 'is', value: '', patterns: ['doji'] },
      ],
    });
    const result = await runScan(fakeDb(state), request, { ...OPTIONS, strict: true });
    assert.equal(result.total, 0);
    assert.equal(result.coverage.localSeries.complete, true);
    assert.ok(!result.warnings.some((warning) => warning.includes('Candlestick')));
  }
});

/** The keys one scan asked the snapshot for, across every interval read. */
const requestedTechnicalKeys = (): string[] =>
  state.technicalReads.flatMap(([sql, params]) => parseTechnicalProjectionKeys(sql, params));

const VWAP_YEAR_LOWER = {
  field: 'vwap' as const,
  operator: 'lt' as const,
  value: '',
  target: 'price' as const,
  line: 'lower',
  vwapOptions: { anchor: 'year' as const, bandsMode: 'stdev' as const, bandMultiplier: 2 },
};

test('a saved Session VWAP chip reads the bare key and nothing that needs a marker', async () => {
  state.technicals = { AAPL: { VWAP: 90 }, MSFT: { VWAP: 110 } };
  const result = await runScan(
    fakeDb(state),
    query({ fieldFilters: [{ field: 'vwap', operator: 'lt', value: '', target: 'price' }] }),
    { ...OPTIONS, strict: true },
  );
  assert.deepEqual(requestedTechnicalKeys(), ['VWAP']);
  assert.deepEqual(
    result.rows.map((row) => row.symbol),
    ['AAPL'],
  );
  assert.deepEqual(result.warnings, []);
  assert.equal(result.coverage.localSeries.complete, true);
});

test('an anchored VWAP band is answered from the average and its deviation', async () => {
  // AAPL's lower band is 100 - 2 x 5 = 90, under its 100 close; MSFT's is 120 - 10 = 110.
  state.technicals = {
    AAPL: { 'VWAP@Y': 100, 'VWAP.sd@Y': 5, VWAPOK: 1 },
    MSFT: { 'VWAP@Y': 120, 'VWAP.sd@Y': 5, VWAPOK: 1 },
  };
  const result = await runScan(fakeDb(state), query({ fieldFilters: [VWAP_YEAR_LOWER] }), {
    ...OPTIONS,
    strict: true,
  });
  assert.deepEqual(requestedTechnicalKeys().sort(), ['VWAP.sd@Y', 'VWAP@Y', 'VWAPOK', 'VWAPWAIT@Y']);
  assert.deepEqual(
    result.rows.map((row) => row.symbol),
    ['AAPL'],
  );
  assert.deepEqual(result.warnings, []);
  assert.equal(result.coverage.localSeries.complete, true);
});

test('a row the version rebuild has not reached yet is pending, not a non-match', async () => {
  // MSFT still holds its scanner-v11 row: a compatible row with none of the new keys.
  state.technicals = { AAPL: { 'VWAP@Y': 100, 'VWAP.sd@Y': 5, VWAPOK: 1 }, MSFT: { VWAP: 99 } };
  const request = query({ fieldFilters: [VWAP_YEAR_LOWER] });
  const result = await runScan(fakeDb(state), request, OPTIONS);
  assert.deepEqual(
    result.rows.map((row) => row.symbol),
    ['AAPL'],
  );
  assert.ok(
    result.warnings.includes(
      'Anchored VWAP values are being calculated for 1 of 2 candidates. Results are incomplete until the snapshot refresh finishes.',
    ),
    result.warnings.join(' | '),
  );
  assert.equal(result.coverage.localSeries.complete, false);
  assert.equal(result.coverage.localSeries.candidates, 2);
  assert.equal(result.coverage.localSeries.evaluated, 1);
  await assert.rejects(
    () => runScan(fakeDb(state), request, { ...OPTIONS, strict: true }),
    /Anchored VWAP values are being calculated/,
  );
});

test('a computed row with no value for its anchor is disclosed once per chip', async () => {
  // Both computed; MSFT's stored history starts inside the current year.
  state.technicals = { AAPL: { 'VWAP@Y': 100, 'VWAP.sd@Y': 5, VWAPOK: 1 }, MSFT: { VWAPOK: 1 } };
  const result = await runScan(fakeDb(state), query({ fieldFilters: [VWAP_YEAR_LOWER] }), {
    ...OPTIONS,
    strict: true,
  });
  assert.deepEqual(
    result.rows.map((row) => row.symbol),
    ['AAPL'],
  );
  assert.deepEqual(result.warnings, [
    'VWAP Year 1D has no value for 1 of 2 candidates: their stored 1D history does not reach the start of the current year. The condition cannot match them.',
  ]);
  assert.equal(result.coverage.localSeries.complete, true, 'permanent absence is not a wait');
});

test('a computed row whose anchor waits on lake history is incomplete, not unmatched', async () => {
  // MSFT's Year opens before its first stored bar, and the lake could still prove or extend that
  // history: the snapshot marked the bar. NVDA has no value either, but no mark: a zero-volume year
  // or a gap no history closes, which stays a permanent "cannot match".
  state.baseRows = [...state.baseRows, baseRow('NVDA')];
  state.metricsCount = state.baseRows.length;
  state.technicals = {
    AAPL: { 'VWAP@Y': 100, 'VWAP.sd@Y': 5, VWAPOK: 1 },
    MSFT: { VWAPOK: 1, 'VWAPWAIT@Y': 1 },
    NVDA: { VWAPOK: 1 },
  };
  const request = query({ fieldFilters: [VWAP_YEAR_LOWER] });
  const interactive = await runScan(fakeDb(state), request, OPTIONS);
  assert.deepEqual(
    interactive.rows.map((row) => row.symbol),
    ['AAPL'],
  );
  assert.deepEqual(interactive.warnings, [
    'Anchored VWAP values need daily history the lake does not hold yet for 1 of 3 candidates. Results are incomplete.',
    'VWAP Year 1D has no value for 1 of 3 candidates: their stored 1D history does not reach the start of the current year. The condition cannot match them.',
  ]);
  assert.deepEqual(interactive.coverage.localSeries, {
    candidates: 3,
    evaluated: 2,
    complete: false,
  });
  await assert.rejects(
    () => runScan(fakeDb(state), request, { ...OPTIONS, strict: true }),
    /need daily history the lake does not hold yet for 1 of 3/,
  );
});

test('a cross waits on lake history when the bar before has no value', async () => {
  // The first session of a year: the current bar has its Year value, the bar before belongs to the
  // year before, which opened before MSFT's first stored bar.
  state.technicals = {
    AAPL: { 'VWAP@Y': 100, 'VWAP@Y[1]': 101, VWAPOK: 1 },
    MSFT: { 'VWAP@Y': 120, VWAPOK: 1, 'VWAPWAIT@Y[1]': 1 },
  };
  const crossing = query({
    fieldFilters: [
      {
        field: 'vwap',
        operator: 'crossesUp',
        value: '',
        target: 'price',
        line: 'vwap',
        vwapOptions: { anchor: 'year', bandsMode: 'stdev', bandMultiplier: 1 },
      },
    ],
  });
  const result = await runScan(fakeDb(state), crossing, OPTIONS);
  assert.ok(
    state.technicalReads.some(([sql, params]) =>
      parseTechnicalProjectionColumns(sql, params).includes('VWAPWAIT@Y[1]'),
    ),
  );
  assert.ok(
    result.warnings.includes(
      'Anchored VWAP values need daily history the lake does not hold yet for 1 of 2 candidates. Results are incomplete.',
    ),
    result.warnings.join(' | '),
  );
  await assert.rejects(
    () => runScan(fakeDb(state), crossing, { ...OPTIONS, strict: true }),
    /need daily history the lake does not hold yet/,
  );
});

test('a Percentage band on Session reads only the bare key', async () => {
  state.technicals = { AAPL: { VWAP: 99 }, MSFT: { VWAP: 105 } };
  const result = await runScan(
    fakeDb(state),
    query({
      fieldFilters: [
        {
          field: 'vwap',
          operator: 'gt',
          value: '',
          target: 'price',
          line: 'upper',
          vwapOptions: { anchor: 'session', bandsMode: 'percent', bandMultiplier: 1.5 },
        },
      ],
    }),
    { ...OPTIONS, strict: true },
  );
  // AAPL: 99 x 1.015 = 100.485 > 100; MSFT: 106.575 > 100.
  assert.deepEqual(requestedTechnicalKeys(), ['VWAP']);
  assert.deepEqual(result.rows.map((row) => row.symbol).sort(), ['AAPL', 'MSFT']);
  assert.deepEqual(result.warnings, []);
});

test('Earnings on indices says why it can never match', async () => {
  state.technicals = { AAPL: { VWAPOK: 1 }, MSFT: { VWAPOK: 1 } };
  const result = await runScan(
    fakeDb(state),
    query({
      assetGroups: ['indices'],
      fieldFilters: [
        {
          field: 'vwap',
          operator: 'lt',
          value: '',
          target: 'price',
          vwapOptions: { anchor: 'earnings', bandsMode: 'stdev', bandMultiplier: 1 },
        },
      ],
    }),
    { ...OPTIONS, venue: 'indices' },
  );
  assert.deepEqual(result.warnings, [
    'VWAP anchored to Earnings is for stocks only; indices have no earnings dates.',
  ]);
});

test('a weekly anchored VWAP reads the weekly row and discloses symbols without one', async () => {
  state.technicalsByInterval = {
    // Keyed as the weekly row stores them: the `|1W` is which row, not part of the key.
    '1w': { AAPL: { 'VWAP@M': 95, VWAPOK: 1, close: 100 } },
  };
  const result = await runScan(
    fakeDb(state),
    query({
      fieldFilters: [
        {
          field: 'vwap',
          operator: 'lt',
          value: '',
          target: 'price',
          timeframe: '1W',
          vwapOptions: { anchor: 'month', bandsMode: 'stdev', bandMultiplier: 1 },
        },
      ],
    }),
    { ...OPTIONS, maintainedIntervals: ['1d', '1h', '1w'] },
  );
  assert.deepEqual(requestedTechnicalKeys().sort(), ['VWAP@M', 'VWAPOK', 'VWAPWAIT@M', 'close']);
  assert.ok(
    result.warnings.includes(
      'The scanner snapshot does not maintain a 1w series for 1 of 2 candidates, so this condition cannot match them.',
    ),
    result.warnings.join(' | '),
  );
  assert.ok(!result.warnings.some((warning) => warning.includes('being calculated')));
  assert.deepEqual(
    result.rows.map((row) => row.symbol),
    ['AAPL'],
  );
  assert.equal(result.coverage.localSeries.candidates, 1, 'only the row that could carry a value');
});

test(
  'concurrent scans share a slow snapshot identity read before loading rows',
  { timeout: 5_000 },
  async () => {
    let release = (): void => {};
    state.holdWatermarkRead = new Promise<void>((resolve) => {
      release = resolve;
    });
    const db = fakeDb(state);
    const scans = Array.from({ length: 16 }, () => runScan(db, query(), OPTIONS));
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(
        state.watermarkReads,
        1,
        'a burst consumes one API connection for the same identity',
      );
      assert.equal(state.baseLoads, 0);
    } finally {
      release();
    }
    const results = await Promise.all(scans);
    assert.ok(results.every((result) => result.total === 2));
    assert.equal(state.baseLoads, 1);
    state.holdWatermarkRead = undefined;
    await runScan(db, query(), OPTIONS);
    assert.equal(
      state.watermarkReads,
      2,
      'the next scan reads a new identity rather than reusing a settled promise',
    );
  },
);

test(
  'a cancelled scan leaves a shared identity read without holding its admission slot',
  { timeout: 5_000 },
  async () => {
    let release = (): void => {};
    state.holdWatermarkRead = new Promise<void>((resolve) => {
      release = resolve;
    });
    const db = fakeDb(state);
    const controller = new AbortController();
    const reason = new Error('test client disconnected');
    const abandoned = runScan(db, query(), { ...OPTIONS, signal: controller.signal });
    const rejection = assert.rejects(abandoned, (error) => error === reason);
    const remaining = runScan(db, query(), OPTIONS);
    try {
      // The first scan after a start warms the base-row tables before its identity read.
      for (let turn = 0; turn < 50 && state.watermarkReads === 0; turn += 1) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      controller.abort(reason);
      await rejection;
      assert.equal(
        state.baseLoads,
        0,
        'cancellation finishes while the database read is still blocked',
      );
      assert.equal(state.watermarkReads, 1, 'the other caller retains the shared read');
    } finally {
      release();
    }
    assert.equal((await remaining).total, 2);
  },
);

test(
  'a failed shared identity read clears its slot so a later scan can recover',
  { timeout: 5_000 },
  async () => {
    let rejectRead = (_reason: Error): void => {};
    state.holdWatermarkRead = new Promise<void>((_resolve, reject) => {
      rejectRead = reject;
    });
    const db = fakeDb(state);
    const reason = new Error('test database acquisition timed out');
    const scans = Array.from({ length: 3 }, () => runScan(db, query(), OPTIONS));
    const failures = scans.map((scan) => assert.rejects(scan, (error) => error === reason));
    rejectRead(reason);
    await Promise.all(failures);
    assert.equal(state.watermarkReads, 1);
    state.holdWatermarkRead = undefined;
    assert.equal((await runScan(db, query(), OPTIONS)).total, 2);
    assert.equal(state.watermarkReads, 2);
  },
);

/** Hourly snapshots maintained, so the derived `2h` rows are too. */
const TWO_HOUR_OPTIONS = { ...OPTIONS, maintainedIntervals: ['1d', '1h', '2h'] };

const rsiAbove50 = (timeframe: string) =>
  query({
    fieldFilters: [{ field: 'rsi', operator: 'gt', value: '50', length: '14', timeframe }],
  });

test('a 2h chip screens the derived 2h rows, not the hourly ones', async () => {
  state.technicalsByInterval['1h'] = { AAPL: { RSI: 40 }, MSFT: { RSI: 60 } };
  state.technicalsByInterval['2h'] = { AAPL: { RSI: 70 }, MSFT: { RSI: 45 } };
  const twoHour = await runScan(fakeDb(state), rsiAbove50('120'), TWO_HOUR_OPTIONS);
  assert.deepEqual(twoHour.rows.map((row) => row.symbol), ['AAPL']);
  assert.equal(twoHour.rows[0].technicals?.['RSI|120'], 70);
  assert.deepEqual(twoHour.warnings, []);
  const hourly = await runScan(fakeDb(state), rsiAbove50('60'), TWO_HOUR_OPTIONS);
  assert.deepEqual(hourly.rows.map((row) => row.symbol), ['MSFT']);
  assert.deepEqual(
    state.technicalReads.map(([, params]) => params[1]),
    ['2h', '1h'],
  );
  assert.equal(state.pendingTwoHourReads, 1, 'only the scan that reads 2h values asks');
});

test('a 2h condition on indices is disclosed, and refused when strict', async () => {
  const indices = {
    ...TWO_HOUR_OPTIONS,
    venue: 'indices' as const,
    // Every interval, so the all-timeframes Supertrend chip meets no other refusal first.
    maintainedIntervals: ['1m', '5m', '15m', '30m', '1h', '2h', '4h', '1d', '1w', '1M'],
  };
  for (const fieldFilters of [
    [{ field: 'rsi' as const, operator: 'gt' as const, value: '50', length: '14', timeframe: '120' }],
    [
      {
        field: 'rsi' as const,
        operator: 'gt' as const,
        value: '',
        length: '14',
        timeframe: '1D',
        target: 'rsi' as const,
        targetLength: '14',
        targetTimeframe: '120',
      },
    ],
    // Every timeframe at once includes 2h, which no index has.
    [{ field: 'supertrend' as const, operator: 'is' as const, value: 'up', allTimeframes: true }],
  ]) {
    const result = await runScan(fakeDb(state), query({ fieldFilters }), indices);
    assert.ok(
      result.warnings.includes(
        'Session-aligned 2-hour values are unavailable for indices. Choose stocks or another timeframe.',
      ),
      JSON.stringify(fieldFilters),
    );
    await assert.rejects(
      () => runScan(fakeDb(state), query({ fieldFilters }), { ...indices, strict: true }),
      /2-hour values are unavailable for indices/,
    );
  }
  assert.equal(state.pendingTwoHourReads, 0, 'indices have no 2h rows to wait for');
});

test('2h rows the refresh has not reached are disclosed, and refused when strict', async () => {
  state.pendingTwoHourRows = 3;
  state.technicalsByInterval['2h'] = { AAPL: { RSI: 70 } };
  const result = await runScan(fakeDb(state), rsiAbove50('120'), TWO_HOUR_OPTIONS);
  assert.deepEqual(result.rows.map((row) => row.symbol), ['AAPL']);
  assert.deepEqual(result.warnings, [
    '2-hour values are still being calculated for 3 symbols. Results are incomplete until the snapshot refresh finishes.',
  ]);
  await assert.rejects(
    () => runScan(fakeDb(state), rsiAbove50('120'), { ...TWO_HOUR_OPTIONS, strict: true }),
    (error: unknown) =>
      error instanceof ScanUnavailableError && /still being calculated for 3 symbols/.test(error.message),
  );
});

test('conditions off the 2h rows never wait on them', async () => {
  state.pendingTwoHourRows = 3;
  for (const fieldFilters of [
    [{ field: 'rsi' as const, operator: 'gt' as const, value: '50', length: '14', timeframe: '60' }],
    // 2h candle patterns are keys on the hourly row, derived there.
    [
      {
        field: 'candlestickPattern' as const,
        operator: 'is' as const,
        value: '',
        patterns: ['doji' as const],
        timeframe: '120',
      },
    ],
  ]) {
    const result = await runScan(fakeDb(state), query({ fieldFilters }), TWO_HOUR_OPTIONS);
    assert.ok(!result.warnings.some((warning) => warning.includes('2-hour values')));
  }
  assert.equal(state.pendingTwoHourReads, 0);
});

test('2h conditions rebuilt per scan never wait on the 2h rows', async () => {
  state.pendingTwoHourRows = 3;
  // S/R Breaks regroup hourly lake bars in refine.ts; no `2h` row is read, so none can be pending.
  const breaks = query({
    fieldFilters: [
      { field: 'srSupportDistance', operator: 'between', value: '-50', valueTo: '50', timeframe: '120' },
    ],
  });
  const interactive = await runScan(fakeDb(state), breaks, TWO_HOUR_OPTIONS);
  assert.ok(!interactive.warnings.some((warning) => warning.includes('still being calculated')));
  await runScan(fakeDb(state), breaks, { ...TWO_HOUR_OPTIONS, strict: true });
  assert.equal(state.pendingTwoHourReads, 0);
  assert.deepEqual(
    state.technicalReads.filter(([, params]) => params[1] === '2h'),
    [],
    'nothing read the 2h rows',
  );
});

test('without hourly snapshots a 2h column is unsupported, not pending', async () => {
  state.pendingTwoHourRows = 3;
  const result = await runScan(fakeDb(state), rsiAbove50('120'), {
    ...OPTIONS,
    maintainedIntervals: ['1d'],
  });
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0]!, /does not maintain RSI\|120/);
  assert.equal(state.pendingTwoHourReads, 0);
});

const DAY_MS = 86_400_000;
/** `baseRow`'s `as_of`, the session every fixture row shares unless a test moves it. */
const SESSION_AS_OF = 1_700_000_000_000;
const bySymbol = (overrides: Partial<ScannerQuery> = {}) =>
  query({ limit: 0, sort: 'symbol', direction: 'asc', ...overrides });

test('a listing whose last bar trails the session by more than two weeks answers no scan', async () => {
  state.baseRows = [
    ...state.baseRows,
    // One nightly run behind, the way a run killed partway leaves the stocks it never reached.
    baseRow('LAGGING', { as_of: SESSION_AS_OF - 3 * DAY_MS }),
    baseRow('BOUNDARY', { as_of: SESSION_AS_OF - SCANNER_INACTIVE_AFTER_MS }),
    baseRow('JUSTPAST', { as_of: SESSION_AS_OF - SCANNER_INACTIVE_AFTER_MS - 1 }),
    // A take-private whose last bar is from 2021.
    baseRow('ALXN', { as_of: Date.UTC(2021, 6, 20, 13, 30) }),
  ];
  state.metricsCount = state.baseRows.length;
  const result = await runScan(fakeDb(state), bySymbol(), OPTIONS);
  assert.deepEqual(
    result.rows.map(({ symbol }) => symbol),
    ['AAPL', 'BOUNDARY', 'LAGGING', 'MSFT'],
  );
  assert.equal(result.total, 4);
  assert.equal(result.coverage.universe, 4, 'the universe is the rows the scan answered from');
  assert.equal(result.coverage.asOf, SESSION_AS_OF);
});

test('a delisted stock pinned to its deal price no longer reads as a consolidation', async () => {
  state.baseRows = [...state.baseRows, baseRow('ALXN', { as_of: Date.UTC(2021, 6, 20, 13, 30) })]
    .map((row) => ({
      ...row,
      // Its final month sat at the deal price, so its own 1M window is 1% wide.
      metric_values: { 'High.1M': row.symbol === 'MSFT' ? 140 : 101, 'Low.1M': 100 },
    }));
  state.metricsCount = state.baseRows.length;
  const request = query({
    fieldFilters: [{ field: 'priceRangePercent', operator: 'lte', value: '10', length: '1M' }],
  });
  const result = await runScan(fakeDb(state), request, OPTIONS);
  assert.deepEqual(result.rows.map(({ symbol }) => symbol), ['AAPL']);
});

test('the session is the as_of most rows share, so rows running ahead cannot retire the rest', async () => {
  // Weeks of failed nightly runs: one charted series kept advancing on live bars while every other
  // stock stayed on its last settled candle, and the scan clock moved on with it.
  state.baseRows = [
    ...state.baseRows,
    baseRow('NVDA'),
    baseRow('CHARTED', { as_of: SESSION_AS_OF + 20 * DAY_MS }),
  ];
  state.metricsCount = state.baseRows.length;
  const result = await runScan(fakeDb(state), bySymbol(), {
    ...OPTIONS,
    now: () => SESSION_AS_OF + 30 * DAY_MS,
  });
  assert.deepEqual(
    result.rows.map(({ symbol }) => symbol),
    ['AAPL', 'CHARTED', 'MSFT', 'NVDA'],
  );
  assert.equal(result.coverage.asOf, SESSION_AS_OF + 20 * DAY_MS, 'coverage.asOf is still the newest row');
});

test('a future-dated session cannot move the cutoff past the scan clock', async () => {
  // Most rows keyed ahead of the scan, as a provider with a broken clock would leave them.
  state.baseRows = [
    baseRow('AAPL', { as_of: SESSION_AS_OF + 30 * DAY_MS }),
    baseRow('MSFT', { as_of: SESSION_AS_OF + 30 * DAY_MS }),
    baseRow('LAGGING', { as_of: SESSION_AS_OF - 3 * DAY_MS }),
  ];
  state.metricsCount = state.baseRows.length;
  const result = await runScan(fakeDb(state), bySymbol(), OPTIONS);
  assert.deepEqual(result.rows.map(({ symbol }) => symbol), ['AAPL', 'LAGGING', 'MSFT']);
});

test('a held row ages out as the session moves on, without a rewrite or a universe re-read', async () => {
  state.baseRows = [...state.baseRows, baseRow('STOPPED', { as_of: SESSION_AS_OF - 5 * DAY_MS })];
  state.metricsCount = state.baseRows.length;
  const db = fakeDb(state);
  const first = await runScan(db, bySymbol(), OPTIONS);
  assert.equal(first.total, 3, 'five days behind is inside the cutoff');

  // Ten days on, the worker has written each new session for the stocks that trade; STOPPED got none.
  const nextSession = SESSION_AS_OF + 10 * DAY_MS;
  state.baseRows = state.baseRows.map((row) =>
    row.symbol === 'STOPPED'
      ? row
      : { ...row, as_of: nextSession, updated_at: '2026-01-02T00:00:00.000Z' },
  );
  state.metricsWatermark = '2026-01-02T00:00:00.000Z';

  // strict, so the refresh is awaited rather than left running behind the held rows.
  const after = await runScan(db, bySymbol(), { ...OPTIONS, now: () => nextSession, strict: true });
  assert.equal(state.deltaLoads, 1, 'the refresh read the delta');
  assert.equal(state.baseLoads - state.deltaLoads, 1, 'and never re-read the universe');
  assert.deepEqual(after.rows.map(({ symbol }) => symbol), ['AAPL', 'MSFT']);
  assert.equal(after.coverage.universe, 2);
});

test('a strict custom-window scan neither reads nor waits on an inactive listing', async () => {
  state.baseRows = [...state.baseRows, baseRow('WBS', { as_of: SESSION_AS_OF - 89 * DAY_MS })];
  state.metricsCount = state.baseRows.length;
  // Its window would be incomplete, which refuses a strict export when the row is a candidate.
  const windows = withWindowRows(state, {
    AAPL: WINDOW_LEVELS,
    MSFT: WINDOW_LEVELS,
    WBS: WINDOW_STALE,
  }) as { query: (text: string, params?: unknown[]) => Promise<unknown> };
  const requested: string[] = [];
  const db = {
    query: (text: string, params: unknown[] = []) => {
      if (text.includes('as windows(symbol, period, as_of, opened')) {
        requested.push(...(params[1] as string[]));
      }
      return windows.query(text, params);
    },
  } as never;
  const highs = query({ limit: 0, fieldFilters: [{ field: 'newHigh', operator: 'is', value: '30D' }] });
  const result = await runScan(db, highs, { ...OPTIONS, strict: true });
  assert.deepEqual([...new Set(requested)].sort(), ['AAPL', 'MSFT'], 'its window is never read');
  assert.equal(result.coverage.localSeries.complete, true);
});

test('a refresh catching up after a stall never hides the listings it has not reached', async () => {
  // The lake stalled for three weeks; the catch-up run has moved just over half the rows so far.
  const stalled = SESSION_AS_OF - 21 * DAY_MS;
  const caughtUp = Array.from({ length: SCANNER_STALLED_SESSION_MIN_ROWS + 1 }, (_, index) =>
    baseRow(`NEW${String(index).padStart(3, '0')}`),
  );
  const notReached = Array.from({ length: SCANNER_STALLED_SESSION_MIN_ROWS }, (_, index) =>
    baseRow(`OLD${String(index).padStart(3, '0')}`, { as_of: stalled }),
  );
  state.baseRows = [
    ...caughtUp,
    ...notReached,
    baseRow('ALXN', { as_of: Date.UTC(2021, 6, 20, 13, 30) }),
  ];
  state.metricsCount = state.baseRows.length;
  const result = await runScan(fakeDb(state), bySymbol(), { ...OPTIONS, strict: true });
  assert.equal(result.total, caughtUp.length + notReached.length, 'the unreached listings stay');
  assert.equal(result.rows.some(({ symbol }) => symbol === 'ALXN'), false, 'a delisting still leaves');
});

test('the rebuilding notice counts the rows the scan can answer from', async () => {
  state.baseRows = [...state.baseRows, baseRow('ALXN', { as_of: Date.UTC(2021, 6, 20, 13, 30) })];
  state.metricsCount = state.baseRows.length;
  state.missingSnapshots = 12_000;
  const result = await runScan(fakeDb(state), query(), OPTIONS);
  assert.ok(
    result.warnings.some((warning) =>
      warning.includes('2 symbols are available and 12000 are awaiting snapshots'),
    ),
  );
});

test('with the source revisions off, the identity reads the tables with the old statement', async () => {
  config.sourceRevisionsEnabled = false;
  config.sourceRevisionShadowEvery = 1;
  const statements: string[] = [];
  const db = {
    query: async (text: string) => {
      statements.push(text);
      return {
        rows: [{
          metrics_count: 2,
          metrics_watermark: 'm1',
          missing_snapshots: 0,
          fundamentals_count: 3,
          fundamentals_watermark: 'f1',
          directory_count: 4,
          directory_watermark: 'd1',
        }],
      };
    },
  } as never;
  const identity = await readWatermark(db, 'stocks', '1d');
  // The statement before migration 061, byte for byte, so `pg_stat_statements` files a rollback
  // under the queryid it had.
  assert.deepEqual(statements, [
    `select
       (select count(*)::int from public.scanner_metrics
         where venue = $1 and interval = $2) as metrics_count,
       (select max(updated_at)::text from public.scanner_metrics
         where venue = $1 and interval = $2) as metrics_watermark,
       ${MISSING_SNAPSHOTS_SQL} as missing_snapshots,
       (select count(*)::int from public.scanner_fundamentals) as fundamentals_count,
       (select max(fetched_at)::text from public.scanner_fundamentals) as fundamentals_watermark,
       (select count(*)::int from public.symbol_directory) as directory_count,
       (select max(fetched_at)::text from public.symbol_directory) as directory_watermark`,
  ]);
  assert.equal(identity.joinedWatermark, 'f1|3|d1|4');
  assert.equal(identity.watermark, 'm1|2|0|f1|3|d1|4');
});

test('with the source revisions on, the identity reads only the two revision rows', async () => {
  const statements: string[] = [];
  const db = {
    query: async (text: string) => {
      statements.push(text);
      return {
        rows: [{
          metrics_count: 2,
          metrics_watermark: 'm1',
          missing_snapshots: 0,
          fundamentals_revision: '7',
          directory_revision: null,
        }],
      };
    },
  } as never;
  const identity = await readWatermark(db, 'stocks', '1d');
  assert.equal(statements.length, 1);
  assert.match(statements[0], /from public\.scanner_source_revisions/);
  assert.doesNotMatch(statements[0], /fetched_at|from public\.scanner_fundamentals|from public\.symbol_directory/);
  // A missing revision row reads as '-' and turns into a number on the next write.
  assert.equal(identity.joinedWatermark, 'r7|r-');
  assert.equal(identity.membership, '2|0');
});

test('the shadow read warns only when the tables moved and the revisions did not', async () => {
  config.sourceRevisionShadowEvery = 2;
  let row: Record<string, unknown> = {
    metrics_count: 2,
    metrics_watermark: 'm1',
    missing_snapshots: 0,
    fundamentals_revision: '1',
    directory_revision: '1',
    fundamentals_count: 3,
    fundamentals_watermark: 'f1',
    directory_count: 4,
    directory_watermark: 'd1',
  };
  const statements: string[] = [];
  const db = {
    query: async (text: string) => {
      statements.push(text);
      return { rows: [row] };
    },
  } as never;
  const warnings: string[] = [];
  const originalWarn = console.warn;
  console.warn = (message: string) => warnings.push(message);
  try {
    const read = () => readWatermark(db, 'stocks', '1d');
    const shadowed = () => statements.at(-1)?.includes('max(fetched_at)') ?? false;

    await read();
    assert.equal(shadowed(), false, 'the first read is not a shadow read');
    const first = await read();
    assert.equal(shadowed(), true, 'every second read is');
    assert.equal(first.joinedWatermark, 'r1|r1', 'a shadow read still returns the revisions');
    assert.deepEqual(warnings, [], 'the first sample has nothing to compare with');

    // Both moved: a write the triggers counted.
    row = { ...row, fundamentals_revision: '2', fundamentals_watermark: 'f2' };
    await read();
    await read();
    assert.deepEqual(warnings, []);

    // Only a revision moved: allowed, a revision may move more often than the stamps.
    row = { ...row, directory_revision: '2' };
    await read();
    await read();
    assert.deepEqual(warnings, []);

    // Only the tables moved: a write the triggers missed.
    row = { ...row, directory_count: 5 };
    await read();
    await read();
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /^\[scanner\] source revision missed a change /);
  } finally {
    console.warn = originalWarn;
  }
});
