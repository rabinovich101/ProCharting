// The "Strategy signal" filter: screening a published Community strategy's buy/sell markers.
//
// What these protect is mostly what the filter must NOT do. It names a row in another table by id,
// so it is the one filter whose subject can be deleted or rewritten while a saved preset still
// refers to it, and the safe behaviour in each case is different: a deleted study must not take
// the person's other filters down with it, and an edited study must not go on being answered from
// values computed off source it no longer has.
//
// Run: npx -y tsx tests/scanner-proscript-signals.test.mts

import assert from 'node:assert/strict';

import {
  DEFAULT_SCANNER_FILTERS,
  SCANNER_PROSCRIPT_SIGNAL_TIMEFRAMES,
  SCANNER_PROSCRIPT_WITHIN_DAYS_MAX,
  applyScannerQuery,
  collectScannerProScriptSignalRequests,
  filterScannerRows,
  isScannerFieldFilter,
  isScannerFilterState,
  isScannerProScriptSignalFilterActive,
  matchesScannerFieldFilter,
  parseScannerProScriptIndicatorId,
  parseScannerProScriptWithinDays,
  scannerFilterIdentity,
  scannerProScriptReadyColumn,
  scannerProScriptSignalColumn,
  scannerProScriptSignalOfShape,
  stripScannerLocalFilters,
  type ScannerFieldFilter,
  type ScannerRow,
} from '../lib/scanner';
import {
  isScannerStrategySource,
  scannerStrategyMatchesSearch,
} from '../features/scanner/lib/scanner-strategies';

const ID = '710cde01-38c7-47e7-b2f7-753ccf4a0169';
const GONE = 'deadbeef-0000-4000-8000-000000000000';
const HASH = 'f18a3415af9b';
const DAY = 86_400_000;
const AS_OF = Date.UTC(2026, 8, 4);

const chip = (overrides: Partial<ScannerFieldFilter> = {}): ScannerFieldFilter => ({
  field: 'proscriptSignal',
  operator: 'is',
  value: 'buy',
  timeframe: '1D',
  indicatorId: ID,
  indicatorHash: HASH,
  withinDays: '30',
  ...overrides,
});

const row = (technicals: Record<string, number>): ScannerRow =>
  ({
    id: 'NASDAQ:AAPL', symbol: 'AAPL', name: 'Apple', assetGroup: 'stocks', venue: 'NASDAQ',
    market: 'america', currency: 'USD', price: 100, asOf: AS_OF, change: 0, changePercent: 0,
    high: 1, low: 1, volume: 1, quoteVolume: 1, technicals,
  }) as ScannerRow;

const ready = (timeframe = '1D', extra: Record<string, number> = {}) =>
  row({ [scannerProScriptReadyColumn(ID, HASH, timeframe)]: 1, ...extra });

const firedAt = (time: number, signal: 'buy' | 'sell' = 'buy', timeframe = '1D') =>
  ready(timeframe, { [scannerProScriptSignalColumn(signal, ID, HASH, timeframe)]: time });

const matchesSignalFilter = (
  candidate: ScannerRow,
  filter: ScannerFieldFilter,
  scanTime = AS_OF,
) => matchesScannerFieldFilter(candidate, filter, scanTime);

// --- shape ------------------------------------------------------------------------------------

assert.equal(isScannerFieldFilter(chip()), true);
assert.equal(isScannerProScriptSignalFilterActive(chip()), true);

for (const missing of ['indicatorId', 'indicatorHash', 'withinDays'] as const) {
  const partial = chip();
  delete partial[missing];
  assert.equal(isScannerFieldFilter(partial), false, `${missing} is not optional`);
  assert.equal(isScannerProScriptSignalFilterActive(partial), false);
}

assert.equal(isScannerFieldFilter(chip({ indicatorId: 'not-a-uuid' })), false);
assert.equal(isScannerFieldFilter(chip({ indicatorHash: 'NOTHEX' })), false);
assert.equal(isScannerFieldFilter(chip({ value: 'maybe' })), false);
assert.equal(isScannerFieldFilter(chip({ operator: 'gt' })), false);
assert.equal(isScannerFieldFilter(chip({ withinDays: '0' })), false);
assert.equal(isScannerFieldFilter(chip({ withinDays: '-3' })), false);
assert.equal(isScannerFieldFilter(chip({ withinDays: '1.5' })), false);
assert.equal(
  isScannerFieldFilter(chip({ withinDays: String(SCANNER_PROSCRIPT_WITHIN_DAYS_MAX + 1) })),
  false,
);
assert.equal(isScannerFieldFilter(chip({ trendAge: '2' })), false, 'no borrowed properties');
// Only this field may carry them, or another family's chip could smuggle one through.
assert.equal(isScannerFieldFilter({ field: 'rsi', operator: 'gt', value: '70', indicatorId: ID }), false);

