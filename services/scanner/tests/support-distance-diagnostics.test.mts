import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_SCANNER_FILTERS,
  scannerTrendlineCandidateColumn,
  scannerTrendlineColumn,
  scannerTrendlineReadyColumn,
  scannerVolumeZoneColumn,
  scannerVolumeZoneReadyColumn,
  scannerVolumeZoneScoreColumn,
  type ScannerFieldFilter,
  type ScannerQuery,
  type ScannerRow,
} from '../../../packages/scanner-core/src/index.ts';
import { buildSupportDistanceDiagnostics } from '../src/support-distance-diagnostics.ts';

const row = (technicals: Record<string, number> = {}, symbol = 'PRIVATE'): ScannerRow => ({
  id: 'private-row-id',
  symbol,
  name: 'Private company name',
  assetGroup: 'stocks',
  venue: 'NASDAQ',
  market: 'NASDAQ',
  currency: 'USD',
  price: 100,
  change: 0,
  changePercent: 0,
  high: 101,
  low: 99,
  volume: 1_000,
  quoteVolume: 100_000,
  technicals,
});
const query = (fieldFilters: ScannerFieldFilter[]): ScannerQuery => ({
  ...DEFAULT_SCANNER_FILTERS,
  offset: 0,
  limit: 50,
  fieldFilters,
});
const trendFilter: ScannerFieldFilter = {
  field: 'trendlineSupportDistance',
  operator: 'near',
  value: '1',
};
const zoneFilter: ScannerFieldFilter = {
  field: 'srVolumeSupportDistance',
  operator: 'between',
  value: '-1',
  valueTo: '1',
};

test('healthy scans with matches and unrelated filters produce no support diagnostics', () => {
  assert.deepEqual(buildSupportDistanceDiagnostics([row()], query([]), 0), []);
  assert.deepEqual(
    buildSupportDistanceDiagnostics(
      [row({ [scannerTrendlineReadyColumn('1D')]: 1, ATLS: 99.5 })],
      query([trendFilter]),
      1,
    ),
    [],
  );
  assert.deepEqual(
    buildSupportDistanceDiagnostics([row()], query([{ ...trendFilter, value: '' }]), 0),
    [],
  );
});

test('empty scans distinguish calculated levels outside the condition from missing calculations', () => {
  const diagnostics = buildSupportDistanceDiagnostics(
    [
      row({ [scannerTrendlineReadyColumn('1D')]: 1, ATLS: 90 }),
      row({ [scannerTrendlineReadyColumn('1D')]: 1 }),
    ],
    query([trendFilter]),
    0,
  );
  assert.deepEqual(diagnostics, [
    {
      event: 'scanner-support-distance',
      reason: 'healthy-no-matches',
      family: 'auto-trend-lines',
      field: 'trendlineSupportDistance',
      timeframe: '1D',
      geometrySignature: 'default',
      candidateCount: 2,
      readyCount: 2,
      missingCount: 0,
      unmaintainedCount: 0,
      availableLevelCount: 1,
      matchingCount: 0,
      finalResultCount: 0,
    },
  ]);
  assert.doesNotMatch(JSON.stringify(diagnostics), /private-row-id|PRIVATE|Private company name/);
});

test('partial scans report missing calculations even when other rows match', () => {
  const readyColumn = scannerTrendlineReadyColumn('1W', { lookbackBars: 300 });
  const diagnostics = buildSupportDistanceDiagnostics(
    [row({ [readyColumn]: 1 }), row({ [readyColumn]: 0 }), row()],
    query([{ ...trendFilter, timeframe: '1W', trendlineOptions: { lookbackBars: 300 } }]),
    1,
  );
  assert.equal(diagnostics[0]?.reason, 'missing-calculations');
  assert.equal(diagnostics[0]?.missingCount, 2);
  assert.equal(diagnostics[0]?.readyCount, 1);
  assert.equal(diagnostics[0]?.timeframe, '1W');
  assert.notEqual(diagnostics[0]?.geometrySignature, 'default');
  assert.equal(diagnostics[0]?.finalResultCount, 1);
});

test('custom zones count their own readiness and do not borrow shipped geometry levels', () => {
  const volumeZoneOptions = { pivotBars: 20 };
  const readyColumn = scannerVolumeZoneReadyColumn(volumeZoneOptions)!;
  const customFilter = { ...zoneFilter, volumeZoneOptions };
  const diagnostics = buildSupportDistanceDiagnostics(
    [row({ [readyColumn]: 1 }), row({ SRVZS: 99.5, 'SRVZS.score': 8 })],
    query([customFilter]),
    0,
  );
  assert.equal(diagnostics[0]?.reason, 'missing-calculations');
  assert.equal(diagnostics[0]?.missingCount, 1);
  assert.equal(diagnostics[0]?.availableLevelCount, 0);
  assert.equal(diagnostics[0]?.timeframe, '1D/1W/1M');
});

test('shipped zones with no selected-side level are no-levels, including ready empty rows', () => {
  const diagnostics = buildSupportDistanceDiagnostics(
    [row({ SRVZOK: 1 }), row({ SRVZR: 120, 'SRVZR.score': 8 })],
    query([zoneFilter]),
    0,
  );
  assert.equal(diagnostics[0]?.reason, 'no-levels');
  assert.equal(diagnostics[0]?.readyCount, 2);
  assert.equal(diagnostics[0]?.missingCount, 0);
  assert.equal(diagnostics[0]?.availableLevelCount, 0);
});

