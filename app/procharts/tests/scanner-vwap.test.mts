import assert from 'node:assert/strict';
import { test } from 'node:test';

import { calculateVwapBand } from '../../../packages/scanner-core/src/vwap.ts';
import {
  collectScannerIndicatorColumns,
  isScannerFieldFilter,
  isScannerFilterState,
  matchesScannerFieldFilter,
  normalizeScannerFieldFilters,
  parseScannerSearchParams,
  parseScannerVwapOptions,
  resolveScannerIndicatorValue,
  scannerFilterIdentity,
  scannerFilterTargetColumn,
  scannerIndicatorColumn,
  scannerVwapReadyColumn,
  DEFAULT_SCANNER_FILTERS,
  SCANNER_INDICATOR_LINES,
  type ScannerFieldFilter,
  type ScannerRow,
} from '../lib/scanner.ts';
import {
  VWAP_PRESETS,
  describeVwapPlot,
  isCustomVwapDraft,
  vwapDraftError,
  vwapFilterSubject,
  vwapOptionDraft,
  vwapOptionsFromDraft,
  vwapPresetMatchingFilter,
  vwapSettingsSubtitle,
} from '../features/scanner/lib/scanner-vwap-editor.ts';
import { matchingPresetId } from '../features/scanner/lib/scanner-config.ts';
import { getChartLayoutStorageKey } from '../lib/chart-layout-storage.ts';
import { readChartVwapOptions } from '../lib/chart-vwap-settings.ts';

const row = (price: number, technicals: Record<string, number>): ScannerRow => ({
  id: 'STOCK:AAPL',
  symbol: 'AAPL',
  name: 'Apple Inc.',
  assetGroup: 'stocks',
  venue: 'stocks',
  market: 'NASDAQ',
  currency: 'USD',
  price,
  change: 0,
  changePercent: 0,
  high: price,
  low: price,
  volume: 1,
  quoteVolume: price,
  technicals,
});

/** A chip saved before VWAP had settings: no line, no options. */
const LEGACY_CHIP: ScannerFieldFilter = {
  field: 'vwap',
  operator: 'lt',
  value: '',
  target: 'price',
  timeframe: '1D',
};

const yearUpper = (bandMultiplier: number, overrides: Partial<ScannerFieldFilter> = {}) =>
  ({
    field: 'vwap',
    operator: 'lt',
    value: '',
    target: 'price',
    line: 'upper',
    timeframe: '1D',
    vwapOptions: { anchor: 'year', bandsMode: 'stdev', bandMultiplier },
    ...overrides,
  }) as ScannerFieldFilter;

test('a saved Session chip keeps its column, identity and answer', () => {
  assert.equal(
    SCANNER_INDICATOR_LINES.vwap?.[0],
    'vwap',
    'a missing line must resolve to the average',
  );
  assert.equal(scannerIndicatorColumn('vwap', undefined, '1D'), 'VWAP');
  assert.ok(isScannerFieldFilter(LEGACY_CHIP));
  const identity = scannerFilterIdentity(LEGACY_CHIP);
  assert.equal(identity, 'vwap:VWAP:close');
  // Re-saving writes `line: 'vwap'`, and a Session chip may carry Session options: same chip.
  assert.equal(scannerFilterIdentity({ ...LEGACY_CHIP, line: 'vwap' }), identity);
  assert.equal(
    scannerFilterIdentity({ ...LEGACY_CHIP, vwapOptions: { anchor: 'session' } }),
    identity,
  );
  assert.deepEqual(collectScannerIndicatorColumns([LEGACY_CHIP]), ['VWAP']);
  assert.deepEqual(collectScannerIndicatorColumns([{ ...LEGACY_CHIP, operator: 'crossesDown' }]), [
    'VWAP',
    'VWAP[1]',
    'close[1]',
  ]);
  assert.equal(matchesScannerFieldFilter(row(100, { VWAP: 99 }), LEGACY_CHIP), true);
  assert.equal(matchesScannerFieldFilter(row(100, { VWAP: 101 }), LEGACY_CHIP), false);
  assert.equal(scannerVwapReadyColumn(LEGACY_CHIP), null);
  // A saved screen holding one is still a valid screen.
  assert.ok(isScannerFilterState({ ...DEFAULT_SCANNER_FILTERS, fieldFilters: [LEGACY_CHIP] }));
});

