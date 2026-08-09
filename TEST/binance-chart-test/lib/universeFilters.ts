/**
 * Filter vocabulary shared by the backtester universe picker (client) and the
 * /api/backtester/screen route (server). Kept free of `server-only` so both
 * sides agree on ids and labels without duplicating them.
 */

export type UniverseIndexId = 'sp500' | 'nasdaq100' | 'nasdaq' | 'russell2000' | 'russell3000';

export type MarketCapBandId = 'mega' | 'large' | 'mid' | 'small' | 'micro' | 'nano';

export interface UniverseIndexFilter {
  id: UniverseIndexId;
  label: string;
}

export interface MarketCapBand {
  id: MarketCapBandId;
  label: string;
  /** Inclusive lower bound in USD, when the band has one. */
  min?: number;
  /** Exclusive upper bound in USD, when the band has one. */
  max?: number;
}

export const UNIVERSE_INDEX_FILTERS: readonly UniverseIndexFilter[] = [
  { id: 'sp500', label: 'S&P 500' },
  { id: 'nasdaq100', label: 'Nasdaq 100' },
  { id: 'nasdaq', label: 'Nasdaq' },
  { id: 'russell2000', label: 'Russell 2000' },
  { id: 'russell3000', label: 'Russell 3000' },
];

/** Same bands the screener uses (`app/scanner/page.tsx`), so the two pages agree. */
export const MARKET_CAP_BANDS: readonly MarketCapBand[] = [
  { id: 'mega', label: 'Mega', min: 200_000_000_000 },
  { id: 'large', label: 'Large', min: 10_000_000_000, max: 200_000_000_000 },
  { id: 'mid', label: 'Mid', min: 2_000_000_000, max: 10_000_000_000 },
  { id: 'small', label: 'Small', min: 300_000_000, max: 2_000_000_000 },
  { id: 'micro', label: 'Micro', min: 50_000_000, max: 300_000_000 },
  { id: 'nano', label: 'Nano', max: 50_000_000 },
];

export const isUniverseIndexId = (value: string): value is UniverseIndexId =>
  UNIVERSE_INDEX_FILTERS.some((entry) => entry.id === value);

export const isMarketCapBandId = (value: string): value is MarketCapBandId =>
  MARKET_CAP_BANDS.some((entry) => entry.id === value);

export const findMarketCapBand = (id: MarketCapBandId) =>
  MARKET_CAP_BANDS.find((entry) => entry.id === id);

const CAP_UNITS = [
  { suffix: 'T', size: 1_000_000_000_000 },
  { suffix: 'B', size: 1_000_000_000 },
  { suffix: 'M', size: 1_000_000 },
] as const;

/** Compact market cap for dense rows: 5_419_832_162_476 -> "$5.42T". */
export const formatMarketCap = (value: number) => {
  if (!Number.isFinite(value) || value <= 0) return '';
  const unit = CAP_UNITS.find((entry) => value >= entry.size);
  if (!unit) return `$${Math.round(value).toLocaleString('en-US')}`;
  const scaled = value / unit.size;
  return `$${scaled.toFixed(scaled >= 100 ? 0 : 2)}${unit.suffix}`;
};
