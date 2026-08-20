import {
  scannerFilterIdentity,
  type ScannerFieldFilter,
  type ScannerFilterField,
  type ScannerFilterState,
  type ScannerRow,
} from '@/lib/scanner';
import { isScannerIndexId } from '@/lib/scannerIndexes';
import { scannerColumnValue, type ScannerTableColumn } from '@/lib/scannerTable';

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

export function migrateScannerFilters(filters: ScannerFilterState): ScannerFilterState {
  const indexIds = Array.from(new Set((filters.indexIds ?? []).filter(isScannerIndexId)));
  if ((filters.fieldFilters ?? []).length > 0) {
    const migratedFilters = (filters.fieldFilters ?? []).map((filter) => {
      const legacy = LEGACY_INDICATOR_FILTERS[filter.field];
      return legacy ? { ...filter, ...legacy } : filter;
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
    return value <= 2.5 ? 'positive' : value >= 3.5 ? 'negative' : 'flat';
  }
  return value > 0 ? 'positive' : value < 0 ? 'negative' : 'flat';
}
