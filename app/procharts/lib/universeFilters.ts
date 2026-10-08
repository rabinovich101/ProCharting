/**
 * Filter vocabulary shared by the backtester universe picker (client) and the
 * /api/backtester/screen route (server). Kept free of `server-only` so both
 * sides agree on ids and labels without duplicating them.
 */

import { parseScannerNumber } from '@/lib/scanner';

export type UniverseIndexId = 'sp500' | 'nasdaq100' | 'nasdaq' | 'russell2000' | 'russell3000';

/**
 * The screener's own comparable-field conditions, in its order and wording
 * (`OPERATOR_LABELS` in `app/scanner/page.tsx`), so the market-cap control here
 * reads exactly like the screener's Manual setup.
 */
export type MarketCapOperator = 'gt' | 'gte' | 'lt' | 'lte' | 'eq' | 'between';

export interface UniverseIndexFilter {
  id: UniverseIndexId;
  label: string;
}

export interface MarketCapCondition {
  id: MarketCapOperator;
  label: string;
}

export interface MarketCapFilter {
  operator: MarketCapOperator;
  value: number;
  /** Upper bound, only for `between`. */
  valueTo?: number;
}

export const UNIVERSE_INDEX_FILTERS: readonly UniverseIndexFilter[] = [
  { id: 'sp500', label: 'S&P 500' },
  { id: 'nasdaq100', label: 'Nasdaq 100' },
  { id: 'nasdaq', label: 'Nasdaq' },
  { id: 'russell2000', label: 'Russell 2000' },
  { id: 'russell3000', label: 'Russell 3000' },
];

export const MARKET_CAP_CONDITIONS: readonly MarketCapCondition[] = [
  { id: 'gt', label: 'Greater than' },
  { id: 'gte', label: 'Greater than or equal' },
  { id: 'lt', label: 'Less than' },
  { id: 'lte', label: 'Less than or equal' },
  { id: 'eq', label: 'Equal to' },
  { id: 'between', label: 'Between' },
];

export const MARKET_CAP_VALUE_PLACEHOLDER = '0, 1M, 1B…';

export const MARKET_CAP_VALUE_HINT =
  'Use K, M, B, or T for thousands, millions, billions, or trillions.';

export const isUniverseIndexId = (value: string): value is UniverseIndexId =>
  UNIVERSE_INDEX_FILTERS.some((entry) => entry.id === value);

export const isMarketCapOperator = (value: string): value is MarketCapOperator =>
  MARKET_CAP_CONDITIONS.some((entry) => entry.id === value);

export const isMarketCapRangeOperator = (operator: MarketCapOperator) => operator === 'between';

/** Which typed bound the universe picker could not read, and the line that says so. */
export interface MarketCapValueError {
  bound: 'value' | 'valueTo';
  message: string;
}

/**
 * Reads the picker's typed bounds with the screen's grammar, worded like the screener's Manual
 * setup (`features/scanner/lib/scanner-value-error.ts`). An empty bound is incomplete, not wrong.
 * To is read only for Between, so one left over from an earlier Between does not count.
 */
export const marketCapValueError = (
  operator: MarketCapOperator,
  value: string,
  valueTo: string,
): MarketCapValueError | null => {
  const range = isMarketCapRangeOperator(operator);
  if (value.trim() && parseScannerNumber(value) === null) {
    return { bound: 'value', message: `${range ? 'From' : 'Value'} must be a number.` };
  }
  if (range && valueTo.trim() && parseScannerNumber(valueTo) === null) {
    return { bound: 'valueTo', message: 'To must be a number.' };
  }
  return null;
};

/**
 * The one place a typed market-cap condition becomes a filter, shared by the
 * `/api/backtester/screen` route and the `screen_us_stocks` MCP tool so both
 * accept the same grammar and refuse the same input with the same wording.
 */
export const parseMarketCapFilter = (
  operator: string,
  value: string,
  valueTo: string,
): { filter: MarketCapFilter } | { error: string } => {
  if (!isMarketCapOperator(operator)) {
    return { error: `Unknown market cap condition: ${operator}.` };
  }
  // Same K/M/B/T grammar the screener accepts, from the same parser.
  const parsed = parseScannerNumber(value);
  if (parsed === null) {
    return { error: `Market cap value is not a number: ${value}.` };
  }
  if (!isMarketCapRangeOperator(operator)) {
    return { filter: { operator, value: parsed } };
  }
  const parsedTo = parseScannerNumber(valueTo);
  if (parsedTo === null) {
    return { error: 'Between needs both a From and a To market cap.' };
  }
  // Tolerate reversed bounds rather than returning a silently empty set.
  return {
    filter: {
      operator: 'between',
      value: Math.min(parsed, parsedTo),
      valueTo: Math.max(parsed, parsedTo),
    },
  };
};

const CAP_UNITS = [
  { suffix: 'T', size: 1_000_000_000_000 },
  { suffix: 'B', size: 1_000_000_000 },
  { suffix: 'M', size: 1_000_000 },
] as const;

/**
 * Compact market cap for dense rows: 5_419_832_162_476 -> "$5.42T". Trailing
 * zeros are dropped so a typed-back bound reads "$10B", not "$10.00B".
 */
export const formatMarketCap = (value: number) => {
  if (!Number.isFinite(value) || value <= 0) return '';
  const unit = CAP_UNITS.find((entry) => value >= entry.size);
  if (!unit) return `$${Math.round(value).toLocaleString('en-US')}`;
  const scaled = value / unit.size;
  const fixed = scaled.toFixed(scaled >= 100 ? 0 : 2);
  // Only touch digits after a decimal point — "500" must not become "5".
  const trimmed = fixed.includes('.')
    ? fixed.replace(/0+$/, '').replace(/\.$/, '')
    : fixed;
  return `$${trimmed}${unit.suffix}`;
};