test('a vwap target is still the Session VWAP', () => {
  const smaAboveVwap: ScannerFieldFilter = {
    field: 'sma',
    operator: 'gt',
    value: '',
    length: '20',
    target: 'vwap',
    timeframe: '1W',
  };
  assert.ok(isScannerFieldFilter(smaAboveVwap));
  assert.equal(scannerFilterTargetColumn(smaAboveVwap), 'VWAP|1W');
});

test('columns are requested only as the plot needs them', () => {
  assert.deepEqual(
    collectScannerIndicatorColumns([yearUpper(2, { operator: 'crossesDown', timeframe: '1W' })]),
    ['VWAP@Y|1W', 'VWAP.sd@Y|1W', 'VWAP@Y[1]|1W', 'VWAP.sd@Y[1]|1W', 'close|1W', 'close[1]|1W'],
  );
  // Percentage bands are the average times a constant: no deviation is read.
  assert.deepEqual(
    collectScannerIndicatorColumns([
      yearUpper(1.5, {
        vwapOptions: { anchor: 'month', bandsMode: 'percent', bandMultiplier: 1.5 },
      }),
    ]),
    ['VWAP@M'],
  );
  // The average itself never needs the deviation, whatever the band settings say.
  assert.deepEqual(collectScannerIndicatorColumns([yearUpper(2, { line: 'vwap' })]), ['VWAP@Y']);
  assert.deepEqual(
    collectScannerIndicatorColumns([
      { ...LEGACY_CHIP, line: 'lower', vwapOptions: { anchor: 'earnings' } },
    ]),
    ['VWAP@E', 'VWAP.sd@E'],
  );
  assert.deepEqual(
    collectScannerIndicatorColumns([{ ...LEGACY_CHIP, vwapOptions: { anchor: 'decade' } }]),
    ['VWAP@10Y'],
  );
});

test('bands are the chart engine own arithmetic, bit for bit', () => {
  const average = 187.33;
  const deviation = 3.217;
  const technicals = { 'VWAP@Y': average, 'VWAP.sd@Y': deviation };
  for (const multiplier of [0, 0.3, 1, 2.5, 3]) {
    const band = calculateVwapBand({ vwap: [average], stdev: [deviation] }, 'stdev', multiplier);
    assert.equal(
      resolveScannerIndicatorValue(row(0, technicals), yearUpper(multiplier)),
      band.upper[0],
    );
    assert.equal(
      resolveScannerIndicatorValue(row(0, technicals), yearUpper(multiplier, { line: 'lower' })),
      band.lower[0],
    );
    // The literal Pine form, which differs from `vwap + sd * m` in the low bits.
    assert.equal(band.upper[0], average + (average + deviation * 1 - average) * multiplier);
  }
  const percent = calculateVwapBand({ vwap: [average], stdev: [0] }, 'percent', 1.5);
  assert.equal(
    resolveScannerIndicatorValue(
      row(0, { 'VWAP@M': average }),
      yearUpper(1.5, {
        vwapOptions: { anchor: 'month', bandsMode: 'percent', bandMultiplier: 1.5 },
      }),
    ),
    percent.upper[0],
  );
  assert.equal(percent.upper[0], average + average * 0.01 * 1.5);
  // A band with no deviation stored has no value, rather than collapsing onto the average.
  assert.equal(
    resolveScannerIndicatorValue(row(0, { 'VWAP@Y': average }), yearUpper(1)),
    undefined,
  );
});