test('available zone levels respect the selected strength floor', () => {
  const selectedFilter = { ...zoneFilter, minStrength: '5' };
  const diagnostics = buildSupportDistanceDiagnostics(
    [
      row({
        [scannerVolumeZoneColumn(zoneFilter.field)]: 99.5,
        [scannerVolumeZoneScoreColumn(zoneFilter.field)]: 3,
      }),
      row({
        [scannerVolumeZoneColumn(zoneFilter.field)]: 90,
        [scannerVolumeZoneScoreColumn(zoneFilter.field)]: 8,
      }),
    ],
    query([selectedFilter]),
    0,
  );
  assert.equal(diagnostics[0]?.availableLevelCount, 1);
  assert.equal(diagnostics[0]?.matchingCount, 0);
  assert.equal(diagnostics[0]?.minStrength, 5);
});

test('near trendline diagnostics use retained candidates and count per-filter matches', () => {
  const diagnostics = buildSupportDistanceDiagnostics(
    [
      row({
        [scannerTrendlineReadyColumn('1D')]: 1,
        [scannerTrendlineColumn('trendlineSupportDistance', '1D')]: 90,
        [scannerTrendlineCandidateColumn('trendlineSupportDistance', '1D', undefined, 0)]: 99.5,
        SRVZOK: 1,
      }),
    ],
    query([trendFilter, zoneFilter]),
    0,
  );
  assert.equal(diagnostics.length, 2);
  assert.equal(diagnostics[0]?.candidateCount, 1);
  assert.equal(diagnostics[0]?.availableLevelCount, 1);
  assert.equal(diagnostics[0]?.matchingCount, 1);
  assert.equal(diagnostics[1]?.reason, 'no-levels');
});

test('diagnostic candidates retain other scan conditions without logging their values', () => {
  const diagnostics = buildSupportDistanceDiagnostics(
    [row({ [scannerTrendlineReadyColumn('1D')]: 1, ATLS: 99.5 })],
    query([trendFilter, { field: 'price', operator: 'gt', value: '200' }]),
    0,
  );
  assert.equal(diagnostics[0]?.candidateCount, 0);
  assert.equal(diagnostics[0]?.reason, 'healthy-no-matches');
});

test('resistance requests report the same readiness and finite-level diagnostics', () => {
  const volumeZoneOptions = { pivotBars: 20 };
  const readyColumn = scannerVolumeZoneReadyColumn(volumeZoneOptions)!;
  const diagnostics = buildSupportDistanceDiagnostics(
    [row({ [scannerTrendlineReadyColumn('1D')]: 1, ATLR: Number.NaN, [readyColumn]: 0 })],
    query([
      { ...trendFilter, field: 'trendlineResistanceDistance' },
      { ...zoneFilter, field: 'srVolumeResistanceDistance', volumeZoneOptions },
    ]),
    0,
  );
  assert.equal(diagnostics[0]?.field, 'trendlineResistanceDistance');
  assert.equal(diagnostics[0]?.reason, 'no-levels');
  assert.equal(diagnostics[0]?.availableLevelCount, 0);
  assert.equal(diagnostics[1]?.field, 'srVolumeResistanceDistance');
  assert.equal(diagnostics[1]?.reason, 'missing-calculations');
  assert.equal(diagnostics[1]?.missingCount, 1);
});

test('sparse weekly series are separate from missing calculations on a maintained weekly row', () => {
  const weeklyQuery = query([{ ...trendFilter, timeframe: '1W' }]);
  const series = new Map([['1w' as const, new Set(['MAINTAINED'])]]);
  const diagnostics = buildSupportDistanceDiagnostics(
    [row({ [scannerTrendlineReadyColumn('1W')]: 1 }, 'MAINTAINED'), row({}, 'SPARSE')],
    weeklyQuery,
    0,
    series,
  );
  assert.equal(diagnostics[0]?.reason, 'no-levels');
  assert.equal(diagnostics[0]?.candidateCount, 1);
  assert.equal(diagnostics[0]?.readyCount, 1);
  assert.equal(diagnostics[0]?.missingCount, 0);
  assert.equal(diagnostics[0]?.unmaintainedCount, 1);

  const pending = buildSupportDistanceDiagnostics(
    [row({}, 'MAINTAINED'), row({}, 'SPARSE')],
    weeklyQuery,
    0,
    series,
  );
  assert.equal(pending[0]?.reason, 'missing-calculations');
  assert.equal(pending[0]?.missingCount, 1);
  assert.equal(pending[0]?.unmaintainedCount, 1);
});

test('an entirely absent weekly series is unmaintained, while unknown presence stays measurable', () => {
  const weeklyQuery = query([{ ...trendFilter, timeframe: '1W' }]);
  const diagnostics = buildSupportDistanceDiagnostics(
    [row()],
    weeklyQuery,
    0,
    new Map([['1w', new Set()]]),
  );
  assert.equal(diagnostics[0]?.reason, 'unmaintained-series');
  assert.equal(diagnostics[0]?.candidateCount, 0);
  assert.equal(diagnostics[0]?.missingCount, 0);
  assert.equal(diagnostics[0]?.unmaintainedCount, 1);

  const unknown = buildSupportDistanceDiagnostics([row()], weeklyQuery, 0, new Map());
  assert.equal(unknown[0]?.reason, 'missing-calculations');
  assert.equal(unknown[0]?.candidateCount, 1);
  assert.equal(unknown[0]?.unmaintainedCount, 0);
});

test('an uncomputed local condition cannot hide missing support calculations', () => {
  const diagnostics = buildSupportDistanceDiagnostics(
    [row()],
    query([
      trendFilter,
      { field: 'srSupportDistance', operator: 'between', value: '-1', valueTo: '1' },
    ]),
    0,
  );
  assert.equal(diagnostics[0]?.reason, 'missing-calculations');
  assert.equal(diagnostics[0]?.candidateCount, 1);
  assert.equal(diagnostics[0]?.missingCount, 1);
});