// Monthly and the intraday intervals are deliberately not offered: a study needs 179 bars before
// its first real flip, which is fifteen years of native monthly ones.
assert.deepEqual([...SCANNER_PROSCRIPT_SIGNAL_TIMEFRAMES], ['1D', '1W']);
assert.equal(isScannerFieldFilter(chip({ timeframe: '1M' })), false);
assert.equal(isScannerFieldFilter(chip({ timeframe: '60' })), false);
assert.equal(isScannerFieldFilter(chip({ timeframe: '1W' })), true);

assert.equal(parseScannerProScriptIndicatorId(ID.toUpperCase()), ID);
assert.equal(parseScannerProScriptWithinDays(' 30 '), 30);

// --- a deleted study must not cost the person their other filters -----------------------------

// `query.ts` is synchronous, pure and shared with `services/scanner`, so it can never ask whether a
// study still exists. It must not want to either: `isScannerFilterState` accepts a saved set only
// when EVERY filter validates, so a rule that rejected a deleted study's id would throw away the
// whole preset. Format-only validation is what keeps the rest of the set loadable; the dead chip
// is dropped by the scanner screen once the library has loaded, and matches nothing until then.
const survivor: ScannerFieldFilter = { field: 'marketCap', operator: 'gt', value: '1000000000' };
const preset = {
  ...DEFAULT_SCANNER_FILTERS,
  fieldFilters: [survivor, chip({ indicatorId: GONE })],
};
assert.equal(
  isScannerFilterState(preset),
  true,
  'a chip naming a deleted study must not annihilate the preset around it',
);
assert.equal(
  isScannerFilterState({ ...DEFAULT_SCANNER_FILTERS, fieldFilters: [survivor] }),
  true,
);
assert.equal(matchesSignalFilter(firedAt(AS_OF - DAY), chip({ indicatorId: GONE })), false);

// --- the window -------------------------------------------------------------------------------

assert.equal(matchesSignalFilter(firedAt(AS_OF), chip()), true, 'today is inside 30 days');
assert.equal(matchesSignalFilter(firedAt(AS_OF - 29 * DAY), chip()), true);
assert.equal(matchesSignalFilter(firedAt(AS_OF - 30 * DAY), chip()), true, 'the edge is inside');
assert.equal(matchesSignalFilter(firedAt(AS_OF - 31 * DAY), chip()), false);
assert.equal(
  matchesSignalFilter(firedAt(AS_OF - 31 * DAY), chip({ withinDays: '90' })),
  true,
  'the same stored value has to answer every window the person can type',
);
assert.equal(
  matchesSignalFilter(firedAt(AS_OF + DAY), chip()),
  false,
  'a bar after the row’s own asOf is not a signal that has happened yet',
);

// Weekly signals use the same elapsed-day window as daily signals.
assert.equal(
  matchesSignalFilter(
    firedAt(AS_OF - 20 * DAY, 'buy', '1W'),
    chip({ timeframe: '1W' }),
  ),
  true,
);
assert.equal(
  matchesSignalFilter(
    firedAt(AS_OF - 40 * DAY, 'buy', '1W'),
    chip({ timeframe: '1W' }),
  ),
  false,
);

for (const timeframe of ['1D', '1W'] as const) {
  const filter = chip({ timeframe });
  const recent = firedAt(AS_OF - 10 * DAY, 'buy', timeframe);
  const inactive = {
    ...firedAt(AS_OF - 400 * DAY, 'buy', timeframe),
    asOf: AS_OF - 400 * DAY,
  };
  assert.equal(matchesSignalFilter(inactive, filter), false, 'inactive rows cannot freeze the window');
  assert.equal(
    matchesSignalFilter({ ...recent, asOf: AS_OF - 400 * DAY }, filter),
    false,
    'a recent timestamp beyond the row snapshot is not a valid signal',
  );
  assert.equal(
    matchesSignalFilter({ ...recent, asOf: AS_OF - 10 * DAY }, filter),
    true,
    'a genuine recent event remains in the window when the market has not traded since',
  );
  assert.equal(matchesSignalFilter(recent, filter, AS_OF + 21 * DAY), false);
  assert.equal(matchesSignalFilter(recent, filter, AS_OF + 20 * DAY), true);
  assert.equal(matchesSignalFilter(recent, filter, AS_OF + 20 * DAY + 1), false);
  assert.equal(
    matchesSignalFilter({ ...firedAt(AS_OF + 1, 'buy', timeframe), asOf: AS_OF + DAY }, filter),
    false,
    'future signals cannot match even when their snapshot timestamp is also in the future',
  );
  for (const invalidTime of [0, -1, NaN, Infinity]) {
    assert.equal(matchesSignalFilter(firedAt(invalidTime, 'buy', timeframe), filter), false);
    assert.equal(matchesSignalFilter(recent, filter, invalidTime), false);
    assert.equal(matchesSignalFilter({ ...recent, asOf: invalidTime }, filter), false);
  }
  assert.equal(matchesSignalFilter({ ...recent, asOf: undefined }, filter), false);

  const query = { ...DEFAULT_SCANNER_FILTERS, fieldFilters: [filter], offset: 0, limit: 100 };
  assert.deepEqual(filterScannerRows([inactive, recent], query, AS_OF), [recent]);
  assert.deepEqual(applyScannerQuery([inactive, recent], query, AS_OF).rows, [recent]);
  assert.equal(applyScannerQuery([inactive, recent], query, AS_OF + 21 * DAY).total, 0);
}