test('the presets screen what their titles say, crosses included', () => {
  const byId = Object.fromEntries(VWAP_PRESETS.map((preset) => [preset.id, preset.filter]));
  const chip = (
    id: string,
    vwapOptions = { anchor: 'year', bandsMode: 'stdev', bandMultiplier: 2 },
  ) => ({ field: 'vwap', timeframe: '1D', ...byId[id], vwapOptions }) as ScannerFieldFilter;
  // Year VWAP 100, deviation 5: bands at 90 and 110 with the x2 multiplier.
  const now = (price: number) => row(price, { 'VWAP@Y': 100, 'VWAP.sd@Y': 5 });
  assert.equal(matchesScannerFieldFilter(now(101), chip('price-above-vwap')), true);
  assert.equal(matchesScannerFieldFilter(now(99), chip('price-above-vwap')), false);
  assert.equal(matchesScannerFieldFilter(now(99), chip('price-below-vwap')), true);
  assert.equal(matchesScannerFieldFilter(now(111), chip('price-above-upper-band')), true);
  assert.equal(matchesScannerFieldFilter(now(109), chip('price-above-upper-band')), false);
  assert.equal(matchesScannerFieldFilter(now(89), chip('price-below-lower-band')), true);

  // ta.crossover(close, vwap): close was at or under the VWAP and is now above it.
  const crossing = (previousClose: number, price: number) =>
    row(price, {
      'VWAP@Y': 100,
      'VWAP.sd@Y': 5,
      'VWAP@Y[1]': 100,
      'VWAP.sd@Y[1]': 5,
      'close[1]': previousClose,
    });
  assert.equal(matchesScannerFieldFilter(crossing(100, 101), chip('price-crosses-up-vwap')), true);
  assert.equal(matchesScannerFieldFilter(crossing(101, 102), chip('price-crosses-up-vwap')), false);
  assert.equal(matchesScannerFieldFilter(crossing(100, 99), chip('price-crosses-down-vwap')), true);
  assert.equal(
    matchesScannerFieldFilter(crossing(110, 111), chip('price-crosses-up-upper-band')),
    true,
  );
  assert.equal(
    matchesScannerFieldFilter(crossing(109, 110), chip('price-crosses-up-upper-band')),
    false,
  );
  assert.equal(
    matchesScannerFieldFilter(crossing(90, 89), chip('price-crosses-down-lower-band')),
    true,
  );
});

test('chips that differ only by band width are two conditions, and both survive', () => {
  const twice = yearUpper(2);
  const once = yearUpper(1);
  assert.notEqual(scannerFilterIdentity(twice), scannerFilterIdentity(once));
  assert.notEqual(
    scannerFilterIdentity(
      yearUpper(2, { vwapOptions: { anchor: 'year', bandsMode: 'percent', bandMultiplier: 2 } }),
    ),
    scannerFilterIdentity(twice),
  );
  assert.notEqual(
    scannerFilterIdentity({ ...LEGACY_CHIP, vwapOptions: { anchor: 'week' } }),
    scannerFilterIdentity(LEGACY_CHIP),
  );
  assert.equal(normalizeScannerFieldFilters([twice, once, twice]).length, 2);
  // On the average itself the band settings are not part of the condition.
  assert.equal(
    scannerFilterIdentity(yearUpper(2, { line: 'vwap' })),
    scannerFilterIdentity(yearUpper(3, { line: 'vwap' })),
  );
});

test('settings are guarded strictly, and only where they belong', () => {
  assert.ok(isScannerFieldFilter(yearUpper(0.3)), 'the stepper increment is not a grid');
  assert.ok(isScannerFieldFilter(yearUpper(0)));
  assert.ok(isScannerFieldFilter({ ...LEGACY_CHIP, vwapOptions: {} }));
  assert.ok(!isScannerFieldFilter(yearUpper(-0.5)));
  assert.ok(!isScannerFieldFilter(yearUpper(Number.NaN)));
  assert.ok(!isScannerFieldFilter(yearUpper(Number.POSITIVE_INFINITY)));
  for (const vwapOptions of [
    { anchor: 'dividends' },
    { anchor: 'splits' },
    { anchor: 'Year' },
    { bandsMode: 'sigma' },
    { bandMultiplier: '2' },
    { anchor: 'year', source: 'close' },
    [],
    null,
    'year',
  ]) {
    assert.ok(
      !isScannerFieldFilter({ ...LEGACY_CHIP, vwapOptions } as unknown as ScannerFieldFilter),
      JSON.stringify(vwapOptions),
    );
  }
  assert.ok(
    !isScannerFieldFilter({
      field: 'sma',
      operator: 'lt',
      value: '',
      target: 'price',
      vwapOptions: { anchor: 'year' },
    } as ScannerFieldFilter),
    'only the VWAP field carries VWAP settings',
  );
  assert.ok(!isScannerFieldFilter({ ...LEGACY_CHIP, line: 'basis' }));
  assert.deepEqual(parseScannerVwapOptions({ anchor: 'century' }), {
    anchor: 'century',
    bandsMode: 'stdev',
    bandMultiplier: 1,
  });
});

