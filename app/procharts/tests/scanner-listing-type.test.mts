import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DEFAULT_SCANNER_FILTERS,
  SCANNER_LISTING_TYPES,
  filterScannerRows,
  isScannerFieldFilter,
  isScannerFieldFilterActive,
  parseScannerPresetDefinition,
  parseScannerSearchParams,
  scannerFilterIdentity,
  scannerFilterOperatorsFor,
  serializeScannerPresetDefinition,
  type ScannerFieldFilter,
  type ScannerListingType,
  type ScannerRow,
} from '../../../packages/scanner-core/src/query.ts';
import { SCANNER_COUNTRIES } from '../features/scanner/lib/scanner-countries.ts';

const stock = (
  symbol: string,
  country: string | undefined,
  listingType: ScannerListingType | undefined,
): ScannerRow => ({
  id: `STOCK:${symbol}`,
  symbol,
  name: symbol,
  assetGroup: 'stocks',
  venue: 'stocks',
  market: 'NASDAQ',
  currency: 'USD',
  price: 100,
  change: 0,
  changePercent: 0,
  high: 102,
  low: 98,
  volume: 1000,
  quoteVolume: 100000,
  ...(country === undefined ? {} : { country }),
  ...(listingType === undefined ? {} : { listingType }),
});
// Production's own rows on 2026-12-17, by what each is.
const ROWS = [
  stock('TSEM', 'Israel', 'Dual-listed'),
  stock('CHKP', 'Israel', 'US listing only'),
  stock('NICE', 'Israel', 'Depositary receipt'),
  stock('TSM', 'Taiwan', 'Depositary receipt'),
  stock('RY', 'Canada', 'Dual-listed'),
  stock('AAPL', 'United States', 'US listing only'),
  // A fund, and a share no listing pass has checked: neither has a listing type.
  stock('SPY', undefined, undefined),
  stock('NEWCO', 'Israel', undefined),
];
const symbolsMatching = (...fieldFilters: ScannerFieldFilter[]): string[] =>
  filterScannerRows(ROWS, { ...DEFAULT_SCANNER_FILTERS, fieldFilters })
    .map((row) => row.symbol)
    .sort();
const listing = (...values: ScannerListingType[]): ScannerFieldFilter => ({
  field: 'listingType',
  operator: 'is',
  value: '',
  values,
});
const countries = (...values: string[]): ScannerFieldFilter => ({
  field: 'country',
  operator: 'is',
  value: '',
  values,
});

test('listing types are the three the checklist offers', () => {
  assert.deepEqual(SCANNER_LISTING_TYPES, ['Depositary receipt', 'Dual-listed', 'US listing only']);
  assert.deepEqual(scannerFilterOperatorsFor('listingType'), ['is', 'isNot', 'contains']);
});

test('a ticked listing type matches its rows and never a row without one', () => {
  assert.deepEqual(symbolsMatching(listing('Dual-listed')), ['RY', 'TSEM']);
  assert.deepEqual(symbolsMatching(listing('Depositary receipt')), ['NICE', 'TSM']);
  assert.deepEqual(symbolsMatching(listing('US listing only')), ['AAPL', 'CHKP']);
  // "A foreign company that also trades at home" is the two groups together.
  assert.deepEqual(symbolsMatching(listing('Depositary receipt', 'Dual-listed')), [
    'NICE',
    'RY',
    'TSEM',
    'TSM',
  ]);
  // Every type ticked still leaves out the fund and the unchecked share.
  assert.deepEqual(symbolsMatching(listing(...SCANNER_LISTING_TYPES)), [
    'AAPL',
    'CHKP',
    'NICE',
    'RY',
    'TSEM',
    'TSM',
  ]);
});

test('a country list matches any ticked country, ignoring case', () => {
  assert.equal(isScannerFieldFilter(countries('Israel', 'Canada')), true);
  assert.deepEqual(symbolsMatching(countries('Israel', 'Canada')), [
    'CHKP',
    'NEWCO',
    'NICE',
    'RY',
    'TSEM',
  ]);
  assert.deepEqual(symbolsMatching(countries('TAIWAN')), ['TSM']);
  assert.equal(isScannerFieldFilterActive(countries()), false, 'an empty list screens nothing out');
});

test('country and listing type combine: dual-listed Israeli shares', () => {
  assert.deepEqual(symbolsMatching(countries('Israel'), listing('Dual-listed')), ['TSEM']);
  assert.deepEqual(
    symbolsMatching(countries('Israel'), listing('Dual-listed', 'Depositary receipt')),
    ['NICE', 'TSEM'],
  );
});

test('every country ticked at once is a valid list, and so is all but one', () => {
  // "Foreign companies" is built by ticking all and clearing the United States.
  assert.equal(isScannerFieldFilter(countries(...SCANNER_COUNTRIES)), true);
  const foreign = countries(...SCANNER_COUNTRIES.filter((name) => name !== 'United States'));
  assert.equal(isScannerFieldFilter(foreign), true);
  assert.deepEqual(symbolsMatching(foreign), ['CHKP', 'NEWCO', 'NICE', 'RY', 'TSEM', 'TSM']);
  assert.equal(new Set(SCANNER_COUNTRIES).size, SCANNER_COUNTRIES.length);
  assert.deepEqual([...SCANNER_COUNTRIES], [...SCANNER_COUNTRIES].sort((a, b) => a.localeCompare(b)));
});

test('a free-text country chip saved before the checklist still matches', () => {
  const saved: ScannerFieldFilter = { field: 'country', operator: 'is', value: 'Israel' };
  assert.equal(isScannerFieldFilter(saved), true);
  assert.deepEqual(symbolsMatching(saved), ['CHKP', 'NEWCO', 'NICE', 'TSEM']);
  assert.deepEqual(
    symbolsMatching({ field: 'country', operator: 'isNot', value: 'United States' }),
    ['CHKP', 'NEWCO', 'NICE', 'RY', 'TSEM', 'TSM'],
  );
  // Both shapes are the one Country chip, so the checklist replaces the saved one.
  assert.equal(scannerFilterIdentity(saved), scannerFilterIdentity(countries('Canada')));
});

test('both lists survive the URL and a saved screen exactly as ticked', () => {
  const fieldFilters = [countries('Israel', 'Canada'), listing('Dual-listed')];
  const query = parseScannerSearchParams(
    new URLSearchParams({ filters: JSON.stringify(fieldFilters) }),
  );
  assert.deepEqual(query.fieldFilters, fieldFilters);
  const encoded = serializeScannerPresetDefinition({
    id: 'dual',
    name: 'Dual-listed',
    createdAt: 1,
    updatedAt: 1,
    filters: { ...DEFAULT_SCANNER_FILTERS, fieldFilters },
    tableView: 'custom',
  });
  assert.deepEqual(parseScannerPresetDefinition(encoded)?.filters.fieldFilters, fieldFilters);
});