// --- what a row has to carry before it can answer ---------------------------------------------

assert.equal(
  matchesSignalFilter(row({ [scannerProScriptSignalColumn('buy', ID, HASH, '1D')]: AS_OF }), chip()),
  false,
  'without the ready marker the row has not been run, and must not answer either way',
);
assert.equal(matchesSignalFilter(ready('1D'), chip()), false, 'ready but never fired is a no');
for (const timeframe of ['1D', '1W'] as const) {
  const suffix = timeframe === '1D' ? '' : '|1W';
  assert.equal(scannerProScriptReadyColumn(ID, HASH, timeframe), `PSOK2@${ID}:${HASH}${suffix}`);
  assert.equal(
    matchesSignalFilter(
      row({
        [`PSOK@${ID}:${HASH}${suffix}`]: 1,
        [scannerProScriptSignalColumn('buy', ID, HASH, timeframe)]: AS_OF,
      }),
      chip({ timeframe }),
    ),
    false,
    'a signal computed with the old history intersection must be rebuilt before matching',
  );
}
assert.equal(
  matchesSignalFilter(firedAt(AS_OF, 'buy'), chip({ value: 'sell' })),
  false,
  'the two sides are separate keys',
);
// The fingerprint in the key is what stops an edited study being answered from the old source.
assert.equal(
  matchesSignalFilter(firedAt(AS_OF), chip({ indicatorHash: '0123456789ab' })),
  false,
);

// --- identity and collection ------------------------------------------------------------------

// The hash is deliberately NOT in the identity: refreshing a chip whose study was edited must edit
// that chip, not leave the stale one behind and open a second one next to it.
assert.equal(
  scannerFilterIdentity(chip()),
  scannerFilterIdentity(chip({ indicatorHash: '0123456789ab' })),
);
for (const different of [{ value: 'sell' }, { timeframe: '1W' }, { indicatorId: GONE }]) {
  assert.notEqual(scannerFilterIdentity(chip()), scannerFilterIdentity(chip(different)));
}

// The candidate pass must not apply this condition, or a study registered a moment ago matches
// nothing, no row is reported as pending, no sweep is ever claimed, and the study stays dark while
// its filter looks perfectly valid. Caught end to end against a live scanner, not in review.
assert.deepEqual(stripScannerLocalFilters([chip()]), []);
assert.deepEqual(stripScannerLocalFilters([survivor, chip()]), [survivor]);

// A Buy chip and a Sell chip on one study are one calculation that writes both keys.
assert.deepEqual(
  collectScannerProScriptSignalRequests([chip(), chip({ value: 'sell' })]),
  [{ indicatorId: ID, sourceHash: HASH, timeframe: '1D' }],
);
assert.equal(collectScannerProScriptSignalRequests([chip(), chip({ timeframe: '1W' })]).length, 2);
assert.deepEqual(collectScannerProScriptSignalRequests([chip({ indicatorId: 'x' })]), []);

// --- which studies are strategies -------------------------------------------------------------

// The marker is the contract the snapshot worker computes with, so the screen reads the same one.
assert.equal(scannerProScriptSignalOfShape('triangle_up'), 'buy');
assert.equal(scannerProScriptSignalOfShape('triangle_down'), 'sell');
assert.equal(scannerProScriptSignalOfShape('cross'), undefined);

const study = (body: string) =>
  `indicator "Study"\noverlay = true\nfast = sma(close, 5)\nup = crossover(close, fast)\n${body}`;
assert.equal(isScannerStrategySource(study('plotshape up triangle_up')), true);
assert.equal(isScannerStrategySource(study('plotshape up triangle_down')), true);
// Plots and crosses never fire a buy or a sell, so the scanner could never match them.
assert.equal(isScannerStrategySource(study('plot fast')), false);
assert.equal(isScannerStrategySource(study('plotshape up cross')), false);

assert.equal(scannerStrategyMatchesSearch('Boris Roitbreg 50/150', ''), true);
assert.equal(scannerStrategyMatchesSearch('Boris Roitbreg 50/150', ' roitBREG '), true);
// The filter's own name reaches every strategy, as it would any other catalog row.
assert.equal(scannerStrategyMatchesSearch('Boris Roitbreg 50/150', 'strategy'), true);
assert.equal(scannerStrategyMatchesSearch('Boris Roitbreg 50/150', 'macd'), false);

console.log('scanner ProScript signal filter: all assertions passed');
