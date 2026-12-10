import {
  scannerFilterIdentity,
  type ScannerFieldFilter,
  type ScannerFilterField,
  type ScannerFilterState,
  type ScannerRow,
} from '@/lib/scanner';
import { isScannerIndexId } from '@/lib/scannerIndexes';
import { scannerColumnValue, type ScannerTableColumn } from '@/lib/scannerTable';
import { contextualFilterPresetSet } from './scanner-config';

export const SCANNER_PAGE_SIZE = 100;

const LEGACY_INDICATOR_FILTERS: Partial<
  Record<ScannerFilterField, { field: ScannerFilterField; length?: string }>
> = {
  sma20: { field: 'sma', length: '20' },
  sma50: { field: 'sma', length: '50' },
  sma200: { field: 'sma', length: '200' },
  ema20: { field: 'ema', length: '20' },
  ema50: { field: 'ema', length: '50' },
  ema200: { field: 'ema', length: '200' },
  relativeVolume10d: { field: 'relativeVolume' },
};

/**
 * Analyst rating presets once cut a 1 to 5 scale at 1.5 / 2.5 / 3.5 / 4.5, while the stored mark
 * runs 1 to 3. A saved screen keeps the bounds it was saved with, so each old preset is moved to
 * the band of the same name. Only these exact shapes move: a hand-typed bound is the user's own.
 */
const LEGACY_ANALYST_RATING_PRESETS: ReadonlyArray<{
  id: string;
  operator: ScannerFieldFilter['operator'];
  value: string;
  valueTo?: string;
}> = [
  { id: 'strong-buy', operator: 'lte', value: '1.5' },
  { id: 'buy', operator: 'between', value: '1.5000000000000002', valueTo: '2.5' },
  {
    id: 'neutral',
    operator: 'between',
    value: '2.5000000000000004',
    valueTo: '3.4999999999999996',
  },
  { id: 'sell', operator: 'between', value: '3.5', valueTo: '4.499999999999999' },
  { id: 'strong-sell', operator: 'gte', value: '4.5' },
];

const migrateAnalystRatingFilter = (filter: ScannerFieldFilter): ScannerFieldFilter => {
  if (filter.field !== 'analystRating') return filter;
  const legacy = LEGACY_ANALYST_RATING_PRESETS.find(
    (preset) =>
      preset.operator === filter.operator &&
      preset.value === filter.value &&
      (preset.valueTo ?? '') === (filter.operator === 'between' ? (filter.valueTo ?? '') : ''),
  );
  if (!legacy) return filter;
  const band = contextualFilterPresetSet('analystRating')?.presets.find(
    (preset) => preset.id === legacy.id,
  );
  // Each old preset and its new band share an operator, so the band's bounds replace every bound.
  return band ? { ...filter, ...band.filter } : filter;
};

export function migrateScannerFilters(filters: ScannerFilterState): ScannerFilterState {
  const indexIds = Array.from(new Set((filters.indexIds ?? []).filter(isScannerIndexId)));
  if ((filters.fieldFilters ?? []).length > 0) {
    const migratedFilters = (filters.fieldFilters ?? []).map((filter) => {
      const legacy = LEGACY_INDICATOR_FILTERS[filter.field];
      return migrateAnalystRatingFilter(legacy ? { ...filter, ...legacy } : filter);
    });
    const identities = new Set<string>();
    return {
      ...filters,
      indexIds,
      fieldFilters: migratedFilters.filter((filter) => {
        const identity = scannerFilterIdentity(filter);
        if (identities.has(identity)) return false;
        identities.add(identity);
        return true;
      }),
    };
  }

  const fieldFilters: ScannerFieldFilter[] = [];
  const addRange = (field: ScannerFilterField, minimum: string, maximum: string) => {
    if (minimum && maximum) {
      fieldFilters.push({ field, operator: 'between', value: minimum, valueTo: maximum });
    } else if (minimum) {
      fieldFilters.push({ field, operator: 'gte', value: minimum });
    } else if (maximum) {
      fieldFilters.push({ field, operator: 'lte', value: maximum });
    }
  };
  addRange('price', filters.minPrice, filters.maxPrice);
  addRange('changePercent', filters.minChange, filters.maxChange);
  addRange('quoteVolume', filters.minVolume, filters.maxVolume);
  return { ...filters, indexIds, fieldFilters };
}

export function createScannerSearchParams(filters: ScannerFilterState, offset: number) {
  const params = new URLSearchParams({
    assets: filters.assetGroups.join(','),
    indexes: (filters.indexIds ?? []).join(','),
    query: filters.query,
    minPrice: filters.minPrice,
    maxPrice: filters.maxPrice,
    minChange: filters.minChange,
    maxChange: filters.maxChange,
    minVolume: filters.minVolume,
    maxVolume: filters.maxVolume,
    sort: filters.sort,
    direction: filters.direction,
    offset: String(offset),
    limit: String(SCANNER_PAGE_SIZE),
  });
  params.set('filters', JSON.stringify(filters.fieldFilters ?? []));
  return params;
}

export function getScannerTableValueTone(row: ScannerRow, column: ScannerTableColumn) {
  const value = scannerColumnValue(row, column);
  if (typeof value !== 'number' || !column.tone) return undefined;
  if (column.tone === 'analyst') {
    // TradingView's bands on its 1 to 3 mark: Buy and Strong buy below 1.75, Sell and Strong
    // sell from 2.25, Neutral between.
    return value < 1.75 ? 'positive' : value >= 2.25 ? 'negative' : 'flat';
  }
  return value > 0 ? 'positive' : value < 0 ? 'negative' : 'flat';
}
