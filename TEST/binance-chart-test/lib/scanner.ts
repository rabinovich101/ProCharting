export const SCANNER_ASSET_GROUPS = ['stocks', 'indices', 'spot', 'futures'] as const;
const USD_EQUIVALENT_QUOTES = new Set(['USD', 'USDT', 'USDC', 'FDUSD', 'TUSD', 'DAI']);
export type ScannerAssetGroup = (typeof SCANNER_ASSET_GROUPS)[number];

export const isUsdEquivalentQuote = (quote: string) => USD_EQUIVALENT_QUOTES.has(quote.toUpperCase());

export const SCANNER_SORT_KEYS = [
  'symbol',
  'price',
  'changePercent',
  'volume',
  'quoteVolume',
] as const;
export type ScannerSortKey = (typeof SCANNER_SORT_KEYS)[number];
export type ScannerSortDirection = 'asc' | 'desc';

export interface ScannerRow {
  id: string;
  symbol: string;
  name: string;
  assetGroup: ScannerAssetGroup;
  venue: string;
  market: string;
  currency: string;
  price: number;
  change: number;
  changePercent: number;
  high: number;
  low: number;
  volume: number;
  quoteVolume: number;
  color?: string;
  iconUrl?: string;
}

export interface ScannerFilterState {
  assetGroups: ScannerAssetGroup[];
  query: string;
  minPrice: string;
  maxPrice: string;
  minChange: string;
  maxChange: string;
  minVolume: string;
  maxVolume: string;
  sort: ScannerSortKey;
  direction: ScannerSortDirection;
}

export interface ScannerPreset {
  id: string;
  name: string;
  filters: ScannerFilterState;
  createdAt: number;
  updatedAt: number;
}

export interface ScannerQuery extends ScannerFilterState {
  offset: number;
  limit: number;
}

export interface ScannerResponse {
  rows: ScannerRow[];
  total: number;
  offset: number;
  limit: number;
  updatedAt: number;
  warnings: string[];
}

export const DEFAULT_SCANNER_FILTERS: ScannerFilterState = {
  assetGroups: ['stocks'],
  query: '',
  minPrice: '',
  maxPrice: '',
  minChange: '',
  maxChange: '',
  minVolume: '',
  maxVolume: '',
  sort: 'quoteVolume',
  direction: 'desc',
};

const finiteOrNull = (value: string): number | null => {
  if (value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export const parseScannerSearchParams = (searchParams: URLSearchParams): ScannerQuery => {
  const requestedGroups = (searchParams.get('assets') ?? '')
    .split(',')
    .filter((value): value is ScannerAssetGroup =>
      SCANNER_ASSET_GROUPS.includes(value as ScannerAssetGroup),
    );
  const requestedSort = searchParams.get('sort');
  const requestedDirection = searchParams.get('direction');

  return {
    assetGroups: requestedGroups.length > 0 ? Array.from(new Set(requestedGroups)) : ['stocks'],
    query: (searchParams.get('query') ?? '').trim().slice(0, 80),
    minPrice: searchParams.get('minPrice') ?? '',
    maxPrice: searchParams.get('maxPrice') ?? '',
    minChange: searchParams.get('minChange') ?? '',
    maxChange: searchParams.get('maxChange') ?? '',
    minVolume: searchParams.get('minVolume') ?? '',
    maxVolume: searchParams.get('maxVolume') ?? '',
    sort: SCANNER_SORT_KEYS.includes(requestedSort as ScannerSortKey)
      ? (requestedSort as ScannerSortKey)
      : 'quoteVolume',
    direction: requestedDirection === 'asc' ? 'asc' : 'desc',
    offset: Math.max(0, Math.floor(Number(searchParams.get('offset')) || 0)),
    limit: Math.min(100, Math.max(20, Math.floor(Number(searchParams.get('limit')) || 50))),
  };
};

export const applyScannerQuery = (
  rows: readonly ScannerRow[],
  query: ScannerQuery,
): { rows: ScannerRow[]; total: number } => {
  const search = query.query.toLocaleUpperCase();
  const minPrice = finiteOrNull(query.minPrice);
  const maxPrice = finiteOrNull(query.maxPrice);
  const minChange = finiteOrNull(query.minChange);
  const maxChange = finiteOrNull(query.maxChange);
  const minVolume = finiteOrNull(query.minVolume);
  const maxVolume = finiteOrNull(query.maxVolume);

  const filtered = rows.filter((row) => {
    if (!query.assetGroups.includes(row.assetGroup)) return false;
    if (
      search &&
      !`${row.symbol} ${row.name} ${row.market} ${row.currency}`.toLocaleUpperCase().includes(search)
    ) return false;
    if (minPrice !== null && row.price < minPrice) return false;
    if (maxPrice !== null && row.price > maxPrice) return false;
    if (minChange !== null && row.changePercent < minChange) return false;
    if (maxChange !== null && row.changePercent > maxChange) return false;
    if (minVolume !== null && row.quoteVolume < minVolume) return false;
    if (maxVolume !== null && row.quoteVolume > maxVolume) return false;
    return true;
  });

  const direction = query.direction === 'asc' ? 1 : -1;
  filtered.sort((left, right) => {
    if (query.sort === 'symbol') {
      return left.symbol.localeCompare(right.symbol) * direction;
    }
    const difference = left[query.sort] - right[query.sort];
    return (difference === 0 ? left.symbol.localeCompare(right.symbol) : difference) * direction;
  });

  return {
    total: filtered.length,
    rows: filtered.slice(query.offset, query.offset + query.limit),
  };
};

export const isScannerFilterState = (value: unknown): value is ScannerFilterState => {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<ScannerFilterState>;
  return (
    Array.isArray(candidate.assetGroups) &&
    candidate.assetGroups.length > 0 &&
    candidate.assetGroups.every((group) => SCANNER_ASSET_GROUPS.includes(group)) &&
    typeof candidate.query === 'string' &&
    typeof candidate.minPrice === 'string' &&
    typeof candidate.maxPrice === 'string' &&
    typeof candidate.minChange === 'string' &&
    typeof candidate.maxChange === 'string' &&
    typeof candidate.minVolume === 'string' &&
    typeof candidate.maxVolume === 'string' &&
    SCANNER_SORT_KEYS.includes(candidate.sort as ScannerSortKey) &&
    (candidate.direction === 'asc' || candidate.direction === 'desc')
  );
};