test('a new key waits on the ready marker; the bare key never does', () => {
  assert.equal(scannerVwapReadyColumn(yearUpper(2)), 'VWAPOK');
  assert.equal(scannerVwapReadyColumn(yearUpper(2, { timeframe: '1W' })), 'VWAPOK|1W');
  assert.equal(scannerVwapReadyColumn({ ...LEGACY_CHIP, line: 'upper' }), 'VWAPOK');
  assert.equal(
    scannerVwapReadyColumn({
      ...LEGACY_CHIP,
      line: 'upper',
      vwapOptions: { bandsMode: 'percent', bandMultiplier: 2 },
    }),
    null,
    'a Session percentage band reads only the bare VWAP',
  );
});

test('the settings ride the URL the scanner route parses', () => {
  const filter = yearUpper(2.5, { timeframe: '60' });
  const parsed = parseScannerSearchParams(
    new URLSearchParams({ filters: JSON.stringify([filter]) }),
  );
  assert.deepEqual(parsed.fieldFilters, [filter], 'a valid chip is kept whole');
  assert.throws(
    () =>
      parseScannerSearchParams(
        new URLSearchParams({
          filters: JSON.stringify([filter, { ...LEGACY_CHIP, vwapOptions: { anchor: 'dividends' } }]),
        }),
      ),
    /filters\[1\] is not a valid scanner filter/,
    'an unreadable chip is refused, not dropped: dropping it would widen the scan',
  );
});

test('the editor stores defaults as the bare shape and states everything else', () => {
  const defaults = vwapOptionDraft();
  assert.deepEqual(defaults, { anchor: 'session', bandsMode: 'stdev', bandMultiplier: '1' });
  assert.equal(vwapOptionsFromDraft(defaults, 'upper'), undefined);
  assert.deepEqual(
    vwapOptionsFromDraft({ ...defaults, anchor: 'year', bandMultiplier: '0.3' }, 'upper'),
    {
      anchor: 'year',
      bandsMode: 'stdev',
      bandMultiplier: 0.3,
    },
  );
  // The VWAP plot never reads the multiplier, so an unreadable one is simply not stored.
  assert.deepEqual(
    vwapOptionsFromDraft({ ...defaults, anchor: 'year', bandMultiplier: '' }, 'vwap'),
    {
      anchor: 'year',
    },
  );

  assert.equal(vwapDraftError({ ...defaults, bandMultiplier: '0.3' }, 'upper'), null);
  assert.equal(vwapDraftError({ ...defaults, bandMultiplier: '0' }, 'lower'), null);
  for (const text of ['-1', '', 'abc', '1e3', '--2']) {
    assert.equal(
      vwapDraftError({ ...defaults, bandMultiplier: text }, 'upper'),
      'Bands Multiplier: enter 0 or more.',
      text,
    );
    assert.equal(vwapDraftError({ ...defaults, bandMultiplier: text }, 'vwap'), null, text);
  }

  const seed = vwapOptionDraft({ anchor: 'quarter', bandsMode: 'percent', bandMultiplier: 2 });
  assert.equal(isCustomVwapDraft(seed, seed), false, 'measured against what Reset restores');
  assert.equal(isCustomVwapDraft({ ...seed, bandMultiplier: '2.0' }, seed), false);
  assert.equal(isCustomVwapDraft({ ...seed, anchor: 'year' }, seed), true);
});

