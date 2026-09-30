import { isDeepStrictEqual } from 'node:util';

import {
  isScannerFieldFilter,
  isScannerFieldFilterActive,
  isScannerRangeOperator,
  isScannerSlopeFilterActive,
  isScannerSort,
  normalizeScannerFieldFilters,
  parseScannerNumber,
  SCANNER_ASSET_GROUPS,
  SCANNER_DATE_FILTER_FIELDS,
  SCANNER_SECTORS,
  type ScannerAssetGroup,
  type ScannerFieldFilter,
  type ScannerQuery,
} from '@/lib/scanner';
import { isScannerIndexId, SCANNER_INDEXES } from '@/lib/scannerIndexes';
import { MCP_SCANNER_FILTER_PROPERTIES } from './scanner-schema';

export const MCP_SCANNER_MAX_FILTERS = 20;
export const MCP_SCANNER_MAX_ROWS = 100;
const SCANNER_ARGUMENTS = new Set([
  'assetGroups',
  'indexIds',
  'filters',
  'search',
  'sort',
  'direction',
  'offset',
  'limit',
]);
// The schema's sector enum binds only clients that validate it, and this server does not. A name
// outside the list ("Financials") matches no row, and the scan would read as "nothing matches".
const MCP_SCANNER_SECTOR_NAMES = new Set(
  SCANNER_SECTORS.map((sector) => sector.toLocaleLowerCase()),
);

export const rejectUnknownScannerKeys = (
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  label: string,
): void => {
  const unknown = Object.keys(value).find((key) => !allowed.has(key));
  if (unknown) throw new Error(`${label}: unknown parameter "${unknown}".`);
};

const scannerInteger = (
  value: unknown,
  fallback: number,
  minimum: number,
  maximum: number,
  label: string,
): number => {
  if (value === undefined) return fallback;
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < minimum ||
    value > maximum
  ) {
    throw new Error(`${label} must be an integer from ${minimum} to ${maximum}.`);
  }
  return value;
};

const parseMcpScannerFilters = (value: unknown): ScannerFieldFilter[] => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MCP_SCANNER_MAX_FILTERS) {
    throw new Error(`filters must be an array of at most ${MCP_SCANNER_MAX_FILTERS} conditions.`);
  }
  const allowed = new Set(Object.keys(MCP_SCANNER_FILTER_PROPERTIES));
  const filters = value.map((filter: unknown, index): ScannerFieldFilter => {
    const label = `filters[${index}]`;
    if (!filter || typeof filter !== 'object' || Array.isArray(filter)) {
      throw new Error(`${label} must be a filter object.`);
    }
    const candidate = { ...filter } as Record<string, unknown>;
    rejectUnknownScannerKeys(candidate, allowed, label);
    for (const [key, setting] of Object.entries(candidate)) {
      if (typeof setting === 'string' && setting.length > 80) {
        throw new Error(`${label}.${key} must contain at most 80 characters.`);
      }
    }
    // Keep the documented legacy behavior of the all-timeframes Supertrend switch.
    if (candidate.field === 'supertrend' && candidate.allTimeframes === true)
      delete candidate.timeframe;
    if (!isScannerFieldFilter(candidate)) {
      throw new Error(
        `${label} is invalid. Use get_scanner_capabilities for this field's supported settings.`,
      );
    }
    if (
      candidate.values?.some(
        (entry) => !MCP_SCANNER_SECTOR_NAMES.has(entry.trim().toLocaleLowerCase()),
      )
    ) {
      throw new Error(`${label}.values must list sector names from get_scanner_capabilities.`);
    }
    if (!isScannerFieldFilterActive(candidate) && !isScannerSlopeFilterActive(candidate)) {
      throw new Error(
        `${label} has no active condition. Provide a valid value or slope condition.`,
      );
    }
    if (isScannerFieldFilterActive(candidate) && isScannerRangeOperator(candidate.operator)) {
      const upper = SCANNER_DATE_FILTER_FIELDS.includes(candidate.field)
        ? Date.parse(candidate.valueTo ?? '')
        : parseScannerNumber(candidate.valueTo ?? '');
      if (upper === null || !Number.isFinite(upper)) {
        throw new Error(
          `${label}.valueTo is required for ${candidate.operator} and must be a valid bound.`,
        );
      }
    }
    return candidate;
  });
  const normalized = normalizeScannerFieldFilters(filters, MCP_SCANNER_MAX_FILTERS);
  // The shared normalizer also enforces the dynamic-column budget. A silently removed condition
  // would turn a narrow agent request into a broader market answer.
  for (const filter of filters) {
    if (!normalized.some((accepted) => isDeepStrictEqual(accepted, filter))) {
      throw new Error(
        'The filter set exceeds the scanner dynamic-column budget or repeats an incompatible filter identity. Split the scan into smaller requests.',
      );
    }
  }
  return normalized;
};

/** Validate the complete request before any market data is fetched. */
export const parseMcpScannerQuery = (args: Record<string, unknown>): ScannerQuery => {
  rejectUnknownScannerKeys(args, SCANNER_ARGUMENTS, 'scan_market');
  const requestedGroups = args.assetGroups === undefined ? ['spot', 'futures'] : args.assetGroups;
  if (
    !Array.isArray(requestedGroups) ||
    requestedGroups.length === 0 ||
    requestedGroups.some((group) => !(SCANNER_ASSET_GROUPS as readonly unknown[]).includes(group))
  ) {
    throw new Error(
      `assetGroups must be a nonempty array containing ${SCANNER_ASSET_GROUPS.join(', ')}.`,
    );
  }
  const assetGroups = Array.from(new Set(requestedGroups)) as ScannerAssetGroup[];
  const indexIds = args.indexIds === undefined ? [] : args.indexIds;
  if (
    !Array.isArray(indexIds) ||
    indexIds.length > SCANNER_INDEXES.length ||
    !indexIds.every(isScannerIndexId)
  ) {
    throw new Error('indexIds must contain scanner index IDs from get_scanner_capabilities.');
  }
  if (indexIds.length > 0 && !assetGroups.includes('stocks')) {
    throw new Error('indexIds requires assetGroups to include stocks.');
  }
  if (args.search !== undefined && (typeof args.search !== 'string' || args.search.length > 80)) {
    throw new Error('search must be a string containing at most 80 characters.');
  }
  if (args.direction !== undefined && args.direction !== 'asc' && args.direction !== 'desc') {
    throw new Error('direction must be asc or desc.');
  }
  const fieldFilters = parseMcpScannerFilters(args.filters);
  const sort = args.sort === undefined ? 'quoteVolume' : args.sort;
  if (!isScannerSort(sort, fieldFilters)) {
    throw new Error(
      `Invalid scanner sort "${String(sort)}". Computed sorts require their matching active filter.`,
    );
  }
  return {
    assetGroups,
    ...(indexIds.length > 0 ? { indexIds: Array.from(new Set(indexIds)) } : {}),
    query: typeof args.search === 'string' ? args.search.trim() : '',
    minPrice: '',
    maxPrice: '',
    minChange: '',
    maxChange: '',
    minVolume: '',
    maxVolume: '',
    fieldFilters,
    sort,
    direction: args.direction === 'asc' ? 'asc' : 'desc',
    offset: scannerInteger(args.offset, 0, 0, Number.MAX_SAFE_INTEGER, 'offset'),
    limit: scannerInteger(args.limit, 25, 1, MCP_SCANNER_MAX_ROWS, 'limit'),
  };
};