test('the editor words its settings, its plot and its chip as the design does', () => {
  assert.equal(
    vwapSettingsSubtitle(vwapOptionDraft()),
    'Session anchor · bands at 1 standard deviation',
  );
  assert.equal(
    vwapSettingsSubtitle(vwapOptionDraft({ anchor: 'year', bandMultiplier: 2 })),
    'Year anchor · bands at 2 standard deviations',
  );
  assert.equal(
    describeVwapPlot('upper', vwapOptionDraft({ anchor: 'year', bandMultiplier: 2 })),
    'Upper Band is VWAP plus 2 standard deviations, anchored at the first bar of each year.',
  );
  assert.equal(
    describeVwapPlot(
      'lower',
      vwapOptionDraft({ anchor: 'month', bandsMode: 'percent', bandMultiplier: 1.5 }),
    ),
    'Lower Band is VWAP minus 1.5% of VWAP, anchored at the first bar of each month.',
  );
  assert.equal(
    describeVwapPlot('vwap', vwapOptionDraft()),
    'VWAP of (H + L + C)/3, weighted by volume from the first bar of each session.',
  );
  assert.equal(vwapFilterSubject(LEGACY_CHIP), 'VWAP Session');
  assert.equal(vwapFilterSubject(yearUpper(2)), 'VWAP Year upper ×2');
  const percent = { anchor: 'month', bandsMode: 'percent', bandMultiplier: 1.5 } as const;
  assert.equal(
    vwapFilterSubject(yearUpper(1.5, { vwapOptions: percent })),
    'VWAP Month upper +1.5%',
  );
  assert.equal(
    vwapFilterSubject(yearUpper(1.5, { line: 'lower', vwapOptions: percent })),
    'VWAP Month lower −1.5%',
  );
});

test('the one-tap list is the design own, and a saved Session chip reopens on its preset', () => {
  assert.deepEqual(
    VWAP_PRESETS.map((preset) => preset.title),
    [
      'Price above VWAP',
      'Price below VWAP',
      'Price crosses up VWAP',
      'Price crosses down VWAP',
      'Price above Upper Band',
      'Price below Lower Band',
      'Price crosses up Upper Band',
      'Price crosses down Lower Band',
    ],
  );
  assert.equal(
    matchingPresetId(vwapPresetMatchingFilter(LEGACY_CHIP), [...VWAP_PRESETS]),
    'price-above-vwap',
  );
  assert.equal(
    matchingPresetId(vwapPresetMatchingFilter(yearUpper(2)), [...VWAP_PRESETS]),
    'price-above-upper-band',
  );
});

const USER_ID = 'user-42';
const storageWith = (indicators: unknown[]) => ({
  getItem: (key: string) =>
    key === getChartLayoutStorageKey(USER_ID)
      ? JSON.stringify({
          activeId: 'a',
          layouts: [
            {
              id: 'a',
              name: 'Layout a',
              createdAt: 1,
              updatedAt: 2,
              selectedLayoutId: 'single',
              activePaneIndex: 0,
              panes: [],
              indicators,
            },
          ],
        })
      : null,
});

test('a new filter opens on the chart VWAP anchor, bands mode and band #1 width', () => {
  const vwap = (settings: Record<string, unknown>, definitionId = 'vwap') => ({
    id: `vwap-${JSON.stringify(settings)}`,
    definitionId,
    visible: true,
    settings,
  });
  assert.deepEqual(
    readChartVwapOptions(
      USER_ID,
      storageWith([
        vwap({
          vwapAnchor: 'year',
          vwapBandsMode: 'percent',
          vwapBand1Multiplier: 2.5,
          source: 'close',
        }),
      ]),
    ),
    { anchor: 'year', bandsMode: 'percent', bandMultiplier: 2.5 },
  );
  assert.deepEqual(readChartVwapOptions(USER_ID, storageWith([vwap({}, 'vwap-session')])), {
    anchor: 'session',
    bandsMode: 'stdev',
    bandMultiplier: 1,
  });
  // The scanner keeps no dividend history, so that anchor opens on Session.
  assert.deepEqual(
    readChartVwapOptions(USER_ID, storageWith([vwap({ vwapAnchor: 'dividends' })])),
    {
      anchor: 'session',
      bandsMode: 'stdev',
      bandMultiplier: 1,
    },
  );
  assert.equal(readChartVwapOptions(USER_ID, storageWith([])), null);
  assert.equal(readChartVwapOptions(null, storageWith([vwap({})])), null);
});
